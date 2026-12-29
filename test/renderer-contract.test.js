'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const renderer = path.join(__dirname, '..', 'src', 'renderer');
const pages = fs.readdirSync(path.join(renderer, 'pages')).filter((name) => name.endsWith('.js'));
const app = fs.readFileSync(path.join(renderer, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');

test('renderer page scripts are all loaded before app.js', () => {
  for (const name of pages) {
    assert.ok(html.includes(`pages/${name}`), `index.html missing pages/${name}`);
    assert.ok(html.indexOf(`pages/${name}`) < html.indexOf('app.js'), `${name} must load before app.js`);
  }
  assert.ok(fs.readFileSync(path.join(renderer, 'core', 'format.js'), 'utf8').includes('function fmtSize'));
  assert.ok(html.includes('core/format.js'));
});

test('renderer page entry points and PAGE_META remain defined', () => {
  assert.ok(app.includes('const PAGE_META = {'), 'PAGE_META missing');
  for (const name of ['overview', 'servicesPage', 'environmentPage', 'setupPage', 'embedPage', 'startupPage', 'logsPage', 'envPage', 'configPage', 'memoryPage', 'biliPage', 'backupsPage', 'aboutPage']) {
    const sources = [app, ...pages.map((file) => fs.readFileSync(path.join(renderer, 'pages', file), 'utf8'))];
    assert.ok(sources.some((source) => source.includes(`function ${name}(`)), `${name} missing`);
  }
});


test('select interactions are driven by change, not the opening click', () => {
  const clickStart = app.indexOf("document.addEventListener('click'");
  const changeStart = app.indexOf("document.addEventListener('change'");
  assert.ok(clickStart >= 0 && changeStart > clickStart);
  const clickHandler = app.slice(clickStart, changeStart);
  const changeHandler = app.slice(changeStart);
  assert.ok(clickHandler.includes("closest('select')"), 'click handler must ignore native selects');
  assert.ok(!clickHandler.includes("memory-sort"), 'memory sort must not refresh on click');
  assert.ok(changeHandler.includes("memory-sort"), 'memory sort must react on change');
});


test('memory page exposes the MaiBot import entry point', () => {
  const memory = fs.readFileSync(path.join(renderer, 'pages', 'memory.js'), 'utf8');
  assert.ok(memory.includes('memory-maibot-import'));
  assert.ok(app.includes('importMaiBotMemory'));
  assert.ok(app.includes('memoryMaiBotImport'));
});


test('native select options have readable light-popup colors', () => {
  const css = fs.readFileSync(path.join(renderer, 'styles.css'), 'utf8');
  assert.ok(css.includes('.input option'));
  assert.ok(css.includes('color: #111'));
  assert.ok(css.includes('background: #fff'));
});


test('guided tour is loaded before app and covers the first-run flow', () => {
  assert.ok(html.indexOf('components/guide.js') < html.indexOf('app.js'));
  assert.ok(html.includes('guide-root'));
  const guide = fs.readFileSync(path.join(renderer, 'components', 'guide.js'), 'utf8');
  assert.ok(guide.includes('GUIDE_STEPS'));
  assert.ok(guide.includes('请点击高亮位置'));
  assert.ok(app.includes('renderGuide(state)'));
  assert.ok(app.includes('startGuide'));
  assert.ok(fs.readFileSync(path.join(renderer, 'pages', 'about.js'), 'utf8').includes('guide-start'));
});


test('UX structure keeps overview actions, config labels and memory split', () => {
  const overview = fs.readFileSync(path.join(renderer, 'pages', 'overview.js'), 'utf8');
  const config = fs.readFileSync(path.join(renderer, 'pages', 'config.js'), 'utf8');
  const css = fs.readFileSync(path.join(renderer, 'styles.css'), 'utf8');
  assert.ok(overview.includes('overview-next'));
  assert.ok(overview.includes('newbie-bar'));
  assert.ok(config.includes('field-caption'));
  assert.ok(app.includes('layoutMemorySplit'));
  assert.ok(css.includes('.memory-split'));
});


test('config data management and services summary are wired', () => {
  const config = fs.readFileSync(path.join(renderer, 'pages', 'config.js'), 'utf8');
  const services = fs.readFileSync(path.join(renderer, 'pages', 'services.js'), 'utf8');
  assert.ok(config.includes('cfg-export'));
  assert.ok(config.includes('cfg-import'));
  assert.ok(services.includes('control-start-all'));
  assert.ok(app.includes('exportDesktopConfig'));
  assert.ok(app.includes('startAllServices'));
});


test('theme, guide targets and Bilibili polish are wired', () => {
  const config = fs.readFileSync(path.join(renderer, 'pages', 'config.js'), 'utf8');
  const css = fs.readFileSync(path.join(renderer, 'styles.css'), 'utf8');
  const guide = fs.readFileSync(path.join(renderer, 'components', 'guide.js'), 'utf8');
  assert.ok(config.includes('cfg-theme'));
  assert.ok(css.includes('html[data-theme="light"]'));
  assert.ok(guide.includes('data-guide-target="services-nav"'));
  assert.ok(app.includes('polishBiliTable'));
});


test('candidate detail fetches evidence batch instead of using list shortcut', () => {
  assert.ok(app.includes("row?.type !== 'candidate'"));
});


test('light theme active navigation remains readable', () => {
  const css = fs.readFileSync(path.join(renderer, 'styles.css'), 'utf8');
  assert.ok(css.includes('html[data-theme="light"] .nav-item.is-active'));
});


test('retired update checks and downloads have no UI or preload channel', () => {
  const preload = fs.readFileSync(path.join(renderer, '../preload/index.js'), 'utf8');
  assert.doesNotMatch(fs.readFileSync(path.join(renderer,'styles.css'),'utf8'), /\.(?:update-panel|update-metrics|update-status|migration-diff)\b/);
  assert.doesNotMatch(preload, /'(update|component):(check|download|update|status)'/);
  assert.doesNotMatch(app, /refreshUpdate|refreshComponent|componentUpdate|updateDownload|notifiedVersion/);
  for (const file of ['backups.js','about.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(renderer,'pages',file),'utf8'), /updatePanel|componentPanel|component-live/);
  }
});

test('home uses daily metrics without fetching the old activity preview', () => {
  const overview=fs.readFileSync(path.join(renderer,'pages','overview.js'),'utf8');
  assert.ok(overview.includes('home-tokens') && overview.includes('home-cost'));
  assert.ok(!app.includes('loadRecentLog') && !overview.includes('recent-log'));
});


test('diary page and manager toggle are wired', () => {
  const diary = fs.readFileSync(path.join(renderer, 'pages', 'diary.js'), 'utf8');
  assert.ok(diary.includes('diary-enabled-toggle'));
  assert.ok(app.includes('refreshDiary'));
  assert.ok(app.includes('diarySetEnabled'));
});

test('diary reader collapses blank lines without changing the saved text', () => {
  const { runInNewContext } = require('node:vm');
  const source = ['core/format.js', 'pages/diary.js']
    .map(name => fs.readFileSync(path.join(renderer, name), 'utf8')).join('\n');
  const render = detail => runInNewContext(source + '\ndiaryPage()', { state: { diary: { detail } } });
  const body = '  开头\r\n \r\n\r\n第二段\n\n<em>第三段</em>\r';
  const detail = { date: '2026-12-27', title: '<标题>', body, mood: [' '], highlights: [] };
  const page = render(detail);
  assert.ok(page.includes('<div class="diary-body"><p>  开头</p><p>第二段</p><p>&lt;em&gt;第三段&lt;/em&gt;</p></div>'));
  assert.ok(page.includes('<h2>&lt;标题&gt;</h2>'));
  assert.strictEqual(detail.body, body);
  assert.doesNotMatch(page, /diary-moods|diary-highlights/);
  const filled = render({ ...detail, mood: ['开心'], highlights: ['<片段>', ' '] });
  assert.match(filled, /class="diary-moods".*开心/);
  assert.ok(filled.includes('<ul><li>&lt;片段&gt;</li></ul>'));
  assert.match(render(null), /class="diary-empty"/);
});

test('diary refresh keeps both scroll positions, changing date resets only the reader', () => {
  const { runInNewContext } = require('node:vm');
  const source = ['core/format.js', 'pages/diary.js']
    .map(name => fs.readFileSync(path.join(renderer, name), 'utf8')).join('\n');
  const state = { page: 'diary', diary: { detail: { date: '2026-12-27' } } };
  const panels = [];
  const view = { querySelector: () => null, querySelectorAll: selector =>
    selector.includes('[data-scroll-key]') ? panels : [] };
  const context = { state, window: {}, document: { getElementById: () => view } };
  const helpers = app.slice(app.indexOf('const viewScrollSelector'), app.indexOf('function normalizeMemoryReviewSession'));
  const { diaryPage, captureViewState, restoreViewState } = runInNewContext(
    source + '\n' + helpers + '\n({ diaryPage, captureViewState, restoreViewState })', context);
  function render() {
    const saved = captureViewState();
    panels.length = 0;
    for (const [, scrollKey] of diaryPage().matchAll(/data-scroll-key="([^"]+)"/g)) {
      panels.push({ dataset: { scrollKey }, scrollTop: 0, scrollLeft: 0 });
    }
    restoreViewState(saved);
  }
  render();
  panels[0].scrollTop = 140;
  panels[1].scrollTop = 960;
  render();
  assert.deepStrictEqual(panels.map(p => p.scrollTop), [140, 960]);
  state.diary.detail.date = '2026-12-26';
  render();
  assert.deepStrictEqual(panels.map(p => p.scrollTop), [140, 0]);
});
