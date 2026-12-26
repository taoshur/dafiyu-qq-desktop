// One ordered classic script avoids repeated webview protocol round trips.
// Optional pages remain standalone and are loaded by the existing navigation code.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
module.exports=function prepareStartup(ui){
  const html=path.join(ui,'index.html');
  const files=[];
  const page=fs.readFileSync(html,'utf8').replace(/<script defer src="([a-zA-Z0-9./-]+\.js)"><\/script>/g,(_,file)=>{
    if(file.includes('..')||path.isAbsolute(file))throw Error('invalid startup module');
    files.push(file);
    return files.length===1?'<script defer src="startup-bundle.js"></script>':'';
  });
  const manifest=path.join(__dirname,'../target/startup-files.json');
  const refresh=files.length===1 && files[0]==='startup-bundle.js';
  if(refresh)files.splice(0,1,...JSON.parse(fs.readFileSync(manifest,'utf8')));
  if(files.some(file=>!/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.js$/.test(file)))throw Error('invalid module');
  if(files[0]!=='rust.js'||files.at(-1)!=='app.js')throw Error('entry order');
  const code="'use strict';\n"+files.map(f=>fs.readFileSync(path.join(ui,f),'utf8')).join('\n;\n');
  new vm.Script(code);
  fs.writeFileSync(path.join(ui,'startup-bundle.js'),code);
  fs.writeFileSync(html,page);
  if(refresh)return;
  fs.mkdirSync(path.dirname(manifest),{recursive:true});
  fs.writeFileSync(manifest,JSON.stringify(files));
};
