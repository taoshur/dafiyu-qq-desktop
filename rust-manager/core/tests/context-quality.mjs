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
