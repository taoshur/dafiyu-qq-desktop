'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {Readable,Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const url = 'https://download.deepseek.com/desktop/dsh-latest-windows-x64.exe';
const shell = path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
function ps(script, env = process.env) {
  return execFileSync(shell,['-NoProfile','-NonInteractive','-Command',script],
    {encoding:'utf8',env:{...env,PSModulePath:path.join(path.dirname(shell),'Modules')},windowsHide:true,timeout:90000}).trim();
}
function detected(env=process.env) {
  const paths = [path.join(env.LOCALAPPDATA,'Programs/DeepSeek Harness/DeepSeek Harness.exe')];
  try {
    const config = path.join(env.APPDATA,'dafiyu-desktop/config/config.json');
    const saved = JSON.parse(fs.readFileSync(config,'utf8').replace(/^\uFEFF/,'')).dshExe;
    if (typeof saved==='string' && /^[A-Za-z]:[\\/]/.test(saved) && path.basename(saved).toLowerCase()==='deepseek harness.exe') paths.push(saved);
  } catch {}
  if (paths.some(p=>fs.statSync(p,{throwIfNoEntry:false})?.isFile())) return true;
  try {
    return ps(String.raw`
      $ErrorActionPreference='SilentlyContinue'
      $key='Software\Microsoft\Windows\CurrentVersion\Uninstall\1bf39983-50d0-5fe0-9ef4-cece76f67c5e'
      foreach($root in 'HKCU:\','HKLM:\'){
        $dir=(Get-ItemProperty -LiteralPath ($root+$key)).InstallLocation
        if($dir -and (Test-Path -LiteralPath (Join-Path $dir 'DeepSeek Harness.exe') -PathType Leaf)){ 'yes';exit }
      }
      if(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue){'yes'}
      exit 0`) === 'yes';
  } catch {return false}
}
function verify(file) {
  const signer = ps("$s=Get-AuthenticodeSignature -LiteralPath $env:DF_SIGNED_FILE; if ($s.Status -ne 'Valid') {exit 1}; $s.SignerCertificate.GetNameInfo('SimpleName',$false)",{...process.env,DF_SIGNED_FILE:file});
  if(signer!=='Hangzhou DeepSeek Artificial Intelligence Co., Ltd.')throw Error('Unexpected publisher');
}
async function download(file) {
  const tmp=file+'.partial';
  if(!path.isAbsolute(file) || fs.existsSync(file) || fs.existsSync(tmp))throw Error('Invalid destination');
  const response=await fetch(url,{redirect:'follow',signal:AbortSignal.timeout(20*60*1000)});
  if(response.status!==200 || new URL(response.url).protocol!=='https:')throw Error('Unexpected download response');
  const total=Number(response.headers.get('content-length'))||0;
  let bytes=0,last=-1;
  try{
    await pipeline(Readable.fromWeb(response.body),new Transform({
      transform(chunk,_,cb){
        bytes+=chunk.length;
        if(bytes>1024**3)return cb(Error('Unexpected download size'));
        const mib=Math.floor(bytes/1048576);
        if(mib>=last+5){console.log('DeepSeek Harness: '+mib+' MiB');last=mib}
        cb(null,chunk);
      }
    }),fs.createWriteStream(tmp,{flags:'wx'}));
    if(total && bytes!==total)throw Error('Incomplete download');
    fs.renameSync(tmp,file);
    try {verify(file)} catch(e){fs.unlinkSync(file);throw e}
    console.log('Verified DeepSeek Harness publisher');
  } finally {fs.rmSync(tmp,{force:true})}
}
module.exports={detected,verify,download};
if(require.main===module) {
  const [mode,file]=process.argv.slice(2);
  if(mode==='detect')process.exitCode=detected()?0:10;
  else if(mode==='download')download(file).catch(()=>{console.error('Download or signature verification failed');process.exitCode=1});
  else process.exitCode=2;
}
