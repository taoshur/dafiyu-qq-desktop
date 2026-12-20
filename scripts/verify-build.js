'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.resolve(root, process.argv[2] || 'dist');
const checks = [
  ['installer', path.join(output, 'Dafiyu-Control-Center-Setup.exe')],
  ['unpacked app', path.join(output, 'win-unpacked', 'Dafiyu Control Center.exe')],
  ['bundled qq-bridge', path.join(output, 'win-unpacked', 'resources', 'qq-bridge', 'package.json')],
  ...['engine.json', 'cover_rvc_v4.py', 'cover.py', 'cover_transitions.py', 'README.md', 'requirements.txt',
    'dafiyu_render_1219/__init__.py', 'dafiyu_render_1219/synth.py', 'dafiyu_render_1215/sing.py'].map(file =>
    ['public engine ' + file, path.join(output, 'win-unpacked', 'resources', 'singing', file)]),
  ...['diary.js', 'owner-cover-request.js', 'gequhai-browser.js', 'dafiyu-cover.js', 'music-source.js', 'send-cover-file.js'].map((file) =>
    ['bundled singing ' + file, path.join(output, 'win-unpacked', 'resources', 'qq-bridge', 'src', file)]),
  ['Memory V4 recall', path.join(output, 'win-unpacked', 'resources', 'qq-bridge', 'src', 'memory', 'recall-v4.js')],
  ['Bilibili MCP', path.join(output, 'win-unpacked', 'resources', 'qq-bridge', 'tools', 'bilibili-mcp', 'mcp_server.py')],
  ['license', path.join(root, 'LICENSE')],
  ['third party notices', path.join(root, 'THIRD_PARTY_NOTICES.md')]
];

const missing = checks.filter(([, file]) => !fs.existsSync(file)).map(([name, file]) => `${name}: ${file}`);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (!pkg.build?.extraResources?.some((item) => item.to === 'qq-bridge')) missing.push('package.json: qq-bridge extraResources missing');
const resources = path.join(output, 'win-unpacked', 'resources');
for (const folder of ['singing', 'qq-bridge', 'SnowLuma', 'douyin']) {
  const base = path.join(resources, folder);
  if (!fs.existsSync(base)) { missing.push('missing ' + folder); continue; }
  for (const file of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
    const rel = path.relative(base, path.join(file.parentPath, file.name)).split(path.sep).join('/');
    if (/^(state|audio|node_modules|backups|config|data|logs)(\/|$)|^(config\.json|console-token)$/.test(rel) ||
        /\.(wav|mp3|m4a|flac|pth|onnx|safetensors|gguf|db|log|pyc|pem|key)$/i.test(rel) ||
        (folder === 'singing' && file.isFile() && !/\.py$|^(engine\.json|README\.md|requirements\.txt)$/.test(rel))) {
      missing.push('unexpected bundled asset ' + folder + '/' + rel);
    }
  }
}
const secrets = [];
for (const file of ['package.json', 'README.md', 'LICENSE']) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  if (/SUPER-SECRET|BEGIN PRIVATE KEY|password\s*[:=]\s*\S+/i.test(text)) secrets.push(file);
}
if (secrets.length) missing.push(`secret-like content: ${secrets.join(', ')}`);

if (missing.length) {
  console.error('[verify-build] FAIL');
  for (const item of missing) console.error(` - ${item}`);
  process.exit(1);
}
console.log(`[verify-build] OK version=${pkg.version} checks=${checks.length}`);
