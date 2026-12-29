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
