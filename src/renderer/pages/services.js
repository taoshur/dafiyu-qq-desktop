function servicePhase(service,snapshot) {
  if(service.recovering)return '恢复中';
  if(service.id==='dsh' && service.state==='stopped' && snapshot?.plan?.some(item=>item.id==='dsh' && item.embedded)) {
    return snapshot.services?.some(s=>s.id==='bridge' && s.state==='running')?'待命':'随回复服务启动';
  }
  if(service.state!=='running') return stateText(service.state);
  if(service.id==='snowluma' && snapshot?.qq?.needsLogin) return '等待登录';
  if(service.id!=='bridge') return '在线';
  if(snapshot?.qq?.needsLogin) return '等待登录';
  if(snapshot?.qq?.state==='degraded') return '接收异常';
  if(snapshot?.qq?.state==='offline' || snapshot?.qq?.state==='unknown') return '连接中';
  const engine=snapshot?.residentEngine;
  if(engine?.extracting || engine?.nativeBusy || engine?.adapterBusy || engine?.queuedWork>0) return '忙碌';
  return '在线';
}

function managedStopTargets(snapshot,control){
  if(!control?.enabled) return [];
  return ['bridge','snowluma','dsh'].flatMap(id=>{
    const svc=snapshot?.services?.find(s=>s.id===id), rec=control.records?.[id];
    return svc?.owned && rec?.pid && rec.startMs!=null ? [{id,name:svc.name,pid:rec.pid,startMs:rec.startMs}] : [];
  });
}

function diagnosticPanel(){
  if(!api.diagnostics)return '';
  const report=state.diagnosticReport;
  const items=report?.items || [];
  const count=items.filter(item=>item.level!=='ok').length;
  const action={config:'核对设置',services:'查看服务',embed:'打开登录页',backups:'校验备份',memory:'查看记忆'};
  const row=item=>{
    const goto=item.action==='retry'?'<button class="btn" data-retry-profile type="button">重试迁移</button>':
      item.action==='services'?'<a class="btn" href="#service-flow">查看服务</a>':
      Object.hasOwn(action,item.action)?`<button class="btn" type="button" data-open-page="${item.action}" ${item.action==='embed'?'data-diagnostic-login':''}>${action[item.action]}</button>`:'';
    return `<div class="check-row"><span class="check-icon ${item.level==='ok'?'ok':'warn'}">${item.level==='ok'?'✓':'!'}</span><div class="check-main"><h5>${esc(item.label)}</h5><p>${esc(item.message)}</p></div>${goto}</div>`;
  };
  const good=items.filter(i=>i.level==='ok');
  return `<section class="card panel" style="margin-top:14px" id="diagnosis" aria-live="polite">
    <div class="section-title"><h3>诊断中心</h3><span>${report?esc(new Date(report.at).toLocaleTimeString('zh-CN'))+' · '+count+' 项需关注':'只读检查'}</span></div>
    <div class="backup-toolbar"><button type="button" class="btn" data-diagnose ${state.diagnosing?'disabled':''}>${state.diagnosing?'正在检查…':report?'重新诊断':'一键诊断'}</button>
    ${report?'<button type="button" class="btn ghost" data-diagnostic-copy>复制脱敏报告</button><button type="button" class="btn ghost" data-diagnostic-save>导出报告</button>':''}
    <span class="backup-hint">检查服务、账号连接、通道配置和记忆库。报告不含账号、路径、凭据和聊天内容。</span></div>
    ${state.diagnosticError?`<p role="alert">${esc(state.diagnosticError)}</p>`:''}
    ${items.filter(i=>i.level!=='ok').map(row).join('')}
    ${good.length?`<details data-preserve-open="diagnostic"><summary>${good.length} 项检查通过</summary>${good.map(row).join('')}</details>`:''}
  </section>`;
}

function startAllTargets(snapshot) {
  const statuses = new Map((snapshot?.services || []).map((item) => [item.id, item.state]));
  const snowCanStart = ['running', 'stopped'].includes(statuses.get('snowluma'));
  return (snapshot?.plan || []).filter((item) => !item.detectOnlyByDefault &&
    statuses.get(item.id) === 'stopped' && (item.id !== 'bridge' || snowCanStart))
    .sort((a, b) => a.order - b.order);
}

