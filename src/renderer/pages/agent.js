// The page polls only lightweight snapshots. Neither rendering nor polling wakes DSH.
const agentUI=(()=>{
 let data=null,error='',tab='model',timer,epoch=0,previous=null,snap=null,usage=null,record=null;
 let login="",loginTimer;
 let draft,dirty=false,notice='',confirmKey='',page=0,filter='',testText='',note='',messages=[],consent=false,waiting=false,writing=false;
 const number=n=>Number.isFinite(n)?n.toLocaleString():'—';
 const on=(v)=>v?'checked':'';
 const fields=[['model','模型与上下文'],['tools','工具权限'],['sessions','会话'],['trial','隔离试聊']];
 const tools=[
   ['draw','绘画','按当前绘图配置生成图片'],
   ['sendVoice','语音与翻唱','允许发送语音和翻唱结果'],
   ['webSearch','联网搜索','向内置 DSH 提供网页检索和读取工具'],
   ['qzoneImages','空间图片','允许读取动态中的图片'],
   ['qzoneReply','空间回复','允许在 QQ 空间发表评论']
 ];
 function stop(){
   clearTimeout(loginTimer);login="";clearInterval(timer);epoch++;previous=null;record=null;
   testText=note=confirmKey=filter='';page=0;messages=[];consent=dirty=false;
 }
 async function update(id){
   if(document.hidden||id!==epoch||state.page!=='agent')return;
   try{
     const [s,ctrl]=await Promise.all([api.serviceSnapshot(),api.controlState()]);
     if(id!==epoch)return;
     snap=s;record=ctrl?.records?.bridge;
     if(ctrl)state.control=ctrl;
     const check=$('ag-probe');if(check&&!writing)check.disabled=pendingSwitch();
     if($('ag-live'))$('ag-live').innerHTML=metrics();
   }catch{if(id===epoch&&$('ag-live')){$('ag-live').textContent='采样失败，稍后重试';record=null}}
 }
 async function open(){
   stop();
   const id=epoch;
   error=notice='';data=draft=usage=null;snap=state.snap;tab='model';
   render();
   try{
     const result=await api.agentRead();
     if(id!==epoch)return;
     data=result;draft=structuredClone(data.config);
   }catch(e){if(id!==epoch)return;error=e.message}
   if(id!==epoch)return;
   render();
   if(!data)return;
   api.dailyUsage().then(v=>{if(id===epoch){usage=v;if($('ag-bill'))$('ag-bill').innerHTML=bill()}}).catch(()=>{});
   await update(id);
   if(id===epoch)timer=setInterval(()=>update(id),5000);
 }
 function bill(){
   return usage?`今日桥接共 <b>${number(usage.tokens)} Token</b> · ${number(usage.requests)} 次请求 · 估算 ${esc(usage.symbol||'')}${Number(usage.cost).toFixed(4)}`:'今日桥接用量暂无记录';
 }
 function pendingSwitch(){
   const live=snap?.plan?.find(s=>s.id==='dsh');
   return !!snap?.services?.some(s=>s.id==='bridge'&&s.consoleVerified) && live && (Boolean(live.embedded)!==data.embedded || (data.embedded && Boolean(live.account)!==Boolean(data.account)));
 }
 function metrics(){
   const item=snap?.services?.find(s=>s.id==='dsh'),isBuiltIn=snap?.plan?.find(s=>s.id==='dsh')?.embedded;
   const pending=pendingSwitch();
   const host=pending?(data.embedded?'内置 DSH':'桌面 DSH'):isBuiltIn?'内置 DSH':'桌面 DSH';
   const via=snap?.plan?.find(s=>s.id==='dsh')?.account?'账号':'API';
   const verified=snap?.services?.some(s=>s.id==='bridge'&&s.consoleVerified);
   const switching=state.control?.authSwitch;
   const applying=switching==='waiting';
   const detail=pending?'当前使用'+(isBuiltIn?'内置 '+via:'桌面版')+(applying?'，空闲后自动重启切换':'，请重启回复服务应用已保存的选择')
     :!verified&&data.embedded?(switching==='startFailed'?'启动未确认，请查看服务和日志':applying?'正在切换，等待回复服务就绪':'已保存选择，等待回复服务就绪')
     :isBuiltIn?'当前使用 '+via+' · '+(item?.detail||'等待服务状态'):item?.detail||'等待服务状态';
   const label=item?servicePhase(item,snap):'未检测';
   const point=!pending&&isBuiltIn?snap?.agentMetrics?.usage:null;
   const at=performance.now();
   let cpu='—';
   if(point&&previous?.start===point.start&&at-previous.at>500){
     cpu=Math.max(0,(point.cpuMs-previous.cpuMs)*100/(at-previous.at)/point.cores).toFixed(2)+'%';
   }
   if(!point)previous=null;
   else if(!previous||previous.start!==point.start||at-previous.at>500)previous={...point,at};
   const wake=!pending&&isBuiltIn?snap?.agentMetrics?.wakeMs:null;
   return `<div class="ag-status"><span class="ag-dot ${!pending&&item?.state==='running'?'up':''}"></span><div><b>${host} · ${pending?'待切换':esc(label)}</b><small>${esc(detail)}</small>
   ${pending&&!applying&&record?.resident&&data.writable?'<button class="btn primary" data-control-restart="bridge">重启回复服务</button>':''}</div></div>
   ${[['最近唤醒',wake?number(wake)+' ms':'—'],['主进程私有内存',point?point.mb.toFixed(1)+' MiB':'—'],['主进程 CPU',cpu]].map(([k,v])=>`<div><small>${k}</small><b>${v}</b></div>`).join('')}`;
 }
 const select=(k,items)=>`<select class="input" data-ag-key="${k}">${items.map(([v,t])=>`<option value="${esc(v)}" ${draft[k]===v?'selected':''}>${esc(t)}</option>`).join('')}</select>`;
 const numeric=(key,title,min,max)=>`<label>${title}<input class="input" type="number" min="${min}" max="${max}" step="1" value="${esc(String(draft[key]))}" data-ag-key="${key}"></label>`;
 function authPanel(){
   if(!data.available)return '';
   const pending=login==='pending',off=!data.writable||writing||dirty;
   const label={stored:'已登录',pending:'等待浏览器授权',failed:'授权未完成',expired:'授权已过期',out:'未登录'}[login]||'';
   const btn=(id,title,active=false)=>`<button class="btn ${active?'primary':''}" data-ag="auth" data-auth="${id}" ${off?'disabled':''}>${title}</button>`;
   const missing=['out','expired','failed'].includes(login);
   const accountButtons=data.account
     ? (missing?btn('login','重新登录'):btn('status','检查登录'))+btn('api','改用 API')
     : login==='stored'?btn('use','使用账号',true)+btn('logout','退出登录'):btn('login','登录 DeepSeek 账号')+btn('status','检查账号');
   return `<div class="ag-line"><div><h3>内置 DSH 授权方式</h3><small>${data.embedded?'已记住':'下次启用内置版时使用'} · ${data.account?'DeepSeek 账号':'官方 API'}${label?'　账号'+label:''}</small></div>
   <div class="ag-buttons">${pending?btn('cancel','取消登录'):accountButtons}</div></div>
   <small>账号通过官方网页授权。切换只影响内置智能体，快通道和记忆提取仍沿用原配置。两种方式分别保存会话。</small>`;
 }
 function config(){
   const options=[['deepseek-flash','DeepSeek Flash'],['deepseek-v4-pro','DeepSeek V4 Pro']];
   if(!options.some(([v])=>v===draft.model))options.unshift([draft.model,draft.model]);
   return `${authPanel()}<div class="ag-line ag-rule"><div><h3>智能体模型</h3><small>${draft.official&&draft.keySet&&draft.fast?'官方快通道密钥已配置':'API 模式需启用官方快通道并配置密钥'} · ${data.account?'内置 DSH 使用账号授权':'内置 DSH 按 API 调用计费'}</small></div>
      <button class="btn" data-open-page="chat">配置 API</button></div>
     <div class="ag-grid"><label>模型${['deepseek-official','deepseek-account'].includes(draft.provider)?select('model',options):`<span>${esc(draft.model)} · 自定义服务</span>`}</label>
       <label>推理强度${select('effort',[['low','低'],['high','高'],['max','最高']])}</label></div>
     <div class="ag-line ag-rule"><div><h3>上下文自动轮换</h3><small>超过阈值后，在冷却结束且会话空闲时换新。游戏场景沿用独立阈值。</small></div>
     <label class="chat-switch" aria-label="自动轮换"><input type="checkbox" data-ag-key="rotate" ${on(draft.rotate)}><span class="chat-switch-track"><span></span></span></label></div>
     <div class="ag-grid">${numeric('private','私聊阈值（Token）',20000,1048576)}${numeric('group','群聊阈值（Token）',20000,1048576)}</div>
     <div class="ag-line ag-rule"><div><h3>内置服务休眠</h3><small>空闲 3 至 300 秒后释放。处理消息或工具任务时会继续等待。</small></div>${numeric('idle','秒',3,300)}</div>`;
 }
 function permissions(){
   return `<h3>允许智能体使用的工具</h3><small>工具还需满足白名单、账号及本机环境要求。联网搜索开关仅控制内置版的搜索组件。</small>${tools.map(([k,title,desc])=>`<div class="ag-line ag-rule"><div><b>${title}</b><small>${desc}${k==='draw'&&!draft.drawing?' · 本地绘图未就绪':k==='sendVoice'&&!draft.singing?' · 翻唱未开启':''}</small></div><label class="chat-switch" aria-label="${title}"><input type="checkbox" data-ag-tool="${k}" ${on(draft.tools[k])}><span class="chat-switch-track"><span></span></span></label></div>`).join('')}`;
 }
 function rows(){
   const matches=(data.sessions||[]).filter(s=>s.key.includes(filter));
   const count=Math.max(1,Math.ceil(matches.length/10));page=Math.min(page,count-1);
   return matches.slice(page*10,page*10+10).map(s=>{
     const group=s.key.startsWith('group:');
     const limit=data.config[group?'group':'private'];
     return `<div class="ag-line ag-rule"><div><b>${group?'群聊':'私聊'} · ${esc(s.key.split(':')[1])}</b><small>${s.last?'上次收信 '+esc(new Date(s.last).toLocaleString()):'暂无收信时间'}</small></div><div class="ag-size">${number(s.tokens)} Token
     ${s.tokens&&limit&&data.config.rotate?`<progress value="${Math.min(limit,s.tokens)}" max="${limit}"></progress>`:''}</div>
     ${data.embedded&&data.writable?confirmKey===s.key?`<div><button class="btn" data-ag="cancel">取消</button> <button class="btn primary" data-ag="rotate" data-key="${esc(s.key)}">确认换新</button></div>`:`<button class="btn" data-ag="confirm" data-key="${esc(s.key)}">换新会话</button>`:''}</div>`;
   }).join('')+(matches.length?'':'<p class="ag-empty">没有匹配的 DSH 会话</p>')+(count>1?`<div class="ag-line"><button class="btn" data-ag="prev" ${page?'':'disabled'}>上一页</button>${page+1} / ${count}<button class="btn" data-ag="next" ${page+1<count?'':'disabled'}>下一页</button></div>`:'');
 }
 function sessions(){
   return `<div class="ag-line"><h3>${data.embedded?'内置':'桌面'}会话 · ${data.sessions?.length??'—'}</h3><input class="input" id="ag-search" placeholder="搜索 QQ 号或群号" value="${esc(filter)}"></div>
     <small>上下文取最近一次桥接记录，可能来自切换前的会话。${data.embedded?'换新会话会断开旧上下文，保留长期记忆、未读和唤醒设置。':'桌面会话仅供查看。'}</small>
     <div id="ag-rows">${data.sessionError?'会话索引读取失败':rows()}</div>`;
 }
 function trial(){
   if(data.account)return '<h3>隔离试聊</h3><small>试聊使用独立的临时目录，不读取账号凭据。当前选择了账号模式，已暂停 API 试聊。</small>';
   const enabled=data.available&&data.writable&&draft.keySet&&draft.official&&draft.fast&&!dirty;
   return `<div class="ag-line"><h3>${esc(data.role||'大肥鱼')} · 隔离试聊</h3><button class="btn" data-ag="clear" ${waiting?'disabled':''}>清空</button></div>
   <small>每次新建临时 DSH 会话，使用当前人格卡（沿用注入上限，最多 12,000 个字符）和最近 4 轮试聊。工具只做模拟，不发 QQ，不读取或写入正式记忆库。离开本页清空。</small>
   <div class="ag-thread" id="ag-thread" aria-live="polite">${messages.map(m=>`<div class="ag-msg ${m.role}">${esc(m.text)}${m.tools?.length?`<small>已模拟 · ${esc(m.tools.join('、'))}</small>`:''}</div>`).join('')||'<span class="ag-empty">试试让大肥鱼记住一个虚构的偏好，或请它模拟画一张图。</span>'}${waiting?'<small>正在等待内置智能体…</small>':''}</div>
   <input class="input" id="ag-note" maxlength="1000" placeholder="临时记忆，可留空" value="${esc(note)}" ${waiting?'disabled':''}>
   <textarea class="input" id="ag-text" rows="3" maxlength="2000" placeholder="输入试聊消息" ${waiting?'disabled':''}>${esc(testText)}</textarea>
   <div class="ag-line"><label><input type="checkbox" id="ag-consent" ${on(consent)}> 我同意将当前人格卡、临时记忆和试聊内容发给官方模型，按 API 计费。</label>
   <button class="btn primary" data-ag="send" ${enabled&&consent&&!waiting?'':'disabled'}>发送试聊</button></div>
   ${!enabled?'<small>需提供内置组件、启用官方快通道并保存设置。</small>':''}`;
 }
 function html(){
   if(!data)return `<section id="agent-page" class="card panel">${esc(error||'正在读取智能体设置…')} ${error?'<button class="btn" data-ag="reload">重试</button>':''}</section>`;
   return `<section id="agent-page"><div class="card panel ag-top">
     <div id="ag-live" class="ag-live">${metrics()}</div>
     <div class="ag-line ag-rule"><div id="ag-bill">${bill()}</div><div class="ag-buttons">
     <button class="btn" data-open-page="usage">用量明细</button><button class="btn" data-open-page="services">服务控制</button>
     ${data.embedded?`<button class="btn" id="ag-probe" data-ag="probe" ${pendingSwitch()?'disabled':''}>检查连接与预设</button>`:''}
     ${data.available||data.embedded?`<button class="btn" data-ag="switch" ${!data.writable||dirty?'disabled':''}>${data.embedded?'改用桌面版':'使用内置 DSH'}</button>`:''}
     </div></div></div>
     <div class="ag-tabs">${fields.map(([k,v])=>`<button class="section-link ${tab===k?'is-active':''}" aria-pressed="${tab===k}" data-ag="tab" data-tab="${k}">${v}</button>`).join('')}<button data-ag="reload" class="btn">刷新</button></div>
     <div class="card panel"><p role="status" id="ag-notice" ${notice?'':'hidden'}>${esc(notice)}</p>
     ${tab==='model'?config():tab==='tools'?permissions():tab==='sessions'?sessions():trial()}
     ${['tools','model'].includes(tab)?`<div class="ag-line ag-rule"><small>${data.writable?'保存模型和工具设置后，请重启回复服务。':'当前为只读模式。'}</small><button class="btn primary" data-ag="save" ${!data.writable||writing?'disabled':''}>保存设置</button></div>`:''}
     </div></section>`;
 }
 function show(msg){
   notice=msg;
   const el=$('ag-notice');
   if(el){el.hidden=!msg;el.textContent=msg}
 }
 function draw(){
   if(state.page!=='agent')return;
   render();
   const thread=$('ag-thread');if(thread)thread.scrollTop=thread.scrollHeight;
 }
 document.addEventListener('input',event=>{
   if(state.page!=='agent'||!data)return;
   const t=event.target,k=t.dataset.agKey,tool=t.dataset.agTool;
   if(t.id==='ag-search'){filter=t.value.trim();page=0;confirmKey='';$('ag-rows').innerHTML=rows()}
   if(t.id==='ag-text')testText=t.value;
   if(t.id==='ag-note')note=t.value;
   if(t.id==='ag-consent'){consent=t.checked;draw()}
   if(!k&&!tool)return;
   if(k)draft[k]=t.type==='checkbox'?t.checked:t.type==='number'?Number(t.value):t.value;
   if(tool)draft.tools[tool]=t.checked;
   dirty=true;
   const toggle=document.querySelector('[data-ag="switch"]');if(toggle)toggle.disabled=true;
   show('有未保存的更改。离开智能体页面前请保存。');
 });
 async function authorize(op,id){
   if(id!==epoch)return;
   if(writing||waiting){
     if(op==='poll')loginTimer=setTimeout(()=>authorize('poll',id),1200);
     return;
   }
   clearTimeout(loginTimer);
   writing=true;
   if(op!=='poll')show('正在连接本机授权服务…');
   try{
     const result=await api.agentAuth({action:op,confirm:true,revision:data.revision});
     if(id!==epoch)return;
     login=result.status;
     if(login==='pending'){
       notice='请在系统浏览器完成官方授权，完成后回到这里选择使用账号。';
       loginTimer=setTimeout(()=>authorize('poll',id),1500);
     }else if(['account','api'].includes(login)){
       const fresh=await api.agentRead();
       if(id!==epoch)return;
       data=fresh;draft=structuredClone(fresh.config);
       if(state.settings)state.settings.harnessAccount=fresh.account;
       login=result.status==='account'?'stored':'';consent=false;
       notice=data.embedded?'已记住授权方式，生效状态见上方。':'已保存授权方式，启用内置 DSH 后生效。';
       await update(id);
     }else notice=({stored:'账号授权已保存。',out:'本机未登录 DeepSeek 账号。',expired:'登录已过期，请重新登录。'})[login]||'授权失败，请检查网络后重试。';
   }catch(e){if(id===epoch){login='';notice=e.message||'授权失败，请重试'}}
   finally{
     writing=false;
     if(id===epoch&&(login!=='pending'||op!=='poll'))draw();
   }
 }
 async function act(button){
   const action=button.dataset.ag,id=epoch;
   if(writing||waiting||button.disabled)return;
   if(action==='reload'){
     if((dirty||messages.length||note||testText)&&notice!=='再次刷新会放弃未保存的修改和试聊记录。'){show('再次刷新会放弃未保存的修改和试聊记录。');return}
     return open();
   }
   if(!data)return;
   if(action==='tab'){tab=button.dataset.tab;confirmKey='';if(!dirty)notice='';draw();return}
   if(action==='clear'){messages=[];testText=note=notice='';consent=false;draw();return}
   if(['next','prev','confirm','cancel'].includes(action)){
     page+=action==='next'?1:action==='prev'?-1:0;confirmKey=button.dataset.key||'';draw();return
   }
   if(action==='switch'&&login==='pending')return show('请先完成登录或取消登录。');
   if(action==='switch'&&(messages.length||testText||note))return show('请先清空试聊，再切换接入方式。');
   if(action==='auth'){
     if(dirty||messages.length||testText||note)return show('请先保存设置并清空试聊，再操作授权。');
     const op=button.dataset.auth;
     if(op==='logout'&&snap?.plan?.some(row=>row.id==='dsh'&&row.embedded&&row.account))return show('请先改用 API 或桌面版，并重启回复服务，再退出账号。');
     const apply=data.embedded?'托管的回复服务将在空闲时短暂重启。再次点击确认。':'再次点击确认。';
     const hint={api:'改用 API 后，智能体调用将使用快通道密钥计费。'+apply,logout:'将退出本机内置账号。再次点击确认。',use:'将使用账号授权调用模型，费用按账号规则结算。'+apply}[op];
     if(hint&&notice!==hint)return show(hint);
     return authorize(op,id);
   }
   if(action==='switch'&&!data.embedded&&!data.account&&notice!=='开启后将使用官方 API 密钥计费。再次点击确认。'){
     show('开启后将使用官方 API 密钥计费。再次点击确认。');return;
   }
   if(action==='switch'&&!data.embedded&&data.account&&notice!=='开启后使用 DeepSeek 账号。再次点击确认。')return show('开启后使用 DeepSeek 账号。再次点击确认。');
   if(action==='send'&&(!consent||!testText.trim()||dirty))return show('请先保存设置、输入消息并确认计费。');
   writing=true;button.disabled=true;
   try{
     if(action==='save'){
       const submitted=structuredClone(draft);
       const result=await api.agentSave({config:submitted,revision:data.revision});
       if(id!==epoch)return;
       data.config=submitted;data.revision=result.revision;
       dirty=JSON.stringify(draft)!==JSON.stringify(submitted);
       notice=dirty?'仍有未保存的修改。':result.changed?'已保存，请在服务控制中重启回复服务。':'设置没有变化。';
     }else if(action==='switch'){
       if(dirty)return;
       state.settings=await api.settingsSave({embeddedHarness:!data.embedded});
       if(id!==epoch)return;
       const updated=await api.agentRead();
       if(id!==epoch)return;
       data=updated;draft=structuredClone(updated.config);messages=[];consent=false;testText=note='';
       notice='接入方式已保存，重启回复服务后生效。';
     }else if(action==='send'){
       waiting=true;notice='';draw();
       const input={role:'user',text:testText.trim()};
       const reply=await api.agentTrial({revision:data.revision,confirm:true,role:data.role,note,messages:[...messages.slice(-8),input]});
       if(id!==epoch)return;
       messages=messages.slice(-6);
       messages.push(input,{role:'assistant',text:reply.text||'未返回文字',tools:reply.tools});
       notice=reply.usage?.requests?'本轮试聊 '+number(reply.usage.tokens)+' Token · 估算 '+(reply.usage.symbol||'')+Number(reply.usage.cost).toFixed(5)+'，单独统计。':'本轮未返回可用的计费明细。';
       testText='';
     }else if(action==='probe'||action==='rotate'){
       const owner=record;
       if(!owner?.resident||!owner.pid||!owner.startMs)throw Error('请先启动托管的回复服务。');
       if(action==='probe'){
         show('正在唤醒并检查预设，不发送聊天内容…');
         await api.probeHarness(owner.pid,owner.startMs);
         if(id!==epoch)return;
         notice='内置服务已连接，qq-chat-v2 预设可用。';
       }else{
         const row=data.sessions.find(s=>s.key===confirmKey);
         if(!row||button.dataset.key!==row.key)return;
         await api.agentRotate({key:row.key,id:row.id,confirm:true,pid:owner.pid,startMs:owner.startMs,revision:data.revision});
         if(id!==epoch)return;
         data.sessions=data.sessions.filter(s=>s!==row);confirmKey='';
         notice='已断开旧会话，下次对话会建立新上下文。';
       }
       await update(id);
     }
   }catch(e){if(id===epoch)notice=e.message||'操作未完成，请刷新后重试'}
   finally{writing=waiting=false;if(state.page==='agent')draw()}
 }
 document.addEventListener('click',event=>{
   const b=event.target.closest('#agent-page [data-ag]');
   if(b&&state.page==='agent')act(b).catch(e=>toast(e.message));
 });
 return {open,stop,html};
})();
