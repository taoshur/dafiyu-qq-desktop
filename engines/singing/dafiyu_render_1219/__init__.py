"""QQ singing router. cover_rvc_v4 owns the process lock and the temporary directory."""
from pathlib import Path
import gc, hashlib, json, os, re, subprocess, time
import numpy as np
from cover import ROOT, BRIDGE, publish
import dafiyu_render_1215 as legacy
from .controls import propose

MULTI=re.compile(r'合唱|对唱|群星|男女(?:版|双声)|双人|多人版|[&＆、/／;；+＋×]|\b(?:duet|choir|feat(?:uring)?|ft|vs)\b|\s(?:x|and|和)\s',re.I)

def multiple(source):
    if MULTI.search(source.stem):
        return True
    data=subprocess.check_output(['ffprobe','-v','error','-show_entries',
        'format_tags=artist,artists,title:stream_tags=artist,artists,title','-of','json',str(source)],timeout=15)
    info=json.loads(data)
    for row in [info.get('format',{}),*info.get('streams',[])]:
        for k,v in row.get('tags',{}).items():
            if MULTI.search(v) or (k.lower() in ('artist','artists') and re.search('[,，]',v)):
                return True
    return False

def select(f):
    if not np.isfinite(f).all() or np.count_nonzero(f>72)<100:
        return None,'unreliable'
    old,_=legacy.sing.registers(f)
    if len(old)!=1:
        return None,'registers'
    proposed,why=propose(f)
    if not proposed:
        return None,'range'
    parts,key=proposed
    if len(parts)!=1:
        return None,'registers'
    return proposed,'solo'

def event(output,mode):
    print('cover route',mode,flush=True)
    try:
        job=hashlib.sha256(output.name.encode()).hexdigest()[:12]
        with (BRIDGE/'state'/'cover-routes-1219.jsonl').open('a',encoding='utf8') as stream:
            stream.write(json.dumps(dict(at=time.strftime('%Y-%m-%d %H:%M:%S'),job=job,route=mode))+'\n')
    except OSError:
        pass

def solo(work,plan):
    from . import synth,master
    prev=Path.cwd()
    try:
        first,second=synth.render(work,plan)
    finally:
        os.chdir(prev)
        gc.collect()
        synth.torch.cuda.empty_cache()
    return master.finish(work,first,second)

def render(source,output,semitones,work):
    if semitones:
        event(output,'legacy-manual')
        return legacy.render(source,output,semitones,work)
    try:
        multi=multiple(source)
    except (OSError,ValueError,subprocess.SubprocessError):
        event(output,'legacy-metadata')
        return legacy.render(source,output,0,work)
    if multi:
        event(output,'legacy-multiple')
        return legacy.render(source,output,0,work)
    legacy.separate(source,work)
    try:
        plan,reason=select(legacy.sing.read_pitch(work/'lead.wav'))
        if plan:
            ready=solo(work,plan)
    except Exception as exc:
        plan=None
        reason='error-'+type(exc).__name__
        import traceback
        traceback.print_exc()
    if not plan:
        event(output,'legacy-'+reason)
        gc.collect()
        legacy.sing.torch.cuda.empty_cache()
        legacy.synthesize(source,work,0)
        ready=work/'finished.mp3'
    else:
        event(output,'solo')
    publish(ready,output)
