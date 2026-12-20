'use strict';

const DOUYIN_FINDINGS_PAGE_SIZE = 5;
const DOUYIN_ACTIVITY_PAGE_SIZE = 8;
const DOUYIN_TABS = { findings: '发现', activity: '互动记录', settings: '值班设置' };

const DOUYIN_SESSION_LABELS = {
  valid: '已登录',
  expired: '登录已过期',
  unverified: '登录待确认',
  missing: '未登录'
};

const DOUYIN_OUTCOME_LABELS = {
  'session-missing': '请先扫码登录抖音',
  'session-expired': '抖音登录已过期，请重新扫码',
  'setup-failed': '采集环境未就绪',
  'collector-failed': '采集失败',
  'empty-feed': '本轮采集成功，未返回视频',
  filtered: '采到了视频，没有通过筛选或去重的内容',
  'judge-failed': '本轮内容判断全部失败',
  'no-findings': '本轮没有值得推荐的视频',
  'run-failed': '本轮值班未完成'
};

function douyinSignedIn(status) {
  return status?.account?.state === 'valid';
}

function douyinCanRun(status) {
  return douyinSignedIn(status) || status?.account?.state === 'unverified';
}

function douyinFindings(items) {
  return `<div class="douyin-findings">${items.map((item) => `<article class="douyin-finding">
    <div class="douyin-finding-main">
      ${item.url ? `<a href="${esc(item.url)}" data-open-external="${esc(item.url)}">${esc(item.title || item.awemeId || '未命名视频')}</a>` : `<b>${esc(item.title || item.awemeId || '未命名视频')}</b>`}
      ${item.author ? `<span>${esc(item.author)}</span>` : ''}
      ${item.reason ? `<p>${esc(item.reason)}</p>` : ''}
    </div>
    <div class="douyin-finding-meta">
      ${item.category ? `<span class="tag">${esc(item.category)}</span>` : ''}
      ${item.remembered ? '<span class="tag ok">已记录到记忆</span>' : ''}
      ${item.shared ? '<span class="tag ok">已分享到 QQ</span>' : ''}
      ${item.douyinShared ? '<span class="tag ok">已发抖音卡片</span>' : ''}
      ${item.commented ? '<span class="tag ok">已评论</span>' : ''}
    </div>
  </article>`).join('')}</div>`;
}

function douyinPager(kind, index, pages, busy = false) {
  if (pages < 2) return '';
  return `<div class="douyin-pager">
    <button class="btn" id="douyin-${kind}-prev" type="button" ${!index || busy ? 'disabled' : ''}>上一页</button>
    <span>${index + 1} / ${pages} 页</span>
    <button class="btn" id="douyin-${kind}-next" type="button" ${index >= pages - 1 || busy ? 'disabled' : ''}>下一页</button>
  </div>`;
}

function douyinDiscover(s, status) {
  const summary = status.lastSummary;
  if (!summary) {
    const next = !s.status ? (s.error ? '点「刷新」重试。' : '正在读取上次值班结果。')
      : douyinCanRun(status) ? '点「现在跑一轮」，看看大肥鱼发现了什么。' : '扫码登录后，可以手动跑一轮。';
    return `<div class="douyin-empty"><b>还没有发现记录</b><span>${next}</span></div>`;
  }
  const items = Array.isArray(summary.items) ? summary.items : [];
  const pages = Math.max(1, Math.ceil(items.length / DOUYIN_FINDINGS_PAGE_SIZE));
  const index = Math.min(s.findingsPage, pages - 1);
  const shared = (Number(summary.shared) || 0) + (Number(summary.douyinShared) || 0);
  const skipped = Object.entries(summary.skipped || {}).map(([key, count]) => `${esc(key)} ${esc(count)}`).join(' · ');
  const outcome = DOUYIN_OUTCOME_LABELS[summary.outcome];
  return `<div class="douyin-discover">
    <div class="douyin-result">
      <h3>${outcome ? esc(outcome) : `发现 ${esc(summary.worth ?? items.length)} 条<span>，分享 ${shared} 次</span>`}</h3>
      <p>最近一轮</p>
    </div>
    ${items.length ? douyinFindings(items.slice(index * DOUYIN_FINDINGS_PAGE_SIZE, (index + 1) * DOUYIN_FINDINGS_PAGE_SIZE)) : ''}
    ${douyinPager('findings', index, pages)}
    <details class="douyin-details" ${!items.length && summary.errors?.length ? 'open' : ''}>
      <summary>运行详情${summary.errors?.length ? ` · ${esc(summary.errors.length)} 项异常` : ''}</summary>
      ${summary.sourcesFailed ? `<p class="warn">${esc(summary.sourcesFailed)} 次来源请求失败，本轮使用其余响应。</p>` : ''}
      <p>采集 ${esc(summary.fetched ?? summary.collected ?? 0)} 条 · 进入筛选 ${esc(summary.collected ?? 0)} 条 · 保留 ${esc(summary.kept ?? 0)} 条 · 判断 ${esc(summary.judged ?? 0)} 条 · 记忆候选 ${esc(summary.remembered ?? 0)} 条</p>
      <p>QQ 分享 ${esc(summary.shared ?? 0)} 次 · 抖音卡片 ${esc(summary.douyinShared ?? 0)} 次 · 评论 ${esc(summary.comments ?? 0)} 条 · 回复私信 ${esc(summary.dms ?? 0)} 条</p>
      ${skipped ? `<p>跳过 ${skipped}</p>` : ''}
      ${Array.isArray(summary.errors) && summary.errors.length ? `<p class="warn">${summary.errors.map(esc).join('<br>')}</p>` : ''}
    </details>
  </div>`;
}

