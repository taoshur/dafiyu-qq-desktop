'use strict';
const {execFileSync,execFile}=require('node:child_process');
function helper(op,bytes){
  return execFileSync(process.env.DF_MANAGER,['--platform',op],{input:bytes,windowsHide:true,timeout:10000,maxBuffer:1048576});
}
exports.safeStorage={
  isEncryptionAvailable:()=>true,
  encryptString:s=>helper('protect',Buffer.from(s,'utf8')),
  decryptString:b=>helper('unprotect',b).toString('utf8')
};
function pick(action,options){
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.DF_MANAGER,['--platform',action],{windowsHide:true},(error,out)=>{
      if(error) return reject(error);
      try{resolve(JSON.parse(out))}catch(e){reject(e)}
    });
    child.stdin.end(JSON.stringify(options));
  });
}
exports.dialog={showSaveDialog:opts=>pick('save',opts),showOpenDialog:opts=>pick('pick',opts)};
exports.shell={openPath:async file=>{helper('audio',file);return ''}};
exports.nativeTheme={};

// A fresh process tree is required for every identity recheck.
exports.serviceTree=()=>new Promise((resolve,reject)=>{
  const child=execFile(process.env.DF_MANAGER,['--platform','service-tree'],
    {windowsHide:true,timeout:8000,maxBuffer:4*1024*1024},(error,out)=>{
      if(error)return reject(error);
      try{
        const rows=JSON.parse(out);
        if(!Array.isArray(rows))throw Error('服务进程信息不可用');
        resolve(rows);
      }catch(e){reject(e);}
    });
  child.stdin.end();
});
