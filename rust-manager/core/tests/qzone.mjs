// Exercise the assembled resident worker's actual HTTP handlers and prompt dispatch.
// Only synthetic accounts and in-memory storage. No network and no live configuration.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import {createRequire} from 'node:module';
const res = path.resolve(process.env.DF_TEST_BUILD || 'stage','resources');
process.env.DAFIYU_CHECK_RESIDENT = '1';
const { assemble } = await import(pathToFileURL(path.join(res,'full-engine.mjs')));
const src = assemble(path.join(res,'qq-bridge')).values().next().value;
function section(start, end) {
  const i = src.indexOf(start), j = src.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, start + ' -> ' + end);
  return src.slice(i,j);
}
const space = await import(pathToFileURL(path.join(res,'qq-bridge/src/space-tools.js')));
assert.ok(!section('function buildWakePromptV2(', 'function buildWakeReminderPromptV2(').includes('pendingQzone'));
assert.match(src,/spaceContext\(key\).*【提醒】/);
const routes = ['feeds','detail','reply','like','comment','images'].map(name =>
  section("if (req.method === 'POST' && url.pathname === '/api/socialV2/qzone-"+name+"') {",'\n        }\n')+'\n}').join('\n');
const impl = [
  section('const sendRecovery=(', ')(m=>agentIncoming') + ')(m=>agentIncoming(m),flag=>v2ToolEnabled(flag));',
  section('const { spaceNote, spaceSummary,','function extractQzoneText('),
  section('async function deliverPromptNow(', 'function deliverPrompt('),
  section('function replayPendingWakeReasonsV2(', 'function setupSleepTimerV2('),
  'async function call(name, params, token="test") { let out; const req={method:"POST",headers:{"x-agent-token":token}};',
  'const readBody=async()=>params;const url={pathname:"/api/socialV2/qzone-"+name};',
  'const sendJson=(data,status=200,opts={})=>{if(status>=500&&!opts.safeError)throw Error("redacted");out={...data,status}};await (async()=>{',
  section('function allowAgentTool(', 'const readBody = ()'), routes,
  '})(); return out; } return {call,spaceContext,spaceSummary,prepareSpaceWake,deliverPromptNow,replayPendingWakeReasonsV2};'
].join('\n');
const key='private:11', st={agentToken:'test',unread:[]};
const store=new Map(), calls=[], activity=[], wakes=[];
let gateway, permission=true, now=1000000, failSave=false;
const ctx={
  core:createRequire(import.meta.url)(path.join(res,'qq-bridge/src/dafiyu-core.node')),
  state:{sessions:{[key]:'fixture'}},
  createSpaceTools:opts=>space.createSpaceTools({...opts,readFile:ctx.fs.readFileSync,now:()=>now}),
  prepareSpaceWake:space.prepareSpaceWake,
  STATE_DIR:'state',selfUserId:'22',cfg:{ownerQQ:'11',socialV2:{}},crypto,path,AbortSignal,
  Date:{now:()=>now},
  fs:{readFileSync(file){if (!store.has(file))throw Object.assign(Error(),{code:'ENOENT'});return store.get(file)}},
  atomicWriteJson(file,rows){if(failSave)throw Error('disk');store.set(file, JSON.stringify(rows))},
  pendingQzoneComments:[], pendingQzonePosts:[],canonicalV2Key:k=>k, socialV2:{conversations:new Map([[key,st]])},
  agentTokenOk:(k,t)=>k===key && st.agentToken===t,v2SessionAllowed:()=>permission,v2ToolEnabled:()=>true,
  sessionAllowed:()=>permission,appendActivity:x=>activity.push(x),
  extractQzoneText:x=>x,extractQzoneImageUrls:()=>[],
  bot:{request:async(a,p,o)=>{assert.ok(o.timeoutMs<15000);calls.push([a,p]);return gateway(a,p)}},
  dshReady:true, ensureSession:async()=>1, isCurrentSession:()=>true,getSocialV2State:()=>st,
  buildWakePromptV2:()=>'wake',buildWakeSnapshotV2:()=>({messages:[],recent:[]}),
  withSlangContext:x=>x,noteModelMessagesV2:()=>{},SENSITIVE_RE:/sensitive/,
  scheduleWakeV2:(k,r)=>wakes.push(r)
};
st.wakeConfig={lastWakeAt:now};
ctx.actions=runInNewContext('('+section('function actionGate(){','})();')+'})()',ctx);
for(const [kind,plain,claim] of [['signature','换个签名','换好啦'],['post','我想看你发说说','发好啦']]){
 st.wakeConfig.lastWakeAt++;
 st.unread=[{isSelf:false,plain}];
 assert.equal(ctx.actions.blocked(key,[claim]),true);
 const capture=()=>ctx.actions.capture(key,kind,()=>{});
 capture()({ok:false},500);
 capture()({ok:true,duplicate:true});
 assert.equal(ctx.actions.blocked(key,[claim]),true);
 const stale=capture();
 st.wakeConfig.lastWakeAt++;
 stale({ok:true});
 assert.equal(ctx.actions.blocked(key,[claim]),true);
 capture()({ok:true});
 assert.equal(ctx.actions.blocked(key,[claim]),true);
 assert.equal(ctx.actions.begin(key,kind,()=>{}),true);
 assert.equal(ctx.actions.begin(key,kind,()=>{}),false);
 for(const invalid of [0,NaN,'  ',' 00 ',false,{}]){
  capture()(kind==='post'?{ok:true,tid:invalid}:{ok:true,signature:typeof invalid==='string'?' ':invalid});
  assert.equal(ctx.actions.blocked(key,[claim]),true);
 }
 capture()(kind==='post'?{ok:true,tid:'123'}:{ok:true,signature:'test'});
 assert.equal(ctx.actions.blocked(key,[claim]),false);
 assert.equal(ctx.actions.blocked(key,['签名改好了，空间也发了']),true);
 ctx.state.sessions[key]+='-new';
 assert.equal(ctx.actions.blocked(key,[claim]),true);
}
st.unread=[];
for(const [kind,claim,receipt] of [['voice','语音发了',{messageId:1}],['song','翻唱发好了',{fileId:'a'}],['draw','图发给你了',{sent:true,messageId:4}],['sticker','表情包发了',{sent:1,failed:0}]]){
 st.wakeConfig.lastWakeAt++;
 const ack=ctx.actions.capture(key,kind,()=>{});
 for(const invalid of [{ok:true,sent:false},{ok:true,...receipt,dryRun:true},{ok:true,...receipt,delivery:'unknown'}]){
   ack(invalid);
   assert.equal(ctx.actions.blocked(key,[claim]),true);
 }
 ack({ok:true,...receipt});
 assert.equal(ctx.actions.blocked(key,[claim]),false);
 ctx.selfUserId='33';
 assert.equal(ctx.actions.blocked(key,[claim]),true);
 ctx.selfUserId='22';
}
// Exercise generated routes, including the last permission check after
// awaiting nickname lookup and ambiguous external delivery.
{
 const baseline={...ctx,log:()=>{},appendActivity:()=>{},getSocialV2State:()=>st};
 let opCount=0,unconfirmed=false,delayed=false;
 baseline.bot={request:async(name)=>{
  if(name==='get_login_info'){
   if(delayed)permission=false;
   return {data:{user_id:22,nickname:'fixture'}};
  }
  assert.ok(['set_qq_profile','send_qzone_msg'].includes(name));
  opCount++;
  if(unconfirmed==='timeout')throw Error('simulated timeout');
  return {status:'ok',retcode:0,data:unconfirmed?{}:{tid:'test-ack'}};
 }};
 const priorBot=ctx.bot;
 ctx.bot=baseline.bot;
 ctx.saveSocialV2State=()=>{};
 const submit=async (op,token='test')=>{
  let output;
  const pathname='/api/socialV2/'+op;
  const body=section("if (req.method === 'POST' && url.pathname === '"+pathname+"') {",'\n        }\n');
  const impl='(async()=>{'+section('function allowAgentTool(', 'const readBody = ()')+body+'\n}})()';
  await runInNewContext(impl,{...baseline,req:{method:'POST',headers:{'x-agent-token':token}},url:{pathname},
    readBody:async()=>({key,text:'你好',content:'测试'}),sendJson:(obj,status=200)=>{output={...obj,status}}});
  return output;
 };
 st.wakeConfig.lastWakeAt++;
 st.unread=[{plain:'改一下签名',isSelf:false}];
 assert.equal((await submit('set-signature','expired')).status,403);
 delayed=true;
 assert.equal((await submit('set-signature')).status,403);
 assert.equal(opCount,0);
 delayed=false;permission=true;
 assert.equal((await submit('set-signature')).ok,true);
 assert.equal((await submit('set-signature')).status,409);
 assert.equal(opCount,1);
 assert.equal(ctx.actions.blocked(key,['签名改好了']),false);
 st.unread=[{plain:'发个说说',isSelf:false}];
 for(const missing of ['timeout',true,false]){
  st.wakeConfig.lastWakeAt++;
  unconfirmed=missing;
  const before=opCount;
  assert.equal((await submit('post-qzone')).status,missing==='timeout'?500:missing?409:200);
  assert.equal((await submit('post-qzone')).status,409);
  assert.equal(opCount,before+1);
  assert.equal(ctx.actions.blocked(key,['说说发好了']),!!missing);
 }
 ctx.bot=priorBot;
 st.wakeConfig.lastWakeAt++;
}
st.unread=[];
// Private fast publication never trusts the model to choose a destination.
// Rebuild the closure with only the saved session between attempts.
{
 let writes=0,failDisk=false,timeout=false,afterLogin=()=>{},snapshot=null,role=null;
 const settings={tools:{},qzone:{enabled:true,ugcRight:4,minIntervalMs:0}};
 const env={...ctx,cfg:{ownerQQ:11,socialV2:settings},socialV2:{conversations:new Map()},
  readRoleState:()=>({role}),isConversationBusyV2:()=>false,
  v2ToolEnabled:flag=>settings.tools[flag]!==false,
  saveSocialV2State(strict,k){assert.equal(strict,true);assert.equal(k,key);
    if(failDisk)throw Error('disk');snapshot=JSON.parse(JSON.stringify(env.socialV2.conversations.get(k)));
  },
  bot:{async request(name,p){
    if(name==='get_login_info'){afterLogin();return {data:{user_id:22,nickname:'fixture'}}}
    writes++;assert.ok(snapshot);
    if(name==='send_qzone_msg')assert.equal(p.ugc_right,4);
    if(timeout)throw Error('timeout');
    return {status:'ok',retcode:0,data:{tid:'verified'}};
  }}};
 let gate;
 const reset=()=>{gate=runInNewContext('('+section('function actionGate(){','})();')+'})()',env)};
 reset();
 const prep=(id,kind='post',base={})=>{
  const text=kind==='post'?'发条说说':'换个签名';
  const m={isOwner:true,time:now,seq:id,messageId:String(id),plain:text};
  const row={...base,lastUnreadSeq:id,unread:[m],agentToken:'one'};
  env.socialV2.conversations.set(key,row);
  const event={message_type:'private',message_id:id,self_id:22,user_id:11,sender:{user_id:11},message:[{type:'text',data:{text}}]};
  const start=()=>gate.prepareSocial(key,row,m,event,text,kind);
  const finish=(out='{"publish":true,"text":"云朵真可爱"}')=>gate.finishSocial(key,row,m,gate.drafts.get(m),out);
  return {start,finish,m,event,row};
 };
 const first=prep(1);
 first.event.sender.user_id=99;assert.equal(first.start(),false);
 first.event.sender.user_id=11;role='自定义';assert.equal(first.start(),false);role=null;
 first.event.message.push({type:'reply'});assert.equal(first.start(),false);first.event.message.pop();
 assert.ok(first.start());assert.match(await first.finish('{"publish":false}'),/不发/);
 assert.equal(await first.finish(),'');
 for(const cancel of [
   t=>{t.m.recalled=true},t=>{t.row.lastUnreadSeq++},t=>{t.row.agentToken='rotated'},
   ()=>{env.selfUserId='33'},()=>{settings.tools.postQzone=false},()=>{env.socialV2.paused=true},
   ()=>{settings.qzone.enabled=false},()=>{role='新角色'}
 ]){
  const t=prep(2);assert.ok(t.start());cancel(t);assert.equal(await t.finish(),'');
  env.selfUserId='22';settings.tools.postQzone=true;env.socialV2.paused=false;settings.qzone.enabled=true;role=null;
 }
 const sign=prep(3,'signature');assert.ok(sign.start());
 afterLogin=()=>{settings.tools.setSignature=false};
 await sign.finish();assert.equal(writes,0);settings.tools.setSignature=true;
 const disk=prep(4);assert.ok(disk.start());failDisk=true;await disk.finish();failDisk=false;
 assert.equal(writes,0);
 const sent=prep(5);assert.ok(sent.start());timeout=true;
 assert.match(await sent.finish(),/没能确认/);timeout=false;assert.equal(writes,1);
 assert.ok(gate.handled.has(sent.m));assert.equal(snapshot.unread.length,0);
 reset();
 settings.qzone.minIntervalMs=60000;
 const again=prep(5,'post',snapshot);assert.equal(again.start(),'duplicate');
 assert.equal(gate.drafts.has(again.m),false);assert.equal(snapshot.unread.length,0);assert.equal(writes,1);
 assert.ok(gate.handled.has(again.m));
 assert.equal(prep(5,'signature',snapshot).start(),true);
 assert.equal(prep(6,'post',snapshot).start(),false);
 settings.qzone.minIntervalMs=0;settings.qzone.maxPerDay=1;assert.equal(prep(7,'post',snapshot).start(),false);
 settings.qzone.maxPerDay=0;
 const ok=prep(8,'post',snapshot);assert.ok(ok.start());assert.match(await ok.finish(),/发好/);
 assert.equal(writes,2);
}
const make=()=>runInNewContext('(function(){'+impl+'})()',ctx);
let worker=make();
const ok=data=>({status:'ok',retcode:0,data});
const req={key,tid:'post',uin:'11',abstime:10,toUin:'33',toName:'test',content:'private-message'};
const call=(name,p={},token)=>worker.call(name,{...req,...p},token);
for(const name of ['feeds','detail','like','reply','comment','images']){
  assert.equal((await call(name,{},'wrong')).status,403);
  ctx.socialV2.paused=true;assert.equal((await call(name)).status,403);ctx.socialV2.paused=false;
  permission=false;assert.equal((await call(name)).status,403);permission=true;
}
assert.equal(calls.length,0);
gateway=()=>ok({feeds:[{key:'post',uin:'11',html:'fixture'}]});
assert.equal((await call('feeds')).feeds.length,1);
assert.equal((await call('images')).images.length,0);
gateway=()=>ok({});
assert.equal((await call('feeds')).ok,false);
assert.equal((await call('detail')).ok,false);
gateway=()=>ok({comment_num:0});
assert.equal((await call('detail')).comments.length,0);
gateway=()=>ok({tid:'other',comments:[]});assert.equal((await call('detail')).ok,false);
gateway=()=>ok({comments:[{uin:'33',name:'fixture',content:'text'}]});
assert.equal((await call('detail')).comments.length,1);
gateway=()=>{throw Error('timeout private-message')};
assert.equal((await call('feeds')).ok,false);
assert.match(worker.spaceContext(key),/动态超时/);
assert.match(worker.spaceContext(key),/1 条评论/);
assert.equal(worker.spaceContext('private:44'),'');
st.agentToken='rotate';assert.equal(worker.spaceContext(key),'');st.agentToken='test';
gateway=()=>ok({feeds:[]});
assert.equal((await call('like',{uin:null})).ok,false);
assert.equal(calls.at(-1)[0],'get_qzone_feeds');
gateway=a=>a==='get_qzone_feeds'?ok({feeds:[null,{key:'advertisement-2'},{key:'lookup',uin:'11',time:50}]}):ok({tid:'lookup'});
assert.equal((await call('like',{tid:'lookup',uin:null,abstime:null})).receipt.outcome,'accepted');
assert.equal(calls.at(-1)[1].target_uin,11);
assert.equal(calls.at(-1)[1].abstime,50);
gateway=()=>ok({code:-1});assert.equal((await call('like')).receipt.outcome,'failed');
gateway=()=>({status:'failed',retcode:1200,wording:'timeout private-message'});
assert.equal((await call('reply',{tid:'slow'})).receipt.outcome,'unknown');
assert.equal((await call('reply',{tid:'slow'})).duplicate,true);
gateway=()=>ok({success:false});assert.equal((await call('like')).ok,false);
gateway=()=>ok({});assert.equal((await call('like')).receipt.outcome,'accepted');
assert.equal(calls.at(-1)[0],'like_qzone');
const before=calls.length;
assert.ok((await call('like')).duplicate);assert.equal(calls.length,before);
gateway=()=>{throw Error('timeout')};
assert.equal((await call('reply')).receipt.outcome,'unknown');
assert.equal(calls.at(-1)[0],'comment_qzone');
assert.match(calls.at(-1)[1].content,/uin:33/);
worker=make();
assert.ok((await call('reply')).duplicate);
assert.equal(calls.length,before+1);
gateway=()=>({status:'failed',retcode:403});assert.equal((await call('comment')).receipt.outcome,'failed');
gateway=()=>ok({tid:'other'});assert.equal((await call('comment')).receipt.outcome,'unknown');
now+=601000;
let done; gateway=()=>new Promise(r=>{done=r});
const first=call('comment');
const repeat=await call('comment');
assert.ok(repeat.duplicate && !repeat.ok);
done(ok({tid:'post'}));assert.equal((await first).ok,true);
failSave=true;assert.equal((await call('reply',{content:'other'})).ok,false);failSave=false;
assert.doesNotMatch([...store.values()].join('')+activity.join(''),/private-message|post|fixture/);
const original={ownerUin:'11',fromUin:'33',tid:'post',text:'comment-one'};
ctx.pendingQzoneComments.push(original);
ctx.pendingQzonePosts.push({uin:'44',tid:'post2',text:'feed-one'});
assert.equal(worker.prepareSpaceWake('private:44',ctx.cfg,ctx.pendingQzoneComments,ctx.pendingQzonePosts).text,'');
st.pendingWakeReasons=[{reason:'qzoneComment',seq:0}];
worker.replayPendingWakeReasonsV2(key);assert.deepEqual(wakes,['qzoneComment']);
const deliver=()=>worker.deliverPromptNow(key,'first render',{wakeReason:'qzoneComment',silent:true});
ctx.promptSessionCompat=async()=>({result:{ok:false,error:{code:409,message:'rejected'}}});
assert.equal((await deliver()).ok,false);assert.equal(ctx.pendingQzoneComments.length,1);
ctx.promptSessionCompat=async({content})=>{
  assert.match(content[0].text,/comment-one/);assert.match(content[0].text,/feed-one/);
  assert.match(content[0].text,/"toUin":"33"/);
  ctx.pendingQzoneComments.push({...original,text:'comment-two'});
  return {result:{ok:true}};
};
assert.ok((await deliver()).ok);
assert.deepEqual(ctx.pendingQzoneComments.map(x=>x.text),['comment-two']);
assert.equal(ctx.pendingQzonePosts.length,0);
ctx.promptSessionCompat=async()=>{st.agentToken='new';return {result:{ok:true}}};
await deliver();assert.equal(ctx.pendingQzoneComments.length,1);
console.log('PASS space receipts, permissions, write dedup across restarts, delivery acceptance, new arrivals and stale sessions');

