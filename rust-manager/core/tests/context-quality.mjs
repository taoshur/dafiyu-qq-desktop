// Offline evaluation of prompt assembly. No API requests or access to user profiles.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const addon=root=>require(path.resolve(root,'resources/qq-bridge/src/dafiyu-core.node'));
const core=addon(process.env.DF_TEST_BUILD || 'stage');
const legacy=process.env.DF_BASELINE48 ? addon(process.env.DF_BASELINE48) : null;
if(legacy)assert.equal(legacy.coreVersion(),'4.8.0');
const oldEngine=legacy && new legacy.FullEngine(),engine=new core.FullEngine();
const account='55555',key='private:66666',now=1777000000000;
const dialogWork={account,key,until:now+86400000,topic:'水彩比赛',follow:'下周交作品',mood:'焦虑',seq:37};
const params={account,key,now,owner:false,seq:41,card:'用自然的语气聊天',limits:{roleChars:4000,memoryChars:800}};
const memory='- 水彩比赛\n- 小雨喜欢画海边\n- 小雨喜欢画海边';
const cases=[
 ['寒暄',['你好','在吗？','早安','晚安','哈哈哈哈','嗨'],3,220],
 ['日常',['今天下雨了','今天看了动画','我有点想念你','花开得真好'],8,760],
 ['追问',['然后呢','继续说','那件事情怎么样了','说到哪了'],22,1100],
 ['回忆',['还记得我喜欢什么','之前的约定','上次我说了什么','你记得我吗'],8,820],
 ['情绪',['好难过','心里焦虑','压力好大','有点委屈'],24,1200]
];
const chars=(api,o)=>JSON.parse(api.completionBody(o)).messages.reduce((n,m)=>n+[...m.content].length,0);
let total=0;
const report=[];
for(const [name,texts,n,budget] of cases){
  let oldChars=0,newChars=0,noSummaryOld=0,noSummaryNew=0;
  for(let j=0;j<40;j++){
    const text=texts[j%texts.length];
    const msgs=Array.from({length:40},(_,i)=>({seq:i+1,isSelf:i%2===1,sender:'私聊',time:now-50000+i*1000,
      text:(i%2?'我会接着听':'练习水彩的第'+(j+1)+'天')+'，第'+i+'句'+(j%3===1?'，讨论选色和构图。'.repeat(2):'')}));
    msgs.push({seq:41,isSelf:false,sender:'私聊',text,time:now});
    const state={recentMessages:msgs,dialogWork,summary:'上回约好一起看比赛。'};
    const context=core.privateContext({...params,text,state,memory});
    const rows=context.history.split('\n');
    const count=name==='情绪'?14:name==='追问' && text!=='说到哪了'?12:n;
    assert.equal(rows.length,count);
    const fallback=core.privateContext({...params,text,state:{recentMessages:msgs},memory});
    assert.equal(fallback.history.split('\n').length,n);
    assert.ok(context.history.length<=budget);
    assert.equal(rows.at(-1),'我：'+msgs[39].text);
    assert.ok(!context.history.includes(text));
    if(name==='寒暄')assert.equal(context.summary+context.memory,'');
    else {
      assert.match(context.memory,/下周交作品/);
      assert.equal(context.memory.match(/小雨喜欢画海边/g).length,1);
      assert.equal(context.memory.includes('焦虑'),name==='情绪');
    }
    const base={model:'fixture',sender:'小雨',text,owner:false,role:'测试',card:params.card};
    if(legacy)oldChars+=chars(oldEngine,{...base,summary:state.summary,memory,
      history:msgs.slice(-10).map(m=>(m.isSelf?'我':'私聊')+'：'+m.text).join('\n')});
    if(legacy)noSummaryOld+=chars(oldEngine,{...base,memory,history:msgs.slice(-10).map(m=>(m.isSelf?'我':'私聊')+'：'+m.text).join('\n')});
    noSummaryNew+=chars(engine,{...base,...fallback,private:true});
    newChars+=chars(engine,{...base,...context,private:true});
    const built=JSON.parse(engine.completionBody({...base,...context,private:true}));
    assert.ok(!built.messages[0].content.includes('水彩'));
    assert.equal(built.messages[1].content.split(text).length,2);
    total++;
  }
  report.push({name,count:40,oldChars:oldChars||undefined,newChars,noSummaryOld:noSummaryOld||undefined,noSummaryNew});
}
const input={...params,text:'然后呢',state:{dialogWork,recentMessages:[]}};
const work=o=>core.privateContext({...input,...o}).memory;
assert.match(work({}),/下周交作品/);
for(const which of [{account:'99999'},{key:'private:99999'}]){
  const r=core.privateContext({...input,...which,state:{dialogWork,summary:'其他摘要',recentMessages:[{text:'其他历史'}]},memory:'其他记忆'});
  assert.equal(r.summary+r.memory+r.history,'');
}
for(const opt of [{now:dialogWork.until},{key:'private:99999'},{account:'88888'},{seq:14},{text:'我已经取消了'}])assert.equal(work(opt),'');
for(const m of [{text:'取消约定',seq:39},{text:'不用提醒',seq:39},{text:'明天比赛',seq:14,recalled:true}]){
  assert.doesNotMatch(work({state:{dialogWork,recentMessages:[m]}}),/下周交作品|明天比赛/);
}
const recentMessages=[{text:'前天',seq:12},{text:'不应出现',seq:13,recalled:true},{text:'还在',seq:39},
  {text:'还在',seq:40},{text:'当前',seq:41},{text:'并发消息',seq:42},{text:'后续回复',isSelf:true}];
