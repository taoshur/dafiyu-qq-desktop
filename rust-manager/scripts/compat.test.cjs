'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const folder=path.resolve(process.env.DF_TEST_BUILD||path.join(__dirname,'../stage'));
const base=path.join(folder,'resources/compat');
const {safeStorage}=require(path.join(base,'platform.cjs'));
const {createAutostart}=require(path.join(base,'src/main/autostart'));
const write=(root,name,text)=>{
  const f=path.join(root,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,text);
};
function fixture(t){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'df-compat-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  write(tmp,'src/bridge.js','previous');write(tmp,'config.json','{"consolePort":43100}');write(tmp,'package.json','{"name":"qq-bridge","version":"1.0.0"}');write(tmp,'state/preserve.txt','untouched');
  return tmp;
}
test('no manager or bridge updaters in the Rust distribution',()=>{
  for (const name of ['component-update.js','updates.js','ipc/handlers/updates.js','ipc/handlers/component.js','undo.cjs']){
    assert.equal(fs.existsSync(path.join(base,'src/main',name)),false,name);
  }
  const {CHANNELS}=require(path.join(base,'src/main/ipc/contracts'));
  assert(!CHANNELS.includes('memory:review') && !CHANNELS.includes('memory:auto-review-save'));
  assert(CHANNELS.includes('singing:cache'));
  assert(!CHANNELS.some(ch => /^(update|component):/.test(ch)));
});

test('Windows encryption helper round trips synthetic input',()=>{
  process.env.DF_MANAGER=path.join(folder,'dafiyu-rs.exe');
  const sample='试验-'+Date.now();
  const ciphertext=safeStorage.encryptString(sample);
  assert.ok(!ciphertext.includes(sample));
  assert.equal(safeStorage.decryptString(ciphertext),sample);
});
test('compatibility controller cannot silently take over a different startup task',async t=>{
  const root=fixture(t);
  const stub={query:async()=>({command:'"C:\\elsewhere\\manager.exe" --hidden',schedule:'ONLOGON'}),create:assert.fail,remove:assert.fail};
  const auto=createAutostart({backend:stub,stateFile:path.join(root,'test.json'),exePath:path.join(folder,'dafiyu-rs.exe')});
  assert.equal((await auto.status()).state,'conflict');
  assert.equal((await auto.ensure()).ok,false);assert.equal((await auto.remove()).ok,false);
});