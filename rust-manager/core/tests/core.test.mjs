import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath,pathToFileURL } from 'node:url';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {createHash} from 'node:crypto';
const require=createRequire(import.meta.url);
const base=process.env.DF_TEST_BUILD||fileURLToPath(new URL('../../stage',import.meta.url));
const project=path.join(base,'resources/qq-bridge');
const load=name=>import(pathToFileURL(path.join(project,'src',name+'.js')));
const {core,Socket,runNative}=await load('native');
const before=name=>require('../../../src/main/'+name);
const after=name=>require(path.join(base,'resources/compat/src/main',name));
const sdkEntry=path.join(project,'node_modules/@snowluma/sdk/dist/index.js');
const data=await load('memory/db');
const temporary=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-rs-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir};
async function mock(t,handler){
 const server=http.createServer(handler);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close()});
 return {server,base:'http://127.0.0.1:'+server.address().port};
}
test('entrypoint imports resolve, no bridge or MCP startup',async()=>{
 const local=createRequire(path.join(project,'package.json'));
 for(const file of ['bridge','mcp-snowluma-safe']){
  const code=fs.readFileSync(path.join(project,'src',file+'.js'),'utf8');
  for(const [,names,spec] of code.matchAll(/^import\s+([^;]+?)\s+from\s+['"]([^'"]+)['"]/gm)){
   const mod=spec.startsWith('.')?await import(pathToFileURL(path.join(project,'src',spec)),spec.endsWith('.json')?{with:{type:'json'}}:undefined):await import(spec.startsWith('node:')?spec:pathToFileURL(spec==='@snowluma/sdk'?sdkEntry:local.resolve(spec)));
   if(names.trim().startsWith('{'))for(const k of names.trim().slice(1,-1).split(',').map(s=>s.trim().split(' ')[0]).filter(Boolean))assert.ok(k in mod,file+':'+spec+':'+k);
  }
 }
});
test('private poke requires verified account, peer, target and exact delivery evidence',()=>{
 const input={key:'private:66666',peer:'66666',account:'55555',target:'55555',toSelf:true,group:null,seq:7,last:7};
 const decide=patch=>core.privatePokeAction({...input,...patch});
 assert.equal(decide({}),'fast');
 for(const patch of [{peer:'55555',key:'private:55555'},{peer:'66667'},{account:''},
   {key:'group:66666'},{target:'66666'},{toSelf:false},{group:123},{seq:0},{last:6},
   {last:8},{last:8,returned:true},{last:8,answered:8},{last:9,returned:true,answered:8}]){
   assert.equal(decide(patch),'agent',JSON.stringify(patch));
 }
 assert.equal(decide({last:8,answered:8,returned:true}),'covered');
 assert.equal(decide({last:8,answered:8,fixed:true}),'receipt');
 assert.equal(decide({target:'77777',fixed:true}),'agent');
});
test('ACL and bounded conversation deduplication',()=>{
 assert.equal(core.coreVersion(),'4.15.0');
 assert.equal(core.allowed('1',['1'],['1'],true),false);
 assert.equal(core.allowed('1',[],[],false),false);
 const d=new core.Dedup();
 assert.equal(d.duplicate('g','42',0),false);
 assert.equal(d.duplicate('g','42',299999),true);
 assert.equal(d.duplicate('p','42',100),false);
 assert.equal(d.duplicate('g','42',300000),false);
});
test('SDK uses native websocket for private, group, heartbeat and API echo',{timeout:5000},async t=>{
 const mockServer=await mock(t);
 const sdk=await import(pathToFileURL(sdkEntry));
 const w=new WebSocketServer({server:mockServer.server});
 t.after(()=>{for(const s of w.clients)s.terminate();w.close()});
 w.on('connection',s=>s.on('message',raw=>{
  const req=JSON.parse(raw);
  for (const event of [{post_type:'message',message_type:'private',user_id:12345},{post_type:'message',message_type:'group',group_id:67890},{post_type:'meta_event',meta_event_type:'heartbeat',status:{good:true}}])s.send(JSON.stringify(event));
  s.send(JSON.stringify({echo:req.echo,status:'ok',retcode:0,data:{nickname:'test'}}))
 }));
 const bot=new sdk.SnowLumaWebSocketClient({webSocket:Socket,url:mockServer.base.replace('http','ws'),reconnect:false,accessToken:'dummy'});
 t.after(()=>bot.close());
 const hits=[];bot.onPrivateMessage(e=>hits.push(e.user_id));bot.onGroupMessage(e=>hits.push(e.group_id));bot.onEvent(e=>{if(e.status?.good)hits.push(true)});
 await bot.connect();assert.ok(bot.socket instanceof Socket);assert.equal((await bot.getLoginInfo()).nickname,'test');
 assert.deepEqual(hits,[12345,67890,true]);
});
test('DSH mux cookie, baseline ordering and rejection',{timeout:5000},async t=>{
 const dsh=await load('dsh-client'); const local=await mock(t);
 const w=new WebSocketServer({server:local.server});t.after(()=>{for(const s of w.clients)s.terminate();w.close()});
 w.on('connection',(s,r)=>s.on('message',raw=>{
  const {streamId}=JSON.parse(raw);
  s.send(JSON.stringify({type:'item',streamId,value:{type:'baseline',value:{projections:{demo:{values:{inbox:{'next-turn':[{id:r.headers.cookie}],'next-step':[{id:'b'}]}}}}}}}));
 }));
 const ids=await dsh.NodeApiClient.prototype._readSessionQueueViaControl.call({baseUrl:local.base,cookie:'mock=ok'},'demo',AbortSignal.timeout(3500));
 assert.deepEqual(ids,['mock=ok','b']);assert.throws(()=>dsh.inboxItemsOfProjections({inbox:{'next-turn':true}}));
});
test('no redirect or replay, local MCP and OneBot auth remain separated',async t=>{
 const requests=[];
 const {base}=await mock(t,(req,res)=>{requests.push(req.headers);
 if(req.url.includes('private')){res.writeHead(302,{Location:'/other'});res.end('{}');return}
 res.end(JSON.stringify({status:'ok',retcode:0,data:{message_id:-10}}))});
 const ack=await core.sendOnebot(base,'send_group_msg','dummy','{}');assert.equal(ack.message_id,-10);
 await assert.rejects(core.sendOnebot(base,'send_private_msg','dummy','{}'));
 await assert.rejects(core.openChannel('ws://example.org',''));
 await assert.rejects(core.sendOnebot('http://example.org','send_group_msg','','{}'));
 await core.agentRequest(base+'/api/status','GET',{'x-console-token':'fake','x-agent-call':'0'},null,3000);
 assert.equal(requests.length,3);assert.equal(requests[0].authorization,'Bearer dummy');
 assert.equal(requests[2]['x-agent-call'],'1');assert.equal(requests[2]['x-console-token'],'fake');
});
test('diary round trip, timestamps and validation',async t=>{
 const dir=temporary(t);const d=await load('diary');
 const entry={date:'2026-01-08',mood:'开心，开心 放松',highlights:[' 甲 '],body:'原文',sourceMessages:3};
 const a=d.upsertDiary(dir,entry);const b=d.upsertDiary(dir,{...entry,body:'续写'});
 assert.deepEqual(a.mood,['开心','放松']);assert.deepEqual(b.highlights,['甲']);assert.equal(a.created_at,b.created_at);
 assert.deepEqual(d.getDiary(dir,entry.date),b);assert.equal(d.listDiary(dir)[0].preview,'续写');assert.throws(()=>d.upsertDiary(dir,{...entry,body:''}));
});
test('owner diary follow-ups use the matching local day, never old claims or entry bodies',t=>{
 const dir=temporary(t), file=path.join(dir,'diary.db');
 const now=new Date(2026,11,28,23,39,56).getTime();
 const ref={account:'111',conv:'private:222',date:'2026-12-28',now:now-3000,title:'今天的谜题',body:'私人正文不应发送',mood:[],highlights:[]};
 const recentMessages=[{time:now-1200000,isSelf:true,text:'等会写日记'}, {time:now-4000,isSelf:true,text:'已经写完啦'}];
 const state={recentMessages,summary:'过时的错误摘要'};
 const context=(text,opts={})=>core.privateContext({account:ref.account,key:ref.conv,owner:true,
  diaryPath:file,seq:3,state,now,text,limits:{},memory:'过时的错误记忆',...opts});
 const question='对了，你写的是什么呀';
 assert.equal(context('写了没呀').diaryFact.状态,'无法核实');
 assert.equal(fs.existsSync(file),false);
 core.diary(file,'save',{...ref,date:'2026-12-27',title:'昨天的花园',now:now-86400000});
 assert.equal(context('写了没呀').diaryFact.状态,'未查到本会话已保存的日记');
 core.diary(file,'save',ref);
 assert.equal(context('今日日记写了吗',{now:ref.now-1}).diaryFact.状态,'未查到本会话已保存的日记');
 const reply=context(question);
 assert.equal(reply.diaryFact.标题,ref.title);
 assert.equal(context('你不是写了吗？').diaryFact.状态,'已保存');
 assert.equal(context('这是昨天的呀').diaryFact.日期,ref.date);
 assert.equal(context('昨天的日记写了什么').diaryFact.标题,'昨天的花园');
 assert.equal(context('日记写了吗').diaryFact.标题,undefined);
 const replyTo=(text,history)=>new core.FullEngine().completionBody({private:true,owner:true,history,text});
 assert.match(replyTo('能','我：写完有奖励不'),/上一个问题/);
 assert.match(replyTo('好哦','我：知道啦'),/不再重复/);
 assert.match(replyTo('🍚','我：给我留一点'),/不再复述/);
 assert.equal(context('日记写了吗',{now:new Date(2026,11,29,0,1).getTime()}).diaryFact.状态,'未查到本会话已保存的日记');
 const prompt=new core.FullEngine().completionBody({...reply,text:question,private:true,owner:true});
 assert.match(prompt,/今天的谜题/);
 assert.doesNotMatch(prompt,/私人正文|昨天的花园|过时的错误/);
 for(const opt of [{owner:false},{key:'group:222'},{account:''},{state:{...state,dialogWork:{key:'private:other'}}}]){
  assert.equal(context(question,opt).diaryFact,undefined);
 }
 for(const opt of [{account:'999'},{key:'private:888'},{diaryPath:null}]){
  assert.doesNotMatch(JSON.stringify(context(question,opt)),/今天的谜题|私人正文/);
 }
 for(const text of ['晚安','我在写日记','我的日记写了什么','写代码','我在写论文','我来写报告'])assert.equal(context(text).diaryFact,undefined);
 for(const change of [{time:now-1900000},{recalled:true},{seq:4}]){
  assert.equal(context(question,{state:{recentMessages:[{...recentMessages[0],...change}]}}).diaryFact,undefined);
 }
 for(const text of ['帮我写日记','帮我写今天的日记','把日记补上吧','现在写一篇日记'])assert.equal(core.fastEligible(text,160),false,text);
 for(const text of ['你写日记了吗','昨天日记写了什么',question])assert.equal(core.fastEligible(text,160),true,text);
 const history=['今天的日记呢','那…','要养成习惯呀'].map((plain,i)=>({time:now-60000+i,seq:i+1,isSelf:false,plain}));
 const intent=(text,rows=history)=>core.diaryIntent(text,rows,now);
 for(const msg of ['嗯，快去写吧','现在写一篇吧','去写吧','赶紧动笔','写下来吧','快点写完吧'])assert.equal(intent(msg),'write',msg);
 for(const msg of ['日记写完了吗','写了吗','写好了','写完了','怎么样啦？','还没呀','🥹','真的假的','你骗我😭','行，你加油','为啥还没写'])assert.equal(intent(msg),'check',msg);
 for(const msg of ['写日记吧','日记你去写吧','帮我写日记','把日记补上吧'])assert.equal(intent(msg,[]),'write',msg);
 for(const msg of ['我在写日记','写日记吗','不用写日记','不要写日记','日记快写完了嘛','在写日记吗'])assert.notEqual(intent(msg),'write',msg);
 for(const row of [{plain:'换个话题'},{plain:'写代码'},{plain:'吃饭了吗'},{recalled:true},{hasMedia:true},{hasForward:true},{seq:12}]){
   assert.notEqual(intent('快写吧',[...history,{time:now,seq:4,isSelf:false,plain:'嗯',...row}]),'write');
 }
 assert.notEqual(intent('快写吧',[{...history[0],isSelf:true}]),'write');
 assert.notEqual(intent('快写吧',[{...history[0],time:now-901000}]),'write');
 const check=text=>context(text,{seq:5,state:{recentMessages:[...history,{seq:4,time:now-3000,plain:'去写吧'}]}});
 for(const msg of ['🥹','怎么样啦','还没呀','真嘟假嘟']){
   assert.equal(check(msg).diaryFact.状态,'已保存');
   assert.equal(check(msg).memory,'');
 }
 const missing={状态:'未查到本会话已保存的日记'};
 for(const msg of ['我在努力写啦','差最后一点点了','我这就写','真的在写啦','再等一下下','写好了呀','还没写好，马上写','每天都有在写的']){
   assert.notEqual(core.diaryCheckedReply(msg,missing),msg,msg);
 }
 for(const msg of ['今天还没写呢','还没写好呢','今天我不想写了','没保存','我没在写'])assert.equal(core.diaryClaim(msg),false,msg);
 assert.match(core.diaryCheckedReply('还没写好呢',reply.diaryFact),/存好/);
 assert.match(core.diaryCheckedReply('正在写呢',{状态:'无法核实'}),/没法确认/);
 core.diary(file,'save',{...ref,account:'',conv:'',title:'旧记录'});
 assert.doesNotMatch(JSON.stringify(context(question)),/旧记录|今天的谜题/);
});
test('personal diary excerpts require the same account and conversation, legacy entries stay local',t=>{
 const file=path.join(temporary(t),'diary.db');
 const ref={date:'2026-01-01',account:'a',conv:'private:123456',body:'想写一句',title:'小事',now:100,mood:[],highlights:[]};
 const read=fields=>core.diary(file,'inspiration',{...ref,...fields});
 core.diary(file,'save',ref);
 assert.equal(read({})[0].impression,'想写一句');
 assert.deepEqual(read({account:'other'}),[]);
 assert.deepEqual(read({conv:'group:123456'}),[]);
 core.diary(file,'save',{...ref,account:'',conv:'',now:101,body:'未绑定'});
 assert.deepEqual(read({}),[]);
 assert.equal(core.diary(file,'get',ref).body,'未绑定');
});
test('recall scores match original, distinct speakers, lifecycle, dates',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-memory-'));const db=data.openMemoryDb(path.join(dir,'memory.db'));t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
 const {recallMemoryV4,scoreCandidate}=await load('memory/recall-v4');
 const {tokenize}=await load('memory/tokenize');
 const now=Date.now();
 for(let i=0;i<22;i++){
 data.addFact(db,{attr:'爱好',value:'喜欢学习'+i,subjectQq:String(10000+i%3),importance:i/22,confidence:0.8});
 data.addEvent(db,{summary:'学习记忆'+i,happenedAt:now-i*86400000*3,participants:['10000'],importance:0.9});
 }
 for(const range of [null,{kind:'range',from:now-86400000*12,to:now}]){
 const opts={speakerQqs:['10000'],text:'学习',limit:12,now,timeRange:range};
 const result=recallMemoryV4(db,opts);assert.ok(result.picked.length>0);
 for(const v of result.scored){
 const expected=scoreCandidate(v,{queryTokens:tokenize('学习'),qqs:opts.speakerQqs,timeRange:range,now});
 for(const metric of ['score','activation','person','relevance','time'])assert.ok(Math.abs(expected[metric]-v[metric])<1e-10,metric);
 }
 assert.ok(result.picked.filter(v=>v.type==='fact'&&v.row.subject_qq==='10000').length<=3)
 }
 const g=await load('memory/growth');
 assert.equal(g.classifyInterestSignal('帮我玩').kind,'instruction');
 g.setAffect(db,{convKey:'private:1',label:'开心',intensity:0.9});
 assert.match(g.buildGrowthContext(db,{convKey:'private:1'}),/开心/);
});
test('persona and token compatibility with previous code',async()=>{
 for(const [file,fn,values] of [['role-card','parseRoleSections',['开场\n## A 〔一代〕\n1\n## B [v2]\n2','## 标题 (reserved2)\n...']],['memory/tokenize','tokenize',['压力好大，我想去旅行','ＡＢＣ＋１２３','Python rust-编程','的了 焦虑','测试中文123 English']]]){
 const old=await import('../../../vendor/qq-bridge/src/'+file+'.js');const latest=await load(file);
 for(const value of values)assert.deepEqual(latest[fn](value),old[fn](value));
 }
});
test('media scheduler handles literals, timeouts, overflow and queue recovery',async()=>{
 const run=(kind,script,opts={})=>runNative(kind,process.execPath,['-e',script,'空 格 & echo'],{timeout:3000,...opts});
 for(const kind of ['cover','voice','draw','douyin'])assert.equal((await run(kind,'process.stdout.write(process.argv[1])')).stdout,'空 格 & echo');
 await assert.rejects(run('draw','setTimeout(()=>{},1000)',{timeout:50}),/TASK_TIMEOUT/);
 await assert.rejects(run('voice','console.log("12345678")',{maxBuffer:3}),/上限/);
 await assert.rejects(run('cover','process.exit(5)'),e=>e.code===5);
});
test('manager release rules, streamed checksum, Douyin ranking and local judge',async t=>{
 const file=path.join(temporary(t),'blob');fs.writeFileSync(file,'test');
 assert.equal(await core.hashFile(file),createHash('sha256').update('test').digest('hex').toUpperCase());
 // The final distribution strips the legacy updater after the staging checks.
 assert.ok(core.trustedDigest('sha256:'+'a'.repeat(64)));
 assert.ok(!core.allowedDownload('https://github.com.fake.test/'));
 const old=before('douyin/filters'),nu=after('douyin/filters');
 for(let i=0;i<100;i++){
 const item=old.normalizeFinding({id:i,title:'测试猫咪'.repeat(i%7),duration:i,stats:{like:i*3,collect:i%5,share:i%8,comment:i%12}});
 assert.equal(nu.scoreFinding(item),old.scoreFinding(item));assert.deepEqual(nu.hardFilter(item),old.hardFilter(item));
 item.score=nu.scoreFinding(item);
 for(const module of ['douyin/adapters/judge'])assert.deepEqual(await after(module).createLocalJudge().judge(item),await before(module).createLocalJudge().judge(item));
 }
});


