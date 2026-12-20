"""Two passes on isolated lead stems. Caller already holds conversion_lock."""
from cover_transitions import remove_isolated_pitch_spikes
from pathlib import Path
import hashlib
import torch
from .controls import *
from dafiyu_render_1215 import sing,second_pass
from cover_rvc_v4 import preserve_vocal_dynamics
from .guard_notes import correct

def refs():
    from cover import REFERENCE, reference
    return [mix.load(f) for f in (REFERENCE,reference('a'),reference('high'))]

def remove_false_tails(f0,x):
    """Drop only short guide fragments lacking support in a second pitch extractor."""
    pitch=pm.Sound(x,sr).to_pitch_ac(time_step=.005,pitch_floor=80,pitch_ceiling=835)
    idx=np.clip(np.rint((np.arange(len(f0))*.01-pitch.x1)/pitch.dx).astype(int),0,len(pitch.xs())-1)
    h=pitch.selected_array['strength'][idx]
    hz=pitch.selected_array['frequency'][idx]
    z=f0.copy(); report=[]
    for l,r in np.flatnonzero(np.diff(np.r_[False,z>1,False])).reshape(-1,2):
        if r-l<=5 and not np.any(hz[max(0,l-2):r+2]>1):
            z[l:r]=0;report.append([int(l),int(r),'isolated'])
        elif r-l>=6:
            a=r
            while a>l+1 and h[a-1]<.75:a-=1
            if 3<=r-a<=12 and a-l>=2 and min(z[a:r])<np.median(z[max(a-6,l):a])*.82:
                z[a:r]=0;report.append([int(a),int(r),'tail'])
    return z,report
@torch.no_grad()
def render(folder,plan):
    from . import voice
    from cover_transitions import falling_notes,shape_condition
    parts,key=plan
    m=sing.prepare(folder,folder/'source.wav',parts[0][2])
    m['parts'],m['backing']=parts,key
    for c in m['chunks']:c['parts']=parts
    s=second_pass(folder,m)
    files=refs()
    pack=voice.models()
    model,sem,f0,voc,net,mel,_=pack
    speech=voice.prompt(pack,mix.load(sing.VOICE)[:8*sr])
    emb=[voice.speaker(net,voice.resample(voice.wav(x))).float() for x in files]
    style=sum(w*v for w,v in zip([.60,.25,.15],emb))
    p,mel0,e=voice.prompt(pack,files[0][:round(7.99*sr)])
    style=style*(e.norm()/style.norm().clamp_min(1.e-7))
    report=[]
    octave_events=[]
    for c,c2 in zip(m['chunks'],s['chunks']):
        lead=mix.load(c['raw_in'])
        f=remove_isolated_pitch_spikes(f0(voice.resample(voice.wav(lead))[0],thred=.03))
        raw=sing.condition(shape_condition(f,falling_notes(f)),c)
        adjusted,fixes=remove_false_tails(raw,lead)
        for l,r,why in fixes:
            if c['l']<=c['start']+l*441<c['r']:
                report.append([round(c['start']/sr+l/100,3),round(c['start']/sr+r/100,3),why])
        before=adjusted
        adjusted,edits=correct(before,lead,c['parts'][0][2])
        for i,j,ratio in edits:
            octave_events.append([round(c['start']/sr+i/100,3),round(c['start']/sr+j/100,3),ratio])
        np.save(c['pitch'],adjusted)
        y=voice.sing(pack,speech,lead,adjusted,steps=40,cfg=.52)
        voice.save(c['raw_vc_out'],y)

        preserve_vocal_dynamics(Path(c['raw_in']),Path(c['raw_vc_out']),Path(c['dyn_out']))
        first=mix.load(c['dyn_out'])
        g=sing.guide(adjusted,c2)
        n=mel(voice.wav(lead)).shape[2]
        a=voice.encode(model,sem,lead,n,g)
        b=voice.encode(model,sem,first,n,g)
        vowel=nd.gaussian_filter1d((g>0).astype(float),2.)
        w=.79-.57*np.interp(np.arange(n)*len(g)/n,np.arange(len(g)),vowel)
        frac=torch.as_tensor(w,device=a.device,dtype=a.dtype)[None,:,None]
        mu=torch.cat([p,b+(a-b)*frac],1)
        torch.manual_seed(28471)
        with torch.autocast('cuda',dtype=torch.float16):
            t=model.cfm.inference(mu,torch.tensor([mu.shape[1]],device='cuda'),mel0,style,None,40,inference_cfg_rate=.50)
        wav=voc(t[:,:,mel0.shape[2]:].float()).squeeze().cpu().numpy()
        assert abs(len(wav)-len(lead))<=1024
        voice.save(c2['raw_vc_out'],np.pad(wav,(0,max(0,len(lead)-len(wav))))[:len(lead)])
        preserve_vocal_dynamics(Path(c2['raw_in']),Path(c2['raw_vc_out']),Path(c2['dyn_out']))
        print('rendered',folder.name,c['i'],len(fixes),flush=True)

    print("solo guide corrections",len(report),len(octave_events),flush=True)
    return m,s
