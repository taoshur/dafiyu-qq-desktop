'use strict';

const migrationFields = { snowlumaRoot: 'SnowLuma', repoRoot: 'QQ Bridge', dshExe: 'DeepSeek Harness' };

function migrationButton(action, label, primary = false) {
  return `<button type="button" class="btn ${primary ? 'primary' : ''}" data-migrate="${action}">${esc(label)}</button>`;
}

function migrationCandidates(m) {
  return Object.entries(migrationFields).map(([key, label]) => {
    const choices = m.items.filter(entry => entry.key === key);
    const select = choices.map(item => {
      const hint = [item.running && '正在运行', item.hasData && '已有配置'].filter(Boolean).join(' · ');
      return `<option value="${esc(item.location)}" ${m.selection[key] === item.location ? 'selected' : ''}>${esc(hint ? hint + '  |  ' + item.location : item.location)}</option>`;
    }).join('');
    return `<label class="migration-field"><span>${label} <small>${choices.length ? choices.length + ' 个候选' : '未找到'}</small></span>
      <select class="input" id="migration-${key}" ${choices.length ? '' : 'disabled'}>
        <option value="">${key === 'dshExe' ? '保留原设置，可稍后配置' : '请选择原安装目录'}</option>${select}
      </select></label>`;
  }).join('');
}

function renderMigration(root, m) {
  const w = state.wizard;
  const p = m.plan;
  const snow = w.status?.snowlumaRoot || state.settings?.snowlumaRoot;
  let title = '选择你的安装方式';
  let subtitle = '首次使用请选择全新安装，已有机器人可直接沿用原目录和数据。';
  let actions = '';
  let content = '';
  const back = migrationButton('back', '返回');
  if (m.stage === 'choice') {
    content = [
      ['fresh', '全新安装', '首次使用，准备 SnowLuma 和组件安装环境。'],
      ['existing', '接入已有机器人', '查找原目录，继续使用当前登录数据、角色和记忆。'],
    ].map(([value, name, description], i) => `<button type="button" class="migration-choice" data-migrate="${value}">
      <span class="migration-num">0${i + 1}</span><span><strong>${name}</strong><small>${description}</small></span><span aria-hidden="true">›</span>
    </button>`).join('');
  } else if (m.stage === 'fresh') {
    title = '准备全新安装';
    subtitle = '确认后才会复制内置的 SnowLuma 运行文件。';
    content = `<div class="migration-summary">SnowLuma 目录<code>${esc(snow || '正在读取…')}</code></div>
      <p class="wizard-p">已有完整安装时直接复用。发现其他文件时停止复制。QQ Bridge 通过「环境安装」单独安装，需要更换组件目录时，请选择「自选目录」。</p>
      <p class="wizard-warn">以前在别的目录使用过机器人？请返回并选择「接入已有机器人」，避免创建第二份环境。</p>`;
    content += '<label class="env-check"><input type="checkbox" id="migration-license"> 我已阅读并接受 SnowLuma LICENSE 与 EULA</label><p class="wizard-p">许可文件位于管理器安装目录的 resources/SnowLuma/EULA.md。</p>';
    actions = back + migrationButton('environment','自选目录') + (snow ? migrationButton('install', '确认并继续', true) : '');
  } else if (m.stage === 'select') {
    title = '找到原来的机器人';
    subtitle = '支持跨盘选择。未找到时，可选择原安装目录或它的上级文件夹。';
    content = migrationCandidates(m);
    actions = back + migrationButton('folder','选择文件夹查找') + migrationButton('preview','核对数据',true);
  } else if (m.stage === 'review') {
    title = '核对旧环境';
    subtitle = '到目前为止仅检查了路径和文件。未修改原安装。';
    const counts = p.memory?.counts;
    const stats = counts && Object.entries({facts:'事实', events:'事件', memory_candidates:'候选', messages:'消息'})
      .filter(([key]) => Number.isInteger(counts[key])).map(([key, label]) => label + ' ' + counts[key]).join(' · ');
    content = `<div class="migration-summary">
      <strong>SnowLuma</strong> · ${p.webui ? '已有配置' : '未发现 WebUI 配置'}${p.hasLoginData ? ' · 已有数据目录' : ''}<code>${esc(p.snowlumaRoot)}</code>
      <strong>QQ Bridge</strong> · ${esc(p.current)} · ${p.singing ? '有翻唱接口' : '缺少翻唱接口'}<code>${esc(p.repoRoot)}</code>
      <strong>DSH</strong> · ${p.dshReady ? '已找到' : '待配置'}<code>${esc(p.dshExe)}</code>
      <strong>原记忆库</strong> · ${esc(stats || (p.memory?.exists ? '未识别记录表' : p.memory ? '未发现数据库' : '未能读取'))}
      <code>${esc(p.memory?.file || '请检查原配置')}</code></div>
      <p class="wizard-p">原样接入只保存桌面路径，沿用原数据库。登录是否有效需启动后确认。</p>
      ${p.reason ? `<p class="wizard-warn">${esc(p.reason)}</p>` : ''}`;
    actions = migrationButton('edit','重新选择') + migrationButton('reuse','原样接入',true);
  } else if (m.stage === 'done') {
    title = '已接入原有机器人';
    subtitle = '桌面组件路径已保存。';
    content = `<div class="migration-summary">当前 QQ Bridge<code>${esc(m.result.settings.repoRoot)}</code></div>
      <p class="wizard-p">未主动启动服务。可在「记忆」中核对原有记忆，在「服务」中查看连接状态。</p>`;
    actions = migrationButton('memory','查看记忆') + migrationButton('services','查看服务',true);
  }
  if (m.busy) {
    content = `<p class="wizard-p" role="status">${esc(m.busy)}</p>`;
    actions = '';
  }
  root.innerHTML = `<div class="wizard-backdrop"><section class="wizard migration" role="dialog" aria-modal="true" aria-label="安装与迁移向导">
    <header class="wizard-head"><div><h3>${title}</h3><p>${subtitle}</p></div></header>
    <div class="migration-body">${content}${m.error ? '<p role="alert" class="wizard-error">' + esc(m.error) + '</p>' : ''}</div>
    <footer class="wizard-foot">${m.applying ? '' : '<button class="btn ghost" data-wizard-close type="button">' + (m.stage === 'done' ? '完成' : '稍后再说') + '</button>'}
    <div class="wizard-nav">${actions}</div></footer></section></div>`;
}

