'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const page=name=>readFileSync(path.join(__dirname,'../src/renderer/pages',name+'.js'),'utf8');
const esc=v=>String(v??'').replaceAll('<','&lt;');

test('message diagnostics distinguish dispatch, confirmation, idle and no samples',()=>{
  const current={groups:{},qq:{label:'在线'},at:1,timings:{}};
  const render=()=>runInNewContext(page('performance')+'\nperfView.data={current,history:[]};performanceContent()',
    {current,document:{addEventListener(){}},esc});
  assert.match(render(),/暂无记录/);
  current.routes={running:false,starts:1,timing:{total:{count:1,meanMs:22,p50Ms:22,p95Ms:22}},rows:[
    {seq:2,engine:'adapter',lane:'dsh',kind:'group',outcome:'scheduled',fallback:true},
    {seq:1,engine:'rust',lane:'fast',kind:'private',outcome:'confirmed',total:22}
  ]};
  const html=render();
  for(const value of ['提交处理','已请求唤醒','网关已接收','快回复失败后转 DSH','兼容组件休眠中','Rust 1','全程</td><td>1</td><td>22'])assert.ok(html.includes(value),value);
});

test('memory batch needs a confirmation and stops after scope change or first error',async()=>{
  const root={querySelector:()=>mask,querySelectorAll:()=>[{value:'7'},{value:'8'},{value:'9'}]};
  const mask={},calls=[];
  const state={memory:{reviewUnlocked:true,reviewToken:'test',mode:'prod'},settings:{repoRoot:'a'}};
  let modal;
  const ctx={state,esc,$:()=>root,normalizeMemoryReviewSession:()=>false,
    refreshMemory:async()=>{},toast(){},showModal:m=>{modal=m},
    api:{memoryList:async()=>({healthy:true,pairs:[],events:[],unsupported:[],
      pending:[7,8,9].map(id=>({id,value:'<unsafe>'}))}),
      memoryReview:async p=>{calls.push(p.id);if(p.id===8)throw Error('blocked')}
    }};
  const open=runInNewContext(page('memory')+'\nopenMemoryInsights',ctx);
  const press=()=>mask.onclick({target:{matches:()=>false,dataset:{batch:'apply'}}});
  await open();
  assert.ok(!root.innerHTML.includes('<unsafe>'));
  await press();
  assert.equal(calls.length,0);
  state.settings.repoRoot='b';
  await modal.onConfirm();
  assert.equal(calls.length,0);
  await open();await press();await modal.onConfirm();
  assert.deepEqual(calls,[7,8]);
  assert.equal(state.memory.reviewBusy,false);
});
