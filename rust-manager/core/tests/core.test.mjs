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
test('ACL and bounded conversation deduplication',()=>{
 assert.equal(core.coreVersion(),'2.1.0');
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
 const up=after('updates');assert.ok(up.isTrustedDigest('sha256:'+'a'.repeat(64)));
 assert.ok(!up.isAllowedDownloadHost('https://github.com.fake.test/'));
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
