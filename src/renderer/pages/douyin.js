'use strict';

function douyinStatusText(value) {
  if (value === true) return '是';
  if (value === false) return '否';
  return value == null ? '—' : String(value);
}

function douyinSummary(summary) {
  if (!summary || typeof summary !== 'object') return '<p class="embed-hint">还没有运行记录。</p>';
  const skipped = summary.skipped && Object.keys(summary.skipped).length
    ? Object.entries(summary.skipped).map(([key, value]) => `${esc(key)} ${esc(value)}`).join(' · ')
    : '无';
  return `<div class="kv-grid">
    <div class="kv"><span>采集</span><b>${esc(summary.collected ?? 0)}</b></div>
    <div class="kv"><span>保留</span><b>${esc(summary.kept ?? 0)}</b></div>
    <div class="kv"><span>判断</span><b>${esc(summary.judged ?? 0)}</b></div>
    <div class="kv"><span>值得</span><b>${esc(summary.worth ?? 0)}</b></div>
    <div class="kv"><span>记忆候选</span><b>${esc(summary.remembered ?? 0)}</b></div>
    <div class="kv"><span>已分享</span><b>${esc(summary.shared ?? 0)}</b></div>
  </div>
  <p class="embed-hint">跳过：${skipped}</p>
  ${Array.isArray(summary.errors) && summary.errors.length ? `<div class="notice danger">${summary.errors.map(esc).join('<br>')}</div>` : ''}`;
}

