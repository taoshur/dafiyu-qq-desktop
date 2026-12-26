function backupsPage() {
  const list = state.backups || [];
  const rows = list.map((item) => `
    <tr>
      <td>${esc(item.name)}</td>
      <td>${fmtSize(item.size)}</td>
      <td>${fmtTime(item.mtimeMs)}</td>
      <td>
        ${item.desktop ? '<span class="tag mem">桌面备份</span>' : ''}
        ${item.manifest ? '<span class="tag man">manifest</span>' : ''}
        ${item.manifest && item.manifest.sqlite ? '<span class="tag">SQLite</span>' : ''}
      </td>
      <td><span class="meta-pill">${esc(item.root.includes('D:') ? 'D 盘' : '备份目录')}</span></td>
      <td class="row-actions">
        ${item.desktop ? `<button class="btn" data-verify="${esc(item.dir)}" type="button">校验</button>
        ${item.manifest?.sqlite || item.manifest?.databases?.some(d => d.exists) ? `<button class="btn ghost" data-restore="${esc(item.dir)}" type="button">恢复演练</button>` : ''}
        <button class="btn" data-export-backup="${esc(item.dir)}" type="button">导出数据包</button>` : ''}
        ${item.desktop ? '' : '<button class="btn ghost" disabled title="只支持桌面备份的恢复演练">恢复</button>'}
      </td>
    </tr>`).join('');
  return `
    <div class="notice">记忆数据库使用一致性快照备份。翻唱备份包含音色参考和曲库索引。原唱、生成的翻唱、模型和运行环境需另行迁移。</div>
    <div class="backup-toolbar">
      <button class="btn primary" id="backup-create" type="button" ${state.backupBusy ? 'disabled' : ''}>${state.backupBusy ? '备份中…' : '立即备份'}</button>
      <button class="btn" id="backup-coverage" type="button">数据与备份范围</button>
      <button class="btn" id="backup-refresh" type="button">刷新列表</button>
      <span class="backup-hint">${esc(state.backupHint || '已配置固定音色时，备份同时保存参考音色和曲库索引')}</span>
    </div>
    <section class="card" style="padding:6px 14px 10px">
      <table class="table">
        <thead><tr><th>备份目录</th><th>大小</th><th>时间</th><th>内容</th><th>位置</th><th>操作</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="log-empty">还没有备份，点「立即备份」生成第一份</td></tr>'}</tbody>
      </table>
    </section>`;
}

async function showBackupCoverage() {
  try {
    const {repo, items, recent} = await api.memoryList({mode:'prod',type:'coverage'});
    const origin=state.settings?.migrationOrigin;
    const last=recent?.manifest;
    const lines=[origin ? '迁移副本 · 原项目 '+origin : '当前接入的项目',repo,
      '切回原项目时两边的数据不会自动合并。','',
      ...items.map(x=>`${x.exists?'存在':'缺失或不可访问'}${x.external?' · 外置':''}  ${x.path}`),
      '',last ? '最近桌面备份 '+last.createdAt : '此项目暂无桌面备份',
      ...(last?.databases||[]).map(d=>`${d.name} · ${d.exists?'已收录':'缺失，未收录'}`),
      last && !last.databases?'旧清单未记录逐库范围。':'',
      '以上为清单记录，请用校验和恢复演练确认。模型和曲库源文件需另存。'];
    showModal({title:'数据与备份范围',body:lines.join('\n'),confirmText:'知道了',onConfirm(){}});
  } catch(e){toast('读取数据范围失败 '+e.message)}
}

