// Injected into the authenticated bridge closure by the offline compiler.
export function actionGate(){
 const receipts=new WeakMap();
 const drafts=new WeakMap();
 function diaryPlan(key,st,text,inbound){
  if(!cfg.ownerQQ||key!=='private:'+cfg.ownerQQ||!selfUserId||inbound?.isOwner===false||inbound?.recalled||inbound?.hasForward||
    inbound?.hasMedia||inbound?.quote||inbound?.replyToMessageId||text.length>512||
    cfg.socialV2?.diary?.enabled===false||!v2ToolEnabled('diary'))return '';
  if(st.dialogWork&&(st.dialogWork.key!==key||st.dialogWork.account!==String(selfUserId)))return '';
  const rows=(st.recentMessages||[]).slice(-33).filter(m=>m&&m!==inbound&&(!inbound?.seq||m.seq!==inbound.seq)).slice(-32)
    .map(m=>({isSelf:!!m.isSelf,seq:m.seq,time:m.time,recalled:!!m.recalled,hasMedia:!!m.hasMedia||!!m.media?.length,
      hasForward:!!m.hasForward,plain:String(m.plain||m.text||'').slice(0,512)}));
  return core.diaryPlan(text,rows,inbound?.time||Date.now());
 }
 function today(offset=0){
  const d=new Date(Date.now());
  if(offset)d.setDate(d.getDate()-offset);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
 }
 function topic(key,st,text,inbound,plan=diaryPlan(key,st,text,inbound)){
  if(plan?.intent==='write')return 'diary';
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
  if(!entry||entry.account!==String(selfUserId)||entry.wake!==wake||entry.token!==st.agentToken||entry.sid!==sid){
   const m=st.unread?.findLast(m=>!m.isSelf&&!m.recalled)||
     st.recentMessages?.findLast(m=>!m.isSelf&&!m.recalled);
   const input=String(m?.plain||m?.text||''),plan=diaryPlan(key,st,input,m);
   entry={account:String(selfUserId),attempted:new Set(),wake,sid,token:st.agentToken,confirmed:new Set(),
     trigger:m,plan,diary:!!plan,topic:topic(key,st,input,m,plan)};
   receipts.set(st,entry);
  }
  if(entry.trigger?.recalled || Date.now()-wake>30*60*1000)return;
  return entry;
 }
 // Only the original wake may acknowledge an operation. An ambiguous
 // network result never grants a second public write in the same turn.
 function begin(key,kind,send){
  const entry=turn(key);
  if(!entry){send({ok:false,error:'没有当前会话的有效操作凭据。'},409);return false;}
  if(entry.attempted.has(kind)){
   send({ok:false,error:'本轮已提交过这个操作，请核实结果，勿重复发送。'},409);
   return false;
  }
  entry.attempted.add(kind);
  return true;
 }
 function valid(kind,obj){
  if(obj?.ok!==true||obj.duplicate||obj.dryRun||['pending','unknown','failed'].includes(obj.delivery))return false;
  const id=value=>typeof value==='number'?Number.isSafeInteger(value)&&value!==0:
    typeof value==='string'&&!!value.trim()&&!/^0+$/.test(value.trim());
  switch(kind){
   case 'draw':return obj.sent===true&&id(obj.messageId);
   case 'sticker':return obj.sent===1&&obj.failed===0;
   case 'song':return id(obj.messageId)||id(obj.fileId);
   case 'voice':return id(obj.messageId);
   case 'diary':return !!obj.entry?.date;
   case 'post':return id(obj.tid);
   case 'signature':return typeof obj.signature==='string'&&!!obj.signature.trim();
   default:return true;
  }
 }
 function capture(key,kind,send){
  const entry=turn(key);
  const report=(obj,status=200,...args)=>{
   if(entry&&entry===turn(key)&&status===200&&valid(kind,obj)){
    if(kind==='diary')entry.diaryDate=obj.entry?.date;
    entry.confirmed.add(kind);
    if(kind==='song'&&obj.delivery!=='file')entry.confirmed.add('voice');
   }
   if(kind==='post'&&obj?.ok===true&&!valid(kind,obj)&&!obj.duplicate)
    return send({ok:false,delivery:'unknown',error:'网关没有返回说说编号，无法确认结果，请勿重发。'},409);
   return send(obj,status,...args);
  };
  report.current=()=>!!entry&&entry===turn(key);
  return report;
 }
 function blocked(key,messages){
  const entry=turn(key);
  const text=messages.join('');
  if((entry?.diary||text.includes('日记'))&&core.diaryClaim(text)){
   if(entry?.plan?.intent==='clarify')return true;
   const date=/今天|今日/.test(text)?today():/昨天|昨晚|昨日/.test(text)?today(1):/前天|前晚|前日/.test(text)?today(2):entry?.plan?.date||today();
   if(!entry?.confirmed.has('diary')||entry.diaryDate!==date)return true;
  }
  return core.actionClaims(text,entry?.topic||'').some(k=>!entry?.confirmed.has(k));
 }
 function guide(key,st){
  if(!st||!key.startsWith('private:'))return '';
  const m=st.unread?.findLast(m=>!m.isSelf&&!m.recalled&&!m.answeredBy);
  if(!m||m.hasForward||m.quote||m.replyToMessageId)return '';
  const input=String(m.plain||m.text||'');
  const plan=diaryPlan(key,st,input,m),scope=topic(key,st,input,m,plan);
  if(scope==='diary')return '\n【本轮私人日记】对方在提醒你写自己的日记。目标日期为'+plan.date+'，请严格按此日期获取素材和保存。是否写、内容和篇幅由你决定。愿意写就在本轮使用 qq_diary_write，素材可选用 qq_diary_context，先等成功回执再回复。不愿写就坦白说，不要声称正在写、让对方等或假装写完。不要把日记正文发到 QQ。';
  const tools={signature:'改自己的签名用 qq_set_signature(text)，最多60字',post:'发自己的空间说说用 qq_post_qzone(content)',social:'改自己的签名用 qq_set_signature(text)，发说说用 qq_post_qzone(content)'};
  if(!tools[scope])return '';
  return '\n【本轮工具】'+tools[scope]+'。先看对方原意，提醒、询问和闲聊不能当作发布许可。明确希望你做并且你愿意，就在本轮先调用对应工具，收到结果再回复，不要只说马上去做。对方让你自己定内容就自己写，不泄露私聊和身份。追问不要重发，失败如实说，不想做也可以直说。';
 }
 const handled=new WeakSet();
 const pending=new WeakMap();
 function enabled(key,kind){
  return !socialV2.paused&&cfg.socialV2?.enabled!==false&&sessionAllowed(key)&&
    v2ToolEnabled(kind==='post'?'postQzone':'setSignature')&&
    (kind!=='post'||cfg.socialV2?.qzone?.enabled!==false);
 }
 function quota(st,kind,at){
  const post=kind==='post',field=post?'qzoneTimes':'signatureTimes';
  const settings=cfg.socialV2?.[post?'qzone':'signature']||{};
  const times=Array.isArray(st[field])?st[field].filter(t=>Number.isFinite(t)&&at-t<86400000):[];
  const max=Number(settings.maxPerDay??0),gap=post?Number(settings.minIntervalMs??0):0;
  if(!Number.isFinite(max)||!Number.isFinite(gap)||(max>0&&times.length>=max)||
     (times.length&&at-times.at(-1)<Math.max(0,gap)))return null;
  return {times,field};
 }
 function ready(key,st,m,kind){
  return !!cfg.ownerQQ&&key==='private:'+cfg.ownerQQ&&enabled(key,kind)&&v2ToolEnabled('sendMessage')&&
    socialV2.conversations.get(key)===st&&st.lastUnreadSeq===m.seq&&st.unread?.length===1&&st.unread[0]===m&&
    !m.isSelf&&m.isOwner&&!m.recalled&&!m.answeredBy&&!m.hasMedia&&!m.hasForward&&!m.quoteTargetIsSelf&&
    Number.isSafeInteger(m.seq)&&m.seq>0&&Date.now()-m.time>=0&&Date.now()-m.time<60000;
 }
 const stampFor=(account,kind,m)=>m?.messageId?account+':'+kind+':'+m.messageId:'';
 const attempted=(st,stamp)=>!!stamp&&Array.isArray(st.socialAttempts)&&st.socialAttempts.includes(stamp);
 function prepareSocial(key,st,m,event,text,kind){
  if(!['post','signature'].includes(kind)||!ready(key,st,m,kind)||!st.agentToken||!selfUserId||
    event.message_type!=='private'||String(event.user_id)!==String(cfg.ownerQQ)||String(event.sender?.user_id)!==String(cfg.ownerQQ)||
    String(event.self_id)!==String(selfUserId)||!m.messageId||String(event.message_id??event.msg_id)!==String(m.messageId)||
    !Array.isArray(event.message)||event.message.length!==1||event.message[0]?.type!=='text'||
    event.message[0].data?.text?.trim()!==text||m.plain?.trim()!==text||
    m.quote||m.replyToMessageId)return false;
  // A replay after sleep or timeout must not pay for another draft or wake DSH.
  if(attempted(st,stampFor(String(selfUserId),kind,m))){
   consume(st,m);
   saveSocialV2State(true,key);
   return 'duplicate';
  }
  if(!quota(st,kind,Date.now())||isConversationBusyV2(key,st))return false;
  const role=readRoleState().role;
  if(role&&role!=='大肥鱼')return false;
  const task=core.socialDraft(kind,text);
  if(!task)return false;
  drafts.set(m,{...task,account:String(selfUserId)});
  pending.set(m,{role,token:st.agentToken,sid:state.sessions[key],wake:st.wakeConfig?.lastWakeAt});
  return true;
 }
 // A fast task can only be created in this closure for an authenticated
 // incoming owner message. HTTP callers always pass the original agent gate.
 async function publish(kind,body,authorize,sendJson,fast){
  const post=kind==='post',key=String(body.key??'').trim();
  const content=String((post?body.content:body.text)??'').trim();
  const allowed=()=>authorize(key,post?'postQzone':'setSignature',post?'qq_post_qzone':'qq_set_signature');
  const deny=(error,status=409)=>sendJson({ok:false,error},status);
  if(!key||!content||content.length>(post?1000:60))return deny('请核对会话、文字及长度',400);
  if(!allowed())return;
  if(!enabled(key,kind))return deny('工具已暂停或权限已变更',403);
  const st=socialV2.conversations.get(key),account=String(selfUserId);
  const report=fast?sendJson:capture(key,kind,sendJson);
  const current=()=>st&&socialV2.conversations.get(key)===st&&account===String(selfUserId)&&
     enabled(key,kind)&&(fast?fast.current():report.current());
  if(!current())return deny('会话已变化，已取消操作');
  if(!quota(st,kind,Date.now()))return deny('已达到操作次数或间隔限制',429);
  let submitted=false;
  try{
   const params=post?{content}:{personal_note:content};
   if(!post){
    const login=await bot.request('get_login_info');
    const name=String(login?.data?.nickname||'').trim();
    if(!name||String(login.data.user_id)!==account)return deny('无法核对当前账号及昵称，未修改签名');
    params.nickname=name;
   }else if(body.imageId){
    const ref=String(body.imageId).trim();
    const entry=findSticker(stickerEntries,ref)||findSticker((await syncStickerLibrary(false))?.entries??stickerEntries,ref);
    const fetched=entry?.url&&await safeFetchBuffer(entry.url,MAX_MEDIA_BYTES,{allowPorts:MEDIA_FETCH_ALLOW_PORTS});
    if(!fetched?.buffer?.length||fetched.buffer.length>1024*1024)return deny('配图不可用，未发布');
    params.images=['base64://'+fetched.buffer.toString('base64')];
   }
   if(!allowed())return;
   if(!current())return deny('会话已变化，已取消操作');
   if(post){
    const right=cfg.socialV2?.qzone?.ugcRight;
    if(right!=null){
     if(![1,4,16,64,128].includes(Number(right)))return deny('说说可见范围无效');
     params.ugc_right=Number(right);
    }
   }
   const at=Date.now(),limit=quota(st,kind,at);
   if(!limit)return deny('已达到操作次数或间隔限制',429);
   const m=fast?.m??turn(key)?.trigger;
   const stamp=stampFor(account,kind,m);
   if(attempted(st,stamp))return deny('该消息已经提交过，请先核实');
   if(!fast&&!begin(key,kind,sendJson))return;
   if(stamp)st.socialAttempts=[...(Array.isArray(st.socialAttempts)?st.socialAttempts:[]).slice(-31),stamp];
   st[limit.field]=[...limit.times,at];
   if(fast)consume(st,m);
   // Reserve quota and record the attempt before the network call, including
   // for timeouts. Restarting the adapter must not replay a public write.
   saveSocialV2State(true,key);
   submitted=true;
   const res=await bot.request(post?'send_qzone_msg':'set_qq_profile',params);
   if(res?.status!=='ok'||res.retcode!==0)return deny('网关未确认成功，请先核实结果',502);
   const result=post?{ok:true,content,tid:res.data?.tid}:{ok:true,signature:content};
   if(!valid(kind,result))return deny('未收到有效编号，无法确认结果，请勿重发');
   appendActivity(key+' [reserved2] '+(post?'说说已提交':'签名已更新'));
   return report(result);
  }catch{
   return deny(submitted?'结果未确认，请勿重复操作':'操作已中止，未提交',500);
  }
 }
 function consume(st,m){
  handled.add(m);
  m.answeredBy='tool';
  st.unread=st.unread.filter(row=>row.seq!==m.seq);
 }
 async function finishSocial(key,st,m,draft,raw){
  const prior=pending.get(m);
  pending.delete(m);
  const kind=draft.kind,post=kind==='post';
  const current=()=>prior&&drafts.get(m)===draft&&draft.account===String(selfUserId)&&
    prior.role===readRoleState().role&&prior.token===st.agentToken&&prior.sid===state.sessions[key]&&prior.wake===st.wakeConfig?.lastWakeAt&&
    ready(key,st,m,kind)&&!isConversationBusyV2(key,st);
  if(!current())return '';
  handled.add(m);
  const decision=core.socialContent(kind,raw);
  if(!decision)return '这次没想好合适的内容，就先不动啦。';
  if(!decision.publish)return post?'这次我想先不发说说。':'这次我想保留原来的签名。';
  let result;
  await publish(kind,{key,[post?'content':'text']:decision.text},current,
    (obj,status=200)=>{result={...obj,status}},{m,current});
  if(draft.account!==String(selfUserId)||prior.token!==st.agentToken||
     !enabled(key,kind)||!v2ToolEnabled('sendMessage')||m.recalled||st.lastUnreadSeq!==m.seq)return '';
  if(valid(kind,result))return post?'这条说说发好啦。':'签名换好啦。';
  if(result?.status===429)return '现在还没到能再操作的时间，先等一会儿吧。';
  return '这次没能确认结果，先别重复操作，去 QQ 看一下吧。';
 }
 function prepareDiary(key,st,m,event,text){
  if(!m.isOwner||String(event.user_id)!==String(cfg.ownerQQ)||String(event.self_id)!==String(selfUserId)||
     !Number.isSafeInteger(m.seq)||st.lastUnreadSeq!==m.seq||st.unread?.length!==1||cfg.socialV2?.diary?.autoSend||
     !v2ToolEnabled('sendMessage')||!sessionAllowed(key))return false;
  const rows=st.recentMessages.filter(x=>x!==m&&x.seq!==m.seq).slice(-120).map(x=>({
    seq:x.seq,time:x.time,plain:x.plain||x.text,isSelf:!!x.isSelf,isOwner:!!x.isOwner,
    recalled:!!x.recalled,hasMedia:!!x.hasMedia||!!x.media?.length,hasForward:!!x.hasForward
  }));
  const task=core.diaryDraft({text,rows,now:m.time||Date.now(),seq:m.seq,account:String(selfUserId),key,
    card:String(roleRawContent()||'').slice(0,1600)});
  if(!task)return false;
  drafts.set(m,task);
  return true;
 }
 return {topic,begin,capture,blocked,guide,prepareDiary,prepareSocial,finishSocial,publish,handled,drafts,plan:key=>{const e=turn(key);return e?.plan||(!e&&receipts.get(socialV2.conversations.get(key))?.diary?{intent:'clarify'}:null)}};
}
