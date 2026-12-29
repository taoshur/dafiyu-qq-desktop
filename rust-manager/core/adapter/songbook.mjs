// Local songs only. Menus contain opaque IDs, never paths supplied by a chat.
// Resolve again after a choice, so a changed/removed recording cannot be substituted.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

const fold=v=>String(v??'').normalize('NFKC').toLowerCase().replace(/\s+/g,'').trim();
const label={shared:'共享',owner:'主人',friend:'好友'};
const directories={shared:'audio',owner:'state/owner-songs',friend:'state/friend-songs'};
const plain=s=>s.normalize('NFKC').trim().replace(/[。!?！？]+$/u,'').trim();
const repeat=/^(?:这首)?(?:再唱一次|再唱一遍|重唱上首|重发上首|再发一次文件)[吧呀]?$/u;
const cancel=/^(?:取消点歌|取消翻唱|不唱了|取消|算了)$/u;
export function choiceIndex(input){
 const m=plain(input).match(/^(?:(?:就)?(?:选择|选|要))?\s*第?\s*([一二三四五六七八九十]|[1-9]\d?)\s*(?:个版本|个|首|版|号)?(?:吧)?$/u);
 return m ? Number(m[1])||' 一二三四五六七八九十'.indexOf(m[1]) : 0;
}
export async function tracks(root,library){
 const dir=path.join(root,directories[library]);
 let files;
 try {
   if(!(await fs.lstat(dir)).isDirectory())return [];
   files=await fs.readdir(dir,{withFileTypes:true});
 }catch(e){if(e.code==='ENOENT')return [];throw e}
 const rows=[];
 for(const item of files){
   if(!item.isFile()||!/^(?!(?:sing-|say-|tts-|qwen-))[^<>\[\]\r\n]+[.](mp3|wav|ogg|opus|flac|aac|m4a)$/iu.test(item.name))continue;
   const file=path.join(dir,item.name),stem=path.parse(item.name).name;
   const parts=stem.match(/^(.+?)\s+[-–—]\s+(.+)$/u)??stem.match(/^(.+?)\s*[-–—]\s*(.+)$/u);
   const title=parts?.[1]?.trim()||stem,artist=parts?.[2]?.trim()||'';
   const id=createHash('sha256').update(library+'\0'+item.name).digest('hex');
   rows.push({id,library,title,artist,stem,file});
 }
 return rows.sort((a,b)=>a.stem.localeCompare(b.stem,'zh'));
}
export function matches(rows,req){
 const t=fold(req.title),a=fold(req.artist);
 const exact=rows.filter(x=>a?fold(x.title)===t&&fold(x.artist)===a:
   fold(x.stem)===t||fold(x.title)===t);
 if(exact.length||a)return exact;
 if(req.artistTitle){
   const split=matches(rows,req.artistTitle);
   if(split.length)return split;
 }
 return rows.filter(x=>t&&fold(x.artist)===t);
}
async function identity(row){
 const stat=await fs.lstat(row.file);
 if(!stat.isFile())throw Error('曲库文件已变化');
 return row.id+'-'+stat.size+'-'+stat.mtimeMs;
}
export function createSongbook(api){
 let tail=Promise.resolve();
 const jobs=new Map();
 const save=api.save;
 function remember(st,who,data){
   const rest=(st.songMenus||[]).filter(x=>x?.who!==who && x?.until>Date.now()).slice(-31);
   st.songMenus=data?[...rest,{...data,who,until:Date.now()+180000}]:rest;
   save();
 }
 function task(stage,ok){
   try{api.result({stage,ok,at:Date.now()})}catch{api.log('无法记录点歌状态')}
 }
 async function run(ctx){
   const {key,st,message,privateChat,atSelf,quote,mentions,owner,allowed,claim}=ctx;
   const reply=ctx.reply;
   if(!privateChat&&!message.userId)return false;
   const who=String(message.userId||key);
   const account=String(ctx.selfId??'');
   const token=JSON.stringify([account,key,who]);
   const input=plain(ctx.input).replace(/^@?大肥鱼[\s,、:]*/u,'');
   const menu=st.songMenus?.find(x=>x?.who===who && x.account===account && x.until>Date.now());
   const job=jobs.get(token);
   const index=menu?.choices?choiceIndex(input):0;
   const stop=cancel.test(input) && (menu?.choices||job||owner&&st.pendingOwnerCover||input==='取消点歌');
   if(!privateChat&&!quote&&!atSelf&&!/^\s*@?大肥鱼/u.test(ctx.input)&&(!(index||stop||menu&&repeat.test(input))||mentions))return false;
   if(!allowed())return false;
   if(stop){
     claim();
     if(job&&!job.sending)job.cancelled=true;
     remember(st,who,null);
     if(owner)st.pendingOwnerCover=null;
     st.sharedCoverByUser?.delete(who);
     save();
     await reply(job?.sending?'已提交发送，无法取消。':'已取消这次点歌。');
     return true;
   }
   const again=repeat.test(input);
   const slash=/^\/(?:点歌|翻唱)\s+/u.test(input);
   if(slash&&!owner)return false;
   const text=slash?input.slice(1):input.replace(/^(?:请|帮我|给我)?点一首\s*/u,'点歌 ');
   const req=again||index?null:api.parse(text,owner);
   if(!again&&!index&&(!req||req.type&&req.type!=='cover'||req.sourceUrl||req.gequhaiPage||req.cacheOnly))return false;
   if(job&&!job.cancelled){
     claim();await reply('上一首还在处理中，可回复「取消点歌」。');return true;
   }
   const active={cancelled:false,sending:false};
   jobs.set(token,active);
   const live=()=>!active.cancelled&&allowed();
   const guard=()=>{if(!live())throw Error('请求已取消')};
   const notify=text=>{
     if(jobs.get(token)===active)jobs.delete(token);
     return reply(text);
   };
   let stage='source';
   try{
     let selected,delivery=req?.delivery;
     if(again){
       const last=menu?.last??(owner&&st.lastOwnerCover?.account===account?st.lastOwnerCover:null);
       if(!last){claim();await notify('没有可重发的翻唱，请先点一首歌。');return true}
       const library=last.library??(last.privateSource?'owner':'shared');
       if(library!=='shared'&&!(owner&&library==='owner'))return false;
       selected={...last,library};
       delivery=input==='再发一次文件'?'file':last.delivery;
     }else{
       const rows=await tracks(api.root,'shared');
       if(owner)rows.push(...await tracks(api.root,'owner'));
       guard();
       if(index){
         const id=menu.choices[index-1];
         claim();
         if(!id){await notify('这个编号不在列表里，请重新选。');return true}
         selected=rows.find(x=>id.startsWith(x.id+'-'));
         if(!selected||await identity(selected)!==id){
           remember(st,who,null);await notify('曲库已变动，请重新点歌。');return true;
         }
         delivery=menu.delivery;
       }else{
         const choices=matches(rows,req);
         if(!choices.length){
           if(menu?.choices)remember(st,who,null);
           if(!slash)return false;
           claim();await notify('本地曲库没有匹配的歌曲，请核对歌名或歌手。');return true;
         }
         claim();
         if(choices.length>1||fold(choices[0].artist)===fold(req.title)){
           const shortlist=choices.slice(0,10);
           const ids=await Promise.all(shortlist.map(identity));
           guard();
           if(owner)st.pendingOwnerCover=null;
           const list=shortlist.map((x,i)=>(i+1)+'. '+x.stem+'（'+label[x.library]+'）').join('\n');
           remember(st,who,{account,choices:ids,delivery});
           if(!await notify('3 分钟内回复「选第一个」或编号，也可回复「取消点歌」。\n'+list )&&st.songMenus.some(m=>m.choices===ids))remember(st,who,null);
           return true;
         }
         selected=choices[0];
       }
     }
     if(again)claim();
     if(owner)st.pendingOwnerCover=null;
     remember(st,who,null);
     const selectedId=again?null:await identity(selected);
     if(jobs.size>8){await notify('点歌队列已满，请稍后再试。');return true}
     const execute=async()=>{
       guard();
       api.budget(key);
       if(!again&&await identity(selected)!==selectedId)throw Error('曲库已变化');
       stage='render';
       task(stage,null);
       const cover=await api.prepare(selected,again);
       guard();
       stage='delivery';
       active.sending=true;
       const mode=delivery||api.delivery();
       await api.send(key,cover,mode,guard);
       task(stage,true);
       if(!live())return;
       const last={title:selected.title,library:selected.library,filename:path.basename(cover.file),delivery:mode};
       if(owner)api.remember(key,cover,account);
       remember(st,who,{account,last});
     };
     const queued=tail.then(execute);
     tail=queued.catch(()=>{});
     await queued;
     return true;
   }catch(e){
     if(live()){
       claim();
       const limited=api.limited(e);
       if(!limited)task(stage,false);
       const detail=limited?'已达到发送频率上限，请稍后再试。':
         stage==='delivery'?'QQ 发送暂未确认，请先检查聊天记录。':
         stage==='render'?'未能准备翻唱，请检查曲库和本机翻唱环境。':'暂时无法读取曲库。';
       await notify(detail);
     }
     return true;
   }finally{
     if(jobs.get(token)===active)jobs.delete(token);
   }
 }
 return {run};
}
