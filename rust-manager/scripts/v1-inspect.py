"""Validate the release exe against old serializers and SQLite fixtures."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import shutil
import sys

base = Path(__file__).resolve().parent.parent
matrix = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(
    subprocess.check_output(["node", "scripts/v1-fixtures.cjs"], cwd=base).decode().strip()
)
assert matrix.resolve().parent == (base/"target").resolve() and matrix.name.startswith("1x-fixtures-")
rows = []
for folder in sorted(matrix.iterdir()):
    appdata = folder/"Roaming"
    home = appdata/"dafiyu-desktop"
    shutil.copytree(folder/"config", home/"config", dirs_exist_ok=True)
    conf = home/"config/config.json"
    old = conf.read_bytes()
    repo = folder/"旧机器人"
    file = folder/"独立库/history.db"
    original = file.read_bytes()
    p = subprocess.Popen(
        [str(Path(os.environ.get("DF_TEST_BUILD",base/"stage"))/"dafiyu-rs.exe"), "--inspect"], creationflags=subprocess.CREATE_NO_WINDOW,
        env={**os.environ, "APPDATA":str(appdata), "USERPROFILE":str(folder), "TEMP":str(folder),
             "TMP":str(folder), "LOCALAPPDATA":str(folder/"Local")})
    assert p.wait(timeout=12) == 0
    status = json.loads((folder/f"df-inspect-{p.pid}.json").read_bytes())
    assert all(status[k] for k in ("safe","controlDisabled","hasSettings","hasProject","memoryFound","memoryReadOk")), (folder.name,status)
    assert old == conf.read_bytes() and file.read_bytes() == original and not (repo/"state/memory.db").exists()
    with sqlite3.connect(file.as_uri()+'?mode=ro',uri=True) as db:
        assert db.execute("select count(*) from messages").fetchone() == (1,)
        assert db.execute("pragma quick_check").fetchone() == ("ok",)
    rows.append(folder.name)
assert len(rows) >= 16
(base/"target/40-1x-inspect.json").write_text(json.dumps(rows,indent=2),encoding='utf8')
print(rows)
