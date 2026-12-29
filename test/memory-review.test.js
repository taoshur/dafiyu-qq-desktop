'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createPaths } = require('../src/main/paths');
const { openMemoryDb } = require('../vendor/qq-bridge/src/memory/db.js');
const { ensureExtractSchema } = require('../vendor/qq-bridge/src/memory/extractor.js');
const {
  unlockProductionReview, editConfirmed, listAudit
} = require('../src/main/memory-review');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dafiyu-prod-review-'));
  const provider = path.join(root, 'provider');
  fs.mkdirSync(path.join(provider, 'state'), { recursive: true });
  fs.writeFileSync(path.join(provider, 'config.json'), JSON.stringify({ memory: { dbPath: 'state/memory.db' } }), 'utf8');
  const settings = { repoRoot: provider };
  const paths = createPaths(path.join(root, 'userData'));
  const dbPath = path.join(provider, 'state', 'memory.db');
  const db = openMemoryDb(dbPath);
  ensureExtractSchema(db);
  const now = Date.now();
  const batchKey = `test-batch-${now}`;
  db.prepare(`INSERT INTO messages(conv_key, msg_key, seq, sender_qq, sender_name, text, sent_at, is_self, is_owner, extracted, batch_key)
    VALUES('group:1',?,1,'123456','爸爸','测试',?,0,1,1,?)`).run(`msg-${now}`, now, batchKey);
  db.prepare(`INSERT INTO memory_candidates
    (kind, subject_qq, subject_name, attr, value, confidence, scope, visibility, kind_of_fact,
     dedupe_key, batch_key, conv_key, source_type, status, created_at)
    VALUES('fact','123456','爸爸','测试属性','测试值',0.9,'group:1','group','multi',?,?,?, 'auto','pending',?)`)
    .run(`dedupe-${now}`, batchKey, 'group:1', now);
  const id = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  db.close();
  return { provider, root, settings, paths, id, dbPath };
}

test('legacy candidate history remains readable without enabling manual review', t => {
  const f=fixture();
  t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
  assert.deepEqual(listAudit(f), {exists:true, rows:[]});
  const db=openMemoryDb(f.dbPath);
  try {
    db.exec("CREATE TABLE memory_review_audit(id INTEGER PRIMARY KEY, candidate_id INTEGER, action TEXT)");
    db.prepare("INSERT INTO memory_review_audit(candidate_id,action) VALUES (?, 'apply'), (?, 'reject')").run(f.id,f.id+1);
  } finally { db.close(); }
  const before=fs.readFileSync(f.dbPath);
  assert.deepEqual(listAudit({...f,candidateId:f.id}).rows.map(r=>r.action),['apply']);
  assert.deepEqual(fs.readFileSync(f.dbPath),before);
  assert.throws(()=>unlockProductionReview({confirmText:'wrong'}),/确认短语/);
  assert.throws(()=>editConfirmed({...f, type:'fact',token:'wrong'}),/未解锁/);
});

test('automatic review leaves ambiguous and cross-conversation identities pending',async t=>{
 const {reviewPendingAutoSafe}=await import('../vendor/qq-bridge/src/memory/worker.js');
 const f=fixture();const db=openMemoryDb(f.dbPath);
 t.after(()=>{db.close();fs.rmSync(f.root,{recursive:true,force:true})});
 db.exec("UPDATE memory_candidates SET subject_qq=NULL, quality='valid', confidence=0.99; INSERT INTO aliases(qq,name,conv_key) VALUES ('654321','爸爸','group:2');");
 const logs=[];
 const run=()=>reviewPendingAutoSafe({db,config:{autoReview:{enabled:true,minConfidence:0.1}},log:m=>logs.push(m)});
 assert.equal(run(),0);
 db.exec("INSERT INTO aliases(qq,name,conv_key) VALUES ('654321','爸爸','group:1'),('123456','爸爸','group:1');");
 assert.equal(run(),0);
 assert.deepEqual(logs,[]);
 assert.equal(db.prepare('SELECT status FROM memory_candidates').get().status,'pending');
});
