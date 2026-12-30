// Generate only from packaged sources. No existing project, configuration or
// credentials are consulted. Compare against the custom-project compiler.
import {brotliCompressSync,constants} from 'node:zlib';
import {writeFileSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const root=resolve(process.argv[2]);
assert.equal(process.argv.length,3);
const {prepareEntry,assemble}=await import(pathToFileURL(join(root,'full-engine.mjs')));
const stock=join(root,'qq-bridge');
delete process.env.DAFIYU_TASK_ID;
for(const mode of ['compat','desktop','api','account']){
 process.env.DAFIYU_CHECK_RESIDENT=mode==='compat'?'':'1';
 process.env.DAFIYU_HARNESS_HOME=['api','account'].includes(mode)?'fixture':'';
 process.env.DAFIYU_HARNESS_ACCOUNT=mode==='account'?'1':'';
 const entry=prepareEntry();
 assert.equal(entry.variant,mode);
 for(const part of ['isDuplicateIncoming','APPROVE_WORDS','REJECT_WORDS','new core.Dedup()'])
   assert(!entry.source.includes(part),part);
 for(const name of ['acquireLock','syncTokenToFile','consolePortInUse'])
   assert.equal(entry.source.includes('function '+name+'('),mode==='compat',mode+' '+name);
 assert(entry.source.includes('pendingSessionStore?.flush()'));
 assert(entry.source.includes('engine.receive('));
 assert(!entry.source.includes(pathToFileURL(root).href),'absolute build path in entry');
 const file=join(root,'bridge-'+mode+'.br');
 writeFileSync(file,brotliCompressSync(JSON.stringify(entry),{params:{[constants.BROTLI_PARAM_QUALITY]:5}}));
 const a=assemble(stock),b=assemble(stock,{compile:true});
 for(const [key,body] of b)assert(a.get(key)===body,'prepared output differs from source '+mode+' '+key);
 assert.equal(a.size,b.size);
 console.log('verified',mode,readFileSync(file).length);
}