function servicesPage(snapshot) {
  const plan = snapshot.plan || [];
  const byId = Object.fromEntries((snapshot.services || []).map((item) => [item.id, item]));
  const pending = state.serviceAction || state.batchStop;
  const controlOn = Boolean(state.control?.enabled);
  const safeMode = Boolean(state.info?.safeMode);
  const bridgeRunning = byId.bridge?.state === 'running';
  const snowRunning = byId.snowluma?.state === 'running';
  const steps = plan.map((item, index) => {
    const service = byId[item.id] || { state: 'unknown' };
    const dependencyBlocked = item.id === 'bridge' && !snowRunning;
    const migrating=['checking','blocked'].includes(state.info?.profileStartup?.state);
    const canStart = !item.embedded && !pending && !service.recovering && service.state === 'stopped' && controlOn && !dependencyBlocked && !migrating;
    const canStop = !pending && service.owned && controlOn && Boolean(state.control?.records?.[item.id]);
    const statusClass = pending?.id === item.id ? 'state-degraded' : service.state === 'running' ? 'state-running' : service.state === 'stopped' ? 'state-stopped' : 'state-degraded';
    const statusLabel = pending?.id === item.id ? pending.label : servicePhase(service,snapshot);
    const endpoints = (service.endpoints || []).map(({ label, port, open, pid }) =>
      `<span class="meta-pill"${pid ? ` title="监听进程 PID ${pid}"` : ''}>${esc(label)} :${port} · ${open ? '监听中' : '未监听'}</span>`
    ).join('');
    return `
    <div class="flow-step">
      <div class="flow-index">
        <span>${item.order}</span>
        ${index < plan.length - 1 ? '<i class="flow-line"></i>' : ''}
      </div>
      <div class="card flow-card">
        <h4>${esc(({snowluma:'QQ 连接',bridge:'消息服务',dsh:'智能体'})[item.id]||item.name)} <span class="meta-pill">${esc(item.name)}</span> <span class="state-pill ${statusClass}">${statusLabel}</span>${service.owned ? ' <span class="meta-pill">管理器托管</span>' : service.instanceDetected ? ' <span class="meta-pill">未由管理器托管</span>' : ''}</h4>

        ${service.detail ? `<p>${esc(service.detail)}</p>` : ''}
        <details data-preserve-open="ports-${esc(item.id)}" style="margin-top:9px"><summary>连接端口与进程</summary>
        <p>${esc(item.notes)}</p><div class="service-meta" style="margin-top:9px">
          ${endpoints || (item.embedded ? '<span class="meta-pill">由桥接管理</span>' : item.id === 'dsh' ? '<span class="meta-pill">动态端口未确认</span>' : '')}
          ${service.pid ? `<span class="meta-pill">PID ${service.pid}</span>` : ''}
        </div></details>
        ${item.embedded ? '<div class="flow-actions"><button class="btn" type="button" data-open-page="agent">授权设置</button></div>' : `<div class="flow-actions">
          ${item.id==='snowluma'&&snapshot.qq?.needsLogin&&!safeMode?'<button class="btn primary" type="button" data-open-page="login">登录 QQ</button>':''}
           <button class="btn ${canStart?'primary':''}" data-control-start="${item.id}" ${item.id === 'bridge' ? 'data-guide-target="bridge-start"' : ''} type="button" ${canStart ? '' : 'disabled'}${dependencyBlocked ? ' title="等待 SnowLuma 就绪"' : ''}>启动</button>
          <button class="btn" data-control-stop="${item.id}" type="button" ${canStop ? '' : 'disabled'}>停止</button>
          <button class="btn ghost" data-control-restart="${item.id}" type="button" ${canStop ? '' : 'disabled'}>重启</button>
        </div>`}
      </div>
    </div>`;
  }).join('');
  const sentinel = state.control?.sentinel;
  const wd = state.watchdog;  const wdHtml = wd && wd.verdict !== 'ok'
    ? `<div class="notice">原 watchdog 告警：${esc(wd.hint)}。管理器不会自动抢占 bridge 恢复权；请手动启动 bridge 或恢复 watchdog 任务。</div>`
    : '';
  const st = state.startupStatus;
  const orphanBridge = bridgeRunning && !snowRunning;
  const orphanHtml = orphanBridge
    ? '<div class="notice danger">qq-bridge 已启动，正在等待 SnowLuma 网关就绪。网关恢复后，桥接会自动重连。</div>'
    : '';
  const startupHtml = st
    ? `<div class="notice">自启现状：qq-bridge 任务 ${st.qqBridge.enabled ? '已启用' : '已禁用'} · SnowLuma 启动项 ${st.snowlumaStartup.exists ? '存在' : '已移除'} · 管理器登录自启 ${st.managerAutostartReady ? '已注册' : '未注册'}。${(!st.originalAutostartDisabled || !st.managerAutostartReady) ? '重启后需要手动打开管理器并启动服务。' : ''}</div>`
    : '';
  const sentinelHtml = sentinel?.exists
    ? `<div class="notice">watchdog 哨兵存在：${sentinel.marker?.createdByDesktop ? '由桌面在停止服务时创建，服务处于停止状态时保留' : '由用户手动设置，本软件不会修改'}。
        ${sentinel.marker?.createdByDesktop ? '<button class="btn" id="control-recover-sentinel" type="button" style="margin-left:8px">恢复 watchdog</button>' : ''}</div>`
    : '';
  const preflightHtml = state.preflight
    ? `<section class="card panel" style="margin-top:14px">
        <div class="section-title"><h3>首次操作预检</h3><span>${state.preflight.ok ? '未发现阻断项' : '存在需要处理的问题'}</span></div>
        ${state.preflight.checks.map((check) => `
          <div class="check-row">
            <span class="check-icon ${check.state}">${check.state === 'ok' ? '✓' : check.state === 'warn' ? '!' : '×'}</span>
            <div class="check-main"><h5>${esc(check.label)}</h5><p>${esc(check.detail)}</p></div>
          </div>`).join('')}
      </section>`
    : '';
  const counted=plan.filter(item=>!(item.id==='dsh' && item.embedded));
   const onlineCount = counted.filter((item) => byId[item.id]?.state === 'running').length;
  const startable = ['checking','blocked'].includes(state.info?.profileStartup?.state)?0:startAllTargets(snapshot).length;
  const engine=snapshot.residentEngine, record=state.control?.records?.bridge;
  const canPause=controlOn && !safeMode && bridgeRunning && byId.bridge?.owned && record?.pid && record?.startMs &&
    api.pauseReplies && typeof engine?.paused==='boolean' && engine.replyEnabled===true &&
    !['checking','blocked'].includes(state.info?.profileStartup?.state);
  const summary = `
    <div class="service-summary">
      <div><span class="overview-eyebrow">当前状态${api.serviceSnapshot ? ` · 上次检查 <time id="service-checked">${serviceCheckedAt()}</time>` : ''}</span><b>${onlineCount}/${counted.length} 组件在线</b><p>${esc(snapshot.qq?.label || 'QQ 连接待确认')}${wd?.verdict !== 'ok' && wd ? ' · 桥接自动恢复需检查' : ''}</p></div>
      <button class="btn primary" id="control-start-all" type="button" ${!pending && controlOn && startable ? '' : 'disabled'}>${controlOn ? (startable ? '启动大肥鱼' : '暂无可启动服务') : '先启用真实控制'}</button>
      ${canPause?`<button class="btn" id="home-pause" type="button" ${pending?'disabled':''}>${engine.paused?'恢复回复':'暂停回复'}</button>`:''}
      <button class="btn" id="control-stop-all" type="button" ${!pending && managedStopTargets(snapshot,state.control).length?'':'disabled'}>停止托管服务</button>
    </div>`;
  const controls=`    <div class="control-bar">
      <div class="control-text">
        <h4>真实服务控制 <span class="${controlOn ? 'control-on' : 'control-off'}">${controlOn ? '已启用' : '未启用'}</span></h4>
        <p>${controlOn ? '按钮会真实启动/停止本机进程；只操作由本软件启动的实例，外部实例只检测。' : '代码已就绪，但真实操作默认关闭。启用前请确认你了解会影响哪些进程。'}</p>
      </div>
      <button class="btn ${controlOn ? '' : 'primary'}" id="control-toggle" ${pending ? 'disabled' : ''} data-guide-target="control-toggle" type="button" ${safeMode ? 'disabled title="安全模式（--safe-mode）下禁止真实控制"' : ''}>${safeMode ? '安全模式' : controlOn ? '关闭真实控制' : '启用真实控制'}</button>
    </div>
    ${safeMode ? '<div class="notice">当前以安全模式启动：只读检测、备份与日志可用，真实服务控制被强制关闭。</div>' : ''}
    <div class="notice">${controlOn
      ? '暂停回复会保持 QQ 在线。停止托管服务只影响管理器启动的实例，超时后会再次确认。'
      : '当前是安全模式：启动/停止按钮不可用。开启真实控制后，仍只能停止「由本软件启动」的服务，外部实例不会被误杀。'}</div>
`;
  return `${summary}
    ${safeMode||!controlOn?controls:''}
     <div class="section-title" style="margin-top:16px"><h3>服务状态</h3><span>${plan.some(i=>i.embedded)?'先连接 QQ，再启动回复服务，内置智能体按需唤醒':'先网关、再智能体宿主、最后消息桥接'}</span></div>
    <div class="flow" id="service-flow" data-guide-target="services-sequence">${steps}</div>
    ${controlOn&&!safeMode?controls:''}
     ${diagnosticPanel()}
     ${bridgeDiagnostics(snapshot.residentEngine)}
     ${wdHtml}
    ${orphanHtml}
    <details class="service-advanced"><summary>启动设置与高级检查</summary>
    ${startupHtml}
    ${sentinelHtml}
    <div class="backup-toolbar">
      <button class="btn" id="control-preflight" type="button">首次操作预检</button>
      <button class="btn" id="control-original" type="button" ${!pending && !['checking','blocked'].includes(state.info?.profileStartup?.state) && byId.bridge?.state === 'stopped' && controlOn ? '' : 'disabled'} title="qq-bridge 停止时可用，由原启动器负责启动">用原启动方式启动 qq-bridge</button>
      <span class="backup-hint">预检只读：检查备份、进程身份、端口、watchdog 与原启动器</span>
    </div>
    </details>
    ${preflightHtml}
    <details class="card panel" style="margin-top:18px"><summary>进程归属与停止规则</summary><div class="grid grid-2" style="margin-top:12px">
      <section class="card panel">
        <div class="section-title"><h3>停止时必须协调的两件事</h3></div>
        <div class="principle"><b>supervisor</b><span>Rust 桥接通过专用退出通道停机。使用旧启动器时，同时核对父进程和子进程。</span></div>
        <div class="principle"><b>watchdog</b><span>手动停止后会保留停止意图，避免恢复任务立刻重新启动桥接。</span></div>
        <div class="principle"><b>归属</b><span>只停止本软件启动的服务；外部启动的实例只展示，不提供停止。</span></div>
      </section>
      <section class="card panel">
        <div class="section-title"><h3>安全边界</h3></div>
        <div class="principle"><b>不按进程名杀</b><span>只对记录过的 PID + 启动时间 + 可执行路径 + 命令行指纹执行 taskkill，身份不符直接拒绝。</span></div>
        <div class="principle"><b>先优雅后强制</b><span>托管进程优先正常退出。超时后保留无法核实身份的进程。</span></div>
        <div class="principle"><b>DSH 不重复启动</b><span>${plan.some(item=>item.embedded)?'内置服务按需启动，空闲后释放。桌面版可独立使用。':'桌面版默认只检测，启动前会确认是否已有实例。'}</span></div>
      </section>
    </div></details>`;
}
