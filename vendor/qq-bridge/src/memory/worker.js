/**
 * 自动提取 worker：便宜模型 + 批量 + 退避重试 + 队列上限。
 * 任何异常都被这里吞掉（只记日志/统计），绝不影响桥接主流程。
 */
import { selectBatch, buildExtractPrompt, validateExtraction, writeExtraction, noteStats, pendingStats, ensureExtractSchema, applyCandidate } from './extractor.js';

import crypto from 'node:crypto';
const approvalCore = null;

async function nextMemoryBatch(db,cfg,file){
  if(!file)return selectBatch(db,cfg);
  const batch=await approvalCore.extractWindow(file,cfg.batchSize,cfg.contextSize);
  if(!batch)return null;
  const {convKey,rows}=batch;
  const hash=[convKey,rows[0].msg_key,rows.at(-1).msg_key,rows.length].join('|');
  const batchKey=crypto.createHash('sha1').update(hash).digest('hex').slice(0,20);
  return {...batch,batchKey,traceId:'extract-'+batchKey,ids:rows.map(r=>r.id)};
}
const DEFAULTS = {
  batchSize: 30,
  minBatchSize: 8,
  contextSize: 12,
  maxQueue: 200,
  maxAttempts: 3,
  idleMinutes: 30,
  maxWaitMinutes: 120,
  intervalMs: 60 * 1000,
  observeOnly: true,
  model: 'deepseek-chat',
  baseUrl: 'https://api.deepseek.com',
  timeoutMs: 60000
};

export async function callDeepSeek({ apiKey, baseUrl, model, prompt, timeoutMs }) {
  const url = `${String(baseUrl || DEFAULTS.baseUrl).replace(/\/+$/, '')}/chat/completions`;
  let res;
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: '你是记忆抽取器，只输出 JSON。' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.1,
        max_tokens: 800,
        response_format: { type: 'json_object' },
        stream: false
      }),
      signal: AbortSignal.timeout(Number(timeoutMs) || DEFAULTS.timeoutMs)
    });
    if (res.ok) break;
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    lastError = new Error(`HTTP ${res.status}: ${detail}`);
    if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 4) throw lastError;
    await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
  }
  if (!res || !res.ok) throw lastError || new Error('记忆抽取请求失败');
  const json = await res.json();
  const content = json?.choices?.[0]?.message?.content || '{}';
  const usage = json?.usage || {};
  let parsed;
  try { parsed = JSON.parse(content); } catch { throw new Error('模型返回不是合法 JSON'); }
  return { parsed, raw: content, usage: { prompt: Number(usage.prompt_tokens) || 0, completion: Number(usage.completion_tokens) || 0 } };
}

function effectiveConfidence(row, sourceCount) {
  let value = Number(row.confidence) || 0;
  const evidence = Number(row.evidence_count) || 0;
  const selfStated = Number(row.self_stated) === 1;
  const isEvent = String(row.kind) === 'event';
  if (selfStated) value += 0.03;
  if (evidence >= 2) value += 0.03;
  if (evidence >= 3) value += 0.03;
  if (Number(sourceCount) >= 2) value += 0.02;
  if (!isEvent && String(row.conv_key || '').startsWith('group:') && !selfStated) value -= 0.05;
  return Math.min(0.99, Math.max(0, value));
}

