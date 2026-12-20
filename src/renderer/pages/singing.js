'use strict';

function singingRows() {
  const { data, query, filter, submitting, loading } = state.singing;
  const needle = query.trim().toLocaleLowerCase();
  const songs = (data?.songs ?? []).filter((song) =>
    (!needle || (song.title + ' ' + song.artist).toLocaleLowerCase().includes(needle)) &&
    (filter === 'all' || (filter === 'ready' ? song.cover : song.library === filter))
  );
  const locked = loading || submitting || data?.task?.status === 'running';
  if (!songs.length) {
    return '<tr><td colspan="3" class="singing-empty">' +
      (data?.songs?.length ? '没有符合条件的歌曲' : '还没有本地歌曲') + '</td></tr>';
  }
  return songs.map((song) => {
    const working = data.task?.status === 'running' && data.task.id === song.id;
    const status = working ? '翻唱中' : song.cover ? '已生成' :
      song.available === false ? '音源不可用' : song.available === null ? '待检查' : '待翻唱';
    const blocked = locked || !data.settings.enabled || data.missing.length || data.safeMode || song.available === false;
    return `<tr>
      <td><div class="singing-track">
        <strong>${esc(song.title)}</strong>
        <small>${song.artist ? esc(song.artist) + ' · ' : ''}${song.library === 'private' ? '私聊曲库' : '公共曲库'}</small>
      </div></td>
      <td><span class="state-pill ${working ? 'state-degraded' : song.cover ? 'state-running' : ''}">${status}</span></td>
      <td><div class="singing-actions">
        <button class="btn ghost" type="button" data-song-preview="source" data-song-id="${esc(song.id)}">听音源</button>
        ${song.cover
          ? `<button class="btn" type="button" data-song-preview="cover" data-song-id="${esc(song.id)}">听翻唱</button>`
          : `<button class="btn primary" type="button" data-song-generate="${esc(song.id)}" ${blocked ? 'disabled' : ''}>${working ? '生成中' : '生成翻唱'}</button>`}
      </div></td>
    </tr>`;
  }).join('');
}

function singingPage() {
  const { data, loading, query, filter, submitting, error } = state.singing;
  if (!data) return `<div class="notice">${esc(error || '正在读取本地曲库…')}</div>`;
  const { settings, task, missing, warning } = data;
  const working = task?.status === 'running';
  const selected = (key) => filter === key ? 'selected' : '';
  const ready = data.songs.filter((song) => song.cover).length;
  const taskMessage = working ? `正在翻唱《${task.title}》，首次生成通常需要几分钟。`
    : task?.status === 'done' ? `《${task.title}》${task.cached ? '可试听' : '翻唱已生成'}。`
      : task?.status === 'failed' ? `《${task.title}》生成失败。${task.error || ''}` : '';
  const disabled = data.safeMode || submitting || loading || working ? 'disabled' : '';
  return `
    <section class="card panel singing-panel" aria-label="曲库">
      <div class="singing-toolbar">
        <div class="section-title"><h3>曲库</h3><span>${data.songs.length} 首 · ${ready} 首已生成</span></div>
        <div class="singing-actions">
          <input class="input" id="singing-search" type="search" aria-label="搜索曲库" placeholder="搜索歌名或歌手" value="${esc(query)}">
          <select class="input" id="singing-filter" aria-label="筛选曲库">
            <option value="all" ${selected('all')}>全部歌曲</option>
            <option value="ready" ${selected('ready')}>已生成</option>
            <option value="shared" ${selected('shared')}>公共曲库</option>
            <option value="private" ${selected('private')}>私聊曲库</option>
          </select>
        </div>
      </div>
      ${error || warning || missing.length ? `<div class="notice">${esc(error || warning || '缺少 ' + missing.join('、'))}</div>` : ''}
      ${taskMessage ? `<div class="singing-progress ${working ? 'is-running' : ''}" role="status">
        <span>${esc(taskMessage)}</span>
        ${task.status === 'done' ? `<button class="btn" type="button" data-song-preview="cover" data-song-id="${esc(task.id)}">试听成品</button>` : ''}
      </div>` : ''}
      <div class="singing-table-wrap">
        <table class="table singing-table" aria-label="本地歌曲">
          <thead><tr><th scope="col">歌曲</th><th scope="col">翻唱状态</th><th scope="col">操作</th></tr></thead>
          <tbody id="singing-rows">${singingRows()}</tbody>
        </table>
      </div>
    </section>
    <section class="card panel singing-panel" aria-label="翻唱设置">
      <div class="section-title"><h3>翻唱设置</h3></div>
      <div class="singing-model">
        <span>${esc(settings.engine)} · ${settings.originalKey ? '未指定手动移调' : '部分歌曲设有移调'}</span>
        ${settings.reference ? `<button class="btn ghost" type="button" data-singing-preview="reference">试听音色参考</button>` : ''}
      </div>
      <form id="singing-settings">
        <fieldset ${disabled}>
          <label class="singing-switch"><input name="enabled" type="checkbox" ${settings.enabled ? 'checked' : ''}>启用翻唱</label>
          <label class="singing-switch"><input name="onlineMusic" type="checkbox" ${settings.onlineMusic ? 'checked' : ''}>允许 QQ 点歌联网找音源</label>
          <label class="singing-delivery">QQ 默认发送
            <select class="input" name="delivery"><option value="voice" ${settings.delivery === 'voice' ? 'selected' : ''}>语音条</option>
            <option value="file" ${settings.delivery === 'file' ? 'selected' : ''}>MP3 文件</option></select>
          </label>
          <button class="btn primary" type="submit">保存设置</button>
        </fieldset>
        <p class="singing-note">${data.safeMode ? '安全模式下仅可浏览和试听。' : 'QQ 点歌设置在下次启动 QQ Bridge 时生效。'}</p>
      </form>
    </section>`;
}

