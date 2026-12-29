'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readJsonSafe, loadSettings, saveSettings } = require('./paths');
const { provisionBundledSnowLuma } = require('./bundled-snowluma');
const { memoryInfo } = require('./bridge-safety');
const { hasFixedSinging } = require('./singing');

const isFile = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
function validatePair({ repoRoot, snowlumaRoot }) {
  if (!isFile(path.join(snowlumaRoot, 'index.mjs')) || !isFile(path.join(snowlumaRoot, 'node.exe'))) {
    throw new Error('SnowLuma 目录不完整，请重新查找');
  }
  if (readJsonSafe(path.join(repoRoot, 'package.json'), {})?.name !== 'qq-bridge' ||
      !isFile(path.join(repoRoot, 'src/bridge.js'))) throw new Error('所选目录不是有效的 qq-bridge 安装');
}

function inspectPair(pair) {
  validatePair(pair);
  const root = pair.repoRoot;
  const view = {
    ...pair, webui: isFile(path.join(pair.snowlumaRoot, 'config/webui.json')),
    hasLoginData: fs.existsSync(path.join(pair.snowlumaRoot, 'data')),
    dshReady: isFile(pair.dshExe), current: readJsonSafe(path.join(root, 'package.json'), {})?.version || '未知版本',
    singing: hasFixedSinging(root)
  };
  try { view.memory = memoryInfo(root); }
  catch (err) { view.reason = '无法读取原记忆库。' + err.message; }
  return view;
}

function createMigration({ paths, getSettings, setSettings, resetCache, controller, log, operation = {} }) {
  let pending;
  const choices = new Set();
  function record(items, append) {
    if (!append) choices.clear();
    pending = null;
    for (const item of items) choices.add(item.key + '\0' + item.location);
    return items;
  }
  function preview(payload) {
    pending = null;
    const current = getSettings();
    const pair = {};
    for (const key of ['snowlumaRoot', 'repoRoot', 'dshExe']) {
      const value = payload?.[key];
      if (key === 'dshExe' && !value) {
        pair[key] = current.dshExe;
        continue;
      }
      if (typeof value !== 'string' || !choices.has(key + '\0' + value)) throw new Error('请从本次扫描结果选择安装目录');
      pair[key] = value;
    }
    const view = inspectPair(pair);
    pending = { pair, id: randomUUID(), current: current.repoRoot, snow: current.snowlumaRoot };
    return { ...view, id: pending.id };
  }

  async function apply(payload) {
    if (getSettings().safeMode) throw new Error('安全模式下不能执行安装或迁移');
    if (operation.busy) throw new Error('正在处理安装请求，请稍后再试');
    if (payload?.action === 'fresh') {
      const current = getSettings();
      if (payload.snowlumaRoot !== current.snowlumaRoot) throw new Error('安装路径已改变，请重新核对');
      if(payload.licenseAccepted!==true) throw Error('请先接受 SnowLuma LICENSE 和 EULA');
      const result = provisionBundledSnowLuma(current.snowlumaRoot, { log });
      if (!result.ok) throw new Error(result.reason);
      resetCache();
      return result;
    }
    if (!pending || pending.id !== payload?.id || payload.action !== 'reuse') {
      throw new Error('请重新预览要接入的目录');
    }
    const { pair, current, snow } = pending;
    const old = getSettings();
    if (current !== old.repoRoot || snow !== old.snowlumaRoot) throw new Error('桌面路径已变化，请重新检查');
    validatePair(pair);
    pending = null;
    if(fs.existsSync(paths.configFile)){
      const copy=path.join(paths.configDir,'pre-rust-v2.bak');
      if(!fs.existsSync(copy))fs.copyFileSync(paths.configFile,copy,fs.constants.COPYFILE_EXCL);
    }
    const next = { ...old, ...pair, onboardingDismissed: true };
    operation.busy = true;
    try {
      for (const [key, service] of [['repoRoot', 'bridge'], ['snowlumaRoot', 'snowluma']]) {
        if (old[key] !== pair[key] && (await controller.describe?.(service))?.owned) {
          throw new Error('请先在服务页停止当前托管的 ' + service + '，再切换目录');
        }
      }
      saveSettings(paths, next);
      setSettings(loadSettings(paths));
      return { settings: getSettings() };
    } catch (error) {
      setSettings(old);
      throw error;
    } finally {
      operation.busy = false;
      resetCache();
    }
  }
  return { record, preview, apply };
}

module.exports = { createMigration, inspectPair };
