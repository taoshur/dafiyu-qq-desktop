import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {test} from 'node:test';
import {project,localObservation,dispatchCalls,executionArguments} from './economy.mjs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {assemble,cameraPreview} from '../stage/resources/full-engine.mjs';
import {conversationalFace} from '../stage/resources/compiler.mjs';
const root=fileURLToPath(new URL('../stage/resources/qq-bridge/',import.meta.url));
process.env.DAFIYU_HARNESS_HOME='fixture';
process.env.DAFIYU_CHECK_RESIDENT='1';
const code=assemble(root).values().next().value;
const start=code.indexOf('  const privateWatch=');
const end=code.indexOf(')();',start);
assert.ok(start>0&&end>start);
const make=new Script(code.slice(start,end+4)+'\nprivateWatch;');
test('assembled picture prompt retains identity, context, memory and authorized sticker scope',()=>{
 const start=code.indexOf('    if(photoView)photoView.compact=');
 const end=code.indexOf("    if (reason === 'bootstrap') {",start);
 assert.ok(start>0&&end>start);
 const build=new Script(code.slice(start,end)+'\nphotoView.compact();');
 const fields='roleLine roleRefreshLine identityLine tokenLine initialPromptLine dedupeLine antiAiLine replyLine friendLine growthLine statusLine wakeLine memoryLine summaryLine digestLine'.split(' ');
 const context={...Object.fromEntries(fields.map(k=>[k,'['+k+']'])),key:'private:42',photoView:{},
   st:{recentMessages:[{text:'吃饭了吗'}]},visibleToAgent:()=>true,stickerCfg:{promptMaxStickers:30},
   stickerEntries:[{noteScope:'private:42',desc:'干饭'},{noteScope:'private:13',desc:'隔壁干饭'}],
   stickerLine:'full stickers',diaryLine:'diary policy',buildStickerContext(items,count,key){
    assert.equal(key,'private:42');assert.equal(count,3);assert.equal(items.length,1);
    return items[0].desc;
   }};
 const v=build.runInNewContext(context);
 for(const k of fields)assert.ok(v.includes('['+k+']'));
 assert.ok(v.includes('干饭')&&v.includes('日记')&&!v.includes('隔壁')&&!v.includes('full stickers'));
 context.stickerLine='';context.diaryLine='';
 const off=build.runInNewContext(context);
 assert.doesNotMatch(off,/干饭|日记|qq_list_stickers/);
});
test('large camera JPEG gets a bounded preview, screenshots and unrecognized input pass through',async()=>{
 const require=createRequire(import.meta.url);
 const sharp=require('../stage/resources/harness/node_modules/sharp');
 const core=require('../stage/resources/qq-bridge/src/dafiyu-core.node');
 const rgb=Buffer.alloc(2400*1800*3);
 for(let i=0;i<rgb.length;i++)rgb[i]=(i*17+(i>>8))&255;
 const part=data=>({type:'image',mediaType:'image/jpeg',data:data.toString('base64')});
 const source=sharp(rgb,{raw:{width:2400,height:1800,channels:3}});
 const screen=part(await source.clone().jpeg({quality:96}).toBuffer());
 assert.equal(await cameraPreview(screen,core),screen);
 const photo=part(await source.clone().withExif({IFD0:{Model:'Fixture'}}).jpeg({quality:99}).toBuffer());
 const preview=await cameraPreview(photo,core);
 assert.ok(preview.data.length<photo.data.length);
 assert.deepEqual(core.imageDimensions(Buffer.from(preview.data,'base64')),{width:1920,height:1440});
 const tall=part(await source.clone().resize(1400,3000,{fit:'fill'}).withExif({IFD0:{Model:'Fixture'}}).jpeg({quality:95}).toBuffer());
 for(const p of [tall,part(Buffer.alloc(160000)),{...photo,mediaType:'image/png'},preview])
  assert.equal(await cameraPreview(p,core),p);
});
const id='private:42', token='local';
const image={type:'image',attachment:{attachmentId:'A'}};
const block=text=>({type:'text',text});
const msg=(seq=7)=>({plain:'[图片]',text:'[图片]',seq,media:[{kind:'image'}]});
function env(key=id){
 const st={lastWakeReason:'private',agentToken:token,unread:[msg()],lastUnreadSeq:7,wakeConfig:{lastWakeAt:1},modelSeenSeqs:new Set([7])};
 const ctx={state:{sessions:{[key]:'sid'}},pendingWakeKeys:new Set([key]),markReadCalledKeys:new Set(),
  wakeConfigUpdatedKeys:new Set(),socialV2:{paused:false,conversations:new Map([[key,st]])},cfg:{socialV2:{}},
  visibleToAgent:()=>true,redactKnownTokensOnly:t=>t,sessionAllowed:()=>true,v2ToolEnabled:()=>true,agentIncoming:m=>!m.isSelf,readThroughSeqV2:()=>7,
  acknowledgeMessagesV2(s,n){assert.equal(n,7);s.unread=s.unread.filter(m=>m.seq>n)},
  cancelReplyCheckV2(){ctx.cancelled=true},ensureWakeableV2(){},saveSocialV2State(){}};
 const watch=make.runInNewContext(ctx);
 const content=[block('保留原人格和记忆'),image];
 const packet={messages:[msg()],readThroughSeq:7,partial:false};
 function prepare(reason='private',space,view){
  const r=watch.prepare(key,st,reason,packet,space,content,view);
  watch.accepted(st,r);
  return r;
 }
 return {key,st,ctx,watch,prepare,content,packet};
}
test('private handoff is limited to a complete, visible and confirmed single reply',()=>{
 const {key,watch,ctx,prepare,content,st}=env();
 assert.ok(prepare());
 assert.ok(content[0].text.startsWith('【私聊单图】')&&content[0].text.includes('保留原人格和记忆'));
 assert.equal(watch.finish(key,st),false);
 watch.sent(key,st,token,true);
 assert.ok(watch.finish(key,st));
 assert.ok(ctx.cancelled&&ctx.markReadCalledKeys.has(key));
 assert.equal(st.unread.length,0);
 assert.equal(watch.finish(key,st),false);
 assert.deepEqual(st.wakeConfig,{lastWakeAt:1});
});
test('handoff never acknowledges a race, failed delivery, reset or permission change',()=>{
 for(const mutate of [
  ({st})=>st.unread.push(msg(8)),({st})=>st.lastUnreadSeq++,
  ({st})=>st.agentToken='changed',({st})=>st.modelSeenSeqs.clear(),
  ({st})=>st.unread[0].recalled=true,({st})=>st.unread[0].answeredBy='fast',
  ({ctx})=>ctx.pendingWakeKeys.clear(),({ctx})=>ctx.markReadCalledKeys.add(id),
  ({ctx})=>ctx.wakeConfigUpdatedKeys.add(id),({ctx})=>ctx.socialV2.paused=true,
  ({ctx})=>ctx.state.sessions[id]='new',({ctx})=>ctx.sessionAllowed=()=>false,
  ({ctx})=>ctx.v2ToolEnabled=()=>false,({st})=>st.wakeConfig.lastWakeAt++,
  ({ctx})=>ctx.socialV2.conversations.clear(),({ctx})=>ctx.cfg.socialV2.enabled=false,
  ({st})=>st.playTimer=1,({watch,st})=>watch.sent(id,st,token,false)
 ]){
  const f=env();f.prepare();f.watch.sent(id,f.st,token,true);mutate(f);
  assert.equal(f.watch.finish(id,f.st),false,String(mutate));
  assert.equal(f.st.unread[0].seq,7);
 }
 for(const [auth,ok] of [['bad',true],[token,false]]){
  const f=env();f.prepare();f.watch.sent(id,f.st,auth,ok);
  assert.equal(f.watch.finish(id,f.st),false);
 }
});
test('simple visual questions retain the image and caption, tool requests keep full tools',()=>{
 for(const text of ['你认识他吗？[图片]','[图片]这是什么','图里有什么？']){
  const f=env();f.st.unread[0].plain=text;f.content[0]=block(text);
  assert.ok(f.prepare());
  assert.ok(f.content[0].text.startsWith('【私聊单图】')&&f.content[0].text.includes(text));
  assert.equal(f.content[1],image);
 }
 for(const text of ['你认识他吗？帮我搜一下[图片]','照着这个画一张[图片]','[图片]查一下这是谁']){
  const f=env();f.st.unread[0].plain=text;
  assert.ok(f.prepare()&&f.content[0].text.startsWith('【私聊托管】'));
 }
 for(const change of [f=>f.content.pop(),f=>f.content.push(image),f=>f.st.unread[0].quote='引用']){
  const f=env();f.st.unread[0].plain='你认识他吗？[图片]';change(f);
  assert.ok(f.prepare()&&f.content[0].text.startsWith('【私聊托管】'));
 }
});
test('group, pending tasks, incomplete snapshots and requests to wait keep their original behavior',()=>{
 assert.equal(env('group:1').prepare(),null);
 for(const reason of ['play','timeout','proactiveCheck','qzoneFeed','retryInvalidJson'])assert.equal(env().prepare(reason),null);
 assert.equal(env().prepare('private',{text:'pending'}),null);
 const timed=env();timed.st.unread[0].plain='等我一下';assert.equal(timed.prepare(),null);
 const partial=env();partial.packet.partial=true;assert.equal(partial.prepare(),null);
 const caption=env();caption.st.unread[0].plain='画一张';
 assert.ok(caption.prepare()&&caption.content[0].text.startsWith('【私聊托管】'));
});
const user=(text,photo=false)=>({role:'user',source:{kind:'user'},content:[block(text),...(photo?[image]:[])]});
const runtime={role:'user',source:{kind:'runtime-context'},content:[block('clock')]};
const prefix='mcp__snowluma__';
const tools=['qq_get_prompt','qq_send_message','qq_draw','qq_list_stickers'].map(n=>({name:prefix+n}));
const photo=user('【私聊单图】',true);
const toolCall=(name,id)=>({role:'assistant',content:[{type:'tool-call',name:prefix+name,id}]});
test('admitted photo overlaps startup only with the same valid media and session',async()=>{
 const options={wakeReason:'private'};
 const f=env(),list=f.st.unread[0].media;
 let calls=0;
 f.ctx.resolveMediaList=async m=>{calls++;assert.equal(m[0],list[0]);return [image]};
 assert.equal(f.watch.beginPhoto(id,{wakeReason:'timeout'}),undefined);
 assert.equal(f.watch.beginPhoto(id,{...options,media:list}),undefined);
 const load=f.watch.beginPhoto(id,options);
 assert.equal(calls,1);
 assert.equal(await load([{kind:'image'}]),null);
 assert.equal((await load(list))[0],image);assert.equal(calls,1);
 for(const update of [v=>v.st.mediaEpoch=1,v=>v.st.agentToken='replaced',v=>v.st.unread[0].recalled=true,
    v=>v.ctx.socialV2.paused=true,v=>v.ctx.sessionAllowed=()=>false,v=>v.ctx.socialV2.conversations.delete(id)]){
  const v=env();v.ctx.resolveMediaList=async()=>[image];
  const pending=v.watch.beginPhoto(id,options)(v.st.unread[0].media);
  update(v);assert.equal(await pending,null);
 }
 f.ctx.resolveMediaList=async()=>{throw Error('offline')};
 assert.equal(await f.watch.beginPhoto(id,options)(list),null);
});
test('single photo keeps snapshot and context, never rewrites unrelated messages',()=>{
 const f=env();
 const view={full:'full base',compact:()=>'compact with persona'};
 f.content[0]=block('time and slang\nfull base\ncaption full base\ncurrent packet');
 assert.ok(f.prepare('private',null,view).photo);
 assert.ok(f.content[0].text.includes('time and slang\ncompact with persona\ncaption full base\ncurrent packet'));
 assert.equal(f.content[1],image);
 for(const setup of [v=>v.st.unread[0].media[0].subType='1',v=>v.st.unread[0].media[0].emojiId='1',
   v=>v.st.unread[0].hasForward=true,v=>v.st.unread[0].plain='帮我查一下这张图']){
  const v=env();setup(v);v.content[0]=block(view.full);
  assert.equal(v.prepare('private',null,view).photo,false);
  assert.ok(v.content[0].text.includes(view.full));
 }
});
test('private action menus intersect granted tools and expand on lookup',()=>{
 const full=['qq_get_prompt','qq_send_message','qq_set_signature','qq_post_qzone','qq_qzone_like','qq_send_sticker','qq_draw']
  .map(n=>({name:prefix+n})).concat({name:'mcp__web-search-safe__web_search'});
 for(const [scope,index] of Object.entries({signature:2,post:3,space:4,sticker:5,search:7})){
  const m=user('【私聊工具·'+scope+'】测试');
  assert.deepEqual(project([m],full).tools,[full[0],full[1],full[index]]);
  assert.deepEqual(project([m],full.slice(0,2)).tools,full.slice(0,2));
  assert.equal(project([m,toolCall('qq_get_prompt','1')],full).tools,full);
  assert.equal(project([m,{role:'tool',isError:true,content:[]}],full).tools,full);
 }
 assert.equal(project([user('【私聊工具·custom】')],full).tools,full);
});
test('picture tool list is bounded, authorized and restored on errors or lookups',()=>{
 const names=['qq_send_message','qq_get_prompt','qq_get_message_images','qq_memory_query','qq_list_stickers','qq_send_sticker','qq_wait_for_messages'];
 const full=[...names,'qq_draw','qq_set_wake_config','qq_send_private_message','qq_diary_write'].map(n=>({name:prefix+n}));
 assert.deepEqual(project([photo],full).tools,full.slice(0,7));
 for(const tail of [toolCall('qq_get_prompt','a'),toolCall('qq_list_stickers','b'),{role:'tool',isError:true,content:[]}]){
  assert.equal(project([photo,tail],full).tools,full);
 }
 const multi=user('【私聊单图】',true);multi.content.push(image);
 assert.equal(project([multi],full).tools,full);
});
test('photo history keeps the preceding image and real turns, protecting custom context',()=>{
 const call=toolCall('qq_get_message_images','pic');
 const result={role:'tool',toolCallId:'pic',isError:false,content:[block('消息 21'),image]};
 const historyWithQuery=[user('earlier'),call,result,photo,photo];
 const short=project(historyWithQuery,tools).messages;
 assert.equal(short[1],call);assert.equal(short[2].toolCallId,'pic');
 assert.equal(short[2].content[0].text,'消息 21');assert.equal(short[2].content[1].type,'text');
 assert.equal(short[3].content[1],image);assert.equal(short[4].content[1],image);
 assert.equal(project([user('earlier'),call,result,photo],tools).messages[2],result);
 assert.equal(result.content[1],image);
 const wake='【私聊单图】\n【会话令牌】stub\n【唤醒】private:42\n'+'rules'.repeat(400)+'\n\n【本次消息快照】\n';
 const packet={partial:false,unreadCount:1,messages:[{seq:1,text:'第一张照片'}],recent:[{text:'刚刚聊过的内容'}]};
 const prior=user(wake+JSON.stringify(packet),true);
 const history=[prior,toolCall('qq_send_message','a'),{role:'tool',toolCallId:'a',content:[block('sent')]},photo];
 const view=project(history,tools).messages;
 assert.ok(view[0].content[0].text.includes('第一张照片')&&view[0].content[0].text.includes('刚刚聊过的内容'));
 assert.equal(view[0].content[1],image);
 assert.ok(view[0].content[0].text.length<300&&prior.content[0].text.length>2000);
 for(const n of [1,2,3])assert.equal(view[n],history[n]);
 for(const tag of ['【人设已更新】','【私聊环境（操作者预设）】','【初始提示】']){
  const protectedView=user(wake.replace('stub',tag)+JSON.stringify(packet));
  assert.equal(project([protectedView,photo],tools).messages[0],protectedView);
 }
 const empty='【当前时间】time【会话令牌】stub【引导唤醒】你已接入 QQ 会话 private:42'+'rules'.repeat(100)+'\n\n【本次消息快照】\n';
 const intro=user(empty+JSON.stringify({...packet,unreadCount:0,messages:[]}));
 assert.ok(project([intro,photo],tools).messages[0].content[0].text.length<200);
 for(const entry of [user(empty+JSON.stringify(packet)),user(wake+'not-json'),user(wake+JSON.stringify({...packet,partial:true}))])
  assert.equal(project([entry,photo],tools).messages[0],entry);
});
test('photo tools are filtered from the existing set only and can be restored',()=>{
 const a=project([photo,runtime],tools);
 assert.equal(a.tools.length,3);assert.ok(a.tools.every(t=>tools.includes(t)));
 assert.equal(project([photo,runtime,toolCall('qq_get_prompt','1')],tools).tools,tools);
 for(const m of [user('hello'),user('【私聊单图】'),user('【私聊托管】',true)])assert.equal(project([m],tools).tools,tools);
 const limited=tools.slice(1);
 assert.equal(project([photo],limited).tools,limited);
});
test('preserve current input, persona revisions, tool IDs and the original history',()=>{
 const sys={role:'system',content:[block('persona')]};
 const past=i=>user('【会话令牌】fixture 【唤醒】private:42\n'+'上下文'.repeat(300)+'\n\n【本次消息快照】\n'+JSON.stringify({partial:false,messages:[{seq:i,text:'消息'+i}]})+'\n尾注',true);
 const updated=past(2);updated.content[0].text='【人设已更新】'+updated.content[0].text;
 const detail={role:'tool',toolCallId:'a',content:[block('x'.repeat(2400))]};
 const history=[sys,past(1),runtime,toolCall('qq_list_stickers','a'),detail,updated,past(3),past(4),photo,runtime];
 const snapshot=JSON.stringify(history);
 const view=project(history,tools).messages;
 assert.equal(JSON.stringify(history),snapshot);
 assert.ok(view[1].content[0].text.includes('消息1')&&view[1].content.length===1);
 assert.ok(view[4].toolCallId==='a'&&view[4].content[0].text.length<100);
 for(const i of [0,2,3,5,7,8,9])assert.equal(view[i],history[i]);
 assert.equal(project([...history,user('群聊')],tools).messages[1],history[1]);
 console.log('synthetic JSON characters',snapshot.length,'->',JSON.stringify(view).length);
});
test('only an explicit, clean singleton tool result ends the turn',()=>{
 const call={id:'a',name:prefix+'qq_wait_for_messages'};
 const value={ok:true,localObservation:true,arrived:false,newMessages:[],unreadCount:0};
 const batch={additionalContexts:[],results:[{callId:'a',result:{isError:false,content:[block(JSON.stringify(value))]}}]};
 assert.equal(localObservation([call],batch),true);
 assert.equal(localObservation([call,call],batch),false);
 assert.equal(localObservation([{...call,id:'other'}],batch),false);
 assert.equal(localObservation([call],{...batch,additionalContexts:['new']}),false);
 for(const change of [{arrived:true},{newMessages:[1]},{unreadCount:1},{ok:false},{localObservation:false}]){
  batch.results[0].result.content=[block(JSON.stringify({...value,...change}))];
  assert.equal(localObservation([call],batch),false);
 }
});
test('finishReply is local, optional and requires confirmed full delivery',()=>{
 const send={name:prefix+'qq_send_message',parameters:{type:'object',properties:{messages:{type:'array'}}}};
 const request=project([photo,runtime],[send,tools[0]]);
 assert.ok(request.tools[0].parameters.properties.finishReply);
 assert.equal(send.parameters.properties.finishReply,undefined);
 const original={key:id,messages:['a','b'],replyToMessageId:'1234567890123456789'};
 const call={id:'b',name:send.name,arguments:JSON.stringify({...original,finishReply:true})};
 const calls=[call],out=dispatchCalls(request,calls);
 assert.deepEqual(JSON.parse(out[0].arguments),original);
 assert.equal(JSON.parse(call.arguments).finishReply,true);
 assert.deepEqual(JSON.parse(executionArguments(call)),original);
 assert.equal(executionArguments({...call}),call.arguments);
 const off=Object.freeze({...call,arguments:JSON.stringify({...original,finishReply:false})});
 dispatchCalls(request,[off]);
 assert.deepEqual(JSON.parse(executionArguments(off)),original);
 assert.equal(JSON.parse(off.arguments).finishReply,false);
 const batch=(change={})=>({results:[{callId:'b',result:{isError:false,content:[block(JSON.stringify({
  ok:true,sent:2,failed:0,localReady:true,...change}))]}}],additionalContexts:[]});
 assert.ok(localObservation(calls,batch(),out));
 for(const change of [{failed:1},{ok:false},{localReady:false},{sent:0}]){
  assert.equal(localObservation(calls,batch(change),out),false);
 }
 assert.equal(localObservation(calls,batch(),calls),false);
 for(const sent of [1.25,Number.MAX_SAFE_INTEGER+1,'1',null]){
  assert.equal(localObservation(calls,batch({sent}),out),false);
 }
 assert.equal(localObservation([{...call}],batch(),out),false);
 for(const raw of ['{',JSON.stringify(original),JSON.stringify({...original,finishReply:false})]){
  const other=[{...call,arguments:raw}];
  assert.equal(localObservation(other,batch(),dispatchCalls(request,other)),false);
 }
 assert.equal(dispatchCalls({tools:[send]},calls),calls);
});

