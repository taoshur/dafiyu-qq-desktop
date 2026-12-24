// Install the host adapters in the generated runtime only.
module.exports=({change,desktop,link,fs,path,root})=>{
  change('bridge.js',[
    ['snowluma: snowlumaHealthSnapshot(),','nativeCore: core?.coreVersion() || null,\n            snowluma: snowlumaHealthSnapshot(),']
  ]);
  change(desktop+'douyin/rate-limit.js',[
    link('../../../../'),
    [/function isQuietNow\(date = new Date\(\), quietHours = \[\]\) \{[\s\S]+?\n\}/,
     'function isQuietNow(date = new Date(), quietHours = []) { return native.quietNow(date.getHours()*60+date.getMinutes(),Array.isArray(quietHours)?quietHours.map(String):[]); }']
  ]);
  change(path.join(root,'ui/app.js'),[
    ['将把安装包内置的 qq-bridge v0.2.1-r1 源码复制到目标目录，然后运行 npm install。','将复制 QQ Bridge、Rust 原生模块和离线依赖，并用内置 Node 验证。']
  ]);
  change(path.join(root,'ui/pages/setup.js'),[
    [/4\. qq-bridge 使用官方源码；npm .+/, '4. QQ Bridge 随附 Rust 原生模块和运行依赖，请安装到空目录。'],
    [/- qq-bridge：https:.+/, '- QQ Bridge 随包提供，含 Rust 模块和离线依赖。已有部署请在安装向导中选择「接入已有机器人」。'],
    [/4\. qq-bridge 可以指导下载.+/,'4. 用管理器安装内置 QQ Bridge，核对控制台显示的桥接版本。']
  ]);
}