test('native WAL search matches original across access boundaries',async t=>{
 const old=await import('../../../vendor/qq-bridge/src/memory/db.js');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-cross-'));const db=data.openMemoryDb(path.join(dir,'memory.db'));
 t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
 const now=Date.now(),file=db.location();
 assert.ok(file);
 for(let i=0;i<75;i++){
  const scope=['global','group:1','private:10101'][i%3],visibility=['global','group','private'][i%3];
  data.addFact(db,{attr:'学校',value:'班级 '+i,scope,visibility,subjectQq:String(10101+i%2)});
  data.addEvent(db,{summary:'学校 旅行 '+i,happenedAt:now-i*3600000,scope,visibility,participants:['10101']});
 }
 for(const convKey of ['private:10101','group:1','group:2'])for(const qqs of [[],['10101'],['10102','10101']])for(const timeRange of [null,{from:now-24*3600000,to:now}]){
   const opts={convKey,qqs,text:'学校 旅行',timeRange,limit:60,now};
   const expected=old.searchMemory(db,opts);
   const got=JSON.parse(core.search(file,convKey,qqs,opts.text,60,now,timeRange,null));
   assert.deepEqual(got,JSON.parse(JSON.stringify(expected)));
   assert.deepEqual(JSON.parse(JSON.stringify(data.searchMemory(db,opts))),got);
 }
 db.exec('BEGIN');
 try{
 data.addFact(db,{attr:'校验',value:'事务',subjectQq:'10103',atomic:false});
 assert.equal(data.searchMemory(db,{qqs:['10103']})[0].row.value,'事务');
 }finally{db.exec('ROLLBACK')}
});


