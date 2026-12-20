"""Offline components drawn from the validated pitch selection, cross-song and vocal level trials."""
import numpy as np
import parselmouth as pm
from scipy import signal,ndimage as nd
from dafiyu_render_1215 import mix
sr=44100

def split(f):
    cuts=[0]+[(a+b)//2 for a,b in np.flatnonzero(np.diff(np.r_[False,f<1,False])).reshape(-1,2) if b-a>=50 and a and b<len(f)]+[len(f)]
    return list(zip(cuts,cuts[1:]))

def outpitch(x,parts):
    y=x.copy()
    for a,b,s in parts:
        y[round(a*100):round(b*100)]*=2.**(s/12)
    return y

def percentile(x):
    return np.percentile(x[x>0],[10,50,90,97])

def spread(f):
    y=12*np.log2(f[f>0]/440)
    low,high=np.percentile(y,[10,90])
    return high-low

def propose(f):
    # Only consider octave reconciliation across a sustained rest. Fit two groups
    # in relative semitone space, independent of absolute vocal key.
    segments=split(f); count=[]; med=[]
    for l,r in segments:
        z=f[l:r][f[l:r]>0]
        med.append(12*np.log2(np.median(z)/440) if len(z) else 0)
        count.append(len(z) if len(z)>=40 else 0)
    a,w=np.array(med),np.asarray(count)
    if w.sum()<100:return None,'有声样本过短'
    mask=w>0
    lo,hi=np.percentile(a[mask],[10,90])
    two=False
    for _ in range(20):
        low=mask&(a<(lo+hi)/2)
        high=mask&~low
        if not np.any(low) or not np.any(high):break
        lo,hi=[np.average(a[k],weights=w[k]) for k in [low,high]]
        two=9<=hi-lo<=15 and min(w[low].sum(),w[high].sum())>.1*w.sum()
    shifts=np.zeros(len(a),int)
    if two:
        shifts[low]=12
        for i in np.flatnonzero(~mask):
            near=np.flatnonzero(mask);shifts[i]=shifts[near[np.argmin(abs(i-near))]]
    def build(bias):
        parts=[]
        for (l,r),delta in zip(segments,shifts):
            d=int(delta+bias)
            if parts and parts[-1][2]==d:parts[-1]=(parts[-1][0],r/100,d)
            else:parts.append((l/100,r/100,d))
        return parts
    y=outpitch(f,build(0))
    if spread(y)>16 or any(np.sum(f[l:r]>0)>=400 and spread(f[l:r])>18 for l,r in segments):
        return None,'跨度异常，先复核主旋律'
    # Match register at the phrase level. No per-frame tuning, no clipping of notes.
    base=np.array([328,373,495,506])
    offsets=12*np.log2(base/percentile(y))
    bias=int(np.rint(np.dot(offsets,[.15,.40,.30,.15])))
    if np.max(abs(shifts+bias))>24:return None,'超出实验范围'
    return (build(bias),(bias+6)%12-6),'分句八度合并' if two else '单一调性'

def db(x):return 10*np.log10(np.maximum(x,1e-14))

def lin(x):return 10**(x/20)

def tone(y):
    # Use voiced timing, harmonic balance and note stability, with no track-specific edits.
    f,t,z=signal.stft(y,sr,nperseg=1764,noverlap=1323)
    ts,p,ok,conf,lvl=mix.trace(y)
    hz=2**(np.interp(t,ts,p)/1200)
    voiced=np.interp(t,ts,ok.astype(float))
    stable=(nd.maximum_filter1d(hz,15)-nd.minimum_filter1d(hz,15))/hz
    hold=nd.uniform_filter1d((stable<.052)*voiced,23)
    hold=np.clip((hold-.41)/.47,0,1)*np.clip((hz-365)/70,0,1)
    vgate=nd.gaussian_filter1d(voiced,2.5)
    power=abs(z)**2
    frac=f[:,None]/hz
    def harmonic(i):return db((power*(np.abs(frac-i)<.37)).sum(0))
    tilt=nd.gaussian_filter1d(np.clip((harmonic(2)-harmonic(1)-1.5)*.75,0,7.5)*hold,4)*vgate
    hard=db(power[(f>=2350)&(f<5200)].sum(0))-db(power.sum(0))
    edge=nd.gaussian_filter1d(np.clip((hard+14.)*.76,0,6.5)*voiced,2.8)
    gain=(.67*np.exp(-.5*((frac-1)/.3)**2)-.37*np.exp(-.5*((frac-2)/.33)**2))*tilt
    gain-=np.exp(-.5*((f[:,None]-3600)/1600)**4)*edge
    y2=z*lin(gain)
    y2*=lin(.78*nd.gaussian_filter1d(db(power.sum(0))-db((abs(y2)**2).sum(0)),4).clip(-2.8,2.8))
    x=signal.istft(y2,sr,nperseg=1764,noverlap=1323)[1][:len(y)]
    return x,dict(harmonic_s=round(float((tilt>1).sum()*.01),2),upper_s=round(float((edge>1).sum()*.01),2))

def metrics(x,guide,lead):
    p=pm.Sound(x,sr).to_pitch_ac(time_step=.005,pitch_floor=85,pitch_ceiling=835)
    t=np.arange(len(guide))/100
    k=np.clip(np.rint((t-p.x1)/p.dx).astype(int),0,len(p.xs())-1)
    f=p.selected_array['frequency'][k]
    mask=(guide>1)&(f>1)
    err=abs(1200*np.log2(f[mask]/guide[mask]))
    def levels(w):
        v=np.pad(w,(0,(-len(w))%441)).reshape(-1,441)
        a=db(nd.gaussian_filter1d((v.astype(float)**2).mean(1),2))
        return a-np.percentile(a,95)
    a,b=levels(lead),levels(x)
    drop=(a>-22)&(b<-36)
    gaps=[(l/100,r/100) for l,r in np.flatnonzero(np.diff(np.r_[False,drop,False])).reshape(-1,2) if r-l>=12]
    return dict(matched_pct=round(100*float(mask.sum()/(guide>1).sum()),1),pitch_median_cents=round(float(np.median(err)),1),pitch_p90_cents=round(float(np.percentile(err,90)),1),range_hz=np.rint(np.percentile(f[mask],[10,50,90])).astype(int).tolist(),level_corr=round(float(np.corrcoef(np.maximum(-40,a),np.maximum(-40,b))[0,1]),3),dropouts=gaps)

def smooth(x,w):return nd.gaussian_filter1d(x,w)

def weight(x):
    hp=signal.butter(2,90,fs=sr,btype='highpass',output='sos')
    y=signal.sosfilt(hp,x,axis=0)
    return y+signal.sosfilt(signal.butter(1,1600,fs=sr,btype='highpass',output='sos'),y,axis=0)*.63

def frame(x):
    w=weight(x)**2
    if x.ndim==2:w=np.mean(w,1)
    return w[:len(w)//441*441].reshape(-1,441).mean(1)

def vocal_space(v,bed):
    ev,eb=map(frame,[v,bed])
    # Estimate local level only on sustained phrases. Smooth both sides of the rise.
    vo=db(smooth(ev,11))
    active=np.clip((vo-np.percentile(vo,93)+17)/9,0,1)
    now=db(smooth(eb,14))
    vs=db(smooth(ev,19)/np.maximum(.3,smooth(active,19)))
    margin=vs-now
    typical=np.percentile(now,80)
    change=now-np.percentile(now,12)
    dense=np.clip((now-typical+5.8)/5.,0,1)
    goal=3.2+.40*np.clip(change,0,6)
    amount=smooth(np.clip(goal-margin,0,5.4)*dense,13)
    support=smooth(nd.maximum_filter1d(active,36),11)
    amount*=support
    t=np.arange(len(v))/sr
    interpolate=lambda w:np.interp(t,np.arange(len(w))/100+.005,w)
    # Keep transient bass and side ambience. Give more room in the central vocal range.
    stereo=bed.mean(1)
    def filt(x):return signal.sosfiltfilt(signal.butter(2,[240,5200],btype='bandpass',fs=sr,output='sos'),x,axis=0)
    band=filt(bed)
    mid=band.mean(axis=1,keepdims=True)
    duck=interpolate(amount)[:,None]
    backing=(bed+(lin(-duck*.52)-1)*(.76*mid+.24*band))*lin(-duck*.34)
    # Leave the dry take intact. Broad fader, not pitch or performance changes.
    boost=interpolate(amount*.34)
    y=v*lin(boost)
    return y,backing,boost
