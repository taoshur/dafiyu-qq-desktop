'use strict';
// No stale lock file on an interrupted render. The OS owns the pipe until close.
const net = require('node:net');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

async function withRenderSlot(work, waitMs = 90000) {
  const name = 'dafiyu-render-' + createHash('sha256').update(process.env.USERPROFILE || os.homedir()).digest('hex').slice(0,24);
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(os.tmpdir(), name + '.sock');
  const deadline = Date.now() + waitMs;
  for (;;) {
    const server = net.createServer(socket => socket.destroy());
    try {
      await new Promise((resolve,reject) => {
        server.once('error',reject);
        server.listen({path:address,exclusive:true},resolve);
      });
    } catch(error) {
      if (!['EADDRINUSE','EACCES'].includes(error.code)) throw error;
      if (Date.now() >= deadline) throw new Error('有其他绘画、翻唱或缓存整理任务，请稍后再试');
      await sleep(500);
      continue;
    }
    try { return await work(); }
    finally { await new Promise(done => server.close(done)); }
  }
}
async function gpuMemory() {
  if(process.platform!=='win32'||!path.isAbsolute(process.env.SystemRoot||''))return null;
  const exe=path.join(process.env.SystemRoot,'System32','nvidia-smi.exe');
  try {
    const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)(
      exe,['--query-gpu=memory.free,memory.total','--format=csv,noheader,nounits'],
      {windowsHide:true,timeout:2500,maxBuffer:4096});
    return stdout.trim().split(/\r?\n/).slice(0,8).map(line=>line.split(',').map(Number))
      .filter(row=>row.length===2&&row.every(Number.isSafeInteger)&&row[0]>=0&&row[1]>=row[0]&&row[1]>0);
  }catch{return null}
}
module.exports = { withRenderSlot,gpuMemory };
