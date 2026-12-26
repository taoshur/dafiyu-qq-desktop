// Exercise the real Windows chat process. Only stub inference, never contact QQ.
import assert from 'node:assert/strict';
import {WebSocketServer} from 'ws';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'df41-'));
const res=process.env.DF_TEST_BUILD?path.join(process.env.DF_TEST_BUILD,'resources'):fileURLToPath(new URL('../../stage/resources/',import.meta.url));
const cwd=path.join(root,'测试 1.3'),src=path.join(root,'qq-bridge/src');
const write=(f,v)=>fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v));
const key=randomUUID().replaceAll('-','');
let child,ws,closed;
const sent=[],prompts=[];
const server=http.createServer(async(req,r)=>{
 let data='';for await(const s of req)data+=s;
 const msgs=JSON.parse(data).messages;
 prompts.push(msgs);
 r.writeHead(200,{'Content-Type':'application/json'});
 r.end(JSON.stringify({choices:[{message:{content:'回复'+msgs.at(-1).content}}]}));
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const web=new WebSocketServer({server});
web.on('connection',socket=>socket.on('message',buf=>{
 const q=JSON.parse(buf);
 if(q.action==='get_login_info')ws=socket;else sent.push(q.params);
 socket.send(JSON.stringify({echo:q.echo,status:'ok',retcode:0,data:{user_id:99,nickname:'鲸鱼',message_id:800+sent.length}}));
}));
const free=net.createServer().listen(0,'127.0.0.1');await once(free,'listening');
const port=free.address().port;await new Promise(resolve=>free.close(resolve));
const url='http://127.0.0.1:'+server.address().port;
const cfg={consoleToken:randomUUID(),consolePort:port,ownerQQ:42,allow:{private:[42,43],groups:[123]},deny:{private:[45]},snowluma:{wsUrl:url.replace('http','ws')},socialV2:{imageGen:{provider:'local'},singing:{enabled:true},fastPath:{enabled:true,baseUrl:url,apiKey:'test',model:'fixture',stream:false,textHistoryTurns:1}}};
const status=async()=>fetch('http://127.0.0.1:'+port+'/api/status',{headers:{'x-console-token':cfg.consoleToken},signal:AbortSignal.timeout(500)}).then(r=>r.json()).catch(()=>null);
async function until(fn){for(let i=0;i<240;i++){if(await fn())return;await delay(35)}throw Error('timeout '+fn+' '+JSON.stringify(await status()))}
const event=(id,message,user=42,group=false)=>ws.send(JSON.stringify({post_type:'message',message_type:group?'group':'private',group_id:123,user_id:user,self_id:99,message_id:id,message}));
async function start(on){
 child=spawn(path.join(root,'dafiyu-chat.exe'),[],{cwd,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.SystemRoot+'\\System32',TEMP:cwd,APPDATA:cwd,USERPROFILE:cwd,DAFIYU_BRIDGE_STOP_KEY:key,...on?{DAFIYU_TEXT_WAKE:'1',DAFIYU_TEXT_TOOLS:'1',DAFIYU_TEXT_MEDIA:'1'}:{}}});
 closed=once(child,'exit');
 await until(async()=> (await status())?.snowluma?.good);
}
async function stop(){
 const s=net.connect('\\\\.\\pipe\\dafiyu-bridge-stop-v1-'+child.pid);await once(s,'connect');s.end(key);
 assert.equal((await Promise.race([closed,delay(4000,[-1],{ref:false})]))[0],0);
}
try{
 for(const f of [src,'SnowLuma',path.join(cwd,'state'),path.join(cwd,'audio')])fs.mkdirSync(path.resolve(root,f),{recursive:true});
 fs.copyFileSync(path.join(res,'dafiyu-chat.exe'),path.join(root,'dafiyu-chat.exe'));
 // No Node executable or JS helpers are present in the launched fixture.
 const stub=path.join(root,'fixture.exe');
 const rust=path.join(root,'fixture.rs');
 write(rust,`fn main(){
  let args:Vec<_>=std::env::args().collect();
  std::thread::sleep(std::time::Duration::from_millis(60));
  if let Some(i)=args.iter().position(|a|a=="--output"){
    let mut p=vec![137u8,80,78,71,13,10,26,10];p.resize(32,0);
    std::fs::write(&args[i+1],p).unwrap()
  }else if args.iter().any(|a|a=="--cache"){
    std::fs::write(&args[3],vec![1u8;2048]).unwrap()
  }else{println!("{{\\"format\\":{{\\"duration\\":\\"3\\"}},\\"streams\\":[{{\\"codec_name\\":\\"mp3\\"}}]}}")}
 }`);
 execFileSync('rustc',[rust,'-o',stub],{cwd:root,windowsHide:true});
 for(const name of ['runtime/sd-cli.exe','ffprobe.exe','tools/rvc-venv/Scripts/python.exe']){
    const file=path.join(cwd,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.copyFileSync(stub,file);
 }
 fs.mkdirSync(path.join(cwd,'models'));
 for(const name of ['models/sdxs-512-tinySDdistilled_Q8_0.gguf','models/seed-svc.pth','cover.py','dafiyu_singing_v1.wav'])write(path.join(cwd,name),'model');
 cfg.socialV2.imageGen.installDir=cwd;cfg.socialV2.singing.installDir=cwd;cfg.socialV2.singing.ffmpegDir=cwd;
 write(path.join(cwd,'config.json'),cfg);write(path.join(cwd,'audio','测试歌.mp3'),'mock');
 write(path.join(cwd,'state/social-v2.json'),{conversations:{'group:123':{wakeConfig:{mode:'diving',triggers:{keywords:['DS'],nameMention:true}}}}});
 const media=[{type:'image',data:{url:'https://invalid.invalid/secret',summary:'猫\n猫'}}];
 await start(false);event(1,'DS',42,true);event(2,media);event(3,'/画图 猫');event(4,'基线');await until(()=>sent.length===1);assert.equal(sent[0].message[0].data.text,'回复基线');await stop();
 await start(true);
 event(5,'ADS',42,true);event(6,'DS 你好',45,true);event(7,'/画图 猫',43);event(8,'/画图 DS',42,true);event(9,'/点歌 ../文件');
 event(10,'DS 你好',42,true);await until(()=>sent.length===2);assert.equal(sent.at(-1).group_id,123);
 event(11,media);await until(()=>sent.length===3);assert.equal(sent.at(-1).message[0].data.text,'回复[图片说明：猫 猫]');
 event(12,'/画图 猫');await until(()=>sent.length===4);assert.equal(sent.at(-1).message[0].type,'image');
 event(13,'/点歌 测试歌');await until(()=>sent.length===5);assert.equal(sent.at(-1).message[0].type,'record');
 event(14,'鲸鱼醒醒',42,true);await until(()=>sent.length===6);assert.equal(sent.at(-1).group_id,123);
 assert.equal(prompts.length,4);assert.ok(prompts.every(p=>p.length<=4));assert.ok(!JSON.stringify(prompts).includes('invalid.invalid'));
 await stop();await start(true);
 event(15,'/画图 新图');await until(()=>sent.length===7);assert.match(sent.at(-1).message[0].data.text,/频率限制/);
 event(16,'/点歌 不存在');await until(()=>sent.length===8);assert.match(sent.at(-1).message[0].data.text,/完整曲名/);
 await stop();console.log('PASS gated wake, owner, media captions, tool isolation, no model routing of commands, restart quota, 1.x defaults');
}finally{
 if(child&&child.exitCode===null){child.kill();await closed}
 for(const s of web.clients)s.terminate();web.close();server.closeAllConnections();server.close();
 if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('df41-'))fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
}