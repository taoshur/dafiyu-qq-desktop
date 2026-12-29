// Run with the bundled Node against staged DSH. Synthetic login only.
import child from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
const tmp=mkdtempSync(fileURLToPath(new URL('../target/qa-account-',import.meta.url)));
const mock=join(tmp,'mock.mjs');
writeFileSync(mock,`
 import {writeFileSync} from 'node:fs';
 const http=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{
  const u=new URL(url.url||url);
  if(u.hostname==='127.0.0.1')return http(url,init);
  const answer=biz_data=>Response.json({code:0,msg:'OK',data:{biz_code:0,biz_msg:'OK',biz_data}});
  if(u.pathname.endsWith('/models')&&new Headers(init?.headers||url.headers).get('x-dsh-auth-token')==='fixture-not-valid'){
   return Response.json({object:'list',data:[{id:'deepseek-flash',object:'model',owned_by:'deepseek',api_capabilities:{anthropic_messages:{}},input_modalities:['text','image']}]});
  }
  if(u.pathname.endsWith('/auth_init')){
   const {redirect_uri,state}=JSON.parse(init.body);
   writeFileSync(new URL('./callback',import.meta.url),redirect_uri+'?code=test&state='+encodeURIComponent(state));
   return answer({authorize_url:'https://platform.deepseek.com/dsh/authorize?test=1',authorize_id:'fixture',expires_in:120});
  }
  if(u.pathname.endsWith('/auth_exchange'))return answer({token:'fixture-not-valid',authorized_url:'https://platform.deepseek.com/dsh/authorized'});
  return new Response(null,{status:503});
 };
`);
const spawn=child.spawn;
child.spawn=(exe,args,opts)=>{
 assert.equal(opts.env.DEEPSEEK_API_KEY,undefined);
 for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMP','TEMP'])opts.env[k]=tmp;
 return spawn(exe,['--import',pathToFileURL(mock).href,...args],opts);
};
syncBuiltinESMExports();
const {account}=await import('../stage/resources/harness/account.mjs');
async function verifyAccountModel(){
 const {startEmbedded}=await import('../stage/resources/harness/runtime.mjs');
 const {fixture}=await import('../stage/resources/harness/preview.mjs');
 const {NodeApiClient,unwrap}=await import('../stage/resources/qq-bridge/src/dsh-client.js');
 fixture(tmp,{});
 const host=await startEmbedded(tmp,tmp,{},true);
 try{
  const api=new NodeApiClient(host.origin,undefined,{token:host.token,tokenExplicit:true,allowRemote:false});
  api.browserSessionSecret=()=>null;
  const rpc=async(name,args)=>unwrap(await api.callUnary(name,args,AbortSignal.timeout(10000)),name);
  assert.equal((await rpc('account/getState',{})).status,'credential-stored');
  const {workspace}=await rpc('workspace/create',{path:join(host.home,'workspace')});
  const {sessionId}=await rpc('session/create',{workspaceId:workspace.workspaceId,agentPreset:'qq-chat-v2'});
  const {selected}=await rpc('session/selectModel',{sessionId,provider:'deepseek-account',model:'deepseek-flash',reasoningEffort:'low'});
  assert.equal(selected.provider,'deepseek-account');
  assert.equal(selected.model,'deepseek-flash');
  console.log('Mock account-only model selection without API key OK');
 }finally{host.close()}
}
const run=op=>account(tmp,tmp,op);
try{
 assert.equal((await run('status')).status,'out');
 let start=await run('login');
 assert.equal(start.status,'pending');
 assert.equal(start.url,'https://platform.deepseek.com/dsh/authorize?test=1');
 assert.equal((await run('poll')).url,undefined);
 const url=new URL(readFileSync(join(tmp,'callback'),'utf8'));
 assert.equal(url.hostname,'127.0.0.1');
 const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(12000)});
 assert.ok(response.status<400);
 let result=await run('poll');
 for(let i=0;i<10&&result.status==='pending';i++){await sleep(180);result=await run('poll')}
 assert.deepEqual(result,{status:'stored'});
 assert.equal((await run('status')).status,'stored');
 await verifyAccountModel();
 assert.equal((await run('logout')).status,'out');
 assert.equal((await run('status')).status,'out');
 assert.equal((await run('login')).status,'pending');
 assert.equal((await run('cancel')).status,'out');
 console.log('Mock login, loopback callback, restart, sign-out and cancel OK');
}finally{
 await run('cancel').catch(()=>{});
 rmSync(tmp,{force:true,recursive:true,maxRetries:8,retryDelay:150});
}
