"""Recover an attenuated lead envelope without adding the source singer to a mix."""
import numpy as np
from scipy import ndimage as nd
import parselmouth as pm

SR=44100
HOP=441

def level(signal):
    frames=np.pad(signal,(0,(-len(signal))%HOP)).reshape(-1,HOP)
    power=(frames.astype(float)**2).mean(axis=1)
    return 10*np.log10(np.maximum(1e-10,nd.uniform_filter1d(power,11)))

def pitch(y):
    p=pm.Sound(y.astype(float),SR).to_pitch_ac(time_step=.01,pitch_floor=72,
        pitch_ceiling=780,voicing_threshold=.48)
    return p.selected_array['frequency'],p.selected_array['strength']

def protect(lead,stereo):
    """stereo is the isolated, pre-Kara2 vocal (2 x samples). Work in 10 ms frames."""
    n=min(len(lead),stereo.shape[1])
    if n<SR or stereo.shape[0]!=2:return lead,[]
    mid=stereo[:,:n].mean(axis=0)
    before=level(mid)
    after=level(lead[:n])
    side=level((stereo[0,:n]-stereo[1,:n])*.5)
    loss=before-after
    peak=np.percentile(before,95)
    if peak < -52:return lead,[]
    normal=(before>peak-11)&(loss<7)&(loss>-4)
    if np.count_nonzero(normal)<90:return lead,[]
    baseline=np.clip(np.median(loss[normal]),.5,3.)
    # Only consider sustained rejection of a prominent voice. Short holes and
    # lower-level answering harmonies do not meet the phrase criteria.
    suspect=(before>peak-12)&(loss>baseline+9)
    # Extend a confirmed drop across neighboring, less damaged syllables of
    # the same phrase. A merely soft voice cannot initiate a repair.
    shoulder=(before>peak-12)&(loss>baseline+4.5)
    runs=nd.binary_closing(shoulder,iterations=22)
    gain=np.zeros_like(before)
    events=[]
    for l,r in np.flatnonzero(np.diff(np.r_[False,runs,False])).reshape(-1,2):
        if r-l<65:continue
        core=nd.binary_closing(suspect[l:r],iterations=12,border_value=0)
        if np.sum(suspect[l:r])<40 or np.sum(core)<28:continue
        valid=shoulder[l:r]
        if valid.mean()<.58:continue
        if np.median(before[l:r][valid])<peak-6:continue
        if np.median((before-side)[l:r][valid])<2.5:continue
        if not normal[max(0,l-300):min(len(before),r+300)].any():continue
        sl=slice(l*HOP,r*HOP)
        f,h=pitch(mid[sl])
        g,k=pitch(lead[sl])
        same=(f>0)&(g>0)&(h>.68)&(k>.68)&(abs(12*np.log2(np.maximum(f,1)/np.maximum(g,1)))<.9)
        if np.mean(same)<.57:continue
        # A short shoulder follows the gradual entry into an attenuated phrase.
        a,b=max(0,l-40),min(len(gain),r+25)
        support=np.clip(np.minimum((np.arange(a,b)-a)/24,(b-np.arange(a,b))/17),0,1)
        offset=np.clip(loss[a:b]-baseline-1.2,0,15.5)
        offset*=np.clip((before[a:b]-peak+30)/13,0,1)
        gain[a:b]=np.maximum(gain[a:b],support*offset)
        events.append((round(l/100,2),round(r/100,2)))
    if not events:return lead,[]
    gain=nd.gaussian_filter1d(gain,4,mode='nearest')
    # Avoid raising the start of a following, unaffected syllable.
    gain=np.minimum(gain,np.clip(loss-baseline+1,0,15.5))
    gain=nd.gaussian_filter1d(gain,1.2)
    fixed=lead.copy()
    for a in range(0,n,441000):
        b=min(a+441000,n)
        db=np.interp(np.arange(a,b)/HOP-.5,np.arange(len(gain)),gain)
        fixed[a:b]*=10**(db/20)
    return fixed,events
