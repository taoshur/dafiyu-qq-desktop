"""Mix generated lead only. Unreviewed source intros are never added."""
import subprocess
from .controls import *
def room(v,bed):
    # Stereo diffusion built solely from the synthesized lead. Lower wet level in dense sections.
    n=len(v);t=np.arange(round(sr*1.95))/sr
    rng=np.random.default_rng(1219)
    dry=db(smooth(frame(bed),28))
    amount=np.clip((-dry-30)/28,0,1)
    gain=lin(-25+amount*6.5)
    grid=np.arange(0,n,441)
    voice=signal.sosfilt(signal.butter(2,[210,6800],fs=sr,btype='bandpass',output='sos'),v).astype('float32')
    for channel in range(2):
        impulse=rng.normal(size=len(t))*np.exp(-t*4.4)*np.clip((t-.046)/.036,0,1)
        impulse=impulse/np.linalg.norm(impulse)
        for delay,a in zip([.039,.057,.082],[.31,-.22,.17]):
            impulse[round((delay+.003*channel)*sr)]+=a
        wet=signal.oaconvolve(voice,impulse.astype('float32'))[:n]
        wet*=np.sqrt((np.sum(voice**2)+1e-8)/(np.sum(wet**2)+1e-8))
        bed[:,channel]+=wet*np.interp(np.arange(n),grid[:len(gain)],gain)
    return bed

import soundfile as sf
def at(t):return round(t*sr)
def windowed(x,fn):
    out=np.zeros_like(x)
    n=len(x)
    for i in range(0,n,at(15)):
        j=min(n,i+at(15))
        l=max(0,i-sr);r=min(n,j+sr)
        out[i:j]=fn(x[l:r],l,r)[i-l:j-l]
    return out
def prepare_mix(p,m):
    first=mix.assemble(p,m)
    bed=mix.transpose_back(p,m['backing'],len(first))
    assert len(first)==len(bed)
    gain=1.0 if np.max(abs(bed))<=.0001 else lin(np.clip(mix.loud(bed)-1.55-mix.loud(np.repeat(first[:,None],2,axis=1)),-15,15))
    bed=windowed(bed,lambda s,l,r:mix.carve(first[l:r,None]*gain,s)*lin(-.85))
    return first,bed,gain
def balance(v,b):
    # Speech-level passages need support, but leave rests and instrumental sections alone.
    n=len(v)
    mask=db(smooth(frame(v),10))
    reference=np.percentile(mask,93)
    voiced=np.clip((mask-reference+32)/13,0,1)
    actual=db(smooth(frame(v),20))-db(smooth(frame(b),20))
    weak=np.clip((reference-mask-4)*.67,0,4.8)
    support=smooth(np.minimum(np.clip((-actual-1.25)*.7,0,4.5),weak)*voiced,14)
    vv=np.zeros_like(v);bb=np.zeros_like(b);weights=np.zeros(n,np.float32)
    for i in range(0,n,at(24)):
        j=min(n,i+at(24))
        l=max(0,i-at(4));r=min(n,j+at(4))
        a,c,_=vocal_space(v[l:r],b[l:r])
        idx=np.arange(l,r)
        # Blend gently across adjacent windows. Do not cut at 24 second boundaries.
        t=np.ones(r-l)
        if i>0:t*=np.clip((idx-i)/at(2)+.5,0,1)
        if j<n:t*=np.clip((j-idx)/at(2)+.5,0,1)
        w=(.5-.5*np.cos(np.pi*t)).astype('float32')
        level=np.interp(idx/441,np.arange(len(mask)),support)
        vv[l:r]+=a*w*lin(level*.78)
        bb[l:r]+=c*w[:,None]*lin(-level[:,None]*.22)
        weights[l:r]+=w
    assert np.max(abs(1-weights))<.00001
    return vv,bb,support

def finish(p,m,o):
    first,bed,gain=prepare_mix(p,m)
    y=mix.matched(first,mix.assemble(p,o),m['chunks'])
    if not np.isfinite(y).all() or np.max(abs(y))<1.e-4:raise ValueError('Empty lead')
    def safe(x,l,r):
        return tone(x)[0] if np.max(np.abs(x))>.0001 else x
    y=windowed(y,safe)
    vocal,bed,support=balance(y*gain,bed)
    bed=room(vocal,bed)
    x=bed+vocal[:,None]
    if not np.isfinite(x).all() or np.max(abs(x))<1.e-5:raise ValueError("Invalid mix")
    x*=.91/np.max(abs(x))
    sf.write(p/'mix.wav',x,sr,subtype='FLOAT')
    tmp=p/'finished.mp3'
    subprocess.run(['ffmpeg','-v','error','-y','-i',str(p/'mix.wav'),'-af','loudnorm=I=-15:TP=-1.5:LRA=10','-ar','44100','-b:a','320k',str(tmp)],check=True)
    test=mix.load(tmp)
    if test.shape!=(m['length'],2) or not np.isfinite(test).all() or np.max(abs(test))>=.99:
        raise ValueError('Invalid solo export')
    return tmp
