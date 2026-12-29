"""Isolated historical schemas with synthetic evidence only. Never open live data."""
from pathlib import Path
import os
import sqlite3
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
sql = root / 'core/src/bin/engine'
target = (root / 'target').resolve(strict=True)
if target != root / 'target':
    raise RuntimeError('Unexpected target directory')
with tempfile.TemporaryDirectory(dir=target, prefix='legacy-test-') as folder:
    tmp = Path(folder)
    if tmp.resolve(strict=True).parent != target or tmp.lstat().st_file_attributes & 1024:
        raise RuntimeError('Unexpected temporary directory')
    file = tmp / 'legacy.db'
    db = sqlite3.connect(file)
    with db:
        db.executescript((sql / 'memory.sql').read_text(encoding='utf8').replace(', trace_id TEXT)', ')'))
        db.executescript((sql / 'growth_test.sql').read_text(encoding='utf8'))
        db.executemany("""INSERT INTO messages(conv_key,seq,sender_qq,text,sent_at,extracted,msg_key)
                       VALUES('private:55555',?,'55555','fixture',1777000000000,2,?)""",
                       [(i,'mid:'+str(i)) for i in range(1,4)])
        db.execute("""INSERT INTO extract_dead_letters(batch_key,conv_key,message_ids,created_at)
                    VALUES('fixture','private:55555','[1,2,3]',1)""")
        db.execute("""INSERT INTO extraction_batches(batch_key,conv_key,status,created_at,updated_at)
                    VALUES('fixture','private:55555','failed',1,1)""")
    db.close()
    env = dict(os.environ, DF_SNAPSHOT_TEST=str(file), TEMP=folder, TMP=folder)
    cases = subprocess.check_output(['node','core/tests/cover-cache.cjs',folder],cwd=root,env=env,text=True).strip()
    if Path(cases).resolve().parent.parent != tmp:
        raise RuntimeError('Unexpected song metadata location')
    env['DF_COVER_CASES'] = cases
    subprocess.run(['cargo','test','--release','--locked','--manifest-path','core/Cargo.toml',
                    '--bin','dafiyu-chat','--','--ignored'],cwd=root,env=env,check=True)
