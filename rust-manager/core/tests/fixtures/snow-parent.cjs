'use strict';
// Test-only baseline from round 2. Run solely against a synthetic worker.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const root=process.cwd(),entry=path.join(root,'index.mjs');
if(!process.argv[2] || path.relative(entry,process.argv[2])!=='' || process.env.SNOWLUMA_UPDATE_ROOT)throw Error('invalid SnowLuma launch scope');
const fingerprint=createHash('sha256').update(path.resolve(root)).digest('hex').slice(0,16);
const pending=[path.join(root,'tmp','update'),path.join(os.tmpdir(),'snowluma-update-'+fingerprint)];
const exists=p=>{try{fs.lstatSync(p);return true}catch(e){return e.code!=='ENOENT'}};
function upstream(){
 process.argv.splice(1,1);
 return import(pathToFileURL(entry).href).catch(()=>{process.exitCode=1});
}
if(pending.some(p=>['pending','completed'].some(f=>exists(path.join(p,f)))))upstream();
else {
 const worker=spawn(process.execPath,[...process.execArgv,entry],{
  cwd:root,windowsHide:true,stdio:['inherit','inherit','inherit','ipc'],
  env:{...process.env,SNOWLUMA_UPDATE_ROOT:root}
 });
 let stopping=false;
 function stop(){
  stopping=true;
  if(worker.connected)worker.send('shutdown',()=>{});
 }
 process.on('SIGINT',stop);
 process.on('SIGTERM',stop);
 worker.on('message',message=>{if(stopping&&message==='ready')stop()});
 worker.once('error',()=>{process.exitCode=1});
 worker.once('exit',(code,signal)=>{
  process.off('SIGINT',stop);
  process.off('SIGTERM',stop);
  if(code===75&&!stopping){upstream();return}
  process.exitCode=code===75?0:code??(signal==='SIGINT'?130:143);
 });
}
