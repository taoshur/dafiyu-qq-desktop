// A reproducible checkpoint microbenchmark using only generated chat objects.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const req=createRequire(import.meta.url);
const root=process.env.DF_TEST_BUILD || fileURLToPath(new URL('../../stage',import.meta.url));
const core=req(path.join(root,'resources/qq-bridge/src/dafiyu-core.node'));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-state-bench-'));
const file=path.join(dir,'social-v2.json');
const store=new core.SessionStore(file);
const chats=Object.fromEntries(Array.from({length:60},(_,i)=>['group:'+i,{
  recentMessages:Array.from({length:50},(_,seq)=>({seq,sender:'fixture',text:'对话测试 '.repeat(8),time:1798177053682+seq})),unread:[]
}]));
const samples=[];
try{
 for(const native of [false,true,true,false]){
   const times=[];
   const begin=performance.now();
   if(native){
     store.trim();
     store.save(false,true,Object.entries(chats).map(([k,v])=>[k,JSON.stringify(v)]));
     store.flush();
   }
   const initMs=performance.now()-begin;
   const start=performance.now();
   for(let i=0;i<40;i++){
     const at=performance.now();
     const key='group:'+(i%5);
     chats[key].recentMessages.at(-1).seq=i;
     if(native)assert.ok(store.save(false,false,[[key,JSON.stringify(chats[key])]]));
     else{
        fs.writeFileSync(file+'.tmp',JSON.stringify({paused:false,conversations:chats},null,2)+'\n');
        fs.renameSync(file+'.tmp',file);
     }
     times.push(performance.now()-at);
   }
   if(native)store.flush();
   const elapsedMs=performance.now()-start;
   assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{paused:false,conversations:chats});
   times.sort((a,b)=>a-b);
   samples.push({native,initMs,elapsedMs,p95ms:times[37],bytes:fs.statSync(file).size});
 }
 console.log(JSON.stringify(samples,null,2));
}finally{
 store.flush();store.trim();
 for(const name of [file,file+'.tmp'])if(fs.existsSync(name))fs.unlinkSync(name);
 fs.rmdirSync(dir);
}