function douyinActivityPanel(s, status) {
  const items = s.activityItems;
  const pages = Math.max(1, Math.ceil(s.activityTotal / DOUYIN_ACTIVITY_PAGE_SIZE));
  return `<div class="douyin-panel-stack">
    <section class="card panel douyin-panel">
      <div class="section-title"><h3>分享、评论与私信</h3></div>
      ${items.length ? `<div class="douyin-activity">${items.map((item) => {
        const type = { dm: '私信', share: '分享卡片', comment: '评论', 'comment-reply': '@回复' }[item.kind] || '互动';
        const resultLabel = item.ok ? '' : item.delivery === 'unknown' ? '待确认' : '失败';
        const name = item.to || item.toId || item.awemeId || '';
        return `<article class="douyin-activity-row">
          <div><span class="tag ${item.ok ? 'ok' : 'bad'}">${type}${resultLabel}</span>${name ? `<b>${esc(name)}</b>` : ''}<small>${esc(fmtTime(item.at))}</small></div>
          <p>${esc(item.ok ? item.text || '' : item.error || item.text || '')}</p>
        </article>`;
      }).join('')}</div>` : '<div class="douyin-empty"><b>暂无互动记录</b></div>'}
      ${douyinPager('activity', s.activityPageIndex, pages, s.activityBusy)}
    </section>
    <section class="card panel douyin-panel">
      <div class="section-title douyin-between"><h3>私信会话</h3><button class="btn" id="douyin-chat-refresh" type="button" ${s.busy || !douyinSignedIn(status) ? 'disabled' : ''}>刷新会话</button></div>
      ${s.chatPeople.length ? `<div class="douyin-chat-list">${s.chatPeople.slice(0, 8).map((person) => `<div class="douyin-chat-row"><b>${esc(person.nick || person.sec_uid || '未命名')}</b><span>${esc(person.preview || '')}</span>${Number(person.unread) ? `<em>${esc(person.unread)} 条未读</em>` : ''}</div>`).join('')}</div>` : `<p class="douyin-note">${douyinSignedIn(status) ? '暂无私信会话' : '登录后可查看私信会话'}</p>`}
    </section>
  </div>`;
}

