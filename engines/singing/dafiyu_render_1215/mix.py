"""Lead dynamics, sibilance and accompaniment separation for the local B voice."""
import os, json, subprocess, re
from pathlib import Path
import numpy as np
import soundfile as sf
from scipy import signal,ndimage as nd
from cover_rvc_v4 import loudnorm_mp3
sr=44100
import parselmouth as pm
def trace(y):
    snd=pm.Sound(y.astype('float64'),sr)
    p=snd.to_pitch_ac(time_step=.005,pitch_floor=75,pitch_ceiling=760,voicing_threshold=.46)
    t=np.arange(0,len(y)/sr,.005)
    f=p.selected_array['frequency']
    strength=p.selected_array['strength']
    hz=np.interp(t,p.xs(),f)
    v=np.interp(t,p.xs(),strength)
    db=10*np.log10(np.maximum(1e-10,nd.uniform_filter1d(y.astype('float64')**2,1103)[np.minimum(np.round(t*sr).astype(int),len(y)-1)]))
    good=(hz>75)&(v>.52)&(db>np.percentile(db,93)-27)
    logf=np.full_like(t,9600.) if not np.any(good) else np.interp(t,t[good],1200*np.log2(hz[good]))
    return t,logf,good,v,db
def smooth(x,n):return nd.gaussian_filter1d(x,n)

def loud(x):
 y=subprocess.run(['ffmpeg','-nostats','-hide_banner','-f','f32le','-ar',str(sr),'-ac',str(x.shape[1]),'-i','-','-af','ebur128=framelog=verbose','-f','null','-'],input=x.astype('float32').tobytes(),capture_output=True,check=True)
 return float(re.findall(rb'I:\s+(-?\d+\.\d+) LUFS',y.stderr)[-1])
def process(y,src,raw):
    t,ref,ok,hr,rdb=src
    if raw:y=signal.sosfiltfilt(signal.butter(3,85,btype='highpass',fs=sr,output='sos'),y)
    _,p,v,h,db=trace(y)
    d=p-ref
    good=(v&ok&(abs(d)<125)).astype(float)
    weight=smooth(nd.minimum_filter1d(good,5),2.1)*np.clip(1.5-(nd.maximum_filter1d(ref,7)-nd.minimum_filter1d(ref,7))/180,.15,1)
    def high(x,n):
        return x-smooth(x*good,n)/np.maximum(.005,smooth(good,n))
    correct=smooth(-np.clip(high(d,5),-35,35)*weight*.94,.93)
    delta=2**(correct/1200)-1
    offs=(np.cumsum(delta)-.5*delta)*.005
    offs=.00125*np.tanh((offs-smooth(offs,10))/.00125)
    grid=np.arange(len(y))
    interp=lambda u:np.interp(grid/sr,t,u)
    y=nd.map_coordinates(y,[grid+interp(offs)*sr],order=3,mode='nearest')
    dev=db-rdb
    gain=-smooth(np.clip(high(dev,5),-2.1,2.1)*weight,1.15)*.82
    if raw:gain+=20*np.log10(.08+.92*smooth(np.minimum(1,10**((rdb-np.percentile(rdb,95)+32)/20)),3.7))
    y=y*10**(interp(gain)/20)
    # Track narrow ringing peaks on voiced sounds, leave fast attacks and air intact.
    f,t1,x=signal.stft(y,fs=sr,nperseg=2048,noverlap=1828)
    f=f[:,None]
    vowel=np.interp(t1,t,smooth(v.astype(float),3.8))[None]
    def bell(center,width):return np.exp(-.5*(np.log2(np.maximum(f,1)/center)/width)**2)
    dbx=20*np.log10(abs(x)+1e-7)
    bands=nd.gaussian_filter(dbx,(5,3))
    excess=np.clip(bands-nd.gaussian_filter1d(bands,17,axis=0)-3,0,9)
    gain=(.95*bell(675,.68)-1.85*bell(3350,.48)-.29*excess*bell(3660,.82))*(.16+.84*vowel)
    if raw:
        air=np.sum(abs(x[f[:,0]>5700])**2,axis=0)/(np.sum(abs(x)**2,axis=0)+1e-8)
        gain-=smooth(np.clip((np.sqrt(air)-.22)*6,0,3.2),3)[None]*np.clip((f-3700)/2800,0,1)
    x*=10**(gain/20)
    y=signal.istft(x,fs=sr,nperseg=2048,noverlap=1828)[1][:len(y)]
    return y
