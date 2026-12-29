'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(require.resolve('../vendor/qq-bridge/public/console.html'),'utf8');
const part=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const describe=vm.runInNewContext(part('function usageNum(','function usageRate(')+
  part('function usageBreakdown(','async function refreshUsage(')+'\nusageBreakdown');
test('cost split uses actual byChannel amounts, isolates private rows and identifies partial coverage',()=>{
  const r=describe({totals:{cost:10,conversations:5,byChannel:{
    agent:{cost:8,totalTokens:100},'fast-summary':{cost:1,totalTokens:9},unknown:{cost:1,totalTokens:7}
  }},conversations:[
    {key:'group:1',cost:8,byChannel:{agent:{cost:8,totalTokens:100}}},
    {key:'private:1',cost:1,byChannel:{'fast-summary':{cost:1,totalTokens:9}}},
    {key:'private:2',cost:1,byChannel:{'fast-reply':{cost:1,totalTokens:12}}}
  ]},'¥').split('\n');
  assert.match(r[0],/智能体.*80\.0%.*其他.*10\.0%/);
  assert.match(r[1],/2 个会话.*仅统计本页.*快速回复.*50\.0%.*摘要.*50\.0%/);
  assert.doesNotMatch(r[1],/智能体|private:/);
  assert.match(describe({}),/暂无用量/);
  assert.doesNotMatch(describe({totals:{byChannel:{agent:{totalTokens:5}}}}),/NaN|Infinity|%/);
});

test('daily usage splits midnight, distinguishes missing rows and rejects unaligned buckets',()=>{
  const daily=vm.runInNewContext(part('function usageNum(','function usageRate(')+
    part('function dailyComparison(', "document.getElementById('usageDailyRefresh')")+'\ndailyComparison');
  const today=+new Date(2026,11,10),half=1800000;
  const data={generatedAt:today+half,from:today-119*half,to:today+half,bucketMs:half,buckets:[
    {t:today-49*half,steps:1,cacheHit:789},
    {t:today-half,steps:1,cacheMiss:7,output:8},
    {t:today,steps:2,cacheHit:9,cacheMiss:2,cacheWrite:3,output:5}]};
  assert.match(daily(data),/今天 2 次请求，输入 14，输出 5 .*昨天 1 次请求，输入 7，输出 8 /);
  assert.match(daily({...data,buckets:[]}),/今天暂无.*昨天暂无/);
  assert.match(daily({...data,from:data.from+1}),/无法精确/);
});
