'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { withRenderSlot } = require('./render-slot');
const cover = /^sing-dafiyu-[a-f0-9]{20}\.mp3$/;
const archived = /^(sing-dafiyu-[a-f0-9]{20}\.mp3)\.([a-f0-9]{64})\.inactive$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function directory(dir) {
  if (!path.isAbsolute(dir) || /^\\\\/.test(dir)) throw Error('仅支持本机曲库');
  const parent=path.dirname(dir);
  if (parent!==dir && !directory(parent)) return false;
  const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('曲库路径异常');
  return true;
}
function protectFile(file,refs) {
  if (!directory(path.dirname(file))) return;
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!st) return;
  if (!st.isFile() || st.size>64*1024*1024) throw Error('无法核对成品记录');
  const data=JSON.stringify(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))).toLowerCase();
  for (const id of data.match(/sing-dafiyu-[a-f0-9]{20}\.mp3|[a-f0-9]{64}/g)||[]) refs.add(id);
}
function checksum(file) {
  const stat=fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink!==1 || stat.size>128*1024*1024) throw Error('文件已变化');
  const hash=createHash('sha256'), fd=fs.openSync(file,'r'), block=Buffer.allocUnsafe(65536);
  try {
    let n;
    while ((n=fs.readSync(fd,block,0,block.length,null))) hash.update(block.subarray(0,n));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
const changed='曲库已变化，请重新扫描';
async function manage({action,token}={}, options) {
  if (!['preview','retire','restore','saved'].includes(action)) throw Error('未知缓存操作');
  return withRenderSlot(async()=>{
    const {root,install,dirs,index,check}=options;
    if (!directory(root)) throw Error('请检查项目目录');
    const folders=Object.entries(dirs).map(([id,relative])=>{
      const dir=path.join(root,relative,id==='shared'?'':'covers');
      directory(dir);
      return {id,dir,bin:path.join(dir,'.dafiyu-retired')};
    });
    const refs=new Set(), active=new Set();
    // Restore does not need the original model or its current settings.
    if (action==='preview'||action==='retire') {
      if (!install || !directory(install)) throw Error('请先检查翻唱环境');
      for (const {library,name} of await index()) {
        if (!cover.test(name)) throw Error('成品核对失败');
        active.add(library);
        refs.add(name);
      }
      for (const file of ['config.json','state/social-v2.json','state/singing-last.json','state/approved.json','state/cache-record.json'])
        protectFile(path.join(root,file),refs);
      for (const sub of ['','校验','校验/独唱微调-1224C']) {
        for (const file of ['approved.json','cache-record.json']) protectFile(path.join(install,sub,file),refs);
      }
    }
    const targets=[], saved=[];
    let protectedCount=0;
    for (const {id,dir,bin} of folders) {
      if (!directory(dir)) continue;
      if (directory(bin)) for (const name of fs.readdirSync(bin).sort()) {
        const match=archived.exec(name);
        if (!match) continue;
        const file=path.join(bin,name), out=path.join(dir,match[1]);
        const stat=fs.lstatSync(file);
        if (!stat.isFile() || stat.nlink!==1 || fs.lstatSync(out,{throwIfNoEntry:false})) continue;
        saved.push({id,file,out,hash:match[2],size:stat.size});
      }
      if (action==='restore'||action==='saved') continue;
      for (const name of fs.readdirSync(dir).sort()) {
        if (!cover.test(name)) continue;
        const file=path.join(dir,name),stat=fs.lstatSync(file);
        protectedCount++;
        if (!active.has(id)||refs.has(name)||!stat.isFile()||stat.nlink!==1||
            Date.now()-stat.mtimeMs<7*86400000||stat.size>128*1024*1024) continue;
        const hash=checksum(file);
        if (refs.has(hash)) continue;
        const out=path.join(bin,name+'.'+hash+'.inactive');
        if (fs.lstatSync(out,{throwIfNoEntry:false})) continue;
        targets.push({id,file,out,hash,size:stat.size});
        protectedCount--;
      }
    }
    if (!check()) throw Error(changed);
    const key=items=>digest(JSON.stringify([root,items]));
    if (action==='preview'||action==='saved') return {savedOnly:action==='saved',count:targets.length,bytes:targets.reduce((a,x)=>a+x.size,0),
      protectedCount,restorable:saved.length,token:key(targets),restoreToken:key(saved),
      items:targets.slice(0,20).map(x=>[x.id,path.basename(x.file)])};
    const items=action==='restore'?saved:targets;
    if (token!==key(items)) throw Error(changed);
    let moved=0;
    for (const item of items) {
      const {file,out,hash}=item, dest=path.dirname(out);
      if (!check()||!directory(path.dirname(file))||checksum(file)!==hash) throw Error(changed);
      if (!directory(dest)) fs.mkdirSync(dest);
      if (!directory(dest)) throw Error(changed);
      // Exclusive copy: never overwrite an existing file even if a competing writer arrives.
      fs.copyFileSync(file,out,fs.constants.COPYFILE_EXCL);
      if (checksum(out)!==hash||checksum(file)!==hash) throw Error(changed);
      fs.unlinkSync(file);
      moved++;
    }
    return {moved};
  },0);
}
module.exports={manage};
