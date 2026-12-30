function diaryDateLabel(date) {
  const raw = String(date || '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return raw;
  return `${m[1]} 年 ${Number(m[2])} 月 ${Number(m[3])} 日`;
}

function diaryWeekday(date) {
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
}

function diaryDateParts(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return { day: '', month: '' };
  return { day: m[3], month: `${Number(m[2])} 月` };
}

// Blank lines are separators, never additional paragraphs with their own height.
function diaryParagraphs(body) {
  return String(body ?? '').split(/\r\n?|\n/).filter(line => line.trim())
    .map(line => `<p>${esc(line)}</p>`).join('');
}

function diaryPage() {
  const d = state.diary || {};
  const entries = Array.isArray(d.entries) ? d.entries : [];
  const detail = d.detail;
  const selected = d.date || entries[0]?.date || '';
  const rows = entries.map((entry) => {
    const parts = diaryDateParts(entry.date);
    return `
      <button class="diary-date ${entry.date === selected ? 'is-active' : ''}" data-diary-date="${esc(entry.date)}" type="button">
        <span class="diary-date-day">${esc(parts.day)}</span>
        <span class="diary-date-meta">
          <b>${esc(parts.month)}</b>
          <small>${esc(diaryWeekday(entry.date))}${entry.mood?.length ? ` · ${entry.mood.map((m) => esc(m)).join(' / ')}` : ''}</small>
        </span>
      </button>`;
  }).join('');
  const mood = Array.isArray(detail?.mood) ? detail.mood.filter(item => String(item ?? "").trim()) : [];
  const highlights = Array.isArray(detail?.highlights) ? detail.highlights.filter(item => String(item ?? "").trim()) : [];
  return `
    <div class="diary-shell">
      <aside class="card diary-side">
        <div class="diary-side-head">
          <div>
            <span class="diary-kicker">私人日记</span>
            <h3>日记 <small>${entries.length} 篇</small></h3>
          </div>
        </div>
        <div class="diary-toggle">
          <div class="diary-toggle-copy">
            <b>允许大肥鱼自己写日记</b>
            <span class="diary-toggle-state ${d.enabled ? 'on' : 'off'}">${d.enabled ? '已开启' : '已关闭'}</span>
          </div>
          <label class="switch" title="${d.enabled ? '关闭日记' : '开启日记'}">
            <input id="diary-enabled-toggle" type="checkbox" ${d.enabled ? 'checked' : ''} aria-label="允许大肥鱼自己写日记">
            <span></span>
          </label>
        </div>
        <p class="diary-side-note">写不写、写什么、写多长，都由大肥鱼自己决定。更改开关后需重启 QQ Bridge。</p>
        <div class="diary-dates" data-scroll-key="diary-dates">${rows || `
          <div class="diary-side-empty">
            <span class="diary-side-empty-mark">○</span>
            <b>还没有日记</b>
            <p>等大肥鱼自己想写时，这里就会出现第一篇日记。</p>
          </div>`}</div>
        ${entries.length ? '<button class="btn ghost diary-refresh" id="diary-refresh" type="button">刷新</button>' : ''}
      </aside>
      <article class="card diary-paper" tabindex="0" aria-label="日记阅读区" data-scroll-key="diary-${esc(detail?.date || '')}">
        ${detail ? `
          <header class="diary-paper-head">
            <div class="diary-heading">
              <div class="diary-byline">
                <span class="diary-stamp">
                  <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
                    <rect x="2.5" y="4" width="15" height="13.5" rx="3"/><path d="M6 2v4m8-4v4M3 8.5h14m-11 4h2"/>
                  </svg>
                  ${esc([diaryDateLabel(detail.date),diaryWeekday(detail.date)].filter(Boolean).join(' · '))}
                </span>
                ${mood.length ? `<div class="diary-moods">${mood.map((m) => `<span class="tag mem">${esc(m)}</span>`).join('')}</div>` : ''}
              </div>
              <h2>${esc(detail.title || '无题')}</h2>
            </div>
            <svg class="diary-fish" viewBox="0 0 128 72" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <g opacity=".5"><path d="M7 56q9-4 18 0t18 0m42 0q9-4 18 0t18 0M31 63h10m43 0h14"/><ellipse cx="64" cy="55" rx="22" ry="3.5"/></g>
              <g transform="rotate(-19 65 32)">
                <path d="M46 32C52 18 69 13 82 20Q96 28 86 39C77 50 56 48 46 34Q41 42 32 41Q37 33 32 24Q41 24 46 32Z" fill="var(--teal-soft)"/>
                <path d="M58 21q3-7 13-8l-1 5M65 34q-6 0-9 3 5 4 10 1M80 36q3 3 6 0"/>
                <circle cx="77" cy="28" r="1.8" fill="currentColor" stroke="none"/>
              </g>
              <circle cx="99" cy="18" r="2.6"/><circle cx="107" cy="8" r="1.3"/>
              <path d="M26 16v8m-4-4h8M103 37v6m-3-3h6" opacity=".75"/>
            </svg>
          </header>
          <div class="diary-body">${diaryParagraphs(detail.body)}</div>
          ${highlights.length ? `<section class="diary-highlights">
            <h3><svg width="15" height="16" viewBox="0 0 16 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M3 16V3q0-1 1-1h8q1 0 1 1v13l-5-3.5Z"/></svg>当天片段</h3>
            <ul>${highlights.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
          </section>` : ''}
          <footer class="diary-meta">
            <span>消息 ${Number(detail.source_messages) || 0}</span>
            <span>事件 ${Number(detail.source_events) || 0}</span>
            <span>事实 ${Number(detail.source_facts) || 0}</span>
            <span class="diary-updated">更新于 ${esc(fmtTime(detail.updated_at))}</span>
          </footer>` : `
          <div class="diary-empty">
            <div class="diary-empty-mark">✎</div>
            <h2>今天还没有日记</h2>
            <p>大肥鱼想写的时候，会自己留下一篇。<br>不会每天打卡，也不会自动发到 QQ。</p>
            <button class="btn" id="diary-refresh" type="button">刷新看看</button>
          </div>`}
      </article>
    </div>`;
}