assert.equal(core.privateContext({...input,state:{recentMessages}}).history,'对方：前天\n对方：还在');
assert.equal(core.privateContext({...input,state:{recentMessages},limits:{historyCount:1}}).history,'对方：还在');
const card='共同<!--qq-if:owner-->主人<!--qq-end--><!--qq-if:friend-->朋友<!--qq-end--><!--qq-if:画|唱-->兴趣<!--qq-end-->';
assert.equal(core.privateContext({...input,card}).card,'共同朋友');
assert.equal(core.privateContext({...input,card,text:'画',owner:true}).card,'共同主人兴趣');
assert.equal(core.privateContext({...input,card:'🐟🐟',limits:{roleChars:3}}).card,'🐟');
assert.equal(work({limits:{memoryChars:0}}),'');
assert.equal(work({state:{recentMessages:[{seq:1,time:now-50000,text:'明天去比赛'},{seq:2,text:'回来了'}]},limits:{historyCount:1}}).includes('明天去比赛'),true);
for(const msg of ['今天看了动画','我有点想念你','纪念日','非常怀念','看漫画'])assert.ok(core.fastEligible(msg,160),msg);
for(const msg of ['想念你，给我画张图','画一个漫画人物','唱一首歌','语音说晚安','/点歌','给我念一下'])assert.ok(!core.fastEligible(msg,160),msg);
console.log(JSON.stringify({total,baselineHistory:10,report},null,2));

// The same private thread crosses the agent, fast and face paths.
for(const name of ['偷笑','尊嘟假嘟']){
 const text='发了QQ表情（'+name+'）';
 assert.ok(core.fullFastCandidate(text,true,true,true,160,false,false));
 assert.ok(!core.fullFastCandidate(text,true,true,false,160,false,false));
 const recentMessages=[
  {isSelf:true,text:'准备选哪个？',time:now-5000},
  {seq:38,plain:'甲或者乙',time:now-4000},
  {isSelf:true,text:'给谁用？',time:now-3000},
  {seq:39,plain:'我自己用',time:now-2000},
  {seq:40,plain:'作废信息',recalled:true,time:now-1000}];
 const result=core.privateContext({...params,text,state:{recentMessages}});
 const body=JSON.parse(engine.completionBody({...result,text,private:true,sender:'对方'}));
 assert.match(body.messages.at(-1).content,/对方：甲或者乙[\s\S]*我：给谁用？[\s\S]*对方：我自己用/);
 assert.doesNotMatch(body.messages.at(-1).content,/作废信息/);
 assert.match(body.messages[0].content,/表情不代表拒绝/);
}

