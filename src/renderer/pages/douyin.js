'use strict';

function douyinStatusText(value) {
  if (value === true) return '是';
  if (value === false) return '否';
  return value == null ? '—' : String(value);
}

function douyinTone(status) {
  if (status?.running) return 'running';
  if (status?.lastError) return 'bad';
  return 'idle';
}

function douyinSummary(summary) {
  if (!summary || typeof summary !== 'object') {
    return '<div class="douyin-empty"><b>还没有运行记录</b><span>先登录，然后点“现在跑一轮”。</span></div>';
  }
  const skipped = summary.skipped && Object.keys(summary.skipped).length
    ? Object.entries(summary.skipped).map(([key, value]) => `${esc(key)} ${esc(value)}`).join(' · ')
    : '无';
  return `<div class="douyin-kpis">
    <div class="douyin-kpi"><b>${esc(summary.collected ?? 0)}</b><span>采集</span></div>
    <div class="douyin-kpi"><b>${esc(summary.kept ?? 0)}</b><span>保留</span></div>
    <div class="douyin-kpi"><b>${esc(summary.judged ?? 0)}</b><span>判断</span></div>
    <div class="douyin-kpi accent"><b>${esc(summary.worth ?? 0)}</b><span>值得</span></div>
    <div class="douyin-kpi"><b>${esc(summary.remembered ?? 0)}</b><span>记忆候选</span></div>
    <div class="douyin-kpi"><b>${esc(summary.shared ?? 0)}</b><span>已分享</span></div>
  </div>
  <p class="douyin-note">跳过：${skipped}</p>
  ${Array.isArray(summary.errors) && summary.errors.length ? `<div class="notice danger douyin-errors">${summary.errors.map(esc).join('<br>')}</div>` : ''}`;
}

function douyinFindings(summary) {
  const items = Array.isArray(summary?.items) ? summary.items : [];
  if (!items.length) return '<div class="douyin-empty"><b>这一轮没有值得看的</b><span>可以降低判断阈值，或稍后再跑一轮。</span></div>';
  return `<div class="douyin-findings">${items.map((item) => `<article class="douyin-finding">
    <div class="douyin-finding-main">
      <a href="${esc(item.url || '#')}" data-open-external="${esc(item.url || '')}">${esc(item.title || item.awemeId || '未命名视频')}</a>
      <span>${esc(item.author || '')}${item.score != null ? ` · 匹配度 ${esc(item.score)}` : ''}</span>
    </div>
    <div class="douyin-finding-meta">
      <span class="tag">${esc(item.category || '未分类')}</span>
      <span class="douyin-confidence">${esc(Math.round((Number(item.confidence) || 0) * 100))}%</span>
      ${item.remembered ? '<span class="tag ok">已写记忆</span>' : ''}
      ${item.shared ? '<span class="tag ok">已分享</span>' : ''}
    </div>
    ${item.reason ? `<p>${esc(item.reason)}</p>` : ''}
  </article>`).join('')}</div>`;
}

