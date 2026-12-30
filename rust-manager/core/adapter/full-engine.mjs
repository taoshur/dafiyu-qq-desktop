import {brotliDecompressSync} from 'node:zlib';
import {createHash} from 'node:crypto';
// Bridge ABI 1. Adapt verified modules in this worker only.
// The user's files, module resolution for tools and the compatibility launch are untouched.
import {registerHooks,createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {adapt,connect} from './resident.mjs';
import {join} from 'node:path';
const here=fileURLToPath(new URL('.',import.meta.url));
const stock=join(here,'qq-bridge');
const read=(root,f)=>readFileSync(join(root,f),'utf8').replaceAll('\r\n','\n');
const bridge='src/bridge.js',native='src/native.js';
function check(ok,part){if(!ok)throw Error('QQ Bridge ABI mismatch at '+part)}
function unique(text,mark,after=0){
 const i=text.indexOf(mark,after);
 check(i>=0 && text.indexOf(mark,i+mark.length)<0,mark.slice(0,44));
 return i;
}
// Only known, unedited previous release entries are replaced in memory.
// Config, roles, memory and the project tree stay in their original location.
const previousEntries=new Set([
 'd5a48eb62d16a13865db2d0bca4bae576b302a6be5a70119e1731a16e2e6f0a6',
 '8ec4e7f9b996307f4b35065efb0e104a44ad8f639ef38db062d7bfb11ebd7770',
 '1b001b3186aeee395a6c280033f191523f4056d06e5acfc0142aeeab928f1267',
 '7a7a893c968207807167ef6be7d4558090ccd74a235dbd5c33acfc084883d0a1',
  '43bee0ef15f259b86d1de966a43f4fff804e2c06b1960e88416ee5a9aa4789a8',
  'e2609c827bd063bf2ba8f1f867993f97dbf5c99a7ecd064c1e78a2a899fe1004'
]);
// These legacy fetchers reject QQ's ZIP before the face handler can decode it.
const legacyFaceFetchers=new Set([
 'f4b994565087034c092ae08796455be5c04a41ac98852ac9ce1b97eb9b41395b',
 'd5fe68552007253b7d51d8ecab9b4d628179409d1b5a2218b90338ae09f3367f',
]);
// Standard and verified historical installations use prebuilt sources. Only
// custom projects need the guarded source transformations at runtime.
const digest=text=>createHash('sha256').update(text).digest('hex');
function variant(){
 if(!process.env.DAFIYU_TASK_ID&&!process.env.DAFIYU_CHECK_RESIDENT)return 'compat';
 if(!process.env.DAFIYU_HARNESS_HOME)return 'desktop';
 return process.env.DAFIYU_HARNESS_ACCOUNT==='1'?'account':'api';
}
function resourceImports(){
 return [pathToFileURL(join(here,'songbook.mjs')).href,pathToFileURL(join(here,'compat/src/main/render-slot.js')).href];
}
export function prepareEntry(){
 const raw=read(stock,bridge);
 const source=compileEntry(raw,raw,['df:local-songbook','df:local-render-slot']);
 return {variant:variant(),base:digest(raw),source};
}
function stockEntry(raw){
 const file=join(here,'bridge-'+variant()+'.br');
 const packed=readFileSync(file);
 const text=brotliDecompressSync(packed,{maxOutputLength:2*1024*1024}).toString('utf8');
 const entry=JSON.parse(text);
 check(entry.variant===variant()&&entry.base===digest(raw),'prebuilt bridge');
 const [book,slot]=resourceImports();
 return entry.source.replace('"df:local-songbook"',()=>JSON.stringify(book))
  .replace('"df:local-render-slot"',()=>JSON.stringify(slot));
}
 function section(original,a,b){
   const i=unique(original,a),j=original.indexOf(b,i+a.length);
   check(j>i,a);return original.slice(i,j);
 }
function compileEntry(original,source,imports){
 // Node 24 loads these synchronous ES modules only for builds and modified trees.
 return createRequire(import.meta.url)('./compiler.mjs').compileEntry(original,source,imports,{check,unique,section,adapt});
}
export function assemble(root,{compile=false}={}){
 // Compare each source once per assembly. Never reuse a project after handoff.
 const packaged=root===stock;
 const original=read(stock,bridge);
 let source=packaged?original:read(root,bridge);
 const prior=previousEntries.has(digest(source));
 if(prior)source=original;
 check(!source.includes('let currentMode ='),'retired routing');
 const addon=join(stock,'src/dafiyu-core.node');
 const binding=read(stock,native);
 const local=packaged?binding:read(root,native);
 check(local===binding||['4.1.0','4.2.0','4.3.0','4.4.0','4.5.0','4.6.0','4.7.0','4.8.0','4.9.0','4.10.0','4.11.0','4.12.0','4.13.0','4.14.0'].some(v=>local===binding.replace("core.coreVersion() !== '4.15.0'","core.coreVersion() !== '"+v+"'")),'bindings');
 const launcher=read(stock,'scripts/start-bridge.mjs');
 check(packaged||read(root,'scripts/start-bridge.mjs')===launcher,'launcher');
 source=!compile && source===original ? stockEntry(original) : compileEntry(original,source,resourceImports());
 function replace(a,b){const i=unique(source,a);source=source.slice(0,i)+b+source.slice(i+a.length)}
 // Serve the console paired with the running engine even for an older data directory.
 if(prior)replace("from './space-tools.js'",'from '+JSON.stringify(pathToFileURL(join(stock,'src/space-tools.js')).href));
 const oldConsole = !prior && !packaged && existsSync(join(root,'public/console.html')) &&
    ['d692cceeca2103787b73fd001177307047dcb9fc5924796f18bb17787b2d4c4a',
     '02cddb0a28c0e8d7bd6cb362c17d0e1cff053d3bd8a7a6e67f00726f20b21e6e',
     '7a81eebab17969440b14e2fa8ea6bddd30532a547c44270fb71b52d8379bb97c',
     '3ad11b458701019546fa03d7a04c886ef6cda204cbd5f7bbd444eb967091ec19'].includes(digest(read(root,'public/console.html')));
if(prior || oldConsole)replace("path.join(ROOT, 'public', 'console.html')",JSON.stringify(join(stock,'public/console.html')));
 // Keep local media customizations and every other downloader unchanged.
 const helper='src/safe-fetch.js';
 const faceBlock=section(original,'  async function fetchFaceMedia(media) {','  async function resolveMediaList(mediaList) {');
 if(source.includes(faceBlock) && existsSync(join(root,helper)) &&
    legacyFaceFetchers.has(digest(read(root,helper)))){
   const loader=JSON.stringify(pathToFileURL(join(stock,helper)).href);
   replace(faceBlock,faceBlock.replace('await safeFetchBuffer(String(face.url)',
     'await (await import('+loader+')).safeFetchBuffer(String(face.url)'));
 }
 const vision=section(original,'  async function resolveMediaList(mediaList) {','  async function fetchMediaData(mediaList) {');
 if(source.includes(vision)){
   replace(vision,`  async function resolveMediaList(mediaList,valid) {
    return (${visionParts.toString()})(mediaList,{fetchFace:fetchFaceMedia,fetchImage:fetchOneBotImage,
      core,maxCount:MAX_MEDIA_COUNT,maxBytes:MAX_MEDIA_BYTES,valid});
  }
`);
   replace('      const imageParts = await resolveMediaList(opts.media);',`      const epoch=wakeState?.mediaEpoch;
      const loaded=typeof loadPhoto==='function'?await loadPhoto(opts.media):null;
      if(epoch!==wakeState?.mediaEpoch||wakeBlocked()||!sessionAllowed(key))return skipWake();
      const imageParts = loaded??await resolveMediaList(opts.media,()=>epoch===wakeState?.mediaEpoch);
      if(epoch!==wakeState?.mediaEpoch)return skipWake();`);
 }
 const target=realpathSync(join(root,bridge));
 const bound=realpathSync(join(root,native));
 const nativeSource=binding.replace("fileURLToPath(new URL('./dafiyu-core.node', import.meta.url))",()=>JSON.stringify(addon));
 check(nativeSource!==binding,'native path');
 const sources=new Map([[pathToFileURL(target).href,source],[pathToFileURL(bound).href,nativeSource]]);
 // Fast replies narrow the initial retrieval. Keep the callback local to this turn.
 const injection='src/memory/inject.js', retrieval='src/memory/retrieve.js';
 function matchingSource(file){
   if(!existsSync(join(root,file)))return;
   const text=read(root,file);
   if(packaged||text===read(stock,file))return text;
 }
 const injectionSource=matchingSource(injection);
 const retrievalSource=injectionSource&&matchingSource(retrieval);
 if(retrievalSource){
    const inject=injectionSource.replace('memoryInjection({ convKey, st, fallback })','memoryInjection({ convKey, st, fallback, onSelection })')
       .replace('speakerQqs: q.speakerQqs,','onSelection, speakerQqs: q.speakerQqs,');
    const retrieve=retrievalSource.replace('function retrieveMemoryForPrompt(db, {','function retrieveMemoryForPrompt(db, { onSelection,')
       .replace('if (used.length) {',`if(onSelection){
          onSelection(final=>{
            const included=new Set(String(final||'').split('\\n').map(s=>s.trim()));
            const kept=used.filter((_,n)=>included.delete(lines[n].trim()));
            try{if(kept.length)touchRecalled(db,kept,{now,config:cfg})}catch{}
            return {memoryFound:used.length,memoryUsed:kept.length};
          });
       }else if (used.length) {`);
    check(inject.includes('onSelection, speakerQqs')&&retrieve.includes('const kept=used.filter'),'recall selection');
    sources.set(pathToFileURL(realpathSync(join(root,injection))).href,inject);
    sources.set(pathToFileURL(realpathSync(join(root,retrieval))).href,retrieve);
 }
 const diaryModule='src/diary.js', diaryCode=matchingSource(diaryModule);
 const payload="core.diary(file,'save',{date,body,now,";
 if(diaryCode?.includes(payload)){
    sources.set(pathToFileURL(realpathSync(join(root,diaryModule))).href,
      diaryCode.replace(payload,payload+"account:input.account||'',conv:input.conv||'',"));
 }
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT){
   const growth='src/memory/growth-hook.js', originalGrowth=read(stock,growth);
   if(packaged||read(root,growth)===originalGrowth){
     const a=unique(originalGrowth,'    let kind = null; let topic = null; let traits = [];');
     const b=unique(originalGrowth,'    const r = recordExperience(d, {',a);
     const c=unique(originalGrowth,'    const directedAt = lastDirectiveAt.get(convKey)',b);
     const d=unique(originalGrowth,'  }, \x27noteTool\x27);',c);
     const code="import {core as growthCore} from '../native.js';\n"+originalGrowth.slice(0,a)+`    const action=growthCore.growthAction(name,String(args||''),Date.now()-(lastDirectiveAt.get(convKey)||0));
    if(!action)return;
    const {kind,topic,traits,signal,source,evidence,weight}=action;
`+originalGrowth.slice(b,c)+`    if(!weight)stats.passiveSkipped++;
    recordInterestSignal(d,{topic,kind:signal,source,convKey,note:name,weight});
    if(!weight)return;
    for(const traitKey of traits){
      const ev=addEvidence(d,{traitKey,convKey,experienceId:r.id,note:(name+' '+topic).slice(0,60),kind:evidence,source:evidence,weight});
      if(ev&&!ev.duplicate)stats.evidence++;
    }
`+originalGrowth.slice(d);
     sources.set(pathToFileURL(realpathSync(join(root,growth))).href,code);
   }
   const dsh='src/dsh-client.js', client=read(root,dsh);
   const start=unique(client,'    const endpoint = endpointOf(method);',unique(client,'  async callUnary('));
   const end=unique(client,'    this.onEnvelope(full);',start);
   const originalClient=packaged?client:read(stock,dsh);
   check(originalClient.includes(client.slice(start,end))&&client.includes('import { core,'),'DSH RPC ABI');
   sources.set(pathToFileURL(realpathSync(join(root,dsh))).href,client.slice(0,start)+`    const message=core.dshRequest(method,JSON.stringify(payload??{}),this.mintRpcId());
    this.onEnvelope(message);
    const response=await this.postJson('/api/'+message.method,message,signal,timeoutPolicy);
    const full=core.dshResponse(message.rpcId,await response.text());
`+client.slice(end));
   const hook=realpathSync(join(root,'src/memory/hook.js'));
   const hooks=readFileSync(hook,'utf8');
   check(hooks.includes('function startWorkerIfNeeded(')&&hooks.includes('function memoryConf('),'memory worker ABI');
   sources.set(pathToFileURL(hook).href,hooks+`
globalThis.__dfBridge.memoryTick=async()=>{
 const cfg=memoryConf();
 if(cfg.ingest===false||cfg.enabled===false||cfg.extract!==true)return;
 startWorkerIfNeeded(getMemoryDb(),cfg);
 await worker?.tick();
};`);
   const file=realpathSync(join(root,'src/memory/worker.js'));
   let code=read(root,'src/memory/worker.js')
     .replace('if (review.enabled !== true) return 0;', 'if (cfg.enabled === false || cfg.ingest === false || cfg.extract === false) return 0;')
     .replace('observeOnly: cfg.observeOnly','observeOnly: true')
     .replaceAll('保留待审','保留后台记录');
   const timer=unique(code,'  timer = setInterval(tick, cfg.intervalMs);');
   const ret=unique(code,'  return { stop: () => clearInterval(timer), tick, shouldRun };',timer);
   const deadlines=code.slice(timer,ret);
   check(read(stock,'src/memory/worker.js').includes(deadlines),'worker timer ABI');
   // The Rust clock is independent of worker recycling. Preserve the old default
   // timer for old configurations without an explicit extraction preference.
   code=code.slice(0,timer)+`  if(globalThis.__MEMORY_CONF__?.extract!==true){
${deadlines}  }
  const scheduled=async()=>{await tick();globalThis.__dfBridge.memoryBackoff(backoffMs)};
`+code.slice(ret).replace('clearInterval(timer), tick, shouldRun','clearInterval(timer), tick:scheduled, shouldRun');
   const tick='const r = await runExtractionCycle({ db, callModel, config: cfg, log });';
   check(code.split(tick).length===2,'extraction ABI');
   sources.set(pathToFileURL(file).href,code.replace(tick,'let r;globalThis.__dfBridge.active++;try{r=await runExtractionCycle({ db, callModel, config:cfg,log })}finally{globalThis.__dfBridge.active--}'));
 }
 return sources;
}
async function install(){
 process.env.TOKIO_WORKER_THREADS ??= '2';
 const sources=assemble(process.cwd());
 const core=createRequire(import.meta.url)(join(stock,'src/dafiyu-core.node'));
 check(core.socialDraft && core.socialContent && core.diaryPlan && core.diaryDraft && core.diaryFinish && core.VisionBatch && core.dshObserved && core.lowSignalTurn && core.privateContext && core.Completion?.prototype.chat && core.FullEngine && core.PromptQueue && core.renderOnebot && core.wakePacket && core.coverDirected && core.coreVersion()==='4.15.0','native ABI');
 if(process.env.DAFIYU_TASK_ID||process.env.DAFIYU_CHECK_RESIDENT)check(core.dshRequest&&core.dshResponse,'DSH bindings');
 if(process.env.DAFIYU_TASK_ID){
   connect();
   if(process.env.DAFIYU_HARNESS_HOME){
     const {embeddedClient,startEmbedded,projectHome}=await import('./harness/runtime.mjs');
     const cfg=JSON.parse(read(process.cwd(),'config.json').replace(/^\uFEFF/,''));
     const base=process.env.DAFIYU_HARNESS_HOME;
     process.env.DSH_HOME=projectHome(base,process.cwd());
     delete process.env.DSH_LAUNCH_TOKEN;
     const ctl=globalThis.__dfBridge;
     ctl.cameraPreview=part=>cameraPreview(part,core);
     // The resident gateway sends this frame before it accepts new work.
     await ctl.initialAgenda;
     ctl.takeHarnessClient=Client=>{
       delete ctl.takeHarnessClient;
       // No network connection until an agent task explicitly wakes the host.
       const api=embeddedClient(Client);
       const account=process.env.DAFIYU_HARNESS_ACCOUNT==='1';
       let host,opening;
       ctl.hostPid=()=>host?.alive()?host.pid:null;
       const auth=api.ensureAuth.bind(api);
       api.ensureAuth=signal=>{
         if(!host?.alive())throw Error('内置 DSH 尚未启动');
         return auth(signal);
       };
       ctl.openHarness=()=>{
         if(opening)return opening;
         if(host?.alive())return Promise.resolve();
         ctl.active++;ctl.harnessStarting=true;ctl.changed();
         const wakeStart=performance.now();
         opening=startEmbedded(base,process.cwd(),cfg,account).then(async next=>{
           host=next;
           api.invalidateAuth();
           api.baseUrl=host.origin;
           api.auth.token=api.launchToken=host.token;
           api.tokenExplicit=true;
           if(account){
             const info=await api.callUnary('account/getState',{},AbortSignal.timeout(8000));
             if(info?.result?.value?.status!=='credential-stored')throw Error('请先在智能体页登录 DeepSeek 账号');
           }
           await ctl.onHostReady();
           if(!ctl.hostReady())throw Error('内置 DSH 接口尚未就绪');
           ctl.wakeMs=Math.round(performance.now()-wakeStart);
         }).catch(error=>{
           host?.close();host=null;
           throw error;
         }).finally(()=>{ctl.active--;opening=null;ctl.harnessStarting=false;ctl.changed()});
         return opening;
       };
       return api;
     };
   }
 }
 registerHooks({load(url,context,next){
   if(!sources.has(url))return next(url,context);
   const source=sources.get(url);
   sources.delete(url);
   return {format:'module',source,shortCircuit:true};
 }});
}
if(process.argv[2]==='--check-contract'||process.argv[1]?.endsWith('bridge.js')){
 try{await install()}catch(e){console.error(e.message);process.exit(78)}
}

