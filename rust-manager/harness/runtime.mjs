// One private DSH Web process per active adapter. The parent is inside the Rust
// job object, so the same lifetime boundary covers the host and its MCP tools.
import {createServer} from 'node:net';
import {createHash,randomInt} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {existsSync,readFileSync,mkdirSync,writeFileSync,realpathSync,lstatSync} from 'node:fs';
import {join,dirname,isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
// A lazy bridge client has no token until the local child announces its port.
export function embeddedClient(Client,host){
 const api=new Client(host?.origin??'http://127.0.0.1:1',undefined,{
   token:host?.token,tokenExplicit:true,allowRemote:false
 });
 api.browserSessionSecret=()=>null;
 return api;
}
export function projectHome(base,project){
 if(!isAbsolute(base)||!isAbsolute(project))throw Error('内置服务路径无效');
 const id=createHash('sha256').update(realpathSync(project).toLowerCase()).digest('hex');
 return join(base,id);
}
function folder(dir){
 mkdirSync(dir,{recursive:true});
 if(lstatSync(dir).isSymbolicLink()||realpathSync(dir).toLowerCase()!==resolve(dir).toLowerCase())throw Error('独立目录路径无效');
}
export function apiKey(cfg){
 const fast=cfg?.socialV2?.fastPath;
 const url=String(fast?.baseUrl||'').replace(/\/+$/,'');
 if(!['https://api.deepseek.com','https://api.deepseek.com/v1'].includes(url)||fast?.enabled!==true||typeof fast.apiKey!=='string'||!fast.apiKey.trim())throw Error('请先在聊天设置配置 DeepSeek 官方快通道');
 return fast.apiKey.trim();
}
export function profile(project,home,node,tools={},loginOnly=false){
 folder(home);
 const plugin=join(home,'node_modules','qq-agent-presets');
 folder(plugin);
 for(const f of ['package.json','qq-tool-restrict.mjs']){
  const target=join(plugin,f),content=readFileSync(join(here,'node_modules/qq-agent-presets',f));
  if(!existsSync(target))writeFileSync(target,content,{flag:'wx'});
  if(lstatSync(target).isSymbolicLink()||!readFileSync(target).equals(content))throw Error('QQ 工具权限插件已改变');
 }
 const servers=[['snowluma','mcp-snowluma-safe.js',725000],['snowluma-host','mcp-host-server.js',15000],['web-search-safe','mcp-web-search-safe.js',120000]];
 const insert=loginOnly?[]:servers.flatMap(([serverName,file,toolCallTimeoutMs])=>{
  if(serverName==='web-search-safe'&&tools.webSearch===false)return [];
  const script=join(project,'src',file);
  if(!existsSync(script)&&serverName!=='snowluma')return [];
  if(realpathSync(script).toLowerCase()!==resolve(script).toLowerCase())throw Error('工具路径不匹配');
  return [{id:'mcp-'+serverName,name:'@deepseek-ai/dsh-mcp-client',config:{serverName,transport:'stdio',command:node,args:[script],toolCallTimeoutMs}}];
 });
 // JSON is a YAML subset. No user data is interpolated as executable YAML.
 // A headless QQ session has neither feedback UI nor a title display.
 const disabled=['session-title-llm','otel','session-telemetry-otel'];
 const text=JSON.stringify([...disabled.map(id=>({id,disabled:true})),{insert}]);
 const file=join(home,'dafiyu-'+createHash('sha256').update(text).digest('hex').slice(0,20)+'.yml');
 if(!existsSync(file))writeFileSync(file,text,{flag:'wx'});
 if(lstatSync(file).isSymbolicLink()||readFileSync(file,'utf8')!==text)throw Error('工具清单不匹配');
 return file;
}
export function launchUrl(line){
 const match=/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_.~%-]+)$/.exec(line);
 if(!match)return null;
 let url;try{url=new URL(match[1])}catch{return null}
 if(Number(url.port)<1024)return null;
 return {origin:url.origin,token:url.searchParams.get('token')};
}
// Windows may allocate a loopback port blocked by the Fetch standard (e.g.
// 6667). Pick an available high port first. The child must announce that same
// port; if another listener wins the race, never send credentials to it.
export async function reservePort(){
 for(let i=0;i<12;i++){
  const port=randomInt(24000,49000);
  const free=await new Promise((resolve,reject)=>{
   const server=createServer(s=>s.destroy());
   server.once('error',e=>['EACCES','EADDRINUSE'].includes(e.code)?resolve(false):reject(e));
   server.listen({host:'127.0.0.1',port,exclusive:true},()=>server.close(()=>resolve(true)));
  });
  if(free)return port;
 }
 throw Error('内置 DSH 暂无可用的本地端口');
}
export function launchArgs(overlay,port,loginOnly=false){
 return ['--max-semi-space-size=4','--optimize-for-size',...(loginOnly?[]:['--import',new URL('./economy.mjs?install',import.meta.url).href]),join(here,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'--patch',overlay,'--profile','web','--host','127.0.0.1','--port',String(port),'--no-open'];
}
export async function startEmbedded(base,project,cfg,account=false,loginOnly=false){
 const home=projectHome(base,project),key=account?null:apiKey(cfg);
 const overlay=profile(project,home,process.execPath,cfg.socialV2?.tools??{},loginOnly);
 const work=join(home,'workspace');
 folder(work);
 const env={};
 for(const k of ['SYSTEMROOT','COMSPEC','WINDIR','SYSTEMDRIVE','PATHEXT','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','TEMP','TMP','LOCALAPPDATA','APPDATA','USERPROFILE','PROGRAMFILES','PROGRAMFILES(X86)','PATH'])if(process.env[k])env[k]=process.env[k];
 if(key)env.DEEPSEEK_API_KEY=key;
 Object.assign(env,{DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',NODE_NO_WARNINGS:'1'});
 const port=await reservePort();
 const child=spawn(process.execPath,launchArgs(overlay,port,loginOnly),{cwd:work,env,windowsHide:true,stdio:['ignore','pipe','ignore']});
 const lines=createInterface({input:child.stdout});
 const close=()=>{if(child.exitCode===null&&!child.killed)child.kill()};
 process.once('exit',close);
 return await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{close();reject(Error('内置 DSH 启动超时'))},55000);
  const fail=()=>{clearTimeout(timer);process.off('exit',close);reject(Error('内置 DSH 进程退出'))};
  child.once('error',fail);child.once('exit',fail);
  lines.on('line',line=>{
   const link=launchUrl(line);
   if(!link)return;
   if(link.origin!=='http://127.0.0.1:'+port){close();reject(Error('内置 DSH 端口异常'));return}
   clearTimeout(timer);
   resolve({...link,home,pid:child.pid,close,alive:()=>child.exitCode===null&&child.signalCode===null&&!child.killed});
  });
 });
}