async function runMigration(action) {
  const w = state.wizard;
  if (action === 'environment') { closeWizard({ dismiss:false }); await openPage('environment'); return; }
  if (action === 'back') { w.migration = { stage: 'choice' }; renderWizard(); return; }
  const m = w.migration;
  if (!m || m.busy) return;
  m.error = '';
  const read = () => Object.fromEntries(Object.keys(migrationFields).map(key => [key, $('migration-' + key)?.value || '']));
  try {
    if (action === 'fresh') m.stage = 'fresh';
    if (action === 'install') {
      if(!$('migration-license')?.checked) throw Error('请先阅读并接受 SnowLuma LICENSE 和 EULA。');
      m.applying = true;
      m.busy = '正在准备 SnowLuma…';
      renderWizard();
      await api.migrationApply({ action:'fresh', licenseAccepted:true, snowlumaRoot: w.status?.snowlumaRoot || state.settings.snowlumaRoot });
      w.migration = null;
      await wizardRefreshStatus();
      return;
    }
    if (['existing','folder'].includes(action)) {
      if (action === 'folder') m.selection = read();
      else Object.assign(m, { mode:action, items:[], selection:{} });
      m.busy = '正在查找运行中的组件和已有安装…';
      renderWizard();
      const rows = await api.settingsFindInstallations({ chooseFolder:action === 'folder' });
      if (w.migration !== m) return;
      if (rows) {
        m.items = [...new Map([...m.items, ...rows].map(i => [i.key + i.location, i])).values()];
        for (const key of Object.keys(migrationFields)) {
          const group = m.items.filter(r => r.key === key);
          const running = group.filter(r => r.running);
          const selected = (running.length === 1 && running[0]) || (group.length === 1 && group[0]);
          if (!m.selection[key] && selected) m.selection[key] = selected.location;
        }
      }
      m.stage = 'select';
    }
    if (action === 'edit') m.stage = 'select';
    if (action === 'preview') {
      m.selection = read();
      if (!m.selection.repoRoot || !m.selection.snowlumaRoot) throw new Error('请先选择 SnowLuma 和 QQ Bridge 目录。');
      m.busy = '正在核对原记忆库和程序文件…';
      renderWizard();
      m.plan = await api.migrationPreview(m.selection);
      m.stage = 'review';
    }
    if (action === 'reuse') {
      m.applying = true;
      m.busy = '正在保存组件路径…';
      renderWizard();
      m.result = await api.migrationApply({ id:m.plan.id, action:'reuse' });
      state.settings = m.result.settings;
      state.setup.status = null;
      state.wizard.status = null;
      m.stage = 'done';
      refresh(true).catch(() => {});
    }
    if (action === 'services' || action === 'memory') {
      closeWizard({ dismiss:false });
      await openPage(action);
    }
  } catch (err) {
    if (m.stage === 'review') m.stage = 'select';
    m.error = err.message;
  } finally {
    m.applying = false;
    m.busy = '';
    if (w.migration === m) renderWizard();
  }
}
