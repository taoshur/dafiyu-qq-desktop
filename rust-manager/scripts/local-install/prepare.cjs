'use strict';
const path = require('node:path');
// Keep desktop-only entry points and retired updaters out of the compatibility worker.
const excluded = new Set([
  'index.js', 'embed.js', 'manager-guard.js', 'security.js', 'undo.cjs',
  'updates.js', 'component-update.js', 'ipc/handlers/component.js', 'ipc/handlers/updates.js',
]);
function includeMain(relative) {
  return !excluded.has(relative.split(path.sep).join('/'));
}
module.exports = { includeMain };
