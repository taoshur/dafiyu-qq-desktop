'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(__dirname + '/../ui/app.js','utf8');
const view = fs.readFileSync(__dirname + '/../ui/pages/services.js','utf8');
const slice = (from, to) => source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)+1));
const implementation = slice('const serviceWatch =', 'async function refreshControl()') +
  slice('async function refresh(showSpin', 'function updateLogMetaOnly()');
const tick = () => new Promise(done => setImmediate(done));
function setup() {
  const c = {
    document: {hidden:false}, state: {page:'services',control:{enabled:true}}, timers:new Map(),
    renders:0,clock:{},checks:0,slowChecks:0,events:[],stateText: String, esc: String,
    setTimeout(fn,ms) { c.timers.set(fn,ms);return fn; }, clearTimeout(fn) { c.timers.delete(fn); },
    $:()=>c.clock, render(){ c.renders++; c.events.push(c.state.snap?.at); },
    api: {
      serviceSnapshot: async () => c.snapshot(++c.checks),
      controlState: async () => c.state.control,
      watchdogStatus: async () => { c.slowChecks++;return null; },
      startupStatus: async () => null
    },
    snapshot:(at,status='running')=>({at,plan:[{id:'bridge'}],services:[{id:'bridge',state:status}]}),
    async fire(ms) {
      assert.equal(c.timers.size,1);
      const [[fn,delay]]=c.timers;
      assert.equal(delay,ms); c.timers.delete(fn); fn(); await tick();
    }
  };
  vm.runInNewContext(view+'\n'+implementation,c);
  return c;
}
test('entry, unchanged status, startup, hide, restore and leave', async ()=>{
  const c=setup();
  c.syncServiceWatch(); await c.fire(0);
  assert.equal(c.checks,1);
  const count=c.renders;
  await c.fire(2000);
  assert.equal(c.renders,count);
  assert.ok(c.clock.textContent);
  assert.equal(c.slowChecks,1);
  c.api.serviceSnapshot=async()=>c.snapshot(3,'starting');
  await c.fire(2000);
  assert.equal(c.renders,count+1);
  await c.fire(900);
  c.document.hidden=true; c.syncServiceWatch();
  assert.equal(c.timers.size,0);
  c.document.hidden=false; c.syncServiceWatch(); c.syncServiceWatch(); await c.fire(0);
  c.state.page='logs'; c.syncServiceWatch(); assert.equal(c.timers.size,0);
});
test('coalesce requests and reject an old response after an action',async()=>{
  const c=setup();
  c.state.snap=c.snapshot(1);
  let finish;
  c.api.serviceSnapshot=()=>new Promise(resolve=>{ finish=resolve; });
  const first=c.refreshServices();
  assert.equal(c.refreshServices(),first);
  await c.runServiceAction('bridge','正在停止…',async()=>{
    assert.match(c.servicesPage(c.state.snap),/正在停止/);
    assert.match(c.servicesPage(c.state.snap),/data-control-stop="bridge" type="button" disabled/);
  });
  c.api.serviceSnapshot=async()=>c.snapshot(3,'stopped');
  c.refreshServices();
  finish(c.snapshot(2)); await first;
  assert.equal(c.state.snap.at,3);
  assert.ok(!c.events.includes(2));
  assert.equal(c.timers.size,1);
});
test('slow overview request cannot overwrite a newer service result',async()=>{
  const c=setup();
  c.state.page='overview';
  let finish;
  c.api.snapshot=()=>new Promise(resolve=>{finish=resolve;});
  const initial=c.refresh(false);
  c.state.page='services'; c.syncServiceWatch(); await c.fire(0);
  finish(c.snapshot(999)); await initial;
  assert.equal(c.state.snap.at,1);
});
test('probe errors recover, slow task queries cannot block UI, failed commands recheck',async()=>{
  const c=setup();
  c.api.startupStatus=()=>new Promise(()=>{});
  c.api.serviceSnapshot=async()=>{throw Error('offline');};
  await c.refresh(false);assert.match(c.state.error,/offline/);
  c.api.serviceSnapshot=async()=>c.snapshot(5);
  await c.fire(2000);assert.equal(c.state.error,null);
  await assert.rejects(c.runServiceAction('bridge','正在启动…',async()=>{throw Error('failed');}));
  assert.equal(c.state.serviceAction,null);
  await c.fire(0);
  assert.equal(c.state.snap.at,5);
});
