'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { createPaths, loadSettings } = require('../src/main/paths');
const { createMigration } = require('../src/main/migration');
const { provisionBundledSnowLuma } = require('../src/main/bundled-snowluma');
const { scanInstallations } = require('../src/main/install-discovery');

function put(dir, file, data) {
  const out = path.join(dir, file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, typeof data === 'string' ? data : JSON.stringify(data));
}
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-migration-'));
  let db;
  t.after(() => {
    if (db?.isOpen) db.close();
    fs.rmSync(dir, { recursive:true, force:true });
  });
  const root = path.join(dir, '原有机器人');
  const snow = path.join(dir, 'QQ runtime');
  const paths = createPaths(path.join(dir, 'desktop'));
  for (const f of ['node.exe','index.mjs','data/test','config/webui.json']) put(snow, f, 'login-fixture');
  put(root, 'package.json', { name:'qq-bridge', version:'0.2.0-r4' });
  put(root, 'src/bridge.js', 'local edits');
  put(root, 'roles/owner.md', 'private-role');
  put(root, 'config.json', { token:'private-token', socialV2:{ memory:{ dbPath:'state/custom.db' } } });
  put(root, 'state/token', 'preserve');
  db = new DatabaseSync(path.join(root, 'state/custom.db'));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE facts(body TEXT); INSERT INTO facts VALUES('private-fact')");
  const pair = { repoRoot: root, snowlumaRoot: snow };
  let settings = { ...loadSettings(paths), ownerTitle:'原称呼', dshExe:path.join(dir, 'absent.exe') };
  const controller = { describe: async () => ({ owned:false }) };
  const getSettings = () => settings;
  const api = createMigration({ paths, getSettings, setSettings: s => { settings = s; },
    log() {}, resetCache() {}, controller });
  api.record(Object.entries(pair).map(([key, location]) => ({ key, location })));
  return { api, paths, pair, root, snow, dir, getSettings, controller, db };
}

test('detect an old installation without new scripts, skip backup copies, and reuse without writes', async t => {
  const { api, pair, root, snow, paths, dir, db } = fixture(t);
  db.close();
  fs.cpSync(root, path.join(dir, 'backups', 'old'), { recursive:true });
  const rows = await scanInstallations({ roots:[dir] });
  assert.deepEqual(rows.filter(i => i.key === 'repoRoot').map(i => i.location), [root]);
  api.record(rows);
  assert.throws(() => api.preview({ ...pair, repoRoot:dir }), /扫描/);
  const before = fs.statSync(path.join(root,'config.json')).mtimeMs;
  const view = api.preview(pair);
  assert.equal(view.memory.counts.facts, 1);
  assert.equal(view.webui && view.hasLoginData, true);
  assert.doesNotMatch(JSON.stringify(view), /private-|login-fixture/);
  assert.equal(fs.existsSync(paths.configFile), false);
  const result = await api.apply({ action:'reuse', id:view.id });
  assert.equal(result.settings.onboardingDismissed, true);
  assert.equal(loadSettings(paths).repoRoot, root);
  assert.equal(loadSettings(paths).ownerTitle, '原称呼');
  assert.equal(read(snow,'data/test'), 'login-fixture');
  assert.equal(read(root,'src/bridge.js'), 'local edits');
  assert.equal(fs.statSync(path.join(root,'config.json')).mtimeMs, before);
  assert.deepEqual(fs.readdirSync(path.join(root,'state')).filter(x => x.startsWith('component-')), []);
  await assert.rejects(api.apply({ action:'upgrade', id:view.id }), /重新预览/);
});

test('local upgrades cannot replace bridge code or personal data', async t => {
 const {api,pair,root,db}=fixture(t);
 db.close();
 const view=api.preview(pair);
 assert.equal(view.upgradable,undefined);
 await assert.rejects(api.apply({action:'upgrade',id:view.id}),/重新预览/);
 assert.equal(read(root,'src/bridge.js'),'local edits');
 assert.equal(read(root,'roles/owner.md'),'private-role');
 assert.equal(read(root,'state/token'),'preserve');
 assert.deepEqual(api.preview(pair).memory.counts, { facts:1 });
});

test('fresh provisioning skips complete installations and refuses incomplete nonempty ones', t => {
  const { snow, dir } = fixture(t);
  assert.equal(provisionBundledSnowLuma(snow).skipped, true);
  const partial = path.join(dir,'partial');
  put(partial,'data/session','keep');
  assert.equal(provisionBundledSnowLuma(partial).ok, false);
  assert.deepEqual(fs.readdirSync(partial),['data']);
});

test('switching away from a managed instance requires stopping that instance first', async t => {
  const { api, pair, paths, controller } = fixture(t);
  controller.describe = async id => ({ owned:id === 'bridge' });
  await assert.rejects(api.apply({action:'reuse',id:api.preview(pair).id}), /停止当前托管/);
  assert.equal(fs.existsSync(paths.configFile), false);
});

test('explicit fresh install copies bundled runtime only after path confirmation', async t => {
  const { api, getSettings, dir } = fixture(t);
  const assets = path.join(dir,'assets');
  const target = path.join(dir,'fresh');
  getSettings().snowlumaRoot = target;
  const original = process.resourcesPath;
  process.resourcesPath = assets;
  try {
    for (const file of ['index.mjs','node.exe','config/webui.json','data/test','logs/output']) {
      put(assets, path.join('SnowLuma',file),'fixture');
    }
    await assert.rejects(api.apply({action:'fresh',snowlumaRoot:dir}), /路径已改变/);
    assert.equal(fs.existsSync(target),false);
    const result = await api.apply({action:'fresh',snowlumaRoot:target,licenseAccepted:true});
    assert.equal(result.copied,true);
    assert.deepEqual(fs.readdirSync(target).sort(),['index.mjs','node.exe']);
  } finally {
    if (original === undefined) delete process.resourcesPath;
    else process.resourcesPath = original;
  }
});
