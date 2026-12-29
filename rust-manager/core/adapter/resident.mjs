// Only used by the opt-in Rust resident engine, over inherited anonymous
// stdio pipes. The real OneBot connection and public listener belong to Rust.
import {createInterface} from 'node:readline';
import {queueSpaceItems} from './qq-bridge/src/space-tools.js';
import {readFileSync,existsSync,renameSync,unlinkSync} from 'node:fs';

// A pre-sleep observation is never a prerequisite for the first image reply.
export function pendingPrivateImage(key,st,incoming){
 if(!key.startsWith('private:'))return false;
 const last=st.recentMessages?.at(-1);
 return !!(last&&incoming(last)&&!last.recalled&&!last.answeredBy&&last.time>(st.lastAiReplyAt||0)&&
   last.media?.some(m=>m.kind==='image')&&st.unread?.some(m=>m.seq===last.seq));
}
export function adapt(source){
 function change(a,b){
   if(!source.includes(a)||source.indexOf(a)!==source.lastIndexOf(a))throw Error('resident ABI: '+a.slice(0,36));
   source=source.replace(a,()=>b)
 }
 change("import { noteGrowthMessage,", "import { evaluateNow as evaluateGrowthNow, noteGrowthMessage,");
 change('        growthHooks?.startGrowthLoop?.();','        // The resident scheduler owns growth deadlines.');
 change('  function maybeAutoSticker(key) {','  function maybeAutoSticker(key,selected=false) {');
 change('    if (!(Math.random() < (Number.isFinite(p) ? p : 0.35))) return;','    if (!selected && !(Math.random() < (Number.isFinite(p) ? p : 0.35))) return;');
 change("const replyWait = body.purpose === 'reply';","let replyWait = body.purpose === 'reply';");
 change('const timeoutMs = Math.min(maxMs, Math.max(minMs, Math.round(Number(body.timeoutMs) || defaultMs)));',
   'let timeoutMs = Math.min(maxMs, Math.max(minMs, Math.round(Number(body.timeoutMs) || defaultMs)));');
 change('const quietMs = Math.min(maxQuietMs, Math.max(minQuietAfterNewMs, Math.round(rawQuietMs) || 0));',
   `let quietMs = Math.min(maxQuietMs, Math.max(minQuietAfterNewMs, Math.round(rawQuietMs) || 0));
          const imagePending=(${pendingPrivateImage.toString()});
          let imageWait=false;
          const prioritizeImage=(elapsed)=>{
            if(imageWait || !req.headers['x-agent-token'] || !imagePending(key,st,agentIncoming))return;
            imageWait=true;
            replyWait=true;
            timeoutMs=Math.min(timeoutMs,elapsed+1200);
            quietMs=Math.min(quietMs,800);
          };
          prioritizeImage(0);`);
 // A second photo may arrive while the previous turn is already observing.
 // Keep the original watermark and deadline. Never grant sleep credit for it.
 const arrival='              const seq=arriving();';
 if(source.includes(arrival))change(arrival,arrival+`
              if(seq>baseline&&!imageWait)prioritizeImage(Date.now()-start);`);
 change('const replyLine = ', "const replyLine = ("+pendingPrivateImage.toString()+")(key,st,agentIncoming) ? '【私聊图片首答】先直接回应刚收到的图片。不要先调用等待工具，回复后再按正常规则观察或潜水。\\n\\n' : ");
 // Do not sync hundreds of stickers on each short-lived task. All actual
 // sticker consumers call syncStickerLibrary on demand, preserving manual sync.
 source=source.replace(/^[ \t]*syncStickerLibrary\(true\)\.catch\(.*?启动预热表情库失败.*?;\r?$/m,'');
 change('  acquireLock();','  // Rust holds the exclusive project lock.');
 change('    webSocket: Socket,','    webSocket: globalThis.__dfBridge.Socket,');
 change('    const boundPort = server.address()?.port ?? port;','    const boundPort = port;');
 change("server.listen(port, '127.0.0.1', () => {","server.listen(globalThis.__dfBridge.pipe, () => { globalThis.__dfBridge.listening(server);");
 change('    void syncTokenToFile();','    // The gateway session belongs to the resident engine.');
 change('    st.replyCheckTimer = setTimeout(() => {','    st._replyAt=Date.now()+delay;\n    st.replyCheckTimer = setTimeout(() => {');
 change('    st.proactiveTimer = setTimeout(() => {',`    const actualDelay=globalThis.__dfBridge.delay(key,delay);
    st._nextCheck=Date.now()+actualDelay;
    st.proactiveTimer = setTimeout(() => {`);
 const start=source.indexOf('    st._nextCheck='),end=source.indexOf('  function ',start);
 const part=source.slice(start,end);
 if(!part.includes('}, delay)'))throw Error('proactive ABI');
 source=source.slice(0,start)+part.replace('}, delay)','}, actualDelay)')+source.slice(end);
 change('  async function handleIncoming(kind, id, event, cfg) {',`  async function handleIncoming(kind,id,event,cfg){
    globalThis.__dfBridge.active++;
    try{return await processEvent(kind,id,event,cfg)}
    finally{globalThis.__dfBridge.active--;globalThis.__dfBridge.changed()}
  }
  async function processEvent(kind, id, event, cfg) {`);
 change('    checkDsh();\n    setInterval(checkDsh, 5000);','    const first=checkDsh();\n    setInterval(checkDsh,5000);return first;');
 // Legacy projects import package.json as bundledPackage. Use the same binding
 // as the project's own status handler and reject unsupported variants up front.
 const pkg=source.match(/\bbridgeVersion:\s*(BRIDGE_PACKAGE|bundledPackage)\.version\b/)?.[1];
 if(!pkg||!(pkg==='bundledPackage'?/\bimport\s+bundledPackage\s+from\s+['"]\.\.\/package\.json['"]/:/\bconst\s+BRIDGE_PACKAGE\s*=/).test(source))throw Error('resident ABI: package metadata');
 change('  startDshWatch();',`  globalThis.__dfBridge.register({
    snapshot:()=>({
      harnessStarting:!!globalThis.__dfBridge.harnessStarting,
      harnessPid:globalThis.__dfBridge.hostPid?.()??null,
      harnessWakeMs:globalThis.__dfBridge.wakeMs??null,
      noticeStats:typeof notices!=="undefined"?notices.stats():null,
      replyEnabled:cfg.socialV2?.enabled!==false,dshReady,socialV2Paused:!!socialV2.paused,
      allowGroups:cfg.allow?.groups??[],allowPrivate:cfg.allow?.private??[],ownerQQ:cfg.ownerQQ??null,
      fastStats:{...fastStats},fastTimings:fastMetrics?.snapshot()||null,
      fullEngine:engine.snapshot(),role:readRoleState().role??null,
      roleMode:readRoleState().mode??'active',
      bridgeVersion:${pkg}.version,fixedSingingProtocol:${pkg}.dafiyuCapabilities?.fixedSinging
    }),
    fallback(event){
      const kind=event.message_type;
      const key=kind+':'+(kind==='group'?event.group_id:event.user_id);
      if(socialV2.paused||!sessionAllowed(key))return 'silent';
      const st=socialV2.conversations.get(key);
      const m=st?.unread?.find(x=>String(x.messageId)===String(event.message_id));
      if(!m||m.recalled||m.answeredBy)return m?.recalled?'recalled':'unknown';
      if(!st.bootstrapSent){st.bootstrapSent=true;saveSocialV2State();scheduleWakeV2(key,'bootstrap')}
      else{
        const reason=evaluateWakeTriggerV2(key,st,event,kind,m.text,m.plain,false);
        if(!reason)return 'silent';
        scheduleWakeV2(key,reason);
      }
      return 'scheduled';
    },
    async maintenance(list){
      for(const job of list){
        const key=job.key;
        if(!sessionAllowed(key))continue;
        if(job.usage){tokenLedger.ingestDirect(job);continue}
        const st=socialV2.conversations.get(key);
        if(!st)continue;
        if(job.inbound){
          const m=st.recentMessages.find(x=>x.messageId===job.mid);
          if(m&&!m.recalled){
            if(key.startsWith('group:'))feedSlangWindow(key,m.sender,m.plain);
            if(!job.growthDone)growthHooks?.noteGrowthMessage?.({convKey:key,senderQq:m.userId,senderName:m.sender,text:m.plain,isSelf:m.isOwner});
          }
        }
        if(socialV2.paused)continue;
        if(job.maintenance){
          const conf=cfg.socialV2?.summary??{};
          const every=key.startsWith('private:')?(conf.everyTurnsPrivate??5):(conf.everyTurns??20);
          if(st.digestDue&&!st.digestInflight)await runFastDigest(key,st);
          if(conf.enabled!==false&&st.turnsSinceSummary>=Math.max(2,Math.min(200,Number(every)||20))&&!st.summaryInflight){
            st.summaryInflight=true;
            try{await runConversationSummary(key,st)}finally{st.summaryInflight=false}
          }
        }
        if(job.sticker && Date.now()>=job.at && Date.now()-job.at<10000)maybeAutoSticker(key,true);
      }
    },
    async task(name,items){
      if(name==='restoreChecks'){
        if(socialV2.paused||cfg.socialV2?.enabled===false)return;
        for(const [key,at] of Object.entries(items)){
          const st=socialV2.conversations.get(key);
          const valid=()=>st && !st.pendingWakeTimer && !st.sleepTimer && !st.replyCheckTimer &&
            !socialV2.paused&&sessionAllowed(key);
          if(!valid()||!Number.isSafeInteger(at))continue;
          st._replyAt=at;
          st.replyCheckTimer=setTimeout(async()=>{
            st.replyCheckTimer=null;
            if(!valid()||Date.now()-at>90000)return;
            globalThis.__dfBridge.active++;
            try{await sendWakePromptV2(key,'replyCheck')}
            catch{log('[reserved2] 回复检查未完成')}
            finally{globalThis.__dfBridge.active--;globalThis.__dfBridge.changed()}
          },Math.max(10,at-Date.now()));
          st.replyCheckTimer.unref?.();
        }
        return;
      }
      if(name==='feedItems'){
        if (typeof refreshSpace === 'function') {
      if(!selfUserId && items.account) selfUserId=String(items.account);
      refreshSpace(items);
    } else globalThis.__dfBridge.queueSpaceItems(items,{
      cfg,socialV2,pendingQzonePosts,pendingQzoneComments,appendActivity,
      extractQzoneText,extractQzoneImageUrls,scheduleWakeV2
    });
    return;
      }
      if(name==='friends')await pollFriendRequestsV2();
      if(name==='feeds'){
        try{await pollQzoneFeedsV2()}finally{globalThis.__dfBridge.feedBackoff(qzoneNextAt)}
      }
      const hooksReady=dshReady||globalThis.__dfBridge.localHooksReady;
      if(name==='growth'&&hooksReady&&cfg.socialV2?.growth?.enabled!==false)await evaluateGrowthNow();
      if(name==='memory'&&hooksReady)await globalThis.__dfBridge.memoryTick();
    },
    save(stop,inspect=false){
      if(!stop&&(pendingFriendRequests.size||pendingStrangers.size||qzonePolling||
        sessionPromises.size||pendingSendToolCalls.size))return null;
      if(!stateWritable||fastInflight.size||sendChains.size||pokeReplies.busy)return null;
      if(!stop && (pending.size||pendingWakeKeys.size||queued.size||collectors.size||
         [...activeWaits.values()].some(v=>Date.now()-v<ACTIVE_WAIT_LEASE_MS)||
         [...promptQueues.values()].some(q=>q.running||q.queue?.length)))return null;
      const schedule={};
      for(const [key,st] of socialV2.conversations){
        if(!stop&&((inspect?!['expired','unknown'].includes(busyReasonV2(key,st)):isConversationBusyV2(key,st))||st.summaryInflight||st.digestInflight||
           (st.replyCheckTimer&&!Number.isSafeInteger(st._replyAt))||st.playTimer||st.rateLimitRetryTimer||st.pendingWakeReasons?.length ||
           [...(st.sharedCoverByUser?.values()||[])].some(v=>v.phase==='preparing'||Date.now()-v.at<SHARED_COVER_CONTEXT_MS))) return null;
        if(inspect)continue;
        if(st.replyCheckTimer&&Number.isSafeInteger(st._replyAt))schedule['reply:'+key]=st._replyAt;
        if(st.proactiveTimer&&st._nextCheck)schedule[key]=st._nextCheck;
        if(st.sleepTimer&&st.wakeConfig?.sleepUntil){
           const t=Date.parse(st.wakeConfig.sleepUntil); if(Number.isFinite(t))schedule['sleep:'+key]=t;
        }
      }
      if(!inspect){saveState();saveSocialV2State(true);}
      return schedule;
    }
  });
  await startDshWatch();`);
 // The resident process keeps poll deadlines even when the adapter is unloaded.
 const i=source.indexOf('  setTimeout(() => { pollFriendRequestsV2(); }, 20000)');
 const j=source.indexOf("  bot.onRequest('friend'",i);
 if(i<0||j<i)throw Error('friend ABI');
 source=source.slice(0,i)+source.slice(j);
 return source;
}
export function connect(){
 const mark=process.env.DAFIYU_TASK_ID;
 if(!/^[0-9a-f]{32}$/.test(mark))throw Error('missing private channel');
 delete process.env.DAFIYU_TASK_ID;
 let api,socket,listening=false,ready=false,openRequests=0,exiting=false,previous='';
 let agenda={},resolveAgenda;
 const initialAgenda=new Promise(resolve=>{resolveAgenda=resolve});
 const send=x=>process.stdout.write('\n'+mark+JSON.stringify(x)+'\n');
 const output=()=>{if(api){
    const state=api.snapshot();
    state.adapterBusy=!!(control.active||openRequests||!ready||!api.save(false,true));
    const snap=JSON.stringify(state);
    if(snap!==previous){previous=snap;send({state})}
 }};
 function check(){
   if(!ready&&socket&&api&&listening){
     ready=true;output();send({ready:true});
   }
 }
 class Socket extends EventTarget{
   static CONNECTING=0; static OPEN=1; static CLOSING=2; static CLOSED=3;
   readyState=0;
   constructor(url){super(); this.url=url;
    setImmediate(()=>{socket=this;this.readyState=1;this.dispatchEvent(new Event('open'));check()})
   }
   send(data){if(this.readyState!==1)throw Error('closed');send({out:JSON.parse(data)})}
   close(code=1000){this.readyState=3;this.dispatchEvent(Object.assign(new Event('close'),{code,reason:'closed',wasClean:true}))}
 }
 const control=globalThis.__dfBridge={
    queueSpaceItems,initialAgenda,
   pipe:'\\\\.\\pipe\\dafiyu-compat-'+mark,Socket,active:0,
   changed(){previous="";output()},
   trace:trace=>send({trace}),
    feedBackoff:at=>send({feedBackoff:at}),
   memoryBackoff:at=>send({memoryBackoff:at}),
   preserveDeadline(key,at){if(Number.isSafeInteger(at)&&at>Date.now())agenda[key]=at},
   delay(key,normal){const at=agenda[key];delete agenda[key];return at?Math.max(5,at-Date.now()):normal},
   register(callbacks){api=callbacks;check()},
   listening(server){
     server.prependListener('request',(req,res)=>{
       res.shouldKeepAlive=false;res.setHeader('Connection','close');
       openRequests++;
       res.once('close',()=>openRequests--);
     });
     listening=true;check();
   }
 };
 const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
 rl.on('close',()=>{if(!exiting)process.exit(2)});
 const stateTimer=setInterval(output,200);stateTimer.unref();
 rl.on('line',async line=>{
   if(exiting)return;
   try{
     const msg=JSON.parse(line);
     if(Object.hasOwn(msg,'agenda')){agenda=msg.agenda??{};resolveAgenda();return}
     if(msg.event){
       socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(msg.event)}));return
     }
     if(msg.fallback){
      let outcome='failed';
      try{outcome=api.fallback(msg.fallback)}
      finally{
        control.trace({kind:msg.fallback.message_type,lane:'dsh',outcome,fallback:true});
        control.changed();
      }
      return
    }
     if(msg.task==='maintenance'){
       const file='state/native-post.json';
       if(!existsSync(file))return;
       const list=JSON.parse(readFileSync(file,'utf8'));
       if(!Array.isArray(list)||list.length>1024)return;
       const running=file+'.'+process.pid;
       renameSync(file,running);
       control.active++;
       try{await api.maintenance(list);unlinkSync(running)}finally{control.active--;control.changed()}
       return
     }
     if(msg.task){
       control.active++;try{
         await api.task(msg.task,msg.items)}finally{control.active--;control.changed()}
       return
     }
     if(msg.sleep||msg.stop){
       const schedule=control.active||openRequests||!ready?null:api.save(!!msg.stop);
       if(!schedule)return send({busy:true});
       exiting=true;output();send({saved:schedule});
       process.stdout.write('',()=>process.exit(23));
     }
   }catch{send({busy:true})}
 });
}
// Use the bridge's existing local SDK configuration resolver when its WS
// credential differs from the HTTP credential. No token in arguments or logs.
if(process.argv[2]==='--endpoint'){
 const cfg=JSON.parse(readFileSync('config.json','utf8').replace(/^\uFEFF/,''));
 const {discoverSnowLumaConnection}=await import('./qq-bridge/src/snowluma-conn.js');
 const r=await discoverSnowLumaConnection({cfg,timeoutMs:3500});
 if(!r || !r.wsToken && !r.token)process.exit(1);
 process.stdout.write(JSON.stringify({wsUrl:cfg.snowluma?.followDiscoveredEndpoint===false?cfg.snowluma.wsUrl:r.wsUrl||cfg.snowluma.wsUrl,wsAccessToken:r.wsToken||r.token}));
}
