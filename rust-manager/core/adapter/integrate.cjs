// Install the host adapters in the generated runtime only.
module.exports=({change,desktop,link,fs,path,root})=>{
  const src = path.join(root, 'stage/resources/qq-bridge/src');
  fs.copyFileSync(path.join(src,'mcp-host-server.js'),path.join(src,'mcp-host-legacy.js'));
  fs.copyFileSync(path.join(__dirname,'host.js'),path.join(src,'mcp-host-server.js'));
  fs.copyFileSync(path.join(__dirname,'tool-host.js'),path.join(src,'tool-host.js'));
  for(const file of ['mcp-snowluma-safe.js','mcp-android.js','mcp-web-search-safe.js']){
    change(file,[
      ["import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';","import { McpServer, StdioServerTransport } from './tool-host.js';"],
      ["import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';",""]
    ]);
  }
  change('bridge.js',[
    ['const sessionCore = null;', 'const sessionCore = core;'],
    ['const fastCore = null;', 'const fastCore = core;'],
    ['snowluma: snowlumaHealthSnapshot(),','nativeCore: core?.coreVersion() || null, fastTimings: fastMetrics?.snapshot() || null, fastStats: {...fastStats},\n            snowluma: snowlumaHealthSnapshot(),']
  ]);
  change('memory/worker.js',[
    ['const approvalCore = null;', "import {core as approvalCore} from '../native.js';"]
  ]);
  change('memory/hook.js',[
    [/^/, "import {core as writerCore} from '../native.js';\n"],
    ['ensureExtractSchema(db);', "ensureExtractSchema(db);\n  const location=db.location?.();\n  if(writerCore?.MessageWriter && location && location!==':memory:') {try{writer=new writerCore.MessageWriter(location);}catch{writer=null;}}"],
    ['const retryCore = null;', 'const retryCore = writerCore;'],
    ['let db = null;', 'let db = null, writer = null;'],
    ['const r = ingestMessage(d, entry);', 'const r = ingestMessage(d, entry, writer);']
  ]);
  change(desktop+'douyin/rate-limit.js',[
    link('../../../../'),
    [/function isQuietNow\(date = new Date\(\), quietHours = \[\]\) \{[\s\S]+?\n\}/,
     'function isQuietNow(date = new Date(), quietHours = []) { return native.quietNow(date.getHours()*60+date.getMinutes(),Array.isArray(quietHours)?quietHours.map(String):[]); }']
  ]);
  require('./logic.cjs')({change,desktop});
  change(path.join(root,'ui/app.js'),[
    ['将把安装包内置的 qq-bridge v0.2.1-r1 源码复制到目标目录，然后运行 npm install。','将复制 QQ Bridge、Rust 原生模块和离线依赖，并用内置 Node 验证。']
  ]);
  change(path.join(root,'ui/pages/setup.js'),[
    [/4\. qq-bridge 使用官方源码；npm .+/, '4. QQ Bridge 随附 Rust 原生模块和运行依赖，请安装到空目录。'],
    [/- qq-bridge：https:.+/, '- QQ Bridge 随包提供，含 Rust 模块和离线依赖。已有部署请在安装向导中选择「接入已有机器人」。'],
    [/4\. qq-bridge 可以指导下载.+/,'4. 用管理器安装内置 QQ Bridge，核对控制台显示的桥接版本。']
  ]);
}
