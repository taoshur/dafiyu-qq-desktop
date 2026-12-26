// Run only against the isolated 1.x fixtures created by v1-fixtures + migration tests.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,realpathSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const target=realpathSync(fileURLToPath(new URL('../target',import.meta.url)));
const base=realpathSync(process.argv[2]);
assert.equal(path.dirname(base),target);
assert.match(path.basename(base),/^1x-fixtures-[\w-]+$/);
let count=0;
for(const tag of readdirSync(base)){
 assert.match(tag,/^v1\.\d+\.\d+$/);
 const home=path.join(base,tag);
 const profiles=path.join(home,'profiles');
 const copy=realpathSync(path.join(profiles,readdirSync(profiles)[0]));
 const root=path.join(copy,'qq-bridge');
 assert.equal(path.dirname(copy),profiles);
 const cfg=JSON.parse(readFileSync(path.join(root,'config.json'),'utf8'));
 const external=Boolean(cfg.socialV2.memory.dbPath);
 const file=realpathSync(external?cfg.socialV2.memory.dbPath:path.join(root,'state/memory.db'));
 assert.equal(file,external?path.join(copy,'original-memory.sqlite'):path.join(root,'state/memory.db'));
 const api=await import(pathToFileURL(path.join(root,'src/memory/db.js')));
 const ext=await import(pathToFileURL(path.join(root,'src/memory/extractor.js')));
 const db=api.openMemoryDb(file);
 ext.ensureExtractSchema(db);
 const msg={convKey:'private:42',messageId:'100',senderQq:42,sentAt:1798176899504,text:'new',isSelf:false};
 ext.ingestMessage(db,msg);ext.ingestMessage(db,msg);
 assert.deepEqual(db.prepare('select text from messages order by id').all().map(r=>r.text),['fixture','new']);
 assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');
 db.close();
 const old=new DatabaseSync(path.join(home,external?'独立库/history.db':'旧机器人/state/memory.db'),{readOnly:true});
 assert.deepEqual(old.prepare('select text from messages').all().map(r=>r.text),['fixture']);
 old.close();count++;
}
assert.ok(count>=16);
console.log('PASS',count,'1.x copies opened with bundled bridge, new insert and duplicate, originals unchanged');
