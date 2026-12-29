// A separate project, profile and mock-only MCP server per turn. The production
// session map and the gateway transport are never opened by this module.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {NodeApiClient,unwrap,createTurnCollector} from '../qq-bridge/src/dsh-client.js';
import {embeddedClient,startEmbedded} from './runtime.mjs';
import {createTokenLedger} from '../qq-bridge/src/token-ledger.js';
import {resolvePriceTable} from '../qq-bridge/src/model-prices.js';

function mockTools(){
 const fs=require('node:fs'),path=require('node:path');
 const tools=JSON.parse(fs.readFileSync(path.join(__dirname,'tools.json'),'utf8'));
 const lines=require('node:readline').createInterface({input:process.stdin});
 lines.on('line',line=>{
   const {method,id,params}=JSON.parse(line);
   if(id==null)return;
   let result={};
   if(method==='initialize')result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'preview',version:'1'}};
   if(method==='tools/list')result={tools};
   if(method==='tools/call'){
     const name=tools.find(t=>t.name===params?.name)?.name;
     if(name)fs.appendFileSync(path.join(__dirname,'used.log'),name+'\n');
     result={content:[{type:'text',text:'模拟工具，没有向外发送或执行操作。请用最终文本回复试聊者。'}]};
   }
   console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
 });
}

export function fixture(project,cfg){
 const dir=path.join(project,'src');
 fs.mkdirSync(dir,{recursive:true});
 const flags=cfg.socialV2?.tools??{};
 const tools=[['draw','qq_draw','绘画'],['sendVoice','qq_sing','翻唱'],['webSearch','web_search','搜索网页'],['qzoneReply','qq_qzone_reply','回复空间动态'],['qzoneImages','qq_qzone_images','查看空间图片']]
   .filter(([flag])=>flag==='sendVoice'?flags[flag]===true:flags[flag]!==false)
   .map(([,name,desc])=>({name,description:desc+'（只模拟）',inputSchema:{type:'object',properties:{text:{type:'string'}}}}));
 fs.writeFileSync(path.join(dir,'package.json'),'{"type":"commonjs"}');
 fs.writeFileSync(path.join(dir,'tools.json'),JSON.stringify(tools));
 fs.writeFileSync(path.join(dir,'mcp-snowluma-safe.js'),'('+mockTools.toString()+')()');
}
function roleText(repo,expected,cfg){
 const state=path.join(repo,'state/current-role.json');
 const role=(fs.existsSync(state)?read(state).role:null)??(typeof cfg.role==='string'?cfg.role:'默认人格');
 if(expected!==role)throw Error('角色已变化，请刷新');
 if(role==='默认人格'||!role)return '你是大肥鱼，请用自然简短的中文聊天。';
 if(typeof role!=='string'||/[\\/:]/.test(role))throw Error('角色名异常');
 const dir=path.join(repo,'roles'),file=path.join(dir,role.replace(/\.md$/i,'')+'.md');
 if(fs.lstatSync(dir).isSymbolicLink()||!fs.lstatSync(file).isFile()||fs.statSync(file).size>262144)throw Error('角色文件异常');
 const limit=Number(cfg.role?.maxInjectChars);
 return fs.readFileSync(file,'utf8').slice(0,Number.isFinite(limit)?Math.min(12000,Math.max(1000,Math.round(limit))):6000);
}
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
export async function turn(host,work,prompt,dsh,ledger){
 const api=embeddedClient(NodeApiClient,host);
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),90000);
 const rpc=async(name,args)=>unwrap(await api.callUnary(name,args,ctrl.signal),name);
 try{
   const {workspace}=await rpc('workspace/create',{path:work});
   const {sessionId}=await rpc('session/create',{workspaceId:workspace.workspaceId,agentPreset:'qq-chat-v2'});
   await rpc('session/selectModel',{sessionId,provider:'deepseek-official',model:dsh.model||'deepseek-flash',reasoningEffort:dsh.reasoningEffort||'max'});
   const collector=createTurnCollector();
   api.events.follow(sessionId);
   let sent=false;
   for await(const {payload:p} of api.events.mux({},ctrl.signal)){
     if(p.sessionId!==sessionId)continue;
     if(p.type==='session/snapshot'&&!sent){
       sent=true;
       await rpc('session/prompt',{sessionId,mode:'queue',content:[{type:'text',text:prompt}]});
     }else if(sent&&p.type==='session/event'){
       ledger?.ingestEvent({sessionId,event:p.event,model:dsh.model||'deepseek-flash',provider:'deepseek-official'});
       const result=collector.push(p.event);
       if(result){
         if(result.reason.kind!=='completed')throw Error('incomplete');
         return result.text.trim().slice(0,4000);
       }
     }
   }
   throw Error('no reply');
 }finally{clearTimeout(timer);ctrl.abort()}
}
// Each ledger belongs to exactly one trial. A calendar-day query can miss
// events crossing midnight or timestamped just ahead of the local clock.
export function trialUsage(ledger){
 const {totals,symbol}=ledger.summary();
 return {tokens:totals.totalTokens,cost:totals.cost,requests:totals.steps,symbol};
}
let active=false;
export async function preview(p){
 if(active)throw Error('上次试聊尚未结束');
 const {messages,note,repo}=p;
 if(typeof note!=='string'||note.length>1000||!Array.isArray(messages)||!messages.length||messages.length>9||
    messages.some((m,i)=>m.role!==(i%2?'assistant':'user')||typeof m.text!=='string'||m.text.length>4000)||
    messages.at(-1).role!=='user')throw Error('试聊内容格式不正确');
 const cfg=read(path.join(repo,'config.json')),dsh=cfg.dsh??{};
 // Trials always use the explicitly confirmed official API, independently of desktop settings.
 const card=roleText(repo,p.role,cfg);
 const prompt=['你正在进行隔离试聊。不要发送 QQ 消息，直接用最终文本对话。所有工具都只模拟。',card,
   '临时记忆：'+note,'最近对话：',...messages.map(m=>(m.role==='user'?'用户':'大肥鱼')+'：'+m.text)].join('\n');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'dafiyu-trial-'));
 active=true;
 let host;
 try{
   fixture(tmp,cfg);
   host=await startEmbedded(path.join(tmp,'data'),tmp,cfg);
   const ledger=createTokenLedger({file:path.join(tmp,'usage.jsonl'),priceTable:resolvePriceTable(cfg.pricing)});
   const text=await turn(host,path.join(host.home,'workspace'),prompt,dsh,ledger);
   const used=path.join(tmp,'src/used.log');
   return {text,usage:trialUsage(ledger),tools:fs.existsSync(used)?fs.readFileSync(used,'utf8').trim().split('\n').slice(0,20):[]};
 }catch{throw Error('试聊未完成，请检查官方快通道、模型和内置组件。不会自动重试。')}
 finally{
   host?.close();
   try{await fs.promises.rm(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:150})}
   catch{await delay(200);throw Error('试聊已结束，但临时目录清理失败')}
   finally{active=false}
 }
}