// Synthetic transcript, with stale material at the start of the saved summary.
{
 const recentMessages=[
  {seq:35,plain:'我在考虑订阅甲方案',time:now-6000},
  {isSelf:true,text:'你想办卡吗？',time:now-5000},
  {seq:36,plain:'想',time:now-4000},
  {isSelf:true,text:'记得看清楚年费',time:now-3000},
  {seq:37,plain:'好呀',time:now-2000},
  {isSelf:true,text:'你先看清楚年费再决定',time:now-1000}];
 const summary='从前聊拼图和饼干。'.repeat(60)+'想办卡给自己订阅甲方案，尚未决定。'+'双休日会去看电影。'.repeat(4);
 const run=(text,rows=recentMessages,raw=summary)=>{
  const r=core.privateContext({...params,text,state:{recentMessages:rows,summary:raw}});
  const body=JSON.parse(engine.completionBody({...r,text,private:true,sender:'对方'}));
  return {...r,system:body.messages[0].content};
 };
 const current=run('继续');
 assert.match(current.summary,/订阅甲方案/);
 assert.ok(current.summary.length<=400);
 assert.doesNotMatch(current.summary,/饼干|电影/);
 assert.match(run('那张卡呢').summary,/订阅甲方案/);
 assert.match(run('那我之前说要订阅什么',[], '对方提过订阅甲方案。'+'后来聊拼图和饼干。'.repeat(90)).summary,/甲方案/);
 assert.match(run('后来呢',[], '旧事'.repeat(400)+'最新的决定').summary,/最新的决定$/);
 assert.match(run('行').system,/自然收尾/);
 assert.equal(run('行').summary,'');
 assert.match(run('好呀',recentMessages.slice(0,2)).system,/约定/);
 assert.match(run('逗你玩👉👈😋').system,/玩笑/);
 assert.match(run('这个嘛').system,/卖关子/);
 assert.match(run('🤯').system,/表情接话/);
 assert.match(run('想').system,/意愿/);
 assert.match(run('知道').system,/两次回复有重复/);
 assert.doesNotMatch(run('行吗？').system,/自然收尾/);
 for(const t of ['🤯','好呀','嗯嗯','这个嘛','逗你玩👉👈😋','行'])assert.equal(core.lowSignalTurn(t),true,t);
 for(const t of ['想','我想办卡','行吗？','好呀，明天记得提醒我','不想','行程改了'])assert.equal(core.lowSignalTurn(t),false,t);
 console.log('PASS subject recall, recent tail, acknowledgment, unfinished question, teasing, repeated advice and short turns');
}

// Low-signal bursts keep the immediate thread, not a task from hours ago.
{
 const prior={seq:38,time:now-7200000,text:'需要翻译的旧题'};
 const next={seq:40,time:now-1200,text:'抱抱？',isSelf:true};
 for(const text of ['🐟','🥺','发了QQ表情（偷笑）','好的']){
  const r=core.privateContext({...params,text,state:{recentMessages:[prior,next],summary:'旧题',dialogWork},memory});
  assert.equal(r.history,'我：抱抱？');
  assert.equal(r.memory+r.summary,'');
  assert.ok(core.lightContext(text));
 }
 const memoryPool='- 12-03 下过大雪\n- 小雨：学习=数据结构（1.0·记录）\n- 12-26 讨论数据结构考试\n- 用户自定义备注';
 const state={recentMessages:[{seq:40,text:'复习数据结构',time:now-1000}]};
 const result=core.privateContext({...params,text:'再讲讲数据结构',state,memory:memoryPool});
 assert.match(result.memory,/学习=数据结构/);
 assert.match(result.memory,/数据结构考试/);
 assert.match(result.memory,/用户自定义备注/);
 assert.doesNotMatch(result.memory,/下过大雪/);
 assert.match(core.privateContext({...params,text:'还记得那天吗',state,memory:memoryPool}).memory,/下过大雪/);
 const waiting='对方尚未提供第三题的图';
 const work={...dialogWork,follow:waiting};
 const receipt=media=>core.privateContext({...params,text:'后来呢',state:{summary:waiting+'。其他约定。',dialogWork:work,
  recentMessages:[{seq:40,time:now-1000,text:'[图片]',media}]}});
 const got=receipt([{kind:'image',subType:0}]);
 assert.doesNotMatch(got.summary+got.memory,/尚未提供/);
 assert.match(got.summary,/其他约定/);
 assert.match(receipt([{kind:'image',subType:1}]).summary,/尚未提供/);
 const modelInput=(history,memory)=>JSON.parse(engine.completionBody({...params,private:true,history,memory,sender:'小雨',text:'继续讲'})).messages;
 const a=modelInput('对方：复习数据结构','记忆甲'),b=modelInput('对方：复习数据结构\n我：好呀','记忆乙');
 assert.deepEqual(a[0],b[0]);
 assert.ok(b[1].content.startsWith(a[1].content.split('背景记忆')[0]));
 assert.ok(b[1].content.endsWith('小雨：继续讲'));
}

