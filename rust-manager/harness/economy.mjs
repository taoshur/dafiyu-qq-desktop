// DSH 0.2.2-rc.5. Project a smaller view at the model boundary only.
// Request headers, the session log, attachments, execution policy and usage remain authoritative.
import {createHash} from 'node:crypto';
import {createRequire,registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';

const prefix='mcp__snowluma__';
const snapshot='\n\n【本次消息快照】\n';
const photoTools=new Set(['qq_get_prompt','qq_send_message','qq_get_message_images',
 'qq_list_stickers','qq_send_sticker','qq_memory_query','qq_wait_for_messages']);
const reactionTools=new Set([...photoTools,'qq_get_sticker_image','qq_collect_sticker','qq_set_wake_config']);
// Keep common definitions first, independent of MCP discovery order or
// which optional actions are visible. Only sort a copy of the request's tools.
const priority=new Map(['qq_send_message','qq_get_prompt','qq_wait_for_messages',
 'qq_get_message_images','qq_list_stickers','qq_send_sticker','qq_memory_query']
 .map((name,i)=>[prefix+name,i]));
function orderTools(a,b){
 return ((priority.get(a.name)??99)-(priority.get(b.name)??99))||
  (a.name===b.name?0:a.name<b.name?-1:1);
}
const isPrompt=m=>m.role==='user'&&m.source?.kind==='user';
const spaceTools=['qq_qzone_feeds','qq_qzone_detail','qq_qzone_images','qq_qzone_like','qq_qzone_comment','qq_qzone_reply'];
const menus={
 diary:['qq_diary_context','qq_diary_write'],
 signature:['qq_set_signature'],post:['qq_post_qzone','qq_qzone_feeds','qq_list_stickers'],
 space:spaceTools,social:[...spaceTools,'qq_post_qzone','qq_set_signature','qq_list_stickers'],
 sticker:['qq_list_stickers','qq_send_sticker','qq_get_sticker_image'],search:[]
};
const textOf=m=>m?.content?.[0]?.type==='text'?m.content[0].text:'';
function older(m,visual=false,keepImage=false){
 // Preserve the actual incoming messages. The new prompt carries fresh memory,
 // summary, receipts and identity. Keep bootstrap, updated role cards and other tasks intact.
 if(isPrompt(m)){
  const text=textOf(m);
  const i=text.lastIndexOf(snapshot);
  const introduction=text.includes('【引导唤醒】');
  if(i<0||!text.includes('【会话令牌】')||
      /【人设已更新】|【初始提示|【私聊环境|【群聊环境/.test(text))return m;
  // A previous, empty automatic intro can be substantial. Never collapse a
  // custom introduction, an actual first message, or a pending task.
  if(introduction){
   if(!visual||!text.includes('【引导唤醒】你已接入 QQ 会话 private:')||m.content.length!==1)return m;
  }else if(!text.includes('【唤醒】private:'))return m;
  try{
   const packet=JSON.parse(text.slice(i+snapshot.length).split('\n',1)[0]);
   if(packet.partial!==false||!Array.isArray(packet.messages))return m;
   if(introduction?(packet.unreadCount!==0||packet.messages.length!==0):!packet.messages.length)return m;
   const image=m.content.some(b=>b.type==='image');
   const history='【较早私聊记录，仅供回忆】'+JSON.stringify(visual?{
    messages:packet.messages,recent:packet.recent
   }:packet.messages)+(image&&!keepImage?'（原图可按消息 ID 重新查看）':'');
   if(history.length>=text.length)return m;
   return {...m,content:[{type:'text',text:history},...(keepImage?m.content.slice(1):[])]};
  }catch{return m}
 }
 return m;
}
// The attachment store uses content-addressed IDs. QQ filenames and
// arbitrary attachment names cannot prove that the contents are identical.
function photoId(m){
 const photos=m.content.filter(b=>b.type==='image');
 const id=photos.length===1&&photos[0].attachment?.attachmentId;
 return typeof id==='string'&&/^sha256:[0-9a-f]{64}$/.test(id)?id:null;
}
export function project(messages,tools){
 const original={messages,...(tools?.length?{tools}:{})};
 const last=messages.findLastIndex(isPrompt);
 const prompt=textOf(messages[last]);
 const scope=messages[last]?.content.length===1&&/^【私聊工具·(signature|post|space|social|sticker|search|diary)】/.exec(prompt)?.[1];
 const reaction=prompt.startsWith('【私聊表情】')&&messages[last].content.filter(b=>b.type==='image').length===1;
 const follow=prompt.startsWith('【私聊读图追问】')&&messages[last].content.length===1;
 if(!scope&&!reaction&&!follow&&!prompt.startsWith('【私聊托管】')&&!prompt.startsWith('【私聊单图】'))return original;
 const currentPhoto=photoId(messages[last]);
 const visual=follow||prompt.startsWith('【私聊单图】')&&messages[last].content.filter(b=>b.type==='image').length===1;
 // Use one stable representation of earlier managed wakes across photo,
 // social and ordinary turns. Keep the current input in full, including all
 // attachments. Unknown prompts, persona changes and incomplete packets stay.
 const previous=messages.findLastIndex((m,i)=>i<last&&isPrompt(m));
 if(previous>=0){
  const bulk=new Set(),pastImages=new Set();
  let keep=previous;
  // A second question about the same picture should see exactly the same
  // prior image, not trigger another image tool call or a different tool menu.
  for(let n=0;follow&&keep>=0&&n<2&&textOf(messages[keep]).startsWith('【私聊读图追问】');n++){
   keep=messages.findLastIndex((m,i)=>i<keep&&isPrompt(m));
  }
  const repeated=currentPhoto&&photoId(messages[previous])===currentPhoto;
  if(repeated)keep=-1;
  original.messages=messages.map((m,i)=>{
   if(i>=last)return m;
   if(isPrompt(m)){
    const text=textOf(m);
    if(/^【私聊(?:单图|读图追问|托管|表情|工具·(?:signature|post|space|social|sticker|search|diary))】/.test(text))
     {
      const view=older(m,true,i===keep);
      // A first photo may carry a protected role/bootstrap prompt. Preserve
      // every non-image block there, dropping only the exact duplicate.
      if(repeated&&i===previous&&view===m)
       return {...m,content:m.content.filter(b=>b.type!=='image')};
      return view;
     }
    if(visual&&text.startsWith('【当前时间】')&&(text.includes('原因：有人拍了一拍')||text.includes('【引导唤醒】')))
     return older(m,true,i===keep);
   }
   if((visual||reaction)&&i<previous){
    if(m.role==='assistant')for(const call of m.content){
     if(call.type==='tool-call'&&call.name===prefix+'qq_get_message_images'&&call.id)pastImages.add(call.id);
    }
    if(m.role==='tool'&&m.isError===false&&pastImages.has(m.toolCallId)&&m.content.some(b=>b.type==='image')){
     return {...m,content:m.content.map(b=>b.type==='image'?{type:'text',text:'较早的附图已省略，按原消息 ID 可重查。'}:b)};
    }
   }
   if(i>=previous)return m;
   if(m.role==='assistant')for(const call of m.content){
    if(call.type==='tool-call'&&call.name?.startsWith(prefix)&&
       /^(qq_list_stickers|qq_get_recent_messages|qq_get_unread_messages|qq_get_message_images|qq_get_sticker_image)$/.test(call.name.slice(prefix.length)))bulk.add(call.id);
   }
   if(m.role==='tool'&&!m.isError&&bulk.has(m.toolCallId)&&
     (m.content.some(b=>b.type==='image')||textOf(m).length>1600)){
    return {...m,content:[{type:'text',text:'早前查询已完成。需要原内容时重新查询。'}]};
   }
   return older(m);
  });
 }
 // Keep the same authorized schema through a successful scoped action
 // and its confirmation. Explicit lookup, failed results and unexpected calls
 // still restore the complete set. Never add tools absent from the header.
 if((visual||reaction||scope)&&['qq_get_prompt','qq_send_message'].every(n=>tools?.some(t=>t.name===prefix+n))){
  const names=visual?photoTools:reaction?reactionTools:new Set(['qq_get_prompt','qq_send_message','qq_wait_for_messages',...menus[scope]]);
  const subset=tools.filter(t=>t.name.startsWith(prefix)&&names.has(t.name.slice(prefix.length))||
    scope==='search'&&/^mcp__web-search-safe__web_(search|fetch)$/.test(t.name));
  const expand=messages.slice(last+1).some(m=>m.role==='tool'&&m.isError||m.role==='assistant'&&
    m.content.some(b=>b.type==='tool-call'&&b.name!==prefix+'qq_send_message'&&
     (visual||b.name===prefix+'qq_get_prompt'||b.name===prefix+'qq_wait_for_messages'||!subset.some(t=>t.name===b.name))));
  if(!expand){
   original.toolHistory=undefined;
   original.tools=subset;
  }
 }
 if(original.tools?.some(t=>t.name===prefix+'qq_send_message'&&t.parameters?.type==='object')){
  original.tools=original.tools.map(t=>{
   if(t.name!==prefix+'qq_send_message'||t.parameters?.type!=='object'||!t.parameters.properties||
      'finishReply' in t.parameters.properties)return t;
   original.toolHistory=undefined;
   return {...t,parameters:{...t.parameters,properties:{...t.parameters.properties,
    finishReply:{type:'boolean',description:'仅当本次私聊发送就是最后一个动作时填 true。还有后续任务时省略。'}}}};
  }).sort(orderTools);
 }
 return original;
}

// finishReply is a local control, never a QQ argument. Keep the model record
// intact. All original tool arguments still go through DSH validation and guards.
// The session validator compares assistant/message and tool/call byte for byte.
// Send the original blocks to DSH. Only its parser sees the execution projection.
const executionArgs=new WeakMap();
const require=createRequire(import.meta.url);
const addon=new URL(import.meta.url).search==='?install'
 ? '../qq-bridge/src/dafiyu-core.node' : '../stage/resources/qq-bridge/src/dafiyu-core.node';
export function executionArguments(block){
 return executionArgs.get(block)?.raw ?? block.arguments;
}
export function dispatchCalls(request,calls){
 if(!calls.some(c=>c.name===prefix+'qq_send_message')||!request.tools?.some(t=>t.name===prefix+'qq_send_message'&&t.parameters?.properties?.finishReply))return calls;
 return calls.map(call=>{
  if(call.name!==prefix+'qq_send_message')return call;
  try{
   const args=JSON.parse(call.arguments);
   if(typeof args?.finishReply!=='boolean')return call;
   const finish=args.finishReply;
   delete args.finishReply;
   const raw=JSON.stringify(args);
   executionArgs.set(call,{raw,finish});
   return {...call,arguments:raw};
  }catch{return call}
 });
}

// A handoff is acknowledged by the bridge, never by model text. Do not
// stop a batch with pending contexts, parallel actions, errors or new input.
export function localObservation(calls,batch,dispatched=calls){
 if(calls.length!==1||batch.results.length!==1||batch.additionalContexts.length)return false;
 const [call]=calls,[entry]=batch.results;
 if(entry.callId!==call.id||entry.result.isError!==false||
    ![prefix+'qq_send_message',prefix+'qq_wait_for_messages'].includes(call.name))return false;
 try{
  const finish=dispatched[0]!==call&&executionArgs.get(call)?.finish===true;
  return require(addon).dshObserved(call.name,finish,textOf(entry.result));
 }catch{return false}
}

export function install(){
 const entry=new URL('./node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js',import.meta.url);
 const src=readFileSync(entry,'utf8');
 if(createHash('sha256').update(src).digest('hex')!=='f09f60814d4e96a880f41b9fc3832f33c56a28f954f48810d8439ce83ad6ffa8')throw Error('未验证的内置 DSH 版本');
 const chunk=src.slice(src.indexOf('messages: boundaryMessages,'),src.indexOf('sessionId: this.session.id,',src.indexOf('messages: boundaryMessages,')));
 if(!chunk.includes('tools: header.tools')||!chunk.includes('toolHistory: session.toolHistory()')||chunk.length>240)throw Error('DSH request ABI');
 const end='return result.concluded ? { kind: "completed" } : null;';
 if(!src.includes(end)||!src.includes('calls: toolCalls,')||!src.includes('const result = await this.loopCtx.tools.execute({'))throw Error('DSH tools ABI');
 const source='import {project as dfProject,localObservation as dfObserved,dispatchCalls as dfCalls} from '+JSON.stringify(import.meta.url)+';\n'+
  src.replace(chunk,'toolHistory: session.toolHistory(),...dfProject(boundaryMessages,header.tools),\n')
     .replace('const result = await this.loopCtx.tools.execute({','const dispatched=dfCalls(request,toolCalls);const result = await this.loopCtx.tools.execute({')
     .replace(end,'return result.concluded || dfObserved(toolCalls,result,dispatched) ? { kind: "completed" } : null;');
 const pipeline=new URL('./node_modules/@deepseek-ai/dsh-tools/lib/pipeline.js',import.meta.url);
 const tools=readFileSync(pipeline,'utf8');
 const parser='arguments: parseArguments(block.arguments),';
 if(createHash('sha256').update(tools).digest('hex')!=='679072e59502fc211ac2336f5b3146a96c98636b30846ec70433db42d82a7abb'
    || tools.split(parser).length!==2)throw Error('未验证的内置 DSH 工具管线');
 const toolSource='import {executionArguments as dfArgs} from '+JSON.stringify(import.meta.url)+';\n'+
  tools.replace(parser,'arguments: parseArguments(dfArgs(block)),');
 registerHooks({load(url,ctx,next){
  if(url===pipeline.href)return {source:toolSource,format:'module',shortCircuit:true};
  if(url!==entry.href)return next(url,ctx);
  return {source,format:'module',shortCircuit:true};
 }});
}
if(new URL(import.meta.url).search==='?install')install();
