'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { dependency, bridge, python } = require('./runtime-files.cjs');

test('retain the README when there is no separate license and keep notices in test trees', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-notices-'));
  const license = path.join(root, 'LICENSE.md');
  t.after(() => {
    if (fs.existsSync(license)) fs.unlinkSync(license);
    fs.rmdirSync(root);
  });
  assert.ok(dependency('example', 'README.md', root));
  fs.writeFileSync(license, 'test');
  assert.ok(!dependency('example', 'README.md', root));
  for (const file of ['LICENSE.md', 'tests/NOTICE', 'examples/COPYING', 'tests/third-party.md']) {
    assert.ok(dependency('example', file, root), file);
  }
});

test('node-pty keeps the Windows x64 runtime and license files only once', () => {
  const base = 'third_party/conpty/1.25.260303002/';
  for (const file of ['OpenConsole.exe','conpty.dll']) {
    for (const arch of ['arm64','x64']) assert.ok(!dependency('node-pty',base+'win10-'+arch+'/'+file));
    assert.ok(dependency('node-pty','prebuilds/win32-x64/conpty/'+file));
    assert.ok(dependency('other',base+'win10-x64/'+file));
  }
  assert.ok(dependency('node-pty',base+'win10-arm64/NOTICE'));
});

test('resolve nested and scoped packages and preserve server entry points', () => {
  const root = path.resolve('node_modules');
  const keep = name => bridge(root, path.join(root, name));
  for (const file of ['x/src/main.ts', 'openai/index.js', 'x/node_modules/@google/genai/dist/node/index.mjs',
    '@google/genai/dist/node/index.cjs', 'x/dist/native.node', 'x/package.json']) {
    assert.ok(keep(file), file);
  }
  for (const file of ['openai/src/main.ts', 'x/node_modules/@google/genai/dist/web/index.mjs',
    '@anthropic-ai/sdk/src/index.ts', 'x/dist/index.js.map', 'x/tests/index.js']) {
    assert.ok(!keep(file), file);
  }
});

test('keep Python runtime dependencies and remove generated caches and known development files', () => {
  const root = path.resolve('python');
  const keep = name => python(root, path.join(root, 'Lib/site-packages', name));
  for (const file of ['win32/win32api.pyd', 'win32com/client/__init__.py', 'win32/test/LICENSE', 'lxml/etree.pyd']) {
    assert.ok(keep(file), file);
  }
  for (const file of ['win32/test/test.py', 'lxml/includes/etree.h', 'x/__pycache__/a.pyc']) {
    assert.ok(!keep(file), file);
  }
});
