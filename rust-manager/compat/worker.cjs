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
let instance, accountModule;
let reviewUntil = 0, loginUntil = 0, selecting = false, active = 0;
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
  if(ch==='@idle'){
    // Selection is scoped to a window. Never interrupt an active handler,
    // a login, an installation, a review session or a scheduled job.
    if(p.hidden) selecting=false;
    return active===1 && !accountModule?.loginPending() && !selecting && Date.now()>Math.max(reviewUntil,loginUntil)
      && (!instance || instance.canRelease());
  }
  if(ch==='@agent-account'){
    if(safe||!p.repo||settings().repoRoot!==p.repo)throw Error('项目已切换，请刷新');
    accountModule??=await import('../harness/account.mjs');
    return accountModule.account(path.join(base,'harness-account'),p.repo,p.op);
  }
  if(ch==='@agent-trial'){
    if(safe||!p.repo||settings().repoRoot!==p.repo)throw Error('项目已切换，请刷新');
    const {preview}=await import('../harness/preview.mjs');
    return preview(p);
  }
  if(ch==='@environment')return require('./src/main/environment').detectEnvironment({settings:settings(),snapshot:p.snapshot,checkNetwork:p.network});
  if(ch==='@migration-record'&&!safe){start().recordCandidates(p.rows,p.append);selecting=true;return true}
  if(ch==='@ping')return process.versions.node;
  const api=start();
  if(ch==='@startup')return true;
  if(ch==='@recover')return api.recover();
  if(ch==='@stopOwned')return api.stopOwnedServices();
  if(ch==='@channels')return [...handlers.keys()];
  const handler=handlers.get(ch);
  if (!handler)throw new Error('未注册的功能 '+ch);
  let result;
  try { result = await handler({},p); }
  finally { if(ch==='migration:apply') migrationSettings=null; }
  if(result?.ok){
    if(ch==='migration:apply') selecting=false;
    if(ch==='memory:review-unlock') reviewUntil=Number(result.expiresAt)||0;
    if(ch==='douyin:login-start') loginUntil=Date.now()+300000;
    if(ch==='douyin:login-close'||ch==='douyin:login-check') loginUntil=0;
  }
  return result;
}
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',async line=>{
  let id;
  active++;
  try{
    const req=JSON.parse(line);id=req.id;
    const result=await invoke(req.channel,req.payload||{});
    output(JSON.stringify({id,result:result??null})+'\n');
  }catch(e){output(JSON.stringify({id,error:redact(e.message)})+'\n');}
  finally{active--;}
});
rl.on('close',()=>{instance?.dispose();process.exit(0);});
