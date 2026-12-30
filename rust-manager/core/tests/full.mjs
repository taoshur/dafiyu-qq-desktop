// Native full-engine contract. No credentials, network calls, user directories or QQ actions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Script} from 'node:vm';
const root=path.resolve(process.env.DF_TEST_BUILD||fileURLToPath(new URL('../../stage',import.meta.url)),'resources');
const repo=path.join(root,'qq-bridge'),file=path.join(repo,'src/bridge.js');
const source=fs.readFileSync(file,'utf8').replaceAll('\r\n','\n');
const core=createRequire(import.meta.url)(path.join(repo,'src/dafiyu-core.node'));
const {assemble}=await import(pathToFileURL(path.join(root,'full-engine.mjs')));
const adapter=assemble(repo).values().next().value;
const oldFn=(src,a,b,fn,globals={})=>{
 const start=src.indexOf(a), end=src.indexOf(b,start+a.length);
 assert.ok(start>=0&&end>start,a);
 return new Script('(function(){'+src.slice(start,end)+'\nreturn '+fn+'})()').runInNewContext(globals);
};
const deps={core,QQ_FACE_NAMES:{'1':'微笑'},forwardIdFromData:(await import(pathToFileURL(path.join(repo,'src/forward.js')))).forwardIdFromData};
const before=oldFn(source,'async function segmentsToText(','\n/**','segmentsToText',deps);
const after=oldFn(adapter,'async function renderEvent(','\n/**','segmentsToText',deps);
const mk=(type,data={})=>({type,data});
const cases=['  一条文字  ',[],[mk('reply',{id:12}),mk('text',{text:'   /status'})],
 [mk('at',{qq:45}),mk('at',{qq:'all'}),mk('face',{id:1}),mk('face',{id:3,summary:' 笑 '}),mk('mface',{summary:'好'})],
 [mk('record'),mk('file',{name:'x'}),mk('video'),mk('image'),mk('json'),mk('markdown',{text:'正文'}),mk('markdown',{content:'兼容'}),mk('unknown')],
 ...['[表情:你好]','表情：😄','[表情]','猫咪',''].flatMap(summary=>[[mk('image',{summary})],[mk('image',{emojiId:12,summary})],[mk('image',{sub_type:1,summary})]]),
 ...['正常','bad id','ok:/+@','x'.repeat(257),''].map(id=>[mk('forward',{res_id:id})])];
