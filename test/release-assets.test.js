'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { getSingingStatus } = require('../src/main/singing');
const base = path.join(__dirname, '..');
const bridge = path.join(base, 'vendor/qq-bridge');
const engine = path.join(base, 'engines/singing');

test('vendored Bridge resolves local imports and exposes its component version', () => {
  const src = path.join(bridge, 'src');
  for (const name of fs.readdirSync(src, { recursive: true }).filter(n => /\.(?:m?js)$/.test(n))) {
    const file = path.join(src, name);
    for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(file), spec)), name + ' -> ' + spec);
    }
  }
  const main = fs.readFileSync(path.join(src, 'bridge.js'), 'utf8');
  assert.match(main, /fixedSingingProtocol:\s*BRIDGE_PACKAGE/);
  assert.match(main, /bridgeVersion:\s*BRIDGE_PACKAGE\.version/);
  assert.equal(require('../vendor/qq-bridge/package.json').dafiyuCapabilities.fixedSinging, 1);
});

test('public renderer uses external audio and models and keeps automatic and fallback code', () => {
  for (const name of ['cover.py', 'cover_rvc_v4.py', 'cover_transitions.py', 'dafiyu_render_1215/sing.py',
    'dafiyu_render_1219/__init__.py', 'dafiyu_render_1219/synth.py', 'dafiyu_render_1219/master.py']) {
    const text = fs.readFileSync(path.join(engine, name), 'utf8');
    assert.doesNotMatch(text, /[a-f0-9]{64}|approved\.mp3|翻唱基准|[A-Z]:\\Users\\/i);
  }
  assert.equal(require('../engines/singing/engine.json').renderer, 'seed-svc-dual');
});

test('manager checks public model requirements without requiring private RVC weights', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-public-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(file, text = '') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const installDir = path.join(root, 'engine');
  write(path.join(root, 'config.json'), JSON.stringify({ socialV2: { singing: { enabled: true, installDir } } }));
  write(path.join(installDir, 'engine.json'), fs.readFileSync(path.join(engine, 'engine.json')));
  const status = () => getSingingStatus(root, { dshReady: true }, { state: 'ready' });
  assert.ok(status().missing.includes('models/seed-svc.pth'));
  for (const name of ['voice.wav','cover_rvc_v4.py','cover.py','cover_transitions.py','dafiyu_render_1215/__init__.py',
    'dafiyu_render_1219/__init__.py','Seed-VC/inference.py','tools/audiocpp_cli.exe','models/seed-svc.yaml',
    'models/seed-svc.pth','models/sep/kara2_cuda_fp16.ts','models/sep/foxjoy_cuda_fp16.ts','models/sep/bs-roformer-ep368-q8_0.gguf']) {
    write(path.join(installDir, name));
  }
  for (const name of ['src/dafiyu-cover.js','src/music-source.js','src/send-cover-file.js','tools/rvc-venv/Scripts/python.exe']) write(path.join(root,name));
  assert.deepEqual(status().missing, []);
  assert.equal(status().state, 'ready');
});

test('Rust release versions, bridge template and standard installer agree', () => {
  const app = require('../package.json');
  const tauri = require('../rust-manager/tauri.conf.json');
  const bundled = require('../vendor/qq-bridge/package.json');
  const config = require('../vendor/qq-bridge/config.example.json');
  assert.equal(app.version, tauri.version);
  assert.equal(require('../package-lock.json').packages[''].version, tauri.version);
  for (const file of ['Cargo.toml', 'core/Cargo.toml']) {
    const raw = fs.readFileSync(path.join(base, 'rust-manager', file), 'utf8');
    assert.equal(/^version\s*=\s*"([^"]+)"/m.exec(raw)?.[1], tauri.version);
  }
  const nsis = fs.readFileSync(path.join(base, 'rust-manager/installer.nsi'), 'utf8');
  const installerVersion = /^!define DAFIYU_VERSION "([^"]+)"/m.exec(nsis)?.[1];
  assert.equal(installerVersion, tauri.version);
  const metadata = nsis.replaceAll('${DAFIYU_VERSION}', installerVersion);
  assert.ok(metadata.includes('VIProductVersion "' + tauri.version + '.0"'));
  assert.ok(metadata.includes('VIAddVersionKey "FileVersion" "' + tauri.version + '"'));
  assert.ok(metadata.includes('"DisplayVersion" "' + tauri.version + '"'));
  assert.ok(metadata.includes('Name "大肥鱼管理器 ' + tauri.version + ' · Rust 标准完整版"'));
  assert.ok(metadata.includes('欢迎安装大肥鱼管理器 ' + tauri.version + ' Rust 标准完整版'));
  assert.equal(require('../vendor/qq-bridge/package-lock.json').packages[''].version, bundled.version);
  assert.equal(require('../src/main/install-catalog').catalogFor('bridge').version, 'v' + bundled.version);
  assert.equal(config.ownerQQ, null);
  assert.equal(config.socialV2.fastPath.apiKey, '');
  assert.equal(config.snowluma.accessToken, '');
  assert.equal(config.dsh.authToken, '');
});