def airy(y,src):
 t,p,v,h,db=trace(y)
 _,pref,vref,hr,rdb=trace(src)
 f,t1,x=signal.stft(y,fs=sr,nperseg=2048,noverlap=1828)
 def u(z):return np.interp(t1,t,z)
 # Carry the small changes in breath pressure through a sustained vowel.
 voiced=u(smooth((v&vref).astype(float),5))
 rel=u(smooth(rdb,7))-np.percentile(rdb,93)
 soft=np.clip((-rel-4)/14,0,1)
 dif=u(smooth(rdb-db,7))
 dif-=np.median(dif[voiced>.8]) if np.any(voiced>.8) else np.median(dif)
 weight=np.clip((rel+36)/12,0,1)
 x*=10**((np.clip(.55*dif,-2.4,2.6)*weight)/20)
 f=f[:,None]
 def bell(center,width):return np.exp(-.5*(np.log2(np.maximum(f,1)/center)/width)**2)
 # Soften isolated nasal peaks and smooth short spectral jumps in adjacent vowels.
 mag=nd.gaussian_filter(abs(x),(9,2.2))
 dl=20*np.log10(mag+1e-6)
 edge=np.clip(nd.gaussian_filter1d(dl,6,axis=1)-dl,-4,3)
 shape=(.34*edge*bell(2300,1.3)+.68*bell(510,.61)-1.1*bell(1450,.43)-soft*1.7*bell(3150,.75))*voiced
 x*=10**(shape/20)
 # Use filtered noise modulated by the synthesized voice only.
 n=np.random.default_rng(304).standard_normal(len(y))
 z=signal.stft(n,fs=sr,nperseg=2048,noverlap=1828)[2]
 nw=z*(bell(4700,.92)+.16*bell(2100,.56))*mag**.55
 def rms(a):return np.sqrt(np.sum(abs(a)**2,axis=0)+1e-14)
 texture=np.clip((1-u(smooth(hr,6)))*7,0,.52)
 proportion=(.021+.032*soft+.021*texture)*voiced*weight
 y2=signal.istft(x+nw*(rms(x)/rms(nw))*proportion,fs=sr,nperseg=2048,noverlap=1828)[1][:len(y)]
 return y2

def split(x):return x.mean(axis=1),x[:,0]*.5-x[:,1]*.5
def carve(dry,back):
 # Work only on the backing track. Follow the lead's vowels with broad, soft masks.
 def st(y):return signal.stft(y,fs=sr,nperseg=3072,noverlap=2631)
 f,t,X=st(dry.ravel())
 M,S=[st(z)[2] for z in split(back)]
 bins=np.searchsorted(f,8500)
 F=f[:bins,None]
 def bell(center,width):return np.exp(-.5*(np.log2(np.maximum(F,1)/center)/width)**2)
 def env(X):return np.sqrt(nd.gaussian_filter(np.abs(X[:bins])**2,(7.,4.))+1e-12)
 A=env(X);B=env(M)
 level=10*np.log10(np.sum(A*A,axis=0)+1e-11)
 active=nd.gaussian_filter1d(np.clip((level-np.percentile(level,94)+26)/16,0,1),6)
 local=np.maximum(.00008,A.max(axis=0))
 touch=np.clip((20*np.log10(A/local)+26)/22,0,1)
 conflict=np.clip((20*np.log10(B/local)+24)/20,0,1)
 touch=nd.gaussian_filter(nd.maximum_filter1d(touch,7,axis=1),(3,3.5))
 broad=.95*bell(790,1.55)+.62*bell(2800,1.05)
 d=(.90*broad+(.75+.7*conflict)*touch*broad*1.85)*active
 # More separation for the pitched hook under the high vocal.
 clean=np.clip((F-150)/190,0,1)*np.clip((7700-F)/2400,0,1)
 d=nd.gaussian_filter(d,(2.3,2.4))*clean
 M[:bins]*=10**(-d/20)
 S[:bins]*=10**(-d*.41/20)
 def inv(x):return signal.istft(x,fs=sr,nperseg=3072,noverlap=2631)[1][:len(back)]
 m,s=inv(M),inv(S)
 return np.stack((m+s,m-s),axis=1)


