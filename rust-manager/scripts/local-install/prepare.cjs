'use strict';
// The shared renderer and compatibility files are build inputs. Apply the
// Rust manager's smaller API and two installation modes to the generated tree.
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(file, 'utf8').replaceAll('\r\n','\n');
const withoutUpdates = text => text.split('\n').filter(line =>
  !/['"](?:update:(?:check|status|download)|component:(?:check|update))['"]/.test(line)
).join('\n');
function replaceSection(text, from, to, replacement = '') {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + 1);
  if (start < 0 || end < 0) throw Error('Missing renderer section ' + from);
  return text.slice(0,start) + replacement + text.slice(end);
}

function renderer(ui) {
  const file = name => path.join(ui,name);
  const write = (name, text) => fs.writeFileSync(file(name),text);
  let s = read(file('app.js'));
  s = replaceSection(s,'async function refreshUpdate(', 'async function refreshEnvironment(');
  s = s.split('\n').filter(line =>
    !/^  (update|component): \{ check:/.test(line) &&
    !/refreshUpdate\(|refreshComponent\(|Release checks run when About opens|#(?:update-(?:check|download|all|release)|component-(?:check|update)-qqbridge)/.test(line)
  ).join('\n');
  if (/state\.(?:component|update)\b|api\.(?:componentUpdate|updateDownload)|refreshUpdate\(/.test(s)) throw Error('Unexpected update entry');
  write('app.js',s);
  write('rust.js',withoutUpdates(read(file('rust.js'))));
  write('pages/about.js',read(file('pages/about.js')).split('\n').filter(l=>!/id="(?:component|update)-live"/.test(l)).join('\n'));
  const backups = read(file('pages/backups.js'));
  if (!backups.includes('function componentPanel()') || !backups.includes('function updatePanel()')) throw Error('Unknown backup view');
  write('pages/backups.js',backups.split('function componentPanel()')[0].trimEnd()+'\n');
  write('pages/setup.js',read(file('pages/setup.js')).replace('已有部署请保持原目录，单独升级代码。','已有部署请在安装向导中选择「接入已有机器人」。'));
  fs.copyFileSync(path.join(__dirname,'wizard.js'),file('components/migration.js'));
}

function backend(compat) {
  const base = path.join(compat,'src/main');
  const file = name => path.join(base,name);
  const ipc = read(file('ipc.js')).split('\n').filter(l =>
    !/createUpdateManager|registerUpdateHandlers|registerComponentHandlers/.test(l)
  ).join('\n').replace('installManager, updateManager, journal:', 'installManager, journal:');
  if (ipc.includes('updateManager') || !ipc.includes('registerInstallHandlers(router')) throw Error('Unexpected IPC layout');
  fs.writeFileSync(file('ipc.js'),ipc);
  fs.writeFileSync(file('ipc/contracts.js'),withoutUpdates(read(file('ipc/contracts.js'))));
  fs.copyFileSync(path.join(__dirname,'migration.js'),file('migration.js'));
  fs.copyFileSync(path.join(__dirname,'tasks.js'),file('domain/tasks/service.js'));
}

// Filter retired and replaced files at the source instead of staging them first.
const excluded = new Set([
  'index.js', 'embed.js', 'manager-guard.js', 'security.js', 'undo.cjs',
  'updates.js', 'component-update.js', 'ipc/handlers/component.js', 'ipc/handlers/updates.js',
  'migration.js', 'domain/tasks/service.js'
]);
function includeMain(relative) {
  return !excluded.has(relative.split(path.sep).join('/'));
}
module.exports = { renderer, backend, withoutUpdates, includeMain };
