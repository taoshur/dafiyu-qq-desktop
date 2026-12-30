'use strict';

const api = window.dafiyu;

const state = {
  page: 'overview',
  info: null,
  settings: null,
  pathDiscovery: { busy: false, results: [], message: '' },
  snap: null,
  lastRenderedPage: null,
  logsList: null,
  logs: { source: 'bridge', lines: 120, query: '', follow: true, data: null, viewCleared: false },
  backups: null,
  backupBusy: false,
  backupHint: '',
  singing: { data: null, query: '', filter: 'all', loading: false, submitting: false, error: '', timer: null },
  control: { enabled: false, records: {}, sentinel: null, definitions: [] },
  preflight: null,
  startup: null,
  watchdog: null,
  startupStatus: null,
  memory: {
    mode: 'prod',
    status: null,
    list: null,
    type: 'facts',
    q: '',
    dateFrom: '',
    dateTo: '',
    statusFilter: 'pending',
    dead: [],
    reviewUnlocked: false,
    reviewToken: null,
    reviewExpiresAt: 0,
    reviewExpiryTimer: null,
    reviewBusy: false,
    page: 1,
    pageSize: 20,
    sort: 'newest',
    selected: null,
    detail: null,
    showDeleted: false,
    changeAudit: [],
    refreshId: 0,
    busy: false,
    error: null
  },
  diary: { enabled: null, entries: [], date: '', detail: null, busy: false, error: null },
  memoryOverview: null,
  bili: { status: null, busy: false, error: null, timer: null, lastToastAt: 0 },
  douyin: {
    status: null, busy: false, running: false, error: null, loginOpen: false, draft: null,
    contacts: [], chatPeople: [], tab: 'findings', findingsPage: 0,
    activityPageIndex: 0, activityItems: [], activityTotal: 0, activityBusy: false
  },
  chatSettings: null,
  friendSettings: null,
  chatModels: [],
  chatModelsBusy: false,
  chatModelsError: '',
  embed: { service: 'snowluma', result: null, error: null, busy: false },
  setup: { status: null, busy: false, error: null },
  environment: { status: null, busy: false, error: null },
  install: { task: null, targetDir: '', timer: null, busy: false },
  wizard: { open: false, step: 0, status: null, busy: false, error: null, ownerTitle: '爸爸' },
  guide: { open: false, step: 0 },
  busy: false,
  error: null,
  recent: null
};

const PAGE_META = {
  diary: ['日记', '大肥鱼自己决定什么时候写；没有定时任务'],
  overview: ['总览', ''],
  tools: ['本地工具','管理主人私聊中的绘画和翻唱指令'],
  login: ['登录 QQ', '在本机登录页完成验证，扫码后可直接返回首页'],
  agent: ['智能体','DeepSeek Harness · 会话、工具与运行状态'],
  chat: ['对话','设置快速回复使用的模型与连接'],
  friends: ['对话','设置好友申请的处理方式'],
  behavior: ['对话','群聊参与、唤醒与主动联系'],
  sessions: ['对话','查看会话，处理待办请求'],
  access: ['对话','管理允许互动的好友和群聊'],
  persona: ['人格','管理角色和说话风格'],
  slang: ['人格','管理大肥鱼使用的词语'],
  usage: ['用量与费用','按通道和会话查看模型用量与估算费用'],
  storage: ['存储管理', '查看空间占用、清理临时文件和整理翻唱成品'],
  performance: ['性能监控', '资源占用、回复耗时与记忆库检查'],
  services: ['服务管理', '查看 QQ 连接、消息服务与智能体'],
  embed: ['高级控制台', '内嵌本机 WebUI；页面权限与原服务一致'],
  setup: ['首次设置', '首次部署时设置 SnowLuma 密码；bridge 令牌由本机自动生成'],
  environment: ['环境安装', '检测 SnowLuma / qq-bridge / DSH；可自动安装的部分才提供一键安装'],
  startup: ['启动与恢复', '各开关互相独立；默认全部关闭'],
  logs: ['运行日志', '只读查看，不会删除或截断原文件'],
  env: ['环境检查', '启动前先确认运行时、配置与数据目录'],
  config: ['设置', '桌面外观、启动方式与数据管理'],
  memory: ['长期记忆', '大肥鱼记住的人、经历与计划'],
  bilibili: ['B站活动', '大肥鱼在 B 站看了什么；本机台账，不上传'],
  douyin: ['抖音值班', ''],
  singing: ['翻唱', '浏览本地曲库，生成并试听大肥鱼的翻唱'],
  backups: ['数据备份', 'SQLite 一致性快照 + manifest 校验'],
  about: ['关于', '大肥鱼桌面控制台 · 第三阶段（服务控制）']
};

function greeting(title = '爸爸') {
  const hour = new Date().getHours();
  const who = String(title || '爸爸').trim() || '爸爸';
  if (hour < 6) return `夜深了，${who}`;
  if (hour < 11) return `早上好，${who}`;
  if (hour < 14) return `中午好，${who}`;
  if (hour < 18) return `下午好，${who}`;
  return `晚上好，${who}`;
}

function stateText(serviceState) {
  if (serviceState === 'running') return '在线';
  if (serviceState === 'degraded') return '异常';
  if (serviceState === 'starting') return '启动中';
  if (serviceState === 'unknown') return '待确认';
  return '未运行';
}

function layoutMemorySplit() {
  if (state.page !== 'memory') return;
  const view = $('view');
  if (!view) return;
  const sections = [...view.querySelectorAll(':scope > section.card.panel')];
  const list = sections.find((section) => section.querySelector('#memory-search'));
  if (!list) return;
  const detail = sections.find((section) => section !== list && section.querySelector('.memory-detail-head, .memory-audit')) || sections[sections.indexOf(list) + 1];
  if (!detail || detail === list) return;
  const split = document.createElement('div');
  split.className = 'memory-split';
  list.parentNode.insertBefore(split, list);
  split.append(list, detail);
}

function polishBiliTable() {
  if (state.page !== 'bilibili') return;
  const table = document.querySelector('#view .memory-table');
  if (!table) return;
  const headers = [...table.querySelectorAll('thead th')];
  const bvidIndex = headers.findIndex((th) => th.textContent.trim() === 'BV 号');
  if (bvidIndex < 0) return;
  const rows = [...table.querySelectorAll('tbody tr')];
  const hasBvid = rows.some((tr) => tr.children[bvidIndex]?.textContent.trim() !== '—');
  if (!hasBvid) {
    headers[bvidIndex].style.display = 'none';
    rows.forEach((tr) => { if (tr.children[bvidIndex]) tr.children[bvidIndex].style.display = 'none'; });
  }
}

function pruneEmptyDetailFields() {
  document.querySelectorAll('.memory-detail-head + .kv-grid .kv').forEach((row) => {
    const value = row.querySelector('b')?.textContent?.trim();
    if (!value || value === '—' || value === '-') row.remove();
  });
}

const viewScrollSelector = '.memory-table-wrap, .log-body, .table-wrap, [data-scroll-key]';

function captureViewState() {
  const view = $('view');
  if (!view) return null;
  const scrollables = [...view.querySelectorAll(viewScrollSelector)];
  const details = [...view.querySelectorAll('details')];
  const active = document.activeElement;
  return {
    page: state.page,
    windowY: window.scrollY || 0,
    viewTop: view.scrollTop || 0,
    douyinTab: view.querySelector('.douyin-tab[aria-pressed="true"]')?.dataset.douyinTab,
    douyinCookie: state.page === 'douyin' ? $('douyin-cookie')?.value : undefined,
    scrolls: scrollables.map((el) => ({ top: el.scrollTop, left: el.scrollLeft, key: el.dataset.scrollKey })),
    openDetails: details.map((el) => el.open),
    activeId: active && active.id ? active.id : null,
    activeStart: active && typeof active.selectionStart === 'number' ? active.selectionStart : null,
    activeEnd: active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null
  };
}

function restoreViewState(saved) {
  if (!saved || saved.page !== state.page) return;
  if (state.page === 'douyin' && saved.douyinTab !== state.douyin.tab) return;
  const view = $('view');
  if (!view) return;
  const scrollables = [...view.querySelectorAll(viewScrollSelector)];
  saved.scrolls.forEach((pos, index) => {
    if (!scrollables[index] || scrollables[index].dataset.scrollKey !== pos.key) return;
    scrollables[index].scrollTop = pos.top;
    scrollables[index].scrollLeft = pos.left;
  });
  [...view.querySelectorAll('details')].forEach((el, index) => {
    if (saved.openDetails[index] != null) el.open = saved.openDetails[index];
  });
  if (saved.viewTop) view.scrollTop = saved.viewTop;
  if (saved.windowY) window.scrollTo(0, saved.windowY);
  const cookieInput = state.page === 'douyin' && $('douyin-cookie');
  if (cookieInput && saved.douyinCookie) cookieInput.value = saved.douyinCookie;
  if (saved.activeId) {
    const active = document.getElementById(saved.activeId);
    if (active && typeof active.focus === 'function') {
      active.focus({ preventScroll: true });
      try {
        if (saved.activeStart != null && typeof active.setSelectionRange === 'function') {
          active.setSelectionRange(saved.activeStart, saved.activeEnd ?? saved.activeStart);
        }
      } catch { /* not a text control */ }
    }
  }
}

function normalizeMemoryReviewSession() {
  const m = state.memory;
  if (!m?.reviewUnlocked) return false;
  if (Number(m.reviewExpiresAt) > Date.now()) return false;
  m.reviewUnlocked = false;
  m.reviewToken = null;
  m.reviewExpiresAt = 0;
  if (m.reviewExpiryTimer) { clearTimeout(m.reviewExpiryTimer); m.reviewExpiryTimer = null; }
  return true;
}

function scheduleMemoryReviewExpiry() {
  const m = state.memory;
  if (!m?.reviewUnlocked || !m.reviewExpiresAt) return;
  if (m.reviewExpiryTimer) clearTimeout(m.reviewExpiryTimer);
  const remaining = Number(m.reviewExpiresAt) - Date.now();
  m.reviewExpiryTimer = setTimeout(() => {
    m.reviewExpiryTimer = null;
    if (Number(m.reviewExpiresAt) > Date.now()) { scheduleMemoryReviewExpiry(); return; }
    normalizeMemoryReviewSession();
    toast('记忆编辑解锁已过期，请重新解锁');
    if (state.page === 'memory') render();
  }, Math.max(50, remaining + 50));
}

function render() {
  const meta = PAGE_META[state.page] || PAGE_META.overview;
  $('page-title').textContent = meta[0];
  const subtitle = $('page-subtitle');
  subtitle.textContent = meta[1];
  subtitle.hidden = !meta[1];

  document.querySelector('[data-page="agent"]').hidden=!api.agentRead;
  const subnav = $('section-nav');
  const currentLink = subnav.querySelector(`[data-open-page="${state.page}"]`);
  const currentSection = currentLink?.parentElement;
  subnav.hidden = !currentSection;
  for (const section of subnav.children) section.hidden = section !== currentSection;
  subnav.querySelectorAll('.section-link').forEach((btn) => {
    btn.classList.toggle('is-active', btn === currentLink);
    if (btn === currentLink) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  const primaryPage = currentSection?.dataset.navSection || state.page;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    const active = btn.dataset.page === primaryPage;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', btn.dataset.page === state.page ? 'page' : 'true');
    else btn.removeAttribute('aria-current');
  });
  $('side-greeting').textContent = greeting(state.settings?.ownerTitle);

  $('refresh-btn').hidden=['agent','chat','friends','tools'].includes(state.page);
  const on = Boolean(state.control?.enabled);
  const safeMode = Boolean(state.info?.safeMode);
  const pill = document.getElementById('mode-pill');
  if (pill) {
    pill.textContent = safeMode ? '安全模式' : on ? '控制：开启' : '控制：关闭';
    pill.classList.toggle('control-off', !on);
    pill.classList.toggle('control-on', on);
  }

  const view = $('view');
  view.dataset.page = state.page;
  if (state.error || !state.snap || state.page !== 'overview') homeMotion.clear();
  if (state.error) {
    view.innerHTML = `<div class="card panel"><div class="section-title"><h3>检测失败</h3></div><p class="service-detail">${esc(state.error)}</p></div>`;
    return;
  }

  const snapshot = state.snap;
  if (!snapshot && !['setup', 'environment', 'bilibili', 'douyin', 'singing'].includes(state.page)) {
    view.innerHTML = '<div class="log-empty" style="padding:30px">正在读取运行状态…</div>';
    return;
  }

  normalizeMemoryReviewSession();
  let html = '';
  if (state.page === 'overview') html = overview(snapshot);
  else if (state.page === 'performance') html = performancePage();
  else if (state.page === 'storage') html = storagePage();
  else if (state.page === 'services') html = servicesPage(snapshot);
  else if (state.page === 'tools') html = toolsPage();
  else if (state.page === 'agent') html = agentUI.html();
  else if (state.page === 'chat') html = chatPage();
  else if (state.page === 'friends') html = friendsPage();
  else if (isPanel(state.page)) html = panelPage(snapshot);
  else if (state.page === 'embed') html = embedPage(snapshot);
  else if (state.page === 'setup') html = setupPage();
  else if (state.page === 'environment') html = environmentPage();
  else if (state.page === 'bilibili') html = biliPage();
  else if (state.page === 'douyin') html = douyinPage();
  else if (state.page === 'singing') html = singingPage();
  else if (state.page === 'startup') html = startupPage();
  else if (state.page === 'logs') html = logsPage();
  else if (state.page === 'env') html = envPage(snapshot);
  else if (state.page === 'config') { html = configPage(snapshot); }
  else if (state.page === 'memory') html = memoryPage();
  else if (state.page === 'diary') html = diaryPage();
  else if (state.page === 'backups') html = backupsPage();
  else html = aboutPage();

  const pageChanged = state.lastRenderedPage !== state.page;
  const preserved = captureViewState();
  view.innerHTML = html;
  homeMotion.sync(view, state.settings?.resourceMode === 'eco');
  layoutMemorySplit();
  restoreViewState(preserved);
  if (pageChanged) {
    view.classList.remove('fade-in');
    void view.offsetWidth;
    view.classList.add('fade-in');
    state.lastRenderedPage = state.page;
  }

  if (state.page === 'overview') refreshHomeStats();
  if (state.page === 'logs') {
    renderLogBody();
    loadLogs();
  }
  if (usesWebview(state.page)) setTimeout(() => { placeEmbed(); }, 0);
  pruneEmptyDetailFields();
  polishBiliTable();
  renderGuide(state);
}

function highlight(line) {
  const escaped = esc(line);
  const query = state.logs.query.trim();
  if (!query) return escaped;
  try {
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    return escaped.replace(pattern, (match) => `<mark>${match}</mark>`);
  } catch {
    return escaped;
  }
}

