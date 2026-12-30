function chatPage() {
  if(!state.chatSettings)return '<section class="card panel">没有读到模型配置。<button type="button" class="btn" data-open-page="chat">重新读取</button></section>';
  return `
    <section class="card panel chat-settings-card" style="margin-top:14px">
      <div class="section-title"><h3>聊天设置</h3><span>私聊和群聊优先使用快速通道</span></div>
      ${(() => {
        const chat = state.chatSettings || {};
        const models = Array.isArray(state.chatModels) && state.chatModels.length ? state.chatModels : [chat.model || 'deepseek-chat'];
        const selected = chat.model || models[0];
        return `
          <div class="chat-toggle-bar">
            <div class="chat-toggle-copy">
              <div class="chat-toggle-title"><b>快速通道</b><span class="chat-toggle-state ${chat.enabled !== false ? 'on' : 'off'}">${chat.enabled !== false ? '已开启' : '已关闭'}</span></div>
              <small>普通短消息优先快速回复，复杂任务交给智能体。</small>
            </div>
            <label class="chat-switch" aria-label="快速通道开关">
              <input id="chat-fast-enabled" type="checkbox" ${chat.enabled !== false ? 'checked' : ''}>
              <span class="chat-switch-track"><span></span></span>
            </label>
          </div>
          <details class="chat-connection" data-preserve-open="chat-connection" ${chat.hasApiKey?'':'open'}>
           <summary>模型与连接 · ${esc(selected)} · ${chat.hasApiKey?'已保存密钥':'待配置密钥'}</summary>
           <div class="chat-form-grid">
            <label class="chat-field">
              <span>Base URL</span>
              <input id="chat-base-url" type="text" value="${esc(chat.baseUrl || 'https://api.deepseek.com')}" placeholder="https://api.deepseek.com" spellcheck="false">
              <small>OpenAI 兼容接口，检测模型时会请求 /models。</small>
            </label>
            <label class="chat-field">
              <span>API Key</span>
              <input id="chat-api-key" type="password" placeholder="${chat.hasApiKey ? '已配置，留空保留' : 'sk-...'}" autocomplete="off" spellcheck="false">
              <small>${chat.hasApiKey ? '已保存密钥；只有填写新值才会替换。' : '只保存在本机 qqbridge config.json。'}</small>
            </label>
            <div class="chat-field chat-field-wide">
              <span>模型</span>
              <div class="chat-model-row">
                <select id="chat-model">${models.map((m) => `<option value="${esc(m)}" ${m === selected ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
                <button class="btn" id="chat-detect-models" type="button" ${state.chatModelsBusy ? 'disabled' : ''}>${state.chatModelsBusy ? '检测中…' : '检测模型'}</button>
              </div>
              <small id="chat-model-hint">${state.chatModelsError ? esc(state.chatModelsError) : '填写 Base URL / API Key 后检测可用模型。'}</small>
            </div>
          </div>
          </details>
           <div class="backup-toolbar" style="margin-bottom:0">
             <button class="btn primary" id="chat-save" type="button">保存聊天设置</button>
            <span class="backup-hint">重启回复服务后生效。关闭快通道后，后台摘要仍会使用这组 API 配置。</span>
          </div>`;
      })()}
    </section>
  `;
}
function friendsPage() {
  if(!state.friendSettings)return '<section class="card panel">没有读到好友设置。<button type="button" class="btn" data-open-page="friends">重新读取</button></section>';
  return `
    <section class="card panel friend-settings-card" style="margin-top:14px">
      <div class="section-title"><h3>好友申请</h3><span>通过后加入私聊白名单</span></div>
      ${(() => {
        const friend = state.friendSettings || { autoApprove: false, maxPerDay: 5 };
        return `
          <div class="friend-auto-row">
            <div class="friend-auto-copy">
              <div class="chat-toggle-title"><b>自动通过安全好友申请</b><span class="chat-toggle-state ${friend.autoApprove ? 'on' : 'off'}">${friend.autoApprove ? '已开启' : '已关闭'}</span></div>
              <small>只通过带正常验证消息、不含风险词的申请；通过后立即加入私聊白名单。</small>
            </div>
            <label class="chat-switch" aria-label="自动通过安全好友申请">
              <input id="friend-auto-approve" type="checkbox" ${friend.autoApprove ? 'checked' : ''}>
              <span class="chat-switch-track"><span></span></span>
            </label>
          </div>
          <div class="friend-fields">
            <label class="chat-field">
              <span>每天最多自动通过</span>
              <input id="friend-auto-max" type="number" min="1" step="1" value="${esc(friend.maxPerDay)}">
              <small>超过上限后，新申请仍交给大肥鱼判断。</small>
            </label>
            <p class="friend-note">空验证消息、广告、验证码、转账、兼职、外链等会直接留给人工处理。已经是好友的人仍会按原逻辑自动补进白名单。</p>
          </div>
          <div class="backup-toolbar" style="margin-bottom:0">
            <button class="btn primary" id="friend-save" type="button">保存好友设置</button>
            <span class="backup-hint">修改后需重启回复服务 生效。</span>
          </div>`;
      })()}
    </section>
  `;
}
