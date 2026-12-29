// The official DSH host owns the browser callback, credential store and revocation.
// This process only relays the authorization link to the native shell.
import {readFileSync} from 'node:fs';
import {embeddedClient,startEmbedded} from './runtime.mjs';
import {NodeApiClient,unwrap} from '../qq-bridge/src/dsh-client.js';

const client={version:JSON.parse(readFileSync(new URL('./build.json',import.meta.url))).version,
 locale:'zh-CN',timezoneOffsetSeconds:-new Date().getTimezoneOffset()*60};
let active,locked=false;
function close(){
 if(!active)return;
 clearTimeout(active.timer);
 active.host.close();
 active=null;
}
export const loginPending=()=>!!active;
export async function account(base,repo,op){
 if(locked)throw Error('正在检查登录，请稍候');
 locked=true;
 try{
  if(active&&(active.repo!==repo||!active.host.alive()))close();
  if(!active){
   if(op==='poll'||op==='cancel')return {status:'expired'};
   const host=await startEmbedded(base,repo,{},true,true);
   active={host,repo,timer:setTimeout(close,300000)};
   const api=embeddedClient(NodeApiClient,host);
   active.rpc=async(method,args={})=>unwrap(await api.callUnary('account/'+method,args,AbortSignal.timeout(10000)),method);
  }
  const {host,rpc}=active;
  let state=await rpc('getState');
  if(op==='cancel'&&state.attempt?.id)await rpc('cancelSignIn',{attemptId:state.attempt.id});
  if(op==='logout'){
   await rpc('signOut',{client});
   state=await rpc('getState');
   if(state.status!=='signed-out')throw Error();
  }
  if(state.status==='credential-stored'){close();return {status:'stored'}}
  if(op==='login'){
   state=await rpc('startSignIn',{client,callbackOrigin:host.origin,loginSource:'web'});
  }
  if(op==='login'||op==='poll'){
   for(let i=0;i<50&&state.attempt?.phase==='initializing';i++){
    await new Promise(r=>setTimeout(r,180));
    state=await rpc('getState');
   }
   if(state.status==='credential-stored'){close();return {status:'stored'}}
   const a=state.attempt;
   if(['waiting-browser','exchanging','committing','initializing'].includes(a?.phase)){
    if(a.phase==='waiting-browser'&&!active.opened){
     const url=new URL(a.authorizeUrl);
     if(url.origin!=='https://platform.deepseek.com'||url.pathname!=='/dsh/authorize'||url.username||url.password)throw Error();
     active.opened=true;
     return {status:'pending',url:url.href};
    }
    return {status:'pending'};
   }
   close();return {status:'failed'};
  }
  close();return {status:'out'};
 }catch{close();throw Error('DeepSeek 授权未完成，请检查网络或重新登录')}
 finally{locked=false}
}
