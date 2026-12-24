// Run the packaged entry point against two loopback fixtures, never the user's directories.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {WebSocketServer} from 'ws';
import assert from 'node:assert/strict';
const resources=path.join(process.env.DF_TEST_BUILD||fileURLToPath(new URL('../../stage',import.meta.url)),'resources');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-rs-loop-'));
const servers=[];
async function endpoint(){
 const server=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({status:'ok',retcode:0,data:{online:true,good:true}}))});
 server.listen(0,'127.0.0.1');await once(server,'listening');servers.push(server);
 const w=new WebSocketServer({server});servers.push(w);
 return {server,w,url:'http://127.0.0.1:'+server.address().port};
}
try{
 const gateway=await endpoint(),dsh=await endpoint();
 let hits=0;
 gateway.w.on('connection',s=>{
 s.on('message',raw=>{
 const q=JSON.parse(raw);if(q.action==='get_login_info')hits++;
 s.send(JSON.stringify({echo:q.echo,retcode:0,status:'ok',data:{user_id:55555,nickname:'Fixture'}}));
 });
 s.send(JSON.stringify({post_type:'meta_event',meta_event_type:'heartbeat',status:{online:true,good:true}}));
 });
 const samples=[];
 for(const native of [false,true,true,false]){
 const cwd=path.join(root,String(samples.length));fs.mkdirSync(cwd);
 const source=path.join(resources,'qq-bridge');
 for(const f of ['scripts','src','package.json','roles','public','node_modules'])fs.cpSync(path.join(source,f),path.join(cwd,f),{recursive:true});
 const tmp=http.createServer();tmp.listen(0,'127.0.0.1');await once(tmp,'listening');
 const consolePort=tmp.address().port;await new Promise(resolve=>tmp.close(resolve));
 const spare=http.createServer();spare.listen(0,'127.0.0.1');await once(spare,'listening');const relay=spare.address().port;await new Promise(resolve=>spare.close(resolve));
 const config={dsh:{baseUrl:'http://127.0.0.1:'+relay,authToken:'dummy'},snowluma:{wsUrl:gateway.url.replace('http','ws'),httpUrl:gateway.url,accessToken:'test',homeDir:cwd,followDiscoveredEndpoint:false},consolePort,consoleToken:'test-console-fixture-only',socialV2:{sticker:{enabled:false},memory:{enabled:false},growth:{enabled:false}},allowAllWhenEmpty:false};
 fs.writeFileSync(path.join(cwd,'config.json'),JSON.stringify(config));
 const begin=performance.now();const last=hits;
 const child=spawn(path.join(resources,'SnowLuma/node.exe'),['scripts/start-bridge.mjs'],{cwd,stdio:['ignore','pipe','pipe'],windowsHide:true,env:{
 SystemRoot:process.env.SystemRoot,PATH:process.env.SystemRoot+'\\System32',DSH_PROXY_TARGET:String(dsh.server.address().port),DSH_PROXY_PORT:String(relay),TEMP:cwd,TMP:cwd,APPDATA:cwd,LOCALAPPDATA:cwd,USERPROFILE:cwd,HOME:cwd,DSH_HOME:path.join(cwd,'dsh'),DAFIYU_NATIVE:native?'1':'0'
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
 assert.ok(status&&hits>last,'bridge readiness: '+log);
 assert.equal(status.nativeCore,native?'2.1.0':null);
 const ready=Math.round(performance.now()-begin);
 await delay(700);
 const r=await fetch('http://127.0.0.1:'+relay+'/check',{signal:AbortSignal.timeout(1500)});assert.equal(r.status,200);
 const mem=JSON.parse(execFileSync('python',['-c','import json,psutil,sys,time; p=psutil.Process(int(sys.argv[1])); samples=[]\nfor i in range(6):\n tree=[p]+p.children(recursive=True); samples.append(sum(q.memory_info().private for q in tree)); time.sleep(.15)\nprint(json.dumps([round(sorted(samples)[3]/1048576,2),sum(q.num_threads() for q in tree),len(tree)]))',String(child.pid)],{windowsHide:true,encoding:'utf8'}));
 samples.push({native,readyMs:ready,privateMiB:mem[0],threads:mem[1],processes:mem[2]});
 }finally{if(child.exitCode===null)execFileSync('taskkill.exe',['/pid',String(child.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});await closed}
 }
 console.log(JSON.stringify(samples,null,2));
}finally{for(const s of servers){if(s.clients)for(const c of s.clients)c.terminate();s.close()}fs.rmSync(root,{recursive:true,force:true,maxRetries:3})}
