'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { scanInstallations } = require('../src/main/install-discovery');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dafiyu-install-discovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  async function write(relative) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'fixture');
    return file;
  }
  return { root, write };
}

test('finds custom paths with spaces, ranks a running bridge and marks existing configuration', async (t) => {
  const { root, write } = await fixture(t);
  const snowExe = await write('已有 SnowLuma/node.exe');
  await write('已有 SnowLuma/index.mjs');
  await write('已有 SnowLuma/config/webui.json');
  for (const dir of ['Running bridge', 'Older bridge', 'resources/qq-bridge']) {
    await write(dir + '/scripts/start-bridge.mjs');
    await write(dir + '/src/bridge.js');
    await write(dir + '/package.json');
  }
  await write('Older bridge/config.json');
  const dsh = await write('DSH/DeepSeek Harness.exe');
  const result = await scanInstallations({
    roots: [root],
    processes: [
      { exe: snowExe, cmdline: `"${snowExe}" index.mjs` },
      { exe: 'node.exe', cmdline: `node.exe "${path.join(root, 'Running bridge', 'scripts', 'start-bridge.mjs')}"` }
    ]
  });
  const bridges = result.filter((item) => item.key === 'repoRoot');
  assert.deepEqual(bridges.map((item) => path.basename(item.location)), ['Running bridge', 'Older bridge']);
  assert.equal(bridges[0].running, true);
  assert.equal(bridges[1].hasData, true);
  assert.deepEqual(result.filter((item) => item.key === 'snowlumaRoot'), [{
    key: 'snowlumaRoot', location: path.dirname(snowExe), running: true, hasData: true
  }]);
  assert.ok(result.some((item) => item.key === 'dshExe' && item.location === dsh));
});

test('a chosen search root can find a deeply nested installation', async (t) => {
  const { root, write } = await fixture(t);
  const base = 'a/b/c/d/old-snow';
  await write(base + '/node.exe');
  await write(base + '/index.mjs');
  assert.deepEqual(await scanInstallations({ roots: [root] }), []);
  assert.equal((await scanInstallations({ roots: [root], depth: 6 }))[0].location, path.join(root, base));
});
