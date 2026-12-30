'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'), res=path.join(root,'stage/resources');
const main=path.join(res,'compat/src/main'), ui=path.join(root,'ui'), snow=path.join(res,'SnowLuma');
const inputs=path.join(root,'target/full-input'), offline=path.join(res,'offline');
const node=path.join(snow,'node.exe');
function edit(file,changes){
 let s=fs.readFileSync(file,'utf8').replaceAll('\r\n','\n');
 for(const [from,to] of changes){
  const next=s.replace(from,()=>to);
  assert.notEqual(next,s,'Stale patch '+file+' '+from);
  s=next;
 }
 fs.writeFileSync(file,s);
 execFileSync(node,['--check',file],{windowsHide:true});
}
function bytes(dir){
 return fs.readdirSync(dir,{recursive:true,withFileTypes:true}).reduce((n,e)=>e.isFile()?n+fs.statSync(path.join(e.parentPath,e.name)).size:n,0);
}
const bridge=path.join(res,'qq-bridge');
assert.equal(require(path.join(snow,'release.json')).version,'2.4.0');
require('./snow-runtime.cjs').check(snow);
fs.mkdirSync(offline);
const standard=process.argv.includes('--standard');
if(standard)fs.copyFileSync(path.join(__dirname,'dsh-setup.cjs'),path.join(offline,'dsh-setup.cjs'));
const bundled=standard?['MicrosoftEdgeWebview2Setup.exe']:['DeepSeekHarness-Setup.exe','WebView2-x64.exe'];
for(const f of [...bundled,'Node-LICENSE.txt']) fs.copyFileSync(path.join(inputs,f),path.join(offline,f));
fs.cpSync(process.env.DF_PY_HOME,path.join(res,'python'),{recursive:true,filter:f=>require('./runtime-files.cjs').python(process.env.DF_PY_HOME,f)});
let readme=fs.readFileSync(path.join(__dirname,'full-readme.md'),'utf8');
if(standard)readme=readme.replace('Rust 完整版','Rust 标准完整版')
 .replace('系统缺少 WebView2 时会调用内置的微软安装程序。','系统缺少 WebView2 时会提示联网安装。也可以稍后运行 resources/offline/MicrosoftEdgeWebview2Setup.exe。')
 .replace(/^3\. 需要 DeepSeek Harness.*$/m,'3. 带内置 DSH 的版本可直接在「智能体」中选择账号或 API。需要单独使用桌面版时，可从 https://deepseek.com/harness/ 下载安装并登录。')
 .replace('Python、WebView2 和可选 DSH 安装程序','Python 和 WebView2 在线引导程序。完整 WebView2 和桌面版 DSH 按需联网下载');
