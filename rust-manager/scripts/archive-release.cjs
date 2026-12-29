'use strict';
// Only standard builds enter this archive. Never enumerate desktop/download folders.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const exe='Dafiyu-Rust-Setup.exe', sums='SHA256SUMS.txt', marker='.dafiyu-standard.json';
const versionPattern=/^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/;
function regular(file){
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.nlink!==1)throw Error('Unexpected file type: '+path.basename(file));
}
function directory(p){
  if(!fs.lstatSync(p).isDirectory()||fs.realpathSync.native(p).toLowerCase()!==path.resolve(p).toLowerCase())
    throw Error('Release directory must be local and unlinked');
}
function verify(dir){
  directory(dir);
  for(const f of [sums,exe])regular(path.join(dir,f));
  const h=crypto.createHash('sha256'), b=Buffer.allocUnsafe(1024*1024);
  const fd=fs.openSync(path.join(dir,exe),'r');
  try{let n;while((n=fs.readSync(fd,b,0,b.length,null)))h.update(b.subarray(0,n))}
  finally{fs.closeSync(fd)}
  const hash=h.digest('hex');
  if(fs.readFileSync(path.join(dir,sums),'ascii').trim().toLowerCase()!==hash+'  '+exe.toLowerCase())throw Error('Installer checksum mismatch');
  return hash;
}
function descending(a,b){
  const x=a.split('.').map(Number),y=b.split('.').map(Number);
  return y[0]-x[0]||y[1]-x[1]||y[2]-x[2];
}
function archive(dist,version){
  if(!versionPattern.test(version))throw Error('Invalid version');
  const hash=verify(dist);
  const root=path.join(dist,'releases');
  if(!fs.existsSync(root))fs.mkdirSync(root);
  directory(root);
  const target=path.join(root,version);
  const stamp=(v,sha)=>JSON.stringify({kind:'dafiyu-standard-v1',version:v,sha});
  function inspect(dir,v){
    directory(dir);
    if(fs.readdirSync(dir).length!==3)throw Error('Unmanaged contents');
    regular(path.join(dir,marker));
    const sha=verify(dir);
    if(fs.readFileSync(path.join(dir,marker),'utf8')!==stamp(v,sha))throw Error('Archive mismatch');
    return sha;
  }
  function retire(dir,v){
    if(path.dirname(dir)!==root||!versionPattern.test(v))throw Error('Archive path mismatch');
    inspect(dir,v);
    for(const f of [exe,sums,marker])fs.unlinkSync(path.join(dir,f));
    fs.rmdirSync(dir);
  }
  const previous=fs.existsSync(target)?inspect(target,version):null;
  if(previous!==hash){
    const temp=fs.mkdtempSync(path.join(root,'.stage-'));
    for(const f of [exe,sums])fs.copyFileSync(path.join(dist,f),path.join(temp,f),fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(path.join(temp,marker),stamp(version,hash),{flag:'wx'});
    inspect(temp,version);
    const old=temp+'-old';
    if(previous)fs.renameSync(target,old);
    try{fs.renameSync(temp,target)}catch(e){if(previous)fs.renameSync(old,target);throw e}
    if(previous)retire(old,version);
  }
  const managed=fs.readdirSync(root).filter(v=>{
    if(!versionPattern.test(v))return false;
    try{inspect(path.join(root,v),v);return true}catch{return false}
  }).sort(descending);
  for(const v of managed.slice(2))retire(path.join(root,v),v);
  return managed.slice(0,2);
}
if(require.main===module){
  const dir=path.join(__dirname,'..');
  const version=fs.readFileSync(path.join(dir,'Cargo.toml'),'utf8').match(/^version = "([^"]+)"/m)[1];
  console.log('Verified standard releases',archive(path.resolve(dir,'dist'),version));
}
module.exports=archive;