function douyinPage() {
  const s = state.douyin || {};
  const status = s.status || {};
  const config = status.config || {};
  const share = config.share || {};
  const writes = config.writes || {};
  const judgeConfig = config.judge || {};
  const tone = douyinTone(status);
  return `<div class="page-stack douyin-page">
    <section class="douyin-hero ${tone}">
      <div class="douyin-hero-main">
        <div class="douyin-hero-icon">音</div>
        <div>
          <div class="douyin-eyebrow">DOUYIN WORKER · 管理器原生</div>
          <h2>抖音值班</h2>
          <p>不依赖 DSH 插件。先只读采集，确认后再开启记忆与分享。</p>
        </div>
      </div>
      <div class="douyin-hero-side">
        <span class="douyin-state ${tone}">${status.running ? '运行中' : (status.lastError ? '异常' : '待机')}</span>
        <div class="douyin-hero-actions">
          <button class="btn" id="douyin-refresh" type="button" ${s.busy ? 'disabled' : ''}>刷新</button>
          <button class="btn primary" id="douyin-run" type="button" ${s.busy ? 'disabled' : ''}>${s.busy ? '运行中…' : '现在跑一轮'}</button>
        </div>
      </div>
      <div class="douyin-facts">
        <span><i></i>脚本：${esc(status.root ? '已就绪' : '未找到')}</span>
        <span><i></i>Cookie：${status.cookieSaved ? '已加密保存' : '未登录'}</span>
        <span><i></i>dry-run：${douyinStatusText(config.dryRun)}</span>
        <span><i></i>上次：${status.lastRunAt ? esc(fmtTime(status.lastRunAt)) : '—'}</span>
      </div>
      ${s.error ? `<div class="notice danger douyin-errors">${esc(s.error)}</div>` : ''}
      ${status.lastError ? `<div class="notice danger douyin-errors">${esc(status.lastError)}</div>` : ''}
    </section>

    <div class="douyin-grid">
      <div class="douyin-col">
        <section class="panel douyin-panel">
          <div class="section-title"><h3>运行设置</h3><span>${s.dirty ? '有未保存修改' : ''}</span></div>
          <div class="douyin-switches">
            <label class="douyin-switch"><input type="checkbox" id="douyin-enabled" ${config.enabled ? 'checked' : ''}/><span><b>启用 worker</b><small>关闭后只能手动运行</small></span></label>
            <label class="douyin-switch"><input type="checkbox" id="douyin-dry-run" ${config.dryRun !== false ? 'checked' : ''}/><span><b>dry-run</b><small>不写记忆、不分享、不写入</small></span></label>
            <label class="douyin-switch"><input type="checkbox" id="douyin-share-enabled" ${share.enabled ? 'checked' : ''}/><span><b>主动分享</b><small>只发给 ownerQQ</small></span></label>
            <label class="douyin-switch"><input type="checkbox" id="douyin-schedule-enabled" ${config.schedule?.enabled ? 'checked' : ''}/><span><b>定时运行</b><small>按间隔自动跑</small></span></label>
          </div>
          <div class="douyin-fields two">
            <label class="douyin-field"><span>ownerQQ</span><input class="input" id="douyin-ownerqq" value="${esc(share.ownerQQ || '')}" placeholder="留空读取 qqbridge"/></label>
            <label class="douyin-field"><span>每次候选上限</span><input class="input" id="douyin-max-candidates" type="number" min="1" max="100" value="${esc(config.collector?.maxCandidates ?? 20)}"/></label>
            <label class="douyin-field"><span>每天最多分享</span><input class="input" id="douyin-share-max" type="number" min="0" max="20" value="${esc(share.maxPerDay ?? 1)}"/></label>
            <label class="douyin-field"><span>分享冷却（分钟）</span><input class="input" id="douyin-share-cooldown" type="number" min="0" max="1440" value="${esc(share.cooldownMinutes ?? 60)}"/></label>
            <label class="douyin-field"><span>判断方式</span><select class="input" id="douyin-judge-provider"><option value="mock" ${judgeConfig.provider !== 'openai-compatible' ? 'selected' : ''}>mock</option><option value="openai-compatible" ${judgeConfig.provider === 'openai-compatible' ? 'selected' : ''}>OpenAI 兼容</option></select></label>
            <label class="douyin-field"><span>模型</span><input class="input" id="douyin-judge-model" value="${esc(judgeConfig.model || '')}" placeholder="deepseek-chat"/></label>
          </div>
          <div class="btn-row">
            <button class="btn primary" id="douyin-save-config" type="button" ${s.busy ? 'disabled' : ''}>保存设置</button>
            <span class="douyin-note">真实判断需要启动时设置 DAFIYU_DOUYIN_API_KEY。</span>
          </div>
        </section>

        <section class="panel douyin-panel">
          <div class="section-title"><h3>登录</h3><span>Cookie 只在本机</span></div>
          <p class="douyin-note">推荐扫码登录；登录成功后会加密保存 Cookie。也可以粘贴已登录网页的 Cookie。</p>
          <textarea class="input douyin-cookie" id="douyin-cookie" rows="3" placeholder="粘贴抖音 Cookie（保存后不回显）"></textarea>
          <div class="btn-row">
            <button class="btn primary" id="douyin-login-start" type="button" ${s.busy ? 'disabled' : ''}>打开扫码登录</button>
            <button class="btn" id="douyin-login-check" type="button" ${s.busy ? 'disabled' : ''}>我扫完了</button>
            <button class="btn ghost" id="douyin-login-close" type="button" ${s.busy ? 'disabled' : ''}>关闭登录浏览器</button>
          </div>
          <div class="btn-row">
            <button class="btn" id="douyin-save-cookie" type="button" ${s.busy ? 'disabled' : ''}>加密保存 Cookie</button>
            <button class="btn ghost" id="douyin-clear-cookie" type="button" ${s.busy ? 'disabled' : ''}>清除 Cookie</button>
            <span class="douyin-note">${status.cookieSaved ? '当前已保存登录态' : '当前未登录'}</span>
          </div>
        </section>

        <section class="panel douyin-panel">
          <div class="douyin-write-head">
            <button class="douyin-write-toggle" id="douyin-toggle-writes" type="button">${s.showWrites ? '收起' : '展开'}评论 / 私信</button>
            <small>默认关闭，需要确认；记录会保存在下方</small>
          </div>
          ${s.showWrites ? `<div class="douyin-write-body">
            <p class="douyin-note">需要先用 Chrome 登录抖音网页。评论是公开发布；私信会直接发给对方。两者都会经过每日上限和确认闸门。</p>
            <div class="btn-row">
              <button class="btn" id="douyin-dm-list" type="button" ${s.busy ? 'disabled' : ''}>读取互关好友 / 最近会话</button>
              <span class="douyin-note">只读取会话列表，不发送任何消息。</span>
            </div>
            ${Array.isArray(s.dmPeople) && s.dmPeople.length ? `<div class="douyin-people">${s.dmPeople.map((p) => `<button class="douyin-person" type="button" data-douyin-person-id="${esc(p.sec_uid || '')}" data-douyin-person-nick="${esc(p.nick || '')}"><b>${esc(p.nick || '未命名')}</b><span>${esc(p.preview || '')}</span>${p.unread ? `<em>${esc(p.unread)} 条未读</em>` : ''}</button>`).join('')}</div>` : ''}
            <div class="douyin-fields two">
              <label class="douyin-field"><span>视频 ID</span><input class="input" id="douyin-comment-aweme" placeholder="aweme_id"/></label>
              <label class="douyin-field"><span>评论内容</span><input class="input" id="douyin-comment-text" placeholder="想说什么"/></label>
            </div>
            <label class="douyin-switch compact"><input type="checkbox" id="douyin-comment-confirm"/><span>我确认发布这条评论</span></label>
            <div class="btn-row"><button class="btn" id="douyin-comment-send" type="button" ${s.busy ? 'disabled' : ''}>发评论</button></div>
            <div class="douyin-fields three">
              <label class="douyin-field"><span>私信对象 ID</span><input class="input" id="douyin-dm-id" placeholder="sec_uid"/></label>
              <label class="douyin-field"><span>或昵称</span><input class="input" id="douyin-dm-to" placeholder="昵称"/></label>
              <label class="douyin-field"><span>私信内容</span><input class="input" id="douyin-dm-text" placeholder="想说什么"/></label>
            </div>
            <label class="douyin-switch compact"><input type="checkbox" id="douyin-dm-confirm"/><span>我确认发送这条私信</span></label>
            <div class="btn-row"><button class="btn" id="douyin-dm-send" type="button" ${s.busy ? 'disabled' : ''}>发私信</button></div>
          </div>` : ''}
        </section>
      </div>

      <div class="douyin-col">
        <section class="panel douyin-panel">
          <div class="section-title"><h3>最近一轮</h3><span>${status.lastSummary ? esc(status.lastSummary.trigger || '') : ''}</span></div>
          ${douyinSummary(status.lastSummary)}
        </section>

        <section class="panel douyin-panel">
          <div class="section-title"><h3>发现</h3><span>${Array.isArray(status.lastSummary?.items) ? `${status.lastSummary.items.length} 条` : ''}</span></div>
          ${douyinFindings(status.lastSummary)}
        </section>

        <section class="panel douyin-panel">
          <div class="section-title"><h3>评论 / 私信记录</h3><span>${Array.isArray(status.activity) ? `${status.activity.length} 条` : ''}</span></div>
          ${Array.isArray(status.activity) && status.activity.length ? `<div class="douyin-activity">${status.activity.map((item) => `<div class="douyin-activity-row">
            <div><span class="tag ${item.ok ? 'ok' : 'bad'}">${item.kind === 'dm' ? '私信' : '评论'}</span>${item.dryRun ? '<span class="tag">dry-run</span>' : ''}<b>${esc(item.kind === 'dm' ? (item.to || item.toId || '') : (item.awemeId || ''))}</b></div>
            <p>${esc(item.text || item.error || '')}</p>
            <small>${esc(fmtTime(item.at))}</small>
          </div>`).join('')}</div>` : '<div class="douyin-empty"><b>还没有评论或私信记录</b><span>通过上面的写入区域发送后会显示在这里。</span></div>'}
        </section>
      </div>
    </div>
  </div>`;
}