let n=0;
for(const c of cases)for(const includeReply of [true,false])for(const opts of [{},{resolveReply:()=>({sender:'张三',text:'/reset'}),resolveAtName:()=> '朋友',resolveFaceName:()=> '可爱'}]){
 const o={includeReply,...opts};
 assert.equal(await after(c,o),await before(c,o));n++;
}
const engine=new core.FullEngine();
const msg={kind:'private',id:'77',user:'77',sender:'77',owner:'77',bot:'9',allowed:true,now:1234,mid:'9'};
assert.equal(engine.receive(msg),'receive');
assert.equal(engine.receive(msg),'duplicate');
assert.equal(engine.receive({...msg,now:301234}),'receive');
assert.equal(engine.receive({...msg,mid:'10',kind:'group',allowed:false}),'deny');
assert.equal(engine.receive({...msg,mid:'11',allowed:false}),'friend');
assert.equal(engine.receive({...msg,mid:'12',allowed:false,denied:true}),'deny');
assert.equal(engine.receive({...msg,mid:'13',sender:'8'}),'ignore');
for(const [t,action] of [['/reset','reset'],['/new','reset'],['/role 猫','role'],['/role','role'],['/status','status'],['/silent','quiet'],['/quiet','quiet'],['/active','active'],['/speak','active'],['/model','message']]){
 const v={...msg,text:t};
 assert.equal(engine.dispatch(v).action,action);
 assert.equal(engine.dispatch({...v,pending:true}).action,'answer');
 assert.equal(engine.dispatch({...v,user:'8',pending:true}).action,'denyCommand');
 assert.equal(engine.dispatch({...v,user:'8',silent:true}).action,'silent');
 assert.equal(engine.dispatch({...v,allowed:false}).action,'ignore');
}
assert.equal(engine.dispatch({...msg,text:'换角色',user:'9'}).action,'denyRole');
assert.equal(engine.dispatch({...msg,text:'普通聊天',user:'9',pending:true}).action,'message');
assert.equal(engine.approval(' YES '),'allowed-once');
assert.equal(engine.approval('不允许'),'rejected');
assert.equal(engine.approval('不知道'),null);
assert.deepEqual(engine.answers([{id:1,options:[{label:'Yes'}]},{id:2}],'yes'),[{id:1,selected:['Yes']},{id:2,selected:[],custom:'yes'}]);
for(const pv of [true,false]){
 const order=pv?['ownerCover','sharedCover','drawing','fast','wake']:['sharedCover','fast','wake'];
 const state={private:pv,active:true,bootstrap:true};
 let last='start';
 for(const effect of order){
   assert.equal(engine.nextAction(last,{...state,handled:true}),'done');
   assert.equal(engine.nextAction(last,{...state,active:false}),'cancelled');
   last=engine.nextAction(last,state);assert.equal(last,effect);
 }
}
let deferred=[];
for(let i=0;i<40;i++) deferred=core.deferWake(deferred,'atMention',i);
assert.equal(core.deferWake(deferred,'atMention',39).length,20);
assert.equal(deferred[0].seq,20);
assert.ok(core.timerWake('timeout')&&!core.timerWake('keyword:timeout'));
assert.ok(core.wakePriority('atMention')>core.wakePriority('keyword:测试'));
const wt={last:7,seen:[3,5],through:1,maxChars:500,unreadCount:3,messages:[{seq:2,text:'😃'},{seq:4,text:'😄'.repeat(300)},{seq:6}],recent:[{seq:7}]};
assert.equal(core.wakePacket(wt).readThroughSeq,3);
assert.equal(core.wakePacket(wt).partial,true);
assert.equal(core.wakePacket({...wt,maxChars:5000}).readThroughSeq,7);
const q=new core.PromptQueue();
const row=i=>JSON.stringify({promptText:String(i),media:[{file:'same.png'}],wakeReason:'bootstrap'});
for(let i=0;i<50;i++)assert.equal(q.push('a',row(i),50,false),'queued');
assert.equal(q.push('a',row(5),50,true),'duplicate');
assert.equal(q.push('a',row(50),50,false),'overflow');
assert.equal(q.get('a')[0],row(1));
const rest=q.get('a').slice(48);q.clear();
q.push('a',row(51),50,false);q.restore('a',rest);
assert.deepEqual(q.get('a'),[row(49),row(50),row(51)]);
q.remove('a');assert.equal(q.size(),0);
// Validate no cross-conversation blocking, duplicate ownership or orphaned tickets.
const ready=[],jobs=new Map(),heads=new Map();
for(let i=0;i<10000;i++){
 const key='private:'+((i*23)%97);
 const ticket=engine.admit(key,i%17===0);
 if(!heads.has(key))heads.set(key,[]);
 heads.get(key).push(ticket.ticket);
 jobs.set(ticket.ticket,key);
 if(ticket.ready)ready.push(ticket.ticket);
}
assert.equal(ready.length,6);
while(ready.length){
 const id=ready.shift(),key=jobs.get(id);assert.equal(heads.get(key).shift(),id);
 jobs.delete(id);ready.push(...engine.finish(id));assert.ok(ready.length<=6);
}
assert.equal(jobs.size,0);assert.equal(engine.snapshot().replyLanes,0);
assert.throws(()=>engine.finish(1),/stale/);
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'df-abi-'));
try{
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(fs.readFileSync(new URL('../src/bin/engine/memory.sql',import.meta.url),'utf8'));
  const now=Date.now();
  for(const key of ['private:123','group:123']){
   const kind=key.split(':')[0];
   db.prepare('INSERT INTO messages(conv_key,text,sent_at) VALUES(?,?,?)').run(key,key,now);
   db.prepare("INSERT INTO facts(attr,value,scope,visibility,created_at,updated_at) VALUES('测试',?,?,?,?,?)").run(key,key,kind,now,now);
   db.prepare('INSERT INTO events(summary,scope,visibility,created_at) VALUES(?,?,?,?)').run(key,key,kind,now);
  }
  db.prepare("INSERT INTO facts(attr,value,scope,visibility,created_at,updated_at,valid_to) VALUES('测试','过期','private:123','private',?,?,1)").run(now,now);
  db.prepare("INSERT INTO events(summary,scope,visibility,created_at,retracted_at) VALUES('撤回','group:123','group',?,1)").run(now);
  const context=oldFn(adapter,'  function diaryContextToday(', '  function formatMemoryV2(', 'diaryContextToday',
    {core,path,ROOT:temp,selfUserId:'321',getMemoryDb:()=>db,sanitizeUntrustedText:s=>s});
  assert.equal(Object.keys(context('')).length,0);
  for(const key of ['private:123','group:123']){
   const got=context(key);
   for(const [list,field] of [['messages','text'],['facts','value'],['events','summary']]){
    assert.deepEqual(Array.from(got[list],row=>row[field]),[key]);
   }
  }
  // Request yesterday while today's records exist in both private and group scope.
  const when=new Date(now);
  when.setDate(when.getDate()-1);when.setHours(12,0,0,0);
  const stamp=+when;
  const yesterday=core.diaryPlan('昨天的日记',[],now).date;
  for(const scope of ['private:123','group:123']){
   const kind=scope.split(':')[0],value=scope+' yesterday';
   db.prepare('INSERT INTO messages(conv_key,text,sent_at) VALUES(?,?,?)').run(scope,value,stamp);
   db.prepare("INSERT INTO facts(attr,value,scope,visibility,created_at,updated_at) VALUES('测试',?,?,?,?,?)").run(value,scope,kind,stamp,stamp);
   db.prepare('INSERT INTO events(summary,scope,visibility,created_at) VALUES(?,?,?,?)').run(value,scope,kind,stamp);
  }
  const previous=oldFn(adapter,'  function diaryContextToday(', '  function formatMemoryV2(', 'diaryContextToday',
    {core,path,ROOT:temp,selfUserId:'321',getMemoryDb:()=>db,sanitizeUntrustedText:s=>s,actions:{plan:()=>({date:yesterday})}});
  const previousDay=previous('private:123');
  assert.equal(previousDay.date,yesterday);
  for(const [list,field] of [['messages','text'],['facts','value'],['events','summary']]){
    assert.deepEqual(Array.from(previousDay[list],row=>row[field]),['private:123 yesterday']);
  }
 }finally{db.close()}
 // Exercise the actual assembled write route in isolation with a temporary diary.
 {
  const key='private:123',account='321',now=Date.now();
  const day=new Date(now),date=[day.getFullYear(),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0')].join('-');
  const incoming={isSelf:false,isOwner:true,seq:2,time:now,plain:'嗯，快去写吧'};
  const st={agentToken:'fixture',wakeConfig:{lastWakeAt:now},lastUnreadSeq:2,unread:[incoming],
    recentMessages:[{isSelf:false,seq:1,time:now-5000,plain:'今天的日记呢'},incoming]};
  const cfg={ownerQQ:'123',socialV2:{diary:{enabled:true}}};
  const env={cfg,core,ROOT:temp,fs,path,state:{sessions:{[key]:'session'}},socialV2:{conversations:new Map([[key,st]])},
    selfUserId:account,v2ToolEnabled:()=>true,v2SessionAllowed:()=>true,agentTokenOk:(k,t)=>k===key&&t==='fixture',log:()=>{}};
  const gate=adapter.indexOf('  const actions = (function actionGate()');
  assert.ok(gate>=0);
  const actions=env.actions=new Script(adapter.slice(gate,adapter.indexOf('})();',gate)+5)+'\nactions').runInNewContext(env);
  assert.equal(actions.topic(key,st,incoming.plain,incoming),'diary');
  assert.match(actions.guide(key,st),/qq_diary_write/);
  assert.equal(actions.topic('group:123',st,incoming.plain,incoming),'');
  assert.equal(actions.topic('private:456',st,incoming.plain,incoming),'');
  st.dialogWork={key,account:'other'};
  assert.equal(actions.topic(key,st,incoming.plain,incoming),'');
  delete st.dialogWork;
  assert.equal(actions.blocked(key,['正在写啦']),true);
  assert.equal(actions.blocked(key,['今天我不想写了']),false);
  const diary=assemble(repo).get(pathToFileURL(path.join(repo,'src/diary.js')).href);
  assert.ok(diary?.includes('account:input.account'));
  env.upsertDiary=oldFn(diary,'function diaryDbPath(', 'function getDiary(', 'upsertDiary',env);
  const post=adapter.indexOf("if (req.method === 'POST' && url.pathname === '/api/socialV2/diary-write') {");
  assert.ok(post>0);
  const handler=new Script('(async()=>{'+adapter.slice(post,adapter.indexOf('\n        }\n',post))+'\n}})()');
  const send=async(body,token='fixture',requested=date)=>{
   let result;
   await handler.runInNewContext({...env,req:{method:'POST',headers:{'x-agent-token':token}},url:{pathname:'/api/socialV2/diary-write'},
     readBody:async()=>({key,title:'春天',date:requested,body}),sendJson:(data,status=200)=>{result={status,...data}}});
   return result;
  };
  cfg.socialV2.diary.enabled=false;
  assert.equal(actions.topic(key,st,incoming.plain,incoming),'');
  assert.equal((await send('天气晴')).status,403);
  cfg.socialV2.diary.enabled=true;
  assert.equal((await send('天气晴','expired')).status,403);
  assert.equal((await send('拒绝错日','fixture','2000-02-02')).status,409);
  assert.equal((await send('')).status,400);
  assert.equal(actions.blocked(key,['写好啦']),true);
  actions.capture(key,'diary',()=>{})({ok:true,entry:{date:'2000-02-02'}});
  assert.equal(actions.blocked(key,['今天写好啦']),true);
  const late=actions.capture(key,'diary',()=>{});
  st.wakeConfig.lastWakeAt++;
  late({ok:true,entry:{date}});
  assert.equal(actions.blocked(key,['写好啦']),true);
  assert.equal((await send('天气晴')).ok,true);
  assert.equal(actions.blocked(key,['今天的日记写好了']),false);
  assert.equal(actions.blocked(key,['昨天的日记写好了']),true);
  const file=path.join(temp,'state/diary.db');
  assert.equal(core.diary(file,'get',{date}).body,'天气晴');
  assert.equal(core.diary(file,'list',{}).length,1);
  const readback=core.privateContext({owner:true,state:st,diaryPath:file,account,key,text:'写完了吗',now:Date.now(),seq:3});
  assert.equal(readback.diaryFact.状态,'已保存');
  assert.ok(!JSON.stringify(readback).includes('天气晴'));
  st.wakeConfig.lastWakeAt++;
  assert.equal(actions.blocked(key,['刚写完了']),true);
 }
 for(const rel of ['src/bridge.js','src/native.js','scripts/start-bridge.mjs']){
  fs.mkdirSync(path.dirname(path.join(temp,rel)),{recursive:true});fs.copyFileSync(path.join(repo,rel),path.join(temp,rel));
 }
 const loader=path.join(temp,'src/native.js');
 const legacy=fs.readFileSync(loader,'utf8').replace("core.coreVersion() !== '4.15.0'","core.coreVersion() !== '4.1.0'");
 fs.writeFileSync(loader,legacy);
 assert.ok([...assemble(temp).values()].some(s=>s.includes("core.coreVersion() !== '4.15.0'")));
 assert.equal(fs.readFileSync(loader,'utf8'),legacy);
 fs.appendFileSync(loader,'\n// customized');
 assert.throws(()=>assemble(temp),/bindings/);
 fs.writeFileSync(loader,legacy);
 fs.writeFileSync(path.join(temp,'src/bridge.js'),source.replace('    const receivedAtFast =','    // local custom action\n    const receivedAtFast ='));
 assert.throws(()=>assemble(temp),/mismatch/);
}finally{fs.rmSync(temp,{recursive:true,force:true})}
console.log('PASS',n,'OneBot comparisons, owner controls, unified dispatch, approvals, wake budget, DSH backlog, 10000 reply tickets and modified-source rejection');
const routes=src=>[...src.matchAll(/url\.pathname\s*===\s*['"]([^'"]+)/g)].map(m=>m[1]).sort();
assert.deepEqual(routes(adapter),routes(source));
assert.ok(routes(adapter).length>100);
assert.equal(core.leaseStatus(0,1000,1200,300),'turn');
assert.equal(core.leaseStatus(0,1000,1300,300),'expired');
assert.equal(core.leaseStatus(5,0,1300,300),'pendingWakeTimer');
assert.equal(core.wakeDelay('private',[1000,4000],5000,2,10),56500);
assert.equal(core.wakeDelay('private',[1000,4000],61000,2,10),0);
assert.equal(core.wakeDelay('private',[1000,4000],61000,2,2),60000);
assert.equal(core.wakeDelay('play',[1000,4000],5000,2,2),0);
assert.deepEqual(core.turnCounter(9,10,false,true),{count:0,due:true,every:10});
assert.deepEqual(core.turnCounter(4,5,true,false),{count:5,due:false,every:5});
assert.ok(!core.canSend(true,'a','b','x','x'));
assert.ok(!core.canSend(true,'a','a','x','y'));
assert.ok(!core.canSend(false,'a','a','x','x'));
assert.ok(core.canSend(true,'a','a','x','x'));
assert.ok(!core.coverDirected(false,false,false,'唱一首',false,false));
assert.ok(core.coverDirected(false,false,false,'@大肥鱼 你会唱歌吗',false,false));
assert.ok(!core.coverDirected(false,false,false,'2',true,true));
assert.ok(!core.fullFastCandidate('文字',true,true,true,120,true,false));
assert.ok(core.fullFastCandidate('你好',true,true,true,120,false,false));
{
 const clock=Date.now();
 const history=[{time:clock-8000,isSelf:false,plain:'说说…空间…'}];
 assert.equal(core.actionTopic('你随便写',history,clock),'post');
 history.push({time:clock-2000,isSelf:false,plain:'还有签名呀'});
 assert.equal(core.actionTopic('改吧改吧',history,clock),'signature');
 assert.equal(core.actionTopic('改吧改吧',history,clock+200000),'');
 assert.equal(core.actionTopic('改吧改吧',[],clock),'');
}
assert.equal(core.formatReply('   「 好 」 '),'好');
const originalDraw=oldFn(source,'function isDrawingCapabilityQuestion(', '\n\n//', 'isDrawingCapabilityQuestion', {});
const nativeDraw=oldFn(adapter,'function isDrawingCapabilityQuestion(', '\n\n//', 'isDrawingCapabilityQuestion',{core});
for(const address of ['','大肥鱼，','顺便问一下 ',' 对了、'])for(const phrase of ['现在可以画画吗？','你能不能画图','我想看画','会唱歌吗','你会不会生图','你能绘画么','你能画画吗，帮我画一只猫','画图']){
 assert.equal(nativeDraw(address+phrase),originalDraw(address+phrase));
}
console.log('PASS',new Set(routes(adapter)).size,'literal console paths, 32 drawing comparisons, lease, wake quota, delivery guard and tool targeting');

const calls=[];
const background=oldFn(adapter,'  async function backgroundCompletion(','  async function readFastCompletion(','backgroundCompletion',{
 URL,AbortSignal,core:{Completion:class{async request(...args){calls.push(args);return {data:{ok:true}}}}},
 fetch:async()=>({fallback:true})
});
const params={apiKey:'test',baseUrl:'http://127.0.0.1:18642'};
const req={model:'fixture',temperature:0.3};
assert.equal((await (await background(params,req,20000)).json()).ok,true);
assert.deepEqual(calls,[[params.baseUrl,'test',JSON.stringify(req),20000]]);
assert.equal((await background({...params,baseUrl:params.baseUrl+'?custom=1'},req,20000)).fallback,true);
assert.equal(calls.length,1);
console.log('PASS background model selection and 4.1 loader compatibility');

assert.ok(adapter.includes("core.waitStep(")&&adapter.includes("new core.MediaIndex()")&&adapter.includes("core.mediaPlan("));
const clock={start:10000,now:10200,timeoutMs:1000,quietMs:500,maxQuietMs:800,baseline:5,minNew:2,seq:6,count:1};
const wait=extra=>core.waitStep({...clock,...extra});
assert.equal(wait({}).arrived,false);
assert.equal(wait({now:11000}).delay,0);
const arrived=wait({count:2,seq:7});
assert.equal(arrived.lastNewAt,10200);
const more=wait({...arrived,now:10600,seq:8});
assert.equal(more.lastNewAt,10600);
assert.equal(wait({...more,now:11000,seq:8}).delay,100);
assert.equal(wait({...more,now:11100,seq:8}).delay,0);
assert.equal(wait({...more,now:16801,seq:9}).delay,0);
assert.equal(wait({replyWait:true,incoming:9300}).delay,0);
assert.equal(wait({replyWait:true,incoming:15000}).lastNewAt,10200);
assert.equal(wait({replyWait:true,incoming:10990,now:11000}).delay,0);
const idx=new core.MediaIndex();
idx.put(['mid','seq'],'one',3);idx.put(['ref'],'two',3);idx.put(['mid'],'edit',3);
assert.equal(idx.lookup('mid'),'edit');
idx.put(['last'],'three',3);assert.equal(idx.lookup('mid'),null);
assert.equal(idx.lookup('seq'),'one');idx.remove('seq');assert.equal(idx.lookup('seq'),null);
assert.equal(new core.MediaIndex().lookup('ref'),null);
idx.put(['large'],'x'.repeat(4*1024*1024),500);assert.equal(idx.lookup('large'),null);
assert.deepEqual(core.mediaPlan(['x','y','x','y'],3),[1,2,1,0]);
let requests=0;
const fetchData=oldFn(adapter,'  async function fetchMediaData(mediaList) {','  function findMessageMedia(','fetchMediaData',{
 core,MAX_MEDIA_COUNT:4,MAX_MEDIA_BYTES:5,fetchOneBotImage:async()=>{requests++;return {buffer:Buffer.from('ok'),mimeType:'image/png'}}});
const images=await fetchData([{file:'x'},{file:'x'},{file:'y'}]);
assert.equal(requests,2);assert.equal(images.length,3);assert.equal(images[1].index,2);
assert.equal(images[0].data,images[1].data);assert.ok(images[2].text.includes('超限'));
await fetchData([{file:'x'}]);assert.equal(requests,3);
assert.equal(core.growthAction('android__android_close','',660000),null);
assert.equal(core.growthAction('android__android_adb','shell input tap',600000).weight,1);
assert.equal(core.growthAction('android__android_adb','no_input',600000).weight,0.5);
assert.equal(core.growthAction('bilibili__bili_reply','',599999).weight,0);
assert.equal(core.growthAction('bilibili__bili_search','{"keyword":"桌面"}',600000).topic,'B站·桌面');
assert.equal(core.growthAction('snowluma__qq_sing','',600000).traits.length,2);
console.log('PASS quiet deadlines, media handles, download deduplication and growth classification');

assert.ok(adapter.includes('core.observationStep(')&&adapter.includes('core.proactiveChance(')&&adapter.includes('core.replayWake('));
assert.equal(core.replayWake('timeout',7,[]),'sleep');
assert.equal(core.replayWake('proactiveCheck',7,[]),'expired');
assert.equal(core.replayWake('replyCheck',7,[]),'reply');
assert.equal(core.replayWake('atMention',7,[5,6]),'skipped');
assert.equal(core.replayWake('atMention',7,[5,7]),'replayed');
assert.equal(core.replayWake('bootstrap',7,[]),'timer');
assert.equal(core.replayWake('privateBootstrap',7,[]),'skipped');
assert.equal(core.replayWake('privateBootstrap',7,[5]),'replayed');
const backlog=(unread,...reasons)=>{
 const st={unread,pendingWakeReasons:reasons.map(reason=>({reason,seq:7}))};
 const scheduled=[];
 const replay=oldFn(adapter,'function replayPendingWakeReasonsV2(key)','  function setupSleepTimerV2(','replayPendingWakeReasonsV2',{
   core,getSocialV2State:()=>st,pendingIncoming:m=>m&&!m.answeredBy&&!m.recalled,log(){},
   scheduleWakeV2:(_,reason)=>scheduled.push(reason),setupSleepTimerV2:()=>scheduled.push('sleep')
 });
 replay('private:42');
 return scheduled;
};
assert.deepEqual(backlog([],'privateBootstrap'),[]);
assert.deepEqual(backlog([{seq:7,answeredBy:'fast'},{seq:8,recalled:true}],'privateBootstrap','timeout'),['sleep']);
assert.deepEqual(backlog([{seq:8}],'privateBootstrap'),['privateBootstrap']);
assert.deepEqual(backlog([],'bootstrap'),['bootstrap']);
assert.equal(core.proactiveChance(1,10,100,false,false,12,0),0);
assert.equal(core.proactiveChance(NaN,100,100,false,false,12,0),0.4);
assert.ok(Math.abs(core.proactiveChance(1,500,100,true,true,23,5)-0.045)<1e-9);
assert.equal(core.observationStep(false,false,300,300,10,299,300,300).preSleepSatisfiedNow,false);
assert.equal(core.observationStep(false,true,301,10,10,10,300,300).observed,true);
assert.equal(core.observationStep(false,true,601,300,10,300,300,300).preSleepSatisfiedNow,true);
assert.equal(core.observationStep(true,true,601,300,10,300,300,300).preSleepSatisfiedNow,false);

// Compare the actual adapted wait loop with the packaged implementation.
// The clock and the inbound messages are deterministic and local.
async function runWait(src,replyWait,events,minNew=1) {
 const start=src.indexOf('          const baseline = replyWait &&');
 const end=src.indexOf('          const waitedMs = Date.now() - start;',start);
 assert.ok(start>=0&&end>start);
 let now=10000;
 const st={lastIncomingAt:9800,recentMessages:[],lastUnreadSeq:0};
 let cursor=0;
 const tick=()=>{while(cursor<events.length&&events[cursor]<=now){
   st.lastIncomingAt=events[cursor++];
   st.recentMessages.push({seq:++st.lastUnreadSeq});
 }};
 const sleep=async ms=>{now+=ms;assert.ok(now<20000);tick()};
 const emitter={on(){},once(){},off(){}};
 const env={st,req:emitter,res:emitter,replyWait,core,Date:{now:()=>now},sleep,minNew,
   agentIncoming:()=>true,arriving:()=>st.lastUnreadSeq,requestSeq:0,
   v2ToolEnabled:()=>true,readThroughSeqV2:()=>0,quietMs:400,maxQuietMs:800,timeoutMs:1200};
 tick();
 const result=await new Script('(async()=>{'+src.slice(start,end)+'\nreturn [arrived,Date.now()-lastNewAt>=quietMs,st.lastUnreadSeq]})()').runInNewContext(env);
 return [...result];
}
for(const args of [[false,[]],[false,[10250,10550],2],[true,[10100,10400]],[true,[10100,10400,10800,11000]],[false,[10000]]]){
 assert.deepEqual(await runWait(adapter,...args),await runWait(source,...args));
}
// Exercise the actual handler across the N-API boundary with epoch milliseconds.
// A small clock hides f64 conversion bugs and can leave the wait lease held forever.
async function replayObservation(code,{group=false,image=true,deny=false,revoked=false}={}){
 const begin=code.indexOf("let replyWait = body.purpose === 'reply';");
 const end=code.indexOf("        if (req.method === 'POST' && url.pathname === '/api/socialV2/check-send')",begin);
 assert.ok(begin>0&&end>begin);
 const run=new Script('(async()=>{'+code.slice(begin,end).trimEnd().slice(0,-1)+'})()');
 const start=1798446153843,key=group?'group:1':'private:1';
 let now=start,result;
 const st={agentToken:"fixture",lastIncomingAt:start-10000,lastAiReplyAt:start-1000,lastUnreadSeq:10,recentMessages:[],unread:[]};
 const activeWaits=new Map();
 const emitter={on(){},once(){},off(){}};
 const sleep=async ms=>{
   now+=ms;
   assert.ok(now-start<91000,'long poll exceeded client deadline');
   if(now-start>=12000&&st.lastUnreadSeq===10){
     st.recentMessages.push({seq:++st.lastUnreadSeq,answeredBy:'fast',time:now,plain:'正在考虑甲或乙'},
       {isSelf:true,plain:'你想给谁用？',time:now+1,fastReplySeqs:[11]});
     st.lastIncomingAt=now;
   }
   if(image&&now-start>=51235&&st.lastUnreadSeq===11){
     const m={seq:++st.lastUnreadSeq,time:now,media:[{kind:'image'}]};
     st.recentMessages.push(m);st.unread.push(m);st.lastIncomingAt=now;
   }
 };
 const env={core,key,Date:{now:()=>now},sleep,body:{timeoutMs:60000,quietMs:6000},
   req:{...emitter,headers:{'x-agent-token':'fixture'}},res:emitter,activeWaits,ACTIVE_WAIT_LEASE_MS:900000,
   cfg:{socialV2:{wait:{minQuietAfterNewMs:6000}}},getSocialV2State:()=>st,canonicalV2Key:k=>k,
   allowAgentTool:()=>true,agentTokenOk:()=>!revoked,v2SessionAllowed:()=>true,
   socialV2:{conversations:new Map([[key,st]])},v2ToolEnabled:k=>k==='waitMessages'||!deny,
   agentIncoming:m=>!!m&&!m.isSelf&&m.answeredBy!=='fast',visibleToAgent:()=>true,
   readThroughSeqV2:()=>10,noteModelMessagesV2:(_,ms)=>ms.at(-1)?.seq||10,
   saveSocialV2State(){},suggestQuietMsV2:()=>6000,cancelReplyCheckV2(){},preSleepWaitBlockedV2:()=>false,
   looksLikeUnfinished:()=>false,sendJson:(value,status=200)=>{result={value,status}}};
 const watchStart=code.indexOf('  const privateWatch=');
 const watchEnd=code.indexOf(')();',watchStart);
 Object.assign(env,{sessionAllowed:()=>true,redactKnownTokensOnly:t=>t});
 env.privateWatch=new Script(code.slice(watchStart,watchEnd+4)+'\nprivateWatch').runInNewContext(env);
 await run.runInNewContext(env);
 assert.equal(activeWaits.size,0);
 assert.equal(result.status,revoked?403:200);
 const r=result.value;
 if(revoked){assert.equal(r.newMessages,undefined);return}
 assert.equal(r.arrived,image&&!deny);
 assert.equal(r.readThroughSeq,image&&!deny?12:10);
 assert.equal(r.newMessages.length,image&&!deny?1:0);
 if(image&&!deny&&!group){
   assert.deepEqual(Array.from(r.handledContext.turns,t=>t.text),['正在考虑甲或乙','你想给谁用？']);
   assert.equal(r.newMessages[0].seq,12);
 }else assert.equal(r.handledContext,undefined);
 assert.equal(r.preSleepWaitSatisfied,false);
 if(!image){assert.equal(r.waitedMs,60000);assert.ok(r.timeout);return}
 assert.equal(r.purpose,group?'messages':'reply');
 assert.ok(r.quiet);
 const latency=r.waitedMs-51235;
 assert.ok(group?latency>=6000&&latency<=6300:latency>=800&&latency<=1100);
}
const oldResident=process.env.DAFIYU_CHECK_RESIDENT;
let hook;
try{
 process.env.DAFIYU_CHECK_RESIDENT='1';
 const prevHome=process.env.DAFIYU_HARNESS_HOME,prevAccount=process.env.DAFIYU_HARNESS_ACCOUNT;
 try{
  process.env.DAFIYU_HARNESS_HOME='fixture';
  for(const useAccount of [false,true]){
   process.env.DAFIYU_HARNESS_ACCOUNT=useAccount?'1':'0';
   const code=assemble(repo).values().next().value;
   for(const scenario of [{},{image:false},{group:true},{deny:true},{revoked:true}])await replayObservation(code,scenario);
   const select=code.slice(code.indexOf('async function ensureChatModel('),code.indexOf('async function ensureSession(key)'));
   assert.ok(select.includes('const provider = "'+(useAccount?'deepseek-account':'deepseek-official')+'"'));
   assert.ok(code.includes(useAccount?'sessions-harness-account.json':'sessions-harness.json'));
   assert.ok(!select.includes("return 'failed'"));
   const start=code.indexOf('let quietMs = Math.min(maxQuietMs, Math.max(minQuietAfterNewMs');
   const end=code.indexOf('if (st.pendingWakeTimer)',start);
   assert.ok(start>0&&end>start);
   const wait=new Script(code.slice(start,end)+';[replyWait,timeoutMs,quietMs]');
   function timing({group=false,self=false,read=false,replied=false,missing=false,kind='image',recalled=false,fast=false}={}){
    const image={time:1000,seq:2,media:[{kind}],recalled,answeredBy:fast?'fast':null};
    return [...wait.runInNewContext({st:{recentMessages:self?[image,{isSelf:true}]:[image],unread:read?[]:[image],lastAiReplyAt:replied?1100:900},
      key:group?'group:1':'private:1',req:{headers:missing?{}:{'x-agent-token':'fixture'}},agentIncoming:m=>!m.isSelf,
      timeoutMs:60000,replyWait:false,minQuietAfterNewMs:10000,rawQuietMs:30000,maxQuietMs:60000})];
   }
   assert.deepEqual(timing(),[true,1200,800]);
   for(const flag of ['self','read','replied','group','missing','recalled','fast'])assert.deepEqual(timing({[flag]:true}),[false,60000,30000]);
   assert.deepEqual(timing({kind:'video'}),[false,60000,30000]);
   assert.equal(core.waitStep({start:10000,now:10000,incoming:2000,replyWait:true,timeoutMs:1200,quietMs:800}).delay,0);
  }
  console.log('PASS epoch clock, mid-wait private image, lease release, permissions, account / API isolation, no fallback, image first reply and post-reply observation');
 }finally{
  for(const [key,val] of [['DAFIYU_HARNESS_HOME',prevHome],['DAFIYU_HARNESS_ACCOUNT',prevAccount]]){
   if(val===undefined)delete process.env[key];else process.env[key]=val;
  }
 }
 hook=[...assemble(repo)].find(([name])=>name.endsWith('/memory/growth-hook.js'))[1];
}finally{if(oldResident===undefined)delete process.env.DAFIYU_CHECK_RESIDENT;else process.env.DAFIYU_CHECK_RESIDENT=oldResident}
const rawHook=fs.readFileSync(path.join(repo,'src/memory/growth-hook.js'),'utf8').replaceAll('\r\n','\n');
function growthResult(src,tool,age,ok=true){
 const written=[],stats={passiveSkipped:0,experiences:0,evidence:0};
 const state={growthCore:core,safe:fn=>fn(),conf:{},getDb:()=>({}),lastDirectiveAt:new Map([['private:1',Date.now()-age]]),
  stats,recordExperience:(_,e)=>{written.push(e);return {inserted:true,id:7}},
  recordInterestSignal:(_,e)=>written.push(e),addEvidence:(_,e)=>{written.push(e);return {duplicate:false}}};
 const code=src.replaceAll('export function ','function ');
 const fn=oldFn(code,'const READ_ONLY_ACTIONS =','// 关系里的','isReadOnlyTool',state);
 oldFn(code,'function noteGrowthTool(', 'function invalidateGrowthForTopic(', 'noteGrowthTool',{...state,isReadOnlyTool:fn})({convKey:'private:1',tool,args:'{"keyword":"测试"}',ok});
 return JSON.parse(JSON.stringify({written,stats}));
}
for(const tool of ['mcp__android__android_screenshot','android__android_close','bilibili__bili_search','bilibili__bili_reply','snowluma__qq_sing','snowluma__qq_qzone_feeds','other']){
 for(const age of [1000,800000])assert.deepEqual(growthResult(hook,tool,age),growthResult(rawHook,tool,age));
}
console.log('PASS 5 wait loop and 14 growth write comparisons');

// Console scripts register event handlers immediately. A stale reference could
// stop the remainder of the page even if the retired cards were invisible.
{
 const html=fs.readFileSync(path.join(repo,'public/console.html'),'utf8');
 assert.doesNotMatch(html,/section-mode|modeRow|social-v1|closedPreset|closed-agent|一代|二代|仿真|运行模式|\/api\/mode\b/);
 const ids=new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g),m=>m[1]));
 for(const [,id] of html.matchAll(/getElementById\(['"]([\w-]+)['"]\)/g))assert.ok(ids.has(id),'missing console element '+id);
 for(const id of ['metricReply','v2PauseBtn','v2ResumeBtn','v2ConfigSave','section-social-v2'])assert.ok(ids.has(id),id);
 for(const [,js] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))new Function(js);
 for(const code of [source,adapter])assert.doesNotMatch(code,/currentMode|closedAgentPreset|\/api\/mode\b|\/api\/social\b|socialLoopTick|isSocialEnabled/);
 assert.equal(typeof engine.social,'undefined');
 console.log('PASS unified console controls and removed dispatch branches');
}

{
 const expiredLog=[];
 const checkBusy=oldFn(adapter,'  function busyReasonV2(key,st){','  const wakePriorityV2 =','isConversationBusyV2',{
   core,state:{sessions:{test:'sid'}},promptQueues:new Map(),pendingWakeKeys:new Set(),
   v2TurnStartAt:new Map([['sid',Date.now()-9000]]),TURN_BUSY_LEASE_MS:1000,
   collectors:new Set(['sid']),turnLeaseNoted:new Set(),log:line=>expiredLog.push(line)
 });
 assert.equal(checkBusy('test',{}),false);
 assert.equal(checkBusy('test',{}),false);
 assert.equal(expiredLog.length,1);
}

{
 const pick=oldFn(source,'function chatPresetId(','function loadConfig(','chatPresetId');
 assert.equal(pick('qq-chat'),'qq-chat-v2');
 assert.equal(pick('custom-role'),'custom-role');
}

// Replay the actual assembled turn/end handler. No DSH, timers, or QQ transport.
{
 const factory=oldFn(adapter,'function createSendRecovery(', ')(m=>agentIncoming','createSendRecovery');
 const start=adapter.indexOf('if (ended) {',adapter.indexOf('const { ended } = trackTurnEvent('));
 const end=adapter.indexOf("} else if ((frame.type === 'question/requested'",start);
 assert.ok(start>=0 && end>start);
 const handle=new Script('(async()=>{do{'+adapter.slice(start,end)+'}while(false)})()');
 const noop=()=>{}, key='private:42', sid='session', retry='retryInvalidJson';
 const make=()=>({lastUnreadSeq:7,unread:[{seq:7,media:[{kind:'image'}]}],lastAiReplyAt:1,wakeConfig:{noActionCount:1}});
 const recovery=factory(m=>!m.isSelf,()=>true);
 const schema=(helper,k)=>JSON.parse(helper.prompt(k,'test"token').match(/\{.*\}/)[0]);
 assert.deepEqual(schema(recovery,key),{userId:'42',token:'test"token',message:'替换为回复原文'});
 assert.equal(schema(recovery,'group:24').groupId,'24');
 assert.ok(Array.isArray(schema(factory(()=>true,x=>x==='sendMessage'),key).messages));
 assert.match(adapter,/"messages":\["回复正文"\]/);
 const st=make(), sent=[], scheduled=[];
 async function fail({success=false,pending=false,read=false}={}){
   const keys=new Set([key]);
   await handle.runInNewContext({
     key,frame:{sessionId:sid},ended:{reason:{kind:'error',error:{message:'DeepSeek Messages stream: tool input is invalid JSON'}}},
     getSocialV2State:()=>st,sendRecovery:recovery,
     silentTurns:new Map(),v2TurnStartAt:new Map([[sid,1]]),collectors:new Map(),turnLeaseNoted:new Set(),
     sendToolSucceededSessions:new Set(success?[sid]:[]),pendingSendToolCalls:new Map(pending?[[sid,new Set([1])]]:[]),
     toolCallNames:new Map(),pendingWakeKeys:keys,wakeConfigUpdatedKeys:new Set(),markReadCalledKeys:new Set(read?[key]:[]),
     wakeConfigMissCount:new Map(),ensureWakeableV2:noop,disarmPendingWakeLease:noop,replayPendingWakeReasonsV2:noop,
     cfg:{},SENSITIVE_RE:/never/,log:noop,appendActivity:noop,sessionAllowed:()=>true,socialV2:{paused:false},
     scheduleWakeV2:(k,r)=>scheduled.push([k,r]),sendToQQ:(k,text)=>sent.push([k,text])
   });
   assert.equal(keys.size,0);
   assert.equal(st.wakeConfig.noActionCount,1);
 }
 recovery.begin(st,sid,'bootstrap');
 await fail();
 assert.deepEqual(scheduled,[[key,retry]]);
 assert.equal(sent.length,0);
 assert.equal(recovery.begin(st,sid,retry),true);
 await fail();
 assert.equal(scheduled.length,1);
 assert.equal(sent.length,1);
 assert.equal(recovery.begin(st,sid,retry),false);
 for(const flags of [{success:true},{pending:true},{read:true}]){
   recovery.begin(st,sid,'private');
   await fail(flags);
 }
 assert.equal(scheduled.length,1);
 assert.equal(sent.length,1);
 for(const mutate of [s=>s.unread=[],s=>s.lastUnreadSeq++,s=>s.lastAiReplyAt++,
    s=>s.unread[0].recalled=true,s=>s.unread[0].answeredBy='fast']){
   const changed=make();
   recovery.begin(changed,sid,'private');
   assert.equal(recovery.finish(changed,sid,true,false),'retry');
   assert.equal(recovery.current(changed,'new-session'),false);
   mutate(changed);
   assert.equal(recovery.begin(changed,sid,retry),false);
 }
 recovery.begin(st,sid,'private');
 assert.equal(recovery.finish(st,sid,false,true),'skip');
 assert.equal(recovery.begin(st,sid,retry),false);
 // Run a synthetic image through both prompt deliveries in the same session.
 const sample=make(), prompts=[];
 sample.agentToken='test-token';
 const env={getSocialV2State:()=>sample,sendRecovery:recovery};
 const build=oldFn(adapter,'function buildWakePromptV2(', 'function buildWakeReminderPromptV2(', 'buildWakePromptV2',env);
 const deliver=oldFn(adapter,'async function deliverPromptNow(', 'function deliverPrompt(', 'deliverPromptNow',{
   ...env,pendingWakeKeys:new Set(),disarmPendingWakeLease:noop,sessionAllowed:()=>true,ensureSession:async()=>sid,isCurrentSession:()=>true,
   socialV2:{paused:false},cfg:{},dshReady:true,buildWakeSnapshotV2:()=>null,
   buildWakePromptV2:(k,r)=>r===retry?build(k,r):'synthetic',v2ToolEnabled:()=>true,
   withSlangContext:x=>x,resolveMediaList:async()=>[{type:'image'}],
   promptSessionCompat:async p=>{prompts.push(p);return {result:{ok:true}}}
 });
 await deliver(key,'',{wakeReason:'bootstrap'});
 assert.equal(prompts[0].content[1].type,'image');
 assert.match(prompts[0].content[0].text,/"messages":\["回复正文"\]/);
 assert.equal(recovery.finish(sample,sid,true,false),'retry');
 await deliver(key,'',{wakeReason:retry});
 assert.equal(prompts[1].sessionId,prompts[0].sessionId);
 assert.equal(prompts[1].content.length,1);
 assert.match(prompts[1].content[0].text,/qq_send_private_message/);
 assert.equal((await deliver(key,'',{wakeReason:retry})).skipped,true);
 assert.equal(prompts.length,2);
 console.log('PASS invalid tool JSON: typed retry, exhaustion, wake state, stale sessions and duplicate guards');
}
