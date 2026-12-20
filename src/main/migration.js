'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readJsonSafe, loadSettings, saveSettings } = require('./paths');
const { findBundledBridge } = require('./install-task');
const { provisionBundledSnowLuma } = require('./bundled-snowluma');
const { readBridgeVersion, planCode, createBridgeUpdater } = require('./component-update');
const { canUpgrade, memoryInfo } = require('./bridge-safety');
const { hasFixedSinging } = require('./singing');

const isFile = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
function validatePair({ repoRoot, snowlumaRoot }) {
  if (!isFile(path.join(snowlumaRoot, 'index.mjs')) || !isFile(path.join(snowlumaRoot, 'node.exe'))) {
    throw new Error('SnowLuma 目录不完整，请重新查找');
  }
  if (readJsonSafe(path.join(repoRoot, 'package.json'), {})?.name !== 'qq-bridge' ||
      !isFile(path.join(repoRoot, 'src/bridge.js'))) throw new Error('所选目录不是有效的 qq-bridge 安装');
}

function inspectPair(pair, source) {
  validatePair(pair);
  const root = pair.repoRoot;
  const view = {
    ...pair, webui: isFile(path.join(pair.snowlumaRoot, 'config/webui.json')),
    hasLoginData: fs.existsSync(path.join(pair.snowlumaRoot, 'data')),
    dshReady: isFile(pair.dshExe), current: readBridgeVersion(root),
    target: source ? readBridgeVersion(source) : null,
    singing: hasFixedSinging(root), changed: [], added: []
  };
  let plan;
  try {
    view.memory = memoryInfo(root);
    if (!source) view.reason = '找不到内置组件，仍可接入原版。';
    else if (!canUpgrade(view.current, view.target)) {
      view.reason = view.current === view.target ? '已经是内置版本。' : '当前版本较新或版本号无法安全比较，保留原版。';
    } else {
      const pkg = readJsonSafe(path.join(source, 'package.json'), {});
      const missing = Object.keys(pkg.dependencies || {}).filter(name => !isFile(path.join(root,'node_modules',name,'package.json')));
      if (missing.length) {
        view.reason = '旧环境缺少新版依赖，请先核对安装环境。缺少 ' + missing.join('、');
      } else {
        plan = planCode(source, root);
        for (const item of plan.changes) (item.existed ? view.changed : view.added).push(item.rel);
      }
    }
  } catch (error) {
    view.reason = '无法安全升级。' + error.message;
  }
  view.upgradable = !!plan;
  return { view, revision: plan?.token };
}

// Only accept selections that came from the main process discovery results.
function createMigration({ paths, getSettings, setSettings, resetCache, controller, log,
  source = findBundledBridge(), operation = {} }) {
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
    const { view, revision } = inspectPair(pair, source);
    pending = { pair, revision, id: randomUUID(), current: current.repoRoot, snow: current.snowlumaRoot };
    return { ...view, id: pending.id };
  }

  async function apply(payload) {
    if (getSettings().safeMode) throw new Error('安全模式下不能执行安装或迁移');
    if (operation.busy) throw new Error('组件正在更新，请稍后再试');
    if (payload?.action === 'fresh') {
      const current = getSettings();
      if (payload.snowlumaRoot !== current.snowlumaRoot) throw new Error('安装路径已改变，请重新核对');
      const result = provisionBundledSnowLuma(current.snowlumaRoot, { log });
      if (!result.ok) throw new Error(result.reason);
      resetCache();
      return result;
    }
    if (!pending || pending.id !== payload?.id || !['reuse','upgrade'].includes(payload.action)) {
      throw new Error('请重新预览要接入的目录');
    }
    const { pair, revision, current, snow } = pending;
    const old = getSettings();
    if (current !== old.repoRoot || snow !== old.snowlumaRoot) throw new Error('桌面路径已变化，请重新检查');
    validatePair(pair);
    const upgrading = payload.action === 'upgrade';
    if (upgrading && !revision) throw new Error('当前版本不支持直接升级');
    operation.busy = true;
    pending = null;
    const next = { ...old, ...pair, onboardingDismissed: true };
    let result;
    try {
      for (const [key, service] of [['repoRoot', 'bridge'], ['snowlumaRoot', 'snowluma']]) {
        if (old[key] !== pair[key] && (await controller.describe?.(service))?.owned) {
          throw new Error('请先在服务页停止当前托管的 ' + service + '，再切换目录');
        }
      }
      if (upgrading) {
        const info = { currentVersion: readBridgeVersion(pair.repoRoot), latestVersion: readBridgeVersion(source), available: true };
        if (planCode(source, pair.repoRoot).token !== revision) throw new Error('文件发生变化，请重新核对升级清单');
        // The service supervisor checks this path before stopping or starting a managed process.
        setSettings(next);
        const update = createBridgeUpdater({ checkRelease: async () => info, stageRelease: async () => source });
        result = await update(pair.repoRoot, {
          maintenance: (root, fn) => controller.withBridgeMaintenance(root, fn), log, expectedPlan: revision
        });
      }
      saveSettings(paths, next);
      setSettings(loadSettings(paths));
      return { settings: getSettings(), backup: result?.backup, restarted: result?.restarted };
    } catch (error) {
      setSettings(old);
      if (result?.ok) throw new Error('组件升级成功但保存桌面路径失败，请重新接入。备份位置 ' + result.backup);
      throw error;
    } finally {
      operation.busy = false;
      resetCache();
    }
  }
  return { record, preview, apply };
}

module.exports = { createMigration, inspectPair };
