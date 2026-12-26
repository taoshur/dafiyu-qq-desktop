function migrationCounts(values){
  const labels={files:'数据文件',databases:'数据库',settings:'配置项',roles:'角色文件',messages:'消息',facts:'事实',events:'事件',candidates:'候选',persons:'人物',traits:'特质',relationships:'关系',diary:'日记',retryRows:'待写入记录'};
  const parts=Object.entries(labels).filter(([key])=>Number.isSafeInteger(values?.[key])).map(([key,label])=>label+' '+values[key]);
  return parts.length?`<p class="service-detail">迁移时已核对　${parts.join(' · ')}</p>`:'';
}
function profileStartupNotice() {
  const job=state.info?.profileStartup;
  if(job?.state==='checking')return '<section class="notice" role="status">正在核对并复制旧项目。请等待完成，不要启动原桥接。</section>';
  if(job?.state==='blocked')return `<section class="notice" role="alert"><strong>自动迁移已暂停，仍使用原项目</strong><p>${esc(job.reason)}</p>
    <p>自动启动与恢复已暂停。请正常停止旧桥接，保留原目录和锁文件。重试成功后会按原设置恢复启动策略。</p>
    <div class="backup-toolbar"><button class="btn primary" type="button" data-retry-profile>重试迁移</button>
    <button class="btn" type="button" data-diagnose>诊断原因</button><button class="btn" type="button" data-open-page="config">核对路径</button></div></section>`;
  if(job?.state==='copied' && state.settings?.repoRoot===job.destination)return `<section class="notice" role="status"><strong>1.x 数据与设置已迁移</strong>
    ${migrationCounts(job.verified||job)}<p>原项目已保留。请在设置中核对新旧路径，在服务页确认登录。</p></section>`;
  return '';
}
function overviewMemory(mem,job){
  if(job?.state==='checking')return '正在迁移数据';
  if(job?.state==='blocked')return '迁移暂停，请先核对原记忆库';
  if(!mem)return '正在统计…';
  if(mem.error)return '记忆库读取失败，请查看诊断';
  if(!mem.exists)return '记忆库未连接';
  if(mem.integrity && mem.integrity!=='ok')return '记忆库完整性异常';
  const c=mem.counts;
  if(![c?.pending,c?.facts,c?.events,c?.messages].every(Number.isSafeInteger))return '统计结果尚不可用';
  if(!c.pending&&!c.facts&&!c.events&&!c.messages)return '未查到消息、事实、事件或待确认记录';
  return `${c.pending} 条待确认 · ${c.facts} 条事实 · ${c.events} 条事件 · ${c.messages} 条消息`;
}
function bridgeDiagnostics(engine) {
  if(!engine?.nativeDispatch)return '';
  const n=v=>Number.isSafeInteger(v)&&v>=0?v:0;
  const ms=v=>Number.isFinite(v)&&v>=0?n(v)+' ms':'—';
  const t=engine.lastNativeReply;
  const trigger=({growth:'成长评估',resume:'定时唤醒',friends:'好友请求',memory:'记忆任务',message:'消息处理',feedItems:'空间互动',feeds:'动态检查',console:'控制台',maintenance:'后台整理'})[engine.adapterTrigger];
  const state=engine.adapterRunning?(engine.adapterReady?'工作中':'启动中'):'已释放';
  const uptime=n(engine.uptimeSec);
  const info=[
    ['Rust 桥接',esc(engine.nativeCore||'运行中'),Math.floor(uptime/3600)+' 小时 '+Math.floor(uptime/60)%60+' 分钟'],
    ['兼容组件',state,engine.adapterRunning?(esc(trigger||'后台任务')+' · '+n(engine.adapterSec)+' 秒'):'本次启动 '+n(engine.adapterStarts)+' 次'],
    ['消息准备 P95',ms(engine.nativePrepareP95),'待处理 '+n(engine.queuedWork)+' 项'],
    ['最近原生回复',ms(t?.total),t?'记忆 '+ms(t.memory)+' · 网关 '+ms(t.gateway):'等待首条回执'],
    ['记忆提取',engine.extracting?'处理中':n(engine.nativeExtracted)+' 条',engine.extractAttempts?'重试计数 '+n(engine.extractAttempts):'本次运行累计']
  ];
  if(engine.retryReadFailed || engine.retryPending || engine.retryRestored)info.push(['消息补写',engine.retryReadFailed?'上次失败':'待处理 '+n(engine.retryPending)+' 条','本次已补写 '+n(engine.retryRestored)+' 条']);
  const warnings=[];
  if(n(engine.feedSaveFailures))warnings.push('有 '+n(engine.feedSaveFailures)+' 次空间进度保存失败，已跳过对应提醒');
  if(n(engine.feedFailures))warnings.push('空间检查连续失败 '+n(engine.feedFailures)+' 次');
  return `<section class="card bridge-diagnostics" aria-label="桥接运行情况">
    <div class="bridge-readings">${info.map(([name,value,desc])=>`<div><span>${name}</span><strong>${value}</strong><small>${desc}</small></div>`).join('')}</div>
    ${warnings.length?`<p role="status">${warnings.join('。')}</p>`:''}
  </section>`;
}
function overview(snapshot) {
  const services = snapshot.services || [];
  const qq = snapshot.qq;
  const qqReady = qq?.state === 'ready';
  const onlineCount = services.filter((service) => service.state === 'running').length;
  const needsLogin = qq?.needsLogin || (!qqReady && services.some((service) => service.id === 'snowluma' && service.state === 'starting'));
  const next = needsLogin ? ['embed', '打开 QQ 登录']
    : qq?.state === 'degraded' ? ['logs', '查看运行日志'] : ['services', '查看服务'];
  const mem = state.memoryOverview;
  const counts = mem?.error ? {} : mem?.counts || {};
  const memoryState = !mem ? '统计中' : mem.error ? '读取失败' : mem?.exists ? (mem.integrity === 'ok' ? '正常' : '需检查') : '未连接';
  const memErrors = (mem?.failures || [])
    .filter((item) => Date.now() - Number(item.updated_at || 0) < 24 * 3600 * 1000).slice(0, 2);
  const singing = snapshot.singing;
  const bili = state.bili.status;
  const douyin = state.douyin.status;
  const setup = state.setup.status;
  const showSetup = !onboardingDismissed() && !(setup?.webuiInitialized && setup?.bridgeTokenReady);

  return `
    ${profileStartupNotice()}
    <section class="overview-banner ${qqReady ? 'is-ok' : 'is-warn'}" aria-label="QQ 状态">
      <div>
        <h3><i class="dot ${qqReady ? 'ok' : 'warn'}" aria-hidden="true"></i>${esc(qq?.label || 'QQ 连接待确认')}</h3>
        <p>${onlineCount}/${services.length || 3} 个组件在线</p>
      </div>
      <button class="btn ${qqReady ? '' : 'primary'}" id="overview-next" data-open-page="${next[0]}" type="button">${next[1]}</button>
    </section>
    <section class="overview-services" data-guide-target="overview-status" aria-label="服务状态">
      ${services.map(serviceCard).join('')}
    </section>
    ${bridgeDiagnostics(snapshot.residentEngine)}
    ${showSetup ? `<div class="newbie-bar">
      <span class="newbie-label">首次设置</span>
      <button class="btn" data-open-page="setup" type="button">打开设置向导</button>
      <button class="btn ghost" id="overview-guide" type="button">查看使用教程</button>
    </div>` : ''}
    <section class="card overview-items" aria-label="记忆与活动">
      <div class="overview-item">
        <div><h3>长期记忆</h3><p>${esc(overviewMemory(mem,state.info?.profileStartup))}</p></div>
        <button class="btn" data-open-page="memory" type="button">${counts.pending ? '审核记忆' : '查看记忆'}</button>
      </div>
      <div class="overview-item">
        <div><h3>平台活动</h3>${douyin?.lastRunAt ? `<p>抖音上次值班 ${esc(fmtTime(douyin.lastRunAt))}</p>` : ''}</div>
        <div class="overview-item-actions">
          <button class="btn" data-open-page="douyin" type="button">抖音</button>
          <button class="btn" data-open-page="bilibili" type="button">B站${bili?.counts?.unread ? ` · ${esc(bili.counts.unread)} 未读` : ''}</button>
        </div>
      </div>
      ${singing && singing.state !== 'off' ? `<div class="overview-item">
        <div><h3>翻唱</h3><p>${esc(singing.failure || singing.label)}${singing.missing?.length ? ` · 缺少 ${esc(singing.missing.join('、'))}` : ''}${singing.failure && singing.lastAt ? ` · ${esc(fmtTime(singing.lastAt))}` : ''}</p></div>
        <button class="btn" data-open-page="singing" type="button">打开曲库</button>
      </div>` : ''}
    </section>
    ${memErrors.length ? `<div class="notice">近 24 小时抽取失败：${memErrors.map((item) => `${esc(fmtTime(item.updated_at))} · ${esc(String(item.last_error || '').slice(0, 80))}`).join('；')}</div>` : ''}
    <div class="grid grid-2 overview-diagnostics">
      <section class="card panel">
        <div class="section-title"><h3>体检摘要</h3>${api.diagnostics?'<button type="button" class="btn" data-diagnose>一键诊断</button>':''}<button class="btn ghost" data-open-page="env" type="button">环境检查</button></div>
        <div class="env-mini">${envMini(snapshot)}</div>
        <p class="service-detail">记忆库${esc(memoryState)}${mem?.exists ? ` · 观察模式${mem.observeOnly ? '开启' : '关闭'}` : ''} · 检测耗时 ${esc(snapshot.elapsedMs || 0)} ms</p>
      </section>
      <section class="card panel">
        <div class="section-title"><h3>桥接最近日志</h3><button class="btn ghost" data-open-page="logs" type="button">运行日志</button></div>
        <pre class="log-preview" id="recent-log">读取中…</pre>
      </section>
    </div>`;
}

