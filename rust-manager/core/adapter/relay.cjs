module.exports=({change,desktop})=>{
 change('../scripts/start-bridge.mjs',[
   [/^/,"import {core} from '../src/native.js';\nlet relay,managed;\n"],
   ['stopping = true;', 'stopping = true;\n  relay?.close();\n  if(managed){managed.stop();return;}'],
   ["\nstartBridge();","\nif(core?.ManagedBridge && stopKey){\n  managed=new core.ManagedBridge();\n  managed.supervise(node,root,stopKey).then(code=>{ relay?.close();process.exit(code); },()=>{console.error('[start] bridge supervisor failed');process.exit(1)});\n}else startBridge();"],
   [/supervise\('dsh-port-proxy'[\s\S]+?\n\}\);/,[
    "if(core){",
    "  if(process.env.DSH_PROXY_HOST && process.env.DSH_PROXY_HOST!=='127.0.0.1')throw Error('Rust relay requires loopback');",
    "  const {readFileSync}=await import('node:fs');",
    "  const cfg=JSON.parse(readFileSync(path.join(root,'config.json'),'utf8').replace(/^\\uFEFF/,''));",
    "  const port=core.localRelayPort(String(cfg?.dsh?.baseUrl??''),process.env.DSH_PROXY_PORT||'');",
    "  relay=await core.startRelay(port,Number(process.env.DSH_PROXY_TARGET||0),process.env.DAFIYU_DSH_EXE||'');",
    "}else supervise('dsh-port-proxy', path.join(root,'scripts','dsh-port-proxy.mjs'),{restartMs:3000});"
   ].join('\n')]
 ]);
 change(desktop+'control.js',[
   ['const managedStopCore = null;', "const managedStopCore = require('../../../qq-bridge/src/dafiyu-core.node');"],
   ['cwd: repo,\n        detached: true,','cwd: repo,\n        env: {...process.env,DAFIYU_DSH_EXE:settings.dshExe||""},\n        detached: true,']
 ]);
 change(desktop+'health.js',[
  ['relay.open && relaySignature && bridgeProc?.parentPid > 0 &&\n    bridgeProc.parentPid === relayProc.parentPid;', "relay.open && bridgeProc?.parentPid > 0 && ((relaySignature && bridgeProc.parentPid === relayProc.parentPid) || (commandMatchesSignature(relayProc?.cmdline,'start-bridge.mjs') && bridgeProc.parentPid===relayProc.pid));"]
 ]);
}