test('quiet hours across midnight, download policy and pre-cancellation',async t=>{
 for(const hours of [['22:30-07:00'],['03:00-03:00'],['invalid','6:30-13:55'],['25:00-8:33']]){
 for(let m=0;m<1440;m+=10){
 const now=new Date(2025,0,1,0,m);
 assert.equal(after('douyin/rate-limit').isQuietNow(now,hours),before('douyin/rate-limit').isQuietNow(now,hours))
 }}
 const target=path.join(temporary(t),'invalid');
 const job=new core.Download();job.cancel();
 await assert.rejects(job.run('https://github.com/unused',target),/取消/);
 await assert.rejects(new core.Download().run('https://example.org',target),/GitHub/);
 assert.equal(fs.existsSync(target),false);
});
test('offline component install uses only the bundled host and rejects nonempty targets',{timeout:45000},async t=>{
 const {createInstallManager}=after('install-task');
 const dir=temporary(t),dest=path.join(dir,'含 空格');
 const paths={stateDir:path.join(dir,'state'),cacheDir:path.join(dir,'cache')};
 for(const p of Object.values(paths))fs.mkdirSync(p);
 const old=process.resourcesPath,envPath=process.env.PATH;
 t.after(()=>{process.resourcesPath=old;process.env.PATH=envPath});
 process.resourcesPath=path.dirname(project);process.env.PATH=process.env.SystemRoot+'\\System32';
 const agent=createInstallManager({paths});
 const install=async()=>{
 const r=agent.start({targetDir:dest,confirmed:true});assert.ok(r.ok,r.reason);
 for(let i=0;i<300;i++){const task=agent.status();if(['completed','failed'].includes(task.status))return task;await new Promise(resolve=>setTimeout(resolve,75))}
 throw Error('install timeout');
 };
 const result=await install();assert.equal(result.status,'completed',result.error);
 assert.equal(fs.existsSync(path.join(dest,'src/dafiyu-core.node')),true);
 assert.equal(fs.existsSync(path.join(dest,'config.json')),true);
 fs.writeFileSync(path.join(dest,'state-marker'),'ok');
 assert.equal((await install()).status,'failed');
 assert.equal(fs.readFileSync(path.join(dest,'state-marker'),'utf8'),'ok');
});

