function maskQq(value) {
  const s = String(value || '');
  return /^\d{5,12}$/.test(s) ? `QQ***${s.slice(-4)}` : s;
}

function memoryDate(item) {
  const t = item.happened_at || item.created_at;
  return fmtTime(t);
}

function memoryKindLabel(kind) {
  if (kind === 'fact') return '事实';
  if (kind === 'event') return '事件';
  return kind || '—';
}

function memoryStatusLabel(status) {
  if (status === 'pending') return '待确认';
  if (status === 'applied') return '已采纳';
  if (status === 'rejected') return '已拒绝';
  return status || '—';
}

function memoryQualityLabel(quality) {
  if (quality === 'valid') return '校验通过';
  if (quality === 'invalid') return '校验未通过';
  return quality || '—';
}

function memoryScopeLabel(scope) {
  const text = String(scope || '');
  if (text.startsWith('group:')) return `群聊 ${text.slice(6)}`;
  if (text.startsWith('private:')) return `私聊 ${text.slice(8)}`;
  if (text === 'global') return '全局';
  return text || '—';
}

function memoryTimePrecisionLabel(precision) {
  if (precision === 'exact') return '时间明确';
  if (precision === 'day') return '只到日期';
  if (precision === 'approx') return '大概时间';
  return precision || '—';
}

