"""Compare real hidden windows with a fresh local fixture. psutil on Windows only."""
import subprocess,sys,pathlib,time,tempfile,json,psutil,statistics,os
root=pathlib.Path(__file__).resolve().parent.parent
def run(exe,mode):
    cmd=[str(exe),'--smoke'] if mode=='rust' else [str(exe),str(root/'scripts'/'electron-bench.cjs')]
    start=time.perf_counter()
    proc=subprocess.Popen(cmd,cwd=root,creationflags=subprocess.CREATE_NO_WINDOW,env={k:v for k,v in os.environ.items() if k!='ELECTRON_RUN_AS_NODE'})
    ps=psutil.Process(proc.pid)
    samples=[]
    webviews=set()
    tmp=pathlib.Path(tempfile.gettempdir())
    folder=None
    while proc.poll() is None and time.perf_counter()-start<65:
        folder=folder or next(tmp.glob('df-'+mode+'-qa-'+str(proc.pid)+'-*'),None)
        try:
            processes=[ps]+ps.children(recursive=True)
            rows=[]
            for item in processes:
                try:
                    if item.name().lower()=='msedgewebview2.exe':
                        webviews.add(item)
                    m=item.memory_info()
                    rows.append((item.name(),m.private,m.rss,sum(item.cpu_times()[:2])))
                except psutil.Error: pass
            samples.append((round(time.perf_counter()-start,3),round(sum(x[1] for x in rows)/1048576,2),round(sum(x[2] for x in rows)/1048576,2),sum(x[3] for x in rows),[x[0] for x in rows],[(x[0],round(x[1]/1048576,2),round(x[2]/1048576,2)) for x in rows]))
        except psutil.Error:break
        time.sleep(.20)
    assert proc.wait(timeout=5)==0 and folder,(proc.returncode,folder)
    # WebView2 may flush its profile after the parent exits. Only wait for
    # descendants of this benchmark, never terminate a browser or the live app.
    if webviews:
        psutil.wait_procs(list(webviews),timeout=5)
    def load(name):
        return json.loads((folder/(name+'.json')).read_text(encoding='utf8'))
    (folder/'samples.json').write_text(json.dumps(samples))
    assert not (folder/'failed.json').exists(),(folder/'failed.json').read_text(encoding='utf8')
    overview=load('overview')
    rendered=load('rendered')
    ready=overview['elapsedMs']/1000
    tray=rendered['elapsedMs']/1000+2
    def period(a,b):
        rows=[x for x in samples if a<=x[0]<=b]
        if not rows:return {}
        cpu=(rows[-1][3]-rows[0][3])/max(.1,rows[-1][0]-rows[0][0])*100/os.cpu_count()
        return dict(privateMiB=statistics.median(x[1] for x in rows),workingSetMiB=statistics.median(x[2] for x in rows),cpuPct=round(cpu,3),processes=rows[-1][4],n=len(rows))
    result=dict(mode=mode,folder=str(folder),readyMs=overview['elapsedMs'],opened=period(ready+1,ready+4),tray=period(tray+2,tray+5.5),errors=rendered['detail']['errors'],pages=len(rendered['detail']['pages']),p95ms=round(statistics.quantiles(rendered['detail']['samples'],n=100)[94],2))
    if mode=='rust':
        result['reopenMs']=load('reopened')['elapsedMs']-int((folder/'tray.log').read_text())
        assert not load('reopened')['detail']['errors']
    assert not result['errors'] and result['pages']>=12 and result['tray']['n']>=8
    print(json.dumps(result,ensure_ascii=False),flush=True)
    return result
if __name__=='__main__':
    if '--baseline' in sys.argv:run(root.parent/'node_modules/electron/dist/electron.exe','electron')
    run(pathlib.Path(sys.argv[1]).resolve() if len(sys.argv)>1 and not sys.argv[1].startswith('--') else root/'stage/dafiyu-rs.exe','rust')
