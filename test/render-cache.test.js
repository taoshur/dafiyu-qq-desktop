'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const path=require('node:path'), os=require('node:os'), fs=require('node:fs');
const {manage}=require('../src/main/cover-cache');
const {withRenderSlot}=require('../src/main/render-slot');

test('render slot excludes a second task and releases after an error',async()=>{
  await withRenderSlot(async()=>assert.rejects(withRenderSlot(async()=>false,0),/任务/));
  await assert.rejects(withRenderSlot(async()=>{throw Error('fixture')}),/fixture/);
  assert.equal(await withRenderSlot(async()=>42,0),42);
});
test('preview, stale token, active, rollback, reference, new, collisions, recovery',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-cache-'));
  t.after(()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));fs.rmSync(root,{recursive:true})});
  const audio=path.join(root,'audio'), state=path.join(root,'state'), install=path.join(root,'engine');
  for(const dir of [audio,state,install])fs.mkdirSync(dir);
  const name=i=>'sing-dafiyu-'+String(i).padStart(20,'0')+'.mp3';
  const file=i=>path.join(audio,name(i));
  for(let i=1;i<=6;i++){
    fs.writeFileSync(file(i),'fixture'+i);
    if(i!==5)fs.utimesSync(file(i),1,1);
  }
  fs.writeFileSync(path.join(install,'cache-record.json'),JSON.stringify([{old:name(2)}]));
  fs.writeFileSync(path.join(state,'social-v2.json'),JSON.stringify({lastOwnerCover:name(3)}));
  fs.writeFileSync(path.join(install,'approved.json'),JSON.stringify({sha:require('node:crypto').createHash('sha256').update('fixture4').digest('hex')}));
  const opts={root,install,dirs:{shared:'audio'},index:async()=>[{library:'shared',name:name(1)}],check:()=>true};
  const op=(action,token)=>manage({action,token},opts);
  const plan=await op('preview');
  assert.equal(plan.count,1);assert.equal(plan.protectedCount,5);
  await assert.rejects(op('retire','stale'),/变化/);
  assert.equal((await op('retire',plan.token)).moved,1);
  assert.ok(!fs.existsSync(file(6)));
  const bin=await op('preview');
  assert.equal(bin.restorable,1);
  fs.writeFileSync(file(6),'new');
  await assert.rejects(op('restore',bin.restoreToken),/变化/);
  assert.equal(fs.readFileSync(file(6),'utf8'),'new');fs.unlinkSync(file(6));
  assert.equal((await op('restore',bin.restoreToken)).moved,1);
  for(let i=1;i<=6;i++)assert.equal(fs.readFileSync(file(i),'utf8'),'fixture'+i);
  fs.writeFileSync(path.join(install,'approved.json'),'{');
  await assert.rejects(op('preview'));
  assert.equal((await op('saved')).restorable,0);
});
