// Only loopback servers and newly-created synthetic profiles. No live account or model.
import assert from 'node:assert/strict';
import {WebSocketServer} from 'ws';
import http from 'node:http';
import net from 'node:net';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
const exe=path.resolve(process.argv[2]||fileURLToPath(new URL('../target/release/dafiyu-chat.exe',import.meta.url)));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-text-')),cwd=path.join(root,'旧版 1.3');
fs.mkdirSync(path.join(cwd,'state'),{recursive:true});
const memory=path.join(root,'旧库.db');
const extract=process.env.DF_EXTRACT==='1';
const db=extract?(await import(pathToFileURL(path.join(path.dirname(exe),'qq-bridge/src/memory/db.js')))).openMemoryDb(memory):new DatabaseSync(memory);
if(extract)(await import(pathToFileURL(path.join(path.dirname(exe),'qq-bridge/src/memory/extractor.js')))).ensureExtractSchema(db);
else db.exec('CREATE TABLE messages(conv_key,msg_key,sender_qq,text,sent_at,is_self,is_owner,extracted,UNIQUE(conv_key,msg_key));CREATE TABLE extract_cursors(conv_key PRIMARY KEY,last_msg_key,updated_at);');
const sent=[],model=[];
let extracts=0,calls=0, socket, child,closed,detail='';
const server=http.createServer(async(req,res)=>{
 if(req.url!='/chat/completions'){res.writeHead(404);res.end();return;}
 let body='';for await(const s of req)body+=s;
 if(JSON.parse(body).response_format){
    extracts++;res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({facts:[],events:[]})}}]}));
    return;
 }
 const msg=JSON.parse(body).messages.at(-1).content;
 model.push(msg);
 if(msg==='撤回')await delay(900);
 res.writeHead(200,{'Content-Type':'text/event-stream'});
 const stream=Buffer.from('data: '+JSON.stringify({choices:[{delta:{content:'答'+msg}}]})+'\n\ndata: [DONE]\n\n');
 res.write(stream.subarray(0,stream.indexOf('答')+1));await delay(10);res.end(stream.subarray(stream.indexOf('答')+1));
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const ws=new WebSocketServer({server});
ws.on('connection',s=>{
 s.on('message',raw=>{
 const q=JSON.parse(raw);
 if(q.action==='get_login_info'){calls++;socket=s;}
 else {sent.push(q);assert.ok(['send_private_msg','send_group_msg'].includes(q.action));}
 s.send(JSON.stringify({echo:q.echo,retcode:0,status:'ok',data:{user_id:99,message_id:100+sent.length}}));
 });
});
const free=net.createServer();free.listen(0,'127.0.0.1');await once(free,'listening');const port=free.address().port;await new Promise(y=>free.close(y));
const url='http://127.0.0.1:'+server.address().port,key=randomUUID().replaceAll('-','');
const cfg={ownerQQ:42,consolePort:port,consoleToken:randomUUID(),allow:{private:[42,43],groups:[123]},deny:{private:[45]},snowluma:{wsUrl:url.replace('http','ws')},socialV2:{memory:{ingest:true,extract,minBatchSize:2,observeOnly:true,dbPath:memory},fastPath:{enabled:true,baseUrl:url,model:'demo',apiKey:'dummy',stream:true}}};
fs.writeFileSync(path.join(cwd,'config.json'),JSON.stringify(cfg));
const status=async()=>fetch('http://127.0.0.1:'+port+'/api/status',{headers:{'x-console-token':cfg.consoleToken},signal:AbortSignal.timeout(400)}).then(r=>r.json()).catch(()=>null);
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await delay(30);}throw Error('timeout '+detail+' '+String(fn));}
function launch(){
 const proc=spawn(exe,[path.join(cwd,'config.json')],{cwd,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.SystemRoot+'\\System32',DAFIYU_TEXT_EXTRACT:extract?"1":"0",DAFIYU_BRIDGE_STOP_KEY:key,APPDATA:cwd,TEMP:cwd,USERPROFILE:cwd}});
 proc.stderr.on('data',b=>detail+=b);return proc;
}
async function start(){child=launch();closed=once(child,'exit');await until(async()=> (await status())?.snowluma?.good);}
async function stop(){const s=net.connect('\\\\.\\pipe\\dafiyu-bridge-stop-v1-'+child.pid);await once(s,'connect');s.end(key);const code=await Promise.race([closed,delay(3500,[-1],{ref:false})]);assert.equal(code[0],0);assert.ok(!fs.existsSync(path.join(cwd,'state/bridge.lock')));}
const event=(id,msg,extra={})=>socket.send(JSON.stringify({post_type:'message',message_type:'private',user_id:42,self_id:99,message_id:id,time:1798176899204,message:msg,...extra}));
try{
 await start();
 const again=launch();assert.notEqual((await once(again,'exit'))[0],0);detail='';
 assert.equal(fs.readFileSync(path.join(cwd,'state/bridge.lock'),'utf8'),String(child.pid));
 event(1,'甲');event(1,'甲');event(2,'乙');event(3,'屏蔽',{user_id:45});
 event(4,'旁听',{message_type:'group',group_id:123});
 event(5,[{type:'at',data:{qq:'99'}},{type:'text',data:{text:'点名'}}],{message_type:'group',group_id:123});
 await until(()=>sent.length>=3);
 assert.deepEqual(sent.filter(x=>x.action==='send_private_msg').map(x=>x.params.message[0].data.text),['答甲','答乙']);
 assert.equal(sent.filter(x=>x.action==='send_group_msg').length,1);
 event(6,'撤回');await until(()=>model.includes('撤回'));
 socket.send(JSON.stringify({self_id:99,post_type:'notice',notice_type:'friend_recall',message_id:6,user_id:42}));
 await delay(1100);assert.equal(sent.length,3);
 const before=calls;socket.close();await until(()=>calls>before);await delay(120);
 event(7,'重连');await until(()=>sent.length===4);
 const count=Number(process.env.DF_SOAK||10);
 for(let i=0;i<count;i++){event(200+i,'测试'+i,{user_id:i%2?43:42});if(i%20===19)await until(()=>sent.length===5+i)}
 await until(async()=> (await status())?.fastStats.sent===4+count);
 await until(async()=> (await status())?.pendingMemory===0);
 if(extract){await until(async()=>extracts>0&&(await status())?.extracting===false);assert.ok(db.prepare('select count(*) n from messages where extracted=1').get().n>0);}
 else assert.equal(extracts,0);
 const metrics=await status();assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE msg_key!=?').get('mid:6').n,count+4);
 const mem=JSON.parse(execFileSync('python',['-c','import psutil,sys,json;p=psutil.Process(int(sys.argv[1]));print(json.dumps([round(p.memory_info().private/1048576,2),[x.name() for x in p.children(recursive=True)]]))',String(child.pid)],{encoding:'utf8',windowsHide:true}));
 assert.ok(!mem[1].includes('node.exe'));
 const at=performance.now();await stop();const elapsed=Math.round(performance.now()-at);
 await start();
 child.kill();await closed;
 await until(()=>!fs.existsSync(path.join(cwd,'state/bridge.lock')));
 await start();event(1,'甲');await delay(500);assert.equal(sent.length,count+4);
 await stop();assert.equal(db.prepare('select count(*) n from messages where sent_at=1798176899204 and msg_key=?').get('mid:1').n,1);
 assert.equal(db.prepare('pragma quick_check').get().quick_check,'ok');
 console.log(JSON.stringify({extracts,sent:sent.length,privateMiB:mem[0],children:mem[1],timings:metrics.fastTimings,stopMs:elapsed,records:db.prepare('select count(*) n from messages').get().n,ok:true}));
}finally{
 if(child&&child.exitCode===null){child.kill();await closed}
 db.close();for(const s of ws.clients)s.terminate();ws.close();server.closeAllConnections();server.close();
 if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('df-text-'))fs.rmSync(root,{recursive:true,force:true});
}