function renderLogBody() {
  const body = $('log-body');
  if (!body) return;
  const data = state.logs.data;
  if (!data) {
    body.innerHTML = '<span class="log-empty">读取中…</span>';
    return;
  }
  if (!data.exists) {
    body.innerHTML = `<span class="log-empty">日志文件尚未生成：${esc(data.file)}</span>`;
    return;
  }
  if (state.logs.viewCleared) {
    body.innerHTML = '<span class="log-empty">视图已清空（原文件未改动）。点「跟随」或切换来源可重新读取。</span>';
    return;
  }
  const query = state.logs.query.trim().toLowerCase();
  const lines = (data.lines || []).filter((line) => !query || line.toLowerCase().includes(query));
  if (!lines.length) {
    body.innerHTML = `<span class="log-empty">${query ? '没有匹配的行' : '（空）'}</span>`;
    return;
  }
  const prev=body._renderedLog;
  let offset=0, reused=0;
  if (prev && prev.query===query && prev.source===data.file && prev.lines.length===body.childElementCount && body.firstElementChild?.classList.contains('log-line')) {
    // Reuse an unchanged prefix or a sliding tail, including repeated log lines.
    for(;offset<prev.lines.length;offset++){
      if(prev.lines[offset]!==lines[0])continue;
      const n=Math.min(lines.length,prev.lines.length-offset);
      let i=1;
      while(i<n && prev.lines[offset+i]===lines[i])i++;
      if(i===n){reused=n;break;}
    }
  }
  if (!reused) body.replaceChildren();
  else {
    for(let i=0;i<offset;i++)body.firstElementChild.remove();
    while(body.childElementCount>reused)body.lastElementChild.remove();
    if(offset)for(let i=0;i<reused;i++)body.children[i].firstElementChild.textContent=String(i+1);
  }
  const appended = lines.slice(reused).map((line, index) => {
    const cls = /error|失败|异常|fatal|exception/i.test(line) ? 'err'
      : /warn|警告|超时|timeout/i.test(line) ? 'warn'
        : /info|在线|已启动|connected/i.test(line) ? 'info' : '';
    return `<span class="log-line ${cls}"><span class="ln">${reused + index + 1}</span>${highlight(line)}</span>`;
  }).join('');
  if(appended)body.insertAdjacentHTML('beforeend',appended);
  body._renderedLog={query,source:data.file,lines};
  const meta = $('log-meta');
  if (meta) meta.textContent = `${fmtSize(data.size)} · ${fmtTime(data.mtimeMs)} · 显示 ${lines.length} 行${data.truncated ? '（已截断）' : ''}`;
  const file = $('log-file');
  if (file) file.textContent = data.file;
  if (state.logs.follow) body.scrollTop = body.scrollHeight;
}

let logRequest = 0;
async function loadLogs(force = true, follow = false) {
  if (!force || state.busy || (follow && state.logs.viewCleared)) return;
  const revision = ++logRequest;
  const { source, lines, data: old } = state.logs;
  const current = () => revision === logRequest && state.page === 'logs' &&
    state.logs.source === source && state.logs.lines === lines && (!follow || state.logs.follow);
  try {
    const previous = follow && old?.source === source
      ? { file: old.file, size: old.size, exists: old.exists, mtimeMs: old.mtimeMs, limit: old.limit } : undefined;
    const data = await api.logsTail({ source, lines, previous });
    if (!current() || data.unchanged) return;
    state.logs.data = data;
    state.logs.viewCleared = false;
    renderLogBody();
  } catch (error) {
    if (!current()) return;
    const body = $('log-body');
    if (body) body.innerHTML = `<span class="log-empty">读取失败：${esc(error.message)}</span>`;
  }
}

async function refreshDiary(doRender = true) {
  if (state.diary.busy) return;
  state.diary.busy = true;
  state.diary.error = null;
  try {
    const result = await api.diaryList();
    state.diary.enabled = result?.enabled === true;
    state.diary.entries = Array.isArray(result?.entries) ? result.entries : [];
    if (!state.diary.entries.some((x) => x.date === state.diary.date)) {
      state.diary.date = state.diary.entries[0]?.date || '';
    }
    if (state.diary.date) state.diary.detail = await api.diaryGet(state.diary.date);
    else state.diary.detail = null;
  } catch (error) {
    state.diary.error = error.message;
  } finally {
    state.diary.busy = false;
    if (doRender && state.page === 'diary') render();
  }
}

async function selectDiaryDate(date) {
  state.diary.date = String(date || '');
  try {
    state.diary.detail = state.diary.date ? await api.diaryGet(state.diary.date) : null;
  } catch (error) {
    toast(`读取日记失败：${error.message}`);
  }
  if (state.page === 'diary') render();
}

async function setDiaryEnabled(enabled) {
  try {
    const result = await api.diarySetEnabled(enabled === true);
    state.diary.enabled = result?.enabled === true;
    toast(result?.enabled ? '已允许大肥鱼自己写日记；重启 qqbridge 后生效' : '已关闭日记工具；重启 qqbridge 后生效');
  } catch (error) {
    toast(`修改日记开关失败：${error.message}`);
  }
  if (state.page === 'diary') render();
}

async function refreshBackups(doRender = true) {
  try {
    state.backups = await api.backups();
  } catch (error) {
    toast(`读取备份列表失败：${error.message}`);
  }
  if (doRender && state.page === 'backups') render();
}

async function runBackup() {
  if (state.backupBusy) return;
  state.backupBusy = true;
  state.backupHint = '正在生成 SQLite 一致性快照并校验…';
  render();
  try {
    const result = await api.backupCreate();
    const missing = result.verify?.manifest?.databases?.filter(d=>!d.exists).map(d=>d.name) || [];
    const verifyText = (result.verify?.ok ? '校验通过' : '校验失败') + (missing.length ? ' · 未找到 '+missing.join('、') : '');
    state.backupHint = `最近备份 ${new Date(result.createdAt).toLocaleString()} · ${result.files} 个文件 · ${verifyText}`;
    toast(`备份完成：${result.files} 个文件，${fmtSize(result.sizeBytes)}，${verifyText}\n${result.dir}`);
    await refreshBackups(false);
  } catch (error) {
    state.backupHint = '备份失败，详见桌面日志';
    toast(`备份失败：${error.message}`);
  } finally {
    state.backupBusy = false;
    if (state.page === 'backups') render();
  }
}

async function runVerify(dir) {
  toast('正在校验备份…');
  try {
    const result = await api.backupVerify(dir);
    if (result.ok) {
      const counts = result.counts ? `traits ${result.counts.traits} / evidence ${result.counts.evidence}` : '';
      toast(`校验通过：${result.checked} 个文件${result.integrity ? '，SQLite 完整性正常' : ''}${counts ? `（${counts}）` : ''}`);
    } else {
      toast(`校验失败：${result.errors.slice(0, 5).join('；')}`);
    }
  } catch (error) {
    toast(`校验失败：${error.message}`);
  }
}

function exportBackupData(dir) {
  showModal({
    title: '导出完整数据包',
    body: [
      '将导出这个备份中的：',
      '· 角色 / 人格设定',
      '· 记忆数据库 memory.db',
      '· qqbridge 配置（已移除 token、API Key、密码等敏感字段）',
      '· state 状态数据',
      '',
      '不包含日志、模型和音频。导出包仍包含私人记忆，请不要公开分享。'
    ].join('\n'),
    confirmText: '选择保存位置',
    onConfirm: async () => {
      try {
        const result = await api.backupExport(dir);
        if (result?.cancelled) return;
        toast(`数据包已导出：${result.path}`);
      } catch (error) {
        toast(`导出失败：${error.message}`);
      }
    }
  });
}

function askRestoreDrill(dir) {
  showModal({
    title: '恢复演练？',
    body: [
      '在临时目录逐库校验快照、记录数、主键及时间，结束后清理演练副本。',
      '不会覆盖生产 memory.db、WAL 或聊天记录；不会停止服务。',
      '这是验证备份可用性，不是生产恢复。'
    ].join('\n'),
    confirmText: '开始演练',
    onConfirm: async () => {
      try {
        const r = await api.backupRestoreDrill(dir);
        toast(`恢复演练${r.ok ? '通过' : '未通过'}：${r.checked?.join('、') || r.integrity}`);
      } catch (error) {
        toast(`恢复演练失败：${error.message}`);
      }
    }
  });
}

function showModal({ title, body, confirmText = '确认', danger = false, onConfirm }) {
  const root = $('modal-root');
  root.innerHTML = `
    <div class="modal-mask">
      <div class="modal" role="dialog" aria-modal="true">
        <h3>${esc(title)}</h3>
        <div class="modal-body">${esc(body)}</div>
        <div class="modal-actions">
          <button class="btn" data-modal-cancel type="button">取消</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" data-modal-confirm type="button">${esc(confirmText)}</button>
        </div>
      </div>
    </div>`;
  const close = () => { root.innerHTML = ''; };
  root.querySelector('[data-modal-cancel]').addEventListener('click', close);
  root.querySelector('[data-modal-confirm]').addEventListener('click', () => { close(); onConfirm(); });
  root.querySelector('.modal-mask').addEventListener('click', (event) => {
    if (event.target.classList.contains('modal-mask')) close();
  });
}

// Rust reads ports, process owners and health endpoints without the scheduled-task probes.
const serviceWatch = { stable: 0, timer: null, request: null, again: false, revision: 0, extras: null, extrasAt: 0 };
function servicesVisible() {
  return Boolean(api.serviceSnapshot && state.page === 'services' && !document.hidden);
}

function serviceViewKey() {
  const snap = state.snap;
  return JSON.stringify([state.error, snap?.services, snap?.plan, snap?.qq?.label, state.control,
    state.watchdog?.verdict, state.watchdog?.hint, state.startupStatus,
    Boolean(snap?.residentEngine?.nativeBusy || snap?.residentEngine?.extracting ||
      snap?.residentEngine?.adapterBusy || snap?.residentEngine?.queuedWork>0)]);
}

function serviceCheckedAt() {
  return state.snap?.at ? new Date(state.snap.at).toLocaleTimeString('zh-CN', { hour12: false }) : '检查中…';
}

function refreshServiceNotices(force) {
  if (serviceWatch.extras || (!force && Date.now() - serviceWatch.extrasAt < 18000)) return;
  serviceWatch.extrasAt = Date.now();
  serviceWatch.extras = Promise.all([
    api.watchdogStatus().catch(() => null), api.startupStatus().catch(() => null)
  ]).then(([watchdog, startup]) => {
    if (!servicesVisible()) { serviceWatch.extrasAt = 0; return; }
    const before = serviceViewKey();
    state.watchdog = watchdog;
    state.startupStatus = startup;
    if (before !== serviceViewKey()) render();
  }).finally(() => { serviceWatch.extras = null; });
}

function refreshServices() {
  clearTimeout(serviceWatch.timer);
  if (!servicesVisible()) return;
  if (serviceWatch.request) {
    serviceWatch.again = true;
    return serviceWatch.request;
  }
  serviceWatch.request = (async () => {
    do {
      serviceWatch.again = false;
      const revision = serviceWatch.revision;
      try {
        const [snapshot, control] = await Promise.all([api.serviceSnapshot(), api.controlState().catch(() => null)]);
        if (revision !== serviceWatch.revision || !servicesVisible()) continue;
        const before = serviceViewKey();
        state.snap = snapshot;
        if (control) state.control = control;
        state.error = null;
        if (before !== serviceViewKey()) {
          serviceWatch.stable = 0;
          render();
        } else {
          serviceWatch.stable = Math.min(2, serviceWatch.stable + 1);
          const clock = $('service-checked');
          if (clock) clock.textContent = serviceCheckedAt();
        }
      } catch (error) {
        if (revision !== serviceWatch.revision || !servicesVisible()) continue;
        serviceWatch.stable = 0;
        const message = `无法读取运行状态：${error.message}`;
        if (state.error !== message) { state.error = message; render(); }
      }
    } while (serviceWatch.again && servicesVisible());
  })().finally(() => {
    serviceWatch.request = null;
    if (!servicesVisible()) return;
    const transitioning = state.serviceAction || state.batchStop || state.snap?.services?.some(
      item => item.state === 'starting' || item.recovering);
    const mode = state.settings?.resourceMode;
    // A native port/exit event still requests a fresh snapshot immediately.
    // The slower fallback covers login and health changes on the same ports.
    const stable = serviceWatch.stable >= 2 && !state.error && !state.snap?.qq?.needsLogin &&
      !state.snap?.services?.some(item => item.state === 'degraded');
    const interval = transitioning ? 450 : stable ? (mode==='eco'?5000:mode==='performance'?1200:2400)
      : (mode==='eco'?1800:800);
    const scanMs=state.error ? 0 : Number(state.snap?.elapsedMs) || 0;
    serviceWatch.timer=setTimeout(refreshServices,Math.max(300,interval-Math.max(0,scanMs)));
  });
  return serviceWatch.request;
}

function syncServiceWatch() {
  if (!api.serviceSnapshot) return;
  serviceWatch.stable = 0;
  api.watchServices?.(servicesVisible()).catch(() => {});
  serviceWatch.revision++;
  clearTimeout(serviceWatch.timer);
  if (servicesVisible()) {
    serviceWatch.timer = setTimeout(() => {
      if (!servicesVisible()) return;
      refreshServices();
      refreshServiceNotices(false);
    }, 0);
  }
}

async function runServiceAction(id, label, action) {
  if (!api.serviceSnapshot) return action();
  if (state.serviceAction) throw new Error('请等待当前操作完成');
  state.diagnosticReport=null;
  serviceWatch.stable = 0;
  state.serviceAction = { id, label };
  if (servicesVisible() || state.page==='overview') render();
  try {
    return await action();
  } finally {
    serviceWatch.stable = 0;
    // Discard any probe that began before the control command completed.
    serviceWatch.revision++;
    state.serviceAction = null;
    if (state.page==='overview') render();
    if (servicesVisible()) {
      render();
      // Successful operations refresh immediately. Also cover failure and confirmation paths.
      clearTimeout(serviceWatch.timer);
      serviceWatch.timer = setTimeout(refreshServices, 0);
    }
  }
}

async function refreshControl() {
  const revision = serviceWatch.revision;
  try {
    const control = await api.controlState();
    if (revision === serviceWatch.revision || !servicesVisible()) state.control = control;
  } catch {
    /* 控制状态读取失败不影响只读展示 */
  }
}

async function refreshAll() {
  if (servicesVisible()) return refreshServices();
  if(state.page==='overview')return refresh(true);
  await refresh(false);
  await refreshControl();
  render();
}

async function diagnoseServices(save=false) {
  if (state.diagnosing || !api.diagnostics) return;
  state.diagnosing=true;
  state.diagnosticError='';
  state.diagnosticReport=null;
  if(state.page==='services') render();
  try {
    const report=await api.diagnostics(save);
    state.diagnosticReport=report;
    if(save) toast(report.exported?'已导出脱敏诊断报告':'已取消导出');
  } catch(e) { state.diagnosticError='本次检查未完成，'+e.message; }
  finally {
    state.diagnosing=false;
    if(state.page==='services') render();
  }
}

function askStopManaged(){
  const targets=managedStopTargets(state.snap,state.control);
  if(!targets.length || state.batchStop || state.serviceAction) return;
  showModal({
    title:'停止全部托管服务？',
    body:'将依次停止 '+targets.map(t=>t.name).join('、')+'。遇到活动任务或身份变化会暂停，外部启动的服务保持运行。',
    confirmText:'开始停止',danger:true,onConfirm:()=>stopManaged(targets)
  });
}
async function stopManaged(targets,confirmed=false) {
  if(state.batchStop || state.serviceAction || !targets.length)return;
  const [first,...rest]=targets;
  state.batchStop={id:first.id,label:'正在停止…'};
  try {
    const control=await api.controlState();
    const record=control?.records?.[first.id];
    if(!control?.enabled || !record || record.pid!==first.pid || record.startMs!==first.startMs) {
      toast('托管记录已变化，已停止本次操作');
      return;
    }
    const result=await runServiceAction(first.id,'正在停止…',()=>api.controlStop(first.id,false,confirmed));
    if(!result.ok){
      if(result.needsConfirm && !confirmed){
        showModal({title:first.name+' 需要确认',body:(result.reason||'可能有任务正在进行')+'。继续停止可能中断回复或记忆写入，取消后将保留剩余服务。',confirmText:'仍然停止',danger:true,onConfirm:()=>stopManaged(targets,true)});
      }else toast(first.name+' 未停止，后续服务已保留。'+(result.reason||'请单独核对服务状态'));
      return;
    }
  } catch(e){toast('已暂停批量停止。'+e.message);return;}
  finally {state.batchStop=null; if(servicesVisible())render();}
  if(rest.length) return stopManaged(rest);
  toast('已停止所选托管服务');
  await refreshAll();
}

