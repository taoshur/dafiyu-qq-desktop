import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {choiceIndex,createSongbook,tracks,matches} from '../adapter/songbook.mjs';

async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'df-songtest-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 for(const entry of ['audio/测试 - 甲.mp3','audio/测试 - 乙.m4a','audio/演示 — 丙.wav','audio/qwen-hidden.mp3',
   'audio/sing-hidden.mp3','state/owner-songs/个人 - 丁.wav','state/friend-songs/朋友 - 戊.mp3']){
   const p=join(root,entry);
   await mkdir(join(p,'..'),{recursive:true});await writeFile(p,'fixture');
 }
 const replies=[],sent=[],st={},outcomes=[];
 const api={root,save(){},result:r=>outcomes.push(r),log(){},delivery:()=> 'file',budget(){},limited:()=>false,remember(){},
   parse(input){return input.startsWith('点歌 ')?{title:input.slice(3)}:null},
   prepare:async (s,again)=>({...s,again,file:'sing-dafiyu-01234567890123456789.mp3'}),
   send:async (key,s,mode,guard)=>{guard();sent.push({key,s,mode})}
 };
 const book=createSongbook(api);
 const ctx={key:'private:10',message:{userId:'10'},privateChat:true,owner:true,st,allowed:()=>true,claim(){},
   reply:async text=>{replies.push(text);return true}};
 return {api,ctx,replies,sent,outcomes,run:(input,more={})=>book.run({...ctx,input,...more})};
}
test('titles, artists, generated assets and ordinal replies',async t=>{
 const {api}=await fixture(t);
 const rows=await tracks(api.root,'shared');
 assert.equal(rows.length,3);
 assert.equal(matches(rows,{title:'测试'}).length,2);
 assert.equal(matches(rows,{title:'演示'})[0].artist,'丙');
 assert.equal(matches(rows,{title:'甲'})[0].title,'测试');
 for(const text of ['就选第二个吧','第２首','选第2个版本','就要二号','2'])assert.equal(choiceIndex(text),2);
 for(const text of ['选2然后转发','你说第二个吗','0'])assert.equal(choiceIndex(text),0);
});
test('scoped choices survive sleep but cannot substitute changed recordings',async t=>{
 const {api,ctx,replies,sent,run}=await fixture(t);
 await run('/点歌 测试');
 assert.match(replies.at(-1),/选第一个/);
 const st=JSON.parse(JSON.stringify(ctx.st));
 assert.equal(await run('2',{message:{userId:'22'}}),false);
 await createSongbook(api).run({...ctx,st,input:'就选第二个吧'});
 assert.equal(sent.length,1);assert.equal(sent[0].mode,'file');
 await run('再唱一次',{st});
 assert.equal(sent[1].s.again,true);
 await run('/点歌 测试');
 for(const name of ['测试 - 甲.mp3','测试 - 乙.m4a'])await writeFile(join(api.root,'audio',name),'different bytes');
 await run('1');assert.match(replies.at(-1),/变动/);assert.equal(sent.length,2);
 await run('/点歌 测试');await run('取消点歌');assert.equal(await run('2'),false);
});
test('group cannot use owner assets or another member’s menu',async t=>{
 const {sent,run}=await fixture(t);
 const group={key:'group:30',owner:false,privateChat:false,atSelf:true};
 assert.equal(await run('点歌 个人',group),false);
 assert.equal(await run('点歌 朋友',group),false);
 assert.equal(await run('点歌 演示',{...group,atSelf:false}),false);
 await run('点歌 测试',group);
 assert.equal(await run('1',{...group,message:{userId:'11'}}),false);
 await run('1',{...group,atSelf:false});
 assert.equal(sent[0].s.library,'shared');
 await run('点歌 个人');assert.equal(sent[1].s.library,'owner');
});
test('cancel while preparing, no duplicate delivery or false success',async t=>{
 const {api,sent,outcomes,run}=await fixture(t);
 let release,ready;
 const started=new Promise(r=>ready=r);
 api.prepare=()=>new Promise(r=>{release=r;ready()});
 const p=run('/点歌 演示');await started;
 await run('取消点歌');release({});await p;
 assert.equal(sent.length,0);
 api.prepare=async()=>({file:'test.mp3'});
 let attempts=0;
 api.send=async()=>{attempts++;throw Error('unconfirmed')};
 await run('/点歌 演示');
 assert.equal(attempts,1);
 assert.equal(outcomes.at(-1).ok,false);
});

test('account switch, invalidated choices and quota do not reuse another menu',async t=>{
 const {api,ctx,sent,run,replies,outcomes}=await fixture(t);
 const a={selfId:777},b={selfId:888};
 await run('帮我点一首测试',a);
 assert.equal(await run('2',b),false);
 await run('2',a);
 assert.equal(sent.length,1);
 await run('再唱一次',b);
 assert.match(replies.at(-1),/没有可重发/);
 assert.equal(sent.length,1);
 await run('/点歌 测试',a);
 await run('/点歌 不存在',a);
 assert.equal(await run('1',a),false);
 await run('/点歌 测试',a);
 ctx.st.songMenus[0].until=Date.now()-1;
 assert.equal(await run('1',a),false);
 const prior=outcomes.length;
 api.budget=()=>{throw Error('quota')};
 api.limited=e=>e.message==='quota';
 await run('/点歌 演示',a);
 assert.match(replies.at(-1),/频率上限/);
 assert.equal(outcomes.length,prior);
 assert.equal(sent.length,1);
});
