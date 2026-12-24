'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const child=require('node:child_process');
const os=require('node:os');
const res=path.resolve(process.argv[2]||'stage/resources');
const script=path.join(res,'offline/dsh-setup.cjs');
const original=child.execFileSync;
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'大肥鱼 标准版-'));
const config=path.join(tmp,'dafiyu-desktop/config');
const local=path.join(tmp,'Programs/DeepSeek Harness/DeepSeek Harness.exe');
const custom=path.join(tmp,'自定义/DeepSeek Harness.exe');
const env={LOCALAPPDATA:tmp,APPDATA:tmp};
try {
 for(const p of [config,path.dirname(local),path.dirname(custom)]) fs.mkdirSync(p,{recursive:true});
 child.execFileSync=()=>''; // Simulate no registry and no active process.
 const mock=require(script);
 assert.equal(mock.detected(env),false);
 fs.writeFileSync(local,'');
 assert.equal(mock.detected(env),true);
 fs.unlinkSync(local);
 fs.writeFileSync(custom,'');
 fs.writeFileSync(path.join(config,'config.json'),JSON.stringify({dshExe:custom}));
 assert.equal(mock.detected(env),true);
 fs.unlinkSync(custom); assert.equal(mock.detected(env),false);
 console.log('Detection fixtures passed: missing, default path, saved custom path, stale path');
} finally {
 child.execFileSync=original;
 fs.rmSync(tmp,{recursive:true,force:true});
 delete require.cache[script];
}
const helper=require(script);
assert.equal(fs.readFileSync(script,'utf8'),fs.readFileSync(path.join(__dirname,'dsh-setup.cjs'),'utf8'));
assert.throws(()=>helper.verify(path.join(res,'offline/MicrosoftEdgeWebview2Setup.exe')),/Unexpected publisher/);
console.log('Rejected valid Microsoft signer for DeepSeek download');
const downloaded=path.join(__dirname,'../target/full-input/dsh-online-test.exe');
if(fs.existsSync(downloaded)) {
 helper.verify(downloaded);
 console.log('Verified downloaded DeepSeek installer signature');
}
console.log('DSH found locally:',helper.detected());
for(const f of ['offline/README.md','THIRD_PARTY_NOTICES.md','compat/src/main/environment.js','compat/src/main/install-catalog.js']){
 assert.doesNotMatch(fs.readFileSync(path.join(res,f),'utf8'),/offline[\\/]DeepSeekHarness-Setup\.exe|WebView2-x64\.exe/);
}