async function refreshSetup() {
  try {
    state.setup.status = await api.setupStatus();
    state.setup.error = null;
  } catch (error) {
    state.setup.error = error.message;
  }
  if (state.page === 'setup') render();
}

async function setupStartSnowluma() {
  const password = $('setup-snow-password')?.value || '';
  const confirm = $('setup-snow-password2')?.value || '';
  const rules = [
    [password.length >= 10, '至少 10 位'],
    [/[a-z]/.test(password), '包含小写字母'],
    [/[A-Z]/.test(password), '包含大写字母'],
    [/[^A-Za-z0-9\s]/.test(password), '包含特殊符号'],
    [!/\s/.test(password), '不能包含空格']
  ];
  const failed = rules.filter(([ok]) => !ok).map(([, label]) => label);
  if (failed.length) { toast(`密码不符合：${failed.join('、')}`); return; }
  if (password !== confirm) { toast('两次输入的密码不一致'); return; }
  if (!state.control.enabled) { toast('请先启用真实控制'); return; }
  state.setup.busy = true;
  render();
  try {
    const result = await api.controlStart('snowluma', { SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD: password });
    if (result.ok) {
      toast(result.starting ? result.reason : 'SnowLuma 已启动；请到服务网页登录 5099');
      state.setup.status = await api.setupStatus();
    } else {
      toast(`SnowLuma 启动失败：${result.reason}`);
    }
  } catch (error) {
    toast(`SnowLuma 启动失败：${error.message}`);
  } finally {
    state.setup.busy = false;
    if (state.page === 'setup') render();
  }
}

