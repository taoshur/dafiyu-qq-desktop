// Run the packaged entry point against two loopback fixtures, never the user's directories.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import {once} from 'node:events';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {WebSocketServer} from 'ws';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
const require=createRequire(import.meta.url);
const resources=path.join(process.env.DF_TEST_BUILD||fileURLToPath(new URL('../../stage',import.meta.url)),'resources');
async function listenLocal(server){
  // Windows may assign a port blocked by fetch, e.g. 10080.
  for(let n=0;n<12;n++){
    server.listen(0,'127.0.0.1');await once(server,'listening');
    if(![1719,1720,1723,2049,3659,4045,5060,5061,6000,6566,6665,6666,6667,6668,6669,6697,10080].includes(server.address().port))return;
    await new Promise(resolve=>server.close(resolve));
  }
  throw Error('no suitable local port');
}
const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-rs-loop-'));
const servers=[];
const matrix=process.env.DF_MATRIX==='1';
const resident=process.env.DF_RESIDENT==='1';
const full=resident||process.env.DF_FULL==='1';
const chatTest=process.env.DF_TEST_FAST==='1';
const harness=process.env.DF_HARNESS==='1';
const policy=process.env.DF_TEST_POLICY||'eco';
const official46=process.env.DF_BASELINE46==='1';
const baseline=process.env.DF_BASELINE41==='1';
const previous=process.env.DF_BASELINE42==='1';
const direct=resident&&process.env.DF_DIRECT==='1';
const warm=!direct&&resident&&!baseline&&['balanced','performance'].includes(policy)&&chatTest;
const outbox=[],rpc=[],requests=[],receipts=[];
function record(message){receipts.push(performance.now());outbox.push(message)}
let modelCalls=0,extracts=0;
const notePrompts=[];
const latency=direct&&!matrix&&process.env.DF_LATENCY==='1';
const soakSeconds=Number(process.env.DF_SOAK_SECONDS||0);
if(soakSeconds)assert.ok(direct&&chatTest&&!matrix&&!latency&&soakSeconds>0&&soakSeconds<=168*3600);
let soakCount=0;
const watch=direct&&!matrix&&process.env.DF_FEEDS==='1';
let polls=0,commentPages=0;
const stickers=direct&&!matrix&&process.env.DF_STICKERS==='1';
const stickerOut=[];
const edge=direct&&!matrix&&process.env.DF_EDGE==="1";
const diaryRun=direct&&process.env.DF_DIARY==='1';
const writeDiary=direct&&process.env.DF_DIARY_WRITE==='1';
const faceRun=direct&&process.env.DF_FACE==='1';
const socialRun=direct&&process.env.DF_SOCIAL||'';
const socialWrites=[];
const lightweight=socialRun.startsWith('fast-');
const pokeRun=direct&&process.env.DF_POKE==='1';
const fixedPoke=pokeRun&&process.env.DF_FIXED==='1';
const rotatePoke=pokeRun&&process.env.DF_ROTATE==='1';
const failedPoke=pokeRun&&process.env.DF_POKE_FAIL==='1';
let reflexes=0;
const notes=direct&&!matrix&&process.env.DF_NOTES==='1';
const timed=resident&&!matrix&&process.env.DF_TIMED==='1';
async function endpoint(){
 const server=http.createServer(async(req,res)=>{
 if(chatTest && req.url.startsWith('/?token='))res.setHeader('set-cookie','test=fixture; Path=/');
 if(chatTest && req.url.startsWith('/api/') && req.method==='POST'){
   let body='';req.setEncoding('utf8');
   for await(const part of req)body+=part;
   const {rpcId}=JSON.parse(body);
   if(matrix||edge||pokeRun||socialRun) rpc.push(JSON.parse(body));
   res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({type:'server-response',rpcId,result:{ok:true,value:{namespaces:[],presets:matrix||edge||pokeRun||socialRun?[{id:'qq-chat-v2'}]:[],workspace:{workspaceId:'fixture-workspace'},sessionId:'fixture-session'}}}));
   return;
 }
 if(watch&&req.url==='/get_qzone_feeds'){
   assert.equal(req.headers.authorization,'Bearer test');
   polls++;
   if(polls===1){res.writeHead(503);res.end();return}
   const feeds=[{key:'baseline',uin:66666,html:'text'},{key:'advertisement-1',uin:88888}];
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({status:'ok',retcode:0,data:{feeds}}));return;
 }
 if(watch&&req.url==='/get_qzone_msg_detail'){
   commentPages++;
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({status:'ok',retcode:0,data:{comments:[{comment_id:1,uin:88888,content:'历史评论'}]}}));return;
 }
 if(req.url==='/chat/completions'){
   let payload='';for await(const chunk of req)payload+=chunk;
   if(notes&&JSON.parse(payload).temperature===.3){
     const body=JSON.parse(payload);
     notePrompts.push(body.messages[0].content);
      const content=body.response_format?JSON.stringify({summary:'本地摘要测试',follow:'下次核对计划',mood:'',topic:'测试话题',users:[{name:'私聊',traits:['友善','友善']},{name:'我',traits:['错误归属']}]}):'本地摘要测试';
     res.writeHead(200,{'content-type':'application/json'});
     res.end(JSON.stringify({choices:[{message:{content}}]}));return;
   }
   if(timed&&JSON.parse(payload).stream===false){
     extracts++;
     res.writeHead(200,{'content-type':'application/json'});
     const fact={subject_qq:'66666',subject_name:'Fixture User',attr:'水果偏好',value:'喜欢黄桃',self_stated:true,confidence:.96};
     const result=direct?{facts:[fact,fact,{...fact,subject_qq:'77777',subject_name:'Unverified',value:'喜欢香蕉'}],events:[{summary:'一起讨论了夏天的水果',confidence:.6}]}:{facts:[],events:[]};
     res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
     return;
   }
   assert.equal(JSON.parse(payload).stream,true);
   if(matrix||direct)requests.push(JSON.parse(payload));
   modelCalls++;
   if(failedPoke&&modelCalls===4){res.writeHead(503);res.end('offline');return}
   if(pokeRun&&modelCalls===5)await delay(3500);
   if(edge&&modelCalls===4)await delay(400);
   if(edge&&modelCalls===6){res.writeHead(503);res.end('offline');return}
   if(matrix && modelCalls===4) await delay(300);
   if(matrix && modelCalls===5){ res.writeHead(503);res.end('fixture unavailable');return; }
   res.writeHead(200,{'content-type':'text/event-stream'});
   for(const content of lightweight&&modelCalls===4?['{"publish":true,"text":"今天的云像小鱼。"}']:writeDiary&&modelCalls===3?['{"write":true,','"title":"初春","body":"不会发出的测试日记"}']:['收到第',modelCalls+'条'])res.write('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n');
   if(process.env.DF_USAGE==='1'&&(modelCalls===1||(writeDiary&&modelCalls===3))){
     res.write('data: '+JSON.stringify({choices:[],usage:{prompt_tokens:422,completion_tokens:15,prompt_cache_hit_tokens:0}})+'\n\n');
   }
   res.end('data: [DONE]\n\n');
   return;
 }
 if(req.url==='/send_private_msg'||req.url==='/send_group_msg'){
   let body='';req.setEncoding('utf8');
   for await(const part of req)body+=part;
   record(JSON.parse(body));
   await delay(35);
 }
 res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({status:'ok',retcode:0,data:{online:true,good:true}}))});
 await listenLocal(server);servers.push(server);
 const w=new WebSocketServer({server});servers.push(w);
 return {server,w,url:'http://127.0.0.1:'+server.address().port};
}
try{
 const gateway=await endpoint(),dsh=await endpoint();
 let hits=0;
 gateway.w.on('connection',s=>{
 s.on('message',raw=>{
 const q=JSON.parse(raw);if(q.action==='get_login_info')hits++;
 if(socialRun&&['set_qq_profile','send_qzone_msg'].includes(q.action)){
   socialWrites.push(q.action);
   if(q.action==='send_qzone_msg')return s.send(JSON.stringify({echo:q.echo,status:'ok',retcode:0,data:{tid:'fixture-post'}}));
   if(lightweight)assert.deepEqual(q.params,{nickname:'Fixture',personal_note:'今天的云像小鱼。'});
 }
 if(pokeRun&&q.action==='send_poke')reflexes++;
 if(stickers&&q.action==='fetch_custom_face_detail'){
   return s.send(JSON.stringify({echo:q.echo,retcode:0,status:'ok',data:[{emoji_id:'face1',url:'https://invalid.invalid/img.png',desc:'fixture'}]}));
 }
 if(q.action==='send_custom_face'){
   stickerOut.push(q.params);
   return s.send(JSON.stringify({echo:q.echo,retcode:0,status:'ok',data:{message_id:5100}}));
 }
 if((matrix||direct)&&['send_group_msg','send_private_msg','send_msg'].includes(q.action)){
   record(q.params);
   if(direct)return setTimeout(()=>s.send(JSON.stringify({echo:q.echo,retcode:0,status:'ok',data:{message_id:outbox.length}})),35);
 }
 s.send(JSON.stringify({echo:q.echo,retcode:0,status:'ok',data:{user_id:55555,nickname:'Fixture'}}));
 });
 s.send(JSON.stringify({post_type:'meta_event',meta_event_type:'heartbeat',status:{online:true,good:true}}));
 });
 const samples=[];
 for(const native of (chatTest?[true]:[false,true,true,false])){
 const cwd=path.join(root,'隔离 4.8 '+String(samples.length));fs.mkdirSync(cwd);
 const source=path.join(resources,'qq-bridge');
 for(const f of ['scripts','src','package.json','roles','public','node_modules']){
   // Older projects have no space-tools.js. Resolve it from the paired bundle only.
   fs.cpSync(path.join(source,f),path.join(cwd,f),{recursive:true,
     filter:file=>!(full && process.env.DF_PREVIOUS_FIXTURE && process.env.DF_FROM48!=='1' && process.env.DF_FROM49!=='1' && file===path.join(source,'src/space-tools.js'))});
 }
 if(full && process.env.DF_PREVIOUS_FIXTURE) {
   // Only copy released code into the synthetic fixture, never config or state.
   for(const name of ['src/bridge.js','src/native.js','public/console.html']){
     fs.copyFileSync(path.join(process.env.DF_PREVIOUS_FIXTURE,'resources/qq-bridge',name),path.join(cwd,name));
   }
   assert.equal(fs.existsSync(path.join(cwd,'src/space-tools.js')),process.env.DF_FROM48==='1'||process.env.DF_FROM49==='1');
   const priorHtml=fs.readFileSync(path.join(cwd,'public/console.html'),'utf8');
   if(process.env.DF_FROM49==='1'){
     assert.doesNotMatch(priorHtml,/function dailyComparison/);
     assert.match(fs.readFileSync(path.join(cwd,'src/native.js'),'utf8'),/4[.]9[.]0/);
   }else if(process.env.DF_FROM48==='1'){
     assert.doesNotMatch(priorHtml,/function usageBreakdown/);
     assert.match(fs.readFileSync(path.join(cwd,'src/native.js'),'utf8'),/4\.8\.0/);
   }else if(process.env.DF_FROM47==='1'){
  assert.ok(priorHtml.includes('metricReply'));
  assert.match(fs.readFileSync(path.join(cwd,'src/native.js'),'utf8'),/4\.7\.0/);
 }else if(process.env.DF_FROM46==='1'){
  assert.ok(priorHtml.includes('metricReply'));
  assert.match(fs.readFileSync(path.join(cwd,'src/native.js'),'utf8'),/4\.6\.0/);
 }else assert.ok(priorHtml.includes('modeRow') || (priorHtml.includes('metricReply') && !priorHtml.includes('refreshVisiblePage')));
 }
 if(full&&process.env.DF_LEGACY_LOADER==='1'){
   // Older 1.x/4.1 projects can bind package metadata with an ESM import.
   // Exercise the real worker snapshot as the static contract alone misses this.
   const bridge=path.join(cwd,'src/bridge.js');
   const original=fs.readFileSync(bridge,'utf8');
   const legacy=original.replace("const BRIDGE_PACKAGE = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));",
     "import bundledPackage from '../package.json' with {type:'json'};").replaceAll('BRIDGE_PACKAGE.','bundledPackage.');
   assert.ok(legacy.includes('import bundledPackage')&&legacy.includes('bridgeVersion: bundledPackage.version'));
   fs.writeFileSync(bridge,legacy);
   const loader=path.join(cwd,'src/native.js');
   fs.writeFileSync(loader,fs.readFileSync(loader,'utf8').replace("core.coreVersion() !== '4.15.0'","core.coreVersion() !== '4.1.0'"));
 }
 if(matrix){
   if(!process.env.DF_PREVIOUS_FIXTURE)fs.appendFileSync(path.join(cwd,'src/bridge.js'),'\n// compatible local customization\n');
   if(full)fs.writeFileSync(path.join(cwd,'src/dafiyu-core.node'),'old module must not be loaded');
 }
 const tmp=http.createServer();await listenLocal(tmp);
 const consolePort=tmp.address().port;await new Promise(resolve=>tmp.close(resolve));
 const spare=http.createServer();await listenLocal(spare);const relay=spare.address().port;await new Promise(resolve=>spare.close(resolve));
 const config={dsh:{baseUrl:'http://127.0.0.1:'+relay,authToken:'dummy'},snowluma:{wsUrl:gateway.url.replace('http','ws'),httpUrl:gateway.url,accessToken:'test',homeDir:cwd,followDiscoveredEndpoint:false},consolePort,consoleToken:'test-console-fixture-only',socialV2:{sticker:{enabled:false},memory:{enabled:false},growth:{enabled:false}},allowAllWhenEmpty:false};
 if(chatTest){
   fs.mkdirSync(path.join(cwd,'state'),{recursive:true});
   config.ownerQQ=66666;
   config.socialV2.memory={enabled:true,ingest:true,extract:false};
   config.allow={private:[66666],groups:matrix||edge?[77777]:[]};
   config.socialV2.autoSticker={enabled:false};
   config.socialV2.imageGen={enabled:false};
   config.socialV2.singing={enabled:false};
   config.socialV2.fastPath={enabled:true,baseUrl:gateway.url,apiKey:'fixture-test-only',model:'loopback',stream:true};
 }
 if(stickers){
   config.socialV2.sticker={enabled:true};
   config.socialV2.autoSticker={enabled:true,probability:1};
   fs.writeFileSync(path.join(cwd,'state/stickers.json'),JSON.stringify([{id:'face1',source:'qq',noteScope:'private:66666',localNote:'本地注释',useCount:2}]));
 }
 if(pokeRun){
   if(rotatePoke){
     fs.writeFileSync(path.join(cwd,'state/current-role.json'),JSON.stringify({role:'fixture',mode:'active'}));
     fs.writeFileSync(path.join(cwd,'roles/fixture.md'),'fixture-role-marker');
     fs.writeFileSync(path.join(cwd,'state/initial-prompts.json'),JSON.stringify({'private:66666':{text:'fixture-initial-marker'}}));
   }
   config.socialV2.wake={batchWindowMs:1000,recommendedPoke:true,defaultInfinite:true};
   config.socialV2.pokeBack={enabled:true,delayMinMs:200,delayMaxMs:220,cooldownMs:500};
   if(fixedPoke)Object.assign(config.socialV2.pokeBack,{message:'戳回来啦',delayMinMs:650,delayMaxMs:700});
 }
 if(latency||soakSeconds){
    Object.assign(config.socialV2.memory,{retrieval:true});
    config.socialV2.summary={enabled:false};
    config.socialV2.memoryDigest={enabled:false};
 }
 if(watch){
   config.socialV2.qzone={watch:{enabled:true,intervalMs:30000,comments:true}};
   config.socialV2.growth={enabled:true,dbPath:'state/growth-test.db'};
   const {DatabaseSync}=await import('node:sqlite');
   const growth=new DatabaseSync(path.join(cwd,'state/growth-test.db'));
   try{growth.exec(fs.readFileSync(new URL('../src/bin/engine/growth_test.sql',import.meta.url),'utf8'))}finally{growth.close()}
 }
 if(resident)config.residentIdleSeconds=matrix?30:3;
 const harnessDeadline=Date.now()+3600000;
 if(harness){
   assert.ok(chatTest && direct && !edge && !matrix);
   config.socialV2.fastPath.baseUrl='https://api.deepseek.com';
   // Close the model path for this test. The dedicated harness/verify.py
   // exercises actual requests exclusively with a local simulated model.
   config.socialV2.enabled=false;
   config.socialV2.growth={enabled:false};
   config.socialV2.memory={enabled:false,extract:false};
   config.socialV2.qzone={watch:{enabled:false}};
   config.socialV2.fastPath.apiKey='fixture-invalid-do-not-send';
   config.socialV2.proactive={enabled:true,probability:0};
   fs.writeFileSync(path.join(cwd,'state/social-v2.json'),JSON.stringify({conversations:{'private:66666':{}}}));
   fs.writeFileSync(path.join(cwd,'state/resident-timers.json'),JSON.stringify({'private:66666':harnessDeadline}));
   config.socialV2.summary={enabled:false};
   fs.writeFileSync(path.join(cwd,'state/sessions.json'),'{"sessions":{"old":"preserve"}}');
 }
 if(edge){
   config.socialV2.summary={enabled:false};
   config.socialV2.memoryDigest={enabled:false};
   config.socialV2.singing={enabled:true};
   config.socialV2.voice={enabled:true,maxPerMinute:1};
   config.socialV2.tools={sendVoice:true};
   fs.mkdirSync(path.join(cwd,'audio'));
 }
 if(notes)Object.assign(config.socialV2,{summary:{enabled:true,everyTurnsPrivate:2},memoryDigest:{enabled:true,everyTurns:2}});
 if(direct&&timed)Object.assign(config.socialV2.memory,{retrieval:true,autoReview:{enabled:true,minConfidence:.7,maxPerDay:1}});
 if(timed)Object.assign(config.socialV2.memory,{minBatchSize:2,intervalMs:5000,observeOnly:true});
 fs.writeFileSync(path.join(cwd,'config.json'),JSON.stringify(config));
 const stopKey=randomUUID().replaceAll('-','');
 const begin=performance.now();const last=hits;
 const hosted=native && process.env.DF_HOST==='1';
 const child=spawn(path.join(resources,full?'dafiyu-chat.exe':hosted?'dafiyu-host.exe':'SnowLuma/node.exe'),[path.join(cwd,resident?'config.json':'scripts/start-bridge.mjs')],{cwd,stdio:['ignore','pipe','pipe'],windowsHide:true,env:{
 ...(harness?{DAFIYU_HARNESS_HOME:path.join(cwd,'harness')} : {}),DAFIYU_OWNER_TOOLS:edge?'1':'0',DAFIYU_DIRECT:direct?'1':'0',DAFIYU_CHAT_POLICY:policy,DAFIYU_RESIDENT:resident?'1':'0',SystemRoot:process.env.SystemRoot,PATH:process.env.SystemRoot+'\\System32',DSH_PROXY_TARGET:String(dsh.server.address().port),...(native?{DAFIYU_BRIDGE_STOP_KEY:stopKey}:{DSH_PROXY_PORT:String(relay)}),TEMP:cwd,TMP:cwd,APPDATA:cwd,LOCALAPPDATA:cwd,USERPROFILE:cwd,HOME:cwd,DSH_HOME:path.join(cwd,'dsh'),DAFIYU_NATIVE:native?'1':'0'
 }});
 const closed=once(child,'exit');
 let log='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log=(log+b.toString()).slice(-1800));
 try{
 let status=null;
 for(let i=0;i<90&&child.exitCode===null;i++){
 await delay(80);
 try{
 const r=await fetch('http://127.0.0.1:'+consolePort+'/api/status',{headers:{'x-console-token':config.consoleToken},signal:AbortSignal.timeout(500)});
 if(r.ok)status=await r.json();
 }catch{}
 if(status&&hits>last)break;
 }
 assert.ok(status&&hits>last,'bridge readiness: '+child.exitCode+' '+log);
 assert.equal(status.nativeCore,native?(baseline?'4.1.0':previous?'4.2.0':official46?'4.6.0':process.env.DF_BASELINE47==='1'?'4.7.0':process.env.DF_BASELINE48==='1'?'4.8.0':'4.15.0'):null);
 if(resident && status.nativeCore==='4.15.0'){
   assert.equal(typeof status.activity,'string');
   const probe=await fetch('http://127.0.0.1:'+consolePort+'/api/status',{headers:{'x-console-token':config.consoleToken,'x-dafiyu-status':'metrics'}});
   const metrics=await probe.json();
   assert.equal(metrics.nativeCore,status.nativeCore);
   assert.equal(metrics.activity,undefined);
   assert.equal(metrics.boundAccount,undefined);
   const unauthorized=await fetch('http://127.0.0.1:'+consolePort+'/api/status',{headers:{'x-dafiyu-status':'metrics'}});
   assert.equal(unauthorized.status,403);
 }
 if(full) assert.equal(status.fullEngine?.engine,resident?'rust-resident':'rust-full');
 assert.equal(status.fastStats.queued,0);
 assert.equal(status.fastStats.active,0);
 assert.equal(status.fastTimings?.samples??0,0);
 if(harness){
   assert.equal(status.embeddedHarness,true);
   assert.equal(status.adapterStarts,0);
   const url='http://127.0.0.1:'+consolePort;
   const headers={'x-console-token':config.consoleToken,'content-type':'application/json'};
   const state=async()=>await (await fetch(url+'/api/status',{headers,signal:AbortSignal.timeout(3000)})).json();
   const until=async(check,seconds)=>{
     const end=Date.now()+seconds*1000;
     let snap;
     do{snap=await state();if(check(snap))return snap;await delay(250)}while(Date.now()<end);
     throw Error('harness timeout '+JSON.stringify([snap.adapterRunning,snap.adapterReady,snap.dshReady,snap.adapterInitFailures]));
   };
   const verifyDeadline=()=>{
     const timers=JSON.parse(fs.readFileSync(path.join(cwd,'state/resident-timers.json'),'utf8'));
     assert.equal(timers['private:66666'],harnessDeadline,'adapter reset the original deadline');
   };
   const harnessIndex=path.join(cwd,'state/sessions-harness.json');
   fs.writeFileSync(harnessIndex,JSON.stringify({sessions:{'private:66666':'test-id'}}));
   const consoleOnly=await fetch(url+'/',{headers,signal:AbortSignal.timeout(25000)});
   assert.equal(consoleOnly.status,200);await consoleOnly.text();
   const rotate=(id,extra={})=>fetch(url+'/api/harness/rotate',{method:'POST',headers:{...headers,...extra},body:JSON.stringify({key:'private:66666',id})});
   assert.equal((await rotate('test-id',{'x-agent-call':'1'})).status,403);
   assert.equal((await rotate('outdated')).status,409);
   assert.equal((await rotate('test-id')).status,200);
   assert.equal(JSON.parse(fs.readFileSync(harnessIndex)).sessions['private:66666'],undefined);
   assert.ok(JSON.parse(fs.readFileSync(path.join(cwd,'state/social-v2.json'))).conversations['private:66666']);
   const slept=await until(s=>s.adapterStarts===1&&!s.adapterRunning,24);
   assert.equal(slept.snowluma.connected,true);
   assert.equal(fs.existsSync(path.join(cwd,'harness')),false,'console started the host');
   verifyDeadline();
   for(let cycle=1;cycle<=2;cycle++){
     const page=await fetch(url+'/',{headers,signal:AbortSignal.timeout(78000)});
     assert.equal(page.status,200);await page.text();
     const idle=await until(s=>s.adapterReady===true,5);
     assert.equal(idle.dshReady,false);
     assert.notEqual(idle.harnessStarting,true);
     assert.equal((await fetch(url+'/api/harness/probe',{method:'POST',headers:{...headers,'x-agent-call':'1'}})).status,403);
     const beginWake=performance.now();
     // A simultaneous probe must await the same complete host initialization.
     const checkPreset=async()=>{
       const probe=await fetch(url+'/api/harness/probe',{method:'POST',headers,signal:AbortSignal.timeout(75000)});
       assert.equal(probe.status,200);
       assert.deepEqual(await probe.json(),{ok:true,preset:true});
     };
     await Promise.all(cycle===1?[checkPreset(),checkPreset()]:[checkPreset()]);
     const on=await until(s=>s.dshReady===true,18);
     const wakeMs=Math.round(performance.now()-beginWake);
     assert.equal(on.adapterStarts,cycle+1);
     assert.ok(on.harnessPid>0 && on.harnessWakeMs>0);
     const hostMiB=Number(execFileSync('python',['-c','import psutil,sys;p=psutil.Process(int(sys.argv[1]));print(round(sum(x.memory_info().private for x in [p]+p.children(recursive=True))/1048576,2))',String(on.harnessPid)],{windowsHide:true,encoding:'utf8'}));
     const off=await until(s=>!s.adapterRunning,24);
     assert.equal(off.snowluma.connected,true);
     assert.equal(off.dshReady,false);
     assert.equal(fs.readFileSync(path.join(cwd,'state/sessions.json'),'utf8'),'{"sessions":{"old":"preserve"}}');
     assert.ok(fs.existsSync(path.join(cwd,'state/sessions-harness.json')));
     verifyDeadline();
     samples.push({cycle,wakeMs,hostMiB,adapterMs:on.adapterStartupMs,asleep:!off.adapterRunning});
   }
   const addon=require(path.join(source,'src/dafiyu-core.node'));
   assert.ok(await addon.requestBridgeStop(child.pid,stopKey));
   await closed;assert.equal(child.exitCode,0);
   continue;
 }
 const ready=Math.round(performance.now()-begin);
 await delay(700);
 const r=await fetch('http://127.0.0.1:'+relay+'/check',{signal:AbortSignal.timeout(1500)});assert.equal(r.status,200);
 // Keep the fixture gateway responsive during startup. A synchronous sampler blocks HTTP and WS.
 const mem=JSON.parse(await new Promise((resolve,reject)=>execFile('python',['-c','import json,psutil,sys,time; p=psutil.Process(int(sys.argv[1])); samples=[]\nfor i in range(6):\n tree=[p]+p.children(recursive=True); samples.append(sum(q.memory_info().private for q in tree)); time.sleep(.15)\nprint(json.dumps([round(sorted(samples)[3]/1048576,2),sum(q.num_threads() for q in tree),len(tree),[q.name() for q in tree]]))',String(child.pid)],{windowsHide:true,encoding:'utf8'},(error,stdout)=>error?reject(error):resolve(stdout))));
 const sample={native,readyMs:ready,privateMiB:mem[0],threads:mem[1],processes:mem[2],names:mem[3]};
 if(hosted||resident)assert.equal(mem[3].filter(n=>n==="node.exe").length,resident&&!warm?0:1);
 if(resident&&!baseline){
   const snap=await (await fetch('http://127.0.0.1:'+consolePort+'/api/status',{headers:{'x-console-token':config.consoleToken}})).json();
   assert.equal(snap.chatPolicy,warm||direct?policy:'eco');
   assert.equal(snap.adapterStarts,warm?1:0);
   assert.equal(snap.adapterReady,warm,JSON.stringify(snap));
   sample.policy=snap.chatPolicy;
   sample.prepared=snap.adapterReady;
   sample.startupMs=snap.adapterStartupMs;
 }
 if(chatTest){
   let [socket]=gateway.w.clients;
   if(resident){
     for(const route of ['status','socialV2/activity']){
       const dest='http://127.0.0.1:'+consolePort+'/api/'+route;
       const r=await fetch(dest,{headers:{'x-console-token':'wrong'}});
       assert.equal(r.status,403);assert.ok(!(await r.text()).includes('ownerQQ'));
     }
   }
   if(stickers){
      for(let i=0;i<50;i++){
        const check=await (await fetch('http://127.0.0.1:'+consolePort+'/api/status',{headers:{'x-console-token':config.consoleToken}})).json();
        if(check.stickerSynced===1)break;
        await delay(100);
      }
      assert.ok(JSON.parse(fs.readFileSync(path.join(cwd,'state/stickers.json')))[0].url);
   }
   const beforeCold=performance.now();
   for(const id of [101,102]){
     const text='测试消息'+id;
     socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',sub_type:'friend',message_id:id,user_id:66666,raw_message:text,font:0,message:[{type:'text',data:{text}}],sender:{user_id:66666,nickname:'Fixture User'}}));
   }
   for(let i=0;i<60;i++){
     await delay(100);
     status=await (await fetch('http://127.0.0.1:'+consolePort+'/api/status',{headers:{'x-console-token':config.consoleToken},signal:AbortSignal.timeout(1000)})).json();
     if(status.fastStats.sent===2)break;
   }
   assert.equal(status.fastStats.sent,2,JSON.stringify(status)+' '+log+(resident&&!direct?fs.readFileSync(path.join(cwd,'state/bridge.log'),'utf8').slice(-580):''));
   if(resident&&!baseline&&!previous&&!official46){
   const confirmed=status.routes.filter(row=>row.outcome==='confirmed');
   assert.equal(confirmed.length,2);
   if(process.env.DF_USAGE==='1'){
     for(const row of confirmed){
       for(const key of ['cardChars','historyChars','memoryChars','summaryChars']){
         assert.ok(Number.isSafeInteger(row[key])&&row[key]>=0,JSON.stringify(row));
       }
       assert.ok(!Object.values(row).some(v=>String(v).includes('测试消息')));
     }
     assert.equal(confirmed.filter(r=>r.inputTokens===422&&r.outputTokens===15&&r.cachedTokens===0).length,1);
     assert.equal(confirmed.filter(r=>!('inputTokens' in r)&&!('outputTokens' in r)&&!('cachedTokens' in r)).length,1);
   }
   assert.ok(confirmed.every(row=>row.engine===(direct?'rust':'adapter')&&row.lane==='fast'&&row.total>=row.gateway));
 }
 sample.firstReceiptMs=Math.round(receipts[0]-beforeCold);
   sample.secondReceiptMs=Math.round(receipts[1]-beforeCold);
   sample.firstPairMs=Math.round(performance.now()-beforeCold);
   sample.warmPrivateMiB=Number(execFileSync('python',['-c','import psutil,sys;p=psutil.Process(int(sys.argv[1]));print(round(sum(x.memory_info().private for x in [p]+p.children(recursive=True))/1048576,2))',String(child.pid)],{windowsHide:true,encoding:'utf8'}));
   if(direct){
     if(process.env.DF_USAGE==='1'){
       const file=path.join(cwd,'state/token-usage.jsonl');
       const turns=fs.readFileSync(file,'utf8').trim().split('\n').map(l=>JSON.parse(l)).filter(row=>row.sid==='direct:fast-reply:private:66666');
       assert.equal(turns.length,1);
       assert.equal(turns[0].b.cacheMiss,422);assert.equal(turns[0].b.output,15);
       const {createTokenLedger}=await import(pathToFileURL(path.join(resources,'qq-bridge/src/token-ledger.js')));
       const read=()=>createTokenLedger({file});
       const first=read().today();
       assert.equal(first.tokens,437);
       assert.equal(read().ingestDirect({channel:'fast-reply',key:'private:66666',usage:{prompt_tokens:7,completion_tokens:1}}),true);
       assert.equal(read().today().tokens,445);
       const pending=path.join(cwd,'state/native-post.json');
       if(fs.existsSync(pending))assert.ok(!JSON.parse(fs.readFileSync(pending)).some(m=>m.usage));
     }
     assert.equal(status.adapterStarts,0,'ordinary text launched compatibility worker');
     assert.equal(status.nativeSent,2);
     sample.nativeSent=status.nativeSent;
     const keys=['whitelist','sessions','pending','socialV2/states',...['state','recent','unread','my-recent','active-members'].map(x=>'socialV2/'+x+'?key=private%3A66666')];
     for(const name of keys){
       const get=token=>fetch('http://127.0.0.1:'+consolePort+'/api/'+name,{headers:{'x-console-token':token}});
       assert.equal((await get('wrong')).status,403,name);
       const good=await get(config.consoleToken);
       assert.equal(good.status,200,name);
       const data=await good.json();
       if(name.startsWith('socialV2/recent'))assert.equal(data.messages.length,4);
       if(name.startsWith('socialV2/my-recent')){assert.equal(data.messages.length,2);assert.ok(data.messages.every(m=>m.isSelf))}
       if(name.startsWith('socialV2/active-members')){assert.equal(data.members.length,1);assert.equal(data.members[0].count,2)}
       if(name==='whitelist')assert.equal(data.ownerQQ,66666);
     }
     sample.consoleRoutes=keys.length;
     if(notes){
        for(let i=0;i<60;i++){
          const data=await (await fetch('http://127.0.0.1:'+consolePort+'/api/status',{headers:{'x-console-token':config.consoleToken}})).json();
          if(data.nativeDigests===1&&data.nativeSummaries===1)break;
          await delay(50);
        }
        const saved=JSON.parse(fs.readFileSync(path.join(cwd,'state/social-v2.json'))).conversations['private:66666'];
        assert.equal(saved.summary,'本地摘要测试');assert.equal(saved.activeTopics[0].text,'测试话题');
        assert.deepEqual(saved.memberImpressions['私聊'].traits,['友善']);assert.equal(saved.memberImpressions['我'],undefined);
        assert.equal(notePrompts.length,1);
       assert.match(notePrompts[0],/意向不是完成/);
        assert.match(notePrompts[0],/测试消息101/);
        const shape=JSON.parse(notePrompts[0].split('只输出 JSON：')[1].split('。')[0]);
        assert.equal(shape.users[0].name,'私聊');
       assert.equal(saved.dialogWork.follow,'下次核对计划');
       assert.equal(saved.dialogWork.key,'private:66666');
       sample.notes=true;
     }
   }
   assert.equal(modelCalls,2);
   assert.equal(outbox.length,2);
   assert.deepEqual(outbox.map(m=>String(m.user_id)),['66666','66666']);
   assert.deepEqual(outbox.map(m=>m.message[0].data.id),['101','102']);
   assert.deepEqual(outbox.map(m=>m.message[1].data.text),['收到第1条','收到第2条']);
   if(direct&&!matrix){
     assert.ok(Number.isFinite(status.nativePrepareP95));
     assert.ok(status.lastNativeReply.prepare>=status.lastNativeReply.memory);
     sample.stages=status.lastNativeReply;
     sample.prepareP95=status.nativePrepareP95;
   }
   assert.ok(status.fastTimings.gateway.meanMs>=30);
   assert.ok(status.fastTimings.firstToken.meanMs>=0);
   assert.ok(status.fastTimings.modelComplete.meanMs>=status.fastTimings.firstToken.meanMs);
   assert.ok(!log.includes('missing timestamp'));
   if(full){
     assert.equal(status.fullEngine.counters.done,2);
     assert.equal(status.fullEngine.replyLanes,0);
     sample.engine=status.fullEngine;
   }
   if(resident&&!matrix){
     const state=async()=> (await fetch('http://127.0.0.1:'+consolePort+'/api/status',{signal:AbortSignal.timeout(5000),headers:{'x-console-token':config.consoleToken}})).json();
     if(policy==='performance'&&!direct){
       await delay(3800);
       const check=await state();
       assert.ok(check.adapterRunning&&check.adapterReady);
       assert.equal(check.adapterStarts,1);
       assert.equal(check.adapterBusy,false);
     }else{
       for(let i=0;i<90&&(await state()).adapterRunning;i++)await delay(100);
       assert.equal((await state()).adapterRunning,false,'not idle');
       assert.equal(gateway.w.clients.size,1);
       const pids=execFileSync('python',['-c','import psutil,sys;print([p.name() for p in psutil.Process(int(sys.argv[1])).children(recursive=True)])',String(child.pid)],{windowsHide:true,encoding:'utf8'});
       assert.ok(!pids.includes('node.exe'));
       sample.released=true;
       const savedAgenda=JSON.parse(fs.readFileSync(path.join(cwd,'state/resident-timers.json'),'utf8'));
       assert.ok(savedAgenda['private:66666']>Date.now(),'missing proactive deadline');
       const activity=await (await fetch('http://127.0.0.1:'+consolePort+'/api/socialV2/activity',{headers:{'x-console-token':config.consoleToken}})).json();
       assert.deepEqual(activity,{ok:true,paused:false});
       assert.equal((await state()).adapterRunning,false);
       if(stickers){
          socket.send(JSON.stringify({post_type:'notice',notice_type:'friend_recall',user_id:66666,self_id:55555,message_id:101,time:Math.floor(Date.now()/1000)}));
          await delay(4600);
          const st=await state();
          assert.equal(st.adapterStarts,0);assert.equal(st.nativeStickers,1);
          assert.deepEqual(stickerOut,[{emoji_id:'face1',user_id:66666}]);
          const [face]=JSON.parse(fs.readFileSync(path.join(cwd,'state/stickers.json')));
          assert.equal(face.noteScope,'private:66666');assert.equal(face.useCount,3);assert.equal(face.localNote,'本地注释');
          sample.stickerAcks=st.nativeStickers;
       }
       if(watch){
          const heartbeat=setInterval(()=>socket.send(JSON.stringify({post_type:'meta_event',meta_event_type:'heartbeat',status:{online:true,good:true}})),6000);
          try{
            for(let i=0;i<205&&((await state()).feedPolls||0)<2;i++)await delay(500);
            const current=await state();
            assert.equal(current.feedPolls,2,JSON.stringify({polls,commentPages,failures:current.feedFailures}));
            assert.equal(polls,3,'one transient read retry, one poll per successful baseline/update');
            assert.equal(current.adapterStarts,0);
            assert.equal(commentPages,1);
            assert.equal(current.nativeGrowth,true);
            assert.equal(current.growthChecks,1);
            assert.equal(current.growthChanges,0);
            sample.growthChecks=current.growthChecks;
            assert.equal(outbox.length,2);
            sample.polls=polls;sample.commentPages=commentPages;sample.idleStarts=current.adapterStarts;
          }finally{clearInterval(heartbeat)}
       }
       if(timed){
          assert.equal(extracts,0);
          if(process.env.DF_CONFIG_GAP==='1'){
             // Cross a scheduler deadline while simulating an incomplete config save.
             fs.writeFileSync(path.join(cwd,'config.json'),'{');
             await delay(5250);
             assert.equal(child.exitCode,null);
             assert.equal(gateway.w.clients.size,1);
             sample.survivedConfigGap=true;
          }
          config.socialV2.memory.extract=true;
          fs.writeFileSync(path.join(cwd,'config.json'),JSON.stringify(config));
          for(let i=0;i<130&&!extracts;i++)await delay(100);
          assert.equal(extracts,1,'missed extraction after idle release');
          for(let i=0;i<85&&(await state()).adapterRunning;i++)await delay(100);
          assert.equal((await state()).adapterRunning,false);
          if(direct){
            for(let i=0;i<40&&(await state()).nativeExtracted!==2;i++)await delay(80);
            const inspect="import sqlite3,json,sys;db=sqlite3.connect(sys.argv[1]);print(json.dumps(db.execute('select status,subject_qq,kind,reason from memory_candidates order by id').fetchall()))";
            const rows=JSON.parse(execFileSync('python',['-c',inspect,path.join(cwd,'state/memory.db')]));
            assert.equal(rows.length,3,JSON.stringify(rows));
            assert.deepEqual(rows.filter(x=>x[0]==='applied').map(x=>x[1]),['66666'],JSON.stringify(rows));
            assert.equal(rows[1][1],null); sample.candidates=rows;
          }
          sample.timedExtracts=extracts;
          assert.equal(JSON.parse(fs.readFileSync(path.join(cwd,'state/resident-timers.json'),'utf8'))['private:66666'],savedAgenda['private:66666'],'proactive deadline should survive a worker restart');
       }
       socket.send(JSON.stringify({self_id:55555,user_id:66666,message_id:102,message_type:'private',post_type:'message',raw_message:'重复投递'}));
       await delay(200);
       assert.equal((await state()).adapterRunning,false,'duplicate should not start worker');
     }
     const repeatAt=performance.now();
     const ask=writeDiary?'去写日记吧':diaryRun?'今天的日记写了什么':'';
     if(diaryRun){
       const now=new Date();
       const date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
       require(path.join(source,'src/dafiyu-core.node')).diary(path.join(cwd,'state/diary.db'),'save',{
         account:'55555',conv:'private:66666',now:now.getTime(),date,title:'测试当天的风筝',body:'正文不能带出',mood:[],highlights:[]});
     }
     const text=ask+(faceRun?'[表情:/尊嘟假嘟]':(diaryRun||writeDiary)?'':'唤醒第三条');
     if(faceRun){
       const file=path.join(cwd,'state/social-v2.json');
       const saved=JSON.parse(fs.readFileSync(file));
       for(const m of saved.conversations['private:66666'].recentMessages)m.time-=1268000;
       fs.writeFileSync(file,JSON.stringify(saved));
     }
     socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',sub_type:'friend',message_id:103,user_id:66666,raw_message:text,font:0,message:faceRun?[...(ask?[{type:'text',data:{text:ask}}]:[]),{type:'face',data:{id:354}}]:[{type:'text',data:{text}}],sender:{user_id:66666,nickname:'Fixture User'}}));
     for(let i=0;i<60&&outbox.length!==3;i++)await delay(100);
     sample.wakeMs=Math.round(receipts[2]-repeatAt);
     if(writeDiary){
       assert.equal(requests.length,3);
       assert.ok(requests[2].messages[0].content.includes('私人日记'));
       assert.equal(requests[2].tools,undefined);
       assert.match(JSON.stringify(outbox[2]),/已经存起来了/);
       assert.doesNotMatch(JSON.stringify(outbox),/不会发出的测试日记/);
       const file=path.join(cwd,'state/diary.db'),core=require(path.join(source,'src/dafiyu-core.node'));
       const entries=core.diary(file,'list',{});
       assert.equal(entries.length,1);
       assert.equal(entries[0].preview,'不会发出的测试日记');
       if(process.env.DF_USAGE==='1'){
         const usage=path.join(cwd,'state/token-usage.jsonl');
         const {createTokenLedger}=await import(pathToFileURL(path.join(resources,'qq-bridge/src/token-ledger.js')));
         const read=()=>createTokenLedger({file:usage}).today();
         for(let i=0;i<30&&read().tokens!==882;i++)await delay(50);
         assert.equal(read().tokens,445+437,'diary usage written once');
         const journal=fs.readFileSync(usage,'utf8');
         assert.doesNotMatch(journal,/fast-diary|不会发出的测试日记/);
         assert.equal(journal.trim().split('\n').filter(line=>JSON.parse(line).sid==='direct:fast-reply:private:66666').length,3);
         sample.diaryAccounted=true;
       }
       sample.diaryWrite=true;
     }
     if(notes){assert.match(JSON.stringify(requests[2]),/下次核对计划/);assert.match(JSON.stringify(requests[2]),/本地摘要测试/);assert.match(JSON.stringify(requests[2]),/测试话题/)}
     if(diaryRun){
       assert.match(JSON.stringify(requests[2]),/测试当天的风筝/);
       assert.doesNotMatch(JSON.stringify(requests[2]),/正文不能带出/);
       sample.diaryVerified=true;
     }
     if(faceRun){
       assert.match(JSON.stringify(requests[2]),diaryRun?/今天的日记写了什么（QQ表情：尊嘟假嘟）/:/发了QQ表情（尊嘟假嘟）/);
       for(let i=0;i<40&&(await state()).routes.filter(r=>r.lane==='fast'&&r.outcome==='confirmed').length<3;i++)await delay(50);
       const traces=(await state()).routes;
       assert.equal(traces.filter(r=>r.lane==='fast'&&r.outcome==='confirmed').length,3,JSON.stringify(traces));
       assert.ok(!traces.some(r=>r.lane==='dsh'));
       sample.faceFast=true;
     }
     if(!baseline)assert.equal((await state()).adapterStarts,faceRun?1:direct?0:policy==='performance'?1:timed?3:2);
     if(direct&&timed){assert.equal((await state()).nativeExtracted,2);assert.match(JSON.stringify(requests[2]),/喜欢黄桃/);assert.doesNotMatch(JSON.stringify(requests[2]),/喜欢香蕉/)}
     await delay(360);assert.equal(outbox.length,3);assert.equal(modelCalls,3);
     assert.equal(outbox.at(-1).message[0].data.id,'103');
     if(socialRun){
       const key='private:66666',file=path.join(cwd,'state/social-v2.json');
       const saved=JSON.parse(fs.readFileSync(file)),st=saved.conversations[key];
       const sign=socialRun.endsWith('signature');
       Object.assign(st,{bootstrapSent:true,wakeConfig:{mode:'diving',infinite:true,batchWindowMs:1000}});
       if(sign)st.recentMessages.push({time:Date.now()-500,isSelf:false,plain:'快点呀签名',text:'快点呀签名'});
       fs.writeFileSync(file,JSON.stringify(saved));
       const text=lightweight?(sign?'换个签名吧':'发一条说说吧'):sign?'改吧改吧':'说说…空间…';
       socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',
         sub_type:'friend',message_id:104,user_id:66666,raw_message:text,message:[{type:'text',data:{text}}],sender:{user_id:66666,nickname:'Fixture User'}}));
       if(lightweight){
         for(let i=0;i<130&&outbox.length<4;i++)await delay(60);
         assert.equal(modelCalls,4,JSON.stringify({socialRun,log:log.slice(-700),rpc:rpc.length,socialWrites}));
         assert.equal(outbox.length,4,log.slice(-700));
         assert.deepEqual(socialWrites,[sign?'set_qq_profile':'send_qzone_msg']);
         assert.match(JSON.stringify(outbox.at(-1)),sign?/签名换好啦/:/说说发好啦/);
         assert.equal(rpc.some(item=>JSON.stringify(item).includes(text)),false);
         assert.doesNotMatch(JSON.stringify(requests[3]),/66666|55555|测试消息|私聊测试|Fixture/);
         const stateAfter=JSON.parse(fs.readFileSync(file)).conversations[key];
         assert.equal(stateAfter[sign?'signatureTimes':'qzoneTimes'].length,1);
         assert.ok(stateAfter.socialAttempts[0].endsWith(':104'));
         sample.fastSocial=socialRun;
       }else{
       const prompt=()=>rpc.find(item=>JSON.stringify(item).includes(text));
       for(let i=0;i<180&&!prompt();i++)await delay(75);
       assert.equal(modelCalls,3,'social request went to text-only model');
       assert.ok(prompt(),'no agent wake');
       assert.ok(JSON.stringify(prompt()).includes(sign?'qq_set_signature':'qq_post_qzone'),'action guide missing');
       const post=async(route,payload)=>{
         const res=await fetch('http://127.0.0.1:'+consolePort+'/api/socialV2/'+route,{method:'POST',
           headers:{'content-type':'application/json','x-agent-call':'1','x-console-token':config.consoleToken,'x-agent-token':JSON.parse(fs.readFileSync(file)).conversations[key].agentToken},
           body:JSON.stringify({key,...payload}),signal:AbortSignal.timeout(5000)});
         return [res.status,await res.json()];
       };
       assert.equal(socialWrites.length,0);
       const claim={messages:[sign?'那我现在就去改':'我这就去写']};
       const denied=await post('send-message',claim);
       assert.equal(denied[0],409,JSON.stringify(denied));
       assert.equal(outbox.length,3);
       const done=await post(sign?'set-signature':'post-qzone',sign?{text:'fixture'}:{content:'fixture'});
       assert.equal(done[1].ok,true,JSON.stringify(done));
       assert.deepEqual(socialWrites,[sign?'set_qq_profile':'send_qzone_msg']);
       const verified=await post('send-message',{messages:[sign?'签名改好了':'说说发好了']});
       assert.equal(verified[1].sent,1,JSON.stringify(verified));
       assert.equal(outbox.length,4);
       sample.confirmedSocialAction=socialRun;
       }
     }
     if(pokeRun){
       const file=path.join(cwd,'state/social-v2.json');
       const saved=JSON.parse(fs.readFileSync(file));
       Object.assign(saved.conversations['private:66666'],{
         ...(rotatePoke?{contextTokens:81536,lastRotateAt:0}:{}),
         bootstrapSent:true,wakeConfig:{mode:'diving',infinite:true,batchWindowMs:1000,triggers:{poke:true}}
       });
       const sessions=path.join(cwd,'state/sessions.json');
       if(rotatePoke)fs.writeFileSync(sessions,JSON.stringify({sessions:{'private:66666':'old-test-session'},
         sessionPolicies:{'private:66666':JSON.stringify(['reserved2','qq-chat-v2',null])}}));
       fs.writeFileSync(file,JSON.stringify(saved));
       const poke=()=>socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'notice',
          notice_type:'notify',sub_type:'poke',user_id:66666,sender_id:66666,target_id:55555,suffix:'fixture-suffix'}));
       const follow=()=>socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',
         sub_type:'friend',message_id:104,user_id:66666,raw_message:'这是后续正文',message:[{type:'text',data:{text:'这是后续正文'}}],sender:{user_id:66666,nickname:'Fixture User'}}));
       const wait=async fn=>{
         for(let j=0;j<100;j++){if(fn())return;await delay(75)}
         throw Error(JSON.stringify({modelCalls,reflexes,sent:outbox.length,log:log.slice(-460)}))
       };
       poke();
       if(failedPoke){
         await wait(()=>rpc.some(item=>JSON.stringify(item).includes('fixture-suffix')));
         await delay(300);
         assert.equal(reflexes,1);
         assert.equal(modelCalls,4);
         assert.equal(outbox.length,3);
         assert.equal(rpc.filter(item=>JSON.stringify(item).includes('fixture-suffix')).length,1);
         if(rotatePoke){
           assert.equal(JSON.parse(fs.readFileSync(sessions)).sessions['private:66666'],'fixture-session');
           const task=JSON.stringify(rpc.find(item=>JSON.stringify(item).includes('fixture-suffix')));
           for(const marker of ['fixture-role-marker','fixture-initial-marker'])
             assert.equal(task.split(marker).length,2,'expected a single '+marker);
         }
         sample.pokeFallback=true;
       }else{
         await wait(()=>outbox.length===4);
         await delay(360);
         assert.equal(reflexes,1);
         assert.equal(String(outbox.at(-1).user_id),'66666');
         if(fixedPoke){
           assert.match(JSON.stringify(outbox.at(-1)),/戳回来啦/);
           assert.equal(modelCalls,3);
           poke();
           await wait(()=>reflexes===2);
           follow();
           await wait(()=>outbox.length===6);
           await delay(500);
           assert.equal(modelCalls,4);
           assert.equal(outbox.filter(x=>x.message[0].data.id==='104').length,1);
           assert.equal(outbox.filter(x=>JSON.stringify(x).includes('戳回来啦')).length,2);
         }else{
           assert.equal(modelCalls,4);
           assert.match(JSON.stringify(requests[3]),/拍了拍你/);
           assert.doesNotMatch(JSON.stringify(requests[3]),/fixture-suffix/);
           poke();
           await wait(()=>modelCalls===5);
           const at=performance.now();
           follow();
           await wait(()=>outbox.length===5);
           sample.followMs=Math.round(receipts[4]-at);
           assert.ok(sample.followMs<2000,'new text queued behind delayed poke');
           assert.equal(outbox.at(-1).message[0].data.id,'104');
           await delay(3650);
           assert.equal(reflexes,2);
           assert.equal(modelCalls,6);
         }
         assert.equal(outbox.length,fixedPoke?6:5);
         assert.ok(!rpc.some(x=>JSON.stringify(x).includes('fixture-suffix')),'unexpected DSH task for poke');
         if(rotatePoke){
           assert.equal(JSON.parse(fs.readFileSync(sessions)).sessions['private:66666'],'old-test-session');
           const peer=JSON.parse(fs.readFileSync(file)).conversations['private:66666'];
           assert.equal(peer.contextTokens,81536);
           assert.equal(peer.bootstrapSent,true);
           sample.preservedContext=peer.contextTokens;
         }
         sample.pokeFast=fixedPoke?'configured':'fast';
       }
     }
     if(direct&&process.env.DF_IDLE==='1'){
        for(let i=0;i<230&&!(await state()).friendPollAt;i++)await delay(100);
        const idle=await state();
        assert.ok(idle.friendPollAt);assert.equal(idle.adapterStarts,0);
        sample.idlePoll=true;
     }
     if(notes){
       const text='第四条追问';
       socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',sub_type:'friend',message_id:104,user_id:66666,raw_message:text,font:0,message:[{type:'text',data:{text}}],sender:{user_id:66666,nickname:'Fixture User'}}));
       for(let i=0;i<70&&(await state()).nativeSummaries!==2;i++)await delay(80);
       assert.equal(outbox.length,4);
       assert.equal((await state()).nativeDigests,2);
       assert.equal(notePrompts.length,2);
       assert.match(notePrompts[1],/本地摘要测试/);
       assert.match(notePrompts[1],/唤醒第三条/);
       assert.match(notePrompts[1],/第四条追问/);
       assert.doesNotMatch(notePrompts[1],/测试消息10[12]|收到第[12]条/);
       sample.incremental=true;
     }
     if(direct&&process.env.DF_RECONNECT==='1'){
   const old=socket, before=hits;old.terminate();
   for(let i=0;i<130&&hits===before;i++)await delay(100);
   [socket]=gateway.w.clients;
   assert.ok(hits>before&&socket&&socket!==old&&socket.readyState===1,'login after gateway reconnect');
   sample.reconnected=true;
 }
 if(soakSeconds){
       // Only the same synthetic, localhost-only test account as the short tests.
       const report=path.resolve(process.env.DF_SOAK_LOG);
       assert.ok(!fs.existsSync(report));
       const started=Date.now(),end=started+soakSeconds*1000;
       const heartbeat=setInterval(()=>{
         if(socket.readyState===1)socket.send(JSON.stringify({post_type:'meta_event',meta_event_type:'heartbeat',status:{online:true,good:true}}));
       },6000);
       let next=started;
       const emit=row=>fs.appendFileSync(report,JSON.stringify({at:new Date().toISOString(),elapsed:Math.floor((Date.now()-started)/1000),...row})+'\n');
       try{
         emit({phase:'started',pid:child.pid,seconds:soakSeconds});
         while(Date.now()<end&&!fs.existsSync(report+'.stop')){
           if(Date.now()>=next){
           // A sleeping system invalidates the old server-side socket. Test the new login
           // before injecting the next message. Never replay an already submitted message.
           const gap=Date.now()-next;
           if(gap>15000||socket.readyState!==1){
             emit({phase:'resuming',gap});
             if(gap>15000)await delay(3500);
             for(let tries=0;tries<150;tries++){
               const [current]=gateway.w.clients;
               if(current?.readyState===1 && (await state()).snowluma?.accountOnline){
                 socket=current;break;
               }
               await delay(100);
             }
             assert.ok(socket.readyState===1 && gateway.w.clients.has(socket) && (await state()).snowluma?.accountOnline,'no live gateway after sleep');
           }
             const id=104+soakCount,text='本地持续测试'+id;
             const begin=performance.now();
             socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',sub_type:'friend',message_id:id,user_id:66666,raw_message:text,message:[{type:'text',data:{text}}],sender:{user_id:66666,nickname:'Fixture User'}}));
             for(let n=0;n<100&&outbox.length<4+soakCount;n++)await delay(100);
             assert.equal(outbox.length,4+soakCount);
             assert.equal(outbox.at(-1).message[0].data.id,String(id));
             soakCount++;
             const receipt=Math.round(performance.now()-begin);
             const metrics=await state();
             const privateMiB=Number(execFileSync('python',['-c','import psutil,sys;p=psutil.Process(int(sys.argv[1]));print(round(sum(x.memory_info().private for x in [p]+p.children(recursive=True))/1048576,2))',String(child.pid)],{windowsHide:true,encoding:'utf8'}));
             emit({phase:'sample',soakCount,receipt,privateMiB,starts:metrics.adapterStarts,prepareP95:metrics.nativePrepareP95});
             next=Date.now()+(soakSeconds<120?5000:300000);
           }
           assert.equal(child.exitCode,null);
           await delay(Math.max(10,Math.min(5000,next-Date.now(),end-Date.now())));
         }
         sample.soakCount=soakCount;
         sample.interrupted=fs.existsSync(report+'.stop');
         await delay(500);
         assert.equal(outbox.length,3+soakCount);
       }catch(e){emit({phase:'failed'});throw e}
       finally{clearInterval(heartbeat)}
     }
     if(latency){
       for(let i=4;i<=100;i++){
          const text='本地计时消息'+i;
          socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',sub_type:'friend',message_id:100+i,user_id:66666,raw_message:text,message:[{type:'text',data:{text}}],sender:{user_id:66666,nickname:'Fixture User'}}));
          for(let n=0;n<150&&outbox.length<i;n++)await delay(10);
          assert.equal(outbox.length,i);
          assert.equal(outbox.at(-1).message[0].data.id,String(100+i));
       }
       await delay(250);
       const current=await state();
       assert.equal(current.fastTimings.samples,100);
        if(!official46){
          const confirmed=current.routes.filter(r=>r.outcome==='confirmed');
          assert.equal(confirmed.length,100);
          assert.equal(new Set(confirmed.map(r=>r.seq)).size,100);
          assert.ok(confirmed.every(r=>r.engine==='rust'&&r.lane==='fast'&&r.total>=r.gateway));
          assert.ok(!/本地计时|66666|55555|message_id|apiKey/.test(JSON.stringify(confirmed)));
        }
       assert.equal(current.adapterStarts,0);
       assert.equal(modelCalls,100);
       sample.latency=current.fastTimings;
       sample.prepare100=current.nativePrepareP95;
       sample.last100=current.lastNativeReply;
     }
     if(direct && process.env.DF_BURST==='1'){
       const emit=(id,text)=>socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'private',sub_type:'friend',message_id:id,user_id:66666,raw_message:text,sender:{user_id:66666,nickname:'Fixture User'},message:[{type:'text',data:{text}}]}));
       const base=modelCalls,sent=outbox.length;
       emit(911,'我跟你说');emit(912,'今天有个好消息');
       for(let j=0;j<50 && outbox.length===sent;j++)await delay(80);
       await delay(500);
       assert.equal(outbox.length,sent+1);
       assert.equal(modelCalls,base+1);
       assert.match(JSON.stringify(requests.at(-1)),/我跟你说/);
       assert.match(JSON.stringify(requests.at(-1)),/今天有个好消息/);
       const chat=JSON.parse(fs.readFileSync(path.join(cwd,'state/social-v2.json'))).conversations['private:66666'];
       for(const id of [911,912]){
         assert.ok(chat.recentMessages.some(m=>String(m.messageId)===String(id)&&m.answeredBy==='fast'));
         assert.ok(!chat.unread.some(m=>String(m.messageId)===String(id)));
       }
       assert.ok((await state()).routes.some(r=>r.historyChars>0));
       emit(913,'跟你说个事');
       await delay(100);
       socket.send(JSON.stringify({post_type:'notice',notice_type:'friend_recall',user_id:66666,self_id:55555,message_id:913,time:Math.floor(Date.now()/1000)}));
       await delay(550);
       assert.equal(modelCalls,base+1);
       sample.merged=true;
     }
     if(edge){
       const send=(id,text,group=0)=>socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:group?'group':'private',sub_type:group?'normal':'friend',group_id:group||undefined,message_id:id,user_id:66666,raw_message:text,sender:{user_id:66666,nickname:'Fixture User'},message:[{type:'text',data:{text}}]}));
       const wait=async(fn,n=80)=>{
         for(let i=0;i<n;i++){if(await fn())return;await delay(75)}
         throw Error('edge failed '+JSON.stringify({modelCalls,out:outbox.slice(-1),workers:(await state()).adapterStarts,log}))
       };
       send(104,'取消本条');
       await wait(()=>modelCalls===4);
       socket.send(JSON.stringify({post_type:'notice',notice_type:'friend_recall',user_id:66666,self_id:55555,message_id:104,time:Math.floor(Date.now()/1000)}));
       await delay(530);
       assert.equal(outbox.length,3);
       assert.ok(!fs.readFileSync(path.join(cwd,'state/social-v2.json'),'utf8').includes('取消本条'));
       socket.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',message_type:'group',sub_type:'normal',group_id:77777,message_id:105,user_id:66666,sender:{user_id:66666,nickname:'Fixture User'},message:[{type:'at',data:{qq:'55555'}},{type:'text',data:{text:'群内普通快通道'}}]}));
       await wait(()=>outbox.length===4);
       assert.equal(String(outbox.at(-1).group_id),'77777');
       await delay(120);
       const restart=process.env.DF_RESTART==='1';
       const localBridge=path.join(cwd,'src/bridge.js');
       const stock=fs.readFileSync(localBridge,'utf8');
       if(restart)fs.writeFileSync(localBridge,"throw new Error('fixture startup failure');\n"+stock);
       const song=async(id,text,pattern)=>{
         const n=outbox.length;
         send(id,text);
         if(restart&&id===106){
           await wait(async()=> (await state()).adapterInitFailures===1,150);
           assert.equal(child.exitCode,null);assert.equal(gateway.w.clients.size,1);
           fs.writeFileSync(localBridge,stock);
           sample.adapterRecovered=true;
         }
         await wait(()=>outbox.length===n+1,190);
         assert.match(outbox.at(-1).message.find(x=>x.type==='text').data.text,pattern);
         assert.equal(modelCalls,5);
       };
       await song(106,'/点歌 测试曲目',/本地曲库没有/);
       await song(107,'/点歌 测试曲目',/本地曲库没有/);
       // Only synthetic filenames. Failed lookups and bad audio cannot spend quota.
       for(const name of ['示例 - 甲.wav','示例 - 乙.wav'])fs.writeFileSync(path.join(cwd,'audio',name),'fixture');
       await wait(async()=>!(await state()).adapterRunning,220);
       await song(115,'点一首《示例》',/选第一个/);
       await wait(async()=>!(await state()).adapterRunning,220);
       await song(116,'就选第二个吧',/未能准备翻唱/);
       await song(117,'我想听你唱《示例》',/选第一个/);
       await song(118,'取消点歌',/已取消/);
       assert.ok(!fs.existsSync(path.join(cwd,'state/voice-budget.json')));
       await wait(async()=>!(await state()).adapterRunning,220);
       const starts=(await state()).adapterStarts;
       send(108,'模拟模型故障');
       await wait(()=>rpc.some(x=>JSON.stringify(x).includes('模拟模型故障')),230);
       assert.equal((await state()).adapterStarts,starts+1);assert.equal(modelCalls,6);assert.equal(outbox.length,10);
       const totals=(await state()).fastStats;assert.equal(totals.sent,4);assert.equal(totals.failed,1);
       const routes=(await state()).routes;
        assert.equal(routes.filter(r=>r.fallback&&r.outcome==='scheduled').length,1);
        assert.equal(routes.filter(r=>r.outcome==='handled'&&r.lane==='tool').length,6);
        assert.equal(routes.filter(r=>r.outcome==='recalled').length,1);
        sample.edge={recall:true,group:true,ownerTools:6,cancel:true,compatFallback:true};
     }
   }
   if(matrix){
     const url='http://127.0.0.1:'+consolePort+'/api/';
     const api=async(route,body)=>{
       const r=await fetch(url+route,{headers:{'x-console-token':config.consoleToken,'content-type':'application/json'},...(body?{method:'POST',body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(1500)});
       assert.equal(r.status,200,route);return r.json();
     };
     const until=async(predicate,note,limit=90)=>{
       for(let i=0;i<limit;i++){if(await predicate())return;await delay(60)}
       throw Error(note+JSON.stringify([outbox.at(-1),(await api('status')).fullEngine])+' outbox='+outbox.length+' model='+modelCalls+' '+log)
     };
     const send=(id,text,user=66666,group=0,parts=[])=>socket.send(JSON.stringify({
       time:Math.floor(Date.now()/1000),self_id:55555,post_type:'message',
       message_type:group?'group':'private',sub_type:group?'normal':'friend',group_id:group||undefined,
       user_id:user,message_id:id,raw_message:text,sender:{user_id:user,nickname:'Fixture User'},
       message:[...parts,{type:'text',data:{text}}]
     }));
     const lastText=()=>outbox.at(-1)?.message?.at(-1)?.data?.text??'';
     send(102,'重投');
     send(103,'自己的消息',55555);
     send(104,'不在白名单的群',88888,99990);
     send(105,'/silent',88888,77777);
     await until(()=>lastText().includes('仅管理员'),'command guard');
     assert.equal(outbox.length,3);
     send(106,'/status');
     await until(()=>lastText().includes('白名单'),'owner status');
     send(107,'你会画画吗？');
     await until(()=>lastText().includes('画画'),'drawing intent');
     assert.equal(modelCalls,2);
     send(108,'群内普通快通道',88888,77777);
     await until(()=>outbox.length===6,'group');
     assert.equal(String(outbox.at(-1).group_id),'77777');
     assert.equal(lastText(),'收到第3条');
     await until(async()=> (await api('status')).fastStats.active===0,'group delivery');
     send(109,'取消本条');
     await until(()=>modelCalls===4,'cancel started');
     socket.send(JSON.stringify({post_type:'notice',notice_type:'friend_recall',user_id:66666,self_id:55555,message_id:109,time:Math.floor(Date.now()/1000)}));
     await until(async()=> (await api('status')).fastStats.active===0,'cancel end');
     await delay(350);
     assert.equal(outbox.length,6,'recalled message sent');
     assert.equal((await api('socialV2/activity',{paused:true})).paused,true);
     send(110,'暂停时保留媒体',66666,0,[{type:'image',data:{emoji_id:'42',sub_type:1,summary:'[表情:抱抱]'}}]);
     await delay(250);
     assert.equal(modelCalls,4);
     assert.equal((await api('socialV2/activity',{paused:false})).paused,false);
     send(111,'模拟模型故障');
     await until(async()=> (await api('status')).fastStats.failed===1,'failed over');
     await until(()=>(resident ? fs.readFileSync(path.join(cwd,'state/bridge.log'),'utf8'):log).includes('计划唤醒'),'wake scheduled');
     assert.equal(outbox.length,6);
     if(full){
       const counters=(await api('status')).fullEngine.counters;
       assert.equal(resident?(await api('status')).gatewayDuplicates:counters.duplicate,1);
       assert.equal(counters.deny,1);
       assert.equal(counters.denyCommand,1);
       assert.equal(counters.status,1);
       assert.equal(counters.bootstrap,1);
     }
     await until(()=>rpc.some(x=>JSON.stringify(x).includes('模拟模型故障')),'DSH prompt',220).catch(e=>{console.log(rpc.map(x=>Object.keys(x).join()+':'+(x.method||x.type)).slice(-15));throw e});
     assert.ok(rpc.some(x=>JSON.stringify(x).includes('qq-chat-v2')));
     send(112,'你会唱歌吗？');
     await until(()=>lastText().includes('还不能发翻唱'),'natural song intent');
     assert.equal(modelCalls,5);
     send(113,'/quiet');
     await until(()=>lastText().includes('已进入静默'),'owner quiet');
     send(114,'静默时不应发送',88888,77777);
     send(115,'/active');
     await until(()=>lastText().includes('退出静默'),'owner active');
     assert.equal(modelCalls,5);
     const consolePage=await fetch(url.slice(0,-4),{headers:{'x-console-token':config.consoleToken}});
     assert.equal(consolePage.status,200);
     const html=await consolePage.text();
     assert.match(html,/聊天与行为/);
     if(process.env.DF_FROM49==='1'){
       assert.match(html,/function dailyComparison/);
       assert.doesNotMatch(fs.readFileSync(path.join(cwd,'public/console.html'),'utf8'),/function dailyComparison/);
     }
     if(process.env.DF_FROM48==='1'){
       assert.match(html,/function usageBreakdown/);
       assert.doesNotMatch(fs.readFileSync(path.join(cwd,'public/console.html'),'utf8'),/function usageBreakdown/);
     }
     assert.doesNotMatch(html,/modeRow|closedPreset|social-v1/);
     for(const [route,method] of [['mode','POST'],['presets','GET'],['social','GET'],['social/state','POST'],['social/flush','POST']]){
       const denied=await fetch(url+route,{method,headers:{'x-console-token':config.consoleToken,'content-type':'application/json'},body:method==='POST'?'{}':undefined});
       assert.ok([404,405].includes(denied.status),route+' '+denied.status);
     }
     for(const endpoint of ['send/group','images/read','socialV2/config']){
       const forbidden=await fetch(url+endpoint,{method:'POST',headers:{'x-console-token':config.consoleToken,'x-agent-call':'1','content-type':'application/json'},body:'{}'});
       assert.equal(forbidden.status,403,endpoint);
     }
     const snapshot=await api('status');
     assert.ok(!('mode' in snapshot) && !('closedAgentPreset' in snapshot));
     if(full)sample.engine=snapshot.fullEngine;
     assert.equal(outbox.length,9);
     send(116,'切换请求被拒后正常私聊');
     await until(()=>outbox.length===10,'private still active');
     assert.equal(lastText(),'收到第6条');
     send(117,'切换请求被拒后正常群聊',88888,77777);
     await until(()=>outbox.length===11,'final receipts');
     assert.equal(lastText(),'收到第7条');
     assert.equal(String(outbox.at(-1).group_id),'77777');
     sample.requests=requests;
     sample.transcript=outbox.map(m=>[String(m.group_id??m.user_id),m.message.map(p=>[p.type,p.data.id??p.data.text])]);
     sample.matrix={routes:1,dsh:true,outbox:outbox.length,modelCalls,recall:true,paused:true,fallback:true};
   }
   sample.fastStats=status.fastStats;
   sample.timings=status.fastTimings;
 }
 if(resident){
   const addon=require(path.join(source,'src/dafiyu-core.node'));
   assert.equal(await addon.requestBridgeStop(child.pid,stopKey.replace(/^./,v=>v==='0'?'1':'0')),false);
   const beginStop=performance.now();
   assert.ok(await addon.requestBridgeStop(child.pid,stopKey));
   assert.equal((await Promise.race([closed,delay(8500,[-1],{ref:false})]))[0],0);
   sample.cooperativeStopMs=Math.round(performance.now()-beginStop);
   assert.ok(!fs.existsSync(path.join(cwd,'state/bridge.lock')));
   const {DatabaseSync}=await import('node:sqlite');
   const db=new DatabaseSync(path.join(cwd,'state/memory.db'),{readOnly:true});
   try{
   sample.memoryRows=db.prepare('SELECT conv_key,seq,text,media_note,is_owner,sender_qq FROM messages ORDER BY id').all();
   assert.equal(sample.memoryRows.length,latency?100:edge?12:matrix?10:socialRun?4:notes?4:sample.merged?6:sample.pokeFast?4:3+soakCount);
   if(sample.merged)assert.deepEqual(sample.memoryRows.slice(3,5).map(r=>r.text),['我跟你说','今天有个好消息']);
   if(matrix)assert.deepEqual(sample.memoryRows.slice(-2).map(r=>r.text),['切换请求被拒后正常私聊','切换请求被拒后正常群聊']);
   if(edge)assert.deepEqual(sample.memoryRows.slice(-5).map(r=>r.text),['点一首《示例》','就选第二个吧','我想听你唱《示例》','取消点歌','模拟模型故障']);
   if(timed)assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE extracted=1').get().n,2);
   }finally{db.close()}
 }else if(native){
   // Use the shipped controller, against the synthetic instance only. No real user state.
   const main=path.join(resources,'compat/src/main');
   const {createController}=require(path.join(main,'control.js'));
   const {listProcessDetails}=require(path.join(main,'proc.js'));
   const addon=require(path.join(source,'src/dafiyu-core.node'));
   const pid=Number(fs.readFileSync(path.join(cwd,'state/bridge.lock'),'utf8').trim());
   const procs=await listProcessDetails({pids:[child.pid,pid]});
   const record=procs.find(t=>t.pid===child.pid);
   assert.equal(procs.find(t=>t.pid===pid)?.parentPid,child.pid);
   assert.equal(await addon.requestBridgeStop(pid,stopKey.replace(/^./,v=>v==='0'?'1':'0')),false);
   assert.equal(child.exitCode,null);
   process.env.DF_HOME=path.join(cwd,'desktop-test');
   const stateDir=path.join(process.env.DF_HOME,'state');
   fs.mkdirSync(stateDir,{recursive:true});
   const save=(name,v)=>fs.writeFileSync(path.join(stateDir,name),JSON.stringify(v));
   save('services.json',{services:{bridge:record}});
   save('bridge-stop.json',{pid:record.pid,startMs:record.startMs,key:stopKey});
   const controller=createController({stateDir,getSettings:()=>({repoRoot:cwd,snowlumaRoot:cwd,
     controlEnabled:true,dshExe:'fixture'}),backupRoots:[]});
   fs.appendFileSync(path.join(cwd,'state/qq-activity.log'),'recent activity');
   const denied=await controller.stop('bridge');
   assert.ok(denied.needsConfirm && child.exitCode===null);
   const startStop=performance.now();
   const stopped=await controller.stop('bridge',{confirmBusy:true});
   assert.ok(stopped.ok && !stopped.forced,JSON.stringify(stopped));
   assert.equal((await closed)[0],0);
   if(chatTest){
     const {DatabaseSync}=await import('node:sqlite');
     const data=new DatabaseSync(path.join(cwd,'state/memory.db'),{readOnly:true});
     try{
       assert.equal(data.prepare('SELECT count(*) n FROM messages WHERE sent_at>1700000000000').get().n,matrix?10:2);
       if(matrix)sample.memoryRows=data.prepare('SELECT conv_key,seq,text,media_note,is_owner,sender_qq FROM messages ORDER BY id').all();
     }finally{data.close()}
   }
   if(matrix){
     const state=fs.readFileSync(path.join(cwd,'state/social-v2.json'),'utf8');
     assert.ok(state.includes('该消息已被撤回')&&!state.includes('取消本条'));
     assert.ok(state.includes('抱抱')&&state.includes('暂停时保留媒体'));
   }
   assert.ok(!fs.existsSync(path.join(cwd,'state/bridge.lock')));
   for(const file of ['sessions.json','social-v2.json']){
     assert.ok(JSON.parse(fs.readFileSync(path.join(cwd,'state',file),'utf8')));
   }
   assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir,'control-intent.json'))).services.bridge.intent,'stopped-by-user');
   sample.cooperativeStopMs=Math.round(performance.now()-startStop);
 }
 if(soakSeconds)fs.appendFileSync(process.env.DF_SOAK_LOG,JSON.stringify({at:new Date().toISOString(),phase:sample.interrupted?'stopped':'complete',soakCount,rows:sample.memoryRows.length,stopMs:sample.cooperativeStopMs})+'\n');
 samples.push(sample);
 }catch(e){
 if(resident)for(const name of ['text-engine','bridge'])try{console.error(fs.readFileSync(path.join(cwd,'state/'+name+'.log'),'utf8').slice(-580))}catch{}
 throw e
 }finally{await Promise.race([closed,delay(160,null,{ref:false})]);if(child.exitCode===null&&child.signalCode===null)execFileSync('taskkill.exe',['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});await closed}
 }
 if(soakSeconds)for(const s of samples)delete s.memoryRows;
 console.log(JSON.stringify(samples,null,2));
}finally{for(const s of servers){if(s.clients)for(const c of s.clients)c.terminate();s.close()}fs.rmSync(root,{recursive:true,force:true,maxRetries:3})}
