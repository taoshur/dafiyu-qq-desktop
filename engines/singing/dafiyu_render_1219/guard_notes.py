"""Reject a short octave dive only if the flanking notes and harmonic power agree."""
import numpy as np
from scipy import signal
def correct(guide,x,shift,sr=44100):
    out=guide.copy()
    events=[]
    for i in np.where((guide[1:]>1)&(guide[1:]<guide[:-1]*.59))[0]+1:
        if i<10:continue
        left=np.median(guide[i-8:i])
        if left<=1 or np.min(guide[i-8:i])<.91*left:continue
        for j in range(i+1,min(len(guide)-3,i+24)):
            if guide[j]<left*.82:continue
            right=np.median(guide[j:j+4])
            if abs(right-left)>.10*left:break
            center=np.median(guide[i:j])
            if not .46*left<center<.55*left or np.min(guide[i:j])<.42*left:break
            cut=x[max(0,round(sr*(i*.01-.012))):round(sr*(j*.01+.012))]
            if len(cut)<1100:break
            hz,ps=signal.periodogram(cut,sr,window='hann',nfft=sr)
            base=center*2**(-shift/12)
            def energy(freq):return ps[abs(hz-freq)<max(12,freq*.045)].sum()
            ratio=10*np.log10((energy(2*base)+1e-14)/(energy(base)+1e-14))
            if ratio>14 and energy(2*base)>.38*ps.sum():
                out[i:j]*=2
                events.append((int(i),int(j),round(float(ratio),1)))
            break
    return out,events