function wizardPasswordRules(password) {
  const rules = [
    [password.length >= 10, '至少 10 位'],
    [/[a-z]/.test(password), '包含小写字母'],
    [/[A-Z]/.test(password), '包含大写字母'],
    [/[^A-Za-z0-9\s]/.test(password), '包含特殊符号'],
    [!/\s/.test(password), '不能包含空格']
  ];
  return rules.filter(([ok]) => !ok).map(([, label]) => label);
}

function closeWizard({ dismiss = true } = {}) {
  if (state.wizard.migration?.applying) return;
  state.wizard.migration = null;
  state.wizard.open = false;
  state.wizard.password = '';
  state.wizard.password2 = '';
  state.wizard.error = null;
  if (dismiss) {
    try { localStorage.setItem('dafiyu.onboarding.dismissed.v1', '1'); } catch { /* ignore */ }
    // 不只依赖 renderer localStorage：更新/清缓存后仍会重复弹出。
    // 同步写进桌面设置，下次启动直接读取。
    try {
      state.settings = { ...(state.settings || {}), onboardingDismissed: true };
      api.settingsSave(state.settings).catch(() => {});
    } catch { /* ignore */ }
  }
  renderWizard();
  if (state.page === 'overview') render();
}

async function openWizard(step = 0) {
  if (state.wizard.migration?.applying) return;
  state.wizard.migration = { stage: 'choice' };
  state.wizard.open = true;
  state.wizard.step = step;
  state.wizard.busy = true;
  state.wizard.error = null;
  if (!state.settings) {
    try { state.settings = await api.settingsGet(); } catch { state.settings = null; }
  }
  state.wizard.ownerTitle = state.settings?.ownerTitle || '爸爸';
  renderWizard();
  try {
    state.wizard.status = await api.setupStatus();
  } catch (error) {
    state.wizard.error = error.message;
  } finally {
    state.wizard.busy = false;
    renderWizard();
  }
}