// Limit the model copy of large camera photos only. Preserve tall screenshots,
// unknown formats and originals in the media store.
function hasCameraTag(exif){
 if(!exif||exif.length<16)return false;
 const le=exif.toString('ascii',6,8)==='II';
 const short=i=>le?exif.readUInt16LE(i):exif.readUInt16BE(i);
 const long=i=>le?exif.readUInt32LE(i):exif.readUInt32BE(i);
 if(short(8)!==42)return false;
 const start=6+long(10);
 if(start<14||start+2>exif.length)return false;
 const count=short(start);
 if(count>512||start+2+12*count>exif.length)return false;
 for(let n=0;n<count;n++){
  const pos=start+2+n*12;
  // IFD0 Model, ASCII. Unknown or malformed metadata never triggers resizing.
  if(short(pos)===0x110&&short(pos+2)===2&&long(pos+4)>1)return true;
 }
 return false;
}
export async function cameraPreview(part,core){
 if(part?.mediaType!=='image/jpeg'||typeof part.data!=='string'||part.data.length<131072)return part;
 try{
  const bytes=Buffer.from(part.data,'base64');
  const size=core.imageDimensions(bytes);
  if(!size)return part;
  const {width:w,height:h}=size,area=w*h;
  if(area<3600000||area>20000000||Math.max(w,h)/Math.min(w,h)>1.8)return part;
  // EXIF camera tags are a conservative gate, not a guarantee of legibility.
  // A phone screenshot commonly has JPEG encoding but no camera tags.
  if(!bytes.subarray(0,65536).includes(Buffer.from([69,120,105,102,0,0])))return part;
  const sharp=createRequire(import.meta.url)('./harness/node_modules/sharp');
  const input=sharp(bytes,{limitInputPixels:20000000,failOn:'error'});
  const meta=await input.metadata();
  if(meta.format!=='jpeg'||meta.width!==w||meta.height!==h||!hasCameraTag(meta.exif)||meta.pages>1||
     meta.space!=='srgb'||meta.depth!=='uchar')return part;
  const output=await input.rotate().resize({width:1920,height:1920,fit:'inside',withoutEnlargement:true})
   .jpeg({quality:90,chromaSubsampling:'4:4:4'}).toBuffer();
  if(output.length>=bytes.length)return part;
  return {...part,data:output.toString('base64')};
 }catch{return part}
}