def load(p):
    x,rate=sf.read(p,dtype='float32')
    if rate!=sr: raise ValueError('Sample rate mismatch')
    return x

def transpose_back(work,shift,n):
    if not shift: return load(work/'back.wav')[:n]
    out=work/'transpose.wav'
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',str(work/'back.wav'),
        '-af',f'rubberband=pitch={2**(shift/12):.9f}:pitchq=quality:transients=crisp:channels=together,apad,atrim=end_sample={n}',
        '-ar',str(sr),'-c:a','pcm_f32le',str(out)],check=True)
    return load(out)

def assemble(work,m):
    n=m['length']
    src=load(work/'lead.wav')
    out=np.zeros(n,np.float32)
    weights=np.zeros_like(out)
    envelope=np.sqrt(np.mean(np.pad(src,(0,(-n)%441)).reshape(-1,441)**2,axis=1))
    gate=nd.gaussian_filter1d(np.clip(nd.maximum_filter1d(envelope,13)/max(1.e-5,np.percentile(envelope,95)*.028),0,1),3)
    for c in m['chunks']:
        start,end=c['start'],c['end']
        original=src[start:end]
        y=load(c['dyn_out'])[:len(original)]
        if len(original)-len(y)>sr*.08: raise ValueError('Truncated phrase')
        y=np.pad(y,(0,len(original)-len(y)))
        if not np.any(y):continue
        t,p,v,h,d=trace(original)
        offset=np.searchsorted([part[1] for part in c['parts'][:-1]],t+start/sr,side='right')
        cents=np.array([part[2] for part in c['parts']])[offset]*100
        y=airy(process(y,(t,p+cents,v,h,d),True),original)
        _,q,vv,hh,e=trace(y)
        mask=(d>np.percentile(d,94)-27)&(e>np.percentile(e,94)-30)
        if not np.any(mask):continue
        trend=smooth(d-e,12)
        center=np.median(trend[mask])
        gain=smooth(np.clip(trend-center,-3,3)*mask,8)
        y*=10**((np.clip(center,-35,25)+.65*np.interp(np.arange(len(y))/sr,t,gain))/20)
        # Each boundary falls on a local minimum, with context on both sides.
        pos=np.arange(start,end)
        fade=np.ones(len(pos))
        half=int(.09*sr)
        if c['l']!=0: fade*=np.clip(.5+(pos-c['l'])/(2*half),0,1)
        if c['r']!=n: fade*=np.clip(.5+(c['r']-pos)/(2*half),0,1)
        fade=.5-.5*np.cos(np.pi*fade)
        out[start:end]+=y*fade
        weights[start:end]+=fade
        print('mixed',c['i'],round(center,1),flush=True)
    out/=np.maximum(1.,weights)
    out*=gate.repeat(441)[:n]
    if not np.isfinite(out).all() or np.max(abs(out))<1.e-4:raise ValueError('No converted voice')
    return out

