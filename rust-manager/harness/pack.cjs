// Build from the lock in this directory. Only the owned staging tree is written.
'use strict';
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const {join,resolve,relative}=path;
const {createHash}=require('node:crypto');
const root=resolve(__dirname,'..'), modules=join(__dirname,'node_modules');
const lock=require('./package-lock.json');
const home=process.argv.includes('--stage')?join(root,'stage/resources/harness'):join(root,'target/harness-qa');
const out=join(home,'node_modules'), ns='@deepseek-ai/', prefix=ns+'dsh-';
assert.equal(lock.packages['node_modules/@deepseek-ai/dsh'].version,'0.2.2-rc.5');
// Keep DSH's exact Zod version at the root. A newer root resolution made
// every plugin load its own copy of the same schema implementation.
assert.equal(lock.packages['node_modules/zod'].version,'4.6.6');
assert.deepEqual(Object.keys(lock.packages).filter(k=>k.endsWith('/zod')),['node_modules/zod']);
assert(!fs.existsSync(home),'use a fresh staging directory');
const read=f=>fs.readFileSync(f,'utf8'), write=(f,t)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,t)};
const excluded=/^@deepseek-ai\/(?:libreoffice-kit.*|dsh-(?:office-kit|skill-office|tool-office|experimental-.+|cua-bundle|sdk-app|sdk-minimal|headless|acp-app|personalized-recommendations|deepseek-chat-import|client-ui-.+))$/;
let count=0;
const inventory=[];
for(const [k,v] of Object.entries(lock.packages)){
 if(!k)continue;
 assert(v.integrity && v.resolved?.startsWith('https://registry.npmjs.org/'));
 const rel=k.slice(13),name=rel.split('/node_modules/').at(-1);
 if(excluded.test(name)||/^sherpa-onnx/.test(name))continue;
 const src=resolve(modules,rel),dst=resolve(out,rel);
 assert(src.startsWith(modules+path.sep)&&dst.startsWith(out+path.sep));
 if(!fs.existsSync(src)){assert(v.optional||v.os||v.cpu,k);continue}
 assert.equal(JSON.parse(read(join(src,'package.json'))).version,v.version,name);
 const files=fs.readdirSync(src,{recursive:true,withFileTypes:true});
 for(const f of files){
  if(!f.isFile())continue;
  const local=relative(src,join(f.parentPath,f.name));
  if(local.startsWith('node_modules'+path.sep)||/\.map$|\.d\.[cm]?ts$/.test(local))continue;
  if(!require('../scripts/runtime-files.cjs').dependency(name,local,src))continue;
  if(name==='node-pty' && (local.endsWith('.pdb') ||
     local.startsWith('prebuilds'+path.sep) && !local.startsWith('prebuilds'+path.sep+'win32-x64'+path.sep)))continue;
  if(name.startsWith(ns)&&local.startsWith('src'+path.sep)&&/\.[jt]sx?$/.test(local)&&fs.existsSync(join(src,'lib')))continue;
  const target=join(dst,local);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(join(src,local),target);
  count++;
 }
 inventory.push([rel,v.version,v.license||'check package',v.resolved]);
}
// Fail the build if the pinned Windows runtime moves or copies diverge.
const conpty=join(modules,'node-pty/third_party/conpty');
const versions=fs.readdirSync(conpty,{withFileTypes:true}).filter(e=>e.isDirectory());
assert.equal(versions.length,1);
for(const name of ['conpty.dll','OpenConsole.exe']){
 const rel='prebuilds/win32-x64/conpty/'+name;
 const bundled=fs.readFileSync(join(out,'node-pty',rel));
 assert(bundled.equals(fs.readFileSync(join(conpty,versions[0].name,'win10-x64',name))),name);
}
const web=join(out,prefix+'web-app'),patch=join(web,'cordis.patch.yml');
const rows=read(patch).replaceAll('\r\n','\n').split(/(?=^    - id: |^- (?:id: |insert:))/m);
const keep=rows.filter(s=>!/^    - id: (?:ui-.*|entry-customization|directory-picker|office-kit|skill-office|desktop-product-telemetry|product-analytics|client-hmr|open-in-app|terminal-controller|schedule|harness-dev-context|cordis-inspect-providers|workspace-dependencies)$/m.test(s));
assert(rows.length-keep.length>25);
write(patch,keep.join('').replace('default: standard','default: qq-chat-v2'));
const pf=join(web,'package.json'),pkg=JSON.parse(read(pf));
pkg.dsh.bundle.patch=['./cordis.patch.yml','./presets/qq-chat-v2.patch.yml'];
write(pf,JSON.stringify(pkg,null,2));
const presets=join(root,'../vendor/qq-bridge/plugins/qq-agent-presets');
write(join(web,'presets/qq-chat-v2.patch.yml'),read(join(presets,'presets/qq-chat-v2.patch.yml')));
for(const name of ['package.json','qq-tool-restrict.mjs'])write(join(out,'qq-agent-presets',name),read(join(presets,name)));
for(const name of ['runtime.mjs','preview.mjs','account.mjs','economy.mjs'])write(join(home,name),read(join(__dirname,name)));
write(join(home,'components.json'),JSON.stringify(inventory));
const version=lock.packages['node_modules/@deepseek-ai/dsh'].version;
write(join(home,'LICENSE-DSH'),read(join(out,ns+'dsh/LICENSE')));
write(join(home,'build.json'),JSON.stringify({version,packages:inventory.length,files:count,lock:createHash('sha256').update(read(join(__dirname,'package-lock.json'))).digest('hex')}));
console.log('Harness',version,inventory.length,count);