async function retryProfile() {
  const source=state.settings?.repoRoot;
  if(profileBusy||!source||state.info?.profileStartup?.state!=='blocked')return;
  profileBusy=true;
  state.diagnosticReport=null;
  state.info.profileStartup={state:'checking'};
  state.memoryOverview=null;
  serviceWatch.revision++;
  render();
  try {
    const job=await api.migrationApply({source,action:'profile-retry',confirmed:true});
    state.info.profileStartup=job;
    state.settings=await api.settingsGet();
    toast('迁移已完成，已按原设置恢复启动策略');
  } catch(e) {
    if(state.info.profileStartup?.state!=='copied')state.info.profileStartup={state:'blocked',reason:e.message};
    toast(e.message);
  } finally {
    profileBusy=false;
    state.info=await api.info().catch(()=>state.info);
    state.settings=await api.settingsGet().catch(()=>state.settings);
    render();
    await refresh(true);
  }
}

async function startService(id, env = {}) {
  if (!state.control.enabled) { toast('真实控制未启用：请先在服务页开启'); return; }
  if (!api.serviceSnapshot) toast('正在启动，等待健康检查…');
  try {
    const result = await runServiceAction(id, '正在启动…', () => api.controlStart(id, env));
    if (result.ok) {
      toast(result.starting ? result.reason : `已启动 ${id}（PID ${result.record.pid}）`);
    } else {
      toast(`启动失败：${result.reason}`);
    }
  } catch (error) {
    toast(`启动失败：${error.message}`);
  }
  await refreshAll();
}

async function stopService(id, { force = false, thenStart = false, confirmBusy = false } = {}) {
  try {
    const result = await runServiceAction(id, '正在停止…', () => api.controlStop(id, force, confirmBusy));
    if (result.ok) {
      if (!thenStart) toast(`已停止 ${id}${result.forced ? '（强制结束）' : ''}${result.sentinel ? '；已保留 watchdog 哨兵，避免被自动拉起' : ''}`);
      await refreshAll();
      if (thenStart) await startService(id);
      return;
    }
    if (result.needsConfirm && !confirmBusy) {
      const reasons = (result.reasons?.length ? result.reasons : [result.reason || '请确认是否有未完成的任务']).join('\n· ');
      showModal({
        title: result.busy === 'busy' ? '检测到正在活动' : '无法确认是否空闲',
        body: [
          result.busy === 'busy'
            ? '最近 10 秒内有消息处理、工具调用或记忆写入的迹象。'
            : '活动信号缺失或处于灰区，无法确认任务是否空闲。',
          '',
          `· ${reasons}`,
          '',
          '停止可能中断正在执行的 agent 任务或丢失未完成的记忆写入。只有在你确认可以中断时才继续。'
        ].join('\n'),
        confirmText: '仍然停止',
        danger: true,
        onConfirm: () => stopService(id, { force, thenStart, confirmBusy: true })
      });
      return;
    }
    if (result.needsForce && !result.cooperativeOnly && !force) {
      const pids = (result.alive || []).map((item) => item.pid).join(', ');
      showModal({
        title: '正常退出超时',
        body: `进程 ${pids} 在等待时间内没有退出。\n\n强制结束可能丢失未落盘的数据；只有在确认服务确实无响应时才继续。`,
        confirmText: '强制结束',
        danger: true,
        onConfirm: () => stopService(id, { force: true, thenStart })
      });
      return;
    }
    toast(`停止失败：${result.reason}`);
  } catch (error) {
    toast(`停止失败：${error.message}`);
  }
}

function askStop(id) {
  const service = (state.snap.services || []).find((item) => item.id === id) || { name: id, pid: '—', ports: [] };
  const record = state.control.records[id];
  if (!record) { toast('该服务不是由本软件启动的，拒绝停止'); return; }
  showModal({
    title: `停止 ${service.name}？`,
    body: [
      `PID：${record.pid}`,
      `启动时间：${new Date(record.startMs).toLocaleString()}`,
      `托管状态：${service.owned ? "已确认归属" : "等待复核"}`,
      '',
      id === 'bridge'
        ? '将请求桥接保存状态并停止。停止意图会阻止管理器自动恢复该服务。'
        : '只会停止由本软件启动的这个实例；外部启动的进程不会被触碰。',
      '',
      '优先尝试正常退出；超时后再由你确认是否强制结束。'
    ].join('\n'),
    confirmText: '停止',
    danger: true,
    onConfirm: () => stopService(id)
  });
}

function askRestart(id) {
  const record = state.control.records[id];
  if (!record) { toast('只有由本软件启动的服务才能重启'); return; }
  showModal({
    title: id==='bridge'?'重启回复服务？':`重启 ${id}？`,
    body: '会先停止再启动，期间服务短暂不可用。停止阶段同样优先正常退出，超时需再次确认强制结束。',
    confirmText: '重启',
    danger: true,
    onConfirm: () => stopService(id, { thenStart: true })
  });
}

async function startAllServices() {
  if (!state.control?.enabled) { toast('请先启用真实控制'); return; }
  const targets = startAllTargets(state.snap);
  if(state.info?.profileStartup?.state==='blocked')return toast('请在总览先重试迁移');
  if (!targets.length) { toast('没有需要启动的服务'); return; }
  for (const item of targets) {
    try {
      if(item.id==='bridge' && api.serviceSnapshot){
        const fresh=await api.serviceSnapshot();
        if(fresh.services?.find(s=>s.id==='snowluma')?.state!=='running'){
          toast('网关尚未就绪，请核对 QQ 登录后继续启动桥接');break;
        }
      }
      const result = await runServiceAction(item.id, '正在启动…', () => api.controlStart(item.id));
      if (!result.ok && !result.starting) {
        toast(`${item.name} 启动失败：${result.reason || '未知错误'}`);
        break;
      }
    } catch (error) {
      toast(`${item.name} 启动失败：${error.message}`);
      break;
    }
  }
  await refresh(true);
}

function toggleControl() {
  if (state.control.enabled) {
    showModal({
      title: '关闭真实服务控制？',
      body: '关闭后启动/停止按钮会禁用；这不会停止任何正在运行的服务，也不会改动 watchdog 设置。',
      confirmText: '关闭',
      onConfirm: async () => {
        await api.controlSetEnabled(false);
        await refreshControl();
        render();
        toast('真实控制已关闭');
      }
    });
    return;
  }
  showModal({
    title: '启用真实服务控制？',
    body: [
      '启用后，「启动 / 停止 / 重启」会真实作用于本机进程。',
      '',
      '安全约束：',
      '· 只会停止由本软件启动、且 PID + 启动时间 + 路径 + 命令行都匹配的进程；',
      '· 外部启动的服务只检测，不提供停止；',
      '· 停止 qq-bridge 会协调 supervisor 与 watchdog，避免被自动拉起；',
      '· 桌面软件关闭不会停止机器人。',
      '',
      '首次真实操作前，请确认目标进程与影响范围。'
    ].join('\n'),
    confirmText: '启用',
    onConfirm: async () => {
      await api.controlSetEnabled(true);
      await refreshControl();
      render();
      toast('真实控制已启用');
    }
  });
}

async function runPreflight() {
  toast('正在做首次操作预检…');
  try {
    state.preflight = await api.controlPreflight();
    render();
    toast(state.preflight.ok ? '预检通过：未发现阻断项' : '预检发现问题，请查看列表');
  } catch (error) {
    toast(`预检失败：${error.message}`);
  }
}

async function recoverSentinel() {
  try {
    const result = await api.controlRecoverSentinel();
    toast(result.ok ? result.reason : `未恢复：${result.reason}`);
  } catch (error) {
    toast(`恢复失败：${error.message}`);
  }
  await refreshAll();
}

function askOriginalLaunch() {
  showModal({
    title: '用原启动方式启动 qq-bridge？',
    body: [
      '将调用项目自带的隐藏启动脚本（与计划任务相同的启动方式）。',
      '启动后本软件不接管停止；若需要接管，请改用「启动」按钮由桌面拉起。',
      '仅在 qq-bridge 未运行时可用，避免重复实例。'
    ].join('\n'),
    confirmText: '启动',
    onConfirm: async () => {
      try {
        const result = await runServiceAction('bridge', '正在启动…', () => api.controlStartOriginal());
        toast(result.ok ? '已通过原启动器启动（本软件不接管停止）' : `启动失败：${result.reason}`);
      } catch (error) {
        toast(`启动失败：${error.message}`);
      }
      await refreshAll();
    }
  });
}

async function saveOwnerTitle(title) {
  const current = state.settings || await api.settingsGet();
  state.settings = await api.settingsSave({ ...current, ownerTitle: title });
  state.wizard.ownerTitle = state.settings.ownerTitle;
  return state.settings;
}

async function exportDesktopConfig() {
  try {
    const result = await api.configExport();
    if (!result?.ok) {
      if (!result?.cancelled) toast('导出失败');
      return;
    }
    toast(`桌面配置已导出：${result.path}`);
  } catch (error) {
    toast(`导出失败：${error.message}`);
  }
}

async function exportFullDataPackage() {
  showModal({
    title: '导出完整数据（人格 + 记忆）',
    body: [
      '将选择最近一次桌面备份并导出为 ZIP。',
      '包含：角色 / 人格设定、memory.db、脱敏后的 qqbridge 配置、state 状态数据。',
      '不包含：token、API Key、密码、日志、模型和音频。',
      '',
      '导出包仍包含私人记忆，请不要公开分享。'
    ].join('\n'),
    confirmText: '选择保存位置',
    onConfirm: async () => {
      try {
        const result = await api.backupExportLatest();
        if (result?.cancelled) return;
        toast(`完整数据已导出：${result.path}`);
      } catch (error) {
        toast(`导出失败：${error.message}`);
      }
    }
  });
}

async function importDesktopConfig() {
  try {
    const picked = await api.configPick();
    if (!picked?.ok) {
      if (!picked?.cancelled) toast('未选择配置文件');
      return;
    }
    const preview = await api.configPreview(picked.path);
    if (!preview?.ok) { toast('配置文件无效'); return; }
    const labels = {
      ownerTitle: '称呼', theme: '界面主题', repoRoot: 'qq-bridge 目录', snowlumaRoot: 'SnowLuma 目录',
      dshExe: 'DSH 可执行文件', controlEnabled: '真实控制', managerAutostart: '管理器登录自启',
      botAutostart: '机器人自启', autoRecovery: 'SnowLuma 异常恢复', bridgeRecovery: 'QQ Bridge 异常恢复'
    };
    const diff = (preview.diff || []).map((row) => `${labels[row.key] || row.key}: ${row.before ?? '空'} → ${row.after ?? '空'}`);
    showModal({
      title: '导入桌面配置',
      body: [
        `来源：${preview.path}`,
        preview.meta?.exportedAt ? `导出时间：${preview.meta.exportedAt}` : '',
        '',
        diff.length ? '将要修改：' : '配置与当前一致。',
        ...diff,
        '',
        '只影响桌面配置；不会写入 token、Cookie、API Key 或记忆库。'
      ].filter(Boolean).join('\n'),
      confirmText: '确认导入',
      onConfirm: async () => {
        try {
          const result = await api.configImport(picked.path);
          if (!result?.ok) { toast(`导入失败：${result?.reason || '未知错误'}`); return; }
          state.settings = result.settings;
          applyTheme(result.settings?.theme);
          toast('桌面配置已导入');
          await refresh(true);
        } catch (error) {
          toast(`导入失败：${error.message}`);
        }
      }
    });
  } catch (error) {
    toast(`导入失败：${error.message}`);
  }
}

async function discoverDesktopPaths(chooseFolder = false) {
  const search = state.pathDiscovery;
  if (search.busy) return;
  search.busy = true;
  search.message = '';
  const update = () => {
    const panel = $('cfg-path-discovery');
    if (panel) panel.innerHTML = pathDiscoveryPanel();
  };
  update();
  $('cfg-path-discovery')?.scrollIntoView({ block: 'nearest' });
  try {
    const results = await api.settingsFindInstallations({ chooseFolder });
    if (results !== null) {
      search.results = results;
      search.message = results.length
        ? '选中要接入的组件，把目录填入上方，再保存桌面设置。'
        : '没有找到符合条件的目录。可选择以前常用的磁盘或文件夹继续查找。';
    }
  } catch (error) {
    search.message = `查找失败：${error.message}`;
  } finally {
    search.busy = false;
    update();
  }
}

let profileBusy=false;
function migrateProfile(back) {
  if(!back && state.info?.profileStartup?.state==='blocked')return retryProfile();
  const source=state.settings?.repoRoot;
  if(!source||profileBusy)return;
  showModal({
    title:back?'切回迁移前的项目？':'复制并迁移当前项目？',
    body:back?`将使用 ${state.settings.migrationOrigin}。当前副本和新增数据会保留，不合并到原项目。`:
      `从 ${source} 复制到本机应用数据目录 DafiyuProfiles。核对配置、文件和数据库后才切换。请预留空间，完成前不要启动或修改桥接。`,
    confirmText:back?'切回原项目':'开始迁移',
    onConfirm:async()=>{
      if(profileBusy||state.settings?.repoRoot!==source)return;
      profileBusy=true;
      toast(back?'正在核对原项目…':'正在复制并核对数据，请稍候…');
      let result;
      try {
        result=await api.migrationApply({source,action:back?'profile-return':'profile-copy',confirmed:true});
        state.settings=await api.settingsGet();
        state.info=await api.info();
        await refresh(true);
        toast(back?'已切回原项目，迁移副本已保留':`已迁移 ${result.files} 个文件、${result.databases} 个数据库。启动前请核对记忆和设置。`);
      } catch(error){
        toast((result?'项目已切换，请刷新界面。':'未切换项目。')+error.message);
      } finally {profileBusy=false}
    }
  });
}

function toolsPage(){
  const active=state.settings?.residentTools===true;
  return `<section class="card panel"><div class="section-title"><h3>主人私聊指令</h3><span>${active?'已开启':'已关闭'}</span></div>
    <label><input type="checkbox" id="cfg-owner-tools" ${active?'checked':''}> 允许主人直接调用已配置的本机绘画与翻唱工具</label>
    <div class="overview-item"><div><h3>绘画</h3><p>发送「/画图 描述」，例如「/画图 黄昏海边的小猫」。</p></div></div>
    <div class="overview-item"><div><h3>点歌</h3><p>发送「/点歌 完整曲名」，同名歌曲可以回复编号选择。</p></div>
    <button type="button" class="btn" data-open-page="singing">打开曲库</button></div>
    <div class="backup-toolbar"><button type="button" class="btn primary" id="save-tools" ${state.info?.safeMode || !state.settings?'disabled':''}>保存工具设置</button>
    <span class="backup-hint">重启回复服务后生效。其他会话的工具权限保持不变。</span></div></section>`;
}
async function saveTools(){
  const button=$('save-tools');
  if(!button || button.disabled || profileBusy)return;
  button.disabled=true;
  try{
    state.settings=await api.settingsSave({residentTools:$('cfg-owner-tools').checked});
    toast('已保存，请在总览重启回复服务');
    if(state.page==='tools') render();
  }catch(error){toast(error.message)}finally{button.disabled=false}
}

async function saveDesktopPaths() {
  if(profileBusy)return toast('请等待迁移完成');
  const ownerTitle = $('cfg-ownerTitle')?.value.trim();
  const repoRoot = $('cfg-repoRoot')?.value.trim();
  const snowlumaRoot = $('cfg-snowlumaRoot')?.value.trim();
  const dshExe = $('cfg-dshExe')?.value.trim();
  const theme = $('cfg-theme')?.value || state.settings?.theme || 'dark';
  try {
    const current = await api.settingsGet();
    const saved = await api.settingsSave({
      ownerTitle, repoRoot, snowlumaRoot, dshExe, theme,
      ...($('cfg-harness')?{embeddedHarness:$('cfg-harness').checked}:{}),
      resourceMode: $('cfg-resource-mode')?.value || current.resourceMode || 'balanced'
    });
    state.settings = saved;
    applyTheme(saved.theme);
    toast(saved.embeddedHarness!==current.embeddedHarness?'已保存，请在总览重启回复服务':'桌面设置已保存（未重启服务，未改项目配置）');
    await refresh(true);
  } catch (error) {
    toast(`保存失败：${error.message}`);
  }
}

