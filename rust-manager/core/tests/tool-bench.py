"""Compare the same installed MCP entries using a synthetic initialize + tools/list only."""
import json, os, psutil, statistics, subprocess, tempfile, time
from pathlib import Path

resources = Path(__file__).resolve().parents[2] / 'stage/resources'
node = resources/'SnowLuma/node.exe'
entries = ('mcp-snowluma-safe','mcp-web-search-safe','mcp-android')
samples = []
for sdk in (True, False, False, True):
    group = {}
    for tool in entries:
        with tempfile.TemporaryDirectory(prefix='df-mcp-') as temp:
            env = {name:temp for name in ('TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE','QQ_BRIDGE_STATE_DIR')}
            env.update(SystemRoot=os.environ['SystemRoot'], DAFIYU_MCP_SDK=str(int(sdk)))
            start = time.monotonic()
            with subprocess.Popen([node,resources/'qq-bridge/src'/(tool+'.js')], cwd=temp, env=env, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW) as proc:
                import threading
                timer=threading.Timer(8,proc.kill)
                timer.start()
                try:
                    def send(**request):
                        proc.stdin.write((json.dumps(dict(jsonrpc='2.0',**request))+chr(10)).encode())
                        proc.stdin.flush()
                    send(id=1,method='initialize',params=dict(protocolVersion='2025-06-18',capabilities={},clientInfo=dict(name='fixture',version='1')))
                    assert json.loads(proc.stdout.readline())['id']==1
                    send(method='notifications/initialized')
                    send(id=2,method='tools/list')
                    tools=json.loads(proc.stdout.readline())['result']['tools']
                    elapsed=round((time.monotonic()-start)*1000)
                    p=psutil.Process(proc.pid)
                    mem=[]
                    for _ in range(5):
                        time.sleep(0.1)
                        mem.append(p.memory_info().private/1048576)
                    group[tool]=dict(count=len(tools),readyMs=elapsed,privateMiB=round(statistics.median(mem),2))
                    proc.stdin.close()
                    assert proc.wait(timeout=3)==0
                finally:
                    timer.cancel()
                    if proc.poll() is None:
                        proc.kill()
    samples.append(dict(sdk=sdk,entries=group,sumPrivateMiB=round(sum(v['privateMiB'] for v in group.values()),2)))
print(json.dumps(samples,indent=2))