test('Rust supervisor relay verifies DSH identity and preserves original Host and WebSocket',{timeout:7000},async t=>{
 const target=await mock(t,(req,res)=>{
 if(req.url==='/'){res.writeHead(401);res.end('DSH Web Authentication Required');return}
 res.end(req.headers.host);
 });
 const ws=new WebSocketServer({server:target.server});ws.on('connection',s=>s.on('message',data=>s.send(data.toString())));
 t.after(()=>{for(const s of ws.clients)s.terminate();ws.close()});
 const spare=http.createServer();spare.listen(0,'127.0.0.1');await once(spare,'listening');
 const port=spare.address().port;await new Promise(resolve=>spare.close(resolve));
 const proxy=await core.startRelay(port,0,process.execPath);t.after(()=>proxy.close());
 const origin='127.0.0.1:'+port;
 assert.equal(await (await fetch('http://'+origin+'/check',{signal:AbortSignal.timeout(4000)})).text(),origin);
 const socket=new Socket('ws://'+origin+'/api/remote.mux');
 await once(socket,'open');socket.send('mock-stream');
 assert.equal((await once(socket,'message'))[0].data,'mock-stream');socket.close();
 await assert.rejects(core.startRelay(port,port,''),/port/);
});

test('fast routing, UTF-16 limits and bounded timings', () => {
  for (const msg of ['语音回复','[图片]','唱首歌','画一下','去玩游戏','/help','B站','模拟器','生成一幅图','']) {
    assert.equal(core.fastEligible(msg, 160), false, msg);
  }
  assert.equal(core.fastEligible('你好🍎', 3), false);
  assert.equal(core.fastEligible('你好🍎', 4), true);
  const m = new core.FastMetrics();
  assert.deepEqual(m.snapshot(), {samples:0});
  for (let i=1; i<=300; i++) m.record(i,1,2,3,4);
  const result=m.snapshot();
  assert.equal(result.samples,256);
  assert.deepEqual(result.beforeQueue,{p50Ms:172,p95Ms:288,meanMs:172});
  assert.equal(result.send.p95Ms,4);
});

test('read-only MCP dispatch, notifications, local probe and errors', async t => {
  const server=http.createServer((req,res)=>{
    assert.equal(req.url,'/get_login_info');
    res.end(JSON.stringify({status:'ok',retcode:0,data:{nickname:'fixture',user_id:123}}));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>server.close());
  const config={httpUrl:'http://127.0.0.1:'+server.address().port};
  const rpc=(method,params={})=>core.hostRpc({jsonrpc:'2.0',method,params,id:'fixture'},config);
  assert.equal((await rpc('initialize',{protocolVersion:'2025-03-26'})).result.protocolVersion,'2025-03-26');
  assert.equal((await rpc('tools/list')).result.tools.length,1);
  assert.equal((await rpc('tools/call',{name:'start'})).error.code,-32602);
  assert.equal((await rpc('tools/call',{name:'snowluma_status',arguments:{path:'x'}})).error.code,-32602);
  assert.equal(await core.hostRpc({jsonrpc:'2.0',method:'notifications/initialized'},{}),null);
  const probe=async()=>JSON.parse((await rpc('tools/call',{name:'snowluma_status'})).result.content[0].text);
  assert.equal((await probe()).nickname,'fixture');
  config.httpUrl='http://example.invalid';
  assert.equal((await probe()).reachable,false);
});

test('fast lane preserves FIFO through errors and allows parallel conversations',async()=>{
  const text=fs.readFileSync(path.join(project,'src/bridge.js'),'utf8');
  const block=text.slice(text.indexOf('  const fastCore ='),text.indexOf('  async function runFastReply('));
  const events=[], releases=[],pending=new Set();
  const run=async key=>{
    events.push(key);
    if (key==='private:2') return true;
    await new Promise(done=>releases.push(done));
    if(events.length===2) throw new Error('fixture');
    return true;
  };
  const [route,inflight]=new Function('core','cfg','pendingPrivateReplies','runFastReply',
    block+'\nreturn [tryFastReply,fastInflight]')(core,{socialV2:{fastPath:{apiKey:'fixture'}}},pending,run);
  const send=key=>route('private:'+key,{},{},'你好',{},performance.now());
  const first=send(1),second=send(1),third=send(1);
  assert.equal(await send(2),true);
  assert.deepEqual(events,['private:1','private:2']);
  releases.shift()();
  await assert.rejects(first,/fixture/);
  assert.equal(events.length,3);
  releases.shift()(); await second;
  assert.equal(events.length,4);
  releases.shift()(); await third;
  assert.equal(pending.size+inflight.size,0);
});

test('priority queue reserves bounded concurrency and guarantees ordinary progress',()=>{
 const q=new core.ReplyQueue();
 for(let i=0;i<6;i++)assert.equal(q.enter(i,false),true);
 for(let i=6;i<=10;i++)assert.equal(q.enter(i,i>6),false);
 assert.deepEqual(Array.from({length:5},()=>q.leave()),[7,8,9,6,10]);
 for(let i=0;i<6;i++)assert.equal(q.leave(),null);
 assert.equal(q.enter(11,true),true);
});
test('native message and cursor writes are atomic and conversation scoped',async t=>{
 const db=data.openMemoryDb(path.join(temporary(t),'memory.db'));
 const mod=await load('memory/extractor');
 mod.ensureExtractSchema(db);
 const writer=new core.MessageWriter(db.location());
 try{
 const e={convKey:'group:1',senderQq:'123456',text:'hello',sentAt:100,seq:4,msgKey:'e'};
 assert.equal(mod.ingestMessage(db,e,writer).inserted,true);
 assert.equal(mod.ingestMessage(db,e,writer).inserted,false);
 assert.equal(mod.ingestMessage(db,{...e,convKey:'group:2'},writer).inserted,true);
 db.exec("CREATE TRIGGER fail BEFORE UPDATE ON extract_cursors BEGIN SELECT RAISE(ABORT,'fixture'); END;");
 assert.throws(()=>mod.ingestMessage(db,{...e,seq:7,msgKey:'b',text:'next'},writer),/fixture/);
 assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n,2);
 assert.equal(db.prepare('SELECT max(last_seq) AS n FROM extract_cursors').get().n,4);
 }finally{writer.close();db.close()}
});