function autoReviewSafeFacts({ db, cfg, batch = null, log }) {
  const review = cfg.autoReview && typeof cfg.autoReview === 'object' ? cfg.autoReview : {};
  if (review.enabled !== true) return 0;
  const minConfidence = Math.min(1, Math.max(0, Number(review.minConfidence ?? 0.55) || 0.55));
  const configuredMax = Number(review.maxPerDay);
  const limited = Number.isFinite(configuredMax) && configuredMax > 0;
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const file = approvalCore?.reviewPending && !db.isTransaction && db.location?.();
  if (file && file !== ':memory:') {
    let result;
    try {
      result = approvalCore.reviewPending(file, String(batch?.batchKey || ''), minConfidence,
      limited ? Math.max(1, Math.min(4294967295, Math.floor(configuredMax))) : 0, dayStart.getTime(), Date.now());
    } catch {
      log('[memory-auto-review] 自动审核暂不可用，本批保留待审');
      return 0;
    }
    if (result.applied || result.failed) log('[memory-auto-review] Rust 已采纳 ' + result.applied + ' 条，失败保留待审 ' + result.failed + ' 条');
    return result.applied;
  }
  const used = limited
    ? Number(db.prepare("SELECT COUNT(*) c FROM memory_candidates WHERE status='applied' AND reason LIKE 'auto-review%' AND created_at>=?").get(dayStart.getTime())?.c || 0)
    : 0;
  let remaining = limited ? Math.max(0, configuredMax - used) : Infinity;
  if (remaining <= 0) return 0;
  const rows = batch
    ? db.prepare(`SELECT id, kind, subject_qq, subject_name, status, confidence, scope, conv_key, batch_key, quality, reason, source_type, evidence_count, self_stated
      FROM memory_candidates WHERE batch_key=? AND status='pending' AND kind IN ('fact','event') ORDER BY id ASC`).all(batch.batchKey)
    : db.prepare(`SELECT id, kind, subject_qq, subject_name, status, confidence, scope, conv_key, batch_key, quality, reason, source_type, evidence_count, self_stated
      FROM memory_candidates WHERE status='pending' AND kind IN ('fact','event') ORDER BY id ASC LIMIT 200`).all();
  let applied = 0;
  for (const row of rows) {
    if (remaining <= 0) break;
    const quality = String(row.quality || '');
    if (row.reason) continue;
    if (!/\bvalid\b/.test(quality) || /privacy_risk|ops_event|over_inference|uncertain|misattribution|expired_event/.test(quality)) continue;
    const conv = String(row.conv_key || '');
    if (!conv.startsWith('private:') && !conv.startsWith('group:')) continue;
    if (String(row.scope || '') === 'global') continue;
    if (String(row.source_type || '') !== 'auto') continue;
    // Never infer a group member from another chat or pick between namesakes.
    if (row.kind === 'fact' && !row.subject_qq) {
      if (!row.subject_name || db.prepare('SELECT COUNT(DISTINCT qq) AS n FROM aliases WHERE name=? AND conv_key=?')
          .get(row.subject_name, conv).n !== 1) continue;
    }
    const sourceCount = Number(db.prepare('SELECT COUNT(*) c FROM messages WHERE batch_key=?').get(row.batch_key)?.c || 0);
    if (!sourceCount) continue;
    const confidence = effectiveConfidence(row, sourceCount);
    if (confidence < minConfidence) continue;
    try {
      applyCandidate(db, row.id, { reason: `auto-review: effective=${confidence.toFixed(2)} base=${Number(row.confidence).toFixed(2)}` });
      applied += 1;
      remaining -= 1;
    } catch (error) {
      log(`[memory-auto-review] #${row.id} 跳过：${error?.message ?? error}`);
    }
  }
  if (applied) log(`[memory-auto-review] 自动采纳 ${applied} 条高可信记忆（事实+事件，阈值 ${minConfidence}，${limited ? `每日上限 ${configuredMax}` : '无每日上限'}）`);
  return applied;
}

