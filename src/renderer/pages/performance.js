// Keep navigation, focus, and scroll outside the periodically refreshed region.
const perfView = { data:null, timer:null, pending:null, error:false };
function stopPerformance() {
  clearTimeout(perfView.timer);
  perfView.timer = null;
}
function performancePage() {
  return '<section id="perf-live" class="perf-stack">' + performanceContent() + '</section>';
}
function perfPlot(rows, column, label, unit, at) {
  const values = rows.filter(r => Number.isFinite(r[column]));
  const peak = Math.max(1, ...values.map(r => r[column]));
  const marks = [];
  let prev;
  for (const row of values) {
    const x = Math.max(0, 600 - (at - row[0]) / 144000).toFixed(2);
    const y = (76 - row[column] / peak * 70).toFixed(2);
    const join = prev && row[0] - prev <= 60000;
    marks.push((join ? 'L' : 'M') + x + ',' + y + (join ? '' : 'h0.5'));
    prev = row[0];
  }
  return `<article class="card panel"><div class="section-title"><h3>${label}</h3><span>${values.length ? '峰值 ' + Math.max(...values.map(r=>r[column])).toFixed(1) + unit : '暂无样本'}</span></div>
    <svg role="img" aria-label="${label}，最近 24 小时" viewBox="0 0 600 82" preserveAspectRatio="none">
      <path d="M0 6H600 M0 41H600 M0 76H600" stroke="var(--line)" />
      <path d="${marks.join(' ')}" fill="none" stroke="var(--teal)" stroke-width="2" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    </svg><div class="perf-axis"><span>24 小时前</span><span>12 小时前</span><span>现在</span></div></article>`;
}
function performanceContent() {
  const data = perfView.data;
  if (perfView.error) return '<div class="notice">性能数据暂时不可用，将在本页自动重试。</div>';
  if (!data) return '<div class="log-empty">正在读取本机性能数据…</div>';
  if (data.isolated) return '<div class="notice">隔离或只读模式下已暂停性能采集。</div>';
  const c = data.current, s = c.stats || {}, mem = data.memory, rows = data.history || [];
  const diag=c.routes||{}, routes=diag.rows||[], native=routes.filter(r=>r.engine==='rust').length;
  const confirmed=routes.filter(r=>r.lane==='fast'&&r.outcome==='confirmed');
  const directCount=confirmed.filter(r=>r.engine==='rust').length;
  const adapterCount=confirmed.filter(r=>r.engine==='adapter').length;
  const recallRows=confirmed.filter(r=>Number.isSafeInteger(r.memoryFound)&&Number.isSafeInteger(r.memoryUsed));
  const measured=confirmed.filter(r=>Number.isFinite(r.cardChars));
  const missing=confirmed.length-measured.length;
  const avg=k=>{const values=measured.map(r=>r[k]).filter(Number.isFinite);return values.length?values.reduce((a,b)=>a+b,0)/values.length:null};
  const ts=routes.length ? diag.timing : c.timings;
  const routeNames={rust:'Rust 直接',adapter:'兼容组件',fast:'快通道',dsh:'DSH',tool:'工具',policy:'策略',private:'私聊',group:'群聊',
    silent:'静默',confirmed:'网关已接收',scheduled:'已请求唤醒',handled:'已处理',unknown:'结果未知',duplicate:'重复',failed:'失败',recalled:'已撤回'};
  const label=k=>Object.hasOwn(routeNames,k)?routeNames[k]:'未知';
  const fmt = (n, unit='', places=0) => Number.isFinite(n) ? n.toFixed(places) + unit : '—';
  const names={manager:'管理器',bridge:'QQ Bridge',snowluma:'SnowLuma',dsh:'DSH'};
  const largest=Object.keys(names).filter(k=>Number.isFinite(c.groups[k]?.mb)).sort((a,b)=>c.groups[b].mb-c.groups[a].mb)[0];
  const memoryHint=largest?'占用最多 · '+names[largest]+' '+fmt(c.groups[largest].mb,' MiB'):'已识别的进程树';
  const metric = (title,value,sub) => `<article class="card panel"><span>${title}</span><strong>${value}</strong><small>${sub}</small></article>`;
  const table = (heads,body) => `<table><thead><tr>${heads.map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${body.map(a=>'<tr>'+a.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')}</tbody></table>`;
  return `<div class="perf-axis"><b>${esc(c.qq.label)}</b><span>${c.native ? 'Bridge 内核 '+esc(c.native)+' · ' : ''}${new Date(c.at).toLocaleTimeString()} 采样</span></div>
    ${c.alert ? '<div class="notice">'+esc(c.alert)+'</div>' : ''}
    ${data.trend ? '<div class="notice">'+esc(data.trend)+'</div>' : ''}
    <div class="perf-grid">
    ${metric('进程树私有内存合计',fmt(c.mb,' MiB'),memoryHint)}
    ${metric('CPU 占用',fmt(c.cpu,'%',1),'相对整机逻辑核心')}
    ${metric('平均回复',fmt(ts.total?.meanMs,' ms'),routes.length?'本窗口已确认的快回复':'桥接上报的快速回复')}
    ${metric('快通道命中率',fmt(s.routed ? 100*s.sent/s.routed : null,'%',1),fmt(s.sent)+' 次发出 / '+fmt(s.routed)+' 次判断')}
    </div>
    <div class="perf-pair"><article class="card panel"><div class="section-title"><h3>进程资源</h3><span>子进程只计一次</span></div>
    ${table(['服务','进程','私有 MiB','CPU'],[['manager','管理器'],['bridge','QQ Bridge'],['snowluma','SnowLuma'],['dsh','DSH']].map(([k,label])=>{const g=c.groups[k];return [label,fmt(g?.count),fmt(g?.mb,'',1),fmt(g?.cpu,'%',1)]}))}
    <p class="service-detail">执行中 ${fmt(s.active)}　排队 ${fmt(s.queued)}　累计异常 ${fmt(s.failed)}</p>
    <p class="service-detail">${c.stats?'队列计数仅含快速通道，累计值从桥接启动时算起。首字仅统计流式响应。缩进项已计入对应合计。':'当前桥接没有队列统计。未识别的指标显示为 —。'}</p></article>
    <article class="card panel"><div class="section-title"><h3>快速回复耗时</h3><span>毫秒</span></div>
    ${table(['阶段','样本','均值','中位数','P95'],[['queue','排队'],['prepare','准备'],['memory','　记忆检索'],['firstToken','首字'],['modelComplete','模型完成'],['send','提交发送'],['gateway','等待网关'],['total','全程']].map(([k,name])=>{const t=ts[k];return [name,fmt(t?.count),fmt(t?.meanMs),fmt(t?.p50Ms),fmt(t?.p95Ms)]}))}
    <p class="service-detail">仅汇总已确认的快回复。记忆检索已计入准备。未收到回执或阶段未上报时显示 —。</p></article></div>
    <article class="card panel"><div class="section-title"><h3>消息处理记录</h3><span>最近 ${routes.length} 条 · Rust ${native} · 兼容组件 ${routes.length-native}</span></div>
    <p class="service-detail">兼容组件${diag.running===true?'运行中':diag.running===false?'休眠中':'状态未知'} · 已启动 ${fmt(diag.starts)} 次。请求唤醒仅表示已提交处理，网关接收不代表对方已读。</p>
    ${routes.length?table(['序号','类型','处理方式','路径','处理结果','用时 ms'],routes.slice(0,8).map(r=>[fmt(r.seq),label(r.kind),label(r.engine),r.fallback?'快回复失败后转 DSH':label(r.lane),label(r.outcome),fmt(r.total)])):'<p>暂无记录，请等待桥接上报新消息。</p>'}
    ${routes.length?`<details><summary>查看全部匿名记录及阶段耗时</summary>${table(['序号','路径','结果','排队','准备','首字','模型完成','提交','网关','全程'],routes.map(r=>[fmt(r.seq),r.fallback?'快回复失败后转 DSH':label(r.lane),label(r.outcome),...['queue','prepare','firstToken','modelComplete','send','gateway','total'].map(k=>fmt(r[k]))]))}</details>`:''}
    ${diag.space?`<p class="service-detail">空间提醒最近上报 · 待处理 ${fmt(diag.space.pending)} · 已接收 ${fmt(diag.space.accepted)} · 过期 ${fmt(diag.space.expired)} · 超限 ${fmt(diag.space.overflow)}</p>`:''}
    ${diag.feedFailures?`<p class="notice">空间进度保存失败 ${fmt(diag.feedFailures)} 次，请检查磁盘。</p>`:''}</article>
    <article class="card panel"><div class="section-title"><h3>对话分析</h3><span>最近 ${routes.length} 条记录 · 已确认快回复 ${confirmed.length} 条 · Rust 直接 ${directCount} · 兼容组件 ${adapterCount}</span></div>
    ${measured.length?`<p class="service-detail">平均人设 ${fmt(avg('cardChars'))} 字符 · 平均输入 ${fmt(avg('inputTokens'))} Token · 平均输出 ${fmt(avg('outputTokens'))} Token。按实际返回值分别计算，缺失显示为 —。字符数按 UTF-16 计，不等于 Token。</p>`:''}
    ${recallRows.length?`<p class="service-detail">长期记忆 · ${recallRows.length} 次有统计的已确认快回复中，选出 ${recallRows.reduce((n,r)=>n+r.memoryFound,0)} 条，最终带入 ${recallRows.reduce((n,r)=>n+r.memoryUsed,0)} 条。仅统计完整条目，重复调用分别计数。</p>`:''}
    ${missing?`<p class="service-detail">其中 ${missing} 条快回复未上报上下文用量，不计入平均值。可在消息处理记录中查看耗时。</p>`:''}
    ${measured.length?table(['序号','场景','处理方式','人设','近聊','记忆','摘要','输入 Token','缓存命中','输出 Token'],measured.slice(0,10).map(r=>[fmt(r.seq),label(r.kind),label(r.engine),...['cardChars','historyChars','memoryChars','summaryChars','inputTokens','cachedTokens','outputTokens'].map(k=>fmt(r[k]))])):confirmed.length?'':routes.length?'<p>最近的记录中暂无网关已确认的快回复。工具、DSH 和静默消息不计入。</p>':'<p>暂无消息记录。收到快回复的网关回执后，这里会显示用量。</p>'}</article>
    <article class="card panel"><button type="button" class="btn" data-open-page="storage">查看存储占用与清理选项</button></article>
    ${c.historyError || !data.history ? '<div class="notice">趋势缓存不可用</div>' : ''}
    <div class="perf-pair">${perfPlot(rows,1,'私有内存合计',' MiB',c.at)}${perfPlot(rows,2,'CPU 占用','%',c.at)}</div>
    ${perfPlot(rows,3,'快速回复平均耗时',' ms',c.at)}
    <article class="card panel"><div class="section-title"><h3>记忆库检查</h3><span>只读 · 最多每 10 分钟检查一次</span></div>
    <p class="service-detail">${!mem?'未找到可检查的记忆库或数据库正在忙。':!mem.ok?'数据库快速检查异常，请先备份。':'SQLite 快速检查通过。后台观察的事实中，缺少主体 QQ '+fmt(mem.missing)+' 条，重复 '+fmt(mem.duplicates)+' 条，同一会话、主体和属性存在不同值 '+fmt(mem.conflicts)+' 组。'}</p>
    <button type="button" class="btn" data-open-page="memory">查看长期记忆</button></article>`;
}
async function refreshPerformance() {
  stopPerformance();
  if (document.hidden || state.page !== 'performance') return;
  if (perfView.pending) return perfView.pending;
  perfView.pending = Promise.resolve().then(()=>api.performanceReport()).then(result=>{
    perfView.data = result;
    perfView.error = false;
  }).catch(()=>{perfView.error=true;}).finally(()=>{
    perfView.pending=null;
    if (document.hidden || state.page !== 'performance') return;
    const node = document.getElementById('perf-live');
    if (node) {
      const open=node.querySelector('details[open]')!==null;
      node.innerHTML=performanceContent();
      const details=node.querySelector('details');
      if(open && details) details.open=true;
    }
    else render();
    perfView.timer=setTimeout(refreshPerformance,perfView.data?.refreshMs || 5000);
  });
  return perfView.pending;
}
document.addEventListener('visibilitychange',()=>{
  if (state.page !== 'performance') return;
  if(document.hidden) stopPerformance(); else void refreshPerformance();
});