def retone(y,ref):
 def measure(a):
    f,t,X=signal.stft(a,fs=sr,nperseg=2048,noverlap=1607)
    level=np.sqrt(np.sum(abs(X)**2,axis=0))
    power=np.mean(abs(X[:,level>np.percentile(level,46)])**1.05,axis=1)
    grid=np.linspace(6,14.4,700)
    db=nd.gaussian_filter1d(np.interp(2**grid,f,20/1.05*np.log10(power+1e-8)),31)
    return f,grid,db-db[(grid>8)&(grid<12.5)].mean()
 f,g,target=measure(ref)
 actual=measure(y)[2]
 gain=np.interp(np.log2(np.maximum(f,1)),g,np.clip((target-actual)*.75,-2.75,2.75))*np.clip((f-110)/250,0,1)*np.clip((13500-f)/4800,0,1)
 return signal.fftconvolve(y,signal.firwin2(767,f/(sr/2),10**(gain/20)),'same')
def rms(x):
 return np.mean(x**2)**.5

def matched(first,second,parts):
    """Blend spectral matching across phrase edges, keeping first-pass dynamics."""
    from cover import reference
    ref=load(reference('color'))
    out=np.zeros_like(second)
    weight=np.zeros_like(second)
    for c in parts:
        l,r=c['l'],c['r']
        a=max(0,l-round(.42*sr)); b=min(len(first),r+round(.42*sr))
        z=second[a:b]
        if rms(first[l:r])<1e-6: continue
        if rms(second[l:r])<1e-6: raise ValueError('Empty second pass')
        z=retone(z,ref)
        gain=np.clip(rms(first[l:r])/max(1.e-6,rms(z[l-a:r-a])),.5,2.)
        env=np.interp(np.arange(a,b),[a,l,r,b],[0,1,1,0])
        weight[a:b]+=env
        out[a:b]+=z*gain*env
    y=out/np.maximum(.001,weight)
    # Restore the synthetic first take locally if a sustained word drops out.
    def energy(x):
        frames=np.pad(x,(0,(-len(x))%441)).reshape(-1,441)
        return np.sqrt(nd.uniform_filter1d(np.mean(frames.astype(float)**2,axis=1),7).clip(min=0))
    a,b=energy(first),energy(y)
    absent=(a>max(.0001,np.percentile(a,95)*.085))&(b<a*.095)
    repair=np.zeros_like(a)
    for l,r in np.flatnonzero(np.diff(np.r_[False,absent,False])).reshape(-1,2):
        if r-l>=10:repair[max(0,l-4):r+4]=1
    if np.any(repair):
        fade=nd.gaussian_filter1d(repair,2).repeat(441)[:len(y)]
        y=(y*(1-fade)+first*fade).astype('float32')
    return y

def finish(work,m,second):
    n=m['length']
    first=assemble(work,m)
    y=matched(first,assemble(work,second),m['chunks'])
    if not np.isfinite(y).all() or np.max(abs(y))<1.e-4:raise ValueError('No converted voice')
    sf.write(work/'converted.wav',y,sr,subtype='FLOAT')
    back=transpose_back(work,m['backing'],n)
    if len(back)!=n:raise ValueError('Invalid accompaniment duration')
    delta=loud(back)-1.55-loud(np.repeat(first[:,None],2,axis=1)) if np.max(abs(back))>.0001 else 0
    gain=10**(np.clip(delta,-15,15)/20)
    print('voice gain',delta,flush=True)
    mixed=np.empty_like(back)
    for start in range(0,n,15*sr):
        end=min(n,start+15*sr)
        a=max(0,start-sr)
        b=min(n,end+sr)
        comp=carve(first[a:b,None]*gain,back[a:b])*10**(-.85/20)
        mixed[start:end]=comp[start-a:end-a]+y[start:end,None]*gain
    if not np.isfinite(mixed).all():raise ValueError('Invalid mix')
    mixed*=.92/max(1.e-6,np.max(abs(mixed)))
    sf.write(work/'mix.wav',mixed,sr,subtype='FLOAT')
    loudnorm_mp3(work/'mix.wav',work/'finished.mp3',n/sr,target_i=-15.0)
    finished=load(work/'finished.mp3')
    if abs(len(finished)-n)>sr*.05 or not np.isfinite(finished).all():raise ValueError('Invalid export')
    print('finished',n/sr,flush=True)
