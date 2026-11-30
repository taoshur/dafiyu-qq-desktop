'use strict';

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
    <div class="douyin-kpi"><b>${esc(summary.comments ?? 0)}</b><span>自己评论</span></div>
    <div class="douyin-kpi"><b>${esc(summary.dms ?? 0)}</b><span>自己回私信</span></div>
    <div class="douyin-kpi"><b>${esc(summary.douyinShared ?? 0)}</b><span>抖音卡片</span></div>
  </div>
  <p class="douyin-note">跳过：${skipped}</p>
  ${Array.isArray(summary.errors) && summary.errors.length ? `<div class="notice danger douyin-errors">${summary.errors.map(esc).join('<br>')}</div>` : ''}`;
}

function douyinFindings(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '<div class="douyin-empty"><b>这一轮没有值得看的</b><span>可以降低判断阈值，或稍后再跑一轮。</span></div>';
  return `<div class="douyin-findings">${list.map((item) => `<article class="douyin-finding">
    <div class="douyin-finding-main">
      <a href="${esc(item.url || '#')}" data-open-external="${esc(item.url || '')}">${esc(item.title || item.awemeId || '未命名视频')}</a>
      <span>${esc(item.author || '')}${item.score != null ? ` · 匹配度 ${esc(item.score)}` : ''}</span>
    </div>
    <div class="douyin-finding-meta">
      <span class="tag">${esc(item.category || '未分类')}</span>
      <span class="douyin-confidence">${esc(Math.round((Number(item.confidence) || 0) * 100))}%</span>
      ${item.remembered ? '<span class="tag ok">已写记忆</span>' : ''}
      ${item.shared ? '<span class="tag ok">已分享</span>' : ''}
      ${item.commented ? '<span class="tag ok">已评论</span>' : ''}
      ${item.douyinShared ? '<span class="tag ok">抖音卡片</span>' : ''}
    </div>
    ${item.reason ? `<p>${esc(item.reason)}</p>` : ''}
  </article>`).join('')}</div>`;
}

function douyinActivityList(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '<div class="douyin-empty"><b>还没有评论或私信记录</b><span>大肥鱼执行后会自动出现在这里。</span></div>';
  return `<div class="douyin-activity">${list.map((item) => `<div class="douyin-activity-row">
    <div><span class="tag ${item.ok ? 'ok' : 'bad'}">${item.kind === 'dm' ? '私信' : item.kind === 'share' ? '抖音分享' : '评论'}</span><b>${esc(item.kind === 'dm' || item.kind === 'share' ? (item.to || item.toId || '') : (item.awemeId || ''))}</b><small>${esc(fmtTime(item.at))}</small></div>
    <p>${esc(item.text || item.error || '')}</p>
  </div>`).join('')}</div>`;
}

function douyinPage() {
  const s = state.douyin || {};
  const status = s.status || {};
  const config = status.config || {};
  const share = config.share || {};
  const writes = config.writes || {};
  const judgeConfig = config.judge || {};
  const douyinTargets = Array.isArray(share.douyin?.targets) ? share.douyin.targets : [];
  const selectedTargetIds = new Set(douyinTargets.map((item) => item.toId));
  const targetOptions = (Array.isArray(s.contacts) && s.contacts.length ? s.contacts : douyinTargets.map((item) => ({ secUid: item.toId, nickname: item.toNick })))
    .filter((item) => item.secUid)
    .filter((item, index, list) => list.findIndex((other) => other.secUid === item.secUid) === index);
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
            <label class="douyin-switch"><input type="checkbox" id="douyin-share-enabled" ${share.enabled ? 'checked' : ''}/><span><b>主动分享</b><small>只发给 ownerQQ</small></span></label>
            <label class="douyin-switch"><input type="checkbox" id="douyin-schedule-enabled" ${config.schedule?.enabled ? 'checked' : ''}/><span><b>定时运行</b><small>按间隔自动跑</small></span></label>
          </div>
          <div class="douyin-fields two">
            <label class="douyin-field"><span>ownerQQ</span><input class="input" id="douyin-ownerqq" value="${esc(share.ownerQQ || '')}" placeholder="留空读取 qqbridge"/></label>
            <label class="douyin-field"><span>每次候选上限</span><input class="input" id="douyin-max-candidates" type="number" min="1" max="100" value="${esc(config.collector?.maxCandidates ?? 20)}"/></label>
            <label class="douyin-field"><span>每天最多分享</span><input class="input" id="douyin-share-max" type="number" min="0" max="20" value="${esc(share.maxPerDay ?? 1)}"/></label>
            <label class="douyin-field"><span>分享冷却（分钟）</span><input class="input" id="douyin-share-cooldown" type="number" min="0" max="1440" value="${esc(share.cooldownMinutes ?? 60)}"/></label>
            <div class="douyin-wide">
              <div class="douyin-contact-bar">
                <button class="btn" id="douyin-contacts-refresh" type="button" ${s.busy ? 'disabled' : ''}>读取互关好友</button>
                <span>${targetOptions.length ? `${targetOptions.length} 位可选` : '先读取互关好友'}</span>
              </div>
              <div class="douyin-target-list">
                ${targetOptions.length ? targetOptions.map((c) => `<label class="douyin-target"><input type="checkbox" data-douyin-share-target data-id="${esc(c.secUid || '')}" data-nick="${esc(c.nickname || c.remark || '')}" ${selectedTargetIds.has(c.secUid) ? 'checked' : ''}/><span>${esc(c.nickname || c.remark || c.secUid)}</span></label>`).join('') : '<span class="douyin-note">还没有联系人；点上面按钮读取。</span>'}
              </div>
              <div class="douyin-fields two">
                <label class="douyin-field"><span>抖音卡片每天最多/人</span><input class="input" id="douyin-douyin-share-max" type="number" min="0" max="20" value="${esc(share.douyin?.maxPerDay ?? 1)}"/></label>
                <label class="douyin-field"><span>抖音卡片冷却（分钟）</span><input class="input" id="douyin-douyin-share-cooldown" type="number" min="0" max="1440" value="${esc(share.douyin?.cooldownMinutes ?? 120)}"/></label>
              </div>
              <label class="douyin-switch compact"><input type="checkbox" id="douyin-douyin-share-enabled" ${share.douyin?.enabled ? 'checked' : ''}/><span>把视频卡片分享给上面勾选的好友（可多选）</span></label>
            </div>
            <label class="douyin-field"><span>判断方式</span><select class="input" id="douyin-judge-provider"><option value="openai-compatible" ${judgeConfig.provider !== 'local' ? 'selected' : ''}>DeepSeek / OpenAI 兼容</option><option value="local" ${judgeConfig.provider === 'local' ? 'selected' : ''}>本地规则</option></select></label>
            <label class="douyin-field"><span>模型</span><input class="input" id="douyin-judge-model" value="${esc(judgeConfig.model || '')}" placeholder="deepseek-chat"/></label>
          </div>
          <div class="btn-row">
            <button class="btn primary" id="douyin-save-config" type="button" ${s.busy ? 'disabled' : ''}>保存设置</button>
            <span class="douyin-note">自动复用 qqbridge 的 DeepSeek 配置；也可用 DAFIYU_DOUYIN_API_KEY 覆盖。</span>
          </div>
        </section>

        <section class="panel douyin-panel">
          <div class="section-title"><h3>登录</h3><span>Cookie 只在本机</span></div>
          <div class="douyin-account ${status.account?.loggedIn ? 'ok' : 'bad'}">
            <b>${status.account?.loggedIn ? '已登录' : '未登录'}</b>
            <span>${status.account?.loggedIn ? '登录态有效 · Cookie 已加密' : '还没有可用登录态'}</span>
          </div>
          <p class="douyin-note">推荐扫码登录；登录成功后会加密保存 Cookie。也可以粘贴已登录网页的 Cookie。</p>
          <div class="douyin-fields two">
            <label class="douyin-field"><span>主人的抖音昵称</span><input class="input" id="douyin-owner-nick" value="${esc(config.owner?.douyinNick || '')}" placeholder="用于认出主人，例如 雪糕不要糖"/></label>
            <label class="douyin-field"><span>主人的 sec_uid（可选）</span><input class="input" id="douyin-owner-secuid" value="${esc(config.owner?.douyinSecUid || '')}" placeholder="更稳，防止同名"/></label>
          </div>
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
          <div class="section-title"><h3>自主社交</h3><span>大肥鱼自己决定</span></div>
          <p class="douyin-note">大肥鱼会在判断完内容后自己决定是否评论；收到互关好友私信时自己决定是否回复。不会再让你手动填评论和私信。</p>
          <div class="douyin-contact-bar">
            <button class="btn" id="douyin-chat-refresh" type="button" ${s.busy ? 'disabled' : ''}>刷新聊天会话</button>
            <span>${status.socialRunning ? '大肥鱼正在监听私信' : '私信监听未启动'}</span>
          </div>
          ${Array.isArray(s.chatPeople) && s.chatPeople.length ? `<div class="douyin-chat-list">${s.chatPeople.slice(0, 8).map((p) => `<div class="douyin-chat-row"><b>${esc(p.nick || p.sec_uid || '未命名')}</b><span>${esc(p.preview || '')}</span>${Number(p.unread) ? `<em>${esc(p.unread)} 条未读</em>` : ''}</div>`).join('')}</div>` : '<p class="douyin-note">还没有聊天会话。分享卡片或收到私信后，这里会出现。</p>'}
          <div class="douyin-switches">
            <label class="douyin-switch"><input type="checkbox" id="douyin-auto-comment" ${writes.autoComment ? 'checked' : ''}/><span><b>自己评论</b><small>值得的视频，自己写一句发出去</small></span></label>
            <label class="douyin-switch"><input type="checkbox" id="douyin-auto-dm" ${writes.autoDm ? 'checked' : ''}/><span><b>自己回私信</b><small>互关好友发来消息，自己判断回复</small></span></label>
          </div>
          <div class="douyin-fields two">
            <label class="douyin-field"><span>每天最多评论</span><input class="input" id="douyin-comment-max" type="number" min="0" max="50" value="${esc(writes.maxCommentsPerDay ?? 3)}"/></label>
            <label class="douyin-field"><span>每天最多私信</span><input class="input" id="douyin-dm-max" type="number" min="0" max="50" value="${esc(writes.maxDmsPerDay ?? 5)}"/></label>
            <label class="douyin-field"><span>私信检查间隔（秒）</span><input class="input" id="douyin-dm-poll" type="number" min="5" max="300" value="${esc(writes.dmPollSeconds ?? 15)}"/></label>
            <label class="douyin-field"><span>评论时 @ 好友</span><input class="input" id="douyin-mention-nick" list="douyin-contact-options" value="${esc(writes.commentMention?.nick || '')}" placeholder="互关好友昵称，留空不@"/><datalist id="douyin-contact-options">${(s.contacts || []).map((c) => `<option value="${esc(c.nickname || c.remark || '')}"></option>`).join()}</datalist></label>
            <label class="douyin-switch compact"><input type="checkbox" id="douyin-mention-enabled" ${writes.commentMention?.enabled ? 'checked' : ''}/><span>评论时真的 @ 这个好友</span></label>
          </div>
          <p class="douyin-note">启用后每 3 分钟检查一次互关好友私信，每日上限、冷却和记录仍然生效。</p>
        </section>
      </div>

      <div class="douyin-col">
        <section class="panel douyin-panel">
          <div class="section-title"><h3>最近一轮</h3><span>${status.lastSummary ? esc(status.lastSummary.trigger || '') : ''}</span></div>
          ${douyinSummary(status.lastSummary)}
        </section>

        <section class="panel douyin-panel douyin-feed-panel">
          <div class="section-title"><h3>发现</h3><span>${Array.isArray(status.lastSummary?.items) ? `${status.lastSummary.items.length} 条` : ''}</span></div>
          <div class="douyin-tabs">
            <button class="douyin-tab ${s.activityTab !== 'activity' ? 'active' : ''}" id="douyin-tab-findings" type="button">发现</button>
            <button class="douyin-tab ${s.activityTab === 'activity' ? 'active' : ''}" id="douyin-tab-activity" type="button">评论 / 私信记录${s.activityTotal ? ` · ${esc(s.activityTotal)}` : ''}</button>
          </div>
          <div class="douyin-pager">
            ${s.activityTab === 'activity'
              ? `<button class="btn ghost" id="douyin-activity-prev" type="button" ${s.activityPageIndex > 0 ? '' : 'disabled'}>上一页</button><span>第 ${(s.activityPageIndex || 0) + 1} 页 / 共 ${Math.max(1, Math.ceil((s.activityTotal || 0) / 8))} 页</span><button class="btn ghost" id="douyin-activity-next" type="button" ${((s.activityPageIndex || 0) + 1) * 8 < (s.activityTotal || 0) ? '' : 'disabled'}>下一页</button>`
              : `<button class="btn ghost" id="douyin-findings-prev" type="button" ${s.findingsPage > 0 ? '' : 'disabled'}>上一页</button><span>第 ${(s.findingsPage || 0) + 1} 页 / 共 ${Math.max(1, Math.ceil((status.lastSummary?.items?.length || 0) / 5))} 页</span><button class="btn ghost" id="douyin-findings-next" type="button" ${((s.findingsPage || 0) + 1) * 5 < (status.lastSummary?.items?.length || 0) ? '' : 'disabled'}>下一页</button>`}
          </div>
          <div class="douyin-feed-scroll">
            ${s.activityTab === 'activity'
              ? douyinActivityList(s.activityItems)
              : douyinFindings((status.lastSummary?.items || []).slice((s.findingsPage || 0) * 5, (s.findingsPage || 0) * 5 + 5))}
          </div>

        </section>
      </div>
    </div>
  </div>`;
}
