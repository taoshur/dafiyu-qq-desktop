"""Exercise only the isolated NSIS child. Never send keystrokes to the user's desktop."""
from pathlib import Path
import tempfile,subprocess,time,sys
import win32gui as gui,win32con as wc,win32process
base=Path(__file__).resolve().parents[1]
exe=(Path(sys.argv[1]).resolve() if len(sys.argv)>1 else base/'dist')/'Dafiyu-Rust-Setup.exe'
parent=Path(tempfile.mkdtemp(prefix='目录测试-',dir=base/'target'))
initial=parent/'original'
chosen=parent/'自选 路径'
def run(*args):
    info=subprocess.STARTUPINFO()
    info.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    info.wShowWindow=wc.SW_HIDE
    return subprocess.Popen('"'+str(args[0])+'" '+' '.join(map(str,args[1:])),startupinfo=info)
p=run(exe,'/ISOLATED','/D='+str(initial))
def dialog():
    handles=[]
    def visit(hwnd,*_):
        if win32process.GetWindowThreadProcessId(hwnd)[1]==p.pid and gui.GetClassName(hwnd)=='#32770' and gui.GetDlgItem(hwnd,1):
            handles.append(hwnd)
        return True
    gui.EnumWindows(visit,None)
    return handles[0] if handles else None
def wait_for(fn,timeout=45):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline and p.poll() is None:
        value=fn()
        if value:return value
        time.sleep(.18)
    raise RuntimeError('Isolated NSIS timeout '+str(p.poll()))
def find_edit():
    fields=[]
    def visit(hwnd,*_):
        if gui.GetClassName(hwnd).lower()=='edit' and win32process.GetWindowThreadProcessId(hwnd)[1]==p.pid:
            fields.append(hwnd)
        return True
    gui.EnumChildWindows(w,visit,None)
    return fields[0] if fields else None
def advance():
    assert win32process.GetWindowThreadProcessId(w)[1]==p.pid
    gui.PostMessage(gui.GetDlgItem(w,1),wc.BM_CLICK,0,0)
try:
    w=wait_for(dialog)
    time.sleep(.5)
    advance()
    field=wait_for(find_edit,10)
    gui.SendMessage(field,wc.WM_SETTEXT,0,str(chosen))
    time.sleep(.4)
    advance()
    wait_for(lambda:(chosen/'isolated.install').is_file(),120)
    time.sleep(1)
    advance()
    assert p.wait(timeout=15)==0
    assert not (initial/'dafiyu-rs.exe').exists()
    assert (chosen/'dafiyu-rs.exe').is_file() and (chosen/'resources/compat/src/main/migration.js').is_file()
    assert not (chosen/'resources/offline/switch.cjs').exists()
    print('Interactive directory page selected a Chinese path with spaces and installed in that folder.')
    assert run(chosen/'Uninstall.exe','/S','_?='+str(chosen)).wait(timeout=120)==0
    assert not (chosen/'resources').exists() and not (chosen/'dafiyu-rs.exe').exists()
    (chosen/'Uninstall.exe').unlink(missing_ok=True)
    if chosen.exists():chosen.rmdir()
    if initial.exists():initial.rmdir()
    parent.rmdir()
finally:
    if p.poll() is None:p.terminate();p.wait(timeout=5)