function memoryPage() {
  const m = state.memory;
  const status = m.status;
  if (m.error) {
    return `<div class="notice danger">记忆读取失败：${esc(m.error)}</div>`;
  }
  if (!status) return '<div class="log-empty" style="padding:30px">正在读取长期记忆…</div>';
  if(status.error || (status.exists===false && m.mode==='prod')){
    return `<div class="notice danger" role="alert">${status.error?'记忆库读取失败，请先核对原库和备份。':'未连接记忆库，请核对当前项目和磁盘路径。'}</div>
      <div class="backup-toolbar"><button type="button" class="btn" id="memory-refresh">重试读取</button>
      <button type="button" class="btn" data-open-page="config">核对路径</button>
      <button type="button" class="btn" data-open-page="backups">查看备份</button>
      ${m.mode==='test'?'<button class="btn" data-memory-mode="prod" type="button">返回真实记忆</button>':''}</div>`;
  }
  const counts = status.counts || {};
  const modeTest = m.mode === 'test';
  const rows = m.list?.rows || [];
  const sourceLabel = modeTest ? '练习副本' : '真实记忆（只读）';
  const testExists = status.testDbExists;
  const reviewDisabled = !(modeTest || (m.mode === 'prod' && m.reviewUnlocked)) || !m.selected;
  const table = rows.map((item) => {
    const id = Number(item.id);
    const recordKind = item.type === 'fact' || item.type === 'event' ? item.type : (item.kind || item.type);
    const kind = recordKind;
    const subject = item.subject_name || maskQq(item.subject_qq) || '—';
    const title = item.summary || item.value || item.attr || '（无标题）';
    const detail = item.detail ? ` · ${String(item.detail).slice(0, 60)}` : '';
    const date = memoryDate(item);
    const confidence = Number(item.confidence);
    const tags = [
      item.scope ? `<span class="meta-pill">${esc(memoryScopeLabel(item.scope))}</span>` : '',
      item.visibility ? `<span class="meta-pill">${esc(item.visibility === 'public' ? '群内可见' : item.visibility === 'private' ? '仅自己可见' : item.visibility)}</span>` : '',
      item.time_precision ? `<span class="meta-pill">${esc(memoryTimePrecisionLabel(item.time_precision))}</span>` : '',
      item.status ? `<span class="meta-pill">${esc(memoryStatusLabel(item.status))}</span>` : '',
      item.quality ? `<span class="meta-pill">${esc(memoryQualityLabel(item.quality))}</span>` : '',
      item.deleted ? '<span class="tag bad">已删除</span>' : '',
      item.lifecycle_state ? `<span class="meta-pill">${item.lifecycle_state === 'archived' ? '已归档' : item.lifecycle_state === 'dormant' ? '休眠' : '活跃'}</span>` : ''
    ].filter(Boolean).join(' ');
    return `<tr class="memory-row ${Number(m.selected) === id ? 'is-selected' : ''}" data-memory-id="${id}" data-memory-kind="${esc(recordKind)}">
      <td><span class="tag">${esc(memoryKindLabel(kind))}</span></td>
      <td><b>${esc(title)}</b><span class="memory-detail">${esc(detail)}</span></td>
      <td>${esc(subject)}</td>
      <td>${esc(date)}</td>
      <td>${Number.isFinite(confidence) ? confidence.toFixed(2) : '—'}</td>
      <td>${tags}</td>
    </tr>`;
  }).join('');

  const selected = m.detail?.candidate || null;
  const evidence = m.detail?.evidence || [];
  const detailHtml = !selected ? '<div class="log-empty" style="padding:20px">选择一条记忆查看来源与证据</div>' : `
    <div class="memory-detail-head">
      <span class="tag">${esc(memoryKindLabel(selected.type === 'fact' || selected.type === 'event' ? selected.type : selected.kind))}</span>
      <b>${esc(selected.summary || selected.value || selected.attr || `候选 #${selected.id}`)}</b>
      <span class="meta-pill">${esc(memoryStatusLabel(selected.status))}</span>
    </div>
    <div class="kv-grid">
      <div class="kv"><span>涉及谁</span><b>${esc(selected.subject_name || maskQq(selected.subject_qq) || '—')}</b></div>
      <div class="kv"><span>可信度</span><b>${esc(selected.confidence ?? '—')}</b></div>
      <div class="kv"><span>生效范围</span><b>${esc(memoryScopeLabel(selected.scope))}</b></div>
      <div class="kv"><span>可见范围</span><b>${esc(selected.visibility || '—')}</b></div>
      <div class="kv"><span>发生时间</span><b>${esc(selected.happened_at ? fmtTime(selected.happened_at) : '—')}</b></div>
      <div class="kv"><span>时间准确度</span><b>${esc(memoryTimePrecisionLabel(selected.time_precision))}</b></div>
      <div class="kv"><span>质量检查</span><b>${esc(memoryQualityLabel(selected.quality))}</b></div>
      <div class="kv"><span>记忆状态</span><b>${selected.lifecycle_state === 'archived' ? '已归档（仍可检索）' : selected.lifecycle_state === 'dormant' ? '休眠' : '活跃'}</b></div>
      <div class="kv"><span>活跃度</span><b>${selected.activation == null ? '—' : Number(selected.activation).toFixed(2)}</b></div>
      <div class="kv"><span>重要度</span><b>${selected.importance == null ? '—' : Number(selected.importance).toFixed(2)}</b></div>
      <div class="kv"><span>不采纳原因</span><b>${esc(selected.reason || '—')}</b></div>
      <div class="kv"><span>提取追踪</span><b>${esc(selected.trace_id || selected.batch_key || '—')}</b></div>
    </div>
    ${selected.detail ? `<p class="service-detail">${esc(selected.detail)}</p>` : ''}
    ${m.detail?.source ? `<p class="service-detail">来源：${esc(m.detail.source.type || '—')} · ${esc(m.detail.source.conv || '—')} · ${esc(m.detail.source.key || '—')}</p>` : ''}
    ${(selected.type === 'fact' || selected.type === 'event') ? `
      <div class="flow-actions" style="margin-top:12px">
        ${selected.deleted
          ? `<button class="btn primary" data-confirmed-restore="${selected.id}" data-confirmed-type="${selected.type}" type="button">恢复这条${memoryKindLabel(selected.type)}</button>`
          : m.reviewUnlocked
            ? `<button class="btn" data-confirmed-edit="${selected.id}" data-confirmed-type="${selected.type}" type="button">编辑</button>
               <button class="btn danger" data-confirmed-delete="${selected.id}" data-confirmed-type="${selected.type}" type="button">删除</button>`
            : '<span class="meta-pill">解锁生产审核后可编辑 / 删除</span>'}
      </div>` : ''}
    ${m.changeAudit?.length ? `<div class="section-title" style="margin-top:16px"><h3>修改记录</h3><span>手动编辑与软删除</span></div><div class="memory-audit">${m.changeAudit.slice(0, 8).map((a) => `<div class="memory-evidence"><span class="meta-pill">${esc(a.action)}</span><span class="meta-pill">${esc(a.actor || '—')}</span><span class="meta-pill">${fmtTime(a.at)}</span><p>${esc(a.reason || '—')}</p></div>`).join('')}</div>` : ''}
    ${m.audit?.length ? `<div class="section-title" style="margin-top:14px"><h3>审核记录</h3><span>本地审计，不保存聊天原文</span></div><div class="memory-audit">${m.audit.map((a) => `<div class="memory-evidence"><span class="meta-pill">${esc(a.action)}</span><span class="meta-pill">${esc(a.actor || '—')}</span><span class="meta-pill">${fmtTime(a.at)}</span><span class="meta-pill">${esc(a.trace_id || '—')}</span><p>${esc(a.status_before || '—')} → ${esc(a.status_after || '—')}${a.reason ? ` · ${esc(a.reason)}` : ''}${a.source_trace ? ` · 来源 ${esc(a.source_trace)}` : ''}</p></div>`).join('')}</div>` : ''}
    <div class="section-title" style="margin-top:14px"><h3>来源消息</h3><span>${evidence.length ? `${evidence.length} 条 · 仅在本机显示` : '仅在本机显示，不导出'}</span></div>
    <div class="memory-source-scroll">
      ${evidence.length ? evidence.map((msg) => `
        <div class="memory-evidence">
          <span class="meta-pill">${msg.is_self ? '大肥鱼' : msg.is_owner ? '你' : '其他人'}</span>
          <span class="meta-pill">${esc(msg.sender_name || maskQq(msg.sender_qq) || '—')}</span>
          <span class="meta-pill">${fmtTime(msg.sent_at)}</span>
          <p>${esc(msg.text || msg.media_note || '（无文本）')}</p>
        </div>`).join('') : '<div class="log-empty" style="padding:12px">这条记忆找不到原始消息（可能来自旧数据或已清理的消息）</div>'}
    </div>
    ${reviewDisabled ? '<div class="notice" style="margin-top:14px">真实记忆只能看；要审核请先解锁生产审核，或切换到「练习副本」。</div>' : `<div class="flow-actions" style="margin-top:14px">
      ${selected.status === 'pending' ? `<button class="btn primary" data-memory-review="apply" data-memory-id="${selected.id}" type="button">${modeTest ? '确认并写入练习副本' : '批准写入生产记忆'}</button>
      ${modeTest ? '' : `<button class="btn" data-memory-edit="${selected.id}" type="button">编辑</button>`}
      <button class="btn danger" data-memory-review="reject" data-memory-id="${selected.id}" type="button">拒绝</button>` : ''}
      ${selected.status === 'applied' && selected.applied_ref_type ? `<button class="btn danger" data-memory-review="undo" data-memory-id="${selected.id}" type="button">撤销这次写入</button>` : ''}
      ${selected.status === 'rejected' ? '<span class="meta-pill">已拒绝，可重新打开候选后编辑</span>' : ''}
    </div>`}
  `;

  return `
    <div class="notice">${modeTest ? '你正在看「练习副本」：这里的批准/拒绝只影响练习数据，不会改动真实记忆。' : m.reviewUnlocked ? '生产审核已解锁：批准/编辑/拒绝/撤销都会写入本地审计日志；observeOnly 仍保持。' : '你正在看真实记忆：默认只读。需要审核时请显式解锁生产审核。'}</div>
    <p class="service-detail" style="margin:8px 0 0">这里不是聊天记录，而是大肥鱼对人和事形成的长期印象。AI 先把它觉得值得记的内容放进「待确认」，确认后才会成为正式事实或事件。</p>
    <div class="memory-toolbar" style="margin-top:12px">
      <div class="segmented">
        <button class="btn ${m.mode === 'prod' ? 'primary' : ''}" data-memory-mode="prod" type="button">真实记忆（只读）</button>
        <button class="btn ${m.mode === 'test' ? 'primary' : ''}" data-memory-mode="test" type="button">练习副本</button>
      </div>
      <span class="meta-pill">${sourceLabel}</span>
      ${modeTest && !testExists ? '<button class="btn" id="memory-init-test" type="button">创建练习副本</button>' : ''}
      ${m.mode === 'prod' && !m.reviewUnlocked ? '<button class="btn danger" id="memory-unlock" type="button">解锁生产审核</button>' : ''}
      ${m.mode === 'prod' && m.reviewUnlocked ? '<span class="meta-pill">生产审核已解锁</span>' : ''}
      <button class="btn" id="memory-refresh" type="button">刷新</button>
    </div>
    <div class="grid grid-4 memory-stats">
      <section class="card stat"><span>观察模式</span><b class="${status.observeOnly ? 'warn' : 'ok'}">${status.observeOnly ? '开启' : '关闭'}</b><small>${status.observeOnly ? '只生成候选，不自动写入' : '会自动写入正式记忆'} · 检索${status.retrieval ? '已开启' : '关闭'}</small></section>
      <section class="card stat"><span>已确认事实 / 已记录事件</span><b>${counts.facts} / ${counts.events}</b><small>已生效事实 / 已记录事件</small></section>
      <section class="card stat"><span>待你确认</span><b class="${counts.pending ? 'warn' : ''}">${counts.pending}</b><small>其中已采纳 ${counts.applied} 条</small></section>
      <section class="card stat"><span>数据库自检</span><b class="${status.integrity === 'ok' ? 'ok' : 'warn'}">${status.integrity === 'ok' ? '正常' : '需检查'}</b><small>数据库 ${fmtSize(status.file.size)} + 写日志 ${fmtSize(status.wal.size)}</small></section>
    </div>
    ${status.extraction ? `<section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>消息提取</h3><span>共 ${Number(counts.messages)} 条消息</span></div>
      <div class="actions"><span class="meta-pill">已处理 ${Number(status.extraction.done)}</span>
        <span class="meta-pill">待提取 ${Number(status.extraction.pending)}</span>
        <span class="meta-pill ${status.extraction.failed ? 'warn' : ''}">提取失败 ${Number(status.extraction.failed)}</span></div>
      ${status.extraction.failed ? '<p class="service-detail">原消息仍在库中。排查下方的失败原因后，可以按批次重新提取。</p>' : ''}
    </section>` : ''}
    ${m.dead && m.dead.length ? `<section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>提取失败的批次</h3><span>${m.dead.length} 个失败批次</span></div>
      <p class="service-detail">重试会将本批次的消息重新排队，沿用现有模型和审核设置。</p>
      <div class="memory-table-wrap"><table class="table memory-table">
        <thead><tr><th>批次</th><th>会话</th><th>消息数</th><th>尝试</th><th>错误</th><th>操作</th></tr></thead>
        <tbody>${m.dead.map((row) => `<tr>
          <td><code>${esc(String(row.batch_key).slice(0, 14))}</code></td>
          <td>${esc(memoryScopeLabel(row.conv_key))}</td>
          <td>${Number(row.messageCount) || 0}</td>
          <td>${Number(row.attempts) || 0}</td>
          <td title="${esc(row.error || '')}">${esc(row.hint || String(row.error || "—").slice(0, 50))}</td>
          <td><button class="btn" data-memory-dead-retry="${esc(row.batch_key)}" type="button">重试</button></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </section>` : ''}
    <section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>审核状态总览</h3><span>事实、人格与候选分开显示</span></div>
      <div class="grid grid-4 memory-stats">
        <div class="stat"><span>正式记忆</span><b>${counts.facts} 事实 / ${counts.events} 事件</b><small>已进入 facts/events</small></div>
        <div class="stat"><span>待审记忆候选</span><b class="${counts.pending ? 'warn' : ''}">${counts.pending}</b><small>observeOnly=${status.observeOnly ? '开启' : '关闭'}</small></div>
        <div class="stat stat-clickable" data-memory-growth="1" role="button" tabindex="0" title="查看人格成长详情"><span>人格成长</span><b>${status.growth?.activeTraits || 0} 生效 / ${status.growth?.candidateTraits || 0} 候选</b><small>另有 ${status.growth?.pendingCandidates || 0} 条成长候选待审</small></div>
        <div class="stat"><span>自动表达调整</span><b class="${status.growth?.autoApplyExpression ? 'warn' : 'ok'}">${status.growth?.autoApplyExpression ? '允许小步自动' : '仅候选'}</b><small>与事实提取 observeOnly 是两个独立开关</small></div>
      </div>
    </section>
    <section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>自动审核设置</h3><span>修改后重启 qqbridge 生效</span></div>
      ${(() => {
        const a = m.autoReview || { enabled: false, minConfidence: 0.55, maxPerDay: 0, kinds: ['fact', 'event'] };
        const kinds = Array.isArray(a.kinds) ? a.kinds : [];
        return `
          <div class="auto-review-bar">
            <div class="auto-review-bar-copy">
              <div class="auto-review-title-line">
                <b>自动审核</b>
                <span class="auto-review-state ${a.enabled ? 'on' : 'off'}">${a.enabled ? '已开启' : '已关闭'}</span>
              </div>
              <small>${a.enabled ? '符合条件的候选会自动采纳，其余继续待确认。' : '关闭后所有候选都进入待确认。'}</small>
            </div>
            <label class="auto-review-switch" aria-label="开启自动审核">
              <input id="auto-review-enabled" type="checkbox" ${a.enabled ? 'checked' : ''}>
              <span class="auto-review-switch-track"><span></span></span>
            </label>
          </div>
          <div class="auto-review-grid2">
            <label class="auto-card">
              <span class="auto-card-label">可信度阈值</span>
              <div class="auto-input-wrap">
                <input id="auto-review-min-confidence" type="number" min="0.05" max="1" step="0.05" value="${esc(a.minConfidence)}">
                <span>0.05 ~ 1</span>
              </div>
              <small>越高越保守，当前 ${esc(a.minConfidence)}</small>
            </label>
            <label class="auto-card">
              <span class="auto-card-label">每日上限</span>
              <div class="auto-input-wrap">
                <input id="auto-review-max-per-day" type="number" min="0" step="1" value="${esc(a.maxPerDay)}">
                <span>条 / 天</span>
              </div>
              <small>0 表示不限制数量</small>
            </label>
            <div class="auto-card">
              <span class="auto-card-label">审核类型</span>
              <div class="auto-kind-list">
                <label class="auto-kind"><input id="auto-review-fact" type="checkbox" ${kinds.includes('fact') ? 'checked' : ''}> <span>事实</span><small>偏好、计划、关系</small></label>
                <label class="auto-kind"><input id="auto-review-event" type="checkbox" ${kinds.includes('event') ? 'checked' : ''}> <span>事件</span><small>当天发生的事</small></label>
              </div>
            </div>
          </div>
          <div class="auto-review-footer">
            <button class="btn primary" id="auto-review-save" type="button">保存设置</button>
            <span class="backup-hint">只自动采纳质量通过、来源存在、超过阈值的候选；敏感内容仍人工。</span>
          </div>`;


      })()}
    </section>
    <div class="notice" style="margin-top:12px">数据库位置：${esc(status.dbPath)} ${status.error ? ` · 读取错误：${esc(status.error)}` : ''}</div>
    <section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>查找记忆</h3><span>当前查看：${sourceLabel}</span></div>
      <div class="memory-filters">
        <div class="segmented">
          ${['candidates', 'events', 'facts'].map((t) => `<button class="btn ${m.type === t ? 'primary' : ''}" data-memory-type="${t}"  type="button">${t === 'candidates' ? '待确认候选' : t === 'events' ? '已记录事件' : '已确认事实'}</button>`).join('')}
        </div>
        <input id="memory-search" class="input" placeholder="搜索内容、人物或关键词" value="${esc(m.q)}" />
        <input id="memory-from" class="input" type="date" value="${esc(m.dateFrom)}" title="起始日期" />
        <input id="memory-to" class="input" type="date" value="${esc(m.dateTo)}" title="结束日期" />
        ${m.type === 'candidates' ? `<select id="memory-status" class="input">
          <option value="pending" ${m.statusFilter === 'pending' ? 'selected' : ''}>待确认</option>
          <option value="applied" ${m.statusFilter === 'applied' ? 'selected' : ''}>已采纳</option>
          <option value="rejected" ${m.statusFilter === 'rejected' ? 'selected' : ''}>已拒绝</option>
        </select>` : ''}
        <button class="btn primary" id="memory-apply-filters" type="button">筛选</button>
        <button class="btn" id="memory-insights" type="button">记忆体检与整理</button>
          <button class="btn" id="memory-reset-filters" type="button">重置</button>
        <button class="btn" id="memory-show-deleted" type="button">${m.showDeleted ? '隐藏已删除' : '显示已删除'}</button>
        <button class="btn" id="memory-add-fact" type="button">新增事实</button>
        <button class="btn" id="memory-add-event" type="button">新增事件</button>
        <button class="btn" id="memory-maibot-import" data-guide-target="maibot-import" type="button">导入 MaiBot 记忆</button>
        <button class="btn" id="memory-qqbridge-import" type="button">导入旧 qqbridge 记忆库</button>
      </div>
      <div class="memory-result-meta">共 ${m.list?.total ?? 0} 条，显示 ${rows.length} 条
        ${m.type === 'candidates' ? `<select id="memory-sort" class="input" style="max-width:160px;display:inline-block"><option value="newest" ${m.sort === 'newest' ? 'selected' : ''}>最新优先</option><option value="oldest" ${m.sort === 'oldest' ? 'selected' : ''}>最早优先</option><option value="confidence" ${m.sort === 'confidence' ? 'selected' : ''}>可信度优先</option><option value="happened" ${m.sort === 'happened' ? 'selected' : ''}>发生时间优先</option></select>` : ''}
        <button class="btn" id="memory-prev" type="button" ${m.page <= 1 ? 'disabled' : ''}>上一页</button>
        <span class="meta-pill">第 ${m.page} 页</span>
        <button class="btn" id="memory-next" type="button" ${(m.page * m.pageSize) >= (m.list?.total ?? 0) ? 'disabled' : ''}>下一页</button>
      </div>
      <div class="memory-table-wrap" data-guide-target="memory-list">
        <table class="table memory-table">
          <thead><tr><th>会变成</th><th>内容</th><th>涉及谁</th><th>时间</th><th>可信度</th><th>范围 / 状态</th></tr></thead>
          <tbody>${table || '<tr><td colspan="6" class="log-empty">没有匹配记录</td></tr>'}</tbody>
        </table>
      </div>
    </section>
    <section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>这条记忆的详情</h3><span>${modeTest ? '可在练习副本中操作' : '真实记忆只读'}</span></div>
      ${detailHtml}
    </section>`;
}

async function openMemoryInsights() {
  const m=state.memory, mode=m.mode, repo=state.settings?.repoRoot;
  let data;
  try { data=await api.memoryList({mode,type:'insights'}); }
  catch(e){return toast('记忆体检失败 '+e.message)}
  if (!data?.healthy || mode!==m.mode || repo!==state.settings?.repoRoot) return toast('无法确认当前数据库，请刷新');
  normalizeMemoryReviewSession();
  const unlocked=mode==='prod' && m.reviewUnlocked && !m.reviewBusy;
  const labels={duplicate:'内容重复',similar:'内容相近',single:'单值变更',preference:'偏好变化'};
  const source=(type,r)=>`<button type="button" class="btn ghost" data-source-id="${Number(r.id)}" data-source-type="${type}">查看依据</button><small data-evidence></small>`;
  const fact=r=>`#${Number(r.id)} · ${esc(maskQq(r.subject_qq))} · ${esc(r.attr)}  ${esc(r.value)} <small>来源消息 ${esc(r.source_msg_id||'未知')} · ${esc(memoryDate(r))}</small> ${source("fact",r)}`;
  const rows=data.pairs.map(({kind,newer,older})=>`<div class="growth-row"><div><b>${labels[kind]}</b>
    <p>新 ${fact(newer)}</p><p>旧 ${fact(older)}</p></div>
    ${unlocked?`<button class="btn" data-retire="${Number(older.id)}">隐藏旧条目</button>`:''}</div>`);
  const root=$('modal-root');
  root.innerHTML=`<div class="modal-mask"><div class="modal growth-modal" role="dialog" aria-modal="true">
    <h3>记忆体检 · ${mode==='prod'?'生产库':'测试库'}</h3>
    <p>快速完整性检查通过 · 检查了 ${data.scanned||0} 条短事实 · ${rows.length} 对建议${data.partial?'（部分结果）':''}。相似项仅供核对，不自动合并。</p>
    ${data.unsupported.length?`<p>以下数据表缺失或结构不兼容，已跳过 ${esc(data.unsupported.join('、'))}</p>`:''}
    <div class="growth-list">${rows.join('')||'未发现需核对的条目'}</div>
    <h3>重要事件</h3><div class="growth-list">${data.events.map(e=>`<p>#${Number(e.id)} · ${esc(memoryDate(e))} · ${esc(e.summary)} ${source("event",e)}</p>`).join('')||'暂无'}</div>
    <h3>最近待审候选 · 最多 60 条</h3>
    <div class="growth-list">${data.pending.map(r=>`<label class="growth-row"><input type="checkbox" value="${Number(r.id)}" ${unlocked?'':'disabled'}> #${Number(r.id)} · ${esc(maskQq(r.subject_qq))} ${esc(r.attr||r.kind)} ${esc(r.value||r.summary||'')}</label>`).join('')||'暂无'}</div>
    <div class="modal-actions">${unlocked?'<button class="btn" data-batch="reject">拒绝所选</button><button class="btn" data-batch="apply">批准所选</button>':'修改前请先解锁生产审核'}
    <button class="btn" data-close>关闭</button></div></div></div>`;
  root.querySelector('.modal-mask').onclick=async e=>{
    if(e.target.matches('[data-close],.modal-mask')){root.innerHTML='';return}
    if(e.target.dataset.sourceId){
      const trigger=e.target, panel=trigger.nextElementSibling;
      if(mode!==m.mode || repo!==state.settings?.repoRoot)return;
      if(panel.textContent){panel.textContent='';return}
      trigger.disabled=true;
      try{
        const data=await api.memorySource({mode,id:Number(trigger.dataset.sourceId),type:trigger.dataset.sourceType});
        if(repo!==state.settings?.repoRoot||mode!==m.mode)return;
        panel.textContent=(data?.evidence||[]).slice(0,6).map(msg=>
          [fmtTime(msg.sent_at),maskQq(msg.sender_qq),String(msg.text||msg.media_note||'').slice(0,200)].join(' ')
        ).join(' / ')||'未找到可核对的原始消息';
      }catch{panel.textContent='原始消息读取失败'}finally{trigger.disabled=false}
      return;
    }
    if(!unlocked || m.reviewBusy || normalizeMemoryReviewSession() || mode!==m.mode || repo!==state.settings?.repoRoot) return;
    if(e.target.dataset.retire) return askConfirmedDelete('fact',Number(e.target.dataset.retire));
    const action=e.target.dataset.batch;
    if(!['apply','reject'].includes(action))return;
    const ids=[...root.querySelectorAll('input:checked')].map(el=>Number(el.value));
    if(!ids.length)return toast('请先选择候选');
    const token=m.reviewToken;
    showModal({title:`确认${action==='apply'?'批准':'拒绝'} ${ids.length} 条候选？`,
      body:'按顺序逐条审核并记录审计，遇错停止，已完成的操作保留。候选编号 '+ids.join('、'),danger:true,
      onConfirm:async()=>{
        if(m.reviewBusy)return;
        m.reviewBusy=true;
        let done=0;
        try{
          for(const id of ids){
            if(!m.reviewUnlocked||normalizeMemoryReviewSession()||token!==m.reviewToken||mode!==m.mode||repo!==state.settings?.repoRoot)throw Error('项目或审核授权已变化');
            await api.memoryReview({mode,id,action,token,edit:null,requestId:Date.now()+'-'+id+'-'+Math.random().toString(16).slice(2),reason:'desktop batch '+action});
            done++;
          }
          toast('已处理 '+done+' 条候选');
        }catch(e){toast(`完成 ${done}/${ids.length}，已暂停。${e.message}`)}
        finally{m.reviewBusy=false;m.selected=null;await refreshMemory()}
      }});
  };
}