function douyinSettings(s, status) {
  if (!s.status) return `<div class="douyin-empty"><b>${s.error ? '无法读取值班设置' : '正在读取值班设置'}</b></div>`;
  const config = s.draft || status.config || {};
  const share = config.share || {};
  const cardShare = share.douyin || {};
  const writes = config.writes || {};
  const judge = config.judge || {};
  const mention = writes.commentMention || {};
  const savedTargets = Array.isArray(cardShare.targets) ? cardShare.targets : [];
  const selected = new Set(savedTargets.map((person) => person.toId));
  const contacts = new Map(savedTargets.map((person) => [person.toId, { secUid: person.toId, nickname: person.toNick }]));
  if (mention.secUid && !contacts.has(mention.secUid)) contacts.set(mention.secUid, { secUid: mention.secUid, nickname: mention.nick, uid: mention.uid });
  for (const person of s.contacts) {
    if (!person.secUid) continue;
    const previous = contacts.get(person.secUid);
    contacts.set(person.secUid, { ...person, nickname: person.nickname || person.remark || previous?.nickname, uid: person.uid || previous?.uid });
  }
  const people = [...contacts.values()];
  const disabled = s.busy ? 'disabled' : '';
  const toggle = (id, label, checked, hint = '') => `<label class="douyin-switch"><input type="checkbox" id="${id}" ${checked ? 'checked' : ''}><span><b>${label}</b>${hint ? `<small>${hint}</small>` : ''}</span></label>`;
  const field = (id, label, value, options = '') => `<label class="douyin-field"><span>${label}</span><input class="input" id="${id}" value="${esc(value ?? '')}" ${options}></label>`;

  return `<div class="douyin-panel-stack" data-douyin-settings>
    <div class="douyin-savebar">
      <p id="douyin-draft-status" role="status">${s.draft ? '有未保存修改' : ''}</p>
      <button class="btn primary" id="douyin-save-config" type="button" ${disabled}>保存值班设置</button>
    </div>
    <section class="card panel douyin-panel">
      <div class="section-title"><h3>运行与判断</h3></div>
      <div class="douyin-switches">
        ${toggle('douyin-enabled', '开启值班', config.enabled, '关闭后仍可手动运行')}
        ${toggle('douyin-schedule-enabled', '定时运行', config.schedule?.enabled)}
      </div>
      <div class="douyin-fields">
        ${field('douyin-max-candidates', '每轮候选上限', config.collector?.maxCandidates ?? 20, 'type="number" min="1" max="100"')}
        <label class="douyin-field"><span>判断方式</span><select class="input" id="douyin-judge-provider"><option value="openai-compatible" ${judge.provider !== 'local' ? 'selected' : ''}>DeepSeek / OpenAI 兼容</option><option value="local" ${judge.provider === 'local' ? 'selected' : ''}>本地规则</option></select></label>
        ${field('douyin-judge-model', '判断模型', judge.model, 'placeholder="deepseek-chat"')}
      </div>
    </section>
    <section class="card panel douyin-panel">
      <div class="section-title"><h3>分享</h3></div>
      <div class="douyin-setting-group">
        ${toggle('douyin-share-enabled', '分享到 QQ', share.enabled, '发给主人的 QQ 账号')}
        <div class="douyin-fields">
          ${field('douyin-ownerqq', '主人 QQ 号', share.ownerQQ, 'placeholder="留空时使用 qq-bridge 配置"')}
          ${field('douyin-share-max', '每天最多分享', share.maxPerDay ?? 1, 'type="number" min="0" max="20"')}
          ${field('douyin-share-cooldown', '分享间隔（分钟）', share.cooldownMinutes ?? 60, 'type="number" min="0" max="1440"')}
        </div>
      </div>
      <div class="douyin-setting-group">
        ${toggle('douyin-douyin-share-enabled', '给抖音好友分享视频卡片', cardShare.enabled)}
        <div class="douyin-contact-bar"><button class="btn" id="douyin-contacts-refresh" type="button" ${disabled}>读取互关好友</button>${people.length ? `<span>${people.length} 位可选</span>` : ''}</div>
        ${people.length ? `<div class="douyin-target-list">${people.map((person) => `<label class="douyin-target"><input type="checkbox" data-douyin-share-target data-id="${esc(person.secUid)}" data-nick="${esc(person.nickname || person.remark || '')}" ${selected.has(person.secUid) ? 'checked' : ''}><span>${esc(person.nickname || person.remark || person.secUid)}</span></label>`).join('')}</div>` : ''}
        <div class="douyin-fields">
          ${field('douyin-douyin-share-max', '每人每天最多卡片数', cardShare.maxPerDay ?? 1, 'type="number" min="0" max="20"')}
          ${field('douyin-douyin-share-cooldown', '卡片分享间隔（分钟）', cardShare.cooldownMinutes ?? 120, 'type="number" min="0" max="1440"')}
        </div>
      </div>
    </section>
    <section class="card panel douyin-panel">
      <div class="section-title"><h3>自动互动</h3></div>
      <div class="douyin-switches">
        ${toggle('douyin-auto-comment', '自动评论', writes.autoComment, '大肥鱼判断后发送评论')}
        ${toggle('douyin-auto-dm', '自动回复私信', writes.autoDm, '适用于互关好友')}
      </div>
      <div class="douyin-fields">
        ${field('douyin-comment-max', '每天最多评论', writes.maxCommentsPerDay ?? 3, 'type="number" min="0" max="50"')}
        ${field('douyin-dm-max', '每天最多回复私信', writes.maxDmsPerDay ?? 5, 'type="number" min="0" max="50"')}
        ${field('douyin-dm-poll', '私信检查间隔（秒）', writes.dmPollSeconds ?? 10, 'type="number" min="5" max="300"')}
      </div>
      <details class="douyin-details">
        <summary>评论提及</summary>
        ${toggle('douyin-mention-enabled', '开启评论提及', mention.enabled, '启用评论中的 @，并监听对大肥鱼的提及')}
        <div class="douyin-fields">
          <label class="douyin-field"><span>提及互关好友</span><select class="input" id="douyin-mention-friend"><option value="">手动填写</option>${people.map((person) => `<option value="${esc(person.secUid)}" data-uid="${esc(person.uid || '')}" data-nick="${esc(person.nickname || person.remark || '')}" ${mention.secUid === person.secUid ? 'selected' : ''}>${esc(person.nickname || person.remark || person.secUid)}</option>`).join('')}</select></label>
          ${field('douyin-mention-nick', '提及昵称', mention.nick)}
          ${field('douyin-mention-uid', '提及账号 UID', mention.uid)}
        </div>
      </details>
    </section>
    <section class="card panel douyin-panel">
      <div class="section-title douyin-between"><h3>抖音账号</h3><button class="btn" id="douyin-relogin" type="button" ${s.loginOpen ? 'disabled' : disabled}>${douyinSignedIn(status) ? '重新扫码' : '扫码登录'}</button></div>
      <div class="douyin-fields">
        ${field('douyin-owner-nick', '主人的抖音昵称', config.owner?.douyinNick)}
        ${field('douyin-owner-secuid', '主人的 sec_uid（可选）', config.owner?.douyinSecUid)}
      </div>
      <details class="douyin-details">
        <summary>手动管理登录凭据</summary>
        <label class="douyin-field"><span>抖音 Cookie</span><textarea class="input douyin-cookie" id="douyin-cookie" rows="3" placeholder="粘贴登录凭据"></textarea></label>
        <div class="btn-row"><button class="btn" id="douyin-save-cookie" type="button" ${disabled}>加密保存</button><button class="btn" id="douyin-clear-cookie" type="button" ${disabled}>清除 Cookie</button></div>
      </details>
    </section>
  </div>`;
}

