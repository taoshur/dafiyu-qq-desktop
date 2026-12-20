'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
// Read-only memory view. The actual extraction/recall/lifecycle engine stays in
// qq-bridge; the desktop only queries or reviews the isolated test DB.
const memory = require('../../memory');

function readInWorker(operation, { settings, paths, ...query }) {
  const options = { ...query, settings: { repoRoot: settings.repoRoot }, paths: { memoryTestDb: paths.memoryTestDb } };
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'read-worker.js'), { workerData: { operation, options } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`记忆查询线程未返回结果（退出码 ${code}）`)));
  });
}

module.exports = {
  status: (options) => readInWorker('status', options),
  list: (options) => readInWorker('list', options),
  candidate: memory.getCandidate,
  initTestDb: memory.initTestDb,
  review: memory.reviewCandidate
};
