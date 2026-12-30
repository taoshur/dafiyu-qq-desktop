function configPage(snapshot) {
  const cfg = snapshot.config || {};
  const ports = cfg.ports || {};
  const flags = cfg.flags || {};
  const paths = cfg.paths || {};
  const yes = (value) => (value ? '是' : '否');
  const theme = state.settings?.theme || 'dark';
  return `
    ${state.settings?.existingProfile ? `<section class="card panel" style="margin-bottom:14px;overflow-wrap:anywhere">
      <h3>沿用已有安装</h3>
      <p>QQ Bridge ${esc(state.settings.existingProfile.bridgeVersion || '版本待核对')} · ${state.settings.existingProfile.componentReady?'已找到桥接与 SnowLuma':'请核对组件路径'}</p>
      <p>${state.settings.existingProfile.custom?'自定义记忆库':'默认记忆库'} · ${state.settings.existingProfile.found?'文件已找到':'未找到文件'}<br><code>${esc(state.settings.existingProfile.originalMemory)}</code></p>
      <p class="service-detail">已沿用项目配置和记忆库路径。可在记忆页核对记录数，组件可以分别放在不同磁盘。</p>
    </section>` : ''}
    <div class="notice">称呼、外观和路径写入桌面配置，聊天和好友设置写入桥接配置。关闭窗口前请保存修改。</div>
    ${state.settings?.repoRoot ? `<section class="card panel" style="margin-top:14px;overflow-wrap:anywhere">
      <h3>数据与设置迁移</h3>
      ${migrationCounts(state.settings?.migrationSummary)}
      <p class="service-detail">已接入的项目会沿用原配置和记忆库。首次启动时会自动迁移可确认的 1.x 项目，无需重复复制。</p>
      <p>当前项目　<code>${esc(state.settings.repoRoot)}</code></p>
      ${state.settings.migrationOrigin ? `<p>迁移前的项目　<code>${esc(state.settings.migrationOrigin)}</code></p>
        <p class="service-detail">切回时保留当前副本。两个项目各自保存后续聊天与修改，不自动合并。</p>
        <button type="button" class="btn" id="cfg-profile-return">切回原项目</button>`:
       `<p class="service-detail">先保存设置并停止桥接与旧版自动拉起任务。复制配置、角色、会话、记忆库和项目数据，校验通过后使用随包桥接。原目录保留。外部素材、SnowLuma 和 DSH 继续使用已有路径。自定义代码保留在原目录。</p>
        <button type="button" class="btn" id="cfg-profile-copy">复制并迁移到新项目</button>`}
    </section>`:''}
    <section class="card panel appearance-card" style="margin-top:14px">
      <div class="section-title"><h3>外观与资源</h3><span>界面主题 · 立即预览，保存后生效</span></div>
      <div class="theme-options">
        <button class="theme-option ${theme === 'dark' ? 'is-active' : ''}" data-theme-choice="dark" type="button">
          <span class="theme-preview theme-preview-dark"><i></i><i></i><i></i></span>
          <b>深色</b><small>低亮环境，默认</small>
        </button>
        <button class="theme-option ${theme === 'light' ? 'is-active' : ''}" data-theme-choice="light" type="button">
          <span class="theme-preview theme-preview-light"><i></i><i></i><i></i></span>
          <b>浅色</b><small>明亮、柔和的纸张感</small>
        </button>
        <button class="theme-option ${theme === 'auto' ? 'is-active' : ''}" data-theme-choice="auto" type="button">
          <span class="theme-preview theme-preview-auto"><i></i><i></i><i></i></span>
          <b>跟随系统</b><small>随 Windows 主题切换</small>
        </button>
      </div>
      <label class="motion-setting" for="cfg-home-particles">
        <span>首页动效<small>在问候卡里移动鼠标即可互动。样式自动保存，跟随系统减少动态效果。</small></span>
        <span class="switch"><input type="checkbox" role="switch" id="cfg-home-particles" aria-label="首页动效"><span></span></span>
      </label>
      <fieldset id="cfg-home-effects" aria-label="首页动效样式">
        <label><input type="radio" name="home-effect" value="fish"><span>
          <svg viewBox="0 0 32 24" aria-hidden="true"><path d="M8 12Q18 0 30 12Q18 24 8 12L2 18V6Z"/><path d="M22 7Q18 12 22 17"/><circle cx="25" cy="11" r=".9"/></svg>鱼群</span></label>
        <label><input type="radio" name="home-effect" value="bubbles"><span>
          <svg viewBox="0 0 32 24" aria-hidden="true"><circle cx="12" cy="14" r="8"/><circle cx="23" cy="6" r="4"/><circle cx="26" cy="17" r="2"/><path d="M8 13Q8 10 11 10"/></svg>气泡</span></label>
        <label><input type="radio" name="home-effect" value="petals"><span>
          <svg viewBox="0 0 32 24" aria-hidden="true"><path d="M6 21Q2 4 20 2L19 6L24 5Q24 21 6 21ZM6 21L15 12"/><path d="M20 21Q21 15 29 14Q28 21 20 21Z"/></svg>樱花</span></label>
      </fieldset>
      <label for="cfg-resource-mode">资源模式</label>
      <select id="cfg-resource-mode" class="input">
        ${[['eco','节能 · 性能页每 10 秒刷新'],['balanced','均衡 · 性能页每 5 秒刷新'],['performance','高性能 · 性能页每 3 秒刷新']].map(([id,label])=>`<option value="${id}" ${(state.settings?.resourceMode || 'balanced')===id?'selected':''}>${label}</option>`).join('')}
      </select>
      <p class="service-detail">调整后台采样频率、服务状态刷新和辅助进程空闲释放时间，保持 QQ 快速回复优先级。高性能模式关闭主窗口后最多保留 30 秒，托盘可立即释放。</p>
      ${snapshot.harnessAvailable || state.settings?.embeddedHarness ? `<div class="notice">
        <label><input type="checkbox" id="cfg-harness" ${state.settings?.embeddedHarness?'checked':''}> 使用内置 DSH（试用）</label>
        <p>重启回复服务后生效。复杂任务使用${state.settings?.harnessAccount?"DeepSeek 账号授权":"官方快通道密钥，按 API 计费"}。可在「智能体」页切换授权方式。内置会话独立保存，继续使用现有记忆、日记和人格。取消勾选可切回桌面版。</p>
        ${state.settings?.embeddedHarness && api.probeHarness ? '<button type="button" class="btn" id="cfg-check-harness">检查内置连接与 QQ 预设</button><p class="sub" role="status" id="cfg-check-result">会唤醒内置服务，不提交对话。</p>':''}
      </div>`:''}
      <input type="hidden" id="cfg-theme" value="${esc(theme)}" />
      <div class="backup-toolbar" style="margin-bottom:0">
        <button class="btn primary" id="cfg-save-theme" type="button">保存设置</button>
        <span class="backup-hint">仅修改管理器自身设置。</span>
      </div>
    </section>
    <section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>桌面路径设置</h3><span>只写桌面自己的配置，不修改 qq-bridge/config.json</span></div>
      <div class="memory-filters">
        <span class="field-caption">大肥鱼对您的称呼</span><input class="input" id="cfg-ownerTitle" style="min-width:240px" maxlength="16" placeholder="大肥鱼对您的称呼（默认：爸爸）" value="${esc(state.settings?.ownerTitle || '爸爸')}" />
        <span class="field-caption">qq-bridge 目录</span><input class="input" id="cfg-repoRoot" style="min-width:360px" value="${esc(state.settings?.repoRoot || snapshot.paths.repoRoot)}" />
        <span class="field-caption">SnowLuma 目录</span><input class="input" id="cfg-snowlumaRoot" style="min-width:240px" value="${esc(state.settings?.snowlumaRoot || snapshot.paths.snowlumaRoot)}" />
        <span class="field-caption">DSH 可执行文件</span><input class="input" id="cfg-dshExe" style="min-width:360px" value="${esc(state.settings?.dshExe || snapshot.paths.dshExe)}" />
        <button class="btn primary" id="cfg-save-paths" type="button">保存桌面设置</button>
      </div>
      <div id="cfg-path-discovery">${pathDiscoveryPanel()}</div>
      <p class="service-detail">修改后可重新检测环境；不会自动启动或重启任何服务。</p>
    </section>
    <section class="card panel" style="margin-top:14px">
      <div class="section-title"><h3>数据管理</h3><span>只导出桌面配置，不含令牌、API Key 或记忆库</span></div>
      <div class="memory-filters">
        <button class="btn primary" id="cfg-export" type="button">导出桌面配置</button>
        <button class="btn" id="cfg-import" type="button">导入桌面配置</button>
        <button class="btn" id="cfg-export-full" type="button">导出完整数据（人格 + 记忆）</button>
      </div>
      <p class="service-detail">配置文件只包含称呼、路径和启动开关。完整记忆/角色数据请使用「数据备份」。导入会先显示差异，确认后才写入；不会启动或重启服务。</p>
    </section>
    <details class="service-advanced" data-preserve-open="project-readonly"><summary>项目配置 · 端口、开关与路径（只读）</summary>
    <div class="section-title" style="margin-top:16px"><h3>端口</h3><span>来自项目 config.json</span></div>
    <div class="kv-grid">
      <div class="kv"><span>SnowLuma HTTP</span><b>${ports.snowlumaHttp || '—'}</b></div>
      <div class="kv"><span>SnowLuma WS</span><b>${ports.snowlumaWs || '—'}</b></div>
      <div class="kv"><span>DSH 中继</span><b>${ports.dshRelay || '—'}</b></div>
      <div class="kv"><span>桥接控制台</span><b>${ports.console || '—'}</b></div>
    </div>
    <div class="section-title" style="margin-top:18px"><h3>运行开关</h3><span>只显示布尔状态</span></div>
    <div class="kv-grid">
      <div class="kv"><span>人格成长观察模式</span><b>${yes(flags.observeOnly)}</b></div>
      <div class="kv"><span>语音能力</span><b>${yes(flags.voiceEnabled)}</b></div>
      <div class="kv"><span>DSH 允许远程</span><b>${yes(flags.allowRemote)}</b></div>
      <div class="kv"><span>ownerQQ 已配置</span><b>${yes(flags.hasOwnerQQ)}</b></div>
      <div class="kv"><span>SnowLuma 令牌</span><b>${yes(flags.hasSnowlumaToken)}</b></div>
      <div class="kv"><span>控制台令牌</span><b>${yes(flags.hasConsoleToken)}（未配置时自动生成）</b></div>
    </div>
    <div class="section-title" style="margin-top:18px"><h3>长期记忆</h3><span>只读；真实记忆不在这里修改</span></div>
    <div class="kv-grid">
      <div class="kv"><span>记忆自动整理</span><b>${yes(cfg.memory?.ingest && cfg.memory?.extract)}</b></div>
      <div class="kv"><span>检索注入</span><b>${yes(cfg.memory?.retrieval)}</b></div>
      <div class="kv"><span>自动抽取</span><b>${yes(cfg.memory?.extract)}</b></div>
      <div class="kv"><span>消息入库</span><b>${yes(cfg.memory?.ingest)}</b></div>
      <div class="kv"><span>数据库</span><b>${esc(cfg.memory?.dbPath || 'state/memory.db')}</b></div>
      <div class="kv"><span>抽取模型</span><b>${esc(cfg.memory?.model || '—')}</b></div>
    </div>
    <div class="section-title" style="margin-top:18px"><h3>模型与连接（脱敏）</h3><span>只显示是否存在，不显示密钥</span></div>
    <div class="kv-grid">
      <div class="kv"><span>API 主机</span><b>${esc(cfg.memory?.apiHost || '—')}</b></div>
      <div class="kv"><span>API Key</span><b>${cfg.memory?.hasApiKey ? '已配置（隐藏）' : '未配置'}</b></div>
      <div class="kv"><span>ownerQQ</span><b>${cfg.memory?.ownerConfigured ? '已配置（隐藏）' : '未配置'}</b></div>
      <div class="kv"><span>语音</span><b>${cfg.memory?.voiceEnabled ? '开启' : '关闭'}</b></div>
    </div>
    <div class="section-title" style="margin-top:18px"><h3>路径</h3><span>只读</span></div>
    <div class="kv-grid">
      <div class="kv"><span>SnowLuma 主目录</span><b>${esc(paths.snowlumaHome || '—')}</b></div>
      <div class="kv"><span>成长数据库</span><b>${esc(paths.growthDb || 'state/memory.db')}</b></div>
      <div class="kv"><span>语音目录</span><b>${esc(paths.voiceDir || '—')}</b></div>
      <div class="kv"><span>项目根目录</span><b>${esc(snapshot.paths.repoRoot)}</b></div>
    </div></details>`;
}