test('bootstrap retains the first prompt, closes only after confirmed delivery',()=>{
 const f=env();f.st.lastWakeReason='bootstrap';
 assert.ok(f.prepare('bootstrap'));
 assert.match(f.content[0].text,/首次引导/);
 assert.equal(f.watch.finish(id,f.st),false);
 assert.equal(f.watch.sent(id,f.st,token,true),true);
 assert.equal(f.watch.finish(id,f.st),true);
 assert.equal(f.watch.finish(id,f.st),false);
});
test('wait and wake share completed private turns without marking or replying twice',()=>{
 const f=env(),{st,watch,ctx}=f;
 ctx.cfg.socialV2.context={wakeRecentLimit:2};
 const t=Date.now();
 st.recentMessages=[
  {isSelf:true,text:'你想选哪个？',time:t-500},
  {seq:4,plain:'考虑甲或乙',answeredBy:'fast',time:t-400},
  {isSelf:true,plain:'给谁用？',fastReplySeqs:[4],time:t-300},
  {seq:5,plain:'我自己用',answeredBy:'fast',time:t-200},
  {isSelf:true,plain:'知道啦',fastReplySeqs:[5],time:t-100},
  {seq:7,plain:'[表情:偷笑]',time:t}];
 const bg=(k=id,auth=token,ms=st.unread)=>watch.background(k,st,ms,auth);
 const before=JSON.stringify(st);
 assert.deepEqual(Array.from(bg().turns,m=>m.speaker+m.text),['我你想选哪个？','对方考虑甲或乙','我给谁用？','对方我自己用','我知道啦']);
 assert.equal(bg('group:42'),undefined);
 assert.equal(bg(id,'stale'),undefined);
 assert.equal(bg(id,token,[]),undefined);
 assert.equal(bg(id,token,[{seq:4}]),undefined);
 assert.ok(f.prepare());
 assert.match(f.content[0].text,/我自己用/);
 assert.equal(JSON.stringify(st),before);
 ctx.selfUserId='44';
 st.dialogWork={key:id,account:'other'};
 assert.equal(bg(),undefined);delete st.dialogWork;
 assert.match(code,/handledContext:privateWatch.background/);
 ctx.v2ToolEnabled=k=>k!=='getRecent';assert.equal(bg(),undefined);
 ctx.v2ToolEnabled=()=>true;ctx.cfg.socialV2.context={inlineWakeMessages:false};
 assert.equal(bg(),undefined);
 ctx.cfg.socialV2.context={};st.recentMessages[3].recalled=true;
 assert.doesNotMatch(JSON.stringify(bg()),/我自己用|知道啦/);
 st.recentMessages[1].time=t-910000;
 assert.equal(bg(),undefined);
});
test('one named QQ face keeps accompanying text and never flattens actual media or commands',()=>{
 const face={type:'face',data:{id:354}},text=t=>({type:'text',data:{text:t}});
 const input={media:[{kind:'face',faceId:'354'}]};
 const render=(message,inbound=input,plain='真的假的[表情:/尊嘟假嘟]')=>conversationalFace({message},inbound,{},plain,{});
 assert.equal(render([text('真的假的'),face]),'真的假的（QQ表情：尊嘟假嘟）');
 assert.equal(render([face,text('真的假的')],input,'[表情:/尊嘟假嘟]真的假的'),'（QQ表情：尊嘟假嘟）真的假的');
 assert.equal(render([text('/命令'),face]),'');
 assert.equal(render([text('真的假的'),face],{...input,quote:true}),'');
 assert.equal(render([text('真的假的'),face,{type:'image'}]),'');
 assert.equal(render([text('真的假的'),face],input,'真的假的[表情#354]'),'');
 assert.equal(render([text('真的假的'),face],{media:[{kind:'face',faceId:'20'}]}),'');
});
test('a real private QQ face can follow a reply, never an image, quote, unknown face or market sticker',()=>{
 const msg={media:[{kind:'face',faceId:'20'}]};
 const st={recentMessages:[{isSelf:true,time:Date.now()}]};
 const seg={type:'face',data:{id:20}};
 const face=(m=msg,event=[seg],session=st)=>conversationalFace({message:event},m,session,'[表情:偷笑]',{'20':'偷笑'});
 assert.equal(face(),'发了QQ表情（偷笑）');
 assert.equal(face({...msg,quote:true}),'');
 assert.equal(face(msg,[seg,seg]),'');
 assert.equal(face(msg,[{...seg,type:'mface'}]),'');
 assert.equal(face({media:[{kind:'image'}]}),'');
 assert.equal(face(msg,[seg],{}),'发了QQ表情（偷笑）');
 const idle={recentMessages:[{isSelf:true,time:Date.now()-1268000}]};
 assert.equal(conversationalFace({message:[{type:'face',data:{id:354}}]},
   {media:[{kind:'face',faceId:'354'}]},idle,'[表情:/尊嘟假嘟]',{}),'发了QQ表情（尊嘟假嘟）');
 assert.equal(face(msg,[seg],{playTimer:1}),'');
 assert.match(code,/!core.lowSignalTurn\(text\)/);
 assert.equal(conversationalFace({message:[seg]},msg,st,'[表情#20]',{}),'');
 assert.equal(conversationalFace({message:[seg]},msg,st,'[表情:/尊嘟假嘟]',{}),'发了QQ表情（尊嘟假嘟）');
});

