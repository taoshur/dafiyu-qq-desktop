'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(__dirname + '/../ui/app.js','utf8');
const view = fs.readFileSync(__dirname + '/../ui/pages/services.js','utf8');
const slice = (from, to) => source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)+1));
const implementation = slice('const homePanels =','function panelPage(') +
  slice('const serviceWatch =', 'async function refreshControl()') +
  slice('async function refresh(showSpin', 'function updateLogMetaOnly()');
const tick = () => new Promise(done => setImmediate(done));
function setup(full=false) {
  const c = {
    document: {hidden:false}, state: {page:'services',control:{enabled:true}}, timers:new Map(),
    bridgeDiagnostics:()=>"",renders:0,clock:{},checks:0,slowChecks:0,events:[],stateText: String, esc: String,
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
  vm.runInNewContext(view+'\n'+(full?'':implementation),c);
  return c;
}
test('entry, unchanged status, startup, hide, restore and leave', async ()=>{
  const c=setup();
  c.syncServiceWatch(); await c.fire(0);
  assert.equal(c.checks,1);
  const count=c.renders;
  await c.fire(800);
  assert.equal(c.renders,count);
  assert.ok(c.clock.textContent);
  assert.equal(c.slowChecks,1);
  c.api.serviceSnapshot=async()=>c.snapshot(3,'starting');
  await c.fire(800);
  assert.equal(c.renders,count+1);
  await c.fire(450);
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
  let reads=0;
  c.api.memoryStatus=async(mode,quick)=>{reads++;assert.equal(mode,'prod');assert.equal(quick,true);return {counts:{messages:5}}};
  const initial=c.refresh(false);
  assert.equal(reads,1);
  c.state.page='services'; c.syncServiceWatch(); await c.fire(0);
  finish(c.snapshot(999)); await initial;
  assert.equal(c.state.snap.at,1);
  assert.equal(c.state.memoryOverview,undefined);
});
test('probe errors recover, slow task queries cannot block UI, failed commands recheck',async()=>{
  const c=setup();
  c.api.startupStatus=()=>new Promise(()=>{});
  c.api.serviceSnapshot=async()=>{throw Error('offline');};
  await c.refresh(false);assert.match(c.state.error,/offline/);
  c.api.serviceSnapshot=async()=>c.snapshot(5);
  await c.fire(800);assert.equal(c.state.error,null);
  await assert.rejects(c.runServiceAction('bridge','正在启动…',async()=>{throw Error('failed');}));
  assert.equal(c.state.serviceAction,null);
  await c.fire(0);
  assert.equal(c.state.snap.at,5);
});

test('listener watch enabled only on a visible services page',async()=>{
  const c=setup(), toggles=[];
  c.api.watchServices=async value=>toggles.push(value);
  c.syncServiceWatch();
  c.document.hidden=true; c.syncServiceWatch();
  c.document.hidden=false; c.syncServiceWatch();
  c.state.page='overview'; c.syncServiceWatch();
  assert.deepEqual(toggles,[true,false,true,false]);
});
test('unchanged logs skip rendering and stale responses are ignored',async()=>{
  let resolve;
  const state={page:'logs',logs:{source:'bridge',lines:2,follow:true}};
  const c={state,renders:0,renderLogBody(){c.renders++},api:{logsTail:async()=>({source:'bridge',lines:['ok'],limit:2})}};
  vm.runInNewContext(slice('let logRequest =','async function refreshDiary'),c);
  await c.loadLogs();
  c.api.logsTail=async({previous})=>({unchanged:previous.limit===2});
  await c.loadLogs(true,true);
  assert.equal(c.renders,1);
  c.api.logsTail=()=>new Promise(done=>{resolve=done});
  const old=c.loadLogs();
  state.logs.source='activity';
  resolve({source:'bridge',lines:['stale']}); await old;
  assert.equal(c.renders,1);
  assert.equal(state.logs.data.lines[0],'ok');
});

test('performance refresh shares a request, breaks gaps and stops after navigation',async()=>{
 const live={innerHTML:'',querySelector:()=>null};let finish;let requests=0;
 const c={state:{page:'performance'},document:{hidden:false,addEventListener(){},getElementById(){return live}},
   setTimeout(){c.timer=true;return 1;},clearTimeout(){c.timer=false;},esc:String,
   api:{performanceReport(){requests++;return new Promise(r=>{finish=r})}}};
 vm.runInNewContext(fs.readFileSync(__dirname+'/../ui/pages/performance.js','utf8'),c);
 const req=c.refreshPerformance(),also=c.refreshPerformance();await tick();
 assert.equal(requests,1);
 const current={at:300000,qq:{label:'在线'},mb:54.2,cpu:0.2,timings:{total:{meanMs:460,p95Ms:820}},stats:{routed:4,sent:3},groups:{bridge:{count:2,mb:45,cpu:0.12}}};
 finish({current,history:[[60000,24,0.1],[120000,53,1],[300000,54,0.3]],memory:{ok:true,missing:2,duplicates:3,conflicts:1}});
 await Promise.all([req,also]);assert.equal(c.timer,true);
 for(const x of ['进程树私有内存合计','占用最多 · QQ Bridge 45 MiB','75.0%','460 ms','缺少主体 QQ 2 条','820'])assert.ok(live.innerHTML.includes(x));
 assert.doesNotMatch(live.innerHTML,/undefined|NaN/);
 assert.match(live.innerHTML,/M[\d.,]+h0\.5\s*L[\d.,]+\s*M/);
 const old=live.innerHTML;const late=c.refreshPerformance();await tick();c.state.page='logs';finish({isolated:true});await late;
 assert.equal(live.innerHTML,old);assert.equal(c.timer,false);
});

test('overview overlaps independent reads and commits only one fast render',async()=>{
  const c=setup();
  c.state.page='overview';
  let finish;
  c.api.snapshot=()=>new Promise(resolve=>{finish=resolve});
  c.isFormInteractionActive=()=>false;
  c.api.memoryStatus=async()=>({ok:true});
  let control=0;
  c.api.controlState=async()=>{control++;return {ok:true}};
  const pending=c.refresh(false);
  assert.equal(control,1);assert.equal(c.slowChecks,0,"home does not probe the watchdog");
  finish(c.snapshot(7));await pending;
  assert.equal(c.renders,1);assert.equal(c.state.control.ok,true);
  assert.equal(c.timers.size,0);
});

function deferredEmbed() {
  const calls = [];
  let finish;
  const c = {
    state:{page:'embed',embed:{service:'snowluma'}},
    render(){},async placeEmbed(){},
    api:{
      embedShow(service){
        calls.push(service);
        if(service==='snowluma') return new Promise(resolve => { finish = resolve; });
        return Promise.resolve({ok:true,running:true,service});
      },
      async embedHide(){ calls.push('hide'); }
    }
  };
  vm.runInNewContext(slice('let embedRevision','async function copyDeepSeekPrompt()'),c);
  return {c,calls,resolve:value=>finish(value)};
}

test('switching consoles waits for hide and ignores a stale error, then reloads', async()=>{
  const {c,calls,resolve}=deferredEmbed();
  const first=c.syncEmbed();
  await tick();
  c.state.embed.service='bridge';
  c.hideEmbed();
  const second=c.syncEmbed();
  resolve({ok:false,reason:'stale'});
  await Promise.all([first,second]);
  assert.deepEqual(calls,['snowluma','hide','bridge']);
  assert.equal(c.state.embed.error,null);
  assert.equal(c.state.embed.result.service,'bridge');
  assert.equal(c.state.embed.busy,false);
  await c.syncEmbed();
  assert.deepEqual(calls,['snowluma','hide','bridge','bridge']);
});

test('leaving service web page during load closes the pending child',async()=>{
  const {c,calls,resolve}=deferredEmbed();
  const first=c.syncEmbed();
  await tick();
  c.state.page='services';
  const hidden=c.hideEmbed();
  resolve({ok:true,running:true,service:'snowluma'});
  await Promise.all([first,hidden]);
  assert.deepEqual(calls,['snowluma','hide']);
  assert.equal(c.state.embed.result,null);
  assert.equal(c.state.embed.busy,false);
});

test('phase separates recovery, QQ login, queue activity and readiness',()=>{
  const c=setup(),b={id:'bridge',state:'running'};
  assert.equal(c.servicePhase({...b,recovering:true},{}),'恢复中');
  assert.equal(c.servicePhase(b,{qq:{needsLogin:true}}),'等待登录');
  assert.equal(c.servicePhase(b,{qq:{state:'offline'}}),'连接中');
  assert.equal(c.servicePhase(b,{qq:{state:'ready'},residentEngine:{queuedWork:1}}),'忙碌');
  assert.equal(c.servicePhase(b,{qq:{state:'ready'}}),'在线');
  const host={id:'dsh',state:'stopped'};
  const embedded={plan:[{id:'dsh',embedded:true}],services:[host,b]};
  assert.equal(c.servicePhase(host,embedded),'待命');
  assert.equal(c.servicePhase(host,{...embedded,services:[host]}),'随回复服务启动');
  assert.equal(c.servicePhase({...host,state:'running'},embedded),'在线');
});
test('stop batch pauses before busy bridge, skips external services and checks ownership again',async()=>{
  const c=setup();
  const services=['snowluma','dsh','bridge'].map(id=>({id,name:id,state:'running',owned:id!=='dsh'}));
  c.state.snap={services,plan:[]};
  c.state.control.records={bridge:{pid:1,startMs:5},snowluma:{pid:2,startMs:6},dsh:{pid:3,startMs:7}};
  c.toast=()=>{};
  c.showModal=o=>{c.dialog=o};
  const calls=[];
  c.api.controlStop=async(id,force,confirmed)=>{
    calls.push([id,force,confirmed]);
    return confirmed?{ok:true}:{needsConfirm:true,reason:'busy'};
  };
  vm.runInNewContext(slice('function askStopManaged()', 'async function retryProfile()'),c);
  c.askStopManaged();
  await c.dialog.onConfirm();
  assert.equal(calls.length,1);
  assert.equal(c.dialog.confirmText,'仍然停止');
  c.state.control.records.snowluma.startMs++;
  await c.dialog.onConfirm();
  assert.deepEqual(calls,[['bridge',false,false],['bridge',false,true]]);
  assert.equal(c.state.batchStop,null);
});
test('migration and read errors cannot render as an empty memory database',()=>{
  const c=setup();
  vm.runInNewContext(fs.readFileSync(__dirname+'/../ui/pages/overview.js','utf8'),c);
  const v={exists:true,counts:{facts:0,events:0,pending:0,messages:0}};
  assert.match(c.overviewMemory(v,{state:'blocked'}),/迁移暂停/);
  assert.match(c.overviewMemory({...v,error:'private'}),/读取失败/);
  assert.match(c.overviewMemory({...v,exists:false}),/未连接/);
  assert.match(c.overviewMemory(v),/未查到/);
  assert.match(c.overviewMemory(null),/统计/);
  assert.equal(c.migrationCounts({original:'SECRET',messages:3}).includes('SECRET'),false);
});

test('home exposes reply controls only for a managed session and preserves existing login state',()=>{
  const c=setup();
  Object.assign(c,{onboardingDismissed:()=>true,bridgeDiagnostics:()=>''});
  c.api.pauseReplies=()=>{};
  Object.assign(c.state,{bili:{},douyin:{},setup:{},memoryOverview:{todayReceived:8},control:{enabled:true,records:{bridge:{pid:7,startMs:88}}}});
  vm.runInNewContext(fs.readFileSync(__dirname+'/../ui/pages/overview.js','utf8'),c);
  const snap={qq:{state:'ready'},residentEngine:{paused:false,replyEnabled:true},services:[{id:'bridge',state:'running',owned:true}]};
  assert.match(c.overview(snap),/暂停回复/);
  snap.residentEngine.paused=true;
  assert.match(c.overview(snap),/恢复回复/);
  snap.services[0].owned=false;
  assert.doesNotMatch(c.overview(snap),/id="home-pause"|data-control-restart/);
  snap.qq={state:'offline',needsLogin:true};
  assert.match(c.overview(snap),/data-open-page="login"/);
  c.state.info={safeMode:true};
  assert.doesNotMatch(c.overview(snap),/id="home-login"/);
});

test('dedicated pages keep the intended local service and subpage, never an arbitrary URL',async()=>{
  const {c,calls}=deferredEmbed();
  c.api.embedShow=async(service,panel)=>{calls.push([service,panel]);return {ok:true,running:true}};
  for(const [page,panel] of [['login',''],['behavior','social-v2'],['sessions','sessions'],['access','access'],['persona','persona'],['slang','slang'],['usage','usage']]){
    c.state.page=page;
    const service=page==='login'?'snowluma':'bridge';
    c.state.embed.service=service;
    await c.syncEmbed();
    assert.deepEqual(calls.pop(),[service,panel]);
  }
  c.state.page='https://example.invalid/';
  await c.syncEmbed();
  assert.equal(calls.length,0);
});

function withNotifications() {
  const c=setup(true), visible=new Set();
  const notice={classList:{add:key=>visible.add(key),remove:key=>visible.delete(key)}};
  c.document.addEventListener=()=>{};
  c.window={dafiyu:c.api};
  c.$=id=>id==='toast'?notice:c.clock;
  const render=c.render;
  // Execute the shipped renderer, including its real toast and control handlers.
  vm.runInNewContext(source.replace(/boot\(\);\s*$/, 'globalThis.state=state;'),c);
  c.render=render;
  c.state.page='services';
  c.state.control.enabled=true;
  const dismiss=()=>{
    const timers=[...c.timers].filter(([,ms])=>ms===4200);
    assert.equal(timers.length,1);
    assert(visible.has('show'));
    timers[0][0]();
    assert(!visible.has('show'));
  };
  return {c,notice,dismiss};
}

test('manual start reaches control once, then clears the completion notice',async()=>{
  const {c,notice,dismiss}=withNotifications();
  let finish, calls=0;
  c.api.controlStart=id=>{
    calls++;
    assert.equal(id,'bridge');
    return new Promise(resolve=>{finish=resolve});
  };
  const starting=c.startService('bridge');
  await tick();
  assert.equal(calls,1);
  assert.equal(c.state.serviceAction.id,'bridge');
  assert.match(c.servicesPage(c.snapshot(1,'stopped')),/正在启动/);
  finish({ok:true,record:{pid:123}});
  await starting;
  assert.equal(c.state.serviceAction,null);
  assert.equal(c.state.snap.services[0].state,'running');
  assert.match(notice.textContent,/已启动.*123/);
  dismiss();
});

test('restart continues after stop and replaces older notices even on startup error',async()=>{
  const {c,notice,dismiss}=withNotifications(),calls=[];
  c.toast('上一条提示');
  c.api.controlStop=async id=>{calls.push('stop '+id);return {ok:true}};
  c.api.controlStart=async id=>{calls.push('start '+id);throw new Error('端口占用')};
  await c.stopService('bridge',{thenStart:true});
  assert.deepEqual(calls,['stop bridge','start bridge']);
  assert.match(notice.textContent,/启动失败.*端口占用/);
  assert.equal(c.state.serviceAction,null);
  dismiss();
});

test('stable service probes slow down and a native change bypasses the delay',async()=>{
 for (const [resourceMode,delay] of [['balanced',2400],['eco',5000],['performance',1200]]) {
  const c=setup(), fast=resourceMode==='eco'?1800:800;
  c.state.settings={resourceMode};
  await c.refreshServices(); await c.fire(fast); await c.fire(fast);
  assert.deepEqual([...c.timers.values()],[delay]);
  c.api.serviceSnapshot=async()=>c.snapshot(4,'starting');
  await c.refreshServices();
  assert.equal(c.state.snap.at,4);
  assert.deepEqual([...c.timers.values()],[450]);
  c.api.serviceSnapshot=async()=>c.snapshot(5,'running');
  await c.fire(450);
  assert.deepEqual([...c.timers.values()],[fast]);
 }
});

test('service summary pauses only a managed reply service and keeps ports available',()=>{
 const c=setup(),s=c.snapshot(1);
 c.api.pauseReplies=()=>{};
 s.residentEngine={paused:false,replyEnabled:true};
 c.state.control.records={bridge:{pid:22,startMs:1000}};
 assert.doesNotMatch(c.servicesPage(s),/id="home-pause"/);
 s.services[0].owned=true;
 assert.match(c.servicesPage(s),/id="home-pause"[^>]*>暂停回复/);
 assert.match(c.servicesPage(s),/连接端口与进程/);
 s.residentEngine.paused=true;
 assert.match(c.servicesPage(s),/id="home-pause"[^>]*>恢复回复/);
 c.state.info={safeMode:true};
 assert.doesNotMatch(c.servicesPage(s),/id="home-pause"/);
});

test('weekly chart includes seven local days and rejects malformed counts',()=>{
 const c=setup();
 vm.runInNewContext(fs.readFileSync(__dirname+'/../ui/pages/overview.js','utf8'),c);
 const report={day:'2027-01-02',weekRequests:[0,1,2,3,4,5,6]};
 const html=c.homeWeek(report);
 assert.match(html,/12\/27/);
 assert.match(html,/今天 · 6 次/);
 assert.equal(html.match(/class="week-col"/g).length,7);
 assert.equal(c.homeWeek({...report,weekRequests:[0,-1,2,3,4,5,6]}),'');
 assert.equal(c.homeWeek(null),'');
});
test('on-demand DSH has no independent online requirement on either page',()=>{
 const c=setup();
 Object.assign(c.state,{bili:{},douyin:{},setup:{},settings:{onboardingDismissed:true},control:{enabled:true,records:{}}});
 Object.assign(c,{serviceCheckedAt:()=>'',onboardingDismissed:()=>true});
 vm.runInNewContext(fs.readFileSync(__dirname+'/../ui/pages/overview.js','utf8'),c);
 const plan=['snowluma','bridge','dsh'].map(id=>({id,name:id,embedded:id==='dsh'}));
 const snap={plan,qq:{state:'ready'},services:plan.map(p=>({...p,state:p.embedded?'stopped':'running'}))};
 assert.match(c.overview(snap),/2\/2 个组件在线/);
 assert.match(c.servicesPage(snap),/2\/2 组件在线/);
 plan[2].embedded=false;
 assert.match(c.overview(snap),/2\/3 个组件在线/);
 assert.match(c.servicesPage(snap),/2\/3 组件在线/);
});
