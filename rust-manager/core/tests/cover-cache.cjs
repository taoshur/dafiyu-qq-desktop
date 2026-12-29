// Compare Rust cache keys with the original JS renderer over disposable assets.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=path.resolve(__dirname,'../../target');
const tmp=fs.mkdtempSync(path.join(process.argv[2]||base,'cover44-')), audio=path.join(tmp,'audio');
const put=(f,data=f)=>{const file=path.join(tmp,f);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,data);return file};
async function main(){
 const js=fs.readFileSync(path.resolve(__dirname,'../../../vendor/qq-bridge/src/dafiyu-cover.js'),'utf8')
 .replace("import { inspectAudio } from './voice-core.js';","const inspectAudio=async()=>({ok:true,duration:1,codec:'mp3'});")
 .replace("if (cacheOnly) return null;","if (cacheOnly) return name;");
 assert.ok(js.includes('if (cacheOnly) return name;'));
 const {makeDafiyuCover}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const input=put('audio/测试曲目.mp3');
 for(const f of ['voice.wav','dafiyu_singing_v1.wav','cover.py','cover_rvc_v4.py','cover_repair.py','cover_soulx.py','split_vocals.py','cover_transitions.py',
 'models/seed-svc.pth','models/seed-svc.yaml','Seed-VC/inference.py','tools/audiocpp_cli.exe','models/rvc_dafiyu_v4/assets/weights/dafiyu_v4.pth','models/gender_centroids.npz','models/sep/bs-roformer-ep368-q8_0.gguf','models/sep/kara2_cuda_fp16.ts','models/sep/foxjoy_cuda_fp16.ts','dafiyu_render_1215/script.py','dafiyu_render_1219/a.py','voice-color.wav'])put(f);
 const soulx={model:put('sample.bin'),runtime:put('sample.exe')};
 const cases=[];
 // Give each case its own working directory when portable metadata changes.
 for(const opts of [{},{engine:'seed-vc',repairTitles:['测试曲目']},{engine:'soulx-svc',soulx},{engine:'rvc-v4'},{engine:'rvc-v4',portable:true}]){
   const installDir=path.join(tmp,'test'+cases.length);
   fs.mkdirSync(installDir);
   for(const f of fs.readdirSync(tmp).filter(x=>!x.startsWith('test')&&x!=='audio'))fs.cpSync(path.join(tmp,f),path.join(installDir,f),{recursive:true});
   if(opts.portable)fs.writeFileSync(path.join(installDir,'engine.json'),JSON.stringify({renderer:'seed-svc-dual'}));
   const config={...opts,installDir,pitchByTitle:{'测试曲目':2}};
   const output=await makeDafiyuCover(tmp,input,config,{},{title:'测试曲目',cacheOnly:true});
   assert.match(output,/^sing-dafiyu-[a-f0-9]{20}\.mp3$/);
   if(opts.engine==='rvc-v4'&&!opts.portable){
     // Historical non-portable builds placed the centroids after the other weights.
     const old=js.replace('for (const file of rvcAssets) {',
       'for (const file of [0,2,3,4,5,1].map(i=>rvcAssets[i])) {');
     const prior=await import('data:text/javascript;base64,'+Buffer.from(old).toString('base64'));
     const query={title:'测试曲目',cacheOnly:true};
     const name=await prior.makeDafiyuCover(tmp,input,config,{},query);
     assert.notEqual(output,name);
     put('audio/'+name,Buffer.alloc(2048));
     const hit=await makeDafiyuCover(tmp,input,config,{},query);
     assert.equal(hit.name,name);
     assert.equal(hit.cached,true);
     const other=await makeDafiyuCover(tmp,input,{...config,pitchByTitle:{}},{},query);
     assert.equal(typeof other,'string','pitch change must miss old cache');
     const owner=await makeDafiyuCover(tmp,put('state/owner-songs/测试曲目.mp3','audio/测试曲目.mp3'),
       config,{},{...query,library:'owner',privateSource:true});
     assert.equal(typeof owner,'string');
     assert.ok(!fs.existsSync(path.join(tmp,'state/owner-songs/covers')));
   }
   cases.push({config,input,output});
 }
 console.log(put('cases.json',JSON.stringify(cases)));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
