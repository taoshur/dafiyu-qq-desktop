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
  if (status === 'pending') return '观察中';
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
  const sourceLabel = modeTest ? '练习副本' : '真实记忆';
  const testExists = status.testDbExists;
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
    return `<button type="button" class="memory-record ${Number(m.selected)===id?'is-selected':''}" aria-pressed="${Number(m.selected)===id}" data-memory-id="${id}" data-memory-kind="${esc(recordKind)}">
       <span class="record-who"><strong>${esc(subject)}</strong><span>${esc(memoryKindLabel(kind))}</span><time>${esc(date)}</time></span>
       <b>${esc(title)}</b>${detail?`<span class="record-summary">${esc(detail.slice(3))}</span>`:''}
       <span class="record-labels">${tags}${Number.isFinite(confidence)?`<span>可信度 ${confidence.toFixed(2)}</span>`:''}</span>
     </button>`;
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
            : '<span class="meta-pill">解锁编辑后可编辑 / 删除</span>'}
      </div>` : ''}
    ${m.changeAudit?.length ? `<div class="section-title" style="margin-top:16px"><h3>修改记录</h3><span>手动编辑与软删除</span></div><div class="memory-audit">${m.changeAudit.slice(0, 8).map((a) => `<div class="memory-evidence"><span class="meta-pill">${esc(a.action)}</span><span class="meta-pill">${esc(a.actor || '—')}</span><span class="meta-pill">${fmtTime(a.at)}</span><p>${esc(a.reason || '—')}</p></div>`).join('')}</div>` : ''}
    ${m.audit?.length ? `<div class="section-title" style="margin-top:14px"><h3>历史记录</h3><span>本地审计，不保存聊天原文</span></div><div class="memory-audit">${m.audit.map((a) => `<div class="memory-evidence"><span class="meta-pill">${esc(a.action)}</span><span class="meta-pill">${esc(a.actor || '—')}</span><span class="meta-pill">${fmtTime(a.at)}</span><span class="meta-pill">${esc(a.trace_id || '—')}</span><p>${esc(a.status_before || '—')} → ${esc(a.status_after || '—')}${a.reason ? ` · ${esc(a.reason)}` : ''}${a.source_trace ? ` · 来源 ${esc(a.source_trace)}` : ''}</p></div>`).join('')}</div>` : ''}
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
  `;

  return `
    <p class="service-detail">${modeTest ? '练习副本仅供查看，不影响真实记忆。' : '记忆默认只读，纠错时可解锁编辑。日记里的感受不会直接写成事实。'}</p>
    <div class="memory-toolbar" style="margin-top:12px">
      <div class="segmented">
        <button class="btn ${m.mode === 'prod' ? 'primary' : ''}" data-memory-mode="prod" type="button">真实记忆</button>
        <button class="btn ${m.mode === 'test' ? 'primary' : ''}" data-memory-mode="test" type="button">练习副本</button>
      </div>
      ${modeTest && !testExists ? '<button class="btn" id="memory-init-test" type="button">创建练习副本</button>' : ''}
      ${m.mode === 'prod' && !m.reviewUnlocked ? '<button class="btn" id="memory-unlock" type="button">解锁编辑</button>' : ''}
      ${m.mode === 'prod' && m.reviewUnlocked ? '<span class="meta-pill">已解锁编辑</span>' : ''}
      <button class="btn" id="memory-refresh" type="button">刷新</button>
       <span class="meta-pill">${modeTest?'仅供练习':status.extract&&status.ingest?'自动整理':'提取已停用'}</span>
         <button class="btn" id="memory-insights" type="button">记忆体检与整理</button>
      <details data-preserve-open="memory-tools" class="memory-tools" ${m.showDeleted?'open':''}>
         <summary class="btn" data-guide-target="maibot-import">管理记忆</summary><div class="memory-filters">
         <button class="btn" id="memory-show-deleted" type="button">${m.showDeleted ? '隐藏已删除' : '显示已删除'}</button>
        <button class="btn" id="memory-add-fact" type="button">新增事实</button>
        <button class="btn" id="memory-add-event" type="button">新增事件</button>
        <button class="btn" id="memory-maibot-import" type="button">导入 MaiBot 记忆</button>
        <button class="btn" id="memory-qqbridge-import" type="button">导入旧 qqbridge 记忆库</button>
        </div>
       </details>
    </div>
    <div class="grid grid-4 memory-stats">
      <section class="card stat"><span>有效事实</span><b>${counts.facts}</b><small>人物与偏好</small></section>
      <section class="card stat"><span>经历与事件</span><b>${counts.events}</b><small>按发生时间查看</small></section>
      <section class="card stat"><span>进行中的安排</span><b>${status.quality?.plans ?? '—'}</b><small>仍在有效期内的计划</small></section>
      <section class="card stat"><span>数据库自检</span><b class="${status.integrity === 'ok' ? 'ok' : 'warn'}">${status.integrity === 'ok' ? '正常' : '需检查'}</b><small>数据库 ${fmtSize(status.file.size)} + 写日志 ${fmtSize(status.wal.size)}</small></section>
    </div>
    <details class="service-advanced" data-preserve-open="memory-maintenance" ${status.extraction?.failed>(status.extraction?.historical??0)?'open':''}>
       <summary>记忆质量与提取状态</summary>
     <section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>记忆质量</h3><span>${modeTest?'练习副本':status.extract && status.ingest ? '自动整理' : '提取已停用'}</span></div>
      <div class="actions">
        <span class="meta-pill">后台观察 ${status.quality?.watching ?? '—'}</span>
        <span class="meta-pill">自动归档 ${status.quality?.archived ?? '—'}</span>
        <span class="meta-pill">已替代事实 ${status.quality?.superseded ?? '—'}</span>
        <span class="meta-pill">历史失败标记无重试批次 ${status.quality?.orphaned ?? '—'}</span>
        <button class="btn" data-open-page="performance" type="button">查看召回用量</button>
        <button class="btn" data-memory-growth="1" type="button">人格成长</button>
      </div>
      <details style="margin-top:10px"><summary>来源与存储</summary><p class="service-detail">${esc(status.dbPath)}</p>
        <p class="service-detail">最近 30 条外部参考资料单独保存，不会自动转为 QQ 长期事实。</p>
        ${status.quality?.imports?.map(row=>`<p>${row.source_type==='douyin'?'抖音':'MaiBot'} · ${esc(row.summary)}</p>`).join('') || ''}
      </details>
    </section>
    ${status.extraction ? `<section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>消息提取</h3><span>共 ${Number(counts.messages)} 条消息</span></div>
      <div class="actions"><span class="meta-pill">已处理 ${Number(status.extraction.done)}</span>
        <span class="meta-pill">待提取 ${Number(status.extraction.pending)}</span>
        <span class="meta-pill ${status.extraction.failed > (status.extraction.historical ?? 0) ? 'warn' : ''}">提取失败 ${Number(status.extraction.failed) - (status.extraction.historical ?? 0)}</span>
        ${status.extraction.historical ? `<span class="meta-pill">历史失败标记 ${Number(status.extraction.historical)}</span>` : ''}</div>
      ${status.extraction.historical ? '<p class="service-detail">历史标记来自 7 天前的消息，未关联重试批次。原消息仍保留，不会自动重发。</p>' : ''}
      ${status.extraction.failed > (status.extraction.historical ?? 0) ? '<p class="service-detail">仅有完整失败批次的消息可手动重试，不会自动重发旧消息。</p>' : ''}
    </section>` : ''}
    </details>
     ${m.dead && m.dead.length ? `<section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>提取失败的批次</h3><span>${m.dead.length} 个失败批次</span></div>
      <p class="service-detail">重试会将本批次的消息重新排队，沿用现有模型和自动整理规则。</p>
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
      <div class="section-title"><h3>查找记忆</h3><span>当前查看：${sourceLabel}</span></div>
      <div class="memory-filters">
        <div class="segmented">
          ${Object.entries({facts:'人物与事实',events:'经历与事件',plans:'进行中的安排'}).map(([t,label]) => `<button class="btn ${m.type === t ? 'primary' : ''}" data-memory-type="${t}" type="button">${label}</button>`).join('')}
        </div>
        <input id="memory-search" class="input" placeholder="搜索内容、人物或关键词" value="${esc(m.q)}" />
        <input id="memory-from" class="input" type="date" value="${esc(m.dateFrom)}" title="起始日期" />
        <input id="memory-to" class="input" type="date" value="${esc(m.dateTo)}" title="结束日期" />
        <button class="btn primary" id="memory-apply-filters" type="button">筛选</button>
          <button class="btn" id="memory-reset-filters" type="button">重置</button>
      </div>
      <div class="memory-result-meta">共 ${m.list?.total ?? 0} 条，显示 ${rows.length} 条
        <button class="btn" id="memory-prev" type="button" ${m.page <= 1 ? 'disabled' : ''}>上一页</button>
        <span class="meta-pill">第 ${m.page} 页</span>
        <button class="btn" id="memory-next" type="button" ${(m.page * m.pageSize) >= (m.list?.total ?? 0) ? 'disabled' : ''}>下一页</button>
      </div>
      <div class="memory-table-wrap" data-guide-target="memory-list">
        ${table || '<p class="log-empty">没有匹配记录</p>'}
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
    <div class="modal-actions">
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
  };
}