// Private explanations stay on the single-request path, with no old topic drift.
{
 const question='怎样通过中序和后序遍历求先序？';
 const example='中序遍历（左根右）\nW T X R Y P Z\n后序遍历（左右根）\nW X T Y Z P R，以这个为例';
 const trial=(text,rows=[],overrides={})=>{
   const recentMessages=rows.map((entry,index)=>({time:now-3000,seq:41-rows.length+index,
     ...(typeof entry==='string'?{text:entry}:entry)}));
   const ctx=core.privateContext({...params,text,state:{recentMessages,summary:'无关旧摘要'},memory,...overrides});
   const req=JSON.parse(engine.completionBody({...ctx,text,private:true,sender:'小雨'}));
   return {...ctx,...req,sys:req.messages[0].content,prompt:req.messages[1].content};
 };
 const thread=['别的旧话题',question,'🥹',example,{isSelf:true,seq:undefined,text:'上次只讲了一步'}];
 // Outgoing messages do not consume an incoming sequence number.
 thread[3]={text:example,seq:40};thread[2]={text:'🥹',seq:39};thread[1]={text:question,seq:38};
 for(const text of ['🥹具体点','还有呢','一次性说完嘛','继续','为什么','🤔','只要答案']){
   const r=trial(text,thread);
   assert.equal(r.study,true);
   assert.match(r.traversal,/先序 R T W X P Y Z/);
   assert.match(r.prompt,/R\(WTX,YPZ\) T\(W,X\) P\(Y,Z\)/);
   assert.ok(r.prompt.includes(question));
   assert.doesNotMatch(r.prompt,/别的旧话题|无关旧摘要|水彩/);
   assert.match(r.sys,/禁止叫爸爸/);
   assert.doesNotMatch(r.sys,/直接回一两句/);
   assert.equal(r.max_tokens,640);
   assert.equal(r.messages.length,2);
 }
 assert.equal(trial(question,['旧话题']).history,'');
 assert.equal(trial('🥹',[question]).study,true);
 assert.equal(trial('这道题怎么做',[example]).study,true);
 assert.match(trial('这段代码怎么解释',['return a+b']).history,/return a/);
 assert.equal(trial('为什么今天下雨',[example]).study,undefined);
 assert.equal(trial('怎么求矩阵的逆',[example]).traversal,undefined);
 assert.equal(trial('中序XX，后序XX',[example]).traversal,undefined);
 assert.equal(trial('一次性说完',[example,'不用了']).study,undefined);
 assert.equal(trial('别讲了',[example]).study,undefined);
 assert.equal(trial('详细说一下这个故事').max_tokens,420);
 assert.equal(trial('小鱼儿🐟',['很久之前的事']).history,'');
 assert.match(trial('小鱼儿🐟').prompt,/自然应一声/);
 for(const row of [{time:now-900001},{time:now+1},{recalled:true},{hasMedia:true},{seq:38},{seq:41}]){
   assert.equal(trial('继续',[{text:example,...row}]).study,undefined);
 }
 for(const text of ['🥹','继续','还有呢','不用了','别讲了','我会了','谢谢']){
   assert.equal(trial(text,[question,'晚饭吃什么']).max_tokens,120);
 }
 for(const text of ['我会了','谢谢','不用了','换个话题','今天天气怎么样','不想听了']){
   assert.equal(trial(text,[example]).max_tokens,120);
 }
 assert.equal(trial('还有呢',[example],{limits:{historyCount:0}}).study,undefined);
 assert.equal(trial('继续',[example],{state:{dialogWork:{...dialogWork,account:'other'}}}).study,undefined);
 for(const t of ['中序ABC，后序CAB','中序AAB，后序ABA','中序ABC，后序ABD','中序AB，后序ABC','中序ABC，后序CBA，后序ABC','中序ABC，后序CBA1']){
   assert.equal(trial(t).traversal,undefined);
 }
 assert.match(trial('中序ABC，后序CBA').traversal,/A\(空,BC\) B\(空,C\)/);
 assert.equal(JSON.parse(engine.completionBody({private:false,text:'详细讲',study:true,traversal:'test'})).max_tokens,120);
}
