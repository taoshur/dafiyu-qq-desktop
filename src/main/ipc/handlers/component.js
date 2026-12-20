'use strict';

const componentUpdate = require('../../component-update');

function registerComponentHandlers(router, { getSettings, controller, log, operation = {} }) {
  router.handle('component:check', async () => componentUpdate.check(getSettings().repoRoot));
  router.handle('component:update', async () => {
    if (operation.busy) throw new Error('桥接更新正在进行');
    if (getSettings().safeMode) throw new Error('安全模式下不能更新桥接');
    operation.busy = true;
    try {
      return await componentUpdate.update(getSettings().repoRoot, {
        maintenance: (root, apply) => controller.withBridgeMaintenance(root, apply),
        log
      });
    } finally {
      operation.busy = false;
    }
  });

}

module.exports = { registerComponentHandlers };
