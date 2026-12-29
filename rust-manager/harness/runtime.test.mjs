import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {embeddedClient,apiKey,launchUrl,projectHome,reservePort} from './runtime.mjs';
test('bridge standby, account login and preview clients use isolated explicit tokens',()=>{
 class Client {
   constructor(origin,unused,options){Object.assign(this,{origin,...options})}
 }
 const idle=embeddedClient(Client);
 assert.equal(idle.origin,'http://127.0.0.1:1');
 assert.equal(idle.token,undefined);
 for(const token of ['account','preview']){
   const client=embeddedClient(Client,{origin:'http://127.0.0.1:32000',token});
   assert.equal(client.token,token);
   for(const api of [idle,client]){
     assert.equal(api.allowRemote,false);
     assert.equal(api.tokenExplicit,true);
     assert.equal(api.browserSessionSecret(),null);
   }
 }
});

test('embedded model accepts only enabled official DeepSeek endpoints',()=>{
 const config=baseUrl=>({socialV2:{fastPath:{baseUrl,apiKey:'fixture',enabled:true}}});
 for(const url of ['https://api.deepseek.com','https://api.deepseek.com/v1/'])assert.equal(apiKey(config(url)),'fixture');
 for(const url of ['https://api.deepseek.com.example','http://api.deepseek.com','https://proxy.local',''])assert.throws(()=>apiKey(config(url)));
 const c=config('https://api.deepseek.com');
 c.socialV2.fastPath.enabled=false;
 assert.throws(()=>apiKey(c));
});
test('only the child loopback launch URL is accepted',()=>{
 assert.equal(launchUrl('dsh web: http://127.0.0.1:8580/?token=sample').origin,'http://127.0.0.1:8580');
 for(const url of ['http://localhost:9000/?token=demo','http://127.0.0.1:80/?token=a','http://127.0.0.1:8021/','http://host.invalid:3030/?token=abc'])assert.equal(launchUrl('dsh web: '+url),null);
});
test('different projects never share a harness session store',()=>{
 const root=mkdtempSync(join(tmpdir(),'df-harness-'));
 try{
   for(const n of ['a','b'])mkdirSync(join(root,n));
   const home=n=>projectHome(root,join(root,n));
   assert.notEqual(home('a'),home('b'));
   assert.equal(home('a'),home('a'));
   assert.throws(()=>projectHome('relative',root));
 }finally{for(const n of ['a','b'])rmdirSync(join(root,n));rmdirSync(root)}
});
test('host uses a loopback port above Fetch restricted ports',async()=>{
 for(let i=0;i<8;i++){
   const p=await reservePort();
   assert(p>=24000&&p<49000);
 }
 assert.equal(launchUrl('dsh web: http://127.0.0.1:99999/?token=t'),null);
});