// Restart, raw batch before cursor, recipient binding, bounded state and expiry.
{
  const fs=await import('node:fs'),os=await import('node:os');
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'df-space-'));
  try{
    let account='22',owner='44',time=1700000000000;
    const warnings=[],wakes=[];
    const make=()=>space.spaceInbox({stateDir,account:()=>account,owner:()=>owner,
      atomicWriteJson:(file,v)=>fs.writeFileSync(file,JSON.stringify(v)),now:()=>time,warn:m=>warnings.push(m)});
    const makeEnv=()=>({cfg:{ownerQQ:owner,socialV2:{qzone:{watch:{}}}},socialV2:{conversations:new Map()},
      pendingQzonePosts:[],pendingQzoneComments:[],appendActivity(){},scheduleWakeV2:key=>wakes.push(key),
      extractQzoneText:s=>s,extractQzoneImageUrls:s=>s.includes('https:')?['live']:[]});
    const dir=path.join(stateDir,'space-inbox-22-44');
    fs.mkdirSync(dir);
    const batch={owner,account,at:time,posts:[{uin:'55',tid:'p',html:'text https://local.invalid/secret'}],
      comments:[{ownerUin:owner,tid:'q',fromUin:'55',time:7,text:'reply'}]};
    fs.writeFileSync(path.join(dir,'a.json'),JSON.stringify(batch));
    let box=make(),env=makeEnv();
    box.drain(env,batch);
    assert.equal(box.stats().pending,2,JSON.stringify(warnings));
    assert.deepEqual(env.pendingQzonePosts[0].images,['live']);
    assert.ok(!fs.readFileSync(path.join(stateDir,'space-pending-22-44.json'),'utf8').includes('secret'));
    const wake=key=>space.prepareSpaceWake(key,env.cfg,env.pendingQzoneComments,env.pendingQzonePosts,box);
    wake('private:33').accept();
    assert.equal(box.stats().pending,2);
    box=make();env=makeEnv();box.drain(env);
    assert.equal(env.pendingQzoneComments.length,1);
    const old=wake('private:44');
    account='99';box.drain(env,batch);
    assert.equal(env.pendingQzonePosts.length,0);
    box.drain(env,{...batch,account});
    old.accept();
    assert.equal(box.stats().pending,2);
    account='22';box.drain(env);
    assert.equal(box.stats().pending,2);
    wake('private:44').accept();
    box=make();env=makeEnv();box.drain(env,batch);
    assert.deepEqual(box.stats(),{pending:0,accepted:2,expired:0,overflow:0});
    box.drain(env,{...batch,posts:Array.from({length:130},(_,i)=>({...batch.posts[0],tid:String(i)}))});
    assert.equal(box.stats().overflow,2);
    assert.equal(env.pendingQzonePosts.length,6);
    time+=86400001;
    box.drain(env);
    assert.equal(box.stats().expired,128);
    assert.equal(env.pendingQzonePosts.length,0);
    assert.ok(wakes.every(key=>key==='private:44'));
    console.log('PASS durable inbox, restart, deduplication, scope, cap, TTL');
  }finally{fs.rmSync(stateDir,{recursive:true,force:true})}
}