fs.writeFileSync(path.join(offline,'README.md'),readme);
edit(path.join(res,'compat/worker.cjs'),[
 ["process.resourcesPath = path.join(__dirname, '..');", "process.resourcesPath = path.join(__dirname, '..');\nprocess.env.DAFIYU_DOUYIN_PYTHON ||= path.join(process.resourcesPath,'python','python.exe');"]
]);
edit(path.join(main,'douyin/adapters/python.js'),[
 ['let base = \'\';',"const embedded=process.env.DAFIYU_DOUYIN_PYTHON;\n  if (embedded && await hasDeps(embedded)) return {ok:true,python:embedded,action:'bundled'};\n  let base = '';"]
]);
edit(path.join(res,'douyin/lib/paths.mjs'),[
 ['export function venvPython(home = homeDir()) {','export function venvPython(home = homeDir()) {\n  if (process.env.DAFIYU_DOUYIN_PYTHON) return process.env.DAFIYU_DOUYIN_PYTHON;']
]);
const notices=path.join(res,'THIRD_PARTY_NOTICES.md');
fs.writeFileSync(notices,fs.readFileSync(notices,'utf8').replace('This repository does not bundle DSH; it is an external application.','The full Windows installer includes the original DeepSeek Harness setup program. Installation and login are optional, separate steps.')+'\n## Offline components\n\nThe Microsoft Edge WebView2 Evergreen Standalone Installer is provided for systems missing the runtime. The Node.js license is in offline/Node-LICENSE.txt. See python/LICENSE.txt and Lib/site-packages for Python and package licenses.\n');
edit(path.join(ui,'pages/bilibili.js'),[
 [/2\. 需要安装依赖时.*/,'2. 可沿用现有 Python 环境。完整版已提供所需依赖，解释器位于管理器安装目录下的 resources/python/python.exe，配置时请使用实际绝对路径。'],
 [/<li>在 qq-bridge 下创建独立 venv.*?<\/li>/,'<li>可沿用现有 Python 环境，或使用管理器安装目录下的 <code>resources/python/python.exe</code>，已包含 B 站工具依赖。</li>']
]);
const cat=path.join(main,'install-catalog.js');
edit(cat,[
 [/version: 'v2\.2\.1',[\s\S]*?size: 43015802,/,"version: 'v2.4.0',\n  kind: 'binary-zip',\n  offlineRuntime: true,\n  url: null,\n  sha256: null,\n  size: "+bytes(snow)+","],
 ["version: 'v0.2.0-r4-custom.10'","version: 'v0.2.0-r4-custom.10 + Rust 4.15.0'"],
 ['size: 3802044','size: '+bytes(bridge)],
 ['steps: item.bundled',"steps: item.offlineRuntime ? ['check', 'copy', 'verify'] : item.bundled"],
 [/reason: '官方仓库没有提供.*?'/,"reason: '运行安装目录下 resources/offline/DeepSeekHarness-Setup.exe 并完成首次登录。'"]
]);
edit(path.join(main,'install-task.js'),[
 ["if (item.bundled) {", "if (item.offlineRuntime && item.id === 'snowluma') {\n        setStatus(TASK_STATUS.INSTALLING,'复制内置 SnowLuma 2.4.0');\n        const result=require('./bundled-snowluma').provisionBundledSnowLuma(target);\n        if (!result.copied) throw new Error(result.reason || '目标已存在');\n      } else if (item.bundled) {"]
]);
edit(path.join(main,'environment.js'),[
 ["commandOnPath('python')","runCommand(process.env.DAFIYU_DOUYIN_PYTHON || 'python', ['--version'])"],
 ["pythonProbe.ok ? 'ok' : 'ok'","pythonProbe.ok ? 'ok' : 'warn'"],
 ['不是本项目的运行依赖','完整版内置抖音和 B 站工具所需依赖'],
 ['安装包内已带 qq-bridge 源码，可直接一键安装；需要本机 Node/npm','安装包内含 QQ Bridge、Node 和依赖，可直接安装到空目录'],
 ['仅 qq-bridge 自动安装源码依赖时需要','内置 QQ Bridge 已带离线依赖'],
 ['本安装器使用 GitHub zip，不要求 Git','本地安装不要求 Git'],
 ['可从 SnowLuma 官方 Releases 自动下载安装；下载前必须接受官方 LICENSE/EULA','阅读并接受官方 LICENSE/EULA 后，从本地安装 SnowLuma 2.4.0'],
 ['使用官方安装包安装 DSH；本安装器不提供自动安装','打开安装目录的 resources/offline/DeepSeekHarness-Setup.exe 安装 DSH']
]);
edit(path.join(ui,'app.js'),[
 [/将从 SnowLuma 官方 GitHub Releases 下载.*?。/,'将内置的 SnowLuma 2.4.0 Windows x64 版复制到目标目录。'],
 [/下载的是官方未修改完整发行版.*?。/,'保留官方原始文件。目标目录须为空，已有部署请直接接入。']
]);
edit(path.join(ui,'pages/setup.js'),[
 ['先检查我的 Windows 版本、CPU 架构、Node/npm/Git 版本，并说明是否满足。','先检查 Windows 版本、CPU 架构和已有组件。完整版提供独立运行环境。'],
 ['官方完整包','内置 2.4.0'],['下载的是官方未修改完整发行版','使用内置的官方未修改发行版'],
 [/3\. SnowLuma 只能下载.*/,'3. 接受官方 LICENSE/EULA 后，可从本地安装 SnowLuma 2.4.0。'],
 [/- SnowLuma：https:.*/,'- SnowLuma 2.4.0 随包提供，保留官方 LICENSE/EULA。'],
 [/3\. SnowLuma 只能在.*/,'3. 使用内置原版 SnowLuma 前请确认 LICENSE/EULA。DSH 安装包位于 resources/offline，需本人登录。']
]);
if(standard){
 const reason='如需安装 DeepSeek Harness，请访问 https://deepseek.com/harness/ 下载 Windows 版并完成登录。';
 edit(cat,[['运行安装目录下 resources/offline/DeepSeekHarness-Setup.exe 并完成首次登录。',reason]]);
 edit(path.join(main,'environment.js'),[['打开安装目录的 resources/offline/DeepSeekHarness-Setup.exe 安装 DSH',reason]]);
 edit(path.join(ui,'pages/setup.js'),[['DSH 安装包位于 resources/offline，需本人登录。','DSH 可由安装器按需下载，需本人登录。']]);
 fs.writeFileSync(notices,fs.readFileSync(notices,'utf8')
 .replace('The full Windows installer includes the original DeepSeek Harness setup program.', 'DeepSeek Harness is downloaded from its official website on request.')
 .replace('Evergreen Standalone Installer','Evergreen Bootstrapper'));
}
const {catalogFor}=require(cat);
fs.writeFileSync(path.join(root,'catalog.tmp'),JSON.stringify(Object.fromEntries(['bridge','snowluma','dsh'].map(id=>[id,catalogFor(id)]))));
console.log('Offline distribution prepared',bytes(res),'bytes');

require('./startup-assets.cjs')(ui);
