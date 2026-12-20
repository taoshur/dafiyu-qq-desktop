'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { createPaths, loadSettings } = require('../src/main/paths');
const { createMigration } = require('../src/main/migration');
const { canUpgrade } = require('../src/main/bridge-safety');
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
  const source = path.join(dir, 'vendor', 'bridge');
  const paths = createPaths(path.join(dir, 'desktop'));
  for (const f of ['node.exe','index.mjs','data/test','config/webui.json']) put(snow, f, 'login-fixture');
  put(root, 'package.json', { name:'qq-bridge', version:'0.2.0-r4' });
  put(root, 'src/bridge.js', 'local edits');
  put(root, 'roles/owner.md', 'private-role');
  put(root, 'config.json', { token:'private-token', socialV2:{ memory:{ dbPath:'state/custom.db' } } });
  put(root, 'state/token', 'preserve');
  db = new DatabaseSync(path.join(root, 'state/custom.db'));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE facts(body TEXT); INSERT INTO facts VALUES('private-fact')");
  put(source, 'package.json', { name:'qq-bridge', version:'0.2.0-r4-custom.9' });
  put(source, 'src/bridge.js', 'new');
  put(source, 'src/extra.js', 'added');
  for (const f of ['config.json','state/token','roles/owner.md']) put(source, f, 'do not copy');
  const pair = { repoRoot: root, snowlumaRoot: snow };
  let settings = { ...loadSettings(paths), ownerTitle:'原称呼', dshExe:path.join(dir, 'absent.exe') };
  const controller = { withBridgeMaintenance: async (folder, fn) => {
    assert.equal(folder, root);
    return fn({ wasRunning:false });
  } };
  const getSettings = () => settings;
  const api = createMigration({ paths, source, getSettings, setSettings: s => { settings = s; },
    log() {}, resetCache() {}, controller });
  api.record(Object.entries(pair).map(([key, location]) => ({ key, location })));
  return { api, paths, pair, root, source, snow, dir, getSettings, controller, db };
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

test('offline upgrade previews changes, backs up WAL and protects credentials, roles and login', async t => {
  const { api, root, snow, pair } = fixture(t);
  const view = api.preview(pair);
  assert.equal(view.upgradable, true, view.reason);
  assert.deepEqual(view.changed.sort(), ['package.json', path.join('src','bridge.js')]);
  assert.deepEqual(view.added, [path.join('src','extra.js')]);
  const { backup, restarted } = await api.apply({ action:'upgrade', id:view.id });
  assert.equal(restarted, false);
  assert.equal(read(root, 'src/bridge.js'), 'new');
  assert.equal(read(backup, 'src/bridge.js'), 'local edits');
  for (const f of ['config.json','roles/owner.md']) assert.equal(read(backup,'.migration/personal/' + f), read(root,f));
  assert.equal(read(snow,'data/test'), 'login-fixture');
  assert.equal(read(root,'state/token'), 'preserve');
  const saved = new DatabaseSync(path.join(backup,'.migration/memory.db'), {readOnly:true});
  try { assert.equal(saved.prepare('SELECT * FROM facts').get().body, 'private-fact'); }
  finally { saved.close(); }
  assert.equal(api.preview(pair).upgradable, false);
});

test('unknown fork, newer local versions and duplicate releases are never overwritten', async t => {
  for (const v of ['0.2.0', '0.2.0-r4-custom.9','0.2.0-r4-custom.10','0.2.0-r10','0.0.0','fork-x']) {
    assert.equal(canUpgrade(v, '0.2.0-r4-custom.9'), false);
  }
  const { api, pair, root } = fixture(t);
  put(root, 'package.json', { name:'qq-bridge', version:'fork-x' });
  const { id, upgradable } = api.preview(pair);
  assert.equal(upgradable,false);
  await assert.rejects(api.apply({action:'upgrade', id}), /不支持/);
  await api.apply({action:'reuse', id});
});

test('reject edits after user preview and missing dependencies', async t => {
  const { api, root, source, pair, paths } = fixture(t);
  const { id } = api.preview(pair);
  put(root,'src/bridge.js','changed after preview');
  await assert.rejects(api.apply({ action:'upgrade', id }), /变化/);
  assert.equal(read(root,'src/bridge.js'), 'changed after preview');
  assert.equal(fs.existsSync(paths.configFile),false);
  put(source,'package.json',{name:'qq-bridge',version:'0.2.0-r4-custom.9',dependencies:{missing:'1'}});
  assert.match(api.preview(pair).reason,/缺少新版依赖/);
});

test('upgrade failure after copy restores old code and desktop selection', async t => {
  const { api, root, pair, controller, paths, getSettings } = fixture(t);
  const old = getSettings();
  let starts = 0;
  controller.withBridgeMaintenance = async (_, fn) => fn({ wasRunning:true, start: async () => {
    if (++starts === 1) {
      assert.equal(read(root,'src/bridge.js'), 'new');
      throw new Error('test startup failure');
    }
  } });
  await assert.rejects(api.apply({action:'upgrade', id:api.preview(pair).id}), /test startup failure/);
  assert.equal(starts,2);
  assert.equal(getSettings(),old);
  assert.equal(fs.existsSync(paths.configFile), false);
  assert.equal(read(root,'src/bridge.js'),'local edits');
  assert.equal(fs.existsSync(path.join(root,'src/extra.js')),false);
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

test('an incoming file cannot replace a custom memory database', t => {
  const { api, pair, root, source } = fixture(t);
  put(root,'config.json',{socialV2:{memory:{dbPath:'custom.db'}}});
  put(source,'custom.db','collision');
  const view = api.preview(pair);
  assert.equal(view.upgradable,false);
  assert.match(view.reason,/冲突/);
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
    const result = await api.apply({action:'fresh',snowlumaRoot:target});
    assert.equal(result.copied,true);
    assert.deepEqual(fs.readdirSync(target).sort(),['index.mjs','node.exe']);
  } finally {
    if (original === undefined) delete process.resourcesPath;
    else process.resourcesPath = original;
  }
});