test('saturated fast lane prioritizes owner, reports counters and clears reservations',{timeout:3000},async()=>{
 const source=fs.readFileSync(path.join(project,'src/bridge.js'),'utf8');
 const code=source.slice(source.indexOf('  const fastCore ='),source.indexOf('  async function runFastReply('));
 const pending=new Set(),order=[];let open;
 const gate=new Promise(r=>open=r);
 const run=async(key,st,inbound)=>{
   order.push(key);if(order.length<=6)await gate;inbound.answeredBy='fast';return true;
 };
 const [route,stats,waiters]=new Function('core','cfg','pendingPrivateReplies','runFastReply',
    code+'\nreturn [tryFastReply,fastStats,fastWaiters]')(core,{ownerQQ:8,socialV2:{fastPath:{apiKey:'fixture'}}},pending,run);
 const tasks=Array.from({length:8},(_,idx)=>route('private:'+(idx+1),{},{},'你好',{user_id:idx+1},performance.now()));
 assert.equal(stats.active,6);assert.equal(stats.queued,2);
 assert.equal(await route('group:9',{},{},'帮我画图',{user_id:8},performance.now()),false);
 open();await Promise.all(tasks);
 assert.deepEqual(order.slice(6),['private:8','private:7']);
 assert.deepEqual(stats,{routed:9,attempted:8,sent:8,failed:0,active:0,queued:0});
 assert.equal(pending.size+waiters.size,0);
});

test('relay follows a configured loopback port and preserves explicit overrides',()=>{
  assert.equal(core.localRelayPort('http://127.0.0.1:23080',''),23080);
  assert.equal(core.localRelayPort('http://127.0.0.1:23080','31081'),31081);
  for(const host of ['https://example.org:12001','http://127.0.0.1:81','bad',''])
    assert.equal(core.localRelayPort(host,''),3080);
  for(const port of ['-1','0','70000','not-a-port'])assert.throws(()=>core.localRelayPort('',port));
});
test('stop IPC rejects non-instance keys and missing servers',async()=>{
  await assert.rejects(core.waitBridgeStop('untrusted'),/launch key/);
  assert.equal(await core.requestBridgeStop(0,'a'.repeat(32)),false);
  assert.equal(await core.requestBridgeStop(process.pid,'a'.repeat(32)),false);
});

test('reply formatting, history isolation and non-overlapping timing totals',()=>{
 assert.deepEqual(core.messageSegments('x[Cq:bad]','-81','123456'),[
   {type:'reply',data:{id:'-81'}},{type:'at',data:{qq:'123456'}},{type:'text',data:{text:'x[CQ：bad]'}}]);
 assert.throws(()=>core.messageSegments('x','0',''));
 assert.throws(()=>core.messageSegments('x','','all'));
 const h=[{seq:1,text:'one'},{seq:2,isSelf:true,plain:'ok'},{seq:3,text:'future'}];
 assert.equal(core.fastHistory(h,true,2,2),'群友：one\n我：ok');
 assert.equal(core.fastHistory(h,false,2,1),'群友：future');
 const f=new core.FastMetrics();f.record(1,2,3,4,50,15,32);
 assert.equal(f.snapshot().total.meanMs,60);assert.equal(f.snapshot().gateway.meanMs,32);
});
test('transactional auto-review applies only local evidence, rejects ambiguity and rolls back token failures',async t=>{
 const db=data.openMemoryDb(path.join(temporary(t),'memory.db'));
 try{
 const mod=await load('memory/extractor');mod.ensureExtractSchema(db);
 const worker=await load('memory/worker');
 const review=(maxPerDay=0)=>worker.reviewPendingAutoSafe({db,config:{autoReview:{enabled:true,maxPerDay}}});
 db.exec("INSERT INTO messages(conv_key,sender_qq,msg_key,sent_at,batch_key,text) VALUES('group:1','123456','a',100,'b','hello')");
 const add=(kind,subject,attr,value,summary,conv='group:1',type='multi')=>db.prepare(
   "INSERT INTO memory_candidates(kind,subject_qq,subject_name,attr,value,summary,kind_of_fact,scope,visibility,quality,confidence,conv_key,batch_key,status,source_type,created_at) VALUES(?,?,'Alice',?,?,?,?,?,'group','valid',0.95,?,'b','pending','auto',?)"
 ).run(kind,subject,attr,value,summary,type,conv,conv,Date.now());
 add('fact','123456','兴趣','画画',null,'group:1','single');
 add('fact','123456','兴趣','唱歌',null,'group:1','single');
 add('fact',null,'名字','Alice',null);
 add('fact','123456','隐私','禁止',null,'group:2');
 add('event',null,null,null,'一起画画');
 db.exec("INSERT INTO aliases(name,conv_key,qq) VALUES('Alice','group:1','123456'),('Alice','group:1','234567')");
 assert.equal(review(1),1);assert.equal(review(1),0);
 assert.equal(review(),1);
 assert.equal(db.prepare('SELECT happened_at FROM events').get().happened_at,100);
 assert.equal(db.prepare("SELECT count(*) n FROM memory_candidates WHERE status='pending'").get().n,3);
 add('event',null,null,null,'一起画画');
 assert.equal(review(),1);assert.equal(db.prepare('SELECT count(*) n FROM events').get().n,1);
 add('fact','123456','科目','语文',null);
 db.exec("CREATE TRIGGER abort_token BEFORE INSERT ON memory_tokens BEGIN SELECT RAISE(ABORT,'intentional'); END;");
 assert.equal(review(),0);assert.equal(db.prepare('SELECT count(*) n FROM facts').get().n,1);
 db.exec('DROP TRIGGER abort_token');assert.equal(review(),1);assert.equal(review(),0);
 }finally{db.close()}
});
test('native tool allowlist rejects unknown tools and ignores notifications',()=>{
 const host=new core.ToolRouter('fixture','1',[{name:'only',inputSchema:{type:'object'}}]);
 const route=(method,params={})=>host.route(JSON.stringify({jsonrpc:'2.0',id:4,method,params}));
 assert.equal(route('tools/call',{name:'bad'}).reply.error.code,-32602);
 assert.equal(route('tools/call',{name:'only',arguments:[]}).reply.error.code,-32602);
 assert.equal(route('tools/call',{name:'only'}).invoke,'only');
 assert.equal(host.route('bad').reply.error.code,-32700);
 assert.equal(host.route('{"jsonrpc":"2.0","method":"notifications/initialized"}'),null);
});
test('packaged MCP tool inventories and required fields match SDK without calling real tools',{timeout:30000},async t=>{
 const {spawnSync}=await import('node:child_process');
 const dir=temporary(t);
 const input=[{id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}}},{method:'notifications/initialized'},{id:2,method:'tools/list'}].map(x=>JSON.stringify({jsonrpc:'2.0',...x})).join('\n')+'\n';
 for(const file of ['mcp-web-search-safe','mcp-snowluma-safe','mcp-android']){
   const inventory=legacy=>{
    const result=spawnSync(process.execPath,[path.join(project,'src',file+'.js')],{input,encoding:'utf8',timeout:5000,cwd:dir,windowsHide:true,
      env:{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir,APPDATA:dir,USERPROFILE:dir,LOCALAPPDATA:dir,QQ_BRIDGE_STATE_DIR:dir,DAFIYU_MCP_SDK:legacy?'1':'0'}});
    assert.equal(result.status,0,file+': '+result.stderr.slice(-600));
    const response=result.stdout.trim().split('\n').map(JSON.parse).find(x=>x.id===2);
    assert.ok(response?.result?.tools?.length,file+' tools missing');
    return response.result.tools.map(x=>[x.name,Object.keys(x.inputSchema.properties??{}).sort(),[...(x.inputSchema.required??[])].sort()]);
   };
   assert.deepEqual(inventory(false),inventory(true),file);
 }
});