// Scope media to this conversation and session. Never cache arbitrary URLs,
// unsuccessful fetches or bytes beyond the request. Dedup by contents too.
export async function visionParts(list, {fetchFace,fetchImage,core,maxCount,maxBytes,valid}) {
  const parts=[], byRef=new Map(), batch=new core.VisionBatch(maxBytes);
  const note=text=>parts.push({type:'text',text});
  for(let i=0;i<Math.min(list.length,maxCount);i++){
    const m=list[i];
    if(!m || typeof m!=='object')continue;
    const face=m.kind==='face', label=(face||m.kind==='sticker'?'表情':'图片')+(i+1);
    const ref=JSON.stringify(m);
    const prior=byRef.get(ref);
    const data=prior ? null : await (face?fetchFace:fetchImage)(m);
    if(!valid())return [];
    const desc=prior?.desc??String(data?.text||m.summary||'').replace(/[\x00-\x1f]/g,' ').slice(0,96);
    const title='['+label+(desc?' · 附带说明「'+desc+'」':'')+']';
    if(prior){note(title+'（与'+prior.label+'相同）');continue}
    const buf=data?.buffer;
    if(!buf?.length){note(title+'（未取得图像，仅有说明）');continue}
    if(buf.length>maxBytes){note(title+'（超过大小上限）');continue}
    const check=batch.inspect(buf,label);
    if(check.overflow){note(title+'（图片总大小超限）');continue}
    byRef.set(ref,{label:check.duplicate||label,desc});
    if(check.duplicate){note(title+'（与'+check.duplicate+'相同）');continue}
    note(title+(check.long ?
      ' 长图，请从上往下分段阅读，优先看与当前问题有关的文字。看不清的数字不要猜。':''));
    parts.push({type:'image',mediaType:data.mimeType||(face?'image/png':'image/jpeg'),data:buf.toString('base64')});
  }
  if(list.length>maxCount)note('另有 '+(list.length-maxCount)+' 张超过上限，已跳过。');
  return parts;
}
