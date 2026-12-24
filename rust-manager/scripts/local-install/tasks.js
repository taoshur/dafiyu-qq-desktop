'use strict';

function createTaskService({ installManager, journal = null } = {}) {
  let active = null;
  let pending = null;

  function activeState() {
    if (pending) return pending;
    if (active === 'install' && require('../../install-task').ACTIVITY.has(installManager?.status()?.status)) return 'install';
    return null;
  }

  function status() {
    return {
      active: activeState(),
      install: installManager?.status() || null,
      history: journal?.list?.() || []
    };
  }

  function startInstall(args) {
    if (activeState()) return { ok: false, reason: '已有安装任务在进行中', task: status() };
    pending = 'install';
    try {
      const result = installManager.start(args);
      if (result.ok) active = 'install';
      return result;
    } finally {
      pending = null;
    }
  }

  function cancel() {
    if (pending) return { ok: false, reason: '安装正在启动，请稍后再取消' };
    if (!activeState()) return { ok: false, reason: '没有进行中的安装任务' };
    return installManager.cancel();
  }

  return { status, startInstall, cancel };
}

module.exports = { createTaskService };