export async function runExtractionCycle({ db, callModel, config = {}, log = () => {} }) {
  const cfg = { ...DEFAULTS, ...config };
  ensureExtractSchema(db);
  const pend = pendingStats(db);
  if (!pend.pending) return { skipped: 'empty' };
  if (pend.pending > cfg.maxQueue) {
    log(`[memory-extract] 积压 ${pend.pending} 条，继续分批消费（提示上限 ${cfg.maxQueue}）`);
  }

  const file=approvalCore?.extractWindow && !db.isTransaction && db.location?.();
  const nativeFile=file && file!==':memory:' && [cfg.batchSize,cfg.contextSize,cfg.maxAttempts].every(n=>Number.isInteger(n)&&n>=0&&n<=1000)
    && cfg.batchSize && cfg.maxAttempts ? file : null;
  const batch=await nextMemoryBatch(db,cfg,nativeFile);
  if (!batch || batch.overflow) return { skipped: 'no-batch' };

  const prompt = buildExtractPrompt(batch, { convKey: batch.convKey });
  try {
    const { parsed, usage } = await callModel({ prompt, model: cfg.model });
    const lastMessageAt = Number(batch.rows[batch.rows.length - 1]?.sent_at) || Date.now();
    const validated = validateExtraction(parsed, { convKey: batch.convKey, defaultHappenedAt: lastMessageAt });
    const { written, duplicates } = writeExtraction(db, batch, validated, { observeOnly: cfg.observeOnly });
    const autoApplied = autoReviewSafeFacts({ db, cfg, batch, log });
    noteStats(db, {
      batches: 1, messages: batch.rows.length,
      facts: validated.facts.length, events: validated.events.length,
      invalid: validated.errors.length,
      promptTokens: usage.prompt, completionTokens: usage.completion
    });
    log(`[memory-extract] ${batch.convKey} ${batch.rows.length} 条 → 候选 ${written}（重复 ${duplicates}，非法 ${validated.errors.length}）`);
    return { ok: true, written, duplicates, autoApplied, invalid: validated.errors.length, usage };
  } catch (error) {
    // 失败：消息保持未抽取，记一次错误；批次状态落库便于观察
    const key = batch.batchKey;
    if(nativeFile){
      const reason=String(error?.message ?? error).slice(0,300);
      const attempts=await approvalCore.extractionFailure(nativeFile,key,batch.convKey,batch.ids,reason,cfg.maxAttempts,Date.now());
      log('[memory-extract] 提取失败 '+attempts+' 次'+(attempts>=cfg.maxAttempts?'，本批已转入死信':'，稍后重试'));
      noteStats(db,{batches:1,messages:batch.rows.length,errors:1});
      return {error:reason.slice(0,200),attempts};
    }
    db.prepare(`INSERT INTO extraction_batches(batch_key, conv_key, from_seq, to_seq, status, attempts, last_error, created_at, updated_at)
      VALUES(?,?,?,?, 'failed', 1, ?, ?, ?)
      ON CONFLICT(batch_key) DO UPDATE SET attempts=attempts+1, last_error=excluded.last_error, updated_at=excluded.updated_at`)
      .run(key, batch.convKey, batch.rows[0]?.seq ?? null, batch.rows[batch.rows.length - 1]?.seq ?? null,
        String((error?.message ?? error)).slice(0, 300), Date.now(), Date.now());
    const att = db.prepare('SELECT attempts FROM extraction_batches WHERE batch_key=?').get(key)?.attempts || 1;
    if (att >= cfg.maxAttempts) {
      db.prepare(`INSERT INTO extract_dead_letters(batch_key, conv_key, message_ids, attempts, error, created_at)
        VALUES(?,?,?,?,?,?)
        ON CONFLICT(batch_key) DO UPDATE SET attempts=excluded.attempts, error=excluded.error, created_at=excluded.created_at`)
        .run(key, batch.convKey, JSON.stringify(batch.ids), att,
          String((error?.message ?? error)).slice(0, 300), Date.now());
      db.prepare(`UPDATE messages SET extracted=2 WHERE id IN (${batch.ids.map(() => '?').join(',')})`).run(...batch.ids);
      log(`[memory-extract] ${batch.convKey} 失败 ${att} 次，进入死信（可人工重试）`);
    } else {
      log(`[memory-extract] ${batch.convKey} 提取失败（第 ${att} 次）：${(error?.message ?? error)}`);
    }
    noteStats(db, { batches: 1, messages: batch.rows.length, errors: 1 });
    return { error: String((error?.message ?? error)).slice(0, 200), attempts: att };
  }
}

/** 常驻 worker：按消息量或空闲时长触发；失败按指数退避 */
export function reviewPendingAutoSafe({ db, config = {}, log = () => {} }) {
  const cfg = { ...DEFAULTS, ...config };
  return autoReviewSafeFacts({ db, cfg, log });
}

export function startMemoryExtractionWorker({ db, callModel, config = {}, log = () => {} }) {
  const cfg = { ...DEFAULTS, ...config };
  try { autoReviewSafeFacts({ db, cfg, log }); } catch (error) { log(`[memory-auto-review] 启动扫描失败：${error?.message ?? error}`); }
  let running = false;
  let backoffMs = 0;
  let timer = null;

  const shouldRun = () => {
    const pend = pendingStats(db);
    if (!pend.pending) return false;
    if (pend.pending >= cfg.minBatchSize) return true;
    const ageMs = Date.now() - Number(pend.oldest || Date.now());
    return ageMs >= cfg.maxWaitMinutes * 60 * 1000;
  };

  const tick = async () => {
    if (running) return;
    try {
      if (Date.now() < backoffMs) return;
      if (!shouldRun()) return;
      running = true;
      const r = await runExtractionCycle({ db, callModel, config: cfg, log });
      running = false;
      if (r && r.error) {
        backoffMs = Date.now() + Math.min(30 * 60 * 1000, 2 ** Math.min(5, (r.attempts || 1)) * 15000);
      }
    } catch (error) {
      running = false;
      backoffMs = Date.now() + 5 * 60 * 1000;
      log(`[memory-extract] worker 异常：${error?.message ?? error}`);
    }
  };

  timer = setInterval(tick, cfg.intervalMs);
  timer.unref?.();
  setTimeout(tick, 5000).unref?.();
  return { stop: () => clearInterval(timer), tick, shouldRun };
}
