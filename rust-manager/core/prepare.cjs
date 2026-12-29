'use strict';
const fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process');
const root=path.resolve(__dirname,'..'), resources=path.join(root,'stage/resources');
const bridge=path.join(resources,'qq-bridge'), src=path.join(bridge,'src');
const dll=path.join(__dirname,'target/release/dafiyu_core.dll');
const native=path.join(src,'dafiyu-core.node');
const node=path.join(resources,'SnowLuma/node.exe');
const run=(exe,args,options={})=>cp.execFileSync(exe,args,{cwd:bridge,windowsHide:true,stdio:'inherit',...options});
fs.copyFileSync(path.join(__dirname,'adapter/memory-once.mjs'),path.join(resources,'memory-once.mjs'));
fs.copyFileSync(dll,native);
fs.copyFileSync(path.join(__dirname,'adapter/resident.mjs'),path.join(resources,'resident.mjs'));
fs.copyFileSync(path.join(__dirname,'adapter/songbook.mjs'),path.join(resources,'songbook.mjs'));
fs.copyFileSync(path.join(__dirname,'adapter/full-engine.mjs'),path.join(resources,'full-engine.mjs'));
fs.copyFileSync(path.join(__dirname,'adapter/native.js'),path.join(src,'native.js'));
function change(file, edits){
 const target=path.resolve(src,file);
 let text=fs.readFileSync(target,'utf8').replaceAll('\r\n','\n');
 for(const [from,to] of edits){
   const next=text.replace(from,()=>to);
   if(text===next)throw Error('Bridge adapter mismatch: '+file+' '+from);
   text=next;
 }
 fs.writeFileSync(target,text);
 run(node,['--check',target]);
}
const add=(what,depth='.')=>[/^/,"import { "+what+" } from '"+depth+"/native.js';\n"];
change('bridge.js',[
 add('core, Socket, localEndpoint'),
 ['const bot = new SnowLumaWebSocketClient({','const bot = new SnowLumaWebSocketClient({\n    webSocket: Socket,'],
 ['const seenIncomingIds = new Map();','const dedup = core && new core.Dedup();\n  const seenIncomingIds = new Map();'],
 ['const last = seenIncomingIds.get(k);','if(dedup) return dedup.duplicate(key,String(mid),now);\n    const last = seenIncomingIds.get(k);'],
 ['if (denyList.map(String).includes(s)) return false;', "if (core) return core.allowed(s,denyList.map(String),(cfg.allow[kind] ?? cfg.allow[kind+'s'] ?? []).map(String),cfg.allowAllWhenEmpty === true);\n  if (denyList.map(String).includes(s)) return false;"],
 [/const res = await fetch\(\x60\$\{httpUrl\}\/\$\{action\}\x60, \{\n      method: 'POST',\n      headers: \{\n        'content-type': 'application\/json',\n        \.\.\.\(cfg\.snowluma\?\.accessToken \? \{ authorization: \x60Bearer \$\{cfg\.snowluma\.accessToken\}\x60 \} : \{\}\)\n      \},\n      body: JSON\.stringify\(params\),\n      signal: AbortSignal\.timeout\(15000\)\n    \}\);/,
 "if(core && localEndpoint(httpUrl,'http:'))return core.sendOnebot(httpUrl,action,cfg.snowluma?.accessToken||'',JSON.stringify(params));\n    const res=await fetch(httpUrl+'/'+action,{method:'POST',headers:{'content-type':'application/json',...(cfg.snowluma?.accessToken?{authorization:'Bearer '+cfg.snowluma.accessToken}:{})},body:JSON.stringify(params),signal:AbortSignal.timeout(15000)});"]
]);
change('role-card.js',[add('core'),['const sections = [];',"if(core)return core.roleSections(String(text??''));\n  const sections = [];"]]);
change('dsh-client.js',[add('core, Socket as WebSocket'),['if (inbox === undefined) return [];','if (inbox === undefined) return [];\n  if(core) return core.inbox(inbox);']]);
change('memory/tokenize.js',[add('core','..'),["import { conceptTokens } from './concepts.js';","import { conceptTokens, CONCEPTS } from './concepts.js';\ncore?.dictionary(Object.entries(CONCEPTS),[...STOP_BIGRAMS]);"],['const text = normalizeText(input);',"if(core)return core.tokenize(String(input||''));\n  const text = normalizeText(input);"]]);
change('memory/recall-v4.js',[
 add('core','..'),['const scored = pool.map((item) => scoreCandidate(item, {',
 "let scored,picked;\n  if(core){\n    const result=core.recall(pool,queryTokens,speakerQqs.map(String),timeRange,now,{...lifecycleConfig(config),protectImportantRecall:config.protectImportantRecall!==false},{...DEFAULT_RECALL,...config.recallWeights},limit);\n    scored=result.order.map((index,i)=>({...pool[index],...result.metrics[i]}));\n    picked=result.selected.map(i=>scored[i]);\n  } else {\n  scored = pool.map((item) => scoreCandidate(item, {"],
 ['const picked = [];','picked = [];'],['// If there are no events','}\n  // If there are no events']
]);
change('memory/growth.js',[
 add('core','..'),['export function classifyInterestSignal(text) {',"export function classifyInterestSignal(text) {\n  if(core)return core.interest(String(text||''));"],
 ['const mood = getAffect(db, convKey);', "const mood = getAffect(db, convKey);\n  if(core){\n    const rel=speakerQq?db.prepare('SELECT familiarity,shared_topics FROM relationships WHERE qq=? AND conv_key=?').get(String(speakerQq),String(convKey)):null;\n    return core.growthContext(traits.map(t=>t.name+'（'+Number(t.strength).toFixed(1)+'）'),recent.map(r=>r.topic),mood?.intensity>0.25?mood.label+'（强度 '+mood.intensity.toFixed(1)+'）':null,rel??null);\n  }"]
]);
change('diary.js',[
 add('core'),['const now = Date.now();',"const now = Date.now();\n  if(core){const file=diaryDbPath(repoRoot);fs.mkdirSync(path.dirname(file),{recursive:true});return core.diary(file,'save',{date,body,now,title:String(input.title||'').trim().slice(0,120),mood:normalizeMood(input.mood),highlights:normalizeHighlights(input.highlights),sourceMessages:Number(input.sourceMessages)||0,sourceEvents:Number(input.sourceEvents)||0,sourceFacts:Number(input.sourceFacts)||0,model:String(input.model||'')});}"],
 ['const db = new DatabaseSync(file, { readOnly: true });',"if(core)return core.diary(file,'get',{date:String(date)});\n  const db = new DatabaseSync(file, { readOnly: true });"],
 ['if (!fs.existsSync(file)) return [];',"if (!fs.existsSync(file)) return [];\n  if(core)return core.diary(file,'list',{limit:Number(limit)||120});"]
]);
for(const [file,name,kind] of [['local-drawing.js','run','draw'],['dafiyu-cover.js','exec','cover']]){
 change(file,[add('core, runNative'),['const '+name+' = promisify(execFile);',"const "+name+" = core ? runNative.bind(null,'"+kind+"') : promisify(execFile);"]]);
}
change('mcp-snowluma-safe.js',[
 add('core, runCallback'),
 ["import { execFile } from 'node:child_process';","import { execFile as jsExec } from 'node:child_process';\nconst execFile=(exe,...args)=>core?runCallback(exe===process.execPath?'douyin':'voice',exe,...args):jsExec(exe,...args);"],
 [/const res = await fetch\(\x60\$\{agentApiBase\(\)\}\$\{path\}\x60.*\n  let body = null;\n  try \{ body = await res.json\(\); \} catch \{ body = null; \}/,
 "let res,body;\n  if(core){res=await core.agentRequest(agentApiBase()+path,rest.method||'GET',headers,rest.body??null,timeoutMs);res.ok=res.status>=200&&res.status<300;body=res.body;}\n  else{res=await fetch(agentApiBase()+path,{...rest,headers,signal:AbortSignal.timeout(timeoutMs)});body=await res.json().catch(()=>null);}"]
]);



const desktop='../'.repeat(2)+'compat/src/main/';
const link=(prefix)=>["'use strict';","'use strict';\nconst native=require('"+prefix+"qq-bridge/src/dafiyu-core.node');"];
change(desktop+'douyin/filters.js',[
 link('../../../../'),
 [/if \(!finding\?\.awemeId[\s\S]+?\n\}/,"return native.filterVideo(Boolean(finding?.awemeId||finding?.url),title,number(finding?.durationSeconds),commentCount,minDuration,shortText,lowComments);\n}"],
 [/function scoreFinding\(finding\) \{[\s\S]+?\n\}/,"function scoreFinding(finding){const s=finding?.stats||{};return Number(native.videoScore(number(s.like),number(s.collect),number(s.share),number(s.comment),cleanText(finding?.title,300)).toFixed(4))}"]
]);
change(desktop+'douyin/adapters/judge.js',[
 link('../../../../../'),
 [/const worth = score >= minScore;[\s\S]+?confidence: worth \? Math.min\(0.9, 0.55 \+ score\) : 0.2,/,
 "const tags=Array.isArray(finding.tags)?finding.tags.join(' '):'';\n      const result=native.videoJudge(score,minScore,tags+finding.title);\n      const {worth}=result;\n      return {...result,"]
]);
change(desktop+'install-task.js',[
 ["if (item.kind === 'source-archive' || item.bundled) {\n        setStatus(TASK_STATUS.INSTALLING, '安装 npm 依赖');",
 "if (item.bundled && fs.existsSync(path.join(target,'src','dafiyu-core.node'))){\n        setStatus(TASK_STATUS.INSTALLING,'验证内置 Rust 核心及离线依赖');\n        await runProcess(process.execPath,['--input-type=module','-e',\"import {core} from './src/native.js';import '@snowluma/sdk';import './src/dsh-client.js';if(!core)process.exit(1);console.log(core.coreVersion())\"],{cwd:target,signal:controller.signal,onLog:addLog});\n      } else if (item.kind === 'source-archive' || item.bundled) {\n        setStatus(TASK_STATUS.INSTALLING, '安装 npm 依赖');"]
]);
// Install only lockfile dependencies. Ignore third-party install scripts and apply
// the repository's explicit ESM fix in isolation. Never package the live node_modules.
const deps=path.join(__dirname,'target/deps');
fs.mkdirSync(deps,{recursive:true});
for(const part of ['package.json','package-lock.json','.npmrc'])fs.copyFileSync(path.join(bridge,part),path.join(deps,part));
run(process.env.ComSpec||'cmd.exe',['/d','/s','/c','npm ci --legacy-peer-deps --ignore-scripts --omit=dev --no-audit --no-fund --prefer-offline --no-bin-links'],{cwd:deps});
fs.cpSync(path.join(deps,'node_modules'),path.join(bridge,'node_modules'),{recursive:true,filter:f=>{
 if(fs.lstatSync(f).isSymbolicLink())throw Error('Dependency link: '+f);
 return require('../scripts/runtime-files.cjs').bridge(path.join(deps,'node_modules'),f);
}});
run(node,['scripts/patch-snowluma-sdk.mjs']);
run(node,['--input-type=module','-e',"import {core} from './src/native.js';import '@snowluma/sdk';import './src/dsh-client.js';if(!core)process.exit(1);console.log('Rust bridge '+core.coreVersion())"]);

change('memory/db.js',[add('core','..'),['const scores = new Map();', [
 "const file=core && !db.isTransaction && db.location?.();",
 "  if(file && limit>0 && limit<=4096){",
 "    return JSON.parse(core.search(file,String(convKey),qqs.map(String),String(text||''),limit,now,timeRange,selfQq==null?null:String(selfQq)));",
 "  }",
 "  const scores = new Map();"
].join('\n')]]);
require('./adapter/relay.cjs')({change,desktop});
require('./adapter/integrate.cjs')({change,desktop,link,fs,path,root});
run(node,[path.join(__dirname,'prepare-entry.mjs'),resources],{cwd:root});
for (const suite of ['full','qzone','cleanup','songbook','combined','context-quality','persona-quality']) {
  run(node,[path.join(__dirname,'tests',suite+'.mjs')],{cwd:root,env:{...process.env,DF_TEST_BUILD:path.join(root,'stage')}});
}
run(node,['--test','--test-timeout=15000',path.join(__dirname,'tests/core.test.mjs')],{cwd:root});
