// Test the staged code without launching QQ, contacting the gateway or accessing user state.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
const base = process.env.DF_TEST_BUILD || fileURLToPath(new URL('../../stage', import.meta.url));
const repo = path.join(base, 'resources/qq-bridge');
const source = file => fs.readFileSync(path.join(repo,file),'utf8').replaceAll('\r\n','\n');
const bridge = source('src/bridge.js');
function between(text,a,b) {
  const i=text.indexOf(a), j=text.indexOf(b,i+a.length);
  assert.ok(i>=0 && j>i,a);
  return text.slice(i,j);
}
{
  const mixed="req.headers['x-agent-token'] && !allowAgentTool(key, ";
  assert.equal(bridge.split(mixed).length-1,28);
  assert.equal(bridge.split('if (!allowAgentTool(key, ').length-1,8);
  const check=between(bridge,'function allowAgentTool(','const readBody = ()');
  const req={headers:{}};
  const denied=[];
  const allow=runInNewContext(check+';allowAgentTool',{
    req,sendJson:(body,status)=>denied.push([body.error,status]),
    agentTokenOk:(key,token)=>token==='valid' && key!=='other',
    v2SessionAllowed:key=>key!=='blocked',v2ToolEnabled:flag=>flag==='enabled'
  });
  assert.equal(allow('room','enabled','tool'),false);
  req.headers['x-agent-token']='valid';
  assert.equal(allow('other','enabled','tool'),false);
  assert.equal(allow('blocked','enabled','tool'),false);
  assert.equal(allow('room','disabled','tool'),false);
  assert.equal(allow('room','enabled','tool'),true);
  assert.equal(denied.length,4);
  assert.ok(denied.every(([,code])=>code===403));
}
{
  const library=between(bridge,'let stickerSync = null;', 'async function getStickerImageData(');
  let requests=0,writes=0;
  const ctx={
    cfg:{socialV2:{}},stickerEntries:[],stickerSyncedAt:0,log(){},saveStickerStoreSafe(){writes++},
    bot:{request:async()=>{requests++;return {status:'ok',retcode:0,data:[1,2]}}},
    mergeStickerLibrary:(_old,added)=>added,formatStickerList:(rows,q,count)=>({q,rows:rows.slice(0,count)})
  };
  const list=runInNewContext(library+';listStickersForV2',ctx);
  const [a,b]=await Promise.all([list('a',1),list('b',2)]);
  assert.equal(requests,1);assert.equal(writes,1);
  assert.equal(a.rows.length,1);assert.equal(b.rows.length,2);assert.equal(b.q,'b');
  assert.equal((await list()).fromCache,true);
  await list('refresh',1,true);assert.equal(requests,2);
  ctx.bot.request=async()=>{throw Error('offline')};
  assert.equal((await list('offline',1,true)).rows.length,1);
  ctx.bot.request=async()=>({status:'ok',retcode:0,data:[3]});
  assert.equal((await list('retry',2,true)).rows[0],3);
}
{
  const mcp=source('src/mcp-snowluma-safe.js');
  const code=between(mcp,'async function postTool(', 'async function agentApi(');
  const transport=async(path,init)=>{
    if(path==='fail')throw Error('fixture');
    assert.equal(init.headers['x-agent-token'],'token');assert.equal(init.timeoutMs,60000);
    assert.equal(init.method,'POST');assert.deepEqual(JSON.parse(init.body),{key:'test'});
    return {ok:true};
  };
  const post=runInNewContext(code+';postTool',{agentApi:transport,serializeModelData:JSON.stringify});
  assert.equal((await post('ok','token',{key:'test'},'test',60000)).content[0].text,'{"ok":true}');
  const failed=await post('fail','token',{},'error ');
  assert.ok(failed.isError);assert.equal(failed.content[0].text,'error fixture');
}
{
  const {queueSpaceItems,prepareSpaceWake}=await import(pathToFileURL(path.join(repo,'src/space-tools.js')));
  const wakes=[];
  const env={cfg:{ownerQQ:'11'},socialV2:{conversations:new Map()},pendingQzonePosts:[],pendingQzoneComments:[],
    appendActivity(){},extractQzoneText:s=>s,extractQzoneImageUrls:()=>[],scheduleWakeV2:(key,reason)=>wakes.push(reason)};
  const items={owner:'11',comments:[{ownerUin:'11',text:'new'}],posts:[{tid:'one',html:'hello'}]};
  queueSpaceItems({...items,owner:'12'},env);assert.equal(wakes.length,0);
  queueSpaceItems(items,env);assert.deepEqual(wakes,['qzoneComment']);
  const snapshot=prepareSpaceWake('private:11',env.cfg,env.pendingQzoneComments,env.pendingQzonePosts);
  assert.match(snapshot.text,/new/);assert.match(snapshot.text,/hello/);
  snapshot.accept();assert.equal(env.pendingQzoneComments.length+env.pendingQzonePosts.length,0);
}
{
  const html=source('public/console.html');
  const code=between(html,'const initialReads = {',"document.addEventListener('visibilitychange', refreshVisiblePage)");
  const tasks=['refresh','refreshPending','refreshSessions','refreshDshModel','refreshRoles','refreshSimPrompt',
    'loadV2Config','loadV2ToolLog','loadV2SessionOptions','refreshWhitelist','loadSecurity','refreshSlang',
    'refreshUsage','refreshUsageChart','refreshUsageRecent','loadVoiceLibrary'];
  const reads=[],ctx={currentConsolePage:'overview',document:{hidden:false},voiceLibraryLoaded:true};
  for(const task of tasks)ctx[task]=()=>reads.push(task);
  const tick=runInNewContext(code+';refreshVisiblePage',ctx);
  await Promise.all([tick(),tick()]);
  assert.deepEqual(reads.splice(0),['refresh','refreshPending','refreshSessions','refreshDshModel']);
  ctx.document.hidden=true;await tick();assert.equal(reads.length,0);
  ctx.document.hidden=false;ctx.currentConsolePage='social-v2';await tick();
  assert.ok(reads.splice(0).includes('loadV2Config'));
  await tick();assert.deepEqual(reads.splice(0),['refresh','refreshPending']);
  ctx.currentConsolePage='usage';await tick();assert.equal(reads.length,5);
  ctx.compactPanel=true;reads.length=0;
  await tick();assert.deepEqual(reads.splice(0),['refreshUsage','refreshUsageChart','refreshUsageRecent']);
  ctx.currentConsolePage='persona';await tick();assert.deepEqual(reads.splice(0),['refreshRoles','refreshSimPrompt']);
  await tick();assert.equal(reads.length,0);
}
console.log('PASS permission guards, sticker refresh, MCP transport, space queue and page polling');