async function refreshStartup() {
  try { state.startup = await api.startupInfo(); } catch { state.startup = null; }
}

async function toggleStartupSetting(key) {
  try {
    const current = await api.settingsGet();
    const next = { ...current, [key]: !current[key] };
    await api.settingsSave(next);
    await refreshStartup();
    render();
    toast(`${key} 已${next[key] ? '开启' : '关闭'}（只写入桌面配置，不自动修改系统任务）`);
  } catch (error) {
    toast(`保存失败：${error.message}`);
  }
}

function askAutostartRegister() {
  showModal({
    title: '注册登录自启任务？',
    body: [
      '将在 Windows 计划任务中创建 DafiyuManager：',
      '· 触发方式：用户登录时',
      '· 运行：当前控制中心可执行文件 --hidden',
      '',
      '不会修改或删除原有的 qq-bridge-watchdog / qq-bridge 任务。',
      '若已存在同名但命令不同的任务，会拒绝覆盖并报告冲突。'
    ].join('\n'),
    confirmText: '注册',
    onConfirm: async () => {
      try {
        const result = await api.autostartRegister();
        toast(result.ok ? `注册结果：${result.action}` : `注册失败：${result.reason}`);
      } catch (error) {
        toast(`注册失败：${error.message}`);
      }
      await refreshStartup();
      render();
    }
  });
}

function askAutostartUnregister() {
  showModal({
    title: '注销登录自启任务？',
    body: '只会删除由本软件创建且仍匹配的 DafiyuManager 任务；外部创建或已被修改的任务会被拒绝删除。原有 qq-bridge 任务不受影响。',
    confirmText: '注销',
    danger: true,
    onConfirm: async () => {
      try {
        const result = await api.autostartUnregister();
        toast(result.ok ? `注销结果：${result.action}` : `注销失败：${result.reason}`);
      } catch (error) {
        toast(`注销失败：${error.message}`);
      }
      await refreshStartup();
      render();
    }
  });
}

async function importQqbridgeMemory() {
  try {
    const picked = await api.memoryQqbridgePick();
    if (!picked?.ok) {
      if (!picked?.cancelled) toast('未选择 qqbridge 记忆库');
      return;
    }
    const preview = await api.memoryQqbridgePreview(picked.path);
    if (!preview?.ok) {
      toast(`读取 qqbridge 记忆库失败：${preview?.error || '未知错误'}`);
      return;
    }
    if (!preview.hasMemory) {
      toast('这个数据库里没有 facts / events / messages 记录');
      return;
    }
    showModal({
      title: '导入旧 qqbridge 记忆库',
      body: [
        `来源：${preview.path}`,
        `大小：${preview.size} 字节`,
        `facts：${preview.counts.facts ?? '—'}`,
        `events：${preview.counts.events ?? '—'}`,
        `messages：${preview.counts.messages ?? '—'}`,
        `memory_candidates：${preview.counts.memory_candidates ?? '—'}`,
        '',
        '导入会覆盖当前 qqbridge 的 state/memory.db。',
        '导入前会自动把当前记忆库备份到桌面状态目录。',
        '建议先停止 qqbridge，再执行导入。',
        '',
        `目标：${state.memory.dbPath || '当前 qqbridge 记忆库'}`
      ].join('\n'),
      confirmText: '导入并覆盖当前记忆库',
      onConfirm: async () => {
        try {
          const result = await api.memoryQqbridgeImport(picked.path, state.memory.mode);
          if (!result?.ok) {
            toast(`导入失败：${result?.error || '未知错误'}`);
            return;
          }
          toast(`qqbridge 记忆导入完成：facts ${result.counts?.facts ?? '?'} / events ${result.counts?.events ?? '?'}；已备份旧库`);
          await refreshMemory();
        } catch (error) {
          toast(`导入失败：${error.message}`);
        }
      }
    });
  } catch (error) {
    toast(`导入失败：${error.message}`);
  }
}

async function importMaiBotMemory() {
  try {
    const picked = await api.memoryMaiBotPick();
    if (!picked?.ok) {
      if (!picked?.cancelled) toast('未选择 MaiBot 数据库');
      return;
    }
    const preview = await api.memoryMaiBotPreview(picked.path);
    if (!preview?.ok) {
      toast(`读取 MaiBot 数据库失败：${preview?.error || '未知错误'}`);
      return;
    }
    if (!preview.total) {
      toast('这个 MaiBot 数据库里没有可导入的聊天摘要');
      return;
    }
    const sample = (preview.sample || []).slice(0, 3).map((row, index) => {
      const when = row.happenedAt ? new Date(row.happenedAt).toLocaleDateString('zh-CN') : '时间未知';
      return `${index + 1}. ${when} · ${row.scope || '未知范围'} · ${row.summary}`;
    });
    showModal({
      title: '导入 MaiBot 记忆',
      body: [
        `数据表：${preview.table}`,
        `可导入：${preview.importable} / ${preview.total} 条${preview.truncated ? '（单次上限 10000 条）' : ''}`,
        '',
        '外部资料仅作存档，不参与聊天召回。',
        '重复导入会自动去重；导入前会自动备份一次目标记忆库。',
        '',
        '预览：',
        ...sample
      ].join('\n'),
      confirmText: '导入为参考资料',
      onConfirm: async () => {
        try {
          const result = await api.memoryMaiBotImport(picked.path, state.memory.mode);
          if (!result?.ok) {
            toast(`导入失败：${result?.error || '未知错误'}`);
            return;
          }
          toast(`MaiBot 导入完成：新增 ${result.imported} 条，重复 ${result.duplicates} 条，跳过 ${result.skipped} 条`);
          await refreshMemory();
        } catch (error) {
          toast(`导入失败：${error.message}`);
        }
      }
    });
  } catch (error) {
    toast(`导入失败：${error.message}`);
  }
}

async function refreshFriendSettings(redraw=true) {
  try { state.friendSettings = await api.friendSettingsGet(); }
  catch { state.friendSettings = null; }
  if (redraw && state.page === 'friends') render();
}

async function saveFriendSettings() {
  const autoApprove = Boolean(document.getElementById('friend-auto-approve')?.checked);
  const maxPerDay = Number(document.getElementById('friend-auto-max')?.value) || 5;
  try {
    state.friendSettings = await api.friendSettingsSave({ autoApprove, maxPerDay });
    toast('好友设置已保存，请在总览重启回复服务');
    await refreshFriendSettings();
  } catch (error) {
    toast(`保存好友设置失败：${error.message}`);
  }
}

async function refreshChatSettings(redraw=true) {
  try {
    state.chatSettings = await api.chatSettingsGet();
  } catch (error) {
    state.chatSettings = null;
    state.chatModelsError = error.message;
  }
  if (redraw && state.page === 'chat') render();
}

async function detectChatModels() {
  const baseUrl = document.getElementById('chat-base-url')?.value || '';
  const apiKey = document.getElementById('chat-api-key')?.value || '';
  const button = document.getElementById('chat-detect-models');
  const hint = document.getElementById('chat-model-hint');
  state.chatModelsBusy = true;
  state.chatModelsError = '';
  if (button) { button.disabled = true; button.textContent = '检测中…'; }
  if (hint) hint.textContent = '正在请求 /models…';
  try {
    const result = await api.chatSettingsModels({ baseUrl, apiKey });
    state.chatModels = Array.isArray(result?.models) ? result.models : [];
    state.chatModelsError = '';
    const select = document.getElementById('chat-model');
    if (select) {
      const current = select.value;
      select.innerHTML = state.chatModels.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
      if (state.chatModels.includes(current)) select.value = current;
      else if (state.chatModels[0]) select.value = state.chatModels[0];
    }
    if (hint) hint.textContent = `检测到 ${state.chatModels.length} 个模型 · ${result.endpoint || ''}`;
  } catch (error) {
    state.chatModelsError = error.message;
    if (hint) hint.textContent = `检测失败：${error.message}`;
  } finally {
    state.chatModelsBusy = false;
    if (button) { button.disabled = false; button.textContent = '检测模型'; }
  }
}

async function saveChatSettings() {
  const enabled = Boolean(document.getElementById('chat-fast-enabled')?.checked);
  const baseUrl = document.getElementById('chat-base-url')?.value || '';
  const apiKey = document.getElementById('chat-api-key')?.value || '';
  const model = document.getElementById('chat-model')?.value || '';
  try {
    const result = await api.chatSettingsSave({ enabled, baseUrl, apiKey, model });
    state.chatSettings = result;
    toast('聊天设置已保存，请在总览重启回复服务');
    await refreshChatSettings();
  } catch (error) {
    toast(`保存聊天设置失败：${error.message}`);
  }
}

async function refreshMemory(doRender = true) {
  const m = state.memory;
  const refreshId = ++m.refreshId;
  m.busy = true;
  try {
    const query = {
      mode: m.mode, type: m.type === 'plans' ? 'facts' : m.type, plansOnly: m.type === 'plans', q: m.q, dateFrom: m.dateFrom, dateTo: m.dateTo,
      status: m.statusFilter, limit: m.pageSize, offset: (m.page - 1) * m.pageSize, sort: m.sort,
      includeDeleted: m.showDeleted === true
    };
    const [status, list, dead] = await Promise.all([
      api.memoryStatus(query.mode),
      api.memoryList(query),
      api.memoryDeadLetters(query.mode).then((result) => result?.rows || [], () => [])
    ]);
    if (m.refreshId !== refreshId) return;
    m.status = status;
    m.list = list;
    m.dead = dead;
    m.error = null;
    if (m.selected) {
      await loadMemoryDetail(m.selected, m.selectedKind);
    }
  } catch (error) {
    if (m.refreshId === refreshId) m.error = error.message;
  } finally {
    if (m.refreshId === refreshId) m.busy = false;
  }
  if (doRender && m.refreshId === refreshId && state.page === 'memory') render();
}

async function loadMemoryDetail(id, kind = '') {
  const m = state.memory;
  m.selected = Number(id);
  m.selectedKind = kind;
  const row = (m.list?.rows || []).find((item) => Number(item.id) === Number(id));
  // Candidate rows also carry kind=fact/event. Only the real facts/events tabs
  // may use the list row shortcut; candidates must fetch their evidence batch.
  if ((kind === 'fact' || kind === 'event') && row?.type !== 'candidate') {
    m.audit = [];
    try {
      const source = await api.memorySource({ mode: m.mode, type: kind, id: Number(id) });
      m.detail = { candidate: row || null, evidence: source?.evidence || [], source: source?.source || null };
    } catch {
      m.detail = { candidate: row || null, evidence: [], source: null };
    }
    try { m.changeAudit = (await api.memoryChangeAudit({ mode: m.mode, type: kind, id: Number(id) })).rows || []; } catch { m.changeAudit = []; }
    if (state.page === 'memory') render();
    return;
  }
  m.changeAudit = [];
  try {
    m.detail = await api.memoryCandidate({ mode: m.mode, id: Number(id) });
    if (m.mode === 'prod') {
      try { m.audit = (await api.memoryReviewAudit(Number(id))).rows || []; } catch { m.audit = []; }
    } else { m.audit = []; }
  } catch (error) {
    m.detail = { candidate: null, evidence: [] };
    toast(`读取候选失败：${error.message}`);
  }
  if (state.page === 'memory') render();
}

async function switchMemoryMode(mode) {
  state.memory.mode = mode === 'test' ? 'test' : 'prod';
  state.memory.page = 1;
  state.memory.selected = null;
  state.memory.detail = null;
  await refreshMemory();
}

async function initMemoryTest() {
  showModal({
    title: '创建练习副本？',
    body: [
      '会在本机桌面目录创建一个练习用的记忆库，里面是合成数据，不包含真实聊天或真实记忆。',
      '真实记忆仍然只读，不会被复制、修改或删除。',
      '创建后可以在练习副本中查看记忆。'
    ].join('\n'),
    confirmText: '创建',
    onConfirm: async () => {
      try {
        const r = await api.memoryInitTest();
        toast(r.created ? '练习副本已创建' : '练习副本已存在');
        await switchMemoryMode('test');
      } catch (error) {
        toast(`创建失败：${error.message}`);
      }
    }
  });
}

function askMemoryDeadRetry(batchKey) {
  showModal({
    title: '重试这个死信批次？',
    body: [
      '只会把该批次的消息重新标记为“待抽取”，不会删除记忆、事实或事件。',
      '重试后 worker 会再次调用模型；失败仍会重新进入死信。',
      '真实记忆库是写入操作，请确认当前没有重要任务正在使用记忆。'
    ],
    confirmText: '确认重试',
    onConfirm: async () => {
      try {
        const result = await api.memoryRetryDead(batchKey, state.memory.mode);
        toast(`已重新排队 ${result.messages} 条消息`);
        await refreshMemory();
      } catch (error) {
        toast(`重试失败：${error.message}`);
      }
    }
  });
}

async function unlockMemoryReview() {
  showModal({
    title: '解锁记忆编辑',
    body: [
      '解锁后可以新增、纠正或删除真实记忆，修改会写入本地审计日志。',
      '解锁有效期 10 分钟。平时无需解锁，大肥鱼会自动整理记忆。'
    ],
    confirmText: '我确认，解锁',
    danger: true,
    onConfirm: async () => {
      try {
        const result = await api.memoryReviewUnlock('我确认修改生产记忆');
        state.memory.reviewUnlocked = true;
        state.memory.reviewToken = result.token;
        state.memory.reviewExpiresAt = result.expiresAt;
        scheduleMemoryReviewExpiry();
        toast(`记忆编辑已解锁（${result.actor}）`);
        render();
      } catch (error) {
        toast(`解锁失败：${error.message}`);
      }
    }
  });
}

function confirmedLabel(type) { return type === 'event' ? '事件' : '事实'; }

function reviewGrowthCandidateAction(id, action) {
  if (!state.memory.reviewUnlocked || normalizeMemoryReviewSession()) { toast('请先解锁记忆编辑'); return; }
  const label = action === 'apply' ? '采纳' : '拒绝';
  showModal({
    title: `${label}成长候选 #${id}？`,
    body: action === 'apply'
      ? '采纳后会更新对应性格特质的强度，并写入 trait_versions、growth_journal 和审计。'
      : '拒绝只会把候选标记为 rejected，不会修改性格特质。',
    confirmText: label,
    danger: action === 'reject',
    onConfirm: async () => {
      try {
        await api.memoryGrowthReview({ mode: state.memory.mode, id, action, token: state.memory.reviewToken, reason: `desktop growth ${action}` });
        toast(`成长候选已${label}`);
        await openGrowthDetail();
      } catch (error) { toast(`${label}失败：${error.message}`); }
    }
  });
}

