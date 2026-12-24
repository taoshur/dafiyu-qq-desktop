import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const args=process.argv.slice(2);
if(!args.length){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-bench-'));
 try{
 const data=[];
 for(const mode of ['init','0','1','1','0']){
 const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),mode,path.join(dir,'bench.db')],{encoding:'utf8',windowsHide:true,env:{...process.env,DAFIYU_NATIVE:mode==='1'?'1':'0'}});
 if(r.status!==0)throw Error(r.stderr);
 if(mode!=='init')data.push(JSON.parse(r.stdout.trim()));
 }
 console.log(JSON.stringify(data,null,2));
 }finally{fs.rmSync(dir,{force:true,recursive:true})}
}else{
 const {openMemoryDb,searchMemory}=await import('../../stage/resources/qq-bridge/src/memory/db.js');
 const {recallMemoryV4}=await import('../../stage/resources/qq-bridge/src/memory/recall-v4.js');
 const db=openMemoryDb(args[1]);
 const now=1800000000000;
 if(args[0]==='init'){
 db.exec("BEGIN");
 const fact=db.prepare("INSERT INTO facts(subject_qq,attr,value,created_at,updated_at) VALUES('10001','爱好',?,?,?)");
 const evt=db.prepare("INSERT INTO events(summary,participants,happened_at,created_at,time_precision) VALUES(?,?,?,?, 'day')");
 const token=db.prepare("INSERT INTO memory_tokens(token,ref_type,ref_id) VALUES('旅行','event',?)");
 for(let i=1;i<=8000;i++){
 const ts=now-i*600000;
 if(i<=1500)fact.run('朋友旅行计划'+i,ts,ts);
 evt.run('一起旅行，看风景 '+i,'["10001"]',ts,ts);token.run(i);
 }
 db.exec('COMMIT');
 }else{
 const opts={convKey:'private:10001',speakerQqs:['10001'],qqs:['10001'],text:'旅行',now,limit:10};
 function measure(fn){const vals=[];let count;
 for(let i=0;i<34;i++){const t=performance.now();count=fn();if(i>=4)vals.push(performance.now()-t)}
 vals.sort((a,b)=>a-b);return {count,medianMs:+vals[15].toFixed(2),p95Ms:+vals[28].toFixed(2)}}
 const recall=measure(()=>recallMemoryV4(db,opts).picked.length);
 const search=measure(()=>searchMemory(db,opts).length);
 console.log(JSON.stringify({native:args[0]==='1',recall,search,rssMiB:Math.round(process.memoryUsage().rss/1048576)}));
 }
 db.close()
}
