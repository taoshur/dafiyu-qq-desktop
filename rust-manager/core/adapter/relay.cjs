module.exports=({change,desktop})=>{
 change('../scripts/start-bridge.mjs',[
   [/^/,"import {core} from '../src/native.js';\nlet relay;\n"],
   ['stopping = true;', 'stopping = true;\n  relay?.close();'],
   [/supervise\('dsh-port-proxy'[\s\S]+?\n\}\);/,[
    "if(core){",
    "  if(process.env.DSH_PROXY_HOST && process.env.DSH_PROXY_HOST!=='127.0.0.1')throw Error('Rust relay requires loopback');",
    "  relay=await core.startRelay(Number(process.env.DSH_PROXY_PORT||3080),Number(process.env.DSH_PROXY_TARGET||0),process.env.DAFIYU_DSH_EXE||'');",
    "}else supervise('dsh-port-proxy', path.join(root,'scripts','dsh-port-proxy.mjs'),{restartMs:3000});"
   ].join('\n')]
 ]);
 change(desktop+'control.js',[
   ['cwd: repo,\n        detached: true,','cwd: repo,\n        env: {...process.env,DAFIYU_DSH_EXE:settings.dshExe||""},\n        detached: true,']
 ]);
 change(desktop+'health.js',[
  ['relay.open && relaySignature && bridgeProc?.parentPid > 0 &&\n    bridgeProc.parentPid === relayProc.parentPid;', "relay.open && bridgeProc?.parentPid > 0 && ((relaySignature && bridgeProc.parentPid === relayProc.parentPid) || (commandMatchesSignature(relayProc?.cmdline,'start-bridge.mjs') && bridgeProc.parentPid===relayProc.pid));"]
 ]);
}
