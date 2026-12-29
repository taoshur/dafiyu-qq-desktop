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

test('memory quality never requests manual verdicts, even after unlocking edits',async()=>{
  const mask={},root={querySelector:()=>mask};
  const state={memory:{reviewUnlocked:true,mode:'prod',type:'facts',list:{rows:[]},status:{exists:true,file:{size:0},wal:{size:0},counts:{facts:1,events:2},quality:{plans:1}}},settings:{repoRoot:'a'}};
  const ctx={state,esc,fmtSize:String,$:()=>root,normalizeMemoryReviewSession:()=>false,
    api:{memoryList:async()=>({healthy:true,pairs:[],events:[],unsupported:[],pending:[{id:7,value:'private data'}]})}};
  const {openMemoryInsights,memoryPage}=runInNewContext(page('memory')+'\n({openMemoryInsights,memoryPage})',ctx);
  const rendered=memoryPage();
  assert.match(rendered,/记忆质量/);
  assert.match(rendered,/data-memory-type="plans"/);
  assert.doesNotMatch(rendered,/待确认候选|data-memory-review|auto-review-save|自动审核设置/);
  await openMemoryInsights();
  assert.doesNotMatch(root.innerHTML,/private data|data-batch|批准所选|拒绝所选/);
  await mask.onclick({target:{matches:()=>false,dataset:{batch:'apply'}}});
});

test('performance distinguishes measured prompt sizes from missing tokens and gates cleanup',()=>{
  const current={groups:{},qq:{label:'在线'},at:1,timings:{},routes:{timing:{},rows:[
    {seq:1,engine:'rust',kind:'private',cardChars:100,inputTokens:340,historyChars:50,lane:'fast',outcome:'confirmed'},
    {seq:2,engine:'adapter',kind:'private',cardChars:200,lane:'fast',outcome:'confirmed'},
    {seq:3,engine:'rust',kind:'group',cardChars:999,lane:'fast',outcome:'failed'},
    {seq:4,engine:'adapter',kind:'private',lane:'fast',outcome:'confirmed'}]}};
  const render=report=>runInNewContext(page('performance')+
    '\nperfView.data={current,history:[]};performanceContent()',
    {current,report,document:{addEventListener(){}},api:{storageReport(){}},esc});
  assert.match(render(null),/平均人设 150 字符 · 平均输入 340 Token · 平均输出 —/);
  assert.match(render(null),/最近 4 条记录 · 已确认快回复 3 条 · Rust 直接 1 · 兼容组件 2/);
  assert.match(render(null),/其中 1 条快回复未上报/);
  assert.match(render(null),/兼容组件<\/td><td>200/);
  assert.doesNotMatch(render(null),/data-storage="clean"/);
  assert.match(render(null),/data-open-page="storage"/);
});
test('independent storage page gates cleanup and shows logical inventory and retirement',()=>{
  const render=report=>runInNewContext(page('storage')+
    '\ndiskView.report=report;diskView.space={logs:{count:1,bytes:128,partial:true}};diskView.covers={protectedCount:2,count:1,bytes:123,items:[["private","sample"]],restorable:4};storagePage()',
    {report,document:{addEventListener(){}},api:{storageReport(){}},esc});
  assert.doesNotMatch(render(null),/data-storage="clean"/);
  assert.match(render(null),/部分.*可恢复 4 项.*移出待整理成品.*恢复已移出成品/s);
  assert.match(render({files:[1,2,0],bytes:[2048,120,0],auto:false}),/清理 3 项.*开启每日清理/);
});

test('conversation analysis separates adapter usage from unsupported older rows and idle periods',()=>{
  const render=rows=>runInNewContext(page('performance')+
    '\nperfView.data={current,history:[]};performanceContent()',
    {current:{groups:{},qq:{label:'在线'},at:1,timings:{},routes:{timing:{},rows}},
     document:{addEventListener(){}},esc}).split('<h3>对话分析</h3>')[1];
  const old=Array.from({length:4},(_,seq)=>({seq,engine:'adapter',kind:'private',lane:'fast',outcome:'confirmed'}));
  assert.match(render(old),/4 条快回复未上报/);
  assert.doesNotMatch(render(old),/等待首次|平均人设|暂无消息记录/);
  assert.match(render([]),/暂无消息记录/);
  assert.match(render([{lane:'tool',outcome:'confirmed'}]),/暂无网关已确认的快回复/);
  const html=render(old.map(x=>({...x,cardChars:603,inputTokens:502,outputTokens:19,cachedTokens:0})));
  assert.match(html,/最近 4 条记录 · 已确认快回复 4 条 · Rust 直接 0 · 兼容组件 4/);
  assert.match(html,/平均人设 603 字符 · 平均输入 502 Token · 平均输出 19 Token/);
  assert.doesNotMatch(html,/未上报上下文|等待首次/);
});
