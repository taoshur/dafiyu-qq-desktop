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
