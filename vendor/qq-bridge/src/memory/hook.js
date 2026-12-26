/**
 * 桥接侧挂钩：消息入库 + 启动提取 worker。
 * 所有导出函数都**不会抛异常**——DB 出错只记日志，聊天主流程不受影响。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMemoryDb } from './db.js';
import { ingestMessage, ensureExtractSchema, msgKeyOf } from './extractor.js';
import { startMemoryExtractionWorker, callDeepSeek, reviewPendingAutoSafe } from './worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let db = null;
let worker = null;
let started = false;
let disabled = false;
let disabledUntil = 0;
let logFn = () => {};
let stats = { ingested: 0, errors: 0, lastError: '' };

const retryCore = null;
let retrying = false, retryTimer;
const spool = path.join(ROOT,'state','memory-pending.sqlite');
function targetFile(){
  return path.resolve(ROOT,memoryConf().dbPath||'state/memory.db');
}
function retain(entry){
  if (!retryCore?.retainMessage || memoryConf().ingest === false) return;
  try {
    const added=retryCore.retainMessage(spool,targetFile(),{
      conv:String(entry.convKey), key:msgKeyOf(entry), seq:entry.seq??null,
      qq:entry.senderQq==null?null:String(entry.senderQq),
      name:String(entry.senderName??'').slice(0,128),text:String(entry.text??'').slice(0,2000),
      media:String(entry.mediaNote??'').slice(0,200),sent:Math.trunc(Number(entry.sentAt)||Date.now()),
      self:!!entry.isSelf,owner:!!entry.isOwner
    });
    if(added) stats.pending=(stats.pending||0)+1;
  } catch { try{logFn('[memory] 未能保留待写入消息，请检查磁盘及队列容量');}catch{} }
}
async function retryPending(){
  if(retrying || !retryCore?.drainMessages || memoryConf().ingest === false)return;
  retrying=true;
  try{
    const report=await retryCore.drainMessages(spool,targetFile());
    stats.pending=report.pending;
    if(report.restored){
      stats.ingested+=report.restored;stats.errors=0;disabled=false;
      logFn('[memory] 已去重补写 '+report.restored+' 条，剩余 '+report.pending+' 条');
      startWorkerIfNeeded(getMemoryDb(),memoryConf());
    }
  }catch{stats.retryFailed=true;}
  finally{retrying=false;}
}

function memoryConf() {
  return globalThis.__MEMORY_CONF__ || {};
}

export function initMemoryHook({ config, log } = {}) {
  if (config) globalThis.__MEMORY_CONF__ = config;
  if(retryCore?.drainMessages && !retryTimer){
    retryTimer=setInterval(retryPending,15000);retryTimer.unref?.();
    setTimeout(retryPending,2000).unref?.();
  }
  if (log) logFn = log;
  try {
    if (config?.autoReview?.enabled === true) {
      reviewPendingAutoSafe({ db: getMemoryDb(), config, log: logFn });
    }
  } catch (error) {
    try { logFn(`[memory-auto-review] 启动扫描失败：${error?.message ?? error}`); } catch { /* ignore */ }
  }
}

export function getMemoryDb() {
  if (db) return db;
  const cfg = memoryConf();
  const dbPath = path.isAbsolute(cfg.dbPath || '') ? cfg.dbPath : path.join(ROOT, cfg.dbPath || 'state/memory.db');
  db = openMemoryDb(dbPath);
  try {ensureExtractSchema(db);}catch(error){try{db.close();}catch{}db=null;throw error;}
  return db;
}

export function memoryRuntimeStats() {
  return { ...stats, worker: Boolean(worker), disabled, disabledUntil };
}

/** 消息入库（best-effort，永不抛） */
export function noteMessageForMemory(entry) {
  if (disabled) {
    if (Date.now() < disabledUntil) {retain(entry);return;}
    disabled = false;
    stats.errors = 0;
    try { logFn('[memory] 入库熔断冷却结束，恢复尝试'); } catch {}
  }
  try {
    const cfg = memoryConf();
    if (cfg.ingest === false) return;
    const d = getMemoryDb();
    const r = ingestMessage(d, entry);
    if (r.inserted) stats.ingested += 1;
    stats.errors = 0;
    startWorkerIfNeeded(d, cfg);
  } catch (error) {
    retain(entry);
    stats.errors += 1;
    stats.lastError = String(error?.message ?? error).slice(0, 200);
    try { logFn('[memory] 入库失败：' + stats.lastError); } catch {}
    if (stats.errors >= 5) {
      disabled = true;
      disabledUntil = Date.now() + 5 * 60 * 1000;
      try { logFn('[memory] 连续 5 次入库失败，熔断 5 分钟后重试'); } catch {}
    }
  }
}

function startWorkerIfNeeded(d, cfg) {
  if (started || worker) return;
  started = true;
  if (cfg.extract === false) return;
  const fp = globalThis.__FASTPATH_CONF__ || {};
  const callModel = ({ prompt, model }) => callDeepSeek({
    apiKey: fp.apiKey,
    baseUrl: fp.baseUrl,
    model: model || fp.model || 'deepseek-chat',
    prompt,
    timeoutMs: cfg.timeoutMs || 60000
  });
  worker = startMemoryExtractionWorker({
    db: d,
    callModel,
    config: {
      batchSize: cfg.batchSize ?? 30,
      minBatchSize: cfg.minBatchSize ?? 8,
      contextSize: cfg.contextSize ?? 12,
      maxQueue: cfg.maxQueue ?? 200,
      maxAttempts: cfg.maxAttempts ?? 3,
      idleMinutes: cfg.idleMinutes ?? 30,
      maxWaitMinutes: cfg.maxWaitMinutes ?? 120,
      intervalMs: cfg.intervalMs ?? 60000,
      observeOnly: cfg.observeOnly !== false,
      ownerQQ: cfg.ownerQQ,
      autoReview: cfg.autoReview,
      model: cfg.model || fp.model || 'deepseek-chat'
    },
    log: (m) => { try { logFn(m); } catch {} }
  });
}
