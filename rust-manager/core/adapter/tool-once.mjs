// Private, owner-requested local tasks. No provider URL, destination or executable from chat.
import fs from 'node:fs/promises';
import path from 'node:path';
const root=process.cwd();
async function run() {
 let input='';
 for await(const data of process.stdin){input+=data;if(input.length>8192)throw Error()}
 const {kind,text}=JSON.parse(input);
 const social=JSON.parse((await fs.readFile('config.json','utf8')).replace(/^\uFEFF/,'')).socialV2;
 if(!text?.trim()||text.length>1500||social.enabled===false)throw Error();
 if(kind==='draw'){
   const ig=social.imageGen;
   if(ig?.enabled===false||ig?.provider!=='local'||social.tools?.draw===false||social.tools?.sendImage===false)throw Error();
   const {drawLocally}=await import('./qq-bridge/src/local-drawing.js');
   const png=await drawLocally(ig,text,8*1024*1024);
   if(png.length<24||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error();
   return {type:'image',data:{file:'base64://'+png.toString('base64')}};
 }
 if(kind==='cover'){
   const singing=social.singing,voice=social.voice??{};
   if(singing?.enabled!==true||voice.enabled===false||social.tools?.sendVoice===false)throw Error();
   const audio=path.join(root,'audio');
   const tracks=(await fs.readdir(audio,{withFileTypes:true})).filter(p=>p.isFile()&&!p.isSymbolicLink()&&
     !/^(sing-|say-|tts-)/i.test(p.name)&&/\.(mp3|wav|flac|ogg|m4a|opus|aac)$/i.test(p.name)&&
     path.parse(p.name).name.normalize('NFKC').toLowerCase()===text.normalize('NFKC').toLowerCase());
   if(tracks.length!==1)return {notice:'请填写共享曲库中唯一的完整曲名，不含扩展名。'};
   const {makeDafiyuCover,singingAudioLimits}=await import('./qq-bridge/src/dafiyu-cover.js');
   const {inspectAudio}=await import('./qq-bridge/src/voice-core.js');
   const limits=singingAudioLimits(singing,{...voice,maxBytes:Number(voice.maxBytes)>0?Number(voice.maxBytes):20971520});
   const cover=await makeDafiyuCover(root,path.join(audio,tracks[0].name),singing,limits,{title:text});
   const file=await fs.realpath(cover.output);
   if(path.dirname(file)!==await fs.realpath(audio)||!/^sing-dafiyu-[\da-f]{20}\.mp3$/i.test(path.basename(file))||
     !(await inspectAudio(file,limits)).ok)throw Error();
   return {type:'record',data:{file}};
 }
 throw Error();
}
try{const result=await run();process.stdout.write(JSON.stringify(result));}catch{process.exitCode=1}
