// Run identical loopback scenarios on both executables. Only aggregate timings
// and synthetic counts are printed. Do not inherit access to a user's bot.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const entry=fileURLToPath(new URL('./loopback.mjs',import.meta.url));
const resident=process.env.DF_TEST_RESIDENT==='1';
const run=full=>JSON.parse(execFileSync(process.execPath,[entry],{
  windowsHide:true,encoding:'utf8',env:{...process.env,DF_TEST_FAST:'1',DF_MATRIX:'1',DF_HOST:'1',DF_RESIDENT:full&&resident?'1':'0',DF_FULL:full?'1':'0'}
}))[0];
const stock=run(false);
const next=run(true);
for(const key of ['matrix','transcript','requests','memoryRows'])assert.deepEqual(next[key],stock[key],key);
assert.equal(next.engine.engine,resident?'rust-resident':'rust-full');
const summary=({readyMs,privateMiB,warmPrivateMiB,firstReceiptMs,secondReceiptMs,firstPairMs,cooperativeStopMs})=>({readyMs,privateMiB,warmPrivateMiB,firstReceiptMs,secondReceiptMs,firstPairMs,cooperativeStopMs});
console.log(JSON.stringify({fixture:'local-only',equal:['transcript','requests','memoryRows','matrix'],matrix:next.matrix,stock:summary(stock),full:summary(next),engine:next.engine},null,2));
