'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { retire, obsolete } = require('../rust-manager/scripts/retire-bridge-files.cjs');

test('4.9 inventory is restricted to retired bundled dependencies', () => {
  assert.equal(Object.keys(obsolete).length, 2434);
  for (const [name, digest] of Object.entries(obsolete)) {
    assert.match(name, /^(compat\/src\/main\/douyin\/adapters\/mock\.js$|python\/Lib\/site-packages\/|qq-bridge\/node_modules\/)/);
    assert.ok(!name.includes('\\') && !name.includes(':') && !name.split('/').some(p => !p || p === '.' || p === '..'));
    assert.match(digest, /^[0-9a-f]{64}$/);
  }
});

test('upgrade removes exact old files, leaves edits, unknown files, hard links and linked directories intact', t => {
  const tmp = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(tmp, 'df-retire-'));
  t.after(() => {
    assert.equal(path.dirname(dir), tmp);
    assert.ok(!fs.lstatSync(dir).isSymbolicLink());
    fs.rmSync(dir, { recursive: true });
  });
  const root = path.join(dir, 'install');
  const packages = path.join(root, 'resources/python/Lib/site-packages');
  const tests = path.join(packages, 'jsonschema/tests');
  const sub = path.join(tests, 'typing');
  const demo = path.join(packages, 'win32com/demos');
  const external = path.join(dir, 'outside');
  for (const folder of [sub, path.dirname(demo), external]) fs.mkdirSync(folder, { recursive: true });
  const init = '__init__.py';
  const custom = path.join(tests, init);
  const original = path.join(sub, init);
  const unknown = path.join(tests, 'my-file.py');
  const hard = path.join(dir, 'other.py');
  const outside = path.join(external, init);
  fs.writeFileSync(custom, 'edited');
  fs.writeFileSync(original, '');
  fs.writeFileSync(unknown, '');
  fs.writeFileSync(outside, '');
  fs.linkSync(original, hard);
  fs.symlinkSync(external, demo, process.platform === 'win32' ? 'junction' : 'dir');
  retire(root);
  assert.ok(fs.existsSync(original));
  fs.unlinkSync(hard);
  retire(root);
  assert.ok(!fs.existsSync(sub));
  assert.equal(fs.readFileSync(custom, 'utf8'), 'edited');
  assert.ok(fs.existsSync(unknown));
  assert.ok(fs.existsSync(outside));
  assert.ok(fs.lstatSync(demo).isSymbolicLink());
});
