'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), crypto=require('node:crypto');
const archive=require('../rust-manager/scripts/archive-release.cjs');
test('verified archives keep last two numeric versions and preserve unknown or changed files',t=>{
  // Windows runners may expose TEMP through an 8.3 alias or a junction.
  // Use its physical location for the fixture, just as for a real release directory.
  const temp=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(temp,'df-archive-'));
  t.after(()=>{assert.equal(path.dirname(root),temp);fs.rmSync(root,{recursive:true})});
  const exe='Dafiyu-Rust-Setup.exe', target=path.join(root,'releases');
  const build=(version,content=version)=>{
    fs.writeFileSync(path.join(root,exe),content);
    fs.writeFileSync(path.join(root,'SHA256SUMS.txt'),crypto.createHash('sha256').update(content).digest('hex')+'  '+exe);
    return archive(root,version);
  };
  build('4.7.0');fs.writeFileSync(path.join(target,'4.7.0','notes'),'keep');
  build('4.8.0');build('4.9.0');
  assert.deepEqual(build('4.10.0'),['4.10.0','4.9.0']);
  assert.ok(!fs.existsSync(path.join(target,'4.8.0')));
  assert.ok(fs.existsSync(path.join(target,'4.7.0','notes')));
  build('4.10.0','revision');
  assert.equal(fs.readFileSync(path.join(target,'4.10.0',exe),'utf8'),'revision');
  fs.writeFileSync(path.join(root,exe),'changed');
  assert.throws(()=>archive(root,'4.10.0'),/checksum/);
  assert.throws(()=>archive(root,'../etc'),/version/);
});