// A retired preset may also be the name of a custom card. Content and
// current selection are both required to decide which names to display.
{
 const body=section('function retiredPreset(', '// ── 人格文件读写');
 const cards=['傲娇助手','小鲸鱼','大肥鱼','自定义'];
 let active=null,custom=false;
 const view=runInNewContext('(()=>{'+body+';return listRoles;})()',{
  ROOT:'fixture',path,readRoleState:()=>({role:active}),
  fs:{readdirSync:()=>[...cards,'README'].map(n=>n+'.md'),lstatSync:()=>({isFile:()=>true,size:200}),readFileSync:f=>path.basename(f,'.md')},
  crypto:{createHash:()=>({update:name=>({digest:()=>custom?'changed':name==='小鲸鱼'?'cf75ed1eb420e59544a06421108a6582f51ccc51c1f8f1d7fff92f3b003c0d2c':'0139577b299e549d3fa4e04aaa701a87f5b58fad044b437db8969fad2e60b708'})})}
 });
 assert.deepEqual([...view()].sort(),['大肥鱼','自定义'].sort());
 for(const name of cards.slice(0,2)){
  active=name;assert.ok(view().includes(name));
  active='大肥鱼';assert.ok(!view().includes(name));
 }
 custom=true;assert.deepEqual([...view()].sort(),cards.sort());
 console.log('PASS legacy role selection and custom cards');
}