test('a confirmed concurrent fast reply does not start a separate wake reminder',()=>{
 function answered(){
  const f=env();f.prepare();
  f.st.lastUnreadSeq=8;
  f.ctx.readThroughSeqV2=()=>f.st.lastUnreadSeq;
  f.st.recentMessages=[f.st.unread[0],{seq:8,answeredBy:'fast'},{isSelf:true,fastReplySeqs:[8]}];
  return f;
 }
 const f=answered();
 assert.equal(f.watch.sent(id,f.st,token,true),true);
 assert.ok(f.watch.finish(id,f.st));
 assert.equal(f.st.unread.length,0);
 assert.equal(f.ctx.cancelled,true);
 assert.equal(f.watch.finish(id,f.st),false);
 for(const change of [
  ({st})=>st.recentMessages.pop(),
  ({st})=>st.recentMessages[1].recalled=true,
  ({st})=>st.recentMessages[2].recalled=true,
  ({st})=>st.recentMessages[2].isSelf=false,
  ({st})=>st.recentMessages[1].answeredBy='pending',
  ({st})=>st.recentMessages[2].fastReplySeqs=[9],
  ({st})=>st.lastUnreadSeq++,
  ({st})=>st.unread.push(msg(9)),
  ({ctx})=>ctx.readThroughSeqV2=()=>7
 ]){
  const x=answered();
  assert.ok(x.watch.sent(id,x.st,token,true));
  change(x);
  assert.equal(x.watch.finish(id,x.st),false,String(change));
  assert.equal(x.st.unread[0].seq,7);
 }
});
test('diary reminders expose only authorized diary tools and preserve the menu through receipts',()=>{
 const allow=['qq_get_prompt','qq_send_message','qq_diary_context','qq_diary_write','qq_set_signature','qq_post_qzone']
   .map(n=>({name:prefix+n,parameters:{type:'object',properties:{}}}));
 const m=user('【私聊工具·diary】测试');
 const visible=project([m],allow).tools;
 assert.deepEqual(visible.map(t=>t.name).sort(),allow.slice(0,4).map(t=>t.name).sort());
 assert.deepEqual(project([m,toolCall('qq_diary_context','A'),{role:'tool',toolCallId:'A',isError:false,content:[block('ok')]}],allow).tools,visible);
 assert.ok(!project([m],allow.filter(t=>!t.name.endsWith('diary_write'))).tools.some(t=>t.name.endsWith('diary_write')));
});
test('same tool schema through signature and post receipts, expand on lookup or failure',()=>{
 const granted=['qq_get_prompt','qq_send_message','qq_set_signature','qq_post_qzone','qq_qzone_feeds','qq_draw']
  .map(n=>({name:prefix+n,parameters:{type:'object',properties:{}}}));
 for(const [topic,action] of [['signature','qq_set_signature'],['post','qq_post_qzone']]){
  const m=user('【私聊工具·'+topic+'】测试');
  const items=[m,toolCall(action,'A'),{role:'tool',toolCallId:'A',isError:false,content:[block('ok')]}];
  const first=project([m],granted);
  const second=project(items,granted);
  assert.deepEqual(first.tools,second.tools);
  assert.equal(second.tools.some(t=>t.name===prefix+'qq_draw'),false);
  assert.deepEqual(second.messages,items);
  assert.ok(project([...items,toolCall('qq_get_prompt','B')],granted).tools.length===granted.length);
  items[2].isError=true;
  assert.equal(project(items,granted).tools.length,granted.length);
 }
});
test('animated sticker alone keeps image, collection and lookup, captioned tasks keep full tools',()=>{
 const f=env(),m=f.st.unread[0];
 m.plain=m.text='[表情包:动画表情]';m.media[0].subType=1;
 f.prepare();
 assert.match(f.content[0].text,/^【私聊表情】/);
 const input={...user(''),content:f.content};
 const granted=[...tools,{name:prefix+'qq_collect_sticker'}];
 const small=project([input],granted);
 assert.equal(small.messages[0].content[1],image);
 assert.ok(small.tools.includes(granted.at(-1))&&!small.tools.includes(granted[2]));
 assert.equal(project([input,toolCall('qq_get_prompt','B')],granted).tools,granted);
 const g=env();g.st.unread[0].plain='画一下[表情包:动画表情]';g.prepare();
 assert.match(g.content[0].text,/^【私聊托管】/);
});
test('compact old private context stays identical across scopes and preserves actual conversation',()=>{
 const pkt={partial:false,messages:[{seq:1,text:'先聊这个'}],recent:[{text:'已经回复'}]};
 const old=user('【私聊工具·signature】【会话令牌】token【唤醒】private:42'+'陈旧引导'.repeat(500)+'\n\n【本次消息快照】\n'+JSON.stringify(pkt));
 const current=user('【私聊工具·post】这一轮的完整人格记忆');
 const history=[old,user('【私聊托管】'),current];
 const short=project(history,tools).messages;
 assert.ok(short[0].content[0].text.length<200);
 assert.match(short[0].content[0].text,/先聊这个.*已经回复/);
 assert.equal(short[2],current);
 assert.deepEqual(short[0],project([...history,photo],tools).messages[0]);
 assert.ok(old.content[0].text.length>2000);
});
test('common tool definitions keep a stable prefix across launches and private scopes',()=>{
 const granted=['qq_set_signature','qq_wait_for_messages','qq_draw','qq_post_qzone','qq_get_prompt','qq_send_message']
  .map(n=>({name:prefix+n,parameters:{type:'object',properties:{}}}));
 const before=JSON.stringify(granted);
 const sign=project([user('【私聊工具·signature】')],granted);
 const post=project([user('【私聊工具·post】')],[...granted].reverse());
 const full=project([user('【私聊托管】')],granted);
 assert.deepEqual(sign.tools.slice(0,3),post.tools.slice(0,3));
 assert.deepEqual(sign.tools.slice(0,3),full.tools.slice(0,3));
 assert.deepEqual(full.tools.map(t=>t.name).sort(),granted.map(t=>t.name).sort());
 assert.ok(!sign.tools.some(t=>t.name===prefix+'qq_post_qzone'));
 assert.ok(!post.tools.some(t=>t.name===prefix+'qq_set_signature'));
 assert.equal(JSON.stringify(granted),before);
});

