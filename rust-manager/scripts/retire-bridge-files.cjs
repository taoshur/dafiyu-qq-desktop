'use strict';
// Exact files shipped by the 2.1.0 standard installer. Never touch a linked
// directory, a customized copy or the user's separate QQ Bridge project.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const retired = {
  "dsh/agent-presets/qq-chat/agent.cordis.yml": "dd25f235519201a747766736e041c85ff1a39f5cdb10fef9a053a245c11b5f58",
  "dsh/agent-presets/qq-chat/preset.yml": "6e1543e151111772452cd70ca5330041228c4305ede85d060efe3633db072aaf",
  "dsh/agent-presets/qq-chat/qq-tool-restrict.mjs": "3f69e5b495c803e1097b458cf26096062ec65477178ff3d2de01acde89dea239",
  "plugins/qq-agent-presets/presets/qq-chat.patch.yml": "379979f86b4ecfb22348c12a5e86bbd9a7f77d89b1131a3efbc9ddb38d1cae2a",
  "plugins/qq-mode-console/cordis.patch.yml": "fb564b0157cebcd0253af221e2380b99afba60884bf635447336025de7f7c5d6",
  "plugins/qq-mode-console/lib/index.js": "968ed9f71ea43cb488d13e7cdf8b143707efe6befc5d8a8fbf2a7e54dfc25a2b",
  "plugins/qq-mode-console/package.json": "85770956f4b5ef5a2ae655aa010f49d6d41158fd9f9785146cc044c05713ef8b",
  "src/core/session-router.mjs": "a977252d1e2e402c1c68e5f8c974ed1f427622028c30476d229eb4d6aab1f98b",
  "src/core/session-router.test.mjs": "eb2a4d29b1ced6fbea8d7ae7770db2d71ea6f12aa34e4a903c4109e73c99534d"
};

// SHA-256 inventory of files removed from the published 4.9.0 standard
// installer (C62908EAB1F3E14229879E5784BDDE8DB906AC639D81B9EE01EBFA1A9FE5C2FF).
// Only bundled resources are in scope. Do not enter user projects.
const obsolete = require('./retired-4.9.json');
function retire(root) {
  root = path.resolve(root);
  if (fs.lstatSync(root).isSymbolicLink()) return;
  const resources = path.join(root, 'resources');
  const candidates = Object.entries(retired).map(([name, hash]) => ['qq-bridge/' + name, hash]);
  candidates.push(...Object.entries(obsolete));
  // Only the two unmodified installer templates from v4.13.0-r2.
  // Leave a bridge with in-place user data alone, even if the card is stock.
  const bridge = path.join(resources, 'qq-bridge');
  if (!['config.json', 'state'].some(name => fs.existsSync(path.join(bridge, name)))) {
    candidates.push(
      ['qq-bridge/roles/傲娇助手.md', '0139577b299e549d3fa4e04aaa701a87f5b58fad044b437db8969fad2e60b708'],
      ['qq-bridge/roles/小鲸鱼.md', 'cf75ed1eb420e59544a06421108a6582f51ccc51c1f8f1d7fff92f3b003c0d2c']
    );
  }
  const dirs = new Set();
  for (const [name, hash] of candidates) {
    if (name.includes('\\') || name.includes(':') || name.split('/').some(p => !p || p === '.' || p === '..')) continue;
    try {
      let file = root;
      for (const part of ['resources', ...name.split('/')]) {
        file = path.join(file, part);
        if (fs.lstatSync(file).isSymbolicLink()) throw new Error('linked path');
      }
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024 || stat.nlink !== 1) continue;
      if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== hash) continue;
      fs.unlinkSync(file);
      for (let dir = path.dirname(file); dir.startsWith(resources + path.sep); dir = path.dirname(dir)) {
        dirs.add(dir);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('Kept previous file:', name);
    }
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    try { fs.rmdirSync(dir); } catch { /* Preserve nonempty folders. */ }
  }
}

if (require.main === module) {
  const root = path.resolve(process.argv[2]);
  if (!fs.lstatSync(root).isSymbolicLink() && fs.existsSync(path.join(root, 'dafiyu-rs.exe'))) {
    retire(root);
  }
}
module.exports = { retire, retired, obsolete };
