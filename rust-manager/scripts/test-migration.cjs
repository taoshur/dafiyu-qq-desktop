'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {execFileSync,spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const res=path.resolve(process.argv[2]||'stage/resources'),node=path.join(res,'SnowLuma/node.exe');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'大肥鱼 迁移-'));
const write=(file,val)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof val==='string'?val:JSON.stringify(val))};
const read=f=>fs.readFileSync(f,'utf8');
const home=path.join(tmp,'desktop'),root=path.join(tmp,'旧 桥接'),snow=path.join(tmp,'已有雪');
const config=path.join(home,'config/config.json');
const legacy=process.env.DF_OLD_BRIDGE;
const sourceText=legacy?read(path.join(legacy,'src/bridge.js')):'// local fixture';
const pair={repoRoot:root,snowlumaRoot:snow,dshExe:path.join(tmp,'DeepSeek Harness.exe')};
let worker,db;
async function run(){
 // Test the real worker boundary with no production settings, secrets or managed services.
 write(config,{...pair,ownerTitle:'测试用户',controlEnabled:false,unknownField:15});
 write(pair.dshExe,'');
 for(const f of ['node.exe','index.mjs','config/webui.json','data/test'])write(path.join(snow,f),'mock login data');
 write(path.join(root,'src/bridge.js'),sourceText);
 write(path.join(root,'package.json'),legacy?read(path.join(legacy,'package.json')):{name:'qq-bridge',version:'0.2.0-r4-custom.9'});
 const cfg={consolePort:49147,dsh:{baseUrl:'http://127.0.0.1:49148'},socialV2:{memory:{dbPath:'state/custom.db'}}};
 write(path.join(root,'config.json'),cfg);
 write(path.join(root,'roles/local.md'),'private fixture');
 write(path.join(root,'state/test'),'initial');
 db=new DatabaseSync(path.join(root,'state/custom.db'));
 db.exec("PRAGMA journal_mode=WAL;CREATE TABLE facts(body TEXT); INSERT INTO facts VALUES ('private fixture')");
 worker=spawn(node,['--no-warnings',path.join(res,'compat/worker.cjs')],{env:{...process.env,DF_HOME:home,DF_MANAGER:path.resolve(res,'../dafiyu-rs.exe'),DF_READONLY:'0',USERPROFILE:tmp,APPDATA:tmp,LOCALAPPDATA:tmp},cwd:path.join(res,'compat'),windowsHide:true,stdio:['pipe','pipe','inherit']});
 let seq=0;
 const reader=require('node:readline').createInterface({input:worker.stdout});
 function call(channel,payload){
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('timeout '+channel)),60000);
   reader.once('line',line=>{
    clearTimeout(timer);
    const data=JSON.parse(line);
    if(data.error)reject(Error(data.error));else resolve(data.result);
   });
   worker.stdin.write(JSON.stringify({id:++seq,channel,payload})+'\n');
  });
 }
 await call('@migration-record',{rows:Object.entries(pair).map(([key,location])=>({key,location})),append:false});
 const view=await call('migration:preview',pair);
 assert.equal(view.memory.counts.facts,1);
 assert.equal(view.current,'0.2.0-r4-custom.9');
 assert.doesNotMatch(JSON.stringify(view),/private fixture|mock login data/);
 for(const key of ['upgradable','added','changed','target'])assert.equal(Object.hasOwn(view,key),false);
 const channels=await call('@channels');
 assert.deepEqual(new Set(channels),new Set(require(path.join(res,'compat/src/main/ipc/contracts')).CHANNELS));
 assert(channels.includes('singing:cache'));
 for(const channel of ['memory:review','memory:auto-review-save','update:check','update:download','update:status','component:check','component:update']){
   assert(!channels.includes(channel));
   await assert.rejects(call(channel,{}),/未注册/);
 }
 for(const action of ['upgrade','upgrade-now','rollback','other']){
   await assert.rejects(call('migration:apply',{action,id:view.id}),/重新预览/);
 }
 await assert.rejects(call('migration:apply',{action:'fresh',snowlumaRoot:snow}),/LICENSE/);
 const result=await call('migration:apply',{action:'reuse',id:view.id});
 assert.equal(result.settings.repoRoot,root);
 assert.equal(result.settings.snowlumaRoot,snow);
 assert.equal(result.settings.dshExe,pair.dshExe);
 await assert.rejects(call('migration:apply',{action:'reuse',id:view.id}));
 assert.equal(read(path.join(root,'src/bridge.js'))===sourceText,true);
 assert.equal(read(path.join(root,'roles/local.md')),'private fixture');
 assert.deepEqual(JSON.parse(read(path.join(root,'config.json'))),cfg);
 assert.equal(read(path.join(root,'state/test')),'initial');
 assert.equal(read(path.join(snow,'data/test')),'mock login data');
 assert.equal(db.prepare('SELECT body FROM facts').get().body,'private fixture');
 assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');
 console.log('Only install and reuse allowed. Upgrade blocked, original code, custom DB and login data preserved.');
}
run().catch(e=>{console.error(e.message.slice(0,600),e.stack.split('\n').slice(-3));process.exitCode=1}).finally(async()=>{
 if(db)db.close();
 if(worker){worker.stdin.end();if(worker.exitCode===null)await require('node:events').once(worker,'exit')}
 fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});
});
