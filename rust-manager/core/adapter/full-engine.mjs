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
export function assemble(root){
 const original=read(stock,bridge);
 let source=read(root,bridge);
 const prior=previousEntries.has(createHash('sha256').update(source).digest('hex'));
 if(prior)source=original;
 check(!source.includes('let currentMode ='),'retired routing');
 const addon=join(stock,'src/dafiyu-core.node');
 const binding=read(stock,native);
 const local=read(root,native);
 check(local===binding||['4.1.0','4.2.0','4.3.0','4.4.0','4.5.0','4.6.0','4.7.0','4.8.0'].some(v=>local===binding.replace("core.coreVersion() !== '4.9.0'","core.coreVersion() !== '"+v+"'")),'bindings');
 check(read(root,'scripts/start-bridge.mjs')===read(stock,'scripts/start-bridge.mjs'),'launcher');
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
 replace('  const queued = new Map();',`  const engine = new core.FullEngine();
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
replace('m.recalled = true;', 'm.recalled = true; st.dialogWork = null;');
replace("String(roleRawContent() || '').slice(0, Number(conf.roleChars) || 4000)", "String(roleRawContent() || '').slice(0, isPrivate && Number.isSafeInteger(inbound.seq) ? 65536 : Number(conf.roleChars) || 4000)");
block('      const relationLine =','      const modelStart =','      const memoryText = memoryTextForPrompt(key, st);\n','  async function runFastReply(');
 block('      const body = JSON.stringify({','      let traceModel, resp;',`      const params = {
        model:conf.model||'deepseek-chat',stream:!!streaming,role:roleName||'',card:roleCard,owner:isOwner,private:isPrivate,
        memory:memoryText?memoryText.slice(0,Number(conf.memoryChars)||800):'',
        summary:st.summary?String(st.summary).slice(0,400):'',
        history,text,sender:event?.sender?.card||event?.sender?.nickname||'群友'
      };
      if(isPrivate && Number.isSafeInteger(inbound.seq)) {
        const recentMessages=(st.recentMessages||[]).slice(-60).map(({seq,isSelf,text,plain,recalled,time})=>({seq,isSelf:!!isSelf,text,plain,recalled:!!recalled,time}));
        const limits={historyCount:conf.historyCount,roleChars:conf.roleChars,memoryChars:conf.memoryChars};
        Object.assign(params,core.privateContext({state:{recentMessages,summary:st.summary,dialogWork:st.dialogWork,
            memberImpressions:{'私聊':{traits:st.memberImpressions?.['私聊']?.traits||[]}}},
          limits,text,key,account:String(event?.self_id||selfUserId||''),seq:inbound.seq,now:Date.now(),
          owner:isOwner,card:roleCard,memory:String(memoryText||'').split('【对群友的印象】')[0]}));
      }
      const body = native ? undefined : engine.completionBody(params);
`,'  async function runFastReply(');
 replace('          traceModel=await request.request(baseUrl,conf.apiKey,body,deadline);',
    '          traceModel=await request.chat(baseUrl,conf.apiKey,params,deadline);');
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
 block('      if (kind === \'private\' && await tryOwnerCoverRequest','      appendActivity(`${key} [reserved2] 消息已入未读',`      let last='start', handled=false;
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
 block("    if (conf.enabled === false || !conf.apiKey) return false;","    // Reserve before waiting",`    const text=String(plainContent||'').trim();
    const isPrivate=key.startsWith('private:');
    const limit=isPrivate?(Number(conf.maxCharsPrivate)||160):(Number(conf.maxChars)||120);
    if(!core.fullFastCandidate(text,isPrivate,conf.enabled!==false,!!conf.apiKey,limit,!!inbound.hasMedia,!!inbound.hasForward))return false;
`,'  async function tryFastReply(');
 block("      let out = String(data?.choices?.[0]?.message?.content","      if (!out) throw new Error('empty reply');",
  "      const out=native?traceModel.reply:core.formatReply(String(data?.choices?.[0]?.message?.content||''));\n",'  async function runFastReply(');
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
 function stockSection(a,b){
   const i=unique(original,a),j=original.indexOf(b,i+a.length);
   check(j>i,a);return original.slice(i,j);
 }
 const replay=stockSection('    if (isTimerWakeReason(item.reason)) {','  function setupSleepTimerV2(');
 if(source.includes(replay))replace(replay,`    const action=core.replayWake(String(item.reason||''),Number(item.seq),
      Array.isArray(st.unread)?st.unread.filter(Boolean).map(m=>Number(m.seq)):[]);
    if(action==='sleep')setupSleepTimerV2(key);
    else if(action==='reply')scheduleReplyCheckV2(key);
    else if(action==='timer'||action==='replayed')scheduleWakeV2(key,item.reason);
    log('[reserved2] '+key+' 积压唤醒 '+item.reason+' 处理结果 '+action);
    return {reason:item.reason,action:action==='skipped'||action==='replayed'?action:'timer'};
  }

`);
 const proactive=stockSection('      const idleThreshold = Number(p.idleThresholdMs) || 15 * 60 * 1000;',"        void sendWakePromptV2(key, 'proactiveCheck')");
 if(source.includes(proactive))replace(proactive,`      const now=Date.now();
      const hasThought=Array.isArray(st.pendingThoughts)&&st.pendingThoughts.some(t=>t&&(!t.expiresAt||now<Number(t.expiresAt)));
      let recentPosts=0;
      for(const m of st.recentMessages||[])if(m?.isSelf&&now-Number(m.time||0)<3600000&&++recentPosts>=5)break;
      const chance=core.proactiveChance(Number(p.probability),now-(st.lastIncomingAt||0),
        Number(p.idleThresholdMs)||900000,hasThought,!!st.lastAiReplyAt&&now-Number(st.lastAiReplyAt)<1800000,
        new Date(now).getHours(),recentPosts);
      if(chance>0&&Math.random()<chance&&!isConversationBusyV2(key,st)){
`);
 const preSleep=stockSection('          const quiet = (replyWait || (arrived && quietMs > 0))','          // Each buffer is governed by its own tool switch');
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
 const waiting=stockSection('          const start = Date.now();\n          let arrived = false;', '          const waitedMs = Date.now() - start;');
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
 const mediaRead=stockSection('    const byRef = messageMediaStore.get(key);','  function clampGapV2(');
 const mediaWrite=stockSection('      let mediaByRef = messageMediaStore.get(key);','    // 引用对象是机器人自己时');
 const mediaRecall=stockSection('    const media = messageMediaStore.get(canonical);','    for (const m of originals) {');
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
 const fetchBlock=stockSection('  async function fetchMediaData(mediaList) {','  function findMessageMedia(');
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
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT)source=adapt(source);
 // Serve the console paired with the running engine even for an older data directory.
 if(prior)replace("from './space-tools.js'",'from '+JSON.stringify(pathToFileURL(join(stock,'src/space-tools.js')).href));
 const oldConsole = existsSync(join(root,'public/console.html')) &&
    createHash('sha256').update(read(root,'public/console.html')).digest('hex')==='7a81eebab17969440b14e2fa8ea6bddd30532a547c44270fb71b52d8379bb97c';
if(prior || oldConsole)replace("path.join(ROOT, 'public', 'console.html')",JSON.stringify(join(stock,'public/console.html')));
 // Keep local media customizations and every other downloader unchanged.
 const helper='src/safe-fetch.js';
 const faceBlock=stockSection('  async function fetchFaceMedia(media) {','  async function resolveMediaList(mediaList) {');
 if(source.includes(faceBlock) && existsSync(join(root,helper)) &&
    legacyFaceFetchers.has(createHash('sha256').update(read(root,helper)).digest('hex'))){
   const loader=JSON.stringify(pathToFileURL(join(stock,helper)).href);
   replace(faceBlock,faceBlock.replace('await safeFetchBuffer(String(face.url)',
     'await (await import('+loader+')).safeFetchBuffer(String(face.url)'));
 }
 const target=realpathSync(join(root,bridge));
 const bound=realpathSync(join(root,native));
 const nativeSource=binding.replace("fileURLToPath(new URL('./dafiyu-core.node', import.meta.url))",()=>JSON.stringify(addon));
 check(nativeSource!==binding,'native path');
 const sources=new Map([[pathToFileURL(target).href,source],[pathToFileURL(bound).href,nativeSource]]);
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT){
   const growth='src/memory/growth-hook.js', originalGrowth=read(stock,growth);
   if(read(root,growth)===originalGrowth){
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
   const originalClient=read(stock,dsh);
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
   let code=read(root,'src/memory/worker.js');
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
function install(){
 process.env.TOKIO_WORKER_THREADS ??= '2';
 const sources=assemble(process.cwd());
 const core=createRequire(import.meta.url)(join(stock,'src/dafiyu-core.node'));
 check(core.privateContext && core.Completion?.prototype.chat && core.FullEngine && core.PromptQueue && core.renderOnebot && core.wakePacket && core.coverDirected && core.coreVersion()==='4.9.0','native ABI');
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT)check(core.dshRequest&&core.dshResponse,'DSH bindings');
 if(process.env.DAFIYU_TASK_ID)connect();
 registerHooks({load(url,context,next){
   if(!sources.has(url))return next(url,context);
   const source=sources.get(url);
   sources.delete(url);
   return {format:'module',source,shortCircuit:true};
 }});
}
if(process.argv[2]==='--check-contract'||process.argv[1]?.endsWith('bridge.js')){
 try{install()}catch(e){console.error(e.message);process.exit(78)}
}
