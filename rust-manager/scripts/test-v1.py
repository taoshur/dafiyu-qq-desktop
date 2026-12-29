"""Run the complete historical matrix and discard only this run's generated profiles."""
from pathlib import Path
import os
import subprocess
import tempfile

base = Path(__file__).resolve().parent.parent
target = (base / "target").resolve(strict=True)
if target != base / "target":
    raise RuntimeError("Unexpected target directory")
with tempfile.TemporaryDirectory(prefix="1x-fixtures-", dir=target) as name:
    root = Path(name)
    if root.resolve(strict=True).parent != target or root.is_symlink() or (root.stat(follow_symlinks=False).st_file_attributes & 1024):
        raise RuntimeError("Unexpected fixture directory")
    env = dict(os.environ, DF_V1_FIXTURES=name)
    def run(*cmd):
        subprocess.run(cmd, cwd=base, check=True, env=env)
    run("node", "scripts/v1-fixtures.cjs", name)
    run("python", "scripts/v1-inspect.py", name)
    run("cargo", "test", "--locked", "--release", "migrate_profiles", "--", "--nocapture")
    run("node", "scripts/v1-reopen.mjs", name)