function componentPanel() {
  const c = state.component || {};
  const check = c.check;
  return `
    <section class="card panel" style="margin-top:16px">
      <div class="section-title"><h3>qqbridge 组件更新</h3><span>保留 config / state / roles</span></div>
      <div class="kv-grid">
        <div class="kv"><span>当前版本</span><b>${esc(check?.currentVersion || '读取中…')}</b></div>
        <div class="kv"><span>最新组件</span><b>${esc(check?.latestVersion || '—')}</b></div>
      </div>
      ${c.error ? `<div class="notice danger">检查组件更新失败：${esc(c.error)}</div>` : ''}
      ${check && !check.available ? '<p class="embed-hint">当前没有可用的 qqbridge 组件更新。</p>' : ''}
      ${check?.available ? `<p class="embed-hint">先验证更新包和现用翻唱能力，确认桥接空闲后再替换。正在运行的自管桥接会重启并检查业务状态。</p>` : ''}
      <div class="backup-toolbar">
        <button class="btn" id="component-check-qqbridge" type="button" ${c.busy ? 'disabled' : ''}>${c.busy ? '检查中…' : '检查组件更新'}</button>
        ${check?.available ? `<button class="btn primary" id="component-update-qqbridge" type="button" ${c.busy ? 'disabled' : ''}>一键更新 qqbridge</button>` : ''}
      </div>
    </section>`;
}

function updatePanel() {
  const u = state.update;
  const check = u.check;
  const task = u.task;
  const downloading = task && !['completed', 'failed', 'cancelled'].includes(task.status);
  const current = state.info?.version || '—';
  const latest = check?.latestVersion || '—';
  const available = check?.ok && check.available;
  const parse = (v) => String(v || '').replace(/^v/i, '').split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const cmp = (a, b) => { const x = parse(a); const y = parse(b); for (let i = 0; i < 3; i += 1) { if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1; } return 0; };
  const localNewer = current !== '—' && latest !== '—' && cmp(current, latest) > 0;
  const status = !check ? '尚未检查' : available ? '有新版本' : localNewer ? '本地版本较新' : '已是最新';
  return `
    <section class="card panel update-panel" style="margin-top:16px">
      <div class="update-panel-head">
        <div>
          <span class="update-kicker">VERSION & UPDATES</span>
          <h3>版本与更新</h3>
          <p>从 GitHub Releases 读取，不静默安装。</p>
        </div>
        <span class="update-status ${available ? 'is-new' : localNewer ? 'is-local' : 'is-ok'}">${status}</span>
      </div>
      <div class="update-metrics">
        <div><span>当前版本</span><b>v${esc(current)}</b></div>
        <div><span>最新版本</span><b>v${esc(latest)}</b></div>
        <div><span>发布渠道</span><b>GitHub Releases</b></div>
      </div>
      ${u.error ? `<div class="notice danger">检查更新失败：${esc(u.error)}</div>` : ''}
      ${check && !check.ok ? `<div class="notice danger">${esc(check.error || '无法获取最新版本')}</div>` : ''}
      ${available ? `<div class="notice">发现新版本 <b>${esc(check.latestVersion)}</b>。安装包来自 GitHub Release，会先校验 SHA256，再打开安装程序。</div>` : ''}
      ${downloading ? `${progressBar(task.percent || 0)}<p class="embed-hint">正在下载 ${esc(task.latestVersion || '')} · ${task.percent == null ? '—' : `${task.percent}%`} · ${fmtSize(task.received)} / ${fmtSize(task.total)}</p>` : ''}
      ${task?.status === 'failed' ? `<div class="notice danger">更新下载失败：${esc(task.error || '未知错误')}</div>` : ''}
      ${task?.status === 'cancelled' ? '<div class="notice">更新下载已取消。</div>' : ''}
      <div class="backup-toolbar">
        <button class="btn ${available ? '' : 'primary'}" id="update-check" type="button" ${u.busy || downloading ? 'disabled' : ''}>${u.busy ? '检查中…' : '检查更新'}</button>
        ${available && state.component?.check?.available ? `<button class="btn primary" id="update-all" type="button" ${u.busy || state.component?.busy || downloading ? 'disabled' : ''}>全部更新（管理器 + qqbridge）</button>` : ''}
        ${available ? `<button class="btn primary" id="update-download" type="button" ${downloading ? 'disabled' : ''}>下载并打开安装包</button>` : ''}
        ${check?.releaseUrl ? `<button class="btn ghost" id="update-release" type="button">打开发布页</button>` : ''}
      </div>
      <p class="embed-hint">不静默安装、不替换正在运行的程序；安装完成后需要你手动重启控制中心。</p>
    </section>`;
}