function pathDiscoveryPanel() {
  const search = state.pathDiscovery;
  const labels = { snowlumaRoot: 'SnowLuma', repoRoot: 'qq-bridge', dshExe: 'DeepSeek Harness' };
  const rows = search.results.map((item, index) => ({ item, index }));
  const row = ({ item, index }) => `
    <div class="installation-result">
      <div>
        ${item.running ? '<span class="tag ok">正在运行</span>' : ''}
        ${item.hasData ? '<span class="tag">已有配置</span>' : ''}
        <span class="installation-path">${esc(item.location)}</span>
      </div>
      <button class="btn" type="button" data-use-installation="${index}">填入路径</button>
    </div>`;
  const groups = Object.entries(labels).map(([key, label]) => {
    const [first, ...others] = rows.filter(({ item }) => item.key === key);
    if (!first) return '';
    return `<section class="installation-group"><h4>${label}</h4>
      ${row(first)}
      ${others.length ? `<details><summary>其他候选（${others.length}）</summary>${others.map(row).join('')}</details>` : ''}
    </section>`;
  });
  const canFillRunning = Object.keys(labels).some((key) => search.results.filter((item) => item.key === key && item.running).length === 1);
  return `
    <div class="backup-toolbar">
      <button class="btn" id="cfg-find-installations" type="button" ${search.busy ? 'disabled' : ''}>${search.busy ? '正在查找…' : '查找已有安装'}</button>
      <button class="btn ghost" id="cfg-search-folder" type="button" ${search.busy ? 'disabled' : ''}>选择文件夹查找</button>
      ${canFillRunning ? '<button class="btn" id="cfg-use-running" type="button">填入正在运行的路径</button>' : ''}
    </div>
    <p class="backup-hint" id="cfg-discovery-status" role="status">${esc(search.message || '')}</p>
    ${groups.join('')}
  `;
}
