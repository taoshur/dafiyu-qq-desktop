// Only synthetic Node code may run here. Never use the real gateway profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
const res=path.resolve(process.env.DF_TEST_BUILD||fileURLToPath(new URL('../../stage/',import.meta.url)),'resources');
const host=path.join(res,'dafiyu-host.exe'),node=path.join(res,'SnowLuma/node.exe');
const key=randomBytes(16).toString('hex');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-snow-网关 '));
const addon=createRequire(import.meta.url)(path.join(res,'qq-bridge/src/dafiyu-core.node'));
const entry=path.join(dir,'index.mjs'),tmp=path.join(dir,'temp');
const env={SYSTEMROOT:process.env.SYSTEMROOT,TMP:tmp,TEMP:tmp,DAFIYU_SNOW_STOP_KEY:key};
const opt={cwd:dir,windowsHide:true,timeout:8000,encoding:'utf8'};
try{
 fs.mkdirSync(tmp);
 fs.copyFileSync(node,path.join(dir,'node.exe'));
 fs.writeFileSync(entry,[
  "import fs from 'node:fs';import path from 'node:path';",
  "if(process.argv[1]!==path.join(process.cwd(),'index.mjs')||process.env.DAFIYU_SNOW_STOP_KEY)process.exit(31);",
  "if(!process.env.SNOWLUMA_UPDATE_ROOT)console.log('upstream');",
  "else {",
  " if(process.env.SNOWLUMA_UPDATE_ROOT!==process.cwd()||!process.connected||typeof process.send!=='function')process.exit(32);",
  " process.send('ready');",
  " if(process.env.WAIT){",
  "   process.on('message',m=>{if(m==='shutdown'){fs.writeFileSync('received','ok');process.exit(+process.env.TEST_RC)}});",
  "   fs.writeFileSync('ready',String(process.pid));",
  "   if(process.env.AUTO)setTimeout(()=>process.exit(0),900);",
  "   setTimeout(()=>process.exit(41),18000).unref();",
  " }else console.log('worker');",
  " process.exitCode=Number(process.env.TEST_RC);",
  "}"
 ].join('\n'));
 function run(code,expected,arg=entry,mode='--snow',cap=key){
  const r=spawnSync(host,[mode,arg],{...opt,env:{...env,DAFIYU_SNOW_STOP_KEY:cap,TEST_RC:String(code)}});
  assert.equal(r.status,expected,String(r.error||r.stderr||r.stdout));
  return r.stdout.trim().split(/\s+/);
 }
 assert.deepEqual(run(0,0),['worker']);
 assert.deepEqual(run(7,7),['worker']);
 assert.deepEqual(run(75,0),['worker','upstream']);
 assert.deepEqual(run(0,1,path.join(dir,'other.mjs')),['']);
 assert.deepEqual(run(0,1,entry,'--snow','bad'),['']);
 const {timeout,...childOpts}=opt;
 const require=createRequire(import.meta.url);
 const {verifyTree,listProcessDetails}=require(path.join(res,'compat/src/main/proc.js'));
 const {createController}=require(path.join(res,'compat/src/main/control.js'));
 const local=path.join(dir,'node.exe');
 const ready=path.join(dir,'ready');
 if(process.env.DF_HOST_METRIC){
  const baseline=fileURLToPath(new URL('./fixtures/snow-parent.cjs',import.meta.url));
  const samples={node:[],rust:[]};
  for(const mode of ['node','rust','rust','node','node','rust']){
   const rust=mode==='rust';
   const child=spawn(rust?host:local,rust?['--snow-eco',entry]:['--optimize-for-size','--max-semi-space-size=4',baseline,entry],
    {...childOpts,env:{...env,DAFIYU_SNOW_STOP_KEY:rust?key:'',WAIT:'1',AUTO:'1',TEST_RC:'0'}});
   const exit=once(child,'exit');
   for(let i=0;i<120&&!fs.existsSync(ready)&&child.exitCode===null;i++)await delay(30);
   assert.ok(fs.existsSync(ready),'baseline worker failed');
   await delay(150);
   const q=spawnSync('python',['-c','import sys,psutil; print(round(psutil.Process(int(sys.argv[1])).memory_info().private/1048576,2))',String(child.pid)],{windowsHide:true,encoding:'utf8'});
   assert.equal(q.status,0);samples[mode].push(Number(q.stdout));
   assert.equal((await exit)[0],0);
   fs.unlinkSync(ready);
  }
  console.log('parent private MiB',samples);
 }
 const child=spawn(host,['--snow-eco',entry],{...childOpts,env:{...env,WAIT:'1',TEST_RC:'75'}});
 const exit=once(child,'exit');let stdout='';
 child.stdout.on('data',chunk=>stdout+=chunk);
 try{
  for(let i=0;i<120&&!fs.existsSync(path.join(dir,'ready'))&&child.exitCode===null;i++)await delay(30);
  assert.ok(fs.existsSync(path.join(dir,'ready')),'worker failed');
  assert.equal(await addon.requestBridgeStop(child.pid,'0'.repeat(32)),false);
  const pids=[child.pid,Number(fs.readFileSync(ready,'utf8'))];
  const snapshot=()=>listProcessDetails({pids});
  const details=await snapshot();
  const root=details.find(p=>p.pid===child.pid),worker=details.find(p=>p.pid===pids[1]);
  assert.equal(worker.parentPid,root.pid);
  const record={...root,id:'snowluma',signature:'index.mjs',snowNode:local};
  const check=(children,rec=record)=>verifyTree(rec,[root,...children],{signatures:['index.mjs']}).ok;
  assert.ok(check([worker]));
  const gateway=path.join(dir,'snow-gateway.exe');
  const gw={pid:200000001,name:'snow-gateway.exe',exe:gateway,cmdline:'"'+gateway+'"',parentPid:worker.pid,startMs:worker.startMs+100};
  assert.ok(check([worker,gw]));
  const handoff={...worker,pid:200000002,parentPid:worker.pid,cmdline:'"'+local+'" "'+entry+'"'};
  assert.ok(check([worker,handoff,{...gw,parentPid:handoff.pid}]));
  assert.ok(!check([worker,{...gw,cmdline:gateway+' extra'}]));
  assert.ok(!check([worker,{...gw,parentPid:root.pid}]));
  assert.ok(!check([{...worker,cmdline:worker.cmdline+' --inspect'}]));
  assert.ok(!check([{...worker,exe:path.join(dir,'unrelated.exe')}]));
  assert.ok(!check([{...worker,startMs:root.startMs-1}]));
  assert.ok(!check([worker],{...record,snowNode:null}));
  assert.ok(!check([worker,handoff,{...handoff,pid:200000003,parentPid:handoff.pid}]));
  // Also cover existing installations launched directly by Node.
  const legacy={...root,name:'node.exe',exe:local,cmdline:'"'+local+'" "'+entry+'"'};
  const old=(p,g)=>verifyTree({...legacy,id:'snowluma',signature:'index.mjs'},[legacy,p,g],{signatures:['index.mjs']}).ok;
  assert.ok(old(worker,gw));
  assert.ok(old({...worker,cmdline:legacy.cmdline},gw));
  assert.ok(!old({...worker,cmdline:'"'+local+'" --inspect "'+entry+'"'},gw));
  assert.ok(!old(worker,{...gw,exe:path.join(dir,'foreign/snow-gateway.exe')}));
  assert.ok(!old(worker,{...gw,startMs:root.startMs-1}));
  const stateDir=path.join(dir,'state');
  fs.mkdirSync(stateDir);
  fs.writeFileSync(path.join(dir,'config.json'),'{}');
  fs.writeFileSync(path.join(stateDir,'services.json'),JSON.stringify({services:{snowluma:record}}));
  fs.writeFileSync(path.join(stateDir,'snow-stop.json'),JSON.stringify({pid:record.pid,startMs:record.startMs,key}));
  const controller=createController({stateDir,getSettings:()=>({controlEnabled:true,repoRoot:dir,snowlumaRoot:dir,dshExe:path.join(dir,"fixture.exe")})});
  const result=await controller.stop('snowluma',{confirmBusy:true,quitSnapshot:snapshot});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.forced,false);
  assert.equal(controller.records().snowluma,undefined);
  assert.equal((await exit)[0],0);
  assert.equal(fs.readFileSync(path.join(dir,'received'),'utf8'),'ok');
  assert.equal(stdout,'','shutdown must never relaunch the updater');
 }finally{if(child.exitCode===null&&child.signalCode===null){child.kill();await exit}}
 const hash=createHash('sha256').update(dir).digest('hex').slice(0,16);
 fs.mkdirSync(path.join(tmp,'snowluma-update-'+hash,'completed'),{recursive:true});
 assert.deepEqual(run(0,0),['upstream']);
 fs.rmdirSync(path.join(tmp,'snowluma-update-'+hash,'completed'));
 fs.mkdirSync(path.join(dir,'tmp/update/pending'),{recursive:true});
 assert.deepEqual(run(0,0),['upstream']);
 console.log('PASS Rust host, IPC, keyed shutdown, crash, handoff, pending and launch checks');
}finally{
 if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('df-snow-网关 ')&&fs.realpathSync(dir)===dir)
   fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