async function openGrowthDetail() {
  let data;
  try { data = await api.memoryGrowth({ mode: state.memory.mode }); }
  catch (error) { toast(`读取人格成长失败：${error.message}`); return; }
  const traits = Array.isArray(data?.traits) ? data.traits : [];
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  const journal = Array.isArray(data?.journal) ? data.journal : [];
  const active = traits.filter((t) => t.status === 'active');
  const candidateTraits = traits.filter((t) => t.status !== 'active');
  const pendingCandidates = candidates.filter((c) => c.status === 'pending');
  const root = $('modal-root');
  const traitRow = (t) => `<div class="growth-row"><div><b>${esc(t.name || t.trait_key)}</b><small>${esc(t.category || '')}${t.description ? ` · ${esc(t.description)}` : ''}</small></div><div class="growth-metrics"><span>强度 ${Number(t.strength || 0).toFixed(2)}</span><span>可信 ${Number(t.confidence || 0).toFixed(2)}</span><span>证据 ${Number(t.evidence_count) || 0}</span><span>${Number(t.distinct_days) || 0} 天</span></div></div>`;
  const candidateRow = (c) => {
    const pending = c.status === 'pending';
    const canApply = pending && c.reconcile_state === 'current' && c.basis_cursor != null;
    return `<div class="growth-row"><div><b>${esc(c.trait_key)}</b><small>${esc(c.kind)} · ${esc(c.reason || '')}${c.reconcile_state && c.reconcile_state !== 'current' ? ` · ${esc(c.reconcile_state)}` : ''}</small>${pending && !canApply ? '<small class="growth-warning">缺少可核对证据，只能拒绝</small>' : ''}</div><div class="growth-metrics"><span>${Number(c.before_strength || 0).toFixed(2)} → ${Number(c.proposed_strength || 0).toFixed(2)}</span><span>证据 ${Number(c.evidence_count) || 0}</span><span>${Number(c.distinct_days) || 0} 天</span></div><div class="growth-actions">${pending ? `<button class="btn primary" data-growth-apply="${c.id}" type="button" ${canApply ? '' : 'disabled title="缺少 basis_cursor 或候选已过期"'}>采纳</button><button class="btn" data-growth-reject="${c.id}" type="button">拒绝</button>` : `<span class="meta-pill">${esc(c.status)}</span>`}</div></div>`;
  };
  root.innerHTML = `
    <div class="modal-mask"><div class="modal growth-modal" role="dialog" aria-modal="true">
      <h3>人格成长</h3>
      <p class="embed-hint">${active.length} 个生效特质 · ${candidateTraits.length} 个候选特质 · ${pendingCandidates.length} 条成长候选待审</p>
      <div class="growth-section"><div class="section-title"><h3>生效特质</h3><span>${active.length}</span></div><div class="growth-list">${active.length ? active.map(traitRow).join('') : '<div class="log-empty" style="padding:12px">还没有生效特质</div>'}</div></div>
      ${candidateTraits.length ? `<div class="growth-section"><div class="section-title"><h3>候选特质</h3><span>${candidateTraits.length}</span></div><div class="growth-list">${candidateTraits.map(traitRow).join('')}</div></div>` : ''}
      <div class="growth-section"><div class="section-title"><h3>成长候选</h3><span>${pendingCandidates.length} 待审</span></div><div class="growth-list">${candidates.length ? candidates.map(candidateRow).join('') : '<div class="log-empty" style="padding:12px">没有成长候选</div>'}</div></div>
      <div class="growth-section"><div class="section-title"><h3>成长日志</h3><span>最近 ${journal.length} 条</span></div><div class="growth-journal">${journal.length ? journal.map((j) => `<div class="growth-journal-row"><span class="meta-pill">${esc(j.kind)}</span><span>${esc(j.summary)}</span><small>${fmtTime(j.at)}${j.detail ? ` · ${esc(j.detail)}` : ''}</small></div>`).join('') : '<div class="log-empty" style="padding:12px">没有日志</div>'}</div></div>
      <div class="modal-actions"><button class="btn primary" data-growth-close type="button">关闭</button></div>
    </div></div>`;
  const close = () => { root.innerHTML = ''; };
  root.querySelector('[data-growth-close]').addEventListener('click', close);
  root.querySelector('.modal-mask').addEventListener('click', (event) => { if (event.target.classList.contains('modal-mask')) close(); });
}

function askConfirmedCreate(type) {
  if (state.memory.mode !== 'prod' || !state.memory.reviewUnlocked || normalizeMemoryReviewSession()) { toast('请先解锁记忆编辑'); return; }
  const isEvent = type === 'event';
  const root = $('modal-root');
  root.innerHTML = `
    <div class="modal-mask"><div class="modal confirmed-edit-modal" role="dialog" aria-modal="true">
      <h3>新增${confirmedLabel(type)}</h3>
      <p class="embed-hint">手动创建的记录会标记为 manual:desktop，并写入本地审计，不会被自动抽取覆盖。</p>
      <div class="confirmed-form">
        ${isEvent ? `
          <label><span>摘要</span><input class="input" id="confirmed-summary" placeholder="发生了什么"></label>
          <label><span>详情</span><textarea class="input" id="confirmed-detail" rows="3"></textarea></label>
          <label><span>发生时间</span><input class="input" id="confirmed-happened" placeholder="Unix 毫秒，可留空"></label>` : `
          <label><span>主体 QQ</span><input class="input" id="confirmed-subject-qq" placeholder="例如 123456789"></label>
          <label><span>主体名称</span><input class="input" id="confirmed-subject" placeholder="可选"></label>
          <label><span>属性</span><input class="input" id="confirmed-attr" placeholder="例如 喜欢的食物"></label>
          <label><span>内容</span><textarea class="input" id="confirmed-value" rows="3"></textarea></label>`}
        <label><span>可信度</span><input class="input" id="confirmed-confidence" type="number" min="0" max="1" step="0.05" value="0.8"></label>
        <label><span>范围</span><input class="input" id="confirmed-scope" placeholder="private:QQ / group:群号 / global"></label>
        <label><span>可见性</span><input class="input" id="confirmed-visibility" value="private" placeholder="private / group / global"></label>
      </div>
      <div class="modal-actions"><button class="btn" data-confirmed-cancel type="button">取消</button><button class="btn primary" data-confirmed-create-save type="button">保存并写入审计</button></div>
    </div></div>`;
  const close = () => { root.innerHTML = ''; };
  root.querySelector('[data-confirmed-cancel]').addEventListener('click', close);
  root.querySelector('[data-confirmed-create-save]').addEventListener('click', async () => {
    const input = isEvent ? {
      summary: document.getElementById('confirmed-summary')?.value || '',
      detail: document.getElementById('confirmed-detail')?.value || '',
      happened_at: document.getElementById('confirmed-happened')?.value || ''
    } : {
      subject_qq: document.getElementById('confirmed-subject-qq')?.value || '',
      subject_name: document.getElementById('confirmed-subject')?.value || '',
      attr: document.getElementById('confirmed-attr')?.value || '',
      value: document.getElementById('confirmed-value')?.value || ''
    };
    input.confidence = Number(document.getElementById('confirmed-confidence')?.value);
    input.scope = document.getElementById('confirmed-scope')?.value || '';
    input.visibility = document.getElementById('confirmed-visibility')?.value || 'private';
    try {
      const result = await api.memoryConfirmedCreate({ mode: state.memory.mode, type, input, token: state.memory.reviewToken, reason: `desktop confirmed ${type} create` });
      close();
      state.memory.selected = result.id;
      state.memory.selectedKind = type;
      toast(`${confirmedLabel(type)}已创建；已写入审计`);
      await refreshMemory();
    } catch (error) { toast(`创建失败：${error.message}`); }
  });
  root.querySelector('.modal-mask').addEventListener('click', (event) => { if (event.target.classList.contains('modal-mask')) close(); });
}

function askConfirmedEdit(type, id) {
  if (state.memory.mode !== 'prod' || !state.memory.reviewUnlocked || normalizeMemoryReviewSession()) {
    toast('请先解锁记忆编辑');
    return;
  }
  const row = state.memory.detail?.candidate;
  if (!row || Number(row.id) !== Number(id)) { toast('请先打开这条记忆的详情'); return; }
  const isEvent = type === 'event';
  const root = $('modal-root');
  root.innerHTML = `
    <div class="modal-mask">
      <div class="modal confirmed-edit-modal" role="dialog" aria-modal="true">
        <h3>编辑${confirmedLabel(type)} #${esc(id)}</h3>
        <p class="embed-hint">来源字段不会被修改；保存后会写入本地审计，并锁定这条记录，避免被自动抽取覆盖。</p>
        <div class="confirmed-form">
          ${isEvent ? `
            <label><span>摘要</span><input class="input" id="confirmed-summary" value="${esc(row.summary || '')}"></label>
            <label><span>详情</span><textarea class="input" id="confirmed-detail" rows="3">${esc(row.detail || '')}</textarea></label>` : `
            <label><span>主体名称</span><input class="input" id="confirmed-subject" value="${esc(row.subject_name || '')}"></label>
            <label><span>属性</span><input class="input" id="confirmed-attr" value="${esc(row.attr || '')}"></label>
            <label><span>内容</span><textarea class="input" id="confirmed-value" rows="3">${esc(row.value || '')}</textarea></label>`}
          <label><span>可信度</span><input class="input" id="confirmed-confidence" type="number" min="0" max="1" step="0.05" value="${esc(row.confidence ?? 0.8)}"></label>
          <label><span>范围</span><input class="input" id="confirmed-scope" value="${esc(row.scope || '')}" placeholder="private:QQ / group:群号 / global"></label>
          <label><span>可见性</span><input class="input" id="confirmed-visibility" value="${esc(row.visibility || '')}" placeholder="private / public"></label>
        </div>
        <div class="modal-actions">
          <button class="btn" data-confirmed-cancel type="button">取消</button>
          <button class="btn primary" data-confirmed-save type="button">保存并写入审计</button>
        </div>
      </div>
    </div>`;
  const close = () => { root.innerHTML = ''; };
  root.querySelector('[data-confirmed-cancel]').addEventListener('click', close);
  root.querySelector('[data-confirmed-save]').addEventListener('click', async () => {
    const edit = isEvent
      ? {
          summary: document.getElementById('confirmed-summary')?.value || '',
          detail: document.getElementById('confirmed-detail')?.value || ''
        }
      : {
          subject_name: document.getElementById('confirmed-subject')?.value || '',
          attr: document.getElementById('confirmed-attr')?.value || '',
          value: document.getElementById('confirmed-value')?.value || ''
        };
    edit.confidence = Number(document.getElementById('confirmed-confidence')?.value);
    edit.scope = document.getElementById('confirmed-scope')?.value || '';
    edit.visibility = document.getElementById('confirmed-visibility')?.value || '';
    try {
      await api.memoryConfirmedEdit({
        mode: state.memory.mode, type, id, edit, token: state.memory.reviewToken,
        expectedUpdatedAt: type === 'fact' ? row.updated_at : null,
        reason: `desktop confirmed ${type} edit`
      });
      close();
      toast(`${confirmedLabel(type)}已保存；已写入审计`);
      await refreshMemory();
    } catch (error) {
      toast(`保存失败：${error.message}`);
    }
  });
  root.querySelector('.modal-mask').addEventListener('click', (event) => {
    if (event.target.classList.contains('modal-mask')) close();
  });
}

function askConfirmedDelete(type, id) {
  if (state.memory.mode !== 'prod' || !state.memory.reviewUnlocked || normalizeMemoryReviewSession()) { toast('请先解锁记忆编辑'); return; }
  showModal({
    title: `删除${confirmedLabel(type)} #${id}？`,
    body: '不会物理删除，只会从有效记忆里隐藏；之后可以在「已删除」里恢复。会写入本地审计。',
    confirmText: '确认删除',
    danger: true,
    onConfirm: async () => {
      try {
        await api.memoryConfirmedDelete({ mode: state.memory.mode, type, id, token: state.memory.reviewToken, reason: `desktop confirmed ${type} delete` });
        state.memory.selected = null;
        state.memory.detail = null;
        toast(`${confirmedLabel(type)}已删除，可在已删除里恢复`);
        await refreshMemory();
      } catch (error) { toast(`删除失败：${error.message}`); }
    }
  });
}

function restoreConfirmedRecord(type, id) {
  if (state.memory.mode !== 'prod' || !state.memory.reviewUnlocked || normalizeMemoryReviewSession()) { toast('请先解锁记忆编辑'); return; }
  showModal({
    title: `恢复${confirmedLabel(type)} #${id}？`,
    body: '会把这条记录恢复到有效记忆；不会重新写入来源消息。会写入本地审计。',
    confirmText: '恢复',
    onConfirm: async () => {
      try {
        await api.memoryConfirmedRestore({ mode: state.memory.mode, type, id, token: state.memory.reviewToken, reason: `desktop confirmed ${type} restore` });
        toast(`${confirmedLabel(type)}已恢复`);
        await refreshMemory();
      } catch (error) { toast(`恢复失败：${error.message}`); }
    }
  });
}

let toastTimer = null;
function toast(message) {
  const node = $('toast');
  if (!node) return;
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 4200);
}

function isFormInteractionActive() {
  const active = document.activeElement;
  const tag = active && active.tagName;
  return tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA';
}

async function refresh(showSpin = true) {
  if (state.page === 'performance') return refreshPerformance();
  if (usesWebview(state.page)) return showSpin ? syncEmbed() : undefined;
  if (state.page==='agent'||state.page==='chat'||state.page==='friends'||state.page==='tools') return;
  if (servicesVisible()) {
    if (showSpin) $('refresh-btn').classList.add('is-spinning');
    try {
      refreshServiceNotices(showSpin);
      await refreshServices();
    } finally {
      if (showSpin) $('refresh-btn').classList.remove('is-spinning');
    }
    return;
  }
  const revision = serviceWatch.revision;
  if (state.busy) return;
  state.busy = true;
  const firstSnapshot = !state.snap;
  // The overview counters are independent of the service scan. Keep them local
  // until the page revision is checked, and never block migration on this read.
  const initialOverview = firstSnapshot && state.page==='overview';
  const controls = initialOverview ? api.controlState().then(value=>({value}),()=>null) : null;
  const needWatchdog = ['services','startup'].includes(state.page);
  const initialMemory = initialOverview
    ? api.memoryStatus('prod').catch(()=>({error:true})) : null;
  if (showSpin) $('refresh-btn').classList.add('is-spinning');
  try {
    try {
      const snapshot = await (showSpin && api.serviceSnapshot ? api.serviceSnapshot() : api.snapshot());
      if (revision !== serviceWatch.revision && state.snap) return;
      state.snap = snapshot;
      state.error = null;
    } catch (error) {
      if (revision !== serviceWatch.revision && state.snap) return;
      state.error = `无法读取运行状态：${error.message}`;
    }
    // Render a slow first scan progressively. In the common case all the
    // auxiliary reads are ready and we can avoid constructing the view twice.
    const progressive = initialOverview ? setTimeout(()=>{
      if(revision===serviceWatch.revision && state.page==='overview') render();
    },80) : null;
    if(firstSnapshot && !initialOverview) render();

    const checks = [
      controls ? controls.then(result=>{
        if(result && revision===serviceWatch.revision) state.control=result.value;
      }) : refreshControl(),
      needWatchdog && api.watchdogStatus().then((value) => {
        if(revision===serviceWatch.revision) state.watchdog = value;
      }, () => { if(revision===serviceWatch.revision) state.watchdog = null; })
    ];
    if (['services', 'startup'].includes(state.page)) {
      checks.push(api.startupStatus().then((value) => { state.startupStatus = value; }, () => { state.startupStatus = null; }));
    }
    if (state.page === 'overview') {
      checks.push((initialMemory || api.memoryStatus('prod')).then((value) => { if(revision===serviceWatch.revision) state.memoryOverview = value; }, () => { if(revision===serviceWatch.revision) state.memoryOverview = {error:true}; }));
    }
    try { await Promise.all(checks); } finally { if(progressive!==null)clearTimeout(progressive); }
    if(initialOverview && revision!==serviceWatch.revision)return;

    // Background refreshes preserve open native form controls.
    if (showSpin === false && isFormInteractionActive()) return;
    if (usesWebview(state.page) || ['agent','chat','friends','tools'].includes(state.page)) return;
    if (state.page === 'logs') updateLogMetaOnly();
    else if (state.page !== 'setup') render();
  } finally {
    state.busy = false;
    if (showSpin) setTimeout(() => $('refresh-btn').classList.remove('is-spinning'), 400);
  }
}

function updateLogMetaOnly() {
  const meta = $('log-meta');
  if (meta && state.logs.data) {
    meta.textContent = `${fmtSize(state.logs.data.size)} · ${fmtTime(state.logs.data.mtimeMs)}`;
  }
}