function douyinPage() {
  const s = state.douyin;
  const status = s.status || {};
  const signedIn = douyinSignedIn(status);
  const running = s.running || status.running;
  const disabled = !s.status || s.busy ? 'disabled' : '';
  const detail = running ? '正在值班' : status.lastRunAt ? `上次运行 ${esc(fmtTime(status.lastRunAt))}` : '尚未运行';
  const sessionLabel = DOUYIN_SESSION_LABELS[status.account?.state] || '未登录';
  const panel = s.tab === 'settings' ? douyinSettings(s, status) : s.tab === 'activity' ? douyinActivityPanel(s, status) : douyinDiscover(s, status);
  return `<div class="douyin-page">
    <section class="douyin-statusbar" aria-label="抖音值班状态">
      <div class="douyin-session">
        <span class="douyin-status-dot ${signedIn ? 'is-online' : ''}" aria-hidden="true"></span>
        <strong>${s.status ? sessionLabel : s.error ? '状态读取失败' : '读取状态中'}</strong>
        ${s.status ? `<span>${s.loginOpen ? '请在浏览器里扫码' : detail}</span>` : ''}
      </div>
      <div class="douyin-status-actions">
        ${s.loginOpen
          ? `<button class="btn" id="douyin-login-close" type="button" ${disabled}>关闭登录窗口</button><button class="btn primary" id="douyin-login-check" type="button" ${disabled}>我已扫码</button>`
          : `<button class="btn" id="douyin-refresh" type="button" ${s.busy ? 'disabled' : ''}>刷新</button>${douyinCanRun(status)
            ? `<button class="btn ${s.tab === 'settings' ? '' : 'primary'}" id="douyin-run" type="button" ${running || disabled ? 'disabled' : ''}>${running ? '正在运行…' : '现在跑一轮'}</button>`
            : `<button class="btn primary" id="douyin-login-start" type="button" ${disabled}>${status.account?.state === 'expired' ? '重新扫码' : '扫码登录'}</button>`}`}
      </div>
    </section>
    ${s.error || (!status.lastSummary?.outcome && status.lastError) ? `<div class="notice danger" role="status">${esc(s.error || status.lastError)}</div>` : ''}
    ${status.account?.state === 'unverified' ? '<div class="notice" role="status">已保存登录凭据，暂时无法向抖音确认。可刷新重试，也可尝试采集。</div>' : ''}
    <nav class="douyin-tabs" aria-label="抖音值班页面">
      ${Object.entries(DOUYIN_TABS).map(([id, label]) => `<button id="douyin-tab-${id}" class="douyin-tab" data-douyin-tab="${id}" aria-pressed="${s.tab === id}" type="button">${label}</button>`).join('')}
    </nav>
    <div class="douyin-tab-content" aria-label="${DOUYIN_TABS[s.tab]}">${panel}</div>
  </div>`;
}