function douyinPage() {
  const s = state.douyin || {};
  const status = s.status || {};
  const config = status.config || {};
  const share = config.share || {};
  const dirty = Boolean(s.dirty);
  return `<div class="page-stack douyin-page">
    <section class="panel">
      <div class="section-title"><h3>抖音 worker</h3><span>${status.running ? '运行中' : '待机'}</span></div>
      <p class="embed-hint">管理器原生运行，不依赖 DSH 插件。默认 dry-run；评论和私信需要确认。</p>
      ${s.error ? `<div class="notice danger">${esc(s.error)}</div>` : ''}
      <div class="kv-grid">
        <div class="kv"><span>脚本目录</span><b>${esc(status.root || '未找到')}</b></div>
        <div class="kv"><span>Cookie</span><b>${status.cookieSaved ? '已加密保存' : '未登录'}</b></div>
        <div class="kv"><span>dry-run</span><b>${douyinStatusText(config.dryRun)}</b></div>
        <div class="kv"><span>启用</span><b>${douyinStatusText(config.enabled)}</b></div>
        <div class="kv"><span>上次运行</span><b>${status.lastRunAt ? esc(fmtTime(status.lastRunAt)) : '—'}</b></div>
      </div>
      ${status.lastError ? `<div class="notice danger">${esc(status.lastError)}</div>` : ''}
      <div class="btn-row">
        <button class="btn" id="douyin-refresh" type="button" ${s.busy ? 'disabled' : ''}>刷新</button>
        <button class="btn primary" id="douyin-run" type="button" ${s.busy ? 'disabled' : ''}>${s.busy ? '运行中…' : '现在跑一轮'}</button>
        <button class="btn" id="douyin-save-config" type="button" ${s.busy ? 'disabled' : ''}>保存设置</button>
      </div>
    </section>

    <section class="panel">
      <div class="section-title"><h3>登录</h3><span>Cookie 只用本机</span></div>
      <p class="embed-hint">从已登录的抖音网页复制 Cookie 请求头。保存后由系统加密，不会显示回来。</p>
      <textarea class="input" id="douyin-cookie" rows="4" placeholder="粘贴抖音 Cookie（不会回显）"></textarea>
      <div class="btn-row">
        <button class="btn primary" id="douyin-login-start" type="button" ${s.busy ? 'disabled' : ''}>打开扫码登录</button>
        <button class="btn" id="douyin-login-check" type="button" ${s.busy ? 'disabled' : ''}>我扫完了</button>
        <button class="btn" id="douyin-login-close" type="button" ${s.busy ? 'disabled' : ''}>关闭登录浏览器</button>
      </div>
      <div class="btn-row">
        <button class="btn primary" id="douyin-save-cookie" type="button" ${s.busy ? 'disabled' : ''}>加密保存 Cookie</button>
        <button class="btn" id="douyin-clear-cookie" type="button" ${s.busy ? 'disabled' : ''}>清除 Cookie</button>
      </div>
    </section>

    <section class="panel">
      <div class="section-title"><h3>运行设置</h3><span>${dirty ? '有未保存修改' : '已同步'}</span></div>
      <div class="kv-grid">
        <label class="check-row"><input type="checkbox" id="douyin-enabled" ${config.enabled ? 'checked' : ''}/><span>启用抖音 worker</span></label>
        <label class="check-row"><input type="checkbox" id="douyin-dry-run" ${config.dryRun !== false ? 'checked' : ''}/><span>dry-run（不写记忆/不分享）</span></label>
        <label class="check-row"><input type="checkbox" id="douyin-share-enabled" ${share.enabled ? 'checked' : ''}/><span>主动分享给 ownerQQ</span></label>
        <label class="check-row"><input type="checkbox" id="douyin-schedule-enabled" ${config.schedule?.enabled ? 'checked' : ''}/><span>定时运行</span></label>
      </div>
      <div class="kv-grid">
        <div class="kv"><span>ownerQQ</span><input class="input" id="douyin-ownerqq" value="${esc(share.ownerQQ || '')}" placeholder="留空则读取 qqbridge ownerQQ"/></div>
        <div class="kv"><span>每天最多分享</span><input class="input" id="douyin-share-max" type="number" min="0" max="20" value="${esc(share.maxPerDay ?? 1)}"/></div>
        <div class="kv"><span>分享冷却（分钟）</span><input class="input" id="douyin-share-cooldown" type="number" min="0" max="1440" value="${esc(share.cooldownMinutes ?? 60)}"/></div>
        <div class="kv"><span>每次候选上限</span><input class="input" id="douyin-max-candidates" type="number" min="1" max="100" value="${esc(config.collector?.maxCandidates ?? 20)}"/></div>
      </div>
      <div class="kv-grid">
        <div class="kv"><span>判断方式</span><select class="input" id="douyin-judge-provider"><option value="mock" ${config.judge?.provider !== 'openai-compatible' ? 'selected' : ''}>mock（不调模型）</option><option value="openai-compatible" ${config.judge?.provider === 'openai-compatible' ? 'selected' : ''}>OpenAI 兼容</option></select></div>
        <div class="kv"><span>模型</span><input class="input" id="douyin-judge-model" value="${esc(config.judge?.model || '')}" placeholder="deepseek-chat"/></div>
      </div>
      <p class="embed-hint">真实判断需要在启动管理器时设置 DAFIYU_DOUYIN_API_KEY；密钥不会写入配置。</p>
      <div class="kv-grid">
        <label class="check-row"><input type="checkbox" id="douyin-comments" ${config.writes?.comments ? 'checked' : ''}/><span>允许评论（仍需 confirm）</span></label>
        <label class="check-row"><input type="checkbox" id="douyin-dm" ${config.writes?.dm ? 'checked' : ''}/><span>允许私信（仍需 confirm）</span></label>
      </div>
    </section>

    <section class="panel">
      <div class="section-title"><h3>评论 / 私信</h3><span>默认关闭，必须确认</span></div>
      <p class="embed-hint">需要先用 Chrome 登录抖音网页。评论是在你的账号下公开发布；私信会直接发给对方。</p>
      <div class="kv-grid">
        <div class="kv"><span>视频 ID</span><input class="input" id="douyin-comment-aweme" placeholder="aweme_id"/></div>
        <div class="kv"><span>评论内容</span><input class="input" id="douyin-comment-text" placeholder="想说什么"/></div>
      </div>
      <div class="btn-row">
        <label class="check-row"><input type="checkbox" id="douyin-comment-confirm"/><span>我确认发布评论</span></label>
        <button class="btn" id="douyin-comment-send" type="button" ${s.busy ? 'disabled' : ''}>发评论</button>
      </div>
      <div class="kv-grid">
        <div class="kv"><span>私信对象 ID</span><input class="input" id="douyin-dm-id" placeholder="sec_uid 或留空"/></div>
        <div class="kv"><span>私信对象昵称</span><input class="input" id="douyin-dm-to" placeholder="昵称"/></div>
        <div class="kv"><span>私信内容</span><input class="input" id="douyin-dm-text" placeholder="想说什么"/></div>
      </div>
      <div class="btn-row">
        <label class="check-row"><input type="checkbox" id="douyin-dm-confirm"/><span>我确认发送私信</span></label>
        <button class="btn" id="douyin-dm-send" type="button" ${s.busy ? 'disabled' : ''}>发私信</button>
      </div>
    </section>

    <section class="panel">
      <div class="section-title"><h3>最近一轮</h3><span>${status.lastSummary ? esc(status.lastSummary.trigger || '') : ''}</span></div>
      ${douyinSummary(status.lastSummary)}
      ${Array.isArray(status.lastSummary?.items) && status.lastSummary.items.length ? `<div class="table-wrap"><table><thead><tr><th>视频</th><th>判断</th><th>记忆</th><th>分享</th></tr></thead><tbody>${status.lastSummary.items.map((item) => `<tr><td><a href="${esc(item.url || '#')}" data-open-external="${esc(item.url || '')}">${esc(item.title || item.awemeId || '未命名')}</a><span class="memory-detail">${esc(item.author || '')}</span></td><td><span class="tag">${esc(item.category || '—')}</span><span class="memory-detail">${esc(Math.round((Number(item.confidence) || 0) * 100))}% · ${esc(item.reason || '')}</span></td><td>${item.remembered ? '已写候选' : '—'}</td><td>${item.shared ? '已分享' : '—'}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </section>
  </div>`;
}
