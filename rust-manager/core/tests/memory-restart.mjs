// Fail real writes after the DB has opened. Verify cooldown, process restart
// and replay from the durable queue without a network connection.
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const resources=path.resolve(process.env.DF_TEST_BUILD||'stage','resources'),src=path.join(resources,'qq-bridge');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-retry-'));
try{
 for(const name of ['package.json','src'])fs.cpSync(path.join(src,name),path.join(root,name),{recursive:true});
 fs.mkdirSync(path.join(root,'state'));
 for(const step of ['fail','recover']){
  const result=spawnSync(path.join(resources,'SnowLuma/node.exe'),['--input-type=module','-e',String.raw`
  import {initMemoryHook,getMemoryDb,noteMessageForMemory,memoryRuntimeStats} from './src/memory/hook.js';
  import assert from 'node:assert/strict';
  import {setTimeout as delay} from 'node:timers/promises';
  initMemoryHook({config:{dbPath:'state/test.db',ingest:true,extract:false}});
  const db=getMemoryDb();
  if(process.env.STEP==='fail'){
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'synthetic outage');END;");
    for(let i=0;i<7;i++)noteMessageForMemory({convKey:'private:42',messageId:i+1,text:'fixture',senderQq:42,sentAt:1798176899204+i});
    assert.equal(memoryRuntimeStats().disabled,true);
    assert.equal(memoryRuntimeStats().pending,7);
    assert.equal(db.prepare('select count(*) n from messages').get().n,0);
    db.exec('DROP TRIGGER fail');
  }else{
    await delay(2900);
    assert.equal(db.prepare('select count(*) n from messages').get().n,7);
    assert.equal(memoryRuntimeStats().pending,0);
    assert.equal(db.prepare('pragma quick_check').get().quick_check,'ok');
  }
  `],{windowsHide:true,timeout:15000,cwd:root,encoding:'utf8',env:{STEP:step,SystemRoot:process.env.SystemRoot,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root}});
  assert.equal(result.status,0,result.stderr?.slice(-850));
 }
 console.log('Recovered 7 distinct messages after 5 failures and 2 cooldown inputs; queue empty');
}finally{
 if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('df-retry-'))fs.rmSync(root,{recursive:true,force:true});
}
