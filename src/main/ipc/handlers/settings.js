'use strict';

const { buildSettingsUpdate, validateSettingsPaths } = require('../../domain/settings');
const { findInstallations } = require('../../install-discovery');

const { createMigration } = require('../../migration');

function registerSettingsHandlers(router, options) {
  const { paths, getSettings, setSettings, resetCache, log, operation = {} } = options;
  const migration = createMigration({ ...options, operation });
  router.handle('migration:preview', async (_event, payload) => migration.preview(payload));
  router.handle('migration:apply', async (_event, payload) => migration.apply(payload));
  router.handle('settings:get', async () => getSettings());
  router.handle('settings:find-installations', async (_event, payload) => {
    let folder;
    if (payload?.chooseFolder === true) {
      const { dialog } = require('electron');
      const selection = await dialog.showOpenDialog({
        title: '选择要查找的文件夹',
        properties: ['openDirectory']
      });
      if (selection.canceled || !selection.filePaths[0]) return null;
      [folder] = selection.filePaths;
    }
    return migration.record(await findInstallations(getSettings(), folder), Boolean(folder));
  });
  router.handle('settings:save', async (_event, payload) => {
    if (operation.busy) throw new Error('组件维护期间请勿修改路径');
    const current = getSettings();
    const next = buildSettingsUpdate(payload, current);
    // The title and dismissal can be saved before a first-time user has installed the components.
    if (['repoRoot','snowlumaRoot','dshExe'].some(key => next[key] !== current[key])) validateSettingsPaths(next);
    const { saveSettings, loadSettings } = require('../../paths');
    saveSettings(paths, next);
    const saved = loadSettings(paths);
    setSettings(saved);
    try {
      const { nativeTheme } = require('electron');
      nativeTheme.themeSource = saved.theme === 'light' ? 'light' : saved.theme === 'auto' ? 'system' : 'dark';
    } catch { /* tests/headless */ }
    resetCache();
    log('settings', 'paths updated');
    return getSettings();
  });
}

module.exports = { registerSettingsHandlers };
