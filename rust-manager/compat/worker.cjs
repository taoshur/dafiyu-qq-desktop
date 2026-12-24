'use strict';
process.env.TOKIO_WORKER_THREADS ??= '2';
// Only the parent process owns the command channel. Never listen on a TCP port.
const fs = require('node:fs');
const path = require('node:path');
const {createInterface} = require('node:readline');
const {createPaths, loadSettings} = require('./src/main/paths');
const {redact} = require('./src/main/core/logger');
process.resourcesPath = path.join(__dirname, '..');
const base = process.env.DF_HOME;
const safe = process.env.DF_READONLY === '1';
const handlers = new Map();
const output = process.stdout.write.bind(process.stdout);
console.log = console.info = console.warn = console.error = () => {};
let migrationSettings;
const settings = () => migrationSettings || loadSettings({configFile:path.join(base,'config','config.json')});
let instance;
function start(){
  if (instance) return instance;
  if (safe) throw new Error('旧版正在运行或处于安全模式，请先退出旧版再重新启动新版。');
  const paths = createPaths(base);
  const { registerIpc } = require('./src/main/ipc');
  const log = (kind, message) => {
    try {
      const file=path.join(paths.logDir,'rust-compat.log');
      if(fs.existsSync(file)&&fs.statSync(file).size>2097152)fs.renameSync(file,file+'.1');
      fs.appendFileSync(file,new Date().toISOString()+' '+kind+' '+redact(message)+'\n');
    } catch {}
  };
  instance=registerIpc({ipcMain:{handle:(k,fn)=>handlers.set(k,fn)},paths,getSettings:settings,setSettings:(value)=>{migrationSettings=value},allowAutostart:true,log,
    managerExe:process.env.DF_MANAGER, externalScheduler:true});
  return instance;
}
async function invoke(ch,p){
  if(ch==='@environment')return require('./src/main/environment').detectEnvironment({settings:settings(),snapshot:p.snapshot,checkNetwork:p.network});
  if(ch==='@migration-record'&&!safe){start().recordCandidates(p.rows,p.append);return true}
  if(ch==='@ping')return process.versions.node;
  const api=start();
  if(ch==='@startup')return true;
  if(ch==='@recover')return api.recover();
  if(ch==='@stopOwned')return api.stopOwnedServices();
  if(ch==='@channels')return [...handlers.keys()];
  const handler=handlers.get(ch);
  if (!handler)throw new Error('未注册的功能 '+ch);
  if(ch==='migration:apply'){try{return await handler({},p)}finally{migrationSettings=null}}
  return handler({},p);
}
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',async line=>{
  let id;
  try{
    const req=JSON.parse(line);id=req.id;
    const result=await invoke(req.channel,req.payload||{});
    output(JSON.stringify({id,result:result??null})+'\n');
  }catch(e){output(JSON.stringify({id,error:redact(e.message)})+'\n');}
});
rl.on('close',()=>{instance?.dispose();process.exit(0);});
