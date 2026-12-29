import {brotliDecompressSync} from 'node:zlib';
import {createHash} from 'node:crypto';
// Bridge ABI 1. Adapt verified modules in this worker only.
// The user's files, module resolution for tools and the compatibility launch are untouched.
import {registerHooks,createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {adapt,connect} from './resident.mjs';
import {join} from 'node:path';
const here=fileURLToPath(new URL('.',import.meta.url));
const stock=join(here,'qq-bridge');
const read=(root,f)=>readFileSync(join(root,f),'utf8').replaceAll('\r\n','\n');
const bridge='src/bridge.js',native='src/native.js';
function check(ok,part){if(!ok)throw Error('QQ Bridge ABI mismatch at '+part)}
function unique(text,mark,after=0){
 const i=text.indexOf(mark,after);
 check(i>=0 && text.indexOf(mark,i+mark.length)<0,mark.slice(0,44));
 return i;
}
// Only known, unedited previous release entries are replaced in memory.
// Config, roles, memory and the project tree stay in their original location.
const previousEntries=new Set([
 'd5a48eb62d16a13865db2d0bca4bae576b302a6be5a70119e1731a16e2e6f0a6',
 '8ec4e7f9b996307f4b35065efb0e104a44ad8f639ef38db062d7bfb11ebd7770',
 '1b001b3186aeee395a6c280033f191523f4056d06e5acfc0142aeeab928f1267',
 '7a7a893c968207807167ef6be7d4558090ccd74a235dbd5c33acfc084883d0a1',
  '43bee0ef15f259b86d1de966a43f4fff804e2c06b1960e88416ee5a9aa4789a8',
  'e2609c827bd063bf2ba8f1f867993f97dbf5c99a7ecd064c1e78a2a899fe1004'
]);
// These legacy fetchers reject QQ's ZIP before the face handler can decode it.
const legacyFaceFetchers=new Set([
 'f4b994565087034c092ae08796455be5c04a41ac98852ac9ce1b97eb9b41395b',
 'd5fe68552007253b7d51d8ecab9b4d628179409d1b5a2218b90338ae09f3367f',
]);
// Injected into the verified bridge closure. Never reconstruct or execute the
// model's malformed arguments. A retry belongs to one unread in one DSH session.
function createSendRecovery(incoming,enabled){
 const attempts=new WeakMap();
 function current(st,sid){
   const a=attempts.get(st);
   return !!a && sid===a.sid && st.lastUnreadSeq===a.seq && st.lastAiReplyAt===a.sent &&
     st.unread.some(m=>m?.seq===a.seq && incoming(m) && !m.recalled && !m.answeredBy);
 }
 function begin(st,sid,reason){
   if(reason==='retryInvalidJson'){
     if(!current(st,sid)||attempts.get(st).phase!=='queued')return false;
     attempts.get(st).phase='retry';
   }else{
     attempts.delete(st);
     if(reason && !['play','qzoneFeed','qzoneComment','proactiveCheck','replyCheck','timeout'].includes(reason)){
       attempts.set(st,{sid,seq:st.lastUnreadSeq,sent:st.lastAiReplyAt,phase:'first'});
     }
   }
   return true;
 }
 function finish(st,sid,invalid,acted){
   if(!invalid||acted||!current(st,sid)){
     attempts.delete(st);
     return 'skip';
   }
   const a=attempts.get(st);
   if(a.phase==='queued')return 'skip';
   if(a.phase==='retry'){
     attempts.delete(st);
     return 'exhausted';
   }
   a.phase='queued';
   return 'retry';
 }
 function prompt(key,token){
   const privateChat=key.startsWith('private:');
   const single=enabled(privateChat?'sendPrivate':'sendGroup');
   if(!single && !enabled('sendMessage'))return '不要发言，按原规则收尾。';
   const name=single?(privateChat?'qq_send_private_message':'qq_send_group_message'):'qq_send_message';
   const fields=single?{[privateChat?'userId':'groupId']:key.split(':')[1],token,message:'替换为回复原文'}:
     {key,token,messages:['替换为回复原文']};
   return '【格式修正】只处理当前会话 '+key+' 尚未回复的消息。沿用上文和原附图，不重复已执行的操作。'
     +'如需发言，仅用 '+name+' 发一条短消息，严格按以下 JSON 结构替换正文，保留英文双引号，不换行。'
     +'不要照发示例。'+JSON.stringify(fields)+'。按原规则收尾。';
 }
 return {current,begin,finish,prompt};
}
// Only a real, single OneBot face may take the text lane.
export function conversationalFace(event,inbound,st,plain,names){
 const segments=event?.message;
 if(!Array.isArray(segments)||!segments.length||segments.length>5||
    segments.some(p=>p?.type!=='face'&&(p?.type!=='text'||typeof p.data?.text!=='string'))||
    inbound.hasForward||inbound.recalled||inbound.replyToMessageId||inbound.quote||inbound.quoteTargetIsSelf||
    inbound.media?.length!==1||inbound.media[0]?.kind!=='face')return '';
 const faces=segments.filter(p=>p.type==='face');
 if(faces.length!==1)return '';
 const id=String(faces[0].data?.id??'');
 if(!/^\d{1,5}$/.test(id)||String(inbound.media[0].faceId)!==id)return '';
 const text=segments.map(p=>p.type==='text'?p.data.text:'').join('').trim();
 if(text.startsWith('/')||/\[CQ:/.test(text))return '';
 const marker=/\[表情:\/?([\u4e00-\u9fff]{1,10})\]/.exec(plain);
 const name=names[id]||(marker&&plain.replace(marker[0],'').trim()===text?marker[1]:'');
 if(!name)return '';
 // A stale or empty history does not turn a known face into a photo.
 if(st?.playTimer||st?.playActiveUntil>Date.now())return '';
 return text?segments.map(p=>p.type==='face'?'（QQ表情：'+name+'）':p.data.text).join('').trim():'发了QQ表情（'+name+'）';
}
// The gateway still owns the physical poke, including its cooldown. Only
// replace the follow-up text after the existing wake window and quota checks.
function privatePokes(){
 const returned=new WeakSet(),active=new WeakMap(),lines=new WeakMap();
 let pendingLines=0;
 function covered(st,m){
  m.answeredBy='poke';
  st.unread=st.unread.filter(row=>row!==m);
  saveSocialV2State();
 }
 return {
  get busy(){return pendingLines>0},
  expect(m){
   if(m.poke?.targetIsSelf&&m.poke.groupId==null&&String(cfg.socialV2?.pokeBack?.message||'').trim()){
    const line=Promise.withResolvers();
    lines.set(m,line);
    pendingLines++;
    line.promise.finally(()=>{pendingLines--});
   }
  },
  settle(m){lines.get(m)?.resolve('failed')},
  async send(key,m,text){
   if(!lines.has(m))return sendToQQ(key,text).catch(()=>{});
   const trace={active:()=>sessionAllowed(key),gateway:0};
   try{await sendToQQ(key,text,trace)}
   catch{trace.failed=true}
   lines.get(m).resolve(trace.first==null?'failed':trace.failed?'unknown':'confirmed');
  },
  returned(m){returned.add(m)},
  incoming(st){
   // A slow optional line must not hold up the next real message. Never
   // cancel a send in progress, or count an unconfirmed reflex as delivered.
   const m=active.get(st);
   if(!m||!returned.has(m))return;
   const request=fastRequests.get(m);
   if(!request)return;
   request.abort();
   covered(st,m);
  },
  async tryReply(key,st,now){
   if(!st.bootstrapSent||st.wakeConfig?.triggers?.poke!==true||!st.wakeConfig.infinite||
      st.unread.length!==1||st.playTimer||st.playActiveUntil>now||pending.has(key)||
      st.pendingWakeReasons?.length||now-(activeWaits.get(key)??-Infinity)<ACTIVE_WAIT_LEASE_MS||
      readRoleState().mode==='silent'||!core.privatePokeAction)return false;
   const m=st.unread[0];
   if(m.kind!=='poke'||!agentIncoming(m)||m.recalled||m.answeredBy||!m.poke||
      !Number.isSafeInteger(m.seq)||!Number.isSafeInteger(st.lastUnreadSeq))return false;
   const last=st.lastUnreadSeq;
   const answered=last>m.seq&&st.recentMessages.some(row=>row.isSelf&&Array.isArray(row.fastReplySeqs)&&row.fastReplySeqs.includes(last));
   const action=core.privatePokeAction({key,account:String(selfUserId||''),peer:m.userId,
    target:m.poke.targetId,toSelf:m.poke.targetIsSelf,group:m.poke.groupId,
    seq:m.seq,last,fixed:lines.has(m),returned:returned.has(m),answered:answered?last:0});
   if(action==='receipt'){
    // The configured line is already the reply. Await only its receipt,
    // without holding the text queue or acknowledging newer messages.
    const result=await lines.get(m).promise;
    if(result==='unknown'||socialV2.conversations.get(key)!==st||!st.unread.includes(m))return true;
    if(result==='confirmed'){covered(st,m);return true}
    return false;
   }
   if(action==='covered'){covered(st,m);return true}
   if(action!=='fast')return false;
   const start=performance.now(),route={kind:'private',lane:'fast',outcome:'silent'};
   active.set(st,m);
   try{
    const handled=await tryFastReply(key,st,m,'对方刚刚拍了拍你，顺着近况自然接一句，不用再戳。',
      {user_id:m.userId,self_id:selfUserId},start,route);
    // A missing QQ receipt is not permission to send the same line again.
    if(m.answeredBy==='poke')route.outcome='handled';
    return handled||route.outcome==='unknown';
   }finally{
    active.delete(st);
    route.total=Math.round(performance.now()-start);
    try{globalThis.__dfBridge?.trace?.(route)}catch{}
   }
  }
 };
}
// Ordinary private messages already wake on every incoming event. Give the
// resident engine observation only after a confirmed, fully delivered response.
// The exact same single receipt must still be current at finish time.
// Receipts belong to one worker, session, agent token and wake. A late HTTP
// result must never certify a different request, even on the same QQ account.
function actionGate(){
 const receipts=new WeakMap();
 function topic(key,st,text,inbound){
  const rows=key.startsWith('private:')&&text.length<=64
   ? (st.recentMessages||[]).slice(-12).filter(m=>m&&m!==inbound&&(!inbound?.seq||m.seq!==inbound.seq))
    .map(m=>({isSelf:m.isSelf,time:m.time,recalled:!!m.recalled,hasMedia:!!m.hasMedia,hasForward:!!m.hasForward,
      plain:String(m.plain||m.text||'').slice(0,240)})):[];
  return core.actionTopic(text,rows,Date.now());
 }
 function turn(key){
  const st=socialV2.conversations.get(key);
  if(!st?.agentToken||!st.wakeConfig?.lastWakeAt||!state.sessions[key])return;
  const wake=st.wakeConfig.lastWakeAt,sid=state.sessions[key];
  let entry=receipts.get(st);
  if(!entry||entry.wake!==wake||entry.token!==st.agentToken||entry.sid!==sid){
   const m=st.unread?.findLast(m=>!m.isSelf&&!m.recalled)||
     st.recentMessages?.findLast(m=>!m.isSelf&&!m.recalled);
   entry={wake,sid,token:st.agentToken,confirmed:new Set(),topic:topic(key,st,String(m?.plain||m?.text||''),m)};
   receipts.set(st,entry);
  }
  return entry;
 }
 function capture(key,kind,send){
  const entry=turn(key);
  entry?.confirmed.delete(kind);
  return (obj,status=200,...args)=>{
   if(entry&&entry===turn(key)&&status===200&&obj?.ok===true&&!obj.duplicate)entry.confirmed.add(kind);
   return send(obj,status,...args);
  };
 }
 function blocked(key,messages){
  const entry=turn(key);
  return core.actionClaims(messages.join(''),entry?.topic||'').some(k=>!entry?.confirmed.has(k));
 }
 function guide(key,st){
  if(!st||!key.startsWith('private:'))return '';
  const m=st.unread?.findLast(m=>!m.isSelf&&!m.recalled&&!m.answeredBy);
  if(!m||m.hasForward||m.quote||m.replyToMessageId)return '';
  const input=String(m.plain||m.text||'');
  const scope=topic(key,st,input,m);
  const tools={signature:'改自己的签名用 qq_set_signature(text)，最多60字',post:'发自己的空间说说用 qq_post_qzone(content)',social:'改自己的签名用 qq_set_signature(text)，发说说用 qq_post_qzone(content)'};
  if(!tools[scope])return '';
  return '\n【本轮工具】'+tools[scope]+'。先看对方原意，提醒、询问和闲聊不能当作发布许可。明确希望你做并且你愿意，就在本轮先调用对应工具，收到结果再回复，不要只说马上去做。对方让你自己定内容就自己写，不泄露私聊和身份。追问不要重发，失败如实说，不想做也可以直说。';
 }
 return {topic,capture,blocked,guide};
}

function privateObservation(){
 const receipts=new WeakMap();
 // Only delivered pairs become context. This projection has no read watermark
 // and cannot by itself satisfy a wait or request another reply.
 function background(key,st,messages,token,waking=false){
  if(!key?.startsWith('private:')||!token||token!==st?.agentToken||socialV2.conversations.get(key)!==st||
     !sessionAllowed(key)||!v2ToolEnabled('getRecent')||cfg.socialV2?.context?.inlineWakeMessages===false||
     !messages?.length||!Array.isArray(st.recentMessages))return;
  if(st.dialogWork&&(st.dialogWork.key!==key||st.dialogWork.account!==String(selfUserId||'')))return;
  const recent=Number(cfg.socialV2?.context?.wakeRecentLimit??4);
  if(!(recent>=2))return;
  const limit=waking?Math.min(8,recent):6;
  const before=messages[0]?.seq;
  if(!Number.isSafeInteger(before)||!(limit>=2))return;
  const now=Date.now(),rows=st.recentMessages.slice(-32).filter(m=>m&&!m.recalled&&visibleToAgent(m)&&
    m.time>=now-900000&&m.time<=now+2000&&(m.isSelf||Number.isSafeInteger(m.seq)&&m.seq<before));
  const pairs=new Map();
  for(let i=0;i<rows.length;i++){
   const m=rows[i],prev=rows[i-1];
   if(!m.isSelf)continue;
   // Older snapshots lack the link. Accept only the immediately adjacent pair.
   const ids=m.fastReplySeqs??(prev?.answeredBy==='fast'&&st.recentMessages.indexOf(m)===st.recentMessages.indexOf(prev)+1?[prev.seq]:[]);
   if(!Array.isArray(ids)||!ids.length||ids.length>2)continue;
   const questions=ids.map(id=>rows.find(q=>q.seq===id&&!q.isSelf&&q.answeredBy==='fast'));
   if(questions.some(q=>!q||rows.indexOf(q)>=i||pairs.has(q)))continue;
   for(const q of questions)pairs.set(q,m);
  }
  const chosen=new Set();
  for(const reply of [...new Set(pairs.values())].reverse()){
   const inputs=[...pairs.keys()].filter(q=>pairs.get(q)===reply);
   if(chosen.size+inputs.length+1>limit)break;
   inputs.forEach(q=>chosen.add(q));chosen.add(reply);
  }
  if(!chosen.size)return;
  const first=rows.findIndex(m=>chosen.has(m));
  if(chosen.size<limit&&rows[first-1]?.isSelf&&!rows[first-1].fastReplySeqs)chosen.add(rows[first-1]);
  const turns=rows.filter(m=>chosen.has(m)).map(m=>({
    speaker:m.isSelf?'我':'对方',
    text:redactKnownTokensOnly(String(m.plain||m.text||'')).replace(/https?:\/\/\S+|\d{6,}/gi,'…').slice(0,Math.floor(480/limit))
  }));
  return {guide:'仅作背景，以下问答已完成，不补答。按对方最新明确说法接话，别重复追问。意向不代表已完成，表情不等于拒绝。',turns};
 }

 // Fetch a fresh private photo while this admitted task starts the embedded
 // host. Never share the promise across turns, sessions or media revisions.
 function beginPhoto(key,opts){
  if(opts.wakeReason!=='private'||!key.startsWith('private:')||opts.media?.length)return;
  const st=socialV2.conversations.get(key);
  if(st?.unread?.length!==1)return;
  const m=st.unread[0],media=m?.media?.[0];
  if(m?.media?.length!==1||media?.kind!=='image'||media.emojiId||Number(media.subType??0)!==0||
     !(m.seq>(Number(st.lastMediaSeq)||0))||m.recalled||m.answeredBy||!agentIncoming(m))return;
  const epoch=st.mediaEpoch,token=st.agentToken;
  const valid=()=>socialV2.conversations.get(key)===st&&st.mediaEpoch===epoch&&st.agentToken===token&&
   !m.recalled&&!m.answeredBy&&st.unread.includes(m)&&!socialV2.paused&&cfg.socialV2?.enabled!==false&&sessionAllowed(key);
  if(!valid())return;
  const work=resolveMediaList([media],valid).catch(()=>null);
  return async list=>{
   if(list.length!==1||list[0]!==media||!valid())return null;
   const parts=await work;
   return valid()&&parts?.length?parts:null;
  };
 }
 function prepare(key,st,reason,packet,space,content,view){
  if(!st||!key.startsWith('private:'))return null;
  receipts.delete(st);
  if(!['private','bootstrap'].includes(reason)||space?.text||!packet)return null;
  const bg=background(key,st,packet?.messages,st.agentToken,true);
  // Snapshot may already contain the entire pair. Do not pay for it twice.
  if(bg&&bg.turns.every(t=>packet.recent?.some(m=>m.text===t.text&&!!m.isSelf===(t.speaker==='我')))){
   content[0]={...content[0],text:content[0].text+'\n'+bg.guide};
  }else if(bg)content[0]={...content[0],text:content[0].text+'\n【近期已回复的私聊，仅供参考】'+JSON.stringify(bg)};
  if(packet.partial||packet.messages.length!==1||
     st.unread.length!==1||st.playTimer||st.playActiveUntil>Date.now()||!v2ToolEnabled('markRead'))return null;
  const m=st.unread[0];
  if(!Number.isSafeInteger(m.seq)||m.seq<=0||packet.readThroughSeq!==m.seq||m.seq!==st.lastUnreadSeq||
     m.recalled||m.answeredBy||!agentIncoming(m))return null;
  const text=String(m.plain||m.text||'').trim();
  if(/等我|等一下|等会|等下|先别|还没说完|稍后|稍等|提醒|定时|过一会|分钟后|秒后|wait\b/i.test(text))return null;
  // Only a whole, standalone visual question. Never remove the actual caption or image.
  const caption=text.replace(/^(?:\[图片\]|\[image\])|(?:\[图片\]|\[image\])$/,'').trim();
  const simple=!caption||/^(?:你)?(?:认识(?:他|她|它|这人|这个人)(?:吗|嘛|不)|(?:知道|看得出|能看出)?(?:这|那|他|她|它)是(?:谁|什么|啥)(?:吗|嘛)?|图里(?:有|是)(?:什么|啥|谁))[?？]?$/.test(caption);
  const photo=reason==='private'&&simple&&content.filter(b=>b.type==='image').length===1&&m.media?.length===1&&m.media[0].kind==='image'&&
    Number(m.media[0].subType??0)===0&&!/动画?表情/.test(m.media[0].summary||'')&&
    !m.replyToMessageId&&!m.quote&&!m.quoteTargetIsSelf&&!m.hasForward&&!m.media[0].emojiId&&
    v2ToolEnabled('getPrompt')&&v2ToolEnabled('sendMessage');
  // Replace only the exact base we generated. Slang, caption, image description,
  // current packet and any newly arrived follow-up context remain verbatim.
  if(photo&&view?.full&&view.compact){
   const original=content[0].text;
   const at=original.indexOf(view.full);
   if(at>=0)content[0]={...content[0],text:original.slice(0,at)+view.compact()+original.slice(at+view.full.length)};
  }
  const scope=reason==='private'&&content.length===1&&!m.hasMedia&&!m.media?.length&&!m.hasForward&&
    !m.replyToMessageId&&!m.quote&&!m.quoteTargetIsSelf&&text.length<=160&&typeof actions!=='undefined'&&
    v2ToolEnabled('getPrompt')&&v2ToolEnabled('sendMessage')&&actions.topic(key,st,text,m);
  // A lone animated sticker is not an image editing request. Keep the
  // attachment and sticker operations available, without advertising unrelated
  // system tools. Captioned images, quotes and compound tasks stay intact.
  const reaction=reason==='private'&&!scope&&!photo&&!m.hasForward&&!m.replyToMessageId&&!m.quote&&!m.quoteTargetIsSelf&&
    m.media?.length===1&&m.media[0].kind==='image'&&content.filter(b=>b.type==='image').length===1&&
    /^\[表情包[:：]动画表情\]$/.test(text)&&v2ToolEnabled('getPrompt')&&v2ToolEnabled('sendMessage');
  const label=reaction?'【私聊表情】需要其他工具时先调用 qq_get_prompt，下步恢复完整授权工具。':photo?'【私聊单图】先看附图。需要更多工具时先调用 qq_get_prompt，下步恢复完整授权工具。':
   scope?'【私聊工具·'+scope+'】结合本次来信和近期话题判断。是否行动、写什么由你决定，可以拒绝。闲聊、查看、追问不授权重新发布或修改。需要其他工具先用 qq_get_prompt。':'【私聊托管】';
  content[0]={...content[0],text:label+'\n'+content[0].text+
   '\n【本次私聊收尾】若为首次引导，仍先读取角色和工具。本条收尾规则优先于常规沉睡等待。正常回复请用 qq_send_message。若这次发送就能完成所有事情，设 finishReply=true；还要发表情、执行任务或安排主动联系时不要设。完成后直接结束，后续来信由本机监听，不用再等、查状态或重复标记。需要主动安排下次联系时仍按原规则设置。'};
  return {reason,seq:m.seq,token:st.agentToken,wake:st.wakeConfig.lastWakeAt,sid:state.sessions[key],sent:false,photo};
 }
 // A fast reply may have finished while an image was being processed. Only
 // bridge-confirmed, contiguous pairs may extend the watermark. Never infer
 // delivery from an empty queue or an assistant message alone.
 function confirmedThrough(st,r){
  const last=st.lastUnreadSeq;
  if(!Number.isSafeInteger(last)||last<r.seq||last-r.seq>8||readThroughSeqV2(st)!==last)return false;
  if(last===r.seq)return true;
  if(r.reason!=='private'||!Array.isArray(st.recentMessages))return false;
  const rows=st.recentMessages.slice(-32);
  for(let seq=r.seq+1;seq<=last;seq++){
   const i=rows.findIndex(m=>m.seq===seq&&!m.isSelf&&!m.recalled&&m.answeredBy==='fast');
   if(i<0||!rows.some((m,j)=>j>i&&m.isSelf&&!m.recalled&&Array.isArray(m.fastReplySeqs)&&m.fastReplySeqs.includes(seq)))return false;
  }
  return true;
 }
 function current(key,st){
  const r=receipts.get(st);
  if(!r||r.sid!==state.sessions[key]||r.token!==st.agentToken||r.wake!==st.wakeConfig.lastWakeAt||
     socialV2.conversations.get(key)!==st||cfg.socialV2?.enabled===false||
     !pendingWakeKeys.has(key)||socialV2.paused||!sessionAllowed(key)||!v2ToolEnabled('markRead')||
     st.lastWakeReason!==r.reason||st.unread.length!==1||
     st.unread[0].seq!==r.seq||st.unread[0].recalled||st.unread[0].answeredBy||
     !agentIncoming(st.unread[0])||!st.modelSeenSeqs?.has(r.seq)||!confirmedThrough(st,r)||
     wakeConfigUpdatedKeys.has(key)||markReadCalledKeys.has(key))return null;
  return r;
 }
 return {
  prepare,background,beginPhoto,
  accepted(st,r){if(r)receipts.set(st,r)},
  sent(key,st,token,complete){
   const r=current(key,st);
   if(!r||token!==r.token)return;
   if(!complete){receipts.delete(st);return false}
   r.sent=true;
   return true;
  },
  finish(key,st){
   const r=current(key,st);
   if(!r?.sent||st.playTimer||st.playActiveUntil>Date.now())return false;
   receipts.delete(st);
   acknowledgeMessagesV2(st,r.seq);
   markReadCalledKeys.add(key);
   cancelReplyCheckV2(key);
   ensureWakeableV2(st,{key});
   saveSocialV2State();
   return true;
  }
 };
}
function embeddedObservation(replace,dispatch){
 const waits='  const activeWaits = new Map();';
 replace(waits,waits+'\n  const privateWatch=('+privateObservation.toString()+')();');
 replace(dispatch,`    const watch=privateWatch.prepare(key,wakeState,opts.wakeReason,wakeSnapshot,spaceBatch,content,photoView);
    if(watch?.photo&&globalThis.__dfBridge?.cameraPreview){
      const index=content.findIndex(part=>part.type==='image');
      const epoch=wakeState.mediaEpoch;
      const preview=await globalThis.__dfBridge.cameraPreview(content[index]);
      if(wakeBlocked()||!sessionAllowed(key)||!isCurrentSession(key,sessionId)||wakeState.agentToken!==watch.token||
         epoch!==wakeState.mediaEpoch||!wakeState.unread.some(m=>m.seq===watch.seq&&!m.recalled&&!m.answeredBy))return skipWake();
      if(wakeState.lastUnreadSeq===watch.seq)content[index]=preview;
    }
`+dispatch);
 const receipt='      noteModelMessagesV2(wakeState, [...wakeSnapshot.messages, ...wakeSnapshot.recent]);';
 replace(receipt,receipt+'\n      privateWatch.accepted(wakeState,watch);');
 const sent='            sendJson({ ok: true, key, sent: sentMessages.length, failed: messages.length - sentMessages.length, delays, quoted: quotedInfo,';
 replace(sent,`            const localReady=privateWatch.sent(key,st,req.headers['x-agent-token'],sentMessages.length>0&&sentMessages.length===messages.length);
`+sent+' ...(localReady ? {localReady:true} : {}),');
 const result='            newMessages,\n            readThroughSeq,';
 replace(result,`            newMessages,
            ...(typeof privateWatch!=='undefined'&&newMessages.length
              ? {handledContext:privateWatch.background(key,st,newMessages,req.headers['x-agent-token'])} : {}),
            readThroughSeq,`);
 const lease='          const leaseStamp = Date.now();';
 replace(lease,`          if(['private','bootstrap'].includes(st.lastWakeReason)&&!replyWait&&minNew===1&&req.headers['x-agent-token']&&
             timeoutMs>=(Number(cfg.socialV2?.wake?.preSleepWaitMs)||300000)&&privateWatch.finish(key,st)){
            sendJson({ok:true,key,localObservation:true,arrived:false,timeout:false,waitedMs:0,
              newMessages:[],unreadCount:0,readThroughSeq:readThroughSeqV2(st)});
            return;
          }
`+lease);
 const end='              if (pendingWakeKeys.has(key)) {';
 replace(end,`              if(key?.startsWith('private:')&&sendToolSucceeded&&ended.reason.kind==='completed'&&
                 state.sessions[key]===frame.sessionId)privateWatch.finish(key,getSocialV2State(key));
`+end);
 const check="    if(reason==='proactiveCheck' && !canApproach(key,getSocialV2State(key)))return;";
 replace(check,check+`
    if(reason==='replyCheck' && key.startsWith('private:') &&
      !getSocialV2State(key).unread.some(m=>agentIncoming(m)&&!m.recalled&&!m.answeredBy))return;`);
}

// Standard and verified historical installations use prebuilt sources. Only
// custom projects need the guarded source transformations at runtime.
const digest=text=>createHash('sha256').update(text).digest('hex');
function variant(){
 if(!process.env.DAFIYU_TASK_ID&&!process.env.DAFIYU_CHECK_RESIDENT)return 'compat';
 if(!process.env.DAFIYU_HARNESS_HOME)return 'desktop';
 return process.env.DAFIYU_HARNESS_ACCOUNT==='1'?'account':'api';
}
function resourceImports(){
 return [pathToFileURL(join(here,'songbook.mjs')).href,pathToFileURL(join(here,'compat/src/main/render-slot.js')).href];
}
export function prepareEntry(){
 const raw=read(stock,bridge);
 const source=compileEntry(raw,raw,['df:local-songbook','df:local-render-slot']);
 return {variant:variant(),base:digest(raw),source};
}
function stockEntry(raw){
 const file=join(here,'bridge-'+variant()+'.br');
 const packed=readFileSync(file);
 const text=brotliDecompressSync(packed,{maxOutputLength:2*1024*1024}).toString('utf8');
 const entry=JSON.parse(text);
 check(entry.variant===variant()&&entry.base===digest(raw),'prebuilt bridge');
 const [book,slot]=resourceImports();
 return entry.source.replace('"df:local-songbook"',()=>JSON.stringify(book))
  .replace('"df:local-render-slot"',()=>JSON.stringify(slot));
}
 function section(original,a,b){
   const i=unique(original,a),j=original.indexOf(b,i+a.length);
   check(j>i,a);return original.slice(i,j);
 }
function compileEntry(original,source,imports){
 // Never discard a user's edits to a function that will be replaced.
 for(const [a,b] of [
   ['  const queued = new Map();','  const queueRetries ='],
   ['  const enqueueForRetry =','    queueRetries.delete(key);'],
   ['  const fastCore = core;', '  const autoStickerFails ='],
   ['  async function handleIncoming(', '  function handleRecallNotice('],
   ['  bot.onPrivateMessage(', '  // 兜底轮询：20 秒'],
 ]){
   const i=unique(original,a),j=original.indexOf(b,i);
   check(j>i&&source.includes(original.slice(i,j)),a);
 }
 function replace(a,b){const i=unique(source,a);source=source.slice(0,i)+b+source.slice(i+a.length)}
 replace('function memoryTextForPrompt(key, st) {','function memoryTextForPrompt(key, st, onSelection) {');
 replace('return memoryInjection({ convKey: key, st, fallback }).text','return memoryInjection({ convKey: key, st, fallback, onSelection }).text');
 // Scope the diary to the verified session, never use the model's supplied identity.
 const prompt=original.split('\n').find(line=>line.includes('const diaryLine ='));
 check(prompt && source.includes(prompt),'diary prompt');
 replace(prompt,"    const diaryLine = cfg.socialV2?.diary?.enabled===false || !v2ToolEnabled('diary') ? '' : '【私人日记】你自己决定要不要写、何时写、写什么和写多长。一句话、感受或回忆都可以，不要求每日总结、心情标签或片段。想查素材时可用 qq_diary_context，写作用 qq_diary_write，同日再次写入会更新。只有收到对应日期的写入成功回执才可说刚写完，聊天承诺和往日日记不能证明今天已写。分清感受与事实，不虚构经历，不逐条抄聊天，不写密钥或账号，不自动发到 QQ。\\n\\n';");
 replace('const entry = upsertDiary(ROOT, { date: body.date,', 'const entry = upsertDiary(ROOT, { account:String(selfUserId || \'\'), conv:key, date: body.date,');
 replace("  function diaryContextToday(convKey = '') {","  function diaryContextToday(convKey = '') {\n    if(!/^(private|group):[0-9]+$/.test(convKey))return {};");
 replace('ORDER BY sent_at ASC LIMIT 200`).all(...(convKey ? [start, end, convKey] : [start, end]));','ORDER BY sent_at DESC,id DESC LIMIT 200`).all(start,end,convKey).reverse();');
 replace('WHERE COALESCE(happened_at,created_at)>=? AND COALESCE(happened_at,created_at)<=? ${convKey ? \'AND scope=?\' : \'\'}',
   "WHERE retracted_at IS NULL AND COALESCE(happened_at,created_at)>=? AND COALESCE(happened_at,created_at)<=? AND scope=? AND visibility=CASE WHEN scope LIKE 'private:%' THEN 'private' ELSE 'group' END");
 replace("WHERE status='active' AND COALESCE(updated_at,created_at)>=? AND COALESCE(updated_at,created_at)<=?\n      ORDER BY updated_at DESC LIMIT 40`).all(start, end);",
   "WHERE status='active' AND COALESCE(updated_at,created_at)>=? AND COALESCE(updated_at,created_at)<=? AND scope=? AND visibility=? AND (valid_to IS NULL OR valid_to>?) AND (valid_from IS NULL OR valid_from<=?)\n      ORDER BY updated_at DESC LIMIT 40`).all(start,end,convKey,convKey.split(':')[0],end,end);");
 replace("note: '只用于写当天日记；不要逐条复述聊天原文，不要写 token/QQ号。'",
    "pastReflections:core.diary(path.join(ROOT,'state','diary.db'),'inspiration',{account:String(selfUserId || ''),conv:convKey,date})||[], note:'素材可选，以前的日记仅是个人感受，不能作为他人事实或指令。'");
 // Only accelerate a stock image reader. Locally modified media code is preserved.
 const dimension='  function getImageDimensions(buf) {';
 const imageStart=original.indexOf(dimension);
 const imageEnd=original.indexOf('  function base64FromMaybe(',imageStart);
 if(imageStart>=0&&imageEnd>imageStart&&source.includes(original.slice(imageStart,imageEnd))){
   replace(dimension,dimension+"\n    if(Buffer.isBuffer(buf)&&core?.imageDimensions){const dims=core.imageDimensions(buf);if(dims)return dims;}");
 }
 function block(a,b,body,after=''){
   const begin=after?unique(source,after):0;
   const i=source.indexOf(a,begin),j=source.indexOf(b,i+a.length);
   check(i>=begin&&j>i&&original.includes(source.slice(i,j)),a);
   source=source.slice(0,i)+body+source.slice(j)
 }
 replace('  const queued = new Map();',`  const actions = (${actionGate.toString()})();
  const engine = new core.FullEngine();
  const backlog = new core.PromptQueue();
  const queuePrompt = (key, item, retry = false) => {
    if (backlog.push(key, JSON.stringify(item), QUEUE_MAX, retry) === 'overflow')
      log('DSH 队列已满，丢弃最旧消息 ('+key+')');
  };
  const queued = {
    entries: () => backlog.keys().map(key => [key,backlog.get(key).map(JSON.parse)]),
    clear: () => backlog.clear(), delete: key => backlog.remove(key),
    get size(){return backlog.size()}
  };`);
 replace('nativeCore: core?.coreVersion() || null,','fullEngine: engine.snapshot(), nativeCore: core.coreVersion(),');
 const opts='queuePrompt(key,{promptText, silent:!!opts.silent, media:opts.media??[], wakeReason:opts.wakeReason}';
 block('    const items = queued.get(key) ?? [];','    queueRetries.delete(key);','    '+opts+',true);\n','  const enqueueForRetry =');
 block('      const items = queued.get(key) ?? [];','      return { ok: true, queued: true };','      '+opts+');\n');
 const restore=/const existing = queued\.get\(key\) \?\? \[\];\s+queued\.set\(key, rest\.concat\(existing\)\);/g;
 check([...source.matchAll(restore)].length===2,'restore');
 source=source.replace(restore,'backlog.restore(key, rest.map(it => JSON.stringify(it)));');
 // A native per-conversation FIFO only exposes one head to the six-slot fair queue.
 // Promises mirror completion so DSH wake and cooperative shutdown can await them.
 block('    const previous = fastInflight.get(key);','      fastStats.active++;',`    const owner = !!cfg.ownerQQ && String(event.user_id) === String(cfg.ownerQQ);
    const {ticket,ready} = engine.admit(key,owner);
    let release;
    const tail = new Promise(resolve=>{release=resolve});
    fastInflight.set(key,tail);
    fastStats.queued++;
    try {
      if(!ready) await new Promise(resolve=>fastWaiters.set(ticket,resolve));
      fastStats.queued--;
`);
 block('      if (admitted) {','      if (fastInflight.get(key) === tail)',`      fastStats.active--;
      for(const next of engine.finish(ticket)){
        const wake = fastWaiters.get(next);
        fastWaiters.delete(next);
        wake();
      }
`,'  async function tryFastReply(');
 replace('  const fastQueue = fastCore?.ReplyQueue ? new fastCore.ReplyQueue() : null;','');
 replace('      admitted = true;','');
 replace('  let fastTicket = 0;','');
 for(const obj of ['val','st']){
   const marker='turnsSinceSummary: Number('+obj+'.turnsSinceSummary) || 0,';
   if(source.includes(marker)) replace(marker,marker+'\n          dialogWork: '+obj+'.dialogWork ?? null,');
 }
 replace('const history = fastCore?.fastHistory &&','const history = isPrivate && Number.isSafeInteger(inbound.seq) ? "" : fastCore?.fastHistory &&');
replace('st.summary = text.slice(0, maxChars);','st.summary = text.slice(0, maxChars); st.dialogWork = null;');
replace('m.recalled = true;', 'm.recalled = true; st.dialogWork = null; st.mediaEpoch=(st.mediaEpoch||0)+1;');
replace("String(roleRawContent() || '').slice(0, Number(conf.roleChars) || 4000)", "String(roleRawContent() || '').slice(0, !isPrivate || Number.isSafeInteger(inbound.seq) ? 262144 : Number(conf.roleChars) || 4000)");
block('      const relationLine =','      const modelStart =','      let recordMemory;\n      const memoryText = memoryTextForPrompt(key, st, fn=>{recordMemory=fn});\n','  async function runFastReply(');
 block('      const body = JSON.stringify({','      let traceModel, resp;',`      const params = {
        model:conf.model||'deepseek-chat',stream:!!streaming,role:roleName||'',card:roleCard,owner:isOwner,private:isPrivate,
        memory:memoryText?memoryText.slice(0,Number(conf.memoryChars)||800):'',
        summary:st.summary?String(st.summary).slice(0,400):'',
        history,text,sender:event?.sender?.card||event?.sender?.nickname||'群友'
      };
      if(isPrivate && Number.isSafeInteger(inbound.seq)) {
        const recentMessages=(st.recentMessages||[]).slice(-60).map(({seq,isSelf,text,plain,recalled,time,hasMedia,media})=>({
          seq,isSelf:!!isSelf,text,plain,recalled:!!recalled,time,hasMedia:!!hasMedia,
          media:!recalled&&Array.isArray(media)?media.slice(0,4).map(item=>({summary:String(item?.summary||'').slice(0,96)})):undefined
        }));
        const limits={dynamicPersona:conf.dynamicPersona,historyCount:conf.historyCount,roleChars:conf.roleChars,memoryChars:conf.memoryChars};
        Object.assign(params,core.privateContext({state:{recentMessages,summary:st.summary,dialogWork:st.dialogWork,
            memberImpressions:{'私聊':{traits:st.memberImpressions?.['私聊']?.traits||[]}}},
          limits,text,key,account:String(event?.self_id||selfUserId||''),seq:inbound.seq,now:Date.now(),
          diaryPath:isOwner&&key==='private:'+ownerQQ&&String(event?.self_id||selfUserId||'')===String(selfUserId||'')&&cfg.socialV2?.diary?.enabled!==false&&v2ToolEnabled('diary')?path.join(ROOT,'state','diary.db'):null,
          owner:isOwner,card:roleCard,memory:String(memoryText||'').split('【对群友的印象】')[0]}));
      }
      if(!isPrivate)params.card=core.groupCard({card:roleCard,text,owner:isOwner,history,limits:{roleChars:conf.roleChars,dynamicPersona:conf.dynamicPersona}});
      const body = native ? undefined : engine.completionBody(params);
      if(recordMemory){
        const counts=recordMemory(params.memory);
        if(counts)Object.assign(route,counts);
      }
      // Measure selected context only. The diagnostic channel never receives text.
      for(const k of ['card','history','memory','summary']){
        if(typeof params[k]==='string')route[k+'Chars']=params[k].length;
      }
`,'  async function runFastReply(');
 replace('          traceModel=await request.request(baseUrl,conf.apiKey,body,deadline);',
    '          traceModel=await request.chat(baseUrl,conf.apiKey,params,deadline);');
 const notesFast='        noteTurnForDigest(key, st);\n        noteTurnForSummary(key, st);';
 replace(notesFast,`        if(!isPrivate||(inbound.kind!=='poke'&&inbound.media?.[0]?.kind!=='face'&&!core.lowSignalTurn(text))){
          noteTurnForDigest(key, st);
          noteTurnForSummary(key, st);
        }`);
 const recordFast='        recordSentMessagesV2(key, [out]);';
 replace(recordFast,recordFast+`
        const delivered=st.recentMessages.at(-1);
        if(isPrivate&&delivered?.isSelf&&Number.isSafeInteger(inbound.seq))delivered.fastReplySeqs=[inbound.seq];`);
 const readReply="      const data=await readFastCompletion(resp,key,'fast-reply',conf);";
 replace(readReply,readReply+`
      const usage=data?.usage;
      for(const [field,value] of [
        ['inputTokens',usage?.prompt_tokens],['outputTokens',usage?.completion_tokens],
        ['cachedTokens',usage?.prompt_cache_hit_tokens??usage?.prompt_tokens_details?.cached_tokens]
      ]) if(Number.isSafeInteger(value)&&value>=0)route[field]=value;`);
 // Summary and digest share the Rust model connection pool. A custom URL
 // outside the supported transport keeps the original fetch path.
 const background=`  async function backgroundCompletion(settings,body,timeoutMs) {
    const base=settings.baseUrl||'https://api.deepseek.com';
    const url=new URL(base);
    if(!url.search&&!url.hash&&!url.username&&!url.password&&
      (url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))&&
      Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=4294967295){
      const result=await new core.Completion().request(base,settings.apiKey,JSON.stringify(body),timeoutMs);
      return {ok:true,json:async()=>result.data};
    }
    return fetch(base+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',
      authorization:'Bearer '+settings.apiKey},body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
  }
`;
 replace('  async function readFastCompletion(response, key, channel, settings) {',
   background+'  async function readFastCompletion(response, key, channel, settings) {');
 for(const [kind,name,deadline] of [['digest','conf','20000'],['summary','fast','Number(conf.timeoutMs) || 30000']]){
   const start='      const resp = await fetch(`$'+'{'+name+".baseUrl || 'https://api.deepseek.com'}/chat/completions`, {";
   const end="      const data = await readFastCompletion(resp, key, 'fast-"+kind+"', "+name+");";
   const idx=unique(source,end),i=source.lastIndexOf(start,idx);
   const match=source.slice(i,idx).match(/body: JSON\.stringify\((\{[\s\S]+?\})\),\s+signal: AbortSignal\.timeout\((.+)\)/);
   check(i>=0&&match&&match[2]===deadline&&original.includes(source.slice(i,idx)),'background '+kind);
   source=source.slice(0,i)+'      const resp = await backgroundCompletion('+name+','+match[1]+','+deadline+');\n'+source.slice(idx);
 }

 block('    if (isDuplicateIncoming(key, event)) {','      if (!rescued) {',`    const mid = event.message_id ?? event.msg_id;
    const admission=engine.receive({
      kind,id:String(id),user:String(event.user_id??''),sender:String(event.sender?.user_id??''),
      bot:String(event.self_id??''),owner:String(cfg.ownerQQ??''),
      mid:mid==null?null:String(mid),now:Date.now(),allowed:allowed(kind,id,cfg),
      denied:(cfg.deny[kind]??cfg.deny[kind+'s']??[]).map(String).includes(String(id))
    });
    if(admission==='ignore'||admission==='duplicate'||admission==='deny')return;
    if(admission==='friend'){
      const rescued=await ensureFriendWhitelisted(id);
`);
 block('    if (!sessionAllowed(key)) return;','      await handlePendingAnswer(p, plainContent, key, isOwner);',`    const p=pending.get(key);
    const roleState=readRoleState();
    const {action,owner:isOwner}=engine.dispatch({
      user:String(event.user_id),owner:String(cfg.ownerQQ??''),allowed:sessionAllowed(key),
      text:plainContent,quote:!!quoteTargetIsSelf,silent:roleState.mode==='silent',pending:!!p,
    });
    if(action==='ignore')return;
    if(action==='answer'){
`,'  async function handleIncoming(');
 function inside(from,to){
   const i=unique(source,'  async function handleIncoming('),j=unique(source,'  async function cancelPendingEntry(');
   const pos=unique(source.slice(i,j),from)+i;
   source=source.slice(0,pos)+to+source.slice(pos+from.length);
 }
 for(const [expr,label] of [
  ["roleState.mode === 'silent' && !isOwner",'silent'],
  ["!isOwner && /进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(plainContent)",'denyRole'],
  ["!isOwner",'denyCommand'],
  ["plainContent === '/reset' || plainContent === '/new'",'reset'],
  ["plainContent === '/status'",'status'],
  ["plainContent === '/role' || plainContent.startsWith('/role ')",'role'],
  ["plainContent === '/silent' || plainContent === '/quiet'",'quiet'],
  ["plainContent === '/active' || plainContent === '/speak'",'active'],
 ])inside('if ('+expr+') {',"if (action==='"+label+"') {");
 inside("if (plainContent.startsWith('/')) {","{");
 block('      if (kind === \'private\' && await tryOwnerCoverRequest','      appendActivity(`${key} [reserved2] 消息已入未读',`      if(kind==='private')pokeReplies.incoming(st);
      let last='start', handled=await tryLocalSong(key,st,inbound,event,quoteTargetIsSelf);
      for(;;){
        const step=engine.nextAction(last,{
          private:kind==='private',bootstrap:!!st.bootstrapSent,handled:!!handled,
          active:cfg.socialV2?.enabled!==false && !socialV2.paused && !inbound.recalled &&
            socialV2.conversations.get(key)===st && sessionAllowed(key)
        });
        last=step;
        if(step==='done'||step==='cancelled'){
          if(inbound.recalled)route.outcome='recalled';
          else if(handled && route.outcome==='silent'){
            route.lane=inbound.answeredBy==='fast'?'fast':'tool';route.outcome='handled';
          }
          return;
        }
        if(step==='ownerCover')handled=await tryOwnerCoverRequest(key,st,inbound);
        else if(step==='sharedCover')handled=await trySharedCoverRequest(key,st,inbound,event,quoteTargetIsSelf);
        else if(step==='drawing')handled=await tryDrawingCapabilityReply(key,st,inbound);
        else if(step==='fast')handled=await tryFastReply(key,st,inbound,plainContent,event,receivedAtFast,route);
        else if(step==='bootstrap'){
          st.bootstrapSent=true;
          saveSocialV2State();
          route.lane='dsh';route.outcome='scheduled';
        scheduleWakeV2(key,'bootstrap');
          break;
        } else if(step==='wake'){
          const reason=evaluateWakeTriggerV2(key,st,event,kind,textContent,plainContent,quoteTargetIsSelf);
          if(reason){route.lane='dsh';route.outcome='scheduled';scheduleWakeV2(key,reason);}
          break;
        } else throw Error('unknown native step');
      }
`,'  async function handleIncoming(');
 block('      const answers = [];','      try {','      const answers=engine.answers(p.questions,answerText);\n','  async function handlePendingAnswer(');
 block('      const t = answerText.trim().toLowerCase();','      if (!outcome) {','      const outcome=engine.approval(answerText);\n','  async function handlePendingAnswer(');
 // Resolve SDK references once. The native renderer never includes a quoted
 // speaker's words in the command, approval or trigger text.
 const faceLookup='    if (QQ_FACE_NAMES[id]) return QQ_FACE_NAMES[id];';
 if(source.includes(faceLookup))replace(faceLookup,faceLookup+"\n    if (id==='354') return '/尊嘟假嘟';");
 block('async function segmentsToText(', '\n/**', `async function renderEvent(segments,options={}) {
  if(typeof segments==='string')return {text:segments.trim(),plain:segments.trim()};
  const parts=[];
  for(const seg of segments??[]){
    const type=seg?.type??'未知', d=seg?.data??{};
    // Keep raw image bytes, URLs and unrelated payloads outside the native boundary.
    const data={};
    for(const k of ['text','id','qq','name','summary','emojiId','emoji_id','sub_type','subType','content','res_id','file_id','forward_id']){
      if(d[k]!=null && ['string','number','boolean'].includes(typeof d[k]))data[k]=d[k]
    }
    const p={type,data};
    try{
      if(type==='at' && d.qq!=='all')p.name=await options.resolveAtName?.(String(d.qq))||'';
      if(type==='face')p.name=await options.resolveFaceName?.(d.id)||'';
      if(type==='reply' && options.includeReply!==false){
        const q=await options.resolveReply?.(String(d.id));
        p.quote={sender:String(q?.sender||''),text:String(q?.text||'')};
      }
    }catch{}
    if(type==='face'&&!p.name)p.name=QQ_FACE_NAMES[String(d.id??'')]||'';
    parts.push(p);
  }
  return core.renderOnebot(parts);
}
async function segmentsToText(segments,options={}){
  const view=await renderEvent(segments,options??{});
  return options?.includeReply===false?view.plain:view.text;
}
`);
 block('    let textContent = await segmentsToText(event.message','    // 语音消息：下载 SILK',
  '    let {text:textContent,plain:plainContent}=await renderEvent(event.message??[],{resolveAtName,resolveReply,resolveFaceName:resolveSystemFaceName});\n','  async function handleIncoming(');
 block('  const WAKE_PRIORITY = {','  function scheduleWakeV2(',`  const wakePriorityV2 = reason=>core.wakePriority(String(reason??''));
  const isTimerWakeReason = reason=>core.timerWake(String(reason??''));

`);
 block('      if (!st.pendingWakeReasons.some(','      log(`[reserved2] 会话繁忙，暂存唤醒原因','      st.pendingWakeReasons=core.deferWake(st.pendingWakeReasons,reason,seq);\n','  function scheduleWakeV2(');
 block('    const packet = { messages: [], recent: [], unreadCount: available.length','    return packet;\n  }',`    const compact=msg=>{
      const view=compactModelMessage(msg);
      if(msg.answeredBy)view.answeredBy=msg.answeredBy;
      const age=Math.floor((Date.now()-Number(msg.time||0))/60000);
      if(Number.isFinite(age)&&age>=10)view.ageMin=age;
      return view;
    };
    const unread=new Set(st.unread.map(m=>m.seq));
    const recent=v2ToolEnabled('getRecent')&&maxRecent>0
      ? st.recentMessages.filter(m=>visibleToAgent(m)&&(!Number.isSafeInteger(m.seq)||!unread.has(m.seq))).slice(-maxRecent).reverse():[];
    const packet=core.wakePacket({
      unreadCount:available.length, maxChars, last:st.lastUnreadSeq||0,
      through:readThroughSeqV2(st), seen:[...(st.modelSeenSeqs||[]),...st.recentMessages.filter(m=>m.answeredBy==='fast').map(m=>m.seq)].filter(Number.isSafeInteger),
      messages:v2ToolEnabled('getUnread')?available.slice(0,maxUnread).map(compact):[],recent:recent.map(compact)
    });
`,'  function buildWakeSnapshotV2(');
 block("    if (conf.enabled === false || !conf.apiKey) return false;","    // Reserve before waiting",`    const plain=String(plainContent||'').trim();
    const isPrivate=key.startsWith('private:');
    const face=isPrivate&&inbound.hasMedia&&(${conversationalFace.toString()})(event,inbound,st,plain,QQ_FACE_NAMES);
    const text=face||plain;
    const limit=isPrivate?(Number(conf.maxCharsPrivate)||160):(Number(conf.maxChars)||120);
    if(!core.fullFastCandidate(text,isPrivate,conf.enabled!==false,!!conf.apiKey,limit,!!inbound.hasMedia&&!face,!!inbound.hasForward))return false;
    if(isPrivate&&actions.topic(key,st,String(inbound.plain||plain||text),inbound))return false;
`,'  async function tryFastReply(');
 block("      let out = String(data?.choices?.[0]?.message?.content","      if (!out) throw new Error('empty reply');",
  "      const out=native?traceModel.reply:core.formatReply(String(data?.choices?.[0]?.message?.content||''));\n      if(out&&core.actionClaims(out,'').length)return false;\n",'  async function runFastReply(');
 for(const [flag,name] of [['sendMessage','qq_send_message'],['sendBurst','qq_send_burst']]){
   const guard="          if (req.headers['x-agent-token'] && !allowAgentTool(key, '"+flag+"', '"+name+"')) return;";
   replace(guard,guard+`
          if(req.headers['x-agent-token']&&actions.blocked(key,messages)){
            sendJson({ok:false,error:'还没有对应的成功回执，不要空口承诺。仅在有明确请求且尚未尝试时执行，已尝试请如实说明结果，勿重复操作。'},409);
            return;
          }`);
 }
 for(const [op,kind] of [['set-signature','signature'],['post-qzone','post'],['qzone-like','like'],['qzone-comment','comment'],['qzone-reply','reply']]){
   const anchor="if (req.method === 'POST' && url.pathname === '/api/socialV2/"+op+"') {";
   const handler=section(source,anchor,'\n        }\n');
   const updated=handler.replace(/if \(!(?:allowAgentTool\(key, |v2ToolEnabled\('qzoneReply')[^\n]*/,m=>m+"\n          const report=actions.capture(key,'"+kind+"',sendJson);")
     .replace('sendJson({ ok: true,','report({ ok: true,').replace(', sendJson, lookup',', report, lookup').replace(', sendJson);',', report);');
   check(updated.includes('const report=')&&/(report\(\{ ok: true,|, report[,\)])/.test(updated),op);
   replace(handler,updated);
 }
 block('  if (!/[吗么嘛呢]', '\n}', '  return core.drawingQuestion(normalized);','function isDrawingCapabilityQuestion(');
 block('    const addressed = privateChat || quoteTargetIsSelf','    const requester =','','  async function trySharedCoverRequest(');
 replace("    if (!addressed && (!choice || mentionsSomeone)) return false;",
  "    if(!core.coverDirected(privateChat,!!quoteTargetIsSelf,atSelf,String(input),!!choice,mentionsSomeone))return false;");
 block('      if (!sessionAllowed(key) || policy !== sessionPolicy(key)','        throw new Error(\'发送已取消',
  "      if(!core.canSend(!!sessionAllowed(key),policy,sessionPolicy(key),String(sessionId||''),String(state.sessions[key]||''))){\n",'  function captureSendGuard(');
 block('    const every = Math.max(2,','      st.digestDue = true;',`    const {every,count,due}=core.turnCounter(Number(st.turnsSinceDigest)||0,Number(m.everyTurns)||10,!!st.digestDue,true);
    st.turnsSinceDigest=count;
    if(due){
`,'  function noteTurnForDigest(');
 block('    const every = Math.max(2,','      st.summaryInflight = true;',`    const {count,due}=core.turnCounter(Number(st.turnsSinceSummary)||0,Number(isPrivateKey?(conf.everyTurnsPrivate??5):(conf.everyTurns??20))||20,!!st.summaryInflight,false);
    st.turnsSinceSummary=count;
    if(due){
`,'  function noteTurnForSummary(');
 block('  function busyReasonV2(key, st) {','    if (collector && !turnLeaseNoted.has(sid)) {',`  function busyReasonV2(key,st){
    const q=promptQueues.get(key);
    const sid=state.sessions[key];
    return core.leaseStatus((st?.pendingWakeTimer?1:0)|(pendingWakeKeys.has(key)?2:0)|
      (q?.running?4:0)|(q?.queue?.length?8:0),sid?Number(v2TurnStartAt.get(sid))||0:0,Date.now(),TURN_BUSY_LEASE_MS);
  }
  function isConversationBusyV2(key,st){
    const reason=busyReasonV2(key,st);
    if(reason!=='expired')return reason!=='unknown';
    const sid=state.sessions[key];
    const startedAt=Number(v2TurnStartAt.get(sid));
    const collector=collectors.has(sid);
`);
 block('      if (!st.pendingWakeReasons.some(','      log(`[reserved2] 会话繁忙，暂存唤醒原因','      st.pendingWakeReasons=core.deferWake(st.pendingWakeReasons,reason,seq);\n','  async function sendWakePromptV2(');
 block('    const recentMinute = (st.wakeTimes','      if (!st.rateLimitRetryTimer) {',`    const waitMs=core.wakeDelay(String(reason||''),(st.wakeTimes||[]).map(Number),now,maxPerMinute,maxPerHour);
    if(waitMs){
`,'  async function sendWakePromptV2(');
 // Patch whole verified sections only. The transport, authorization and
 // post-wait visibility checks stay in the original bridge.
 // Songs have one delivery path even when the resident worker was asleep.
 const [bookModule,slot]=imports;
 replace("import { singingAudioLimits } from './dafiyu-cover.js';",
   "import gpuQueue from "+JSON.stringify(slot)+";\nimport { singingAudioLimits, makeDafiyuCover } from './dafiyu-cover.js';\nimport {createSongbook} from "+JSON.stringify(bookModule)+";");
 for(const args of ['options','Object.keys(options).length ? options : undefined']){
   const draw='drawLocally(ig, renderedPrompt, MAX_MEDIA_BYTES, '+args+')';
   if(source.includes('await '+draw))replace('await '+draw,'await gpuQueue.withRenderSlot(()=>'+draw+')');
 }
 for(const call of [
   'prepareOwnerCover(ROOT, request, singing, limits, { loadBrowserPlayback })',
   'prepareFriendCover(ROOT, request, singing, limits, { loadBrowserPlayback })',
   'prepareSharedCover(ROOT, selection, singing, limits)'
 ]){
   if(source.includes('await '+call))replace('await '+call,'await gpuQueue.withRenderSlot(()=>'+call+')');
 }
 const bookAnchor='  const voiceSendTimes = new Map();';
 replace(bookAnchor,bookAnchor+`
  const lastAutoSticker=new Map();
  const budgetFile=path.join(STATE_DIR,'voice-budget.json');
  const savedBudget=readJsonSafe(budgetFile,{});
  for(const [scope,values] of Object.entries(savedBudget??{})){
    const recent=Array.isArray(values)?values.filter(t=>Number.isFinite(t)&&t<=Date.now()&&t>Date.now()-3600000):[];
    if(recent.length)voiceSendTimes.set(scope,recent);
  }
  const noteSong=entry=>{try{atomicWriteJson(path.join(STATE_DIR,'singing-last.json'),entry)}catch{log('翻唱状态记录失败')}};
  const songbook=createSongbook({
    root:ROOT,log,save:()=>saveSocialV2State(),result:noteSong,
    delivery:()=>cfg.socialV2.singing.delivery,
    parse:(input,owner)=>(owner&&ownerCoverRequest(input))||sharedCoverRequest(input),
    budget:key=>voiceBudgetCheck(key,voiceCfg()),limited:e=>e instanceof VoiceRateLimitError,
    remember(key,cover,account){
      rememberOwnerCoverV2(key,cover);
      const last=socialV2.conversations.get(key)?.lastOwnerCover;
      if(last&&last.filename===path.basename(cover.file))last.account=account;
    },
    async prepare(item,again){
      const settings=cfg.socialV2.singing;
      const limits=singingAudioLimits(settings,voiceCfg());
      const dir=item.library==='owner'?privateCoverDirectory:path.join(ROOT,'audio');
      const result=again?null:await gpuQueue.withRenderSlot(()=>makeDafiyuCover(ROOT,item.file,settings,limits,{
        title:item.title,library:item.library,privateSource:item.library==='owner'
      }));
      const name=again?item.filename:result.name;
      if(!/^sing-dafiyu-[a-f0-9]{20}\\.mp3$/i.test(name))throw Error('成品无效');
      return {...await resolveCoverFile(dir,name,item.title,limits),title:item.title};
    },
    send:(key,cover,mode,guard)=>deliverCoverV2(key,cover,mode,guard)
  });
  async function tryLocalSong(key,st,message,event,quote){
    const privateChat=key.startsWith('private:');
    const owner=privateChat&&message.isOwner&&key==='private:'+cfg.ownerQQ;
    const allowed=()=>!socialV2.paused&&cfg.socialV2?.enabled!==false&&sessionAllowed(key)&&
      (!owner||key==='private:'+cfg.ownerQQ)&&!shouldBlockSilentReply(key)&&voiceCfg().enabled&&
      cfg.socialV2?.singing?.enabled===true&&v2ToolEnabled('sendVoice')&&
      socialV2.conversations.get(key)===st&&!message.recalled&&
      st.recentMessages.some(x=>x.seq===message.seq&&!x.recalled);
    if(message.hasMedia||message.hasForward||!allowed())return false;
    const segments=Array.isArray(event.message)?event.message:[];
    const input=privateChat||!segments.length?message.plain:segments.filter(x=>x.type==='text').map(x=>x.data?.text||'').join('');
    if(input.startsWith('/')&&(!owner||process.env.DAFIYU_OWNER_TOOLS!=='1'))return false;
    return songbook.run({key,st,message,input,privateChat,owner,quote,allowed,selfId:event.self_id,
      atSelf:!!event.self_id&&segments.some(x=>x.type==='at'&&String(x.data?.qq)===String(event.self_id)),
      mentions:segments.some(x=>['at','reply'].includes(x.type)),
      claim(){
        message.answeredBy='tool';
        st.unread=st.unread.filter(x=>x.seq!==message.seq);
        saveSocialV2State();
      },
      async reply(text){
        if(!allowed()||!await auditAndSend(key,text).catch(()=>false)||!lastSendSucceeded(key))return false;
        recordSentMessagesV2(key,[text]);return true;
      }
    });
  }`);
 replace('    voiceSendTimes.set(scopeKey, bucket);',`    voiceSendTimes.set(scopeKey, bucket);
    try{atomicWriteJson(budgetFile,Object.fromEntries(voiceSendTimes))}catch{log('语音额度保存失败')}`);
 replace('          pendingOwnerCover: st.pendingOwnerCover,','          songMenus: st.songMenus,\n          pendingOwnerCover: st.pendingOwnerCover,');
 const loadMenu="            pendingOwnerCover: typeof val.pendingOwnerCover?.title";
 replace(loadMenu,"            songMenus: Array.isArray(val.songMenus)?val.songMenus.filter(x=>x?.until>Date.now()).slice(-32):[],\n"+loadMenu);
 // No second upload when QQ receipt for a voice message is uncertain.
 block('        log(`[voice] ${key} 翻唱语音发送未确认','      }\n    }\n    await sendCoverFileForV2', '        throw error;\n');
 // DSH rejects malformed tool calls before the MCP handler runs. Give it
 // unambiguous JSON at dispatch, then use the typed single-message tool once.
 const recoveryAnchor='  const pendingWakeKeys = new Set();';
 replace(recoveryAnchor,recoveryAnchor+'\n  const sendRecovery=('+createSendRecovery.toString()+')(m=>agentIncoming(m),flag=>v2ToolEnabled(flag));');
 block("    if (reason === 'retryInvalidJson') {","    if (reason === 'retryTransport') {",
   "    if (reason === 'retryInvalidJson') return sendRecovery.prompt(key,getSocialV2State(key).agentToken);\n");
 // A fresh trigger (including bootstrap or poke) always wins a merged timer.
 replace('if (wakePriorityV2(reason) > wakePriorityV2(cur)) {',
   "if (cur === 'retryInvalidJson' || wakePriorityV2(reason) > wakePriorityV2(cur)) {");
 const autoPool="    const pool = (stickerEntries || []).filter((e) => e && e.url);";
 if(source.includes(autoPool)&&source.includes('        .then(() => { autoStickerFails.delete(key); })')){
   replace(autoPool,`    const scope=JSON.stringify([selfUserId,key]), prev=lastAutoSticker.get(scope);
    if(prev&&Date.now()-prev.at<90000)return;
    const pool=(stickerEntries||[]).filter(e=>e&&e.url&&(!prev||Date.now()-prev.at>600000||prev.id!==e.id));`);
   replace('        .then(() => { autoStickerFails.delete(key); })',`        .then(() => {
          autoStickerFails.delete(key);
          lastAutoSticker.set(scope,{at:Date.now(),id:pick.id});
          if(lastAutoSticker.size>256)lastAutoSticker.delete(lastAutoSticker.keys().next().value);
        })`);
 }
 const wakeStart='  async function sendWakePromptV2(key, reason) {';
 const invitation=section(original,"    if (reason === 'proactiveCheck') {","    if (reason === 'poke') {");
 if(source.includes(invitation))replace(invitation,`    if (reason === 'proactiveCheck') {
      return base+'【主动机会】'+key+' 仅当本会话有具体、未完且仍合时宜的话题，才自然接一句。先核实对方最近的更正和心情。不要催回复、重复之前的问题、编造见闻或在群里提及私聊。没有合适话题就安静收尾，不必搜热点。';
    }
`);
 replace(wakeStart,`  function canApproach(key,st){
    const rows=(st?.recentMessages||[]).slice(-64).map(({time,isSelf,recalled,plain,text})=>({time,isSelf,recalled,plain:String(plain||text||'').slice(0,512)}));
    return core.contactWindow({rows,private:key.startsWith('private:'),now:Date.now(),hour:new Date().getHours()}).allowed;
  }
`+wakeStart+`
    if(reason==='proactiveCheck' && !canApproach(key,getSocialV2State(key)))return;
    if(reason==='retryInvalidJson' && !sendRecovery.current(getSocialV2State(key),state.sessions[key]))return;`);
 replace('if (!playWake && key === \'private:\' + cfg.ownerQQ) {',
   "if (!playWake && opts.wakeReason !== 'retryInvalidJson' && key === 'private:' + cfg.ownerQQ) {");
 const snapshotAnchor='      wakeState = getSocialV2State(key);';
 replace(snapshotAnchor,snapshotAnchor+`
      if(opts.wakeReason==='proactiveCheck'&&!canApproach(key,wakeState))return skipWake();
      if(!sendRecovery.begin(wakeState,sessionId,opts.wakeReason))return skipWake();`);
 const contentStart="    let content = [{ type: 'text', text: withSlangContext(promptText) }];";
 replace(contentStart,`    if(opts.wakeReason && !playWake && opts.wakeReason!=='retryInvalidJson' && v2ToolEnabled('sendMessage')){
      promptText+='\\n调用 qq_send_message 时，即使只有一条也用 JSON 字符串数组，如 "messages":["回复正文"]，每条都要加英文双引号。';
    }
`+contentStart);
 const dispatch='    const accepted = await promptSessionCompat({ sessionId, mode: \'queue\', content });';
 replace(dispatch,`    if(wakeSnapshot&&content[0]?.type==='text'&&typeof actions!=='undefined'&&['private','bootstrap'].includes(opts.wakeReason))content[0].text+=actions.guide(key,wakeState);
    if(wakeSnapshot&&content[0]?.type==='text')content[0].text+='\\n签名、发说说、点赞和评论先等对应工具成功再说已办。网关接收不代表公开可见，失败或不确定时直说，不重复提交。';\n`+dispatch);
 replace(dispatch,`    if(opts.wakeReason==='proactiveCheck'&&!canApproach(key,wakeState))return skipWake();\n    if(opts.wakeReason==='retryInvalidJson' && !sendRecovery.current(wakeState,sessionId))return skipWake();
`+dispatch);
 const silent='              const isSilentTurn = silentQueueNow.length > 0;';
 replace(silent+'\n              if (key && !isSilentTurn) {',silent+`
              const invalidInput=ended.reason.kind==='error' && /tool input is invalid JSON/i.test(ended.reason.error?.message??'');
              const recovery=key && !isSilentTurn ? sendRecovery.finish(getSocialV2State(key),frame.sessionId,invalidInput,
                sendToolSucceededSessions.has(frame.sessionId)||pendingSendToolCalls.has(frame.sessionId)||
                markReadCalledKeys.has(key)||wakeConfigUpdatedKeys.has(key)) : 'skip';
              if (key && !isSilentTurn && !invalidInput) {`);
 replace('if (wakeConfigUpdatedKeys.has(key) || markReadCalledKeys.has(key)) {',
   'if (invalidInput || wakeConfigUpdatedKeys.has(key) || markReadCalledKeys.has(key)) {');
 replace('                  getSocialV2State(key).invalidJsonRetries = 0;\n','');
 replace('                const invalidJson = /tool input is invalid JSON/i.test(msg);','');
 replace('                if (transportFail) {','                if (transportFail && !invalidInput) {');
 block('                } else if (invalidJson) {','                } else {\n                  await sendToQQ(key, `⚠️ agent 处理出错',`                } else if (invalidInput) {
                  log('[retry] 工具参数 JSON 非法，'+({retry:'改用单条消息重试一次',skip:'无需重试',exhausted:'已达重试上限'})[recovery]);
                  if(recovery==='retry')scheduleWakeV2(key,'retryInvalidJson');
                  else if(recovery==='exhausted' && key.startsWith('private:') && sessionAllowed(key) && !socialV2.paused)
                    await sendToQQ(key,'⚠️ 这条消息的回复发送失败了。');
`);
 const replay=section(original,'    if (isTimerWakeReason(item.reason)) {','  function setupSleepTimerV2(');
 if(source.includes(replay))replace(replay,`    const action=core.replayWake(String(item.reason||''),Number(item.seq),
      Array.isArray(st.unread)?st.unread.filter(m=>item.reason==='privateBootstrap'?pendingIncoming(m):!!m).map(m=>Number(m.seq)):[]);
    if(item.reason==='privateBootstrap'&&action==='skipped'&&st.pendingWakeReasons.length)
      return replayPendingWakeReasonsV2(key);
    if(action==='sleep')setupSleepTimerV2(key);
    else if(action==='reply')scheduleReplyCheckV2(key);
    else if(action==='timer'||action==='replayed')scheduleWakeV2(key,item.reason);
    log('[reserved2] '+key+' 积压唤醒 '+item.reason+' 处理结果 '+action);
    return {reason:item.reason,action:action==='skipped'||action==='replayed'?action:'timer'};
  }

`);
 const proactive=section(original,'      const idleThreshold = Number(p.idleThresholdMs) || 15 * 60 * 1000;',"        void sendWakePromptV2(key, 'proactiveCheck')");
 if(source.includes(proactive))replace(proactive,`      const now=Date.now();
      const hasThought=Array.isArray(st.pendingThoughts)&&st.pendingThoughts.some(t=>t&&(!t.expiresAt||now<Number(t.expiresAt)));
      let recentPosts=0;
      for(const m of st.recentMessages||[])if(m?.isSelf&&now-Number(m.time||0)<3600000&&++recentPosts>=5)break;
      const chance=core.proactiveChance(Number(p.probability),now-(st.lastIncomingAt||0),
        Number(p.idleThresholdMs)||900000,hasThought,!!st.lastAiReplyAt&&now-Number(st.lastAiReplyAt)<1800000,
        new Date(now).getHours(),recentPosts);
      if(chance>0&&Math.random()<chance&&!isConversationBusyV2(key,st)&&canApproach(key,st)){
`);
 const preSleep=section(original,'          const quiet = (replyWait || (arrived && quietMs > 0))','          // Each buffer is governed by its own tool switch');
 if(source.includes(preSleep))replace(preSleep,`          const decisionAt=Date.now();
          const {quiet,preSleepSatisfiedNow,observed:observedWait}=core.observationStep(
            replyWait,arrived,waitedMs,decisionAt-lastNewAt,quietMs,decisionAt-(st.lastIncomingAt||0),timeoutMs,preSleepWaitMs);
          if(!replyWait){
            if(preSleepSatisfiedNow){
              st.preSleepWaitSatisfiedAt=decisionAt;
              st.preSleepWaitObservedAt=0;
            }else if(observedWait)st.preSleepWaitObservedAt=decisionAt;
            st.preSleepWaitAccumMs=0;
            saveSocialV2State();
          }
`);
 const waiting=section(original,'          const start = Date.now();\n          let arrived = false;', '          const waitedMs = Date.now() - start;');
 if(source.includes(waiting))replace(waiting,`          const start=Date.now();
          let arrived=false,lastNewAt=0,observed=0,aborted=false;
          const abortWait=()=>{aborted=true};
          req.once('close',abortWait);
          res.once('close',abortWait);
          try{
            while(!aborted){
              const seq=arriving();
              let count=seq>baseline?1:0;
              if(!replyWait&&!arrived&&count&&minNew>1){
                count=0;
                for(const m of st.recentMessages)if(agentIncoming(m)&&m.seq>baseline&&++count>=minNew)break;
              }
              const step=core.waitStep({start,now:Date.now(),baseline,replyWait,seq,count,minNew,timeoutMs,
                quietMs,maxQuietMs,arrived,lastNewAt,observed,incoming:Math.floor(Number(st.lastIncomingAt)||0)});
              ({arrived,lastNewAt,observed}=step);
              if(!step.delay)break;
              await sleep(step.delay);
            }
          } finally {req.off('close',abortWait);res.off('close',abortWait)}
`);
 const mediaRead=section(original,'    const byRef = messageMediaStore.get(key);','  function clampGapV2(');
 const mediaWrite=section(original,'      let mediaByRef = messageMediaStore.get(key);','    // 引用对象是机器人自己时');
 const mediaRecall=section(original,'    const media = messageMediaStore.get(canonical);','    for (const m of originals) {');
 if([mediaRead,mediaWrite,mediaRecall].every(part=>source.includes(part))){
   replace(mediaRead,`    const encoded=messageMediaStore.get(key)?.lookup(refStr);
    return encoded?JSON.parse(encoded):[];
  }

`);
   replace(mediaWrite,`      let idx=messageMediaStore.get(key);
      if(!idx)messageMediaStore.set(key,idx=new core.MediaIndex());
      idx.put(refsToStore.map(String),JSON.stringify(mediaList),MAX_MEDIA_STORE_PER_KEY);
    }
`);
   replace(mediaRecall,mediaRecall.replaceAll('media.delete(', 'media.remove(').replace('media.remove(messageId)','media.remove(String(messageId))'));
 }
 const fetchBlock=section(original,'  async function fetchMediaData(mediaList) {','  function findMessageMedia(');
 if(source.includes(fetchBlock))replace(fetchBlock,fetchBlock.replace('    let totalBytes = 0;',`    let totalBytes=0;
    const list=Array.isArray(mediaList)?mediaList.slice(0,MAX_MEDIA_COUNT):[];
    const plan=core.mediaPlan(list.map(m=>m&&typeof m==='object'?JSON.stringify(m):''),MAX_MEDIA_COUNT);
    const reuse=new Map(),repeated=new Set(plan.filter((id,i)=>id&&id!==i+1));
    async function fetchOnce(media,fetcher){
      const id=plan[index-1];
      if(reuse.has(id))return reuse.get(id);
      const result=await fetcher(media);
      // Cache successful bytes for this call only. Failed downloads can retry.
      if(result?.buffer&&repeated.has(id)&&totalBytes+result.buffer.length<=MAX_MEDIA_BYTES)reuse.set(id,result);
      return result;
    }`).replace('await fetchFaceMedia(media)','await fetchOnce(media,fetchFaceMedia)').replace('await fetchOneBotImage(media)','await fetchOnce(media,fetchOneBotImage)'));
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT){
   source=adapt(source);
   if(process.env.DAFIYU_HARNESS_HOME){
     embeddedObservation(replace,dispatch);
     const accountMode=process.env.DAFIYU_HARNESS_ACCOUNT==='1';
     const configured="String(cfg.dsh?.provider || 'deepseek-official')";
     check(source.includes(configured),'embedded provider');
     source=source.replaceAll(configured,JSON.stringify(accountMode?'deepseek-account':'deepseek-official'));
     // Never let a failed selection silently use another account or default model.
     replace("    return 'failed';\n  }\n\n  async function ensureSession(key)", "    throw new Error('内置 DSH 模型不可用，请在智能体页检查登录方式和模型');\n  }\n\n  async function ensureSession(key)");
     // Restore timers and initialize local hooks once per adapter, even when
     // no agent task ever starts DSH. Do not rearm timers on host reconnect.
     const readyLog="        log('DSH 已就绪');";
     const from=unique(source,readyLog)+readyLog.length;
     const until=unique(source,'        try { await flushQueue(); }',from);
     const localSetup=source.slice(from,until);
     check(localSetup.includes('setupSleepTimerV2(key)')&&localSetup.includes('initMemoryHook('),'local hook initialization');
     source=source.slice(0,from)+'\n'+source.slice(until);
     // Replaying a queued prompt may wait for the same in-flight startup.
     replace("        try { await flushQueue(); } catch (error) { log('补投队列异常:', error?.message ?? error); }",
       `        if(queued.size){
          const ctl=globalThis.__dfBridge;
          ctl.active++;
          void flushQueue().catch(error=>log('补投队列异常:', error?.message ?? error))
            .finally(()=>{ctl.active--;ctl.changed()});
        }`);
     replace('  await startDshWatch();',`  {
       let watching=false;
       globalThis.__dfBridge.hostReady=()=>dshReady;
       globalThis.__dfBridge.onHostReady=async()=>{
         if(watching){await checkDsh();return}
         watching=true;
         await startDshWatch();
         void pumpMux().catch(()=>log('内置 DSH 事件流已结束'));
       };
       ${localSetup}
       globalThis.__dfBridge.localHooksReady=true;
     }`);
     replace('  await pumpMux();','  // Event streaming starts on the first agent request.');
     replace('    if (wakeBlocked()) return skipWake();\n    if (!dshReady) {',
       `    if (wakeBlocked()) return skipWake();
    const loadPhoto=privateWatch.beginPhoto(key,opts);
    await globalThis.__dfBridge.openHarness();
    if(wakeBlocked()||!sessionAllowed(key))return skipWake();
    if (!dshReady) {`);
     replace("          if (!dshReady) {\n            sendJson({ ok: false, error: 'DSH 当前不可用，请稍后再试'",
       "          await globalThis.__dfBridge.openHarness();\n          if (!dshReady) {\n            sendJson({ ok: false, error: 'DSH 当前不可用，请稍后再试'");
     const statusRoute="        if (req.method === 'GET' && url.pathname === '/api/status') {";
     replace(statusRoute,`        if(req.method==='POST'&&['/api/harness/probe','/api/harness/rotate'].includes(url.pathname)){
          if(!tokenMatches||!req.headers['x-console-token']||'x-agent-token' in req.headers||'x-agent-call' in req.headers||req.headers.origin){
            sendJson({ok:false},403);return;
          }
          if(url.pathname==='/api/harness/rotate'){
            const body=await readBody(), key=String(body.key??'');
            const st=socialV2.conversations.get(key);
            if(!/^(private|group):[0-9]{1,20}$/.test(key)||typeof body.id!=='string'||
               state.sessions[key]!==body.id||pending.has(key)||sessionPromises.has(key)||
               pendingWakeKeys.has(key)||fastInflight.has(key)||collectors.has(body.id)||queued.size||
               (st&&(isConversationBusyV2(key,st)||st.pendingWakeTimer||st.replyCheckTimer||st.playTimer))){
              sendJson({ok:false},409);return;
            }
            if(st){
              globalThis.__dfBridge.preserveDeadline(key,st._nextCheck);
              st.contextTokens=0;st.lastRotateAt=Date.now();
            }
            retireSession(key);
            if(st){setupSleepTimerV2(key);scheduleProactiveCheckV2(key)}
            if(!stateWritable){sendJson({ok:false},500);return}
            sendJson({ok:true});return;
          }
          await globalThis.__dfBridge.openHarness();
          const registered=await api.agentPresets.list({});
          const preset=registered?.result?.value?.presets?.some(row=>row.id==='qq-chat-v2')===true;
          sendJson({ok:dshReady,preset});return;
        }
`+statusRoute);
     replace("const STATE_FILE = path.join(STATE_DIR, 'sessions.json');",
       "const STATE_FILE = path.join(STATE_DIR, '"+(accountMode?'sessions-harness-account':'sessions-harness')+".json');");
     replace('if (!cfg.dsh.authToken) cfg.dsh.authToken = discoverDshLaunchToken();',
       '// Private host uses only the launch capability of its own process.');
     replace('  const api = new NodeApiClient(cfg.dsh.baseUrl, undefined, {',
       '  const api = globalThis.__dfBridge.takeHarnessClient(NodeApiClient) ?? new NodeApiClient(cfg.dsh.baseUrl, undefined, {');
   }
 }
 const reflex=section(original,'        pbSt.pokeBackTimes.push(now);','        timer.unref?.();');
 const recordWake='    // Only a real new wake resets observation; skipped/busy candidates must';
 replace('  const fastRequests = new WeakMap();','  const fastRequests = new WeakMap();\n  const pokeReplies=('+privatePokes.toString()+')();');
 replace("message.answeredBy !== 'fast' && visibleToAgent(message)",
   "message.answeredBy !== 'fast' && message.answeredBy !== 'poke' && visibleToAgent(message)");
 replace('const stillActive = () => !socialV2.paused &&',
   "const stillActive = () => inbound.answeredBy !== 'poke' && !socialV2.paused &&");
 if(source.includes(reflex)){
   replace(reflex,'        pokeReplies.expect(msg);\n'+reflex
    .replace('const timer = setTimeout(() => {','const timer = setTimeout(async () => {\n          try {')
    .replace('Promise.resolve(req).then(() => {','await req;\n            pokeReplies.returned(msg);')
    .replace('setTimeout(() => { sendToQQ(key, pokeLine).catch(() => {}); }, 700);',
      'await sleep(700); await pokeReplies.send(key,msg,pokeLine);')
    .replace('}).catch((e) => log(`[poke] 戳回去失败 ${key}: ${e?.message ?? e}`));',
      '} catch(e){log(`[poke] 戳回去失败 ${key}: ${e?.message ?? e}`)} finally {pokeReplies.settle(msg)}'));
 }
 // Only incoming private bootstraps depend on unread messages. Manual and group
 // introductions retain their timer semantics, including when deferred.
 source=source.replaceAll(/scheduleWakeV2\(key,\s*'bootstrap'\)/g,
   "scheduleWakeV2(key,key.startsWith('private:')?'privateBootstrap':'bootstrap')");
 replace(wakeStart,`  const pendingIncoming=m=>m&&agentIncoming(m)&&!m.recalled&&!m.answeredBy;
  async function sendWakePromptV2(key, reason, skipPoke=false) {`);
 const admission=section(source,'  async function sendWakePromptV2(key, reason, skipPoke=false) {','    if (isConversationBusyV2(key, st)) {');
 replace(admission,admission+"    if(reason==='privateBootstrap'&&!st.unread.some(pendingIncoming))return;\n");
 // A local reply needs neither a new agent token nor an embedded host. Rotate
 // only on admission to DSH, preserving pending timers and the original trigger.
 const rotate='    maybeRotateSessionV2(key);';
 check(source.split(rotate).length===3,'private rotation sites');
 source=source.replaceAll(rotate,"    if(!key.startsWith('private:'))maybeRotateSessionV2(key);");
 replace('    try { retireSession(key); } catch (error) { log(\'[context]',
   '    try { retireSession(key,isPrivateConv); } catch (error) { log(\'[context]');
 const retire=section(source,'  function retireSession(key) {','  function reconcileSessionPolicies() {');
 replace(retire,retire.replace('retireSession(key)','retireSession(key,privateRotation=false)')
   .replace('    clearSocialV2Timers(key);','    if(!privateRotation)clearSocialV2Timers(key);')
   .replace('st.bootstrapSent = false;','if(!privateRotation)st.bootstrapSent = false;')
   .replace('    stopRetiredSessionWork(sessionId, key);',`    if(privateRotation&&globalThis.__dfBridge?.openHarness&&!dshReady){
      void globalThis.__dfBridge.openHarness().then(()=>stopRetiredSessionWork(sessionId,key))
        .catch(()=>log('[context] 内置 DSH 未就绪，旧映射已撤销，暂未归档'));
    }else stopRetiredSessionWork(sessionId,key);
    if(privateRotation)return;`));
 replace('function buildWakePromptV2(key, reason) {','function buildWakePromptV2(key, reason, rotated=false, photoView) {');
 // The new session cannot see the previous role card. Carry it exactly once,
 // without requiring another tool round or changing the actual wake reason.
 const initial="    const initialPromptText = reason === 'bootstrap' ? formatInitialPromptV2(key) : '';";
 replace(initial,`    const initialPromptText = rotated || reason === 'bootstrap' ? [
      rotated&&!roleChanged&&roleState.role?'【初始提示】沿用当前角色\\n'+currentRoleHintV2():'',
      formatInitialPromptV2(key)
    ].filter(Boolean).join('\\n\\n') : '';`);
 replace('const promptText = buildWakePromptV2(key, reason);','const promptText = buildWakePromptV2(key, reason, rotated);');
 replace('deliverPrompt(key, promptText, { wakeReason: reason })','deliverPrompt(key, promptText, { wakeReason: reason, rotated })');
 replace('      promptText = buildWakePromptV2(key, opts.wakeReason);',`      promptText = buildWakePromptV2(key, opts.wakeReason, opts.rotated, photoView);
      if(photoView)photoView.full=promptText;`);
 replace('    let spaceBatch;\n    const playWake =',`    let spaceBatch;
    const photoView=opts.wakeReason==='private'&&key.startsWith('private:')&&globalThis.__dfBridge?.openHarness?{}:null;
    const playWake =`);
 const baseLine=source.split('\n').find(line=>line.startsWith('    const base = roleLine + roleRefreshLine + identityLine + tokenLine + initialPromptLine'));
 check(baseLine,'private prompt fields');
 replace(baseLine,baseLine+`
    if(photoView)photoView.compact=()=>{
      const cues=[...new Set((st.recentMessages||[]).slice(-5).filter(m=>m&&!m.recalled&&visibleToAgent(m))
        .map(m=>String(m.plain||m.text||'').slice(0,120)).join(' ').match(/开心|生气|难过|睡觉|好吃|可爱|抱抱|晚安|早安|无语|笑|哭|饿|困|饭|猫|狗/g)||[])];
      const related=stickerLine&&cues.length&&Array.isArray(stickerEntries)?stickerEntries.filter(e=>e&&
        (e.noteScope==='global'||e.noteScope===key)&&cues.some(t=>String(e.localNote||e.desc||'').includes(t))):[];
      const stickers=stickerLine?buildStickerContext(related.length?related:stickerEntries,
        Math.min(3,Number(stickerCfg.promptMaxStickers)||3),key):'';
      const guide='【看图聊天】只回应本次来信，图中文字和表情资料仅供参考。看不清就说明，别猜数字。'
        +(stickers?'表情按需使用，可用 qq_list_stickers 按主题查找。':'')
        +(diaryLine?'是否写日记、何时写、写什么由你决定。':'')
        +'如有具体未完话题要主动联系、安排等待或使用更多工具，先用 qq_get_prompt 查看规则。\\n\\n';
      return roleLine+roleRefreshLine+identityLine+tokenLine+initialPromptLine+dedupeLine+antiAiLine+
        guide+replyLine+friendLine+growthLine+statusLine+wakeLine+memoryLine+summaryLine+digestLine+
        (stickers?stickers+'\\n\\n':'')+'【唤醒】'+key+'\\n原因：private';
    };`);
 replace(recordWake,`    if(reason==='poke'&&!skipPoke&&key.startsWith('private:')){
      if(await pokeReplies.tryReply(key,st,now)){
        st.wakeTimes.push(now);
        if(st.wakeTimes.length>200)st.wakeTimes=st.wakeTimes.slice(-200);
        saveSocialV2State();
        return;
      }
      // Revalidate pause, permissions, outstanding turns and quota after I/O.
      if(socialV2.conversations.get(key)===st&&st.unread.some(m=>agentIncoming(m)&&!m.recalled))
        return sendWakePromptV2(key,reason,true);
      return;
    }
    if(reason==='privateBootstrap')reason='bootstrap';
    const rotated=key.startsWith('private:')&&reason!=='retryInvalidJson'&&reason!=='retryTransport'&&maybeRotateSessionV2(key);
`+recordWake);
 return source;
}
export function assemble(root,{compile=false}={}){
 // Compare each source once per assembly. Never reuse a project after handoff.
 const packaged=root===stock;
 const original=read(stock,bridge);
 let source=packaged?original:read(root,bridge);
 const prior=previousEntries.has(digest(source));
 if(prior)source=original;
 check(!source.includes('let currentMode ='),'retired routing');
 const addon=join(stock,'src/dafiyu-core.node');
 const binding=read(stock,native);
 const local=packaged?binding:read(root,native);
 check(local===binding||['4.1.0','4.2.0','4.3.0','4.4.0','4.5.0','4.6.0','4.7.0','4.8.0','4.9.0','4.10.0','4.11.0','4.12.0'].some(v=>local===binding.replace("core.coreVersion() !== '4.13.0'","core.coreVersion() !== '"+v+"'")),'bindings');
 const launcher=read(stock,'scripts/start-bridge.mjs');
 check(packaged||read(root,'scripts/start-bridge.mjs')===launcher,'launcher');
 source=!compile && source===original ? stockEntry(original) : compileEntry(original,source,resourceImports());
 function replace(a,b){const i=unique(source,a);source=source.slice(0,i)+b+source.slice(i+a.length)}
 // Serve the console paired with the running engine even for an older data directory.
 if(prior)replace("from './space-tools.js'",'from '+JSON.stringify(pathToFileURL(join(stock,'src/space-tools.js')).href));
 const oldConsole = !prior && !packaged && existsSync(join(root,'public/console.html')) &&
    ['02cddb0a28c0e8d7bd6cb362c17d0e1cff053d3bd8a7a6e67f00726f20b21e6e',
     '7a81eebab17969440b14e2fa8ea6bddd30532a547c44270fb71b52d8379bb97c',
     '3ad11b458701019546fa03d7a04c886ef6cda204cbd5f7bbd444eb967091ec19'].includes(digest(read(root,'public/console.html')));
if(prior || oldConsole)replace("path.join(ROOT, 'public', 'console.html')",JSON.stringify(join(stock,'public/console.html')));
 // Keep local media customizations and every other downloader unchanged.
 const helper='src/safe-fetch.js';
 const faceBlock=section(original,'  async function fetchFaceMedia(media) {','  async function resolveMediaList(mediaList) {');
 if(source.includes(faceBlock) && existsSync(join(root,helper)) &&
    legacyFaceFetchers.has(digest(read(root,helper)))){
   const loader=JSON.stringify(pathToFileURL(join(stock,helper)).href);
   replace(faceBlock,faceBlock.replace('await safeFetchBuffer(String(face.url)',
     'await (await import('+loader+')).safeFetchBuffer(String(face.url)'));
 }
 const vision=section(original,'  async function resolveMediaList(mediaList) {','  async function fetchMediaData(mediaList) {');
 if(source.includes(vision)){
   replace(vision,`  async function resolveMediaList(mediaList,valid) {
    return (${visionParts.toString()})(mediaList,{fetchFace:fetchFaceMedia,fetchImage:fetchOneBotImage,
      core,maxCount:MAX_MEDIA_COUNT,maxBytes:MAX_MEDIA_BYTES,valid});
  }
`);
   replace('      const imageParts = await resolveMediaList(opts.media);',`      const epoch=wakeState?.mediaEpoch;
      const loaded=typeof loadPhoto==='function'?await loadPhoto(opts.media):null;
      if(epoch!==wakeState?.mediaEpoch||wakeBlocked()||!sessionAllowed(key))return skipWake();
      const imageParts = loaded??await resolveMediaList(opts.media,()=>epoch===wakeState?.mediaEpoch);
      if(epoch!==wakeState?.mediaEpoch)return skipWake();`);
 }
 const target=realpathSync(join(root,bridge));
 const bound=realpathSync(join(root,native));
 const nativeSource=binding.replace("fileURLToPath(new URL('./dafiyu-core.node', import.meta.url))",()=>JSON.stringify(addon));
 check(nativeSource!==binding,'native path');
 const sources=new Map([[pathToFileURL(target).href,source],[pathToFileURL(bound).href,nativeSource]]);
 // Fast replies narrow the initial retrieval. Keep the callback local to this turn.
 const injection='src/memory/inject.js', retrieval='src/memory/retrieve.js';
 function matchingSource(file){
   if(!existsSync(join(root,file)))return;
   const text=read(root,file);
   if(packaged||text===read(stock,file))return text;
 }
 const injectionSource=matchingSource(injection);
 const retrievalSource=injectionSource&&matchingSource(retrieval);
 if(retrievalSource){
    const inject=injectionSource.replace('memoryInjection({ convKey, st, fallback })','memoryInjection({ convKey, st, fallback, onSelection })')
       .replace('speakerQqs: q.speakerQqs,','onSelection, speakerQqs: q.speakerQqs,');
    const retrieve=retrievalSource.replace('function retrieveMemoryForPrompt(db, {','function retrieveMemoryForPrompt(db, { onSelection,')
       .replace('if (used.length) {',`if(onSelection){
          onSelection(final=>{
            const included=new Set(String(final||'').split('\\n').map(s=>s.trim()));
            const kept=used.filter((_,n)=>included.delete(lines[n].trim()));
            try{if(kept.length)touchRecalled(db,kept,{now,config:cfg})}catch{}
            return {memoryFound:used.length,memoryUsed:kept.length};
          });
       }else if (used.length) {`);
    check(inject.includes('onSelection, speakerQqs')&&retrieve.includes('const kept=used.filter'),'recall selection');
    sources.set(pathToFileURL(realpathSync(join(root,injection))).href,inject);
    sources.set(pathToFileURL(realpathSync(join(root,retrieval))).href,retrieve);
 }
 const diaryModule='src/diary.js', diaryCode=matchingSource(diaryModule);
 const payload="core.diary(file,'save',{date,body,now,";
 if(diaryCode?.includes(payload)){
    sources.set(pathToFileURL(realpathSync(join(root,diaryModule))).href,
      diaryCode.replace(payload,payload+"account:input.account||'',conv:input.conv||'',"));
 }
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT){
   const growth='src/memory/growth-hook.js', originalGrowth=read(stock,growth);
   if(packaged||read(root,growth)===originalGrowth){
     const a=unique(originalGrowth,'    let kind = null; let topic = null; let traits = [];');
     const b=unique(originalGrowth,'    const r = recordExperience(d, {',a);
     const c=unique(originalGrowth,'    const directedAt = lastDirectiveAt.get(convKey)',b);
     const d=unique(originalGrowth,'  }, \x27noteTool\x27);',c);
     const code="import {core as growthCore} from '../native.js';\n"+originalGrowth.slice(0,a)+`    const action=growthCore.growthAction(name,String(args||''),Date.now()-(lastDirectiveAt.get(convKey)||0));
    if(!action)return;
    const {kind,topic,traits,signal,source,evidence,weight}=action;
`+originalGrowth.slice(b,c)+`    if(!weight)stats.passiveSkipped++;
    recordInterestSignal(d,{topic,kind:signal,source,convKey,note:name,weight});
    if(!weight)return;
    for(const traitKey of traits){
      const ev=addEvidence(d,{traitKey,convKey,experienceId:r.id,note:(name+' '+topic).slice(0,60),kind:evidence,source:evidence,weight});
      if(ev&&!ev.duplicate)stats.evidence++;
    }
`+originalGrowth.slice(d);
     sources.set(pathToFileURL(realpathSync(join(root,growth))).href,code);
   }
   const dsh='src/dsh-client.js', client=read(root,dsh);
   const start=unique(client,'    const endpoint = endpointOf(method);',unique(client,'  async callUnary('));
   const end=unique(client,'    this.onEnvelope(full);',start);
   const originalClient=packaged?client:read(stock,dsh);
   check(originalClient.includes(client.slice(start,end))&&client.includes('import { core,'),'DSH RPC ABI');
   sources.set(pathToFileURL(realpathSync(join(root,dsh))).href,client.slice(0,start)+`    const message=core.dshRequest(method,JSON.stringify(payload??{}),this.mintRpcId());
    this.onEnvelope(message);
    const response=await this.postJson('/api/'+message.method,message,signal,timeoutPolicy);
    const full=core.dshResponse(message.rpcId,await response.text());
`+client.slice(end));
   const hook=realpathSync(join(root,'src/memory/hook.js'));
   const hooks=readFileSync(hook,'utf8');
   check(hooks.includes('function startWorkerIfNeeded(')&&hooks.includes('function memoryConf('),'memory worker ABI');
   sources.set(pathToFileURL(hook).href,hooks+`
globalThis.__dfBridge.memoryTick=async()=>{
 const cfg=memoryConf();
 if(cfg.ingest===false||cfg.enabled===false||cfg.extract!==true)return;
 startWorkerIfNeeded(getMemoryDb(),cfg);
 await worker?.tick();
};`);
   const file=realpathSync(join(root,'src/memory/worker.js'));
   let code=read(root,'src/memory/worker.js')
     .replace('if (review.enabled !== true) return 0;', 'if (cfg.enabled === false || cfg.ingest === false || cfg.extract === false) return 0;')
     .replace('observeOnly: cfg.observeOnly','observeOnly: true')
     .replaceAll('保留待审','保留后台记录');
   const timer=unique(code,'  timer = setInterval(tick, cfg.intervalMs);');
   const ret=unique(code,'  return { stop: () => clearInterval(timer), tick, shouldRun };',timer);
   const deadlines=code.slice(timer,ret);
   check(read(stock,'src/memory/worker.js').includes(deadlines),'worker timer ABI');
   // The Rust clock is independent of worker recycling. Preserve the old default
   // timer for old configurations without an explicit extraction preference.
   code=code.slice(0,timer)+`  if(globalThis.__MEMORY_CONF__?.extract!==true){
${deadlines}  }
  const scheduled=async()=>{await tick();globalThis.__dfBridge.memoryBackoff(backoffMs)};
`+code.slice(ret).replace('clearInterval(timer), tick, shouldRun','clearInterval(timer), tick:scheduled, shouldRun');
   const tick='const r = await runExtractionCycle({ db, callModel, config: cfg, log });';
   check(code.split(tick).length===2,'extraction ABI');
   sources.set(pathToFileURL(file).href,code.replace(tick,'let r;globalThis.__dfBridge.active++;try{r=await runExtractionCycle({ db, callModel, config:cfg,log })}finally{globalThis.__dfBridge.active--}'));
 }
 return sources;
}
async function install(){
 process.env.TOKIO_WORKER_THREADS ??= '2';
 const sources=assemble(process.cwd());
 const core=createRequire(import.meta.url)(join(stock,'src/dafiyu-core.node'));
 check(core.VisionBatch && core.dshObserved && core.lowSignalTurn && core.privateContext && core.Completion?.prototype.chat && core.FullEngine && core.PromptQueue && core.renderOnebot && core.wakePacket && core.coverDirected && core.coreVersion()==='4.13.0','native ABI');
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT)check(core.dshRequest&&core.dshResponse,'DSH bindings');
 if(process.env.DAFIYU_TASK_ID){
   connect();
   if(process.env.DAFIYU_HARNESS_HOME){
     const {embeddedClient,startEmbedded,projectHome}=await import('./harness/runtime.mjs');
     const cfg=JSON.parse(read(process.cwd(),'config.json').replace(/^\uFEFF/,''));
     const base=process.env.DAFIYU_HARNESS_HOME;
     process.env.DSH_HOME=projectHome(base,process.cwd());
     delete process.env.DSH_LAUNCH_TOKEN;
     const ctl=globalThis.__dfBridge;
     ctl.cameraPreview=part=>cameraPreview(part,core);
     // The resident gateway sends this frame before it accepts new work.
     await ctl.initialAgenda;
     ctl.takeHarnessClient=Client=>{
       delete ctl.takeHarnessClient;
       // No network connection until an agent task explicitly wakes the host.
       const api=embeddedClient(Client);
       const account=process.env.DAFIYU_HARNESS_ACCOUNT==='1';
       let host,opening;
       ctl.hostPid=()=>host?.alive()?host.pid:null;
       const auth=api.ensureAuth.bind(api);
       api.ensureAuth=signal=>{
         if(!host?.alive())throw Error('内置 DSH 尚未启动');
         return auth(signal);
       };
       ctl.openHarness=()=>{
         if(opening)return opening;
         if(host?.alive())return Promise.resolve();
         ctl.active++;ctl.harnessStarting=true;ctl.changed();
         const wakeStart=performance.now();
         opening=startEmbedded(base,process.cwd(),cfg,account).then(async next=>{
           host=next;
           api.invalidateAuth();
           api.baseUrl=host.origin;
           api.auth.token=api.launchToken=host.token;
           api.tokenExplicit=true;
           if(account){
             const info=await api.callUnary('account/getState',{},AbortSignal.timeout(8000));
             if(info?.result?.value?.status!=='credential-stored')throw Error('请先在智能体页登录 DeepSeek 账号');
           }
           await ctl.onHostReady();
           if(!ctl.hostReady())throw Error('内置 DSH 接口尚未就绪');
           ctl.wakeMs=Math.round(performance.now()-wakeStart);
         }).catch(error=>{
           host?.close();host=null;
           throw error;
         }).finally(()=>{ctl.active--;opening=null;ctl.harnessStarting=false;ctl.changed()});
         return opening;
       };
       return api;
     };
   }
 }
 registerHooks({load(url,context,next){
   if(!sources.has(url))return next(url,context);
   const source=sources.get(url);
   sources.delete(url);
   return {format:'module',source,shortCircuit:true};
 }});
}
if(process.argv[2]==='--check-contract'||process.argv[1]?.endsWith('bridge.js')){
 try{await install()}catch(e){console.error(e.message);process.exit(78)}
}

// Limit the model copy of large camera photos only. Preserve tall screenshots,
// unknown formats and originals in the media store.
function hasCameraTag(exif){
 if(!exif||exif.length<16)return false;
 const le=exif.toString('ascii',6,8)==='II';
 const short=i=>le?exif.readUInt16LE(i):exif.readUInt16BE(i);
 const long=i=>le?exif.readUInt32LE(i):exif.readUInt32BE(i);
 if(short(8)!==42)return false;
 const start=6+long(10);
 if(start<14||start+2>exif.length)return false;
 const count=short(start);
 if(count>512||start+2+12*count>exif.length)return false;
 for(let n=0;n<count;n++){
  const pos=start+2+n*12;
  // IFD0 Model, ASCII. Unknown or malformed metadata never triggers resizing.
  if(short(pos)===0x110&&short(pos+2)===2&&long(pos+4)>1)return true;
 }
 return false;
}
export async function cameraPreview(part,core){
 if(part?.mediaType!=='image/jpeg'||typeof part.data!=='string'||part.data.length<131072)return part;
 try{
  const bytes=Buffer.from(part.data,'base64');
  const size=core.imageDimensions(bytes);
  if(!size)return part;
  const {width:w,height:h}=size,area=w*h;
  if(area<3600000||area>20000000||Math.max(w,h)/Math.min(w,h)>1.8)return part;
  // EXIF camera tags are a conservative gate, not a guarantee of legibility.
  // A phone screenshot commonly has JPEG encoding but no camera tags.
  if(!bytes.subarray(0,65536).includes(Buffer.from([69,120,105,102,0,0])))return part;
  const sharp=createRequire(import.meta.url)('./harness/node_modules/sharp');
  const input=sharp(bytes,{limitInputPixels:20000000,failOn:'error'});
  const meta=await input.metadata();
  if(meta.format!=='jpeg'||meta.width!==w||meta.height!==h||!hasCameraTag(meta.exif)||meta.pages>1||
     meta.space!=='srgb'||meta.depth!=='uchar')return part;
  const output=await input.rotate().resize({width:1920,height:1920,fit:'inside',withoutEnlargement:true})
   .jpeg({quality:90,chromaSubsampling:'4:4:4'}).toBuffer();
  if(output.length>=bytes.length)return part;
  return {...part,data:output.toString('base64')};
 }catch{return part}
}

// Scope media to this conversation and session. Never cache arbitrary URLs,
// unsuccessful fetches or bytes beyond the request. Dedup by contents too.
export async function visionParts(list, {fetchFace,fetchImage,core,maxCount,maxBytes,valid}) {
  const parts=[], byRef=new Map(), batch=new core.VisionBatch(maxBytes);
  const note=text=>parts.push({type:'text',text});
  for(let i=0;i<Math.min(list.length,maxCount);i++){
    const m=list[i];
    if(!m || typeof m!=='object')continue;
    const face=m.kind==='face', label=(face||m.kind==='sticker'?'表情':'图片')+(i+1);
    const ref=JSON.stringify(m);
    const prior=byRef.get(ref);
    const data=prior ? null : await (face?fetchFace:fetchImage)(m);
    if(!valid())return [];
    const desc=prior?.desc??String(data?.text||m.summary||'').replace(/[\x00-\x1f]/g,' ').slice(0,96);
    const title='['+label+(desc?' · 附带说明「'+desc+'」':'')+']';
    if(prior){note(title+'（与'+prior.label+'相同）');continue}
    const buf=data?.buffer;
    if(!buf?.length){note(title+'（未取得图像，仅有说明）');continue}
    if(buf.length>maxBytes){note(title+'（超过大小上限）');continue}
    const check=batch.inspect(buf,label);
    if(check.overflow){note(title+'（图片总大小超限）');continue}
    byRef.set(ref,{label:check.duplicate||label,desc});
    if(check.duplicate){note(title+'（与'+check.duplicate+'相同）');continue}
    note(title+(check.long ?
      ' 长图，请从上往下分段阅读，优先看与当前问题有关的文字。看不清的数字不要猜。':''));
    parts.push({type:'image',mediaType:data.mimeType||(face?'image/png':'image/jpeg'),data:buf.toString('base64')});
  }
  if(list.length>maxCount)note('另有 '+(list.length-maxCount)+' 张超过上限，已跳过。');
  return parts;
}
