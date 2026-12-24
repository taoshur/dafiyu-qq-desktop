'use strict';
// Use only synthetic process trees and local temporary state. No QQ, accounts, sockets or real controller state.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {spawn} = require('node:child_process');
const assert = require('node:assert/strict');
const modules = path.resolve(process.argv[2] || 'stage/resources/compat/src/main');
const {createController} = require(path.join(modules,'control.js'));
const {listProcessDetails,isAlive} = require(path.join(modules,'proc.js'));
const {setTimeout: sleep} = require('node:timers/promises');

async function run(checks) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'dafiyu-stop-test-'));
  const stateDir=path.join(base,'controller'), repoRoot=path.join(base,'bridge');
  const data=path.join(repoRoot,'state'), children=[];
  const save=(name,value)=>fs.writeFileSync(path.join(stateDir,name),JSON.stringify(value));
  const read=name=>JSON.parse(fs.readFileSync(path.join(stateDir,name)));
  fs.mkdirSync(stateDir); fs.mkdirSync(data,{recursive:true});
  const settings={repoRoot,snowlumaRoot:base,dshExe:path.join(base,'fake.exe'),controlEnabled:false};
  for(const f of ['bridge.log','qq-activity.log','tool-calls.jsonl','memory.db-wal']){
    const file=path.join(data,f); fs.writeFileSync(file,'');fs.utimesSync(file,1,1);
  }
  function launch(script,child){
    const file=path.join(base,script);
    fs.writeFileSync(file,(child ? "import {spawn} from 'node:child_process';spawn(process.execPath,["+JSON.stringify(path.join(base,child))+"],{stdio:'ignore',windowsHide:true});" : '')+"setInterval(()=>{},5000);");
    const proc=spawn(process.execPath,[file],{cwd:base,stdio:'ignore',windowsHide:true});
    children.push(proc);return proc;
  }
  try{
    fs.writeFileSync(path.join(base,'bridge.js'),'setInterval(()=>{},5000);');
    const bridge=launch('start-bridge.mjs','bridge.js');
    const snow=launch('index.mjs');
    const external=launch('external.mjs');
    await sleep(320);
    const details=await listProcessDetails();
    const record=p=>details.find(x=>x.pid===p.pid);
    const child=details.find(x=>x.parentPid===bridge.pid && x.cmdline.includes('bridge.js'));
    assert.ok(child && record(bridge) && record(snow));
    const bridgeRecord={...record(bridge),child};
    const state={services:{bridge:bridgeRecord,snowluma:record(snow),dsh:record(external)}};
    save('services.json',state);
    const ctrl=createController({stateDir,getSettings:()=>settings,backupRoots:[],log:(k,v)=>console.log(k,v)});
    if(checks){
      const bad=structuredClone(state);bad.services.bridge.startMs-=60000;
      bad.services.snowluma.cmdline+=' wrong';
      save('services.json',bad);
      const denied=await ctrl.stopOwnedServices();
      assert.deepEqual(denied.map(r=>r.ok),[false,false]);
      assert.ok(children.every(p=>isAlive(p.pid)));assert.ok(!ctrl.sentinel().exists);
      save('services.json',state);
    }
    const busy=process.argv.includes('--busy');
    if(busy) fs.appendFileSync(path.join(data,'qq-activity.log'),'active');
    const at=performance.now();
    const results=await ctrl.stopOwnedServices();
    const ms=Math.round(performance.now()-at);
    console.log('elapsedMs',ms);
    if(busy) assert.ok(ms>=5900,'busy shutdown grace period was skipped');
    assert.ok(results.length===2 && results.every(r=>r.ok),JSON.stringify(results));
    assert.ok(isAlive(external.pid) && !isAlive(bridge.pid) && !isAlive(child.pid) && !isAlive(snow.pid));
    assert.deepEqual(Object.keys(read('services.json').services),['dsh']);
    assert.ok(ctrl.sentinel().exists);
    for(const id of ['bridge','snowluma']) assert.equal(read('control-intent.json').services[id].intent,'stopped-by-user');
    assert.deepEqual(await ctrl.stopOwnedServices(),[]);
  }finally{
    for(const proc of children) if(proc.exitCode===null && proc.signalCode===null) proc.kill();
    const left=(await listProcessDetails({imageName:'node.exe'})).filter(x=>x.cmdline.includes(base+path.sep));
    for(const p of left) if(p.pid!==process.pid && p.cmdline.includes(path.join(base,'bridge.js')))process.kill(p.pid);
    fs.rmSync(base,{recursive:true,force:true,maxRetries:4});
  }
}
run(!process.argv.includes('--baseline')).catch(e=>{console.error(e);process.exitCode=1;});