async function wizardRefreshStatus() {
  try { state.wizard.status = await api.setupStatus(); } catch (error) { state.wizard.error = error.message; }
  if (state.setup && state.wizard.status) state.setup.status = state.wizard.status;
  renderWizard();
  if (state.page === 'setup') render();
}

async function wizardStartSnowluma() {
  const password = $('wizard-snow-password')?.value || '';
  const confirm = $('wizard-snow-password2')?.value || '';
  const failed = wizardPasswordRules(password);
  if (failed.length) { toast(`密码不符合：${failed.join('、')}`); return; }
  if (password !== confirm) { toast('两次输入的密码不一致'); return; }
  if (!state.wizard.status?.controlEnabled) { toast('请先启用真实控制'); return; }
  state.wizard.busy = true;
  state.wizard.error = null;
  renderWizard();
  try {
    const result = await api.controlStart('snowluma', { SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD: password });
    if (result.ok) {
      await wizardRefreshStatus();
      state.wizard.step = 2;
      toast(result.starting ? result.reason : 'SnowLuma 已启动；下一步登录 5099');
    } else {
      state.wizard.error = result.reason;
      toast(`SnowLuma 启动失败：${result.reason}`);
    }
  } catch (error) {
    state.wizard.error = error.message;
    toast(`SnowLuma 启动失败：${error.message}`);
  } finally {
    state.wizard.busy = false;
    renderWizard();
  }
}

async function wizardStartBridge() {
  state.wizard.busy = true;
  renderWizard();
  try {
    const result = await api.controlStart('bridge', {});
    if (!result.ok) state.wizard.error = result.reason;
    await wizardRefreshStatus();
  } catch (error) {
    state.wizard.error = error.message;
  } finally {
    state.wizard.busy = false;
    renderWizard();
  }
}