test('visual questions stay on the same recent private image, never across gaps, recalls or permissions',()=>{
 const core=createRequire(import.meta.url)('../stage/resources/qq-bridge/src/dafiyu-core.node');
 const base={seq:6,userId:'42',messageId:'123',time:Date.now()-30000,media:[{kind:'image',subType:0}],hasMedia:true};
 const ask='我看不懂她在说什么🥹';
 const second='能给我讲一下从第七条往后的吗？';
 const turn={seq:7,userId:'42',time:Date.now(),text:ask,plain:ask};
 const f=env();
 f.ctx.core=core;
 f.st.recentMessages=[base,{isSelf:true,text:'我看过了'},turn];
 f.st.unread=[turn];f.packet.messages=[turn]; f.content.splice(1);
 assert.ok(f.prepare());
 assert.match(f.content[0].text,/^【私聊读图追问】.*ID 123/);
 const action=(text,rows)=>core.photoReference(text,rows,Date.now());
 assert.equal(action(second,[base,turn]),6);
 assert.equal(action('第八题呢',[base,turn,{...turn,seq:8,text:second}]),6);
 for(const text of ['她说晚安','谢谢','翻译软件哪个好','你在干嘛','第七题我会了','我先走了','别翻译了','🐟'])
  assert.ok(!action(text,[base]),text);
 for(const row of [{recalled:true},{hasForward:true},{time:Date.now()-610000},{time:Date.now()+30000},
                    {media:[{kind:'image',subType:1}]},{media:[{kind:'face'}]},{media:[...base.media,...base.media]}])
  assert.ok(!action(ask,[{...base,...row}]));
 for(const row of [{seq:8},{recalled:true},{text:'换个话题'},{hasMedia:true}])
  assert.ok(!action(second,[base,{...turn,...row}]));
 const ref=()=>f.watch.priorPhoto(id,f.st,turn,ask);
 assert.equal(ref(),'123');
 for(const override of [{userId:'43'},{messageId:'not-number'},{recalled:true},{seq:5}]){
  f.st.recentMessages[0]={...base,...override};
  assert.ok(!ref());
 }
 f.st.recentMessages[0]=base;
 f.ctx.v2ToolEnabled=k=>k!=='getImages';
 assert.ok(!ref());
 f.ctx.v2ToolEnabled=()=>true;
 f.ctx.selfUserId='88';f.st.dialogWork={account:'77',key:id};
 assert.ok(!ref());
});
test('single photo translation keeps source resolution and reuses the same authorized menu',()=>{
 const f=env();f.st.unread[0].plain='你给我翻译一下[图片]';
 const watch=f.prepare();
 assert.ok(watch.photo&&!watch.preview);
 const managed=user(f.content[0].text,true);
 assert.deepEqual(project([managed],tools).tools,project([user('【私聊读图追问】')],tools).tools);
 assert.ok(!project([managed],tools).tools.includes(tools[2]));
});
test('identical content IDs suppress only the older copy, follow-up chain keeps one visible picture',()=>{
 const makePhoto=(letter,seq)=>{
  const m=user('【私聊单图】\n【会话令牌】stub\n【唤醒】private:42\n'+'旧提示'.repeat(160)+'\n\n【本次消息快照】\n'+
    JSON.stringify({partial:false,messages:[{seq,text:'图片'+seq}]}));
  m.content.push({type:'image',attachment:{attachmentId:'sha256:'+letter.repeat(64)}});
  return m;
 };
 const first=makePhoto('a',1),duplicate=makePhoto('a',2);
 const snap=JSON.stringify(first);
 const view=project([first,duplicate],tools).messages;
 assert.equal(view[0].content.length,1);
 assert.match(view[0].content[0].text,/图片1/);
 assert.equal(view[1],duplicate);
 const intro=makePhoto('a',1);
 intro.content[0].text+='\\n【初始提示】保留角色';
 intro.content.splice(1,0,block('首图说明'));
 const protectedView=project([intro,duplicate],tools).messages;
 assert.deepEqual(protectedView[0].content,intro.content.slice(0,2));
 assert.equal(protectedView[1],duplicate);
 assert.equal(intro.content.length,3);
 assert.equal(project([first,makePhoto('b',2)],tools).messages[0].content[1],first.content[1]);
 const f=user('【私聊读图追问】'),again=user('【私聊读图追问】下一题');
 const once=project([first,f],tools),twice=project([first,f,again],tools);
 assert.deepEqual(once.messages[0],twice.messages[0]);
 assert.equal(twice.messages[0].content[1],first.content[1]);
 assert.equal(JSON.stringify(first),snap);
});

