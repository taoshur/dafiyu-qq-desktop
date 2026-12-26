import {Script} from 'node:vm';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const ui=fileURLToPath(new URL('../../ui/',import.meta.url));
const app=fs.readFileSync(path.join(ui,'app.js'),'utf8');
const cfg=fs.readFileSync(path.join(ui,'pages/config.js'),'utf8');
const save=app.slice(app.indexOf('async function saveDesktopPaths()'),app.indexOf('async function refreshStartup()'));
for(const flags of [{},{nativeText:true},{nativeFull:true},{nativeResident:true},{nativeText:true,nativeFull:true,nativeResident:true}]){
 for(const back of [false,true]){
  const state={pathDiscovery:{results:[]},settings:{repoRoot:'sample',existingProfile:{found:true,originalMemory:'memory.db'},migrationOrigin:back?'previous':'',residentTools:true,...flags}};
  const controls={'cfg-owner-tools':{checked:true},'cfg-ownerTitle':{value:'测试'},'cfg-repoRoot':{value:'sample'},'cfg-snowlumaRoot':{value:'snow'},'cfg-dshExe':{value:'dsh'}};
  let patch;
  const api={settingsGet:async()=>state.settings,settingsSave:async data=>(patch=data)};
  const ctx={state,esc:String,row:()=>'', $:id=>controls[id],api,applyTheme(){},toast(){},async refresh(){}};
  const html=new Script(cfg+'\nconfigPage({paths:{}})').runInNewContext(ctx);
  assert.ok(html.includes(back?'cfg-profile-return':'cfg-profile-copy'));
  assert.match(html,/数据与设置迁移/);
  assert.doesNotMatch(html,/cfg-bridge-engine|cfg-text-|消息引擎|完整桥接|驻留引擎|轻量文字/);
  assert.match(html,/cfg-owner-tools" checked/);
  await new Script('let profileBusy=false;'+save+'\nsaveDesktopPaths()').runInNewContext(ctx);
  assert.equal(patch.residentTools,true);
  assert.equal(patch.repoRoot,'sample');
  assert.ok(!Object.keys(patch).some(k=>/^(native|text)/.test(k)));
 }
}
console.log('PASS unified messaging UI, independent migration and return, legacy flags ignored');
const action=app.slice(app.indexOf('let profileBusy='),app.indexOf('async function saveDesktopPaths()'));
for(const back of [false,true]){
 let dialog,request,refreshed=0;
 const state={settings:{repoRoot:'starting',migrationOrigin:'old'}};
 const api={async info(){return {}},async migrationApply(p){request=p;return {files:12,databases:2}},async settingsGet(){return {repoRoot:'next'}}};
 const ctx={state,api,toast:()=>{},showModal:opts=>dialog=opts,refresh:async()=>{refreshed++}};
 new Script(action+'\nmigrateProfile('+back+')').runInNewContext(ctx);
 assert.equal(request,undefined);
 await dialog.onConfirm();
 assert.equal(request.source,'starting');
 assert.equal(request.action,back?'profile-return':'profile-copy');
 assert.equal(request.confirmed,true);
 assert.equal(state.settings.repoRoot,'next');
 assert.equal(refreshed,1);
 await dialog.onConfirm();
 assert.equal(refreshed,1);
}
console.log('PASS backup/copy and return dialogs, confirmation, settings refresh and stale click rejection');

const wait=app.slice(app.indexOf('async function awaitProfileStartup()'),app.indexOf('async function boot()'));
const overview=fs.readFileSync(path.join(ui,'pages/overview.js'),'utf8');
const summary=overview.slice(overview.indexOf('function profileStartupNotice()'),overview.indexOf('function overview('));
const wizard=overview.slice(overview.indexOf('function onboardingDismissed()'),overview.indexOf('async function maybeOpenWizard()'));
const view={};let queries=0;
const api={async info(){return {profileStartup:{state:++queries<3?'checking':'copied'}}}};
await new Script(wait+'\nawaitProfileStartup()').runInNewContext({api,$:()=>view,setTimeout:f=>f()});
assert.equal(queries,3);assert.match(view.innerHTML,/自动复制/);
for(const [job,handled,suppress,note] of [
 [null,false,false,''],[null,true,true,''],[{state:'copied',destination:'dest',databases:3,files:4},true,true,'3 个数据库'],
 [{state:'blocked',reason:'路径不可用'},false,true,'路径不可用']
]){
 const state={info:{profileStartup:job},settings:{repoRoot:'dest',profileMigrationV1:handled}};
 const result=new Script(summary+wizard+'\n[onboardingDismissed(),profileStartupNotice()]').runInNewContext({state,esc:String});
 assert.equal(result[0],suppress);assert.ok(result[1].includes(note));
}
console.log('PASS startup progress, result, blocked notification and first-run wizard suppression');