function pollSingingTask() {
  const panel = state.singing;
  clearTimeout(panel.timer);
  if (state.page !== 'singing' || panel.data?.task?.status !== 'running') return;
  panel.timer = setTimeout(async () => {
    if (state.page !== 'singing') return;
    try {
      const task = await api.singingTask();
      if (state.page !== 'singing' || !panel.data) return;
      panel.data.task = task;
      if (task?.status === 'running') pollSingingTask();
      else await refreshSingingLibrary();
    } catch (error) {
      if (state.page !== 'singing') return;
      panel.error = error.message;
      render();
    }
  }, 1500);
}

async function refreshSingingLibrary() {
  const panel = state.singing;
  if (panel.loading) return;
  panel.loading = true;
  panel.error = '';
  try {
    panel.data = await api.singingLibrary();
  } catch (error) {
    panel.error = error.message;
  } finally {
    panel.loading = false;
    if (state.page === 'singing') {
      render();
      pollSingingTask();
    }
  }
}

function bindSingingPage() {
  const panel = state.singing;
  const view = $('view');
  function updateRows(event) {
    if (event.target.id === 'singing-search') panel.query = event.target.value;
    else if (event.target.id === 'singing-filter') panel.filter = event.target.value;
    else return;
    $('singing-rows').innerHTML = singingRows();
  }
  view.addEventListener('input', updateRows);
  view.addEventListener('change', updateRows);
  view.addEventListener('click', async (event) => {
    const preview = event.target.closest('[data-song-preview]');
    if (preview) {
      api.singingPreview(preview.dataset.songPreview, preview.dataset.songId).catch((error) => toast(error.message));
      return;
    }
    const button = event.target.closest('[data-song-generate]');
    if (!button || panel.submitting || panel.loading) return;
    panel.submitting = true;
    panel.error = '';
    button.disabled = true;
    try {
      panel.data.task = await api.singingGenerate(button.dataset.songGenerate);
    } catch (error) {
      panel.error = error.message;
    } finally {
      panel.submitting = false;
      if (state.page === 'singing') {
        render();
        pollSingingTask();
      }
    }
  });
  view.addEventListener('submit', async (event) => {
    if (event.target.id !== 'singing-settings') return;
    event.preventDefault();
    if (panel.submitting || panel.loading) return;
    const form = new FormData(event.target);
    panel.submitting = true;
    event.target.querySelector('fieldset').disabled = true;
    try {
      panel.data.settings = await api.singingSettings({
        enabled: form.has('enabled'), onlineMusic: form.has('onlineMusic'), delivery: form.get('delivery')
      });
      toast('翻唱设置已保存');
    } catch (error) {
      toast(error.message);
    } finally {
      panel.submitting = false;
      if (state.page === 'singing') render();
    }
  });
}