test('scoped wake prompt keeps identity and permission context, skips unrelated catalogs',()=>{
 const i=code.indexOf('    if(photoView)photoView.task='),j=code.indexOf('    if(photoView)photoView.compact=',i);
 assert.ok(i>0&&j>i);
 const fields='roleLine roleRefreshLine identityLine tokenLine initialPromptLine dedupeLine antiAiLine replyLine statusLine wakeLine participationLine preSleepLine'.split(' ');
 const env={...Object.fromEntries(fields.map(k=>[k,'['+k+']'])),photoView:{},diaryLine:'diary policy'};
 new Script(code.slice(i,j)).runInNewContext(env);
 for(const scope of ['diary','signature','post']){
  const prompt=env.photoView.task(scope);
  for(const name of fields)assert(prompt.includes('['+name+']'));
  assert.equal(prompt.includes(env.diaryLine),scope==='diary');
  assert.match(prompt,/qq_get_prompt/);
 }
});
test('short authorized private wake starts one local host during batching, never sends early',()=>{
 const i=code.indexOf('  function scheduleWakeV2('),j=code.indexOf('  function replayPendingWakeReasonsV2(',i);
 assert.ok(i>0&&j>i);
 const st={unread:[{plain:'测试'}],wakeConfig:{batchWindowMs:2000}};
 let opens=0,sends=0;
 const env={socialV2:{conversations:new Map([[id,st]])},selfUserId:'22',cfg:{},maybeRotateSessionV2(){},sessionAllowed:()=>true,getSocialV2State:()=>st,
  log(){},isConversationBusyV2:()=>false,cancelReplyCheckV2(){},boundedTimerDelay:n=>n,
  dshReady:false,__dfBridge:{async openHarness(){opens++}},setTimeout:()=>({unref(){}}),
  sendWakePromptV2:async()=>{sends++},wakePriorityV2:()=>1};
 const wake=new Script(code.slice(i,j)+'\nscheduleWakeV2;').runInNewContext(env);
 env.socialV2.paused=true;wake(id,'private');env.socialV2.paused=false;
 env.sessionAllowed=()=>false;wake(id,'private');env.sessionAllowed=()=>true;
 assert.equal(opens,0);
 wake(id,'private');wake(id,'private');
 assert.equal(opens,1);assert.equal(sends,0);
 st.pendingWakeTimer=null;
 wake(id,'bootstrap');
 assert.equal(opens,2);
 const timers=[];
 env.setTimeout=(fn,ms)=>{const t={fn,ms};timers.push(t);return t};
 env.clearTimeout=t=>{t.cancelled=true};
 st.wakeConfig.batchWindowMs=16000;
 const schedule=()=>{st.pendingWakeTimer=null;wake(id,'private');return timers.at(-1)};
 const old=schedule();
 assert.equal(old.ms,13800);assert.equal(opens,2);
 const next=schedule();
 assert.ok(old.cancelled);old.fn();assert.equal(opens,2);
 st.unread[0].recalled=true;next.fn();assert.equal(opens,2);
 st.unread[0].recalled=false;
 const switched=schedule();env.selfUserId='77';switched.fn();assert.equal(opens,2);
 const paused=schedule();env.socialV2.paused=true;paused.fn();assert.equal(opens,2);
 env.socialV2.paused=false;
 const live=schedule();live.fn();assert.equal(opens,3);assert.equal(sends,0);
});
