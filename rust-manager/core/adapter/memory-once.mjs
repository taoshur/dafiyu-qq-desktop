// Single batch of the bundled, version-matched validator and review policy.
// No legacy project code is loaded, no gateway is opened.
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {runExtractionCycle} from './qq-bridge/src/memory/worker.js';
import {core} from './qq-bridge/src/native.js';
async function run(){
 const raw=JSON.parse(fs.readFileSync('config.json','utf8').replace(/^\uFEFF/,''));
 const mem=raw.socialV2?.memory,fp=raw.socialV2?.fastPath;
 if(mem?.ingest!==true||mem.extract!==true||mem.enabled===false||!fp?.enabled||!fp.apiKey)return;
 const file=path.resolve(mem.dbPath||'state/memory.db');
 if(!fs.existsSync(file))throw Error('missing file');
 const db=new DatabaseSync(file);
 try{
   db.exec('PRAGMA busy_timeout=150;PRAGMA foreign_keys=ON');
   const result=await runExtractionCycle({db,config:{...mem,ownerQQ:raw.ownerQQ,model:mem.model||fp.model,observeOnly:true,autoReview:{...mem.autoReview,enabled:true}},
    callModel:async({prompt,model})=>{
      const q=new core.Completion();
      const response=await q.request(fp.baseUrl,fp.apiKey,JSON.stringify({model,messages:[{role:'system',content:'你是记忆抽取器，只输出 JSON。'},{role:'user',content:prompt}],temperature:0.1,max_tokens:800,response_format:{type:'json_object'},stream:false}),60000);
      const v=response.data;
      return {parsed:JSON.parse(v.choices[0].message.content),usage:{prompt:v.usage?.prompt_tokens||0,completion:v.usage?.completion_tokens||0}};
    }});
   if(result?.error)process.exitCode=2;
 }finally{db.close()}
}
run().catch(()=>{process.exitCode=1});
