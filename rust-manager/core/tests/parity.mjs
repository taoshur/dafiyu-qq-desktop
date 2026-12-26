import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);
const root=process.env.DF_TEST_BUILD?path.join(process.env.DF_TEST_BUILD,'resources'):fileURLToPath(new URL('../../stage/resources/',import.meta.url));
const src=path.join(root,'qq-bridge/src');
const load=f=>import(pathToFileURL(path.join(src,f)));
const core=require(path.join(src,'dafiyu-core.node'));
const {truncateText}=await load('md-to-plain.js');
const {classifyCandidate}=await load('memory/quality.js');
const code=f=>fs.readFileSync(path.join(src,f),'utf8');
const quality=code('memory/quality.js');
const original=Function('policyCore',quality.slice(quality.indexOf('const PRIVATE_PATTERNS'),quality.indexOf('export function recordOpsEvent')).replace('export function','function')+'\nreturn classifyCandidate')(null);
let cases=0;
const opts={now:1800000000000};
for(const category of ['plan','preference','trait','tech','hobby','identity'])
for(const kind of ['fact','event'])
for(const certainty of ['quote','uncertain','certain'])
for(const subjectQq of [42,null])
for(const value of ['日常','住院','模拟器报错','桥接断线 验证码'])
for(const evidence_count of [0,1,2,3]){
 const item={kind,category,certainty,value,evidence_count,subjectQq,happenedAt:10000};
 assert.deepEqual(classifyCandidate(item,opts),original(item,opts));cases++;
}
const body=code('bridge.js');
function fn(start,end,ret,enabled){
 return Function('core','truncateText','selfNickname','isDirectedAtAi',body.slice(body.indexOf(start),body.indexOf(end,body.indexOf(start)))+'\nreturn '+ret)(enabled?core:null,truncateText,'大肥鱼',s=>s.endsWith('？'));
}
const create=enabled=>[
 fn('function sanitizeMediaSummary','function allowed(kind','extractMediaFromSegments',enabled),
 fn('function evaluateWakeTriggerV2','function noteModelMessagesV2','[evaluateWakeTriggerV2,readThroughSeqV2]',enabled)];
const [media,[wake,cursor]]=create(true),[legacy,[oldWake,oldCursor]]=create(false);
for(const type of ['image','mface','face','text','video'])
for(const summary of ['a\nb\0c','猫'.repeat(59)+'🎉',' 🐳 ','']){
 const parts=[{type,data:{summary,id:32,emoji_id:'23',emojiPackageId:12,key:'t',sub_type:0,file:'本地测试'}}];
 assert.deepEqual(media(parts),legacy(parts));cases++;
}
for (const text of ['DSL','DS','大肥鱼','问号？','这是ADS','DS1','叫ds吧','hi']){
 for(const triggers of [{anyMessage:true},{keywords:['DS']},{atMention:true},{nameMention:true},{speakerIds:[55]},{question:true},{probability:1}]){
 for(const quoted of [true,false]){
 const args=['group:4',{wakeConfig:{triggers}},{user_id:55,self_id:22},'group','原引用',text,quoted];
 assert.equal(wake(...args),oldWake(...args));cases++;
 }
 }
}
for(let i=0;i<128;i++){
 const unread=[1,2,3,4,5,6,7].filter(s=>s>i%4).map(seq=>({seq}));
 const st={unread,modelSeenSeqs:unread.filter(x=>i&(1<<(x.seq-1))).map(x=>x.seq),lastUnreadSeq:7,lastReadThroughSeq:0};
 assert.equal(cursor(st,[]),oldCursor(st,[]));cases++;
}
const rate=require(path.join(root,'compat/src/main/douyin/rate-limit.js'));
const old=require('../../../src/main/douyin/rate-limit.js');
function trace(api){
 const opts={timeZone:'Asia/Shanghai'};const daily=new api.DailyLimiter(opts),cd=new api.Cooldown();
 const a=[];for(let i=0;i<300;i++){
  const t=Date.UTC(2026,11,24,15,50)+i*10000;
  const key=String(i%3);
  a.push(daily.take(key,4,t),daily.count(key,t),cd.remainingMs(key,41000,t));
  if(cd.canUse(key,41000,t))cd.use(key,t)
 }return [daily.snapshot(),a];
}
assert.deepEqual(trace(rate),trace(old));
console.log('PASS',cases,'policy comparisons and 300 rate-limit transitions including midnight');

const api=(name,old)=>require(old?'../../../src/main/douyin/'+name+'.js':path.join(root,'compat/src/main/douyin/'+name+'.js'));
function compare(old){
 const {mentionReplyTarget}=api('mention-reply',old);
 const {findingKey}=api('dedupe',old);
 const {createWriteGuard}=api('write-guard',old);
 const values=[];
 for(const root_comment_id of ['123','','0','9876543210987654321','012'])
 for(const comment_level of [1,2])for(const comment_id of ['123','42','0','-4','bad']){
 values.push(mentionReplyTarget({aweme_id:'1234567890123456789',comment_id,comment_level,root_comment_id,work_url:'https://www.douyin.com/video/1234567890123456789?key=value'}));
 }
 for(const url of ['https://www.douyin.com/video/12?foo=bar#x','a?b','',null])values.push(findingKey({url}),findingKey({url,awemeId:'111'}));
 for(const requireConfirm of [false,true]){
 const config={writes:{requireConfirm,comments:true,dm:false,maxCommentsPerDay:2,maxDmsPerDay:3}};
 const guard=createWriteGuard({config,clock:()=>1800000000000});
 for(const action of ['dm','bad','comment'])for(const confirm of [false,true,true,true]){
 const x=guard.authorize(action,{confirm,key:'x',cooldownMs:900});
 values.push(x);if(x.ok)values.push(guard.consume(action,'x'));
 }
 }
 return values;
}
assert.deepEqual(compare(false),compare(true));
console.log('PASS Douyin reply identity, duplicate keys, confirmation, limits and cooldown');
