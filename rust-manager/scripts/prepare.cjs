'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'), project=path.dirname(root);
const stage=path.join(root,'stage'),resources=path.join(stage,'resources'),compat=path.join(resources,'compat');
const ui=path.join(root,'ui');
const source=part=>path.join(project,part);
const read=file=>fs.readFileSync(file,'utf8').replaceAll('\r\n','\n');
function edit(file,pairs){
  let text=read(file);
  for(const [from,to] of pairs){
    if(!text.includes(from)) throw Error('Adapter out of date '+file+': '+from);
    text=text.replaceAll(from,()=>to);
  }
  fs.writeFileSync(file,text);
}
// Fail before replacing any staged resources when release inputs disagree.
const version=require(source('package.json')).version;
const lock=require(source('package-lock.json'));
const expected=[
  lock.version,lock.packages[''].version,require(path.join(root,'tauri.conf.json')).version,
  ...['Cargo.toml','core/Cargo.toml'].map(file=>read(path.join(root,file)).match(/^version = "([^"]+)"/m)?.[1]),
  read(path.join(root,'installer.nsi')).match(/!define DAFIYU_VERSION "([^"]+)"/)?.[1],
  read(path.join(root,'core/adapter/native.js')).match(/coreVersion\(\) !== '([^']+)'/)?.[1]
];
if(expected.some(value=>value!==version))throw Error('Release version mismatch '+[version,...expected].join(' / '));
for(const name of ['README.md','docs/CONFIG-INVENTORY.md','rust-manager/scripts/full-readme.md']){
  if(!read(source(name)).includes(version))throw Error('Missing release notes for '+version+' in '+name);
}
for(const dir of [resources,ui]){
  if(fs.existsSync(dir)){
    if(fs.lstatSync(dir).isSymbolicLink()||!fs.realpathSync(dir).startsWith(root+path.sep))throw Error('Unsafe generated directory');
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
fs.mkdirSync(compat,{recursive:true});
fs.copyFileSync(source('build/icon.ico'),path.join(root,'icon.ico'));
fs.cpSync(source('src/renderer'),ui,{recursive:true});
const release=require('./stage.cjs');
const localInstall=require('./local-install/prepare.cjs');
const main=source('src/main');
const copyMain=f=>localInstall.includeMain(path.relative(main,f));
fs.cpSync(main,path.join(compat,'src/main'),{recursive:true,filter:copyMain});
fs.cpSync(path.join(root,'compat'),compat,{recursive:true});
const preload=release.stage({compat,ui,edit});

fs.writeFileSync(path.join(compat,'package.json'),JSON.stringify({version,type:'commonjs'}));
const moduleFile=name=>path.join(compat,'src/main',name+'.js');
// The legacy API is a build input. Adapt only staged files, failing on incompatible changes.
edit(moduleFile('ipc'),[
  ["require('electron')","require('../../platform.cjs')"],
  ["allowAutostart = false, embed = null, log","allowAutostart = false, embed = null, log, managerExe = process.execPath, externalScheduler = false"],
  ['exePath: process.execPath','exePath: managerExe'],['managerExe: process.execPath','managerExe'],
  ['controller.reconcile().catch','if (!externalScheduler) controller.reconcile().catch'],
  ['const recoveryTimer = setInterval','const recoveryTimer = !externalScheduler && setInterval'],
  ['stopOwnedServices: () =>','canRelease: () => !douyinRuntime.hasWork() && !require("./install-task").ACTIVITY.has(installManager.status()?.status), recover: () => recoveryEngine.runOnce(), dispose: () => { clearInterval(recoveryTimer); douyinRuntime.stop(); }, stopOwnedServices: () =>']
]);
for(const name of ['backups','clipboard','settings','system','data','memory']){
  edit(moduleFile('ipc/handlers/'+name),[["require('electron')","require('../../../../platform.cjs')"]]);
}
edit(moduleFile('douyin/runtime'),[["'cookie.bin'","'cookie-rust.dpapi'"],['  ensureSocialLoop();\n  return { status','  ensureSocialLoop();\n  ensureMentionLoop();\n  return { status']]);
edit(moduleFile('ipc/handlers/douyin'),[['async (payload = {}) => runtime.activityPage','async (_event,payload = {}) => runtime.activityPage']]);
edit(moduleFile('control'),[
  ["const snapshot = quitSnapshot || listProcessDetails;", "const snapshot = quitSnapshot || (id === 'dsh' ? listProcessDetails : () => require('../../platform.cjs').serviceTree().catch(() => listProcessDetails()));"],
  ["pending = listProcessDetails().finally", "pending = require('../../platform.cjs').serviceTree().catch(() => listProcessDetails()).finally"],
  ['const candidates = [\n      path.join(process.env.ProgramFiles','const candidates = [\n      process.execPath,\n      path.join(process.env.ProgramFiles']]);
const {catalogFor}=require(moduleFile('install-catalog'));
fs.writeFileSync(path.join(root,'catalog.tmp'),JSON.stringify(Object.fromEntries(['bridge','snowluma','dsh'].map(id=>[id,catalogFor(id)]))));
const channels=[...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map(m=>m[1]);
const contracts=require(moduleFile('ipc/contracts'));
if(channels.length!==contracts.CHANNELS.length||channels.some(ch=>!contracts.isKnownChannel(ch))||new Set(channels).size!==channels.length)throw Error('Unexpected IPC surface');
fs.writeFileSync(path.join(root,'channels.tmp'),channels.join('\n'));
let api=preload.split('const { contextBridge')[1].split("contextBridge.exposeInMainWorld('dafiyu', ")[1].trim().slice(0,-2);
api=api.replace("memoryStatus: (mode) => ipcRenderer.invoke('memory:status', { mode })","memoryStatus: (mode,quick=false) => ipcRenderer.invoke('memory:status', { mode,quick })");
api=api.replace("snapshot: () => ipcRenderer.invoke('health:snapshot'),", "snapshot: () => ipcRenderer.invoke('health:snapshot'),\n  agentAuth: p => ipcRenderer.invoke('agent:auth',p),\n  agentRead: () => ipcRenderer.invoke('agent:read'),\n  agentSave: p => ipcRenderer.invoke('agent:save',p),\n  agentRotate: p => ipcRenderer.invoke('agent:rotate',p),\n  agentTrial: p => ipcRenderer.invoke('agent:trial',p),\n  dailyUsage: () => ipcRenderer.invoke('home:daily'),\n  probeHarness: (pid,startMs) => ipcRenderer.invoke('home:harness-probe',{pid,startMs}),\n  pauseReplies: (paused,pid,startMs) => ipcRenderer.invoke('home:pause',{paused,pid,startMs}),\n  serviceSnapshot: () => ipcRenderer.invoke('health:snapshot',{fresh:true}),\n  diagnostics: (save=false) => ipcRenderer.invoke('health:diagnostics',{save}),\n  performanceReport: () => ipcRenderer.invoke('health:performance'),\n  storageReport: action => ipcRenderer.invoke('health:storage',{action}),\n  watchServices: enabled => ipcRenderer.invoke('health:watch', enabled),");
if(!api.includes("serviceSnapshot:"))throw Error("Missing service health adapter");
fs.writeFileSync(path.join(ui,'rust.js'),`(()=>{
const ipcRenderer={on(){}, removeListener(){},async invoke(channel,payload=null){
  try{return await window.__TAURI_INTERNALS__.invoke('dispatch',{channel,payload});}
  catch(e){throw new Error(String(e));}
}};
Object.defineProperty(window,'dafiyu',{value:Object.freeze(${api})});
})();`);
edit(path.join(ui,'index.html'),[["connect-src 'none'","connect-src 'self' ipc: http://ipc.localhost"],['<script src="core/format.js">','<script src="rust.js"></script>\n  <script src="core/format.js">'],['大肥鱼 · 桌面控制台','大肥鱼 · Rust 控制台']]);
edit(path.join(ui,'app.js'),[
  ["api.memoryStatus('prod')","api.memoryStatus('prod',true)"],
  ["state.page = page;","state.page = page;\n  if (previous !== page && state.snap && !['overview','services','env','about','singing','embed','chat','friends'].includes(page)) render();"],
  ["try { state.info = startupInfo || await api.info(); } catch { state.info = {}; }\n  try { state.settings = await api.settingsGet(); } catch { state.settings = null; }","[state.info,state.settings]=await Promise.all([startupInfo||api.info().catch(()=>({})),api.settingsGet().catch(()=>null)]);"],
  ["  await refresh(false);\n  try { await refreshBili({ silent: true }); } catch { /* bili activity is optional */ }","  await refresh(false);\n  if(!state.info?.safeMode) refreshBili({silent:true}).catch(()=>{});"],
  ["  applyTheme();\n  render();\n  await refresh(false);","  applyTheme();\n  if(state.info?.safeMode){ const note=document.createElement('div');note.className='rs-safe';note.textContent=state.info.reason;document.querySelector('.sidebar').append(note); }\n  render();\n  await refresh(false);"],
  ["    void view.offsetWidth;","    // Avoid forcing layout while the navigation handler is active."],
  ["  if (page === 'startup') {\n    try { state.startup = await api.startupInfo(); } catch { state.startup = null; }\n    try { state.startupStatus = await api.startupStatus(); } catch { state.startupStatus = null; }","  if (page === 'startup') {\n    [state.startup,state.startupStatus]=await Promise.all([api.startupInfo().catch(()=>null),api.startupStatus().catch(()=>null)]);"],
  ["  if (page === 'embed') await syncEmbed();","  if (page === 'embed' && state.page===page) await syncEmbed();"],
  ["  view.innerHTML = html;","  if(state.info?.safeMode && state.page==='overview') html='<div class=\"notice\">'+esc(state.info.reason)+'</div>'+html;\n  view.innerHTML = html;"]
]);
edit(path.join(ui,'pages/overview.js'),[["mem.integrity === 'ok' ? '正常' : '需检查'","mem.integrity === null ? '已连接' : mem.integrity === 'ok' ? '正常' : '需检查'"]]);
fs.appendFileSync(path.join(ui,'styles.css'),'\n.sidebar,.panel,.card{backdrop-filter:none!important}.state-running .dot,.view.fade-in{animation:none!important}\n.rs-safe{font-size:12px;line-height:1.5;padding:8px 12px;color:#edae52} @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}');
const about=path.join(ui,'pages/about.js');
fs.writeFileSync(about,read(about).replace(/Electron .*? · Chromium .*? · Node /,'Rust · Tauri 2 · WebView2 · Node '));
edit(about,[
  ['不碰生产数据','保留原有数据'],['只读检测；配置与数据库写入要等后续阶段单独批准。','首次修改桌面配置前保留副本。编辑生产记忆仍需解锁。'],
  ['阶段路线','版本与使用说明'],
  ['已完成','数据位置'],['只读摸底、架构与数据清单、外壳方案。','沿用旧版配置与记忆目录。两个版本共享已保存的设置。'],
  ['第三阶段第二步：真实服务控制代码完成，默认关闭；进程归属、supervisor/watchdog 协调、优雅停止已实现并经隔离测试。','关闭窗口时释放 WebView2，后台服务继续运行。从托盘重新打开时返回总览，关闭前请保存修改。'],
  ['下一阶段','抖音登录'],['首次真实操作的审批与验证；数据恢复；自定义路径；安装包。','新版使用 Windows 账户加密保存登录信息，首次使用请重新扫码。'],
  ['未验证','切换版本'],['真实 QQ 收发、TTS/RVC/ASR、DSH 会话；本阶段不把它们当作已验证。','先在托盘选择仅退出管理器，再打开另一个版本。']
]);
edit(path.join(ui,'pages/services.js'),[['只读检测、备份与日志可用，真实服务控制被强制关闭','只读查看运行状态、记忆与日志。退出旧版后重新打开新版即可接管']]);
for(const entry of ['qq-bridge','douyin']){
  const src=source('vendor/'+entry);
  fs.cpSync(src,path.join(resources,entry),{recursive:true,filter:f=>{
    const rel=path.relative(src,f).replaceAll('\\','/');
    if(fs.lstatSync(f).isSymbolicLink()||/(^|\/)(node_modules|\.git|__pycache__|state|backups|\.env|config\.json|cookie\.bin|.*\.db|.*\.log|douyin_cookie\.txt)(\/|$)/i.test(rel))throw Error('Unexpected runtime file '+rel);
    return true;
  }});
}
const snow=path.join(resources,'SnowLuma');fs.mkdirSync(snow,{recursive:true});
for(const entry of require(source('src/main/bundled-snowluma')).RUNTIME_ENTRIES){
  if(!fs.existsSync(source('vendor/SnowLuma/'+entry)) && entry in require('./snow-runtime.cjs').pins)continue;
  fs.cpSync(source('vendor/SnowLuma/'+entry),path.join(snow,entry),{recursive:true});
}
require('./snow-runtime.cjs').stage(resources);
for(const doc of ['LICENSE','THIRD_PARTY_NOTICES.md'])fs.copyFileSync(source(doc),path.join(resources,doc));
const node=path.join(snow,'node.exe');
const nodeVer=execFileSync(node,['-p','process.versions.node'],{encoding:'utf8',windowsHide:true}).trim();
fs.writeFileSync(path.join(root,'node.tmp'),nodeVer);
fs.writeFileSync(path.join(root,'prices.tmp'),execFileSync(node,['--input-type=module','-e',"import {DEFAULT_PRICE_TABLE as t} from './src/model-prices.js';process.stdout.write(JSON.stringify(t))"],{cwd:path.join(resources,'qq-bridge'),windowsHide:true}));
for(const file of ['rust.js','app.js','pages/about.js'])execFileSync(node,['--check',path.join(ui,file)],{windowsHide:true});
console.log('Staged '+channels.length+' calls, Node '+nodeVer);
require('../core/prepare.cjs');

require('./wizard.cjs')({ui,edit,read});


// Defer secondary, independent page scripts. Dynamic paths only come from this fixed list.
const deferred=['agent','chat','logs','config','about','diary','backups','environment','embed','performance','storage','startup','env','bilibili','douyin'];
for(const page of deferred) edit(path.join(ui,'index.html'),[[`  <script src="pages/${page}.js"></script>`,'']]);
edit(path.join(ui,'app.js'),[['async function openPage(page) {',`
const lazyPages=new Set(${JSON.stringify(deferred)});
const loadingPages=new Map();
let navigationId=0;
async function openPage(page) {
  const id=++navigationId;
  const modulePage=page==='friends'?'chat':page;
  if(lazyPages.has(modulePage)){
    if(!loadingPages.has(modulePage))loadingPages.set(modulePage,new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='pages/'+modulePage+'.js';
      script.onload=()=>{lazyPages.delete(modulePage);resolve()};
      script.onerror=()=>{script.remove();reject(new Error('页面加载失败'))};
      document.head.appendChild(script);
    }));
    try{await loadingPages.get(modulePage)}catch{loadingPages.delete(modulePage);toast('页面加载失败，请重试');return}
    if(navigationId!==id)return;
  }`]]);

// Prepare the ordered startup script after all desktop adaptations.
edit(path.join(ui,"index.html"),[['<script src="','<script defer src="']]);

require('./startup-assets.cjs')(ui);
for(const [file,entry] of [['memory','openMemoryInsights'],['backups','showBackupCoverage'],['performance','performanceContent']]){
  const page=path.join(ui,'pages',file+'.js');
  if(!read(page).includes('function '+entry+'('))throw Error('Missing staged page handler '+entry);
  execFileSync(node,['--check',page],{windowsHide:true});
}