function renderWizard() {
  const root = $('wizard-root');
  if (!root) return;
  if (!state.wizard.open) { root.innerHTML = ''; return; }
  const w = state.wizard;
  if (w.migration) { renderMigration(root, w.migration); return; }
  const s = w.status;
  const step = w.step;
  const total = 5;
  const dots = Array.from({ length: total }, (_, index) => `<span class="wizard-dot ${index === step ? 'is-active' : index < step ? 'is-done' : ''}"></span>`).join('');
  let body = '';
  if (!s && w.busy) {
    body = '<p class="wizard-p">正在读取首次设置状态…</p>';
  } else if (step === 0) {
    body = `
      <p class="wizard-p">欢迎使用大肥鱼控制中心。第一次部署只需要完成三步：</p>
      <ol class="wizard-list">
        <li>告诉大肥鱼怎么称呼你</li>
        <li>设置一次 SnowLuma WebUI 密码</li>
        <li>在 5099 登录 SnowLuma，然后启动 qq-bridge</li>
      </ol>
      <label class="field-label" for="wizard-owner-title">大肥鱼对您的称呼</label>
      <input class="input setup-input" id="wizard-owner-title" maxlength="16" value="${esc(w.ownerTitle || '爸爸')}" placeholder="例如：爸爸、主人、老板">
      <p class="wizard-p">只用于界面问候，不写入 QQ 配置，也不会上传；默认是“爸爸”。</p>`;
  } else if (step === 1) {
    body = s?.webuiInitialized
      ? `<p class="wizard-p">这台机器的 SnowLuma 已经初始化过（存在 <code>config/webui.json</code>），继续使用原来的 WebUI 密码即可，不需要重设。</p>
         <p class="wizard-p">忘记密码请参考首次登录文档，不要直接删除生产配置。</p>`
      : `<p class="wizard-p">这台机器还没有 SnowLuma WebUI 凭据。设置一个强密码；它只会作为本次启动的 bootstrap 密码传给 SnowLuma，不写入桌面配置、不写日志。</p>
         <label class="field-label" for="wizard-snow-password">SnowLuma 初始密码</label>
         <input class="input setup-input" id="wizard-snow-password" type="password" autocomplete="new-password" placeholder="至少 10 位，含大小写和特殊符号">
         <label class="field-label" for="wizard-snow-password2">再输一次</label>
         <input class="input setup-input" id="wizard-snow-password2" type="password" autocomplete="new-password" placeholder="确认密码">
         ${s?.controlEnabled ? '' : '<p class="wizard-warn">真实控制未启用，需要先启用才能启动 SnowLuma。</p><button class="btn" data-wizard-enable-control type="button">启用真实控制</button>'}`;
  } else if (step === 2) {
    body = `
      <p class="wizard-p">SnowLuma 的 WebUI 是 <code>http://127.0.0.1:5099</code>，用户名 <code>admin</code>，密码用上一步设置的那个。</p>
      <p class="wizard-p">${s?.snowlumaOnline ? '5099 已在线，可以现在登录。' : '如果还没有在线，请先在服务页启动 SnowLuma；首次登录可能需要在页面里完成。'}</p>
      <button class="btn primary" data-wizard-open-embed type="button">打开 SnowLuma 登录页</button>
      <p class="wizard-p">登录后请立即在 SnowLuma 里改成自己的密码。完成后点“下一步”继续配置 bridge。</p>`;
  } else if (step === 3 && s?.bridgeInstalled === false) {
    body = '<p class="wizard-p">这个目录还没有 QQ Bridge。在「环境安装」中选择空目录安装内置组件，完成后可回到「首次设置」查看连接状态。</p>' +
      '<button type="button" class="btn primary" data-migrate="environment">去环境安装</button>';
  } else if (step === 3) {
    body = `
      <p class="wizard-p">qq-bridge 控制台需要令牌，但本机令牌会自动生成，内嵌控制台也会自动注入；你不需要手动输入。</p>
      <p class="wizard-p">当前状态：${s?.bridgeTokenReady ? '令牌已生成' : '还没有令牌，首次启动 bridge 后自动生成'}；${s?.bridgeOnline ? '3100 在线' : 'bridge 未运行'}。</p>
      ${s?.bridgeTokenReady ? '' : '<p class="wizard-warn">如果希望现在生成，请先确保 SnowLuma 的 3000/3001 已就绪，然后点下面的按钮。</p>'}
      <button class="btn" data-wizard-start-bridge type="button" ${s?.controlEnabled && !w.busy ? '' : 'disabled'}>启动 qq-bridge</button>`;
  } else {
    body = `
      <p class="wizard-p">设置步骤已结束。请核对以下状态，缺少的组件可到「环境安装」中补齐。</p>
      <ul class="wizard-list">
        <li>SnowLuma：${s?.webuiInitialized ? '已初始化' : '仍需设置'}</li>
        <li>qq-bridge 令牌：${s?.bridgeTokenReady ? '已生成' : '待首次启动生成'}</li>
      </ul>`;
  }
  const canNext = step !== 1 || Boolean(s?.webuiInitialized);
  const nextLabel = step === total - 1 ? '完成' : '下一步';
  root.innerHTML = `
    <div class="wizard-backdrop" data-wizard-backdrop>
      <section class="wizard" role="dialog" aria-modal="true" aria-label="首次设置向导">
        <header class="wizard-head">
          <div><h3>首次设置</h3><p>一步一步完成，不会替你操作生产账号</p></div>
          <button class="icon-btn" data-wizard-close type="button" title="稍后再说">×</button>
        </header>
        <div class="wizard-dots">${dots}</div>
        <div class="wizard-body">${body}</div>
        ${w.error ? `<div class="wizard-error">${esc(w.error)}</div>` : ''}
        <footer class="wizard-foot">
          <button class="btn ghost" data-wizard-close type="button">稍后再说</button>
          <div class="wizard-nav">
            ${step > 0 ? '<button class="btn" data-wizard-back type="button">上一步</button>' : '<button class="btn" data-migrate="back" type="button">返回安装选择</button>'}
            ${step === 1 && !s?.webuiInitialized
              ? `<button class="btn primary" data-wizard-start-snow type="button" ${s?.controlEnabled && !w.busy ? '' : 'disabled'}>设置并启动 SnowLuma</button>`
              : `<button class="btn primary" data-wizard-next type="button" ${canNext && !w.busy ? '' : 'disabled'}>${nextLabel}</button>`}
          </div>
        </footer>
      </section>
    </div>`;
}

function onboardingDismissed() {
  if (state.settings?.profileMigrationV1 || state.info?.profileStartup || state.info?.safeMode) return true;
  if (state.settings?.onboardingDismissed) return true;
  try { return localStorage.getItem('dafiyu.onboarding.dismissed.v1') === '1'; }
  catch { return false; }
}

async function maybeOpenWizard() {
  if (onboardingDismissed()) return;
  try {
    const status = await api.setupStatus();
    state.setup.status = status;
    if (state.page === 'overview') render();
    if (!onboardingDismissed() && !state.wizard.open) openWizard(0);
  } catch { /* 状态读取失败时不要挡住主界面 */ }
}
