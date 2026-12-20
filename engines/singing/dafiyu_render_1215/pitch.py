"""Offline key selection for an isolated lead, not a mix.
Use the complete lead or a representative section once, then pass the chosen
shift to each block. Duets must share one backing key; only octaves may differ.
"""
import argparse, json
import numpy as np
import soundfile as sf
from pathlib import Path

def read_pitch(path):
    import parselmouth
    x,rate=sf.read(path,always_2d=True)
    snd=parselmouth.Sound(x.mean(axis=1),rate)
    p=snd.to_pitch_ac(time_step=.01,pitch_floor=72,pitch_ceiling=780,voicing_threshold=.5)
    f=p.selected_array['frequency'].copy()
    f[p.selected_array['strength']<.67]=0
    return f

def profile(f):
    a=np.asarray(f)
    a=a[(a>72)&(a<780)&np.isfinite(a)]
    if a.size<100:
        raise ValueError('需要至少一秒能稳定识别音高的独唱人声')
    low,high,peak=np.percentile(a,[10,90,97])
    return np.array([low,np.exp(np.mean(np.log(a))),high,peak])

def transpose(f, semitones):
    a=np.asarray(f,dtype=float).copy()
    a[a>1]*=2.**(semitones/12.)
    return a

def choose(f,ref=None,backing=None):
    # A single key offset preserves all intervals and changes of pitch within notes.
    target=np.array([318.5,377.7,496.,507.2]) if ref is None else profile(ref)
    source=profile(f)
    costs=[]
    for st in range(-12,13):
        inst=(st+6)%12-6
        if backing is not None and (st-backing)%12:
            continue
        cost=12*np.log2(source/target)+st
        # Weight the lower/upper ends more than the mean. Discourage strained high notes.
        total=float(np.dot([.39,.22,.39],cost[:3]**2)+1.5*max(cost[3]-1.5,0)**2)
        costs.append((total,abs(inst),abs(st),st,inst))
    _,_,_,st,inst=min(costs)
    return dict(vocal=st,backing=inst if backing is None else backing,
                target_Hz=target.round(1).tolist(),source_Hz=source.round(1).tolist(),
                shifted_Hz=profile(transpose(f,st)).round(1).tolist())