async function placeEmbed() {
  if (!usesWebview(state.page)) return;
  const slot = $('embed-slot');
  if (!slot) return;
  const rect = slot.getBoundingClientRect();
  try {
    await api.embedBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  } catch { /* ignore */ }
}

// Keep view creation and teardown in order, even across fast tab changes.
let embedRevision = 0;
const homePanels = Object.freeze({login:'',behavior:'social-v2',sessions:'sessions',access:'access',persona:'persona',slang:'slang',usage:'usage'});
function isPanel(page){return Object.hasOwn(homePanels,page)}
function usesWebview(page){return page==='embed'||isPanel(page)}
function panelPage(snapshot){
  const e=state.embed, login=state.page==='login';
  const message=e.error || (e.busy?'正在连接…':'');
  return `<section class="card home-panel">
    <div class="home-panel-head">
      <span role="status">${esc(message || (login?'请在下方完成 QQ 登录。':state.page==='usage'?'仅显示已记录的模型用量，估算费用供参考。':state.page==='persona'?'启用后影响后续对话，已有记忆会保留。':'更改会写入当前使用的项目。'))}</span>
      ${login?'<button type="button" class="btn" data-open-page="overview">返回首页</button>':''}
      ${e.error?'<button type="button" class="btn" data-open-page="services">组件管理</button>':''}
      <button type="button" class="btn ghost" id="embed-reload" ${e.busy?'disabled':''}>重新加载</button>
    </div>
    <div id="embed-slot" class="embed-slot" data-service="${e.service}"></div>
  </section>`;
}
let embedQueue = Promise.resolve();
function hideEmbed() {
  ++embedRevision;
  state.embed.busy = false;
  embedQueue = embedQueue.then(() => api.embedHide()).catch(() => {});
  return embedQueue;
}
function syncEmbed() {
  if (!usesWebview(state.page)) return;
  const e = state.embed;
  const page=state.page, service=e.service, revision=++embedRevision;
  const active = () => revision === embedRevision && state.page === page && service === e.service;
  e.busy = true;
  e.error = null;
  e.result = null;
  render();
  const show = async () => {
    if (!active()) return;
    try {
      const result = await api.embedShow(service, homePanels[page] || '');
      if (!active()) return;
      e.result = result;
      if (!result?.ok) e.error = result?.reason || '内嵌页面加载失败';
    } catch (error) {
      if (active()) e.error = error.message;
    } finally {
      if (active()) {
        e.busy = false;
        render();
        await placeEmbed();
      }
    }
  };
  embedQueue = embedQueue.then(show, show);
  return embedQueue;
}

async function copyDeepSeekPrompt() {
  try {
    const result = await api.copyText(deepSeekGuidePrompt());
    toast(result.ok ? '提示词已复制，可以粘贴给 DeepSeek / DSH' : `复制失败：${result.reason || '未知原因'}`);
  } catch (error) {
    toast(`复制失败：${error.message}`);
  }
}

function updateBiliBadge(status) {
  const badge = $('nav-bili-badge');
  if (!badge) return;
  const count = Number(status?.counts?.unread) || 0;
  badge.textContent = count > 0 ? String(Math.min(count, 99)) : '';
  badge.style.display = count > 0 ? 'inline-flex' : 'none';
}

async function refreshBili({ silent = false } = {}) {
  if (state.bili.busy) return;
  state.bili.busy = true;
  try {
    const status = await api.bilibiliStatus();
    state.bili.status = status;
    state.bili.error = null;
    updateBiliBadge(status);
    const last = Number(status.lastAt) || 0;
    if (last && state.bili.lastToastAt === 0) state.bili.lastToastAt = last;
    if (last > state.bili.lastToastAt && state.page !== 'bilibili') {
      const entry = status.entries?.[0];
      if (entry) toast(`大肥鱼刚${biliKindLabel(entry.kind)}：${entry.title || entry.bvid || 'B站内容'}`);
      state.bili.lastToastAt = last;
    }
    if (state.page === 'bilibili' && !silent) render();
  } catch (error) {
    state.bili.error = error.message;
    if (!silent && state.page === 'bilibili') render();
  } finally {
    state.bili.busy = false;
  }
}

async function openBiliPage() {
  await refreshBili();
  const last = Number(state.bili.status?.lastAt) || 0;
  if (last) {
    try { await api.bilibiliAck(last); } catch { /* ignore */ }
    await refreshBili();
  }
}

async function copyBiliPrompt() {
  try {
    const result = await api.copyText(biliPromptText(state.bili.status?.watchLog));
    toast(result.ok ? 'B站接入提示词已复制，可以粘贴给 DeepSeek / DSH' : `复制失败：${result.reason || '未知原因'}`);
  } catch (error) {
    toast(`复制失败：${error.message}`);
  }
}

async function refreshDouyin({ silent = false, force = false, checkSession = false } = {}) {
  const s = state.douyin;
  if (s.busy && !force) return;
  s.busy = true;
  s.error = null;
  try {
    const previousSummary = s.status?.lastSummary?.at;
    s.status = await api.douyinStatus(checkSession);
    if (s.status?.lastSummary?.at !== previousSummary) s.findingsPage = 0;
    if (state.page === 'douyin' && s.tab === 'activity') {
      await loadDouyinActivity(s.activityPageIndex, { silent: true });
    }
  } catch (error) {
    s.error = error.message;
  } finally {
    s.busy = false;
    if (state.page === 'douyin' && !silent) render();
  }
}

async function openDouyinPage() {
  render();
  await refreshDouyin();
  if (state.page === 'douyin' && state.douyin.tab === 'activity' && douyinSignedIn(state.douyin.status)) {
    await loadDouyinChat({ silent: true });
  }
}

async function openDouyinTab(tab) {
  const s = state.douyin;
  if (s.tab === tab) return;
  s.tab = tab;
  $('view').scrollTop = 0;
  render();
  $(`douyin-tab-${tab}`)?.focus({ preventScroll: true });
  if (tab !== 'activity') return;
  await loadDouyinActivity(s.activityPageIndex);
  if (state.page === 'douyin' && s.tab === tab && douyinSignedIn(s.status)) await loadDouyinChat({ silent: true });
}

function douyinConfigFromForm() {
  const current = state.douyin.status?.config || {};
  const share = { ...(current.share || {}) };
  const schedule = { ...(current.schedule || {}) };
  const writes = { ...(current.writes || {}) };
  const judge = { ...(current.judge || {}) };
  const owner = { ...(current.owner || {}) };
  owner.douyinNick = String($('douyin-owner-nick')?.value || '').trim();
  owner.douyinSecUid = String($('douyin-owner-secuid')?.value || '').trim();
  share.ownerQQ = String($('douyin-ownerqq')?.value || '').trim();
  share.maxPerDay = Number($('douyin-share-max')?.value) || 0;
  share.cooldownMinutes = Number($('douyin-share-cooldown')?.value) || 0;
  share.enabled = Boolean($('douyin-share-enabled')?.checked);
  const douyinShare = { ...(share.douyin || {}) };
  douyinShare.enabled = Boolean($('douyin-douyin-share-enabled')?.checked);
  douyinShare.targets = [...document.querySelectorAll('[data-douyin-share-target]:checked')].map((input) => ({
    toId: String(input.getAttribute('data-id') || '').trim(),
    toNick: String(input.getAttribute('data-nick') || '').trim()
  })).filter((target) => target.toId && target.toNick);
  douyinShare.maxPerDay = Number($('douyin-douyin-share-max')?.value) || 0;
  douyinShare.cooldownMinutes = Number($('douyin-douyin-share-cooldown')?.value) || 0;
  share.douyin = douyinShare;
  schedule.enabled = Boolean($('douyin-schedule-enabled')?.checked);
  judge.provider = String($('douyin-judge-provider')?.value || current.judge?.provider || 'openai-compatible');
  judge.model = String($('douyin-judge-model')?.value || '').trim();
  writes.autoComment = Boolean($('douyin-auto-comment')?.checked);
  writes.autoDm = Boolean($('douyin-auto-dm')?.checked);
  writes.comments = writes.autoComment;
  writes.dm = writes.autoDm;
  writes.maxCommentsPerDay = Number($('douyin-comment-max')?.value) || 0;
  writes.maxDmsPerDay = Number($('douyin-dm-max')?.value) || 0;
  writes.dmPollSeconds = Number($('douyin-dm-poll')?.value) || 10;
  const mentionFriend = $('douyin-mention-friend');
  const mentionOption = mentionFriend?.selectedOptions?.[0];
  writes.commentMention = {
    enabled: Boolean($('douyin-mention-enabled')?.checked),
    nick: String(mentionOption?.dataset?.nick || $('douyin-mention-nick')?.value || '').trim(),
    uid: String(mentionOption?.dataset?.uid || $('douyin-mention-uid')?.value || '').trim(),
    secUid: String(mentionFriend?.value || '').trim()
  };
  return {
    ...current,
    enabled: Boolean($('douyin-enabled')?.checked),
    collector: { ...(current.collector || {}), maxCandidates: Number($('douyin-max-candidates')?.value) || 20 },
    share,
    schedule,
    judge,
    owner,
    writes
  };
}

async function saveDouyinConfig() {
  const s = state.douyin;
  if (s.busy) return;
  const config = douyinConfigFromForm();
  const submittedDraft = s.draft;
  s.busy = true;
  render();
  try {
    const saved = await api.douyinConfigSave(config);
    s.status = { ...s.status, config: saved || config };
    if (s.draft === submittedDraft) s.draft = null;
    toast('值班设置已保存');
    await refreshDouyin({ force: true });
  } catch (error) {
    s.error = error.message;
    toast(`保存失败：${error.message}`);
  } finally {
    s.busy = false;
    if (state.page === 'douyin') render();
  }
}

