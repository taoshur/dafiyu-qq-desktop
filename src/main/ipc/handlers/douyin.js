'use strict';

function registerDouyinHandlers(router, { runtime, log }) {
  router.handle('douyin:status', async (_event, payload) => runtime.status({ checkSession: payload?.checkSession === true }));
  router.handle('douyin:config-save', async (_event, payload) => runtime.saveConfig(payload?.config || {}));
  router.handle('douyin:run', async () => {
    const result = await runtime.runOnce();
    log('douyin', `manual run ok=${Boolean(result?.ok)} reason=${result?.reason || ''}`);
    return result;
  });
  router.handle('douyin:cookie-save', async (_event, payload) => runtime.setCookie(payload?.cookie));
  router.handle('douyin:cookie-clear', async () => runtime.clearCookie());
  router.handle('douyin:login-start', async () => runtime.loginStart());
  router.handle('douyin:login-check', async () => runtime.loginCheck());
  router.handle('douyin:login-close', async () => runtime.loginClose());
  router.handle('douyin:dm-list', async () => runtime.dmContacts());
  router.handle('douyin:contacts', async () => runtime.contacts());
  router.handle('douyin:activity', async (payload = {}) => runtime.activityPage(payload));
  router.handle('douyin:comment', async (_event, payload) => runtime.comment({
    awemeId: payload?.awemeId,
    text: payload?.text,
    confirm: payload?.confirm === true
  }));
  router.handle('douyin:dm', async (_event, payload) => runtime.dm({
    toId: payload?.toId,
    to: payload?.to,
    text: payload?.text,
    confirm: payload?.confirm === true
  }));
}

module.exports = { registerDouyinHandlers };
