'use strict';
// Inputs come exclusively from a clean 2.4.0 build with pinned public runtime
// files. No installed profile, logs or authentication material may enter stage.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const pins=require('./snow-runtime.json');
function check(root){
 if(!fs.existsSync(path.join(root,'onebot-rust.node')))throw Error('Standard build needs a clean DAFIYU_SNOW_BUILD_ROOT with the Rust gateway');
 if(['config','data','logs'].some(d=>fs.existsSync(path.join(root,d))))throw Error('SnowLuma profile in build');
 for(const [name,value] of Object.entries(pins)){
  const file=path.join(root,name);
  if(!fs.lstatSync(file).isFile()||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==value)
    throw Error('SnowLuma 2.4.0 component mismatch: '+name);
 }
}
function stage(resources,source=process.env.DAFIYU_SNOW_BUILD_ROOT){
 const root=path.join(resources,'SnowLuma');
 if(source){
   if(!path.isAbsolute(source)||!fs.existsSync(path.join(source,'.private-build'))||
      ['config','data','logs'].some(d=>fs.existsSync(path.join(source,d))))throw Error('Expected clean SnowLuma build directory');
   check(source);
   for(const name of Object.keys(pins))fs.copyFileSync(path.join(source,name),path.join(root,name));
   check(root);
 }
}
module.exports={check,pins,stage};
if(require.main===module)stage(path.resolve(__dirname,'../stage/resources'));
