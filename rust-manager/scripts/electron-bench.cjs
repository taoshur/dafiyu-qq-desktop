'use strict';
// Use the same UI and IPC implementations, with isolated paths, no external update checks or startup registration.
const {app, BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),src=path.join(root,'src');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'df-electron-qa-'+process.pid+'-'));
app.setPath('userData',home);app.disableHardwareAcceleration();
const {createPaths,loadSettings}=require(path.join(src,'main/paths'));
const paths=createPaths(home);
const repo=path.join(home,'test-bridge'),snow=path.join(home,'test-snow'),dsh=path.join(home,'DeepSeek Harness.exe');
fs.mkdirSync(path.join(repo,'state'),{recursive:true});fs.mkdirSync(snow);fs.writeFileSync(dsh,'');
fs.writeFileSync(paths.configFile,JSON.stringify({repoRoot:repo,snowlumaRoot:snow,dshExe:dsh,ownerTitle:'本地测试',controlEnabled:false,onboardingDismissed:true}));
fs.writeFileSync(path.join(repo,'config.json'),JSON.stringify({consolePort:49119,snowluma:{httpUrl:'http://127.0.0.1:49117',wsUrl:'ws://127.0.0.1:49118'},dsh:{baseUrl:'http://127.0.0.1:49120'},socialV2:{memory:{dbPath:'state/custom.db'}}}));
fs.writeFileSync(path.join(repo,'state/bridge.log'),'测试\nok\n');
const db=new (require('node:sqlite').DatabaseSync)(path.join(repo,'state/custom.db'));
db.exec("CREATE TABLE facts(id INTEGER PRIMARY KEY,status);CREATE TABLE messages(id INTEGER PRIMARY KEY); INSERT INTO messages VALUES(1); CREATE TABLE events(id INTEGER PRIMARY KEY);CREATE TABLE memory_candidates(id INTEGER PRIMARY KEY,kind,status,subject_qq,subject_name,attr,value,summary,detail,participants,confidence,scope,visibility,quality,reason,batch_key,conv_key,created_at);");db.close();
const ipc={handle(k,fn){ipcMain.handle(k,['component:check','update:check'].includes(k)?()=>({ok:true,available:false}):fn);}};
let win;
app.whenReady().then(async()=>{
  require(path.join(src,'main/ipc')).registerIpc({ipcMain:ipc,paths,getSettings:()=>loadSettings(paths),setSettings(){},log(){}});
  win=new BrowserWindow({width:1260,height:820,show:false,webPreferences:{preload:path.join(src,'preload/index.js'),contextIsolation:true,sandbox:true}});
  await win.loadFile(path.join(src,'renderer/index.html'));
  async function report(phase,detail){
    fs.writeFileSync(path.join(home,phase+'.json'),JSON.stringify({elapsedMs:Math.round(process.uptime()*1000),detail}));
  }
  const js=code=>win.webContents.executeJavaScript(code);
  await js("localStorage.setItem('dafiyu.guide.completed.v1','1')");
  for(let i=0;i<200;i++){
    if(await js('!!state.snap&&!state.busy'))break;
    await new Promise(r=>setTimeout(r,100));
  }
  await report('overview',{});
  await new Promise(r=>setTimeout(r,4500));
  const result=await js("(async()=>{const pages=[],samples=[];for(const page of ['services','startup','env','diary','memory','logs','bilibili','config','backups','setup','singing','overview']){await openPage(page);pages.push(page)} for(let i=0;i<50;i++){const t=performance.now();await openPage(i%2?'services':'env');samples.push(performance.now()-t)}await openPage('overview');return {pages,samples,errors:[]};})()");
  await report('rendered',result);setTimeout(()=>win.hide(),2000);setTimeout(()=>app.exit(0),8000);
}).catch(e=>{fs.writeFileSync(path.join(home,'failed.json'),String(e));app.exit(1)});
setTimeout(()=>app.exit(2),60000);