async function runDouyin() {
  if (state.douyin.busy || state.douyin.status?.running) return;
  state.douyin.busy = true;
  state.douyin.running = true;
  state.douyin.error = null;
  if (state.page === 'douyin') render();
  try {
    const result = await api.douyinRun();
    const outcome = DOUYIN_OUTCOME_LABELS[result?.summary?.outcome];
    if (!result?.ok) toast(outcome || result?.reason || '抖音值班失败');
    else toast(outcome || `抖音运行完成：值得 ${result.summary?.worth || 0} 条，分享 ${result.summary?.shared || 0} 条`);
    state.douyin.findingsPage = 0;
    state.douyin.activityPageIndex = 0;
    await refreshDouyin({ silent: true, force: true });
  } catch (error) {
    state.douyin.error = error.message;
    toast(`抖音运行失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    state.douyin.running = false;
    if (state.page === 'douyin') render();
  }
}

async function saveDouyinCookie() {
  const cookie = String($('douyin-cookie')?.value || '').trim();
  if (!cookie) { toast('先粘贴抖音 Cookie'); return; }
  state.douyin.busy = true;
  try {
    await api.douyinCookieSave(cookie);
    const input = $('douyin-cookie');
    if (input) input.value = '';
    toast('抖音 Cookie 已加密保存');
    await refreshDouyin({ force: true });
  } catch (error) {
    state.douyin.error = error.message;
    toast(`保存 Cookie 失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    if (state.page === 'douyin') render();
  }
}

async function clearDouyinCookie() {
  state.douyin.busy = true;
  try {
    await api.douyinCookieClear();
    toast('抖音 Cookie 已清除');
    await refreshDouyin({ force: true });
  } catch (error) {
    state.douyin.error = error.message;
    toast(`清除失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    if (state.page === 'douyin') render();
  }
}

async function douyinLoginStart() {
  if (state.douyin.busy) return;
  state.douyin.busy = true;
  state.douyin.error = null;
  render();
  try {
    const result = await api.douyinLoginStart();
    if (!result?.ok) throw new Error(result?.reason || '启动登录失败');
    state.douyin.loginOpen = true;
    toast('登录浏览器已打开，请完成抖音扫码');
  } catch (error) {
    state.douyin.error = error.message;
    toast(`登录失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    if (state.page === 'douyin') render();
  }
}

async function douyinLoginCheck() {
  if (state.douyin.busy) return;
  state.douyin.busy = true;
  render();
  try {
    const result = await api.douyinLoginCheck();
    if (!result?.ok) throw new Error(result?.reason || '还没有登录成功');
    state.douyin.loginOpen = false;
    toast(result.account?.loggedIn ? '抖音登录已确认' : '扫码凭据已保存，登录待确认');
    await refreshDouyin({ force: true });
  } catch (error) {
    state.douyin.error = error.message;
    toast(`登录检查失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    if (state.page === 'douyin') render();
  }
}

async function douyinLoginClose() {
  if (state.douyin.busy) return;
  state.douyin.busy = true;
  render();
  try {
    const result = await api.douyinLoginClose();
    if (!result?.ok) throw new Error(result?.reason || '关闭失败');
    state.douyin.loginOpen = false;
    toast('登录浏览器已关闭');
  } catch (error) {
    toast(`关闭失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    if (state.page === 'douyin') render();
  }
}

async function loadDouyinChat({ silent = false } = {}) {
  if (state.douyin.busy) return;
  state.douyin.busy = true;
  if (!silent) toast('正在读取抖音聊天会话…');
  try {
    const result = await api.douyinDmList();
    if (!result?.ok) throw new Error(result?.reason || '读取失败');
    state.douyin.chatPeople = Array.isArray(result.people) ? result.people : [];
    if (!silent) toast(`已读取 ${state.douyin.chatPeople.length} 个会话`);
  } catch (error) {
    if (!silent) toast(`读取聊天失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    if (state.page === 'douyin' && state.douyin.tab === 'activity') render();
  }
}

async function loadDouyinActivity(page = 0, { silent = false } = {}) {
  const s = state.douyin;
  if (s.activityBusy) return;
  s.activityBusy = true;
  try {
    const result = await api.douyinActivity({ page, pageSize: DOUYIN_ACTIVITY_PAGE_SIZE });
    if (!result?.ok) throw new Error(result?.reason || '读取记录失败');
    s.activityPageIndex = Number(result.page) || 0;
    s.activityItems = Array.isArray(result.items) ? result.items : [];
    s.activityTotal = Number(result.total) || 0;
  } catch (error) {
    // Fallback to the records already delivered by the status call. This keeps
    // the pager usable if an older preload/main pair misses the activity IPC.
    const all = Array.isArray(s.status?.activity) ? s.status.activity : [];
    const lastPage = Math.max(0, Math.ceil(all.length / DOUYIN_ACTIVITY_PAGE_SIZE) - 1);
    s.activityPageIndex = Math.min(lastPage, Math.max(0, Number(page) || 0));
    const offset = s.activityPageIndex * DOUYIN_ACTIVITY_PAGE_SIZE;
    s.activityItems = all.slice(offset, offset + DOUYIN_ACTIVITY_PAGE_SIZE);
    s.activityTotal = all.length;
    if (!silent) toast(`读取记录失败，已用缓存：${error.message}`);
  } finally {
    s.activityBusy = false;
    if (!silent && state.page === 'douyin' && s.tab === 'activity') render();
  }
}

async function loadDouyinContacts({ silent = false } = {}) {
  state.douyin.busy = true;
  if (!silent) toast('正在读取互关好友…');
  try {
    const result = await Promise.race([
      api.douyinContacts(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('读取超时，请关闭登录浏览器后重试')), 25000))
    ]);
    if (!result?.ok) throw new Error(result?.reason || '读取失败');
    state.douyin.contacts = Array.isArray(result.contacts) ? result.contacts : [];
    if (!silent) toast(`已读取 ${state.douyin.contacts.length} 位互关好友`);
  } catch (error) {
    state.douyin.error = error.message;
    toast(`读取互关好友失败：${error.message}`);
  } finally {
    state.douyin.busy = false;
    if (state.page === 'douyin') render();
  }
}

async function refreshEnvironment() {
  if (state.environment.busy) return;
  state.environment.busy = true;
  state.environment.error = null;
  render();
  try {
    state.environment.status = await api.environmentDetect({ network: true });
    state.install.targetDir = state.install.targetDir || state.install.catalog?.defaultRoot || '';
  } catch (error) {
    state.environment.error = error.message;
  } finally {
    state.environment.busy = false;
    if (state.page === 'environment') render();
  }
}

function stopInstallPolling() {
  if (state.install.timer) {
    clearInterval(state.install.timer);
    state.install.timer = null;
  }
}

function renderLiveInstall() {
  const el = $('install-live');
  if (el) el.innerHTML = installTaskPanel();
  else render();
}

async function pollInstall() {
  try {
    state.install.task = await api.installStatus();
    if (!state.install.task) return;
    const active = !['completed', 'failed', 'cancelled'].includes(state.install.task.status);
    if (!active) {
      stopInstallPolling();
      state.install.busy = false;
      if (state.page === 'environment') renderLiveInstall();
      return;
    }
    if (state.page === 'environment') renderLiveInstall();
  } catch { /* ignore */ }
}

function startInstall(component) {
  const targetInput = $('install-target');
  const defaultRoot = state.install.catalog?.defaultRoot || state.install.targetDir || '';
  const targetDir = component === 'snowluma'
    ? `${defaultRoot}\\SnowLuma`
    : (targetInput?.value?.trim() || state.install.targetDir || defaultRoot);
  if (!targetDir) { toast('请填写安装目录'); return; }
  if (state.install.task && !['completed', 'failed', 'cancelled'].includes(state.install.task.status)) {
    toast('已有安装任务在进行中');
    return;
  }
  const snow = component === 'snowluma';
  const licenseAccepted = Boolean($('accept-snowluma-license')?.checked);
  if (snow && !licenseAccepted) {
    toast('请先勾选接受 SnowLuma LICENSE / EULA');
    return;
  }
  showModal({
    title: snow ? '安装 SnowLuma 官方发行版？' : '安装 qq-bridge？',
    body: snow
      ? [
        '将从 SnowLuma 官方 GitHub Releases 下载 v2.2.1 Windows x64 完整发行版，校验 SHA256，并解压到目标目录。',
        `目标目录：${targetDir}`,
        '下载的是官方未修改完整发行版；不会修改源代码或原生组件，不会自建镜像，不会打包再分发。',
        '安装完成后仍需首次登录 WebUI 并设置密码；不会自动启动服务。',
        '继续即表示你已阅读并接受 SnowLuma LICENSE / EULA。'
      ].join('\n')
      : [
        '将把安装包内置的 qq-bridge v0.2.1-r1 源码复制到目标目录，然后运行 npm install。',
        `目标目录：${targetDir}`,
        '不会覆盖非空目录；不会自动启动服务；不会修改 SnowLuma/DSH。'
      ].join('\n'),
    confirmText: '开始安装',
    onConfirm: async () => {
      state.install.busy = true;
      try {
        const result = await api.installStart(component, targetDir, true, licenseAccepted);
        if (!result.ok) {
          toast(`安装未开始：${result.reason}`);
          state.install.busy = false;
          return;
        }
        state.install.task = result.task;
        state.install.targetDir = targetDir;
        stopInstallPolling();
        state.install.timer = setInterval(pollInstall, 800);
        if (state.page === 'environment') render();
      } catch (error) {
        toast(`安装失败：${error.message}`);
        state.install.busy = false;
      }
    }
  });
}

async function copyInstallFailure() {
  try {
    const result = await api.copyText(installFailurePrompt(state.install.task));
    toast(result.ok ? '失败排查提示词已复制，可以粘贴给 DeepSeek / DSH' : `复制失败：${result.reason || '未知原因'}`);
  } catch (error) {
    toast(`复制失败：${error.message}`);
  }
}

async function cancelInstall() {
  try {
    const result = await api.installCancel();
    state.install.task = result.task || state.install.task;
    stopInstallPolling();
    state.install.busy = false;
    if (state.page === 'environment') renderLiveInstall();
  } catch (error) {
    toast(`取消失败：${error.message}`);
  }
}

async function useInstallResult() {
  const root = state.install.task?.result?.root;
  const component = state.install.task?.component;
  if (!root) { toast('没有可用的安装结果'); return; }
  try {
    const current = await api.settingsGet();
    if (component === 'snowluma') await api.settingsSave({ ...current, snowlumaRoot: root });
    else await api.settingsSave({ ...current, repoRoot: root });
    state.settings = await api.settingsGet();
    toast(component === 'snowluma' ? '已切换到新 SnowLuma 路径；请完成 WebUI 首次登录' : '已把 qq-bridge 路径切换到新安装目录；请到配置页补全账号/DSH/SnowLuma 字段');
    await refreshEnvironment();
  } catch (error) {
    toast(`切换路径失败：${error.message}`);
  }
}

document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-render-gpu]');
  if(!button||button.disabled)return;
  button.disabled=true;
  try{
    const rows=await api.singingCache('gpu');
    toast(rows?.length?rows.map(([free,total],i)=>'GPU '+i+' 可用 '+free+' / '+total+' MiB').join(' · '):'暂时无法读取 NVIDIA 显存，仍可按现有设置运行。');
  }catch{toast('当前无法检查显存。')}finally{button.disabled=false}
});
async function openPage(page) {
  const previous = state.page;
  if (previous !== page) {
    $('view').scrollTop = 0;
    window.scrollTo(0, 0);
  }
  state.page = page;
  if(previous==='agent'&&page!==previous)agentUI.stop();
  if (previous === 'performance' && page !== previous && typeof stopPerformance==='function') stopPerformance();
  if (page === 'services' || previous === 'services') syncServiceWatch();
  if (usesWebview(previous)) {
    await hideEmbed();
    if (state.page !== page) return;
  }
  if (isPanel(page)) {
    state.embed.service = page==='login'?'snowluma':'bridge';
    await syncEmbed();
    return;
  }
  if (page === 'overview' && previous!==page) { render(); await refresh(true); return; }
  if (page === 'agent') { await agentUI.open(); return; }
  if (page === 'storage') { render(); return; }
  if (page === 'performance') { render(); await refreshPerformance(); return; }
  if (page === 'logs' && !state.logsList) {
    try { state.logsList = await api.logsList(); } catch { state.logsList = []; }
  }
  if (page === 'backups' && !state.backups) {
    try { state.backups = await api.backups(); } catch { state.backups = []; }
  }
  if (page === 'startup') {
    try { state.startup = await api.startupInfo(); } catch { state.startup = null; }
    try { state.startupStatus = await api.startupStatus(); } catch { state.startupStatus = null; }
  }
  if (page === 'memory') { await refreshMemory(false); }
  if (page === 'chat') await refreshChatSettings(false);
  if (page === 'friends') await refreshFriendSettings(false);
  if (page === 'diary') await refreshDiary(false);
  if (page === 'setup') {
    try { state.setup.status = await api.setupStatus(); } catch (error) { state.setup.status = null; state.setup.error = error.message; }
  }
  if (page === 'environment') {
    try { state.install.catalog = await api.installCatalog(); } catch { state.install.catalog = null; }
    if (!state.environment.status) await refreshEnvironment();
    if (state.install.task) pollInstall();
  }
  if (page === 'bilibili') await openBiliPage();
  if (page === 'douyin') await openDouyinPage();
  if (page === 'singing') {
    render();
    await refreshSingingLibrary();
    return;
  }
  if (page === 'config' || page==='tools') {
    try { state.settings = await api.settingsGet(); } catch { state.settings = null; }
  }
  if(state.page!==page)return;
  render();
  if (page === 'embed') await syncEmbed();
}

function bind() {
  const pauseMotion = () => document.documentElement.toggleAttribute('data-home-paused', document.hidden);
  pauseMotion();
  document.addEventListener('visibilitychange', () => {
    pauseMotion();
    syncServiceWatch();
    if (!document.hidden && state.page==='overview') refresh(false);
  });
  window.addEventListener('dafiyu-services-changed', () => {
    if (servicesVisible()) { serviceWatch.stable = 0; refreshServices(); }
  });
  window.addEventListener('focus', syncServiceWatch);
  document.addEventListener('click',event=>{
     if(!event.target.closest('.home-more')) document.querySelector('.home-more[open]')?.removeAttribute('open');
   });
   document.addEventListener('keydown',event=>{
     if(event.key!=='Escape')return;
     const menu=document.querySelector('.home-more[open]');
     if(menu){menu.open=false;menu.querySelector('summary').focus()}
   });
   const rail=$('rail-toggle');
   function setRail(compact) {
     document.documentElement.classList.toggle('compact-nav', compact);
     rail.setAttribute('aria-expanded',String(!compact));
     rail.title=compact?'展开侧栏':'折叠侧栏';
     rail.setAttribute('aria-label',rail.title);
   }
   try { setRail(localStorage.getItem('dafiyu.compactNav')==='1'); } catch {}
   rail.addEventListener('click',()=>{
     const compact=!document.documentElement.classList.contains('compact-nav');
     setRail(compact);
     try { localStorage.setItem('dafiyu.compactNav',compact?'1':'0'); } catch {}
     requestAnimationFrame(()=>{placeEmbed();renderGuide(state)});
   });
   document.querySelectorAll('.nav-item').forEach((btn) => {
     btn.addEventListener('click', () => openPage(btn.dataset.page));
  });

  $('refresh-btn').addEventListener('click', () => state.page === 'singing' ? refreshSingingLibrary() : refresh(true));
  bindSingingPage();
  try {
    api.onHiddenToTray?.(() => toast('已隐藏到托盘；机器人仍在运行。要完全退出，请右键托盘图标。'));
  } catch { /* optional bridge event */ }
  window.addEventListener('resize', () => { placeEmbed(); renderGuide(state); });
  setInterval(() => {
    const s = state.douyin;
    if (document.hidden || state.page !== 'douyin' || s.busy || isFormInteractionActive()) return;
    refreshDouyin();
  }, 30000);
  window.addEventListener('scroll', () => {
    if (usesWebview(state.page)) placeEmbed();
    if (state.guide.open) renderGuide(state);
  }, true);

  document.addEventListener('click', async (event) => {
    const preview = event.target.closest('[data-singing-preview]');
    if (preview) {
      api.singingPreview(preview.dataset.singingPreview).catch((error) => toast(error.message));
      return;
    }
    const externalLink = event.target.closest('[data-open-external]');
    if (externalLink) {
      event.preventDefault();
      const url = externalLink.getAttribute('data-open-external');
      if (url) api.openExternal(url).catch(() => {});
      return;
    }
    // Native <select> must be driven by change. Refreshing on the opening click
    // replaces the element and closes the popup before the user can choose.
    if (event.target.closest('select')) return;
    if (event.target.closest('[data-guide-close]')) { guideClose(state); return; }
    if (event.target.closest('[data-guide-next]')) {
      if (state.guide.step >= GUIDE_STEPS.length - 1) guideClose(state); else guideAdvance(state);
      return;
    }
    if (event.target.closest('[data-guide-back]')) { guideAdvance(state, -1); return; }
    if (state.guide.open) {
      const guideStep = GUIDE_STEPS[state.guide.step];
      if (guideStep?.waitFor && event.target.closest(guideStep.waitFor)) {
        setTimeout(() => { if (state.guide.open) guideAdvance(state); }, 0);
      }
    }
    if (event.target.closest('[data-env-detect]')) { refreshEnvironment(); return; }
    if (event.target.closest('[data-copy-deepseek]')) { copyDeepSeekPrompt(); return; }
    if (event.target.closest('#bili-refresh')) { refreshBili(); return; }
    if (event.target.closest('#douyin-refresh')) { refreshDouyin({ checkSession: true }); return; }
    if (event.target.closest('#douyin-run')) { runDouyin(); return; }
    if (event.target.closest('#douyin-save-config')) { saveDouyinConfig(); return; }
    if (event.target.closest('#douyin-save-cookie')) { saveDouyinCookie(); return; }
    if (event.target.closest('#douyin-clear-cookie')) { clearDouyinCookie(); return; }
    if (event.target.closest('#douyin-login-start, #douyin-relogin')) { douyinLoginStart(); return; }
    if (event.target.closest('#douyin-login-check')) { douyinLoginCheck(); return; }
    if (event.target.closest('#douyin-login-close')) { douyinLoginClose(); return; }
    if (event.target.closest('#douyin-contacts-refresh')) { loadDouyinContacts(); return; }
    if (event.target.closest('#douyin-chat-refresh')) { loadDouyinChat(); return; }
    const douyinTab = event.target.closest('[data-douyin-tab]');
    if (douyinTab) { openDouyinTab(douyinTab.dataset.douyinTab); return; }
    if (event.target.closest('#douyin-findings-prev')) { state.douyin.findingsPage = Math.max(0, (state.douyin.findingsPage || 0) - 1); render(); return; }
    if (event.target.closest('#douyin-findings-next')) { state.douyin.findingsPage = (state.douyin.findingsPage || 0) + 1; render(); return; }
    if (event.target.closest('#douyin-activity-prev')) { loadDouyinActivity(Math.max(0, (state.douyin.activityPageIndex || 0) - 1)); return; }
    if (event.target.closest('#douyin-activity-next')) { loadDouyinActivity((state.douyin.activityPageIndex || 0) + 1); return; }
    if (event.target.closest('#bili-copy-prompt')) { copyBiliPrompt(); return; }
    if (event.target.closest('#home-pause')) { await toggleReplyPause(); return; }
    if (event.target.closest('#overview-next[data-open-page="logs"]') && state.logs.source !== 'bridge') {
      state.logs.source = 'bridge';
      state.logs.data = null;
    }
    if (event.target.closest('#overview-guide')) { startGuide(); return; }
    if(event.target.closest('[data-diagnostic-login]')){openPage('login');return;}
    if(event.target.closest('[data-diagnose]')){
      if(state.page!=='services') await openPage('services');
      await diagnoseServices();return;
    }
    if(event.target.closest('[data-diagnostic-save]')){await diagnoseServices(true);return;}
    if(event.target.closest('[data-diagnostic-copy]')){
      if(state.diagnosticReport)try{
        await api.copyText(JSON.stringify(state.diagnosticReport,null,2));
        toast('已复制脱敏诊断报告');
      }catch{toast('无法访问剪贴板，请导出报告');}
      return;
    }
    if(event.target.closest('[data-retry-profile]')){await retryProfile();return;}
    if(event.target.closest('#control-stop-all')){askStopManaged();return;}
    const openPageBtn = event.target.closest('[data-open-page]');
    if (openPageBtn) { openPage(openPageBtn.dataset.openPage); return; }
    const installBtn = event.target.closest('[data-env-install]');
    if (installBtn) { startInstall(installBtn.dataset.envInstall); return; }
    if (event.target.closest('[data-install-cancel]')) { cancelInstall(); return; }
    if (event.target.closest('[data-install-copy-error]')) { copyInstallFailure(); return; }
    if (event.target.closest('[data-install-retry]')) { startInstall('bridge'); return; }
    if (event.target.closest('[data-install-use]')) { useInstallResult(); return; }
    const jump = event.target.closest('[data-page-jump]');
    if (jump) { openPage(jump.dataset.pageJump); return; }
    if (event.target.closest('#setup-wizard')) { openWizard(0); return; }
    const migrationButton = event.target.closest('[data-migrate]');
    if (migrationButton) { runMigration(migrationButton.dataset.migrate); return; }
    if (event.target.closest('#guide-start')) { startGuide(); return; }
    if (event.target.closest('[data-wizard-close]') || event.target.matches('[data-wizard-backdrop]')) { closeWizard(); return; }
    if (event.target.closest('[data-wizard-next]')) {
      if (state.wizard.step >= 4) { closeWizard(); return; }
      if (state.wizard.step === 0) {
        const title = $('wizard-owner-title')?.value || '爸爸';
        saveOwnerTitle(title).then(() => {
          state.wizard.step += 1;
          state.wizard.error = null;
          renderWizard();
        }).catch((error) => toast(`称呼保存失败：${error.message}`));
        return;
      }
      state.wizard.step += 1;
      state.wizard.error = null;
      renderWizard();
      return;
    }
    if (event.target.closest('[data-wizard-back]')) {
      state.wizard.step = Math.max(0, state.wizard.step - 1);
      state.wizard.error = null;
      renderWizard();
      return;
    }
    if (event.target.closest('[data-wizard-start-snow]')) { wizardStartSnowluma(); return; }
    if (event.target.closest('[data-wizard-start-bridge]')) { wizardStartBridge(); return; }
    if (event.target.closest('[data-wizard-open-embed]')) {
      closeWizard();
      openPage('login');
      return;
    }
    if (event.target.closest('[data-wizard-enable-control]')) {
      (async () => {
        try {
          await api.controlSetEnabled(true);
          await refreshAll();
          await wizardRefreshStatus();
          toast('真实控制已启用');
        } catch (error) { toast(`启用失败：${error.message}`); }
      })();
      return;
    }
    if (event.target.closest('#setup-snow-start')) { setupStartSnowluma(); return; }
    if (event.target.closest('#setup-refresh')) { refreshSetup(); return; }
    if (event.target.closest('#setup-open-embed')) { openPage('login'); return; }
    if (event.target.closest('#setup-enable-control')) {
      (async () => {
        try { await api.controlSetEnabled(true); await refreshAll(); await refreshSetup(); toast('真实控制已启用'); }
        catch (error) { toast(`启用失败：${error.message}`); }
      })();
      return;
    }
    const embedTab = event.target.closest('[data-embed-service]');
    if (embedTab) {
      const service = embedTab.dataset.embedService;
      if (service !== state.embed.service) {
        state.embed.service = service;
        hideEmbed();
        syncEmbed();
      }
      return;
    }
    if (event.target.closest('#embed-reload')) { syncEmbed(); return; }
    const target = event.target.closest('[data-control-start]');
    if (target) { startService(target.dataset.controlStart); return; }
    const stopBtn = event.target.closest('[data-control-stop]');
    if (stopBtn) { askStop(stopBtn.dataset.controlStop); return; }
    const restartBtn = event.target.closest('[data-control-restart]');
    if (restartBtn) { askRestart(restartBtn.dataset.controlRestart); return; }
    if (event.target.closest('#control-toggle')) { toggleControl(); return; }
    if (event.target.closest('#control-start-all')) {
      if(state.homeStarting || state.serviceAction)return;
      state.homeStarting={label:'正在启动大肥鱼…'};
      try{await startAllServices()}finally{state.homeStarting=null;if(state.page==='overview')render()}
      return;
    }
    const toggleBtn = event.target.closest('[data-toggle-setting]');
    if (toggleBtn) { toggleStartupSetting(toggleBtn.dataset.toggleSetting); return; }
    if (event.target.closest('#autostart-register')) { askAutostartRegister(); return; }
    if (event.target.closest('#autostart-unregister')) { askAutostartUnregister(); return; }
    if (event.target.closest('#control-preflight')) { runPreflight(); return; }
    if (event.target.closest('#control-original')) { askOriginalLaunch(); return; }
    if (event.target.closest('#control-recover-sentinel')) { recoverSentinel(); return; }
    const memoryModeBtn = event.target.closest('[data-memory-mode]');
    if (memoryModeBtn) { switchMemoryMode(memoryModeBtn.dataset.memoryMode); return; }
    const memoryTypeBtn = event.target.closest('[data-memory-type]');
    if (memoryTypeBtn) {
      state.memory.type = memoryTypeBtn.dataset.memoryType;
      state.memory.page = 1;
      state.memory.selected = null;
      state.memory.detail = null;
      refreshMemory();
      return;
    }
    if (event.target.closest('#memory-init-test')) { initMemoryTest(); return; }
    if (event.target.closest('#memory-maibot-import')) { importMaiBotMemory(); return; }
    if (event.target.closest('#memory-qqbridge-import')) { importQqbridgeMemory(); return; }
    const themeChoice = event.target.closest('[data-theme-choice]');
    if (themeChoice) {
      const theme = themeChoice.dataset.themeChoice;
      const input = document.getElementById('cfg-theme');
      if (input) input.value = theme;
      for (const el of document.querySelectorAll('[data-theme-choice]')) el.classList.toggle('is-active', el === themeChoice);
      applyTheme(theme);
      return;
    }
    if (event.target.closest('#cfg-profile-copy')) { migrateProfile(false); return; }
    if (event.target.closest('#cfg-profile-return')) { migrateProfile(true); return; }
    if (event.target.closest('#save-tools')) { await saveTools();return; }
    if (event.target.closest('#cfg-check-harness')) {
      const record=state.control?.records?.bridge;
      const button=$('cfg-check-harness'), hint=$('cfg-check-result');
      if (!record?.resident || !record.pid || !record.startMs) return toast('请先启动托管的回复服务');
      if (button.disabled) return;
      button.disabled=true;
      hint.textContent='正在检查，首次启动可能需要约半分钟…';
      try {
        await api.probeHarness(record.pid, record.startMs);
        hint.textContent='内置 DSH 已连接，QQ 预设可用。';
      } catch(error) { hint.textContent=error.message || '检查失败，请确认已重启回复服务'; }
      finally { button.disabled=false; }
      return;
    }
    if (event.target.closest('#cfg-save-theme')) { saveDesktopPaths(); return; }
    if (event.target.closest('#chat-detect-models')) { detectChatModels(); return; }
    if (event.target.closest('#chat-save')) { saveChatSettings(); return; }
    if (event.target.closest('#friend-save')) { saveFriendSettings(); return; }
    if (event.target.closest('#cfg-find-installations')) { discoverDesktopPaths(); return; }
    if (event.target.closest('#cfg-search-folder')) { discoverDesktopPaths(true); return; }
    if (event.target.closest('#cfg-use-running')) {
      const results = state.pathDiscovery.results;
      for (const key of ['snowlumaRoot', 'repoRoot', 'dshExe']) {
        const matches = results.filter((item) => item.key === key && item.running);
        if (matches.length === 1) $('cfg-' + key).value = matches[0].location;
      }
      $('cfg-discovery-status').textContent = '已填入能唯一确认的运行路径。核对后点击「保存桌面设置」。';
      return;
    }
    const installation = event.target.closest('[data-use-installation]');
    if (installation) {
      const result = state.pathDiscovery.results[Number(installation.dataset.useInstallation)];
      const input = result && $(`cfg-${result.key}`);
      if (input) {
        input.value = result.location;
        $('cfg-discovery-status').textContent = '已填入路径。核对后点击「保存桌面设置」。';
        input.focus({ preventScroll: true });
      }
      return;
    }
    if (event.target.closest('#cfg-save-paths')) { saveDesktopPaths(); return; }
    if (event.target.closest('#cfg-export')) { exportDesktopConfig(); return; }
    if (event.target.closest('#cfg-import')) { importDesktopConfig(); return; }
    if (event.target.closest('#cfg-export-full')) { exportFullDataPackage(); return; }
    const deadRetry = event.target.closest('[data-memory-dead-retry]');
    if (deadRetry) { askMemoryDeadRetry(deadRetry.dataset.memoryDeadRetry); return; }
    if (event.target.closest('#memory-unlock')) { unlockMemoryReview(); return; }
    if (event.target.closest('#memory-prev')) { state.memory.page = Math.max(1, state.memory.page - 1); refreshMemory(); return; }
    if (event.target.closest('#memory-next')) { state.memory.page += 1; refreshMemory(); return; }
    if (event.target.closest('#memory-refresh')) { refreshMemory(); return; }
    if (event.target.closest('#memory-apply-filters')) { state.memory.page = 1; refreshMemory(); return; }
    if (event.target.closest('#memory-reset-filters')) {
      state.memory.q = ''; state.memory.dateFrom = ''; state.memory.dateTo = ''; state.memory.statusFilter = 'pending';
      state.memory.page = 1;
      refreshMemory();
      return;
    }
    if (event.target.closest('#memory-insights')) { openMemoryInsights(); return; }
  if (event.target.closest('#backup-coverage')) { showBackupCoverage(); return; }
  if (event.target.closest('[data-memory-growth]')) { openGrowthDetail(); return; }
    const growthApply = event.target.closest('[data-growth-apply]');
    if (growthApply) { reviewGrowthCandidateAction(Number(growthApply.dataset.growthApply), 'apply'); return; }
    const growthReject = event.target.closest('[data-growth-reject]');
    if (growthReject) { reviewGrowthCandidateAction(Number(growthReject.dataset.growthReject), 'reject'); return; }
    if (event.target.closest('#memory-add-fact')) { askConfirmedCreate('fact'); return; }
    if (event.target.closest('#memory-add-event')) { askConfirmedCreate('event'); return; }
    if (event.target.closest('#memory-show-deleted')) { state.memory.showDeleted = !state.memory.showDeleted; state.memory.page = 1; refreshMemory(); return; }
    const confirmedEdit = event.target.closest('[data-confirmed-edit]');
    if (confirmedEdit) { askConfirmedEdit(confirmedEdit.dataset.confirmedType, Number(confirmedEdit.dataset.confirmedEdit)); return; }
    const confirmedDelete = event.target.closest('[data-confirmed-delete]');
    if (confirmedDelete) { askConfirmedDelete(confirmedDelete.dataset.confirmedType, Number(confirmedDelete.dataset.confirmedDelete)); return; }
    const confirmedRestore = event.target.closest('[data-confirmed-restore]');
    if (confirmedRestore) { restoreConfirmedRecord(confirmedRestore.dataset.confirmedType, Number(confirmedRestore.dataset.confirmedRestore)); return; }
    const memoryRow = event.target.closest('[data-memory-id]');
    if (memoryRow && memoryRow.dataset.memoryId) {
      loadMemoryDetail(memoryRow.dataset.memoryId, memoryRow.dataset.memoryKind || '');
      return;
    }
    const diaryDate = event.target.closest('[data-diary-date]');
    if (diaryDate) { selectDiaryDate(diaryDate.dataset.diaryDate); return; }
    if (event.target.closest('#diary-refresh')) { refreshDiary(); return; }
    if (event.target.closest('#backup-create')) {
      runBackup();
      return;
    }
    if (event.target.closest('#backup-refresh')) {
      refreshBackups();
      return;
    }
    const exportBtn = event.target.closest('[data-export-backup]');
    if (exportBtn) {
      exportBackupData(exportBtn.dataset.exportBackup);
      return;
    }
    const verifyBtn = event.target.closest('[data-verify]');
    if (verifyBtn) {
      runVerify(verifyBtn.dataset.verify);
      return;
    }
    const restoreBtn = event.target.closest('[data-restore]');
    if (restoreBtn) {
      askRestoreDrill(restoreBtn.dataset.restore);
      return;
    }
    const source = event.target.closest('[data-source]');
    if (source) {
      state.logs.source = source.dataset.source;
      state.logs.viewCleared = false;
      document.querySelectorAll('.source-tab').forEach((tab) => tab.classList.toggle('is-active', tab.dataset.source === state.logs.source));
      loadLogs();
      return;
    }
    if (event.target.closest('#log-follow')) {
      state.logs.follow = !state.logs.follow;
      $('log-follow').textContent = `跟随：${state.logs.follow ? '开' : '关'}`;
      if (state.logs.follow) loadLogs();
      return;
    }
    if (event.target.closest('#log-copy')) {
      const body = $('log-body');
      // Off-screen log rows may not have a layout yet.
      const rows = body?.querySelectorAll('.log-line');
      const text = rows?.length ? Array.from(rows, row => row.textContent).join('\n') : body?.innerText || '';
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove();
      toast(ok ? '日志内容已复制' : '复制失败，请手动选择文本');
      return;
    }
    if (event.target.closest('#log-clear')) {
      logRequest++;
      state.logs.viewCleared = true;
      renderLogBody();
      toast('视图已清空，原日志文件未改动');
      return;
    }
  });

  document.addEventListener('input', (event) => {
    if (event.target.closest('[data-douyin-settings]') && event.target.id !== 'douyin-cookie') {
      state.douyin.draft = douyinConfigFromForm();
      $('douyin-draft-status').textContent = '有未保存修改';
    }
    if (event.target.id === 'log-search') {
      state.logs.query = event.target.value;
      state.logs.viewCleared = false;
      renderLogBody();
    }
    if (event.target.id === 'memory-search') state.memory.q = event.target.value;
  });

  document.addEventListener('change', (event) => {
    if (homeMotion.change(event.target)) return;
    if (event.target.id === 'diary-enabled-toggle') { setDiaryEnabled(event.target.checked); return; }
    if (event.target.id === 'log-lines') {
      state.logs.lines = Number(event.target.value);
      loadLogs();
    }
    if (event.target.id === 'memory-from') state.memory.dateFrom = event.target.value;
    if (event.target.id === 'memory-to') state.memory.dateTo = event.target.value;
    if (event.target.id === 'memory-status') state.memory.statusFilter = event.target.value;
    if (event.target.id === 'memory-sort') {
      state.memory.sort = event.target.value;
      state.memory.page = 1;
      refreshMemory();
    }
  });
}

function startClock() {
  const tick = () => {
    if (document.hidden) return;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    $('clock').textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  };
  tick();
  setInterval(tick, 1000);
}

function applyTheme(theme = state.settings?.theme || 'dark') {
  const resolved = theme === 'auto'
    ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : (theme === 'light' ? 'light' : 'dark');
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

async function awaitProfileStartup() {
  let current=await api.info().catch(()=>null);
  let status=current?.profileStartup;
  if(status?.state!=='checking')return current;
  const main=$('view');
  main.innerHTML='<section class="card panel" role="status"><h3>正在核对旧项目</h3><p>识别到 1.x 配置后会自动复制并校验数据。完成后会自动进入控制台。请暂时不要启动旧桥接或修改文件。</p></section>';
  while(status?.state==='checking'){
    await new Promise(resolve=>setTimeout(resolve,350));
    const info=await api.info().catch(()=>null);
    if(info){current=info;status=info.profileStartup;}
  }
  return current;
}
async function boot() {
  const startupInfo=await awaitProfileStartup();
  bind();
  startClock();
  try { state.info = startupInfo || await api.info(); } catch { state.info = {}; }
  try { state.settings = await api.settingsGet(); } catch { state.settings = null; }
  applyTheme();
  render();
  await refresh(false);
  try { await refreshBili({ silent: true }); } catch { /* bili activity is optional */ }
  if (!state.bili.timer) state.bili.timer = setInterval(() => {
    if (document.hidden || state.page !== 'bilibili') return;
    refreshBili({ silent: true }).catch(() => {});
  }, 60000);
  render();
  await maybeOpenWizard();
  setTimeout(() => {
    if (state.settings?.profileMigrationV1 || state.info?.profileStartup || state.info?.safeMode) return;
    if (state.guide.open || state.wizard.open) return;
    let seen = false;
    try { seen = localStorage.getItem('dafiyu.guide.completed.v1') === '1'; } catch { /* ignore */ }
    if (!seen) startGuide();
  }, 1600);
  try {
    window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', () => applyTheme());
  } catch { /* optional */ }
  setInterval(() => {
    if (document.hidden) return;
    if (!['overview', 'services', 'env', 'startup'].includes(state.page)) return;
    refresh(false);
  }, 20000);
  setInterval(() => {
    if (!document.hidden && state.page === 'logs' && state.logs.follow) loadLogs(true, true);
  }, 4000);
}

window.__dafiyuMemoryTest = async () => {
  try {
    await api.memoryInitTest();
    state.memory.mode = 'test';
    state.memory.selected = null;
    state.memory.detail = null;
    await refreshMemory();
    return true;
  } catch (error) {
    return error.message;
  }
};

boot();