test('native process wait respects timeouts, rejects invalid PIDs and never kills',async()=>{
  assert.equal(await core.waitForExit([0],5),false);
  const at=performance.now();
  assert.equal(await core.waitForExit([process.pid],40),true);
  assert.ok(performance.now()-at>=25);
});

test('13 digit JS wall clock and long sequence survive N-API, never enter the breaker',async t=>{
 const file=path.join(temporary(t),'clock.db');
 const db=data.openMemoryDb(file);
 const mod=await load('memory/extractor');mod.ensureExtractSchema(db);
 const writer=new core.MessageWriter(file);
 try{
  for(let i=0;i<12;i++){
   const sentAt=Date.now()+i, seq=1798176994791+i;
   const m={convKey:'private:45678',messageId:seq,seq,sentAt,text:'fixture',senderQq:'45678'};
   assert.equal(mod.ingestMessage(db,m,writer).inserted,true);
   assert.equal(mod.ingestMessage(db,m,writer).inserted,false);
   const row=db.prepare('SELECT sent_at,seq FROM messages WHERE msg_key=?').get('mid:'+seq);
   assert.equal(row.sent_at,sentAt);assert.equal(row.seq,seq);
   assert.ok(db.prepare('SELECT updated_at FROM extract_cursors').get().updated_at>1700000000000);
  }
  for(const sent of [null,1.5,9007199254740992])assert.throws(()=>writer.ingest({conv:'group:1',key:'bad',sent}));
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,12);
 }finally{writer.close();db.close()}
});
test('native completion: split UTF8 SSE, usage, JSON, truncation, redirect, timeout and abort',async t=>{
 let hits=0;
 const {base}=await mock(t,(req,res)=>{
  hits++;
  if(req.url.startsWith('/timeout'))return;
  if(req.url.startsWith('/redirect')){res.writeHead(302,{location:'/other'});return res.end()}
  if(req.url.startsWith('/json')){res.writeHead(200,{'content-type':'application/json'});return res.end('{"choices":[{"message":{"content":"ok"}}]}')}
  res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'});
  const body=Buffer.from(': trace\r\n\r\ndata: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: {"choices":[],"usage":{"total_tokens":12}}\n\n');
  const at=body.indexOf('好')+1;
  res.write(body.subarray(0,at));setTimeout(()=>{res.write(body.subarray(at));res.end(req.url.startsWith('/bad')?'':'data: [DONE]\n\n')},15);
 });
 const call=(suffix,req=new core.Completion(),timeout=1000)=>req.request(base+suffix,'test','{}',timeout);
 const out=await call('/sse');assert.equal(out.data.choices[0].message.content,'你好');assert.equal(out.data.usage.total_tokens,12);assert.ok(out.firstMs<=out.completeMs);
 assert.equal((await call('/json')).data.choices[0].message.content,'ok');
 await assert.rejects(call('/bad'),/incomplete/);
 const before=hits;await assert.rejects(call('/redirect'));assert.equal(hits,before+1);
 await assert.rejects(call('/timeout',undefined,35),/timeout/);
 const job=new core.Completion(),pending=call('/timeout',job);job.abort();await assert.rejects(pending,/cancelled/);
 const timing=new core.FastMetrics();timing.record(1,2,3,50,10,2,8,15,46);timing.record(1,2,3,50,10);
 assert.equal(timing.snapshot().firstToken.meanMs,15);assert.equal(timing.snapshot().total.meanMs,66)
});
test('native chat preserves the prompt, returns only ledger metadata and honors cancellation',async t=>{
 const input={model:'fixture',stream:false,role:'角色',card:'设定',owner:false,memory:'摘要',history:'甲：上一句',text:'你好',sender:'乙'};
 const expected=JSON.parse(new core.FullEngine().completionBody(input));
 const {base}=await mock(t,async(req,res)=>{
   let data='';for await(const chunk of req)data+=chunk;
   assert.deepEqual(JSON.parse(data),expected);
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify(req.url.startsWith('/empty')?{}:{
     model:'fixture',usage:{total_tokens:23},created:12345,detail:'ignore',
     choices:[{message:{content:'\ufeff “「 收到啦 」” '}}]
   }));
 });
 const job=new core.Completion();
 const result=await job.chat(base,'test',input,2500);
 assert.equal(result.reply,'收到啦');
 assert.deepEqual(result.data,{model:'fixture',usage:{total_tokens:23},created:12345});
 assert.equal((await job.chat(base+'/empty','test',input,2500)).reply,'');
 job.abort();
 await assert.rejects(job.chat(base,'test',input,2500),/cancelled/);
});
test('coalesced session saves preserve other chats, reset and cold reload',t=>{
 const file=path.join(temporary(t),'social-v2.json'),store=new core.SessionStore(file);
 assert.equal(store.save(false,false,[['group:2','{}']]),false);
 store.save(false,true,[['private:1','{"name":"原样"}'],['group:2','{}']]);
 for(let n=0;n<250;n++)assert.ok(store.save(false,false,[['group:2',JSON.stringify({n})]]));
 store.flush();assert.deepEqual(JSON.parse(fs.readFileSync(file)),{paused:false,conversations:{'private:1':{name:'原样'},'group:2':{n:249}}});
 store.trim();assert.equal(store.save(true,false,[['group:2','{}']]),false);
 store.save(true,true,[]);store.flush();assert.deepEqual(JSON.parse(fs.readFileSync(file)),{paused:true,conversations:{}});
 const fail=new core.SessionStore(path.join(file,'absent'));fail.save(false,true,[]);assert.throws(()=>fail.flush());
});
test('extraction window preserves JS ordering and attempts roll back with failed updates',async t=>{
 const file=path.join(temporary(t),'memory.db'),db=data.openMemoryDb(file);
 try{
  const mod=await load('memory/extractor');mod.ensureExtractSchema(db);
  for(let i=1;i<7;i++)mod.ingestMessage(db,{convKey:'group:'+(i%2),messageId:i,sentAt:Date.now(),seq:i,text:'fixture',senderQq:'45678'});
  db.exec('UPDATE messages SET extracted=1 WHERE id<=2');
  const old=mod.selectBatch(db,{batchSize:4,contextSize:1}),win=await core.extractWindow(file,4,1);
  assert.deepEqual(win.rows.map(r=>r.id),old.ids);assert.deepEqual(win.contextRows.map(r=>r.id),[1]);
  const fail=()=>core.extractionFailure(file,old.batchKey,old.convKey,old.ids,'synthetic',2,Date.now());
  await assert.rejects(core.extractionFailure(file,old.batchKey,old.convKey,[3,4],'synthetic',2,Date.now()));
  assert.equal(await fail(),1);
  db.exec("CREATE TRIGGER abort_dead BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  await assert.rejects(fail());assert.equal(db.prepare('SELECT COUNT(*) n FROM extract_dead_letters').get().n,0);
  db.exec('DROP TRIGGER abort_dead');assert.equal(await fail(),2);
  await assert.rejects(fail());
  assert.equal(db.prepare('SELECT COUNT(*) n FROM messages WHERE extracted=2').get().n,2);
 }finally{db.close()}
});

test('durable memory outbox retries only its intended database and never duplicates',async()=>{
  const {DatabaseSync}=await import('node:sqlite');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-outbox-'));
  const dst=path.join(dir,'history.db'),spool=path.join(dir,'pending.sqlite');
  const m={conv:'private:42',key:'mid:233',qq:'42',text:'hello',sent:1798176899204,owner:true};
  const db=new DatabaseSync(dst);
  try{
    db.exec('CREATE TABLE messages(conv_key,msg_key,seq,sender_qq,sender_name,text,media_note,sent_at,is_self,is_owner,extracted,UNIQUE(conv_key,msg_key));CREATE TABLE extract_cursors(conv_key PRIMARY KEY,last_msg_key,last_seq,updated_at);BEGIN IMMEDIATE;');
    assert.equal(core.retainMessage(spool,dst,m),true);
    assert.equal(core.retainMessage(spool,dst,m),false);
    assert.throws(()=>core.retainMessage(spool,dst,{...m,sent:0.5}));
    await assert.rejects(core.drainMessages(spool,dst));
    db.exec('ROLLBACK');
    assert.equal((await core.drainMessages(spool,path.join(dir,'other.db'))).restored,0);
    assert.deepEqual(await core.drainMessages(spool,dst),{pending:0,restored:1});
    core.retainMessage(spool,dst,m);
    assert.deepEqual(await core.drainMessages(spool,dst),{pending:0,restored:0});
    assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE sent_at=?').get(m.sent).n,1);
    const ledger=new DatabaseSync(spool);
    try{
      const bad=ledger.prepare('INSERT INTO retry(target,conv,mid,payload) VALUES(?,?,?,?)');
      for(let i=0;i<32;i++)bad.run(dst,m.conv,'invalid-'+i,i===1?JSON.stringify(m):'{');
      core.retainMessage(spool,dst,{...m,key:'mid:234'});
      assert.deepEqual(await core.drainMessages(spool,dst),{pending:33,restored:0});
      assert.deepEqual(await core.drainMessages(spool,dst),{pending:32,restored:1});
      assert.equal(ledger.prepare('SELECT count(*) n FROM retry').get().n,32);
      assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,2);
    }finally{ledger.close();}
  }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('image metadata uses encoded dimensions without decoding the payload',()=>{
 const png=Buffer.from('89504e470d0a1a0a0000000d494844520000032000000258','hex');
 const gif=Buffer.from('47494638396120035802','hex');
 const jpg=Buffer.from('ffd8ffe000040000ffc00008080258032001','hex');
 const webp=Buffer.from('524946461600000057454250565038580a000000000000001f0300570200','hex');
 for (const buf of [png,gif,jpg,webp]){
   assert.deepEqual(core.imageDimensions(buf),{width:800,height:600});
   for(let n=0;n<buf.length;n++)assert.equal(core.imageDimensions(buf.subarray(0,n)),null);
 }
 const oversized=Buffer.from(png);oversized.writeUInt32BE(1000000,16);
 assert.ok(core.imageDimensions(oversized).width*600>64000000);
 assert.equal(core.imageDimensions(Buffer.from('not an image')),null);
});

test('private recall excludes superseded values, other sessions and nonpublic global rows', t=>{
  const file=path.join(temporary(t),'test.db'),db=data.openMemoryDb(file);
  try{
    const add=db.prepare("INSERT INTO facts(subject_qq,attr,value,scope,visibility,status,created_at,updated_at) VALUES('123456','偏好',?,?,?,?,1,1)");
    add.run('当前事实','private:123456','private','active');
    add.run('其他会话','private:777777','private','active');
    add.run('群内信息','group:7','group','active');
    add.run('旧事实','private:123456','private','superseded');
    add.run('已撤回','private:123456','private','retracted');
    add.run('未公开','global','private','active');
    add.run('公开事实','global','global','active');
    add.run('群内全局','global','group','active');
    const search=key=>JSON.parse(core.search(file,key,['123456'],'偏好',40,Date.now())).map(x=>x.row.value).sort();
    assert.deepEqual(search('private:123456'),['当前事实','公开事实'].sort());
    assert.deepEqual(search('private:777777'),['其他会话','公开事实'].sort());
    assert.deepEqual(search('group:7'),['群内信息','群内全局','公开事实'].sort());
  }finally{db.close()}
});

test('calendar-day ledger excludes baselines, future, previous-day, and replayed samples',async t=>{
 const {createTokenLedger}=await load('token-ledger');
 const {priceUsage}=await load('model-prices');
 const file=path.join(temporary(t),'usage.jsonl');
 const now=new Date(2026,11,28,12).getTime(),midnight=new Date(2026,11,28).getTime();
 const row={k:'turn',t:midnight,sid:'one',seq:2,turn:1,step:1,retry:0,model:'deepseek-chat',b:{cacheMiss:123,cacheHit:4,output:9}};
 const rows=[row,row,{...row,seq:1,b:{output:1}},{...row,sid:'two',t:midnight-1},{...row,sid:'three',t:now+1},{...row,sid:'four',k:'base'}];
 const raw=rows.map(r=>JSON.stringify(r)).join('\n')+'\n{';
 fs.writeFileSync(file,raw);
 const stats=createTokenLedger({file,now:()=>now}).today();
 assert.equal(stats.requests,1);assert.equal(stats.tokens,136);assert.ok(stats.partial);
 assert.equal(stats.cost,priceUsage(row.b,{model:row.model,at:midnight}).cost.total);
 assert.equal(fs.readFileSync(file,'utf8'),raw);
 assert.deepEqual(Object.keys(stats).sort(),['cost','partial','requests','symbol','tokens']);
});

test('private intent stays out of confirmed facts until a later explicit purchase',async t=>{
 const db=data.openMemoryDb(path.join(temporary(t),'memory.db'));
 try{
  const mod=await load('memory/extractor');mod.ensureExtractSchema(db);
  const worker=await load('memory/worker');
  const review=()=>worker.reviewPendingAutoSafe({db,config:{autoReview:{enabled:true,maxPerDay:0}}});
  const add=(batch,text)=>{
   db.prepare("INSERT INTO messages(conv_key,sender_qq,msg_key,sent_at,batch_key,text) VALUES('private:123456','123456',?,?,?,?)").run(batch,Date.now(),batch,text);
   db.prepare("INSERT INTO memory_candidates(kind,subject_qq,attr,value,kind_of_fact,scope,visibility,quality,confidence,conv_key,batch_key,status,source_type,created_at,self_stated) VALUES('fact','123456','订阅','甲方案','multi','private:123456','private','valid',0.95,'private:123456',?,'pending','auto',?,1)").run(batch,Date.now());
  };
  add('plan','我想买甲方案或者乙方案');
  assert.equal(review(),0);
  assert.equal(db.prepare("SELECT count(*) n FROM facts").get().n,0);
  assert.equal(db.prepare("SELECT reason FROM memory_candidates WHERE batch_key='plan'").get().reason,'auto:watch');
  add('confirmed','我已经买了甲方案');
  assert.equal(review(),1);
  assert.equal(db.prepare("SELECT count(*) n FROM facts WHERE attr='订阅' AND value='甲方案' AND status='active'").get().n,1);
  assert.equal(review(),0);
 }finally{db.close()}
});

test('4.14 date continuity, local material, refusal, invalid model output, atomic create-only receipt',t=>{
 const file=path.join(temporary(t),'diary.db'),now=new Date(2027,0,1,9).getTime();
 const rows=['去年的风筝','昨天的日记','你没写🥹'].map((plain,i)=>({plain,isOwner:true,isSelf:false,time:now-(i?3000:86400000),seq:i+1}));
 const plan=core.diaryPlan('昨天的补上嘛',rows,now);
 assert.equal(plan.intent,'write');assert.equal(plan.date,'2026-12-31');
 assert.equal(core.diaryPlan('还没呀',rows,now).date,plan.date);
 assert.equal(core.diaryPlan('今天的呢',rows,now).date,'2027-01-01');
 assert.equal(core.diaryPlan('给我看看',rows,now).date,plan.date);
 assert.equal(core.diaryPlan('这是昨天的日记',[],now).date,plan.date);
 assert.equal(core.diaryPlan('快去写吧',[...rows,{plain:'去吃饭',time:now}],now),null);
 assert.equal(core.diaryPlan('现在写吧',[...rows,{plain:'取消',recalled:true,time:now}],now),null);
 const opts={now,rows,text:'昨天的补上嘛',seq:4,account:'321',key:'private:123',card:'聊天'};
 for(const plain of ['不写日记了','别把昨天的日记补上','取消补写','不用再写了']){
   assert.equal(core.diaryPlan('快去写吧',[...rows,{plain,time:now}],now),null);
 }
 for(const text of ['不写日记了','不要补写昨天的日记','别把昨天的日记补上','你平时写日记吗','你写日记的时候喜欢听歌吗','我在写日记','写日记好玩']){
   assert.notEqual(core.diaryIntent(text,[],now),'write');
   assert.equal(core.diaryDraft({...opts,text}),null);
 }
 for(const text of ['补写上周的日记','把明天的日记补上','把12月15日的日记补上','把昨天今天的日记补上']){
   assert.equal(core.diaryDraft({...opts,text}),null);
 }
 assert.equal(core.diaryPlan('补写昨天的日记',[],now).date,plan.date);
 assert.equal(core.diaryPlan('前天的日记',[],now).date,'2026-12-30');
 for(const [line,kind] of [['语音发了','voice'],['表情包发出去了','sticker'],['图发给你了','draw'],['翻唱发好了','song']]){
   assert.deepEqual(core.actionClaims(line,''),[kind]);
   assert.deepEqual(core.actionClaims('还没'+line,''),[]);
 }
 const draft=core.diaryDraft(opts);
 assert.equal(draft.date,plan.date);assert.match(JSON.stringify(draft.messages),/去年的风筝/);
 assert.doesNotMatch(JSON.stringify(draft.messages),/你没写/);
 assert.equal(core.diaryDraft({...opts,key:'group:123'}),null);
 assert.equal(core.diaryDraft({...opts,rows:[{...rows[0],recalled:true},...rows.slice(1)]}),null);
 assert.equal(core.diaryDraft({...opts,rows:[{...rows[0],plain:'密码:12345'},...rows.slice(1)]}),null);
 for(const x of ['补好啦','昨天的补上了','已经补好了'])assert.ok(core.diaryClaim(x),x);
 assert.ok(!core.diaryClaim('还没补上'));
 const commit=v=>core.diaryFinish(file,draft,JSON.stringify(v),now);
 for(const v of [{write:false},{write:true,body:''},{write:true,body:'秘密 sk-123'}]){
   assert.doesNotMatch(commit(v),/已经存/);assert.equal(fs.existsSync(file),false);
 }
 assert.match(commit({write:true,title:'初冬',body:'只写给自己看',date:'2027-01-01'}),/昨天的日记写好/);
 assert.match(commit({write:true,body:'不要覆盖'}),/没覆盖/);
 assert.equal(core.diary(file,'get',{date:plan.date}).body,'只写给自己看');
 const value=core.privateContext({...opts,owner:true,diaryPath:file,state:{recentMessages:rows},text:'你没写🥹'});
 assert.equal(value.diaryFact.状态,'已保存');assert.equal(value.diaryFact.日期,plan.date);
});

test('public fast tasks require explicit single imperatives and bounded validated output',()=>{
 for(const [kind,input] of [['signature','换个签名吧'],['post','发条说说，内容你自己决定']]){
  const task=core.socialDraft(kind,input);
  assert.equal(task.kind,kind);
  assert.equal(task.messages.length,2);
  assert.equal(core.socialContent(kind,'{"publish":false}').publish,false);
  assert.equal(core.socialContent(kind,'{"publish":true,"text":"今天的云像小鱼。"}').text,'今天的云像小鱼。');
  for(const text of ['','@好友','[CQ:at,qq=123]','example.com','号码 １２３４５','密钥 abc','ping\npong','哈'.repeat(161)])
   assert.equal(core.socialContent(kind,JSON.stringify({publish:true,text})),null,text);
  for(const bad of ['{}','{"publish":true,"text":"abc","id":2}','{"publish":false,"publish":true,"text":"a"}','不是 JSON'])
   assert.equal(core.socialContent(kind,bad),null,bad);
  for(const request of ['换过签名了吗','不要发说说','想不想换个签名','发个说说？','看看说说','换签名和发说说','发个说说，加上照片','把签名改成今天','改吧改吧','发说说给我看'])
   assert.equal(core.socialDraft(kind,request),null,request);
 }
});
