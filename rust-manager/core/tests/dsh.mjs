// Exercise only RPC formatting. No DSH client or external session.
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
const root=path.join(process.env.DF_TEST_BUILD||fileURLToPath(new URL('../../stage',import.meta.url)),'resources','qq-bridge','src');
const core=createRequire(import.meta.url)(path.join(root,'dafiyu-core.node'));
const code=fs.readFileSync(path.join(root,'dsh-client.js'),'utf8');
const a=code.slice(code.indexOf('const METHOD_ARG_WRAPPERS'),code.indexOf('export const FOLLOW_SNAPSHOT_MESSAGES'));
const b=code.slice(code.indexOf('function wrapArgs('),code.indexOf('function waitWithSignal('));
const {methods,wrap}=new Script(a+b+'\n({methods:Object.keys(METHOD_ARG_WRAPPERS),wrap:wrapArgs})').runInNewContext({});
let count=0;
for(const name of [...methods,'$events/result','settings/update']){
 for(const method of [name,name.replaceAll('/','.')]){
   const value={requestId:'existing',text:'含中文',numbers:[1,true,null]};
   const message=core.dshRequest(method,JSON.stringify(value),'id');
   assert.deepEqual(message,{type:'client-request',method:name,rpcId:'id',payload:JSON.parse(JSON.stringify(wrap(method,value)))});
   count++;
 }
}
const ids=new Set(Array.from({length:200},()=>core.dshRequest('session.prompt','{}','id').payload.args.request.requestId));
assert.equal(ids.size,200);
const wire={rpcId:'id',type:'server-response',result:{ok:false,error:'fixture'}};
assert.deepEqual(core.dshResponse('id',JSON.stringify(wire)),wire);
for(const invalid of [{...wire,type:'other'},{...wire,rpcId:'2'},{...wire,result:null}])assert.throws(()=>core.dshResponse('id',JSON.stringify(invalid)));
console.log('PASS',count,'DSH request forms, IDs, response validation, error propagation');
