"""Seed-VC inference only. Loaded inside the worker, with cwd restored on return."""
from cover_transitions import remove_isolated_pitch_spikes
import os,sys,argparse
import numpy as np,soundfile as sf
import torch
from cover import ROOT,SEED,CHECKPOINT,PRESET
os.environ["HF_HUB_OFFLINE"]="1"
os.chdir(SEED)
for p in (SEED,ROOT/'seed-deps',ROOT):
    if str(p) not in sys.path:sys.path.insert(0,str(p))
import torchaudio
import inference as seed
sr=44100
def save(f,y):
    assert np.isfinite(y).all()
    sf.write(f,y,sr,subtype='FLOAT')
def models():
    assert seed.device.type=='cuda'
    return seed.load_models(argparse.Namespace(fp16=True,f0_condition=True,checkpoint=str(CHECKPOINT),config=str(PRESET)))
def wav(y):return torch.tensor(y,device='cuda',dtype=torch.float32)[None]
def resample(y):return torchaudio.functional.resample(y,sr,16000)
def speaker(net,x16):
    z=torchaudio.compliance.kaldi.fbank(x16,num_mel_bins=80,dither=0,sample_frequency=16000)
    return net((z-z.mean(0,keepdim=True))[None])
@torch.no_grad()
def encode(model,semantic,y,n,pitch):
    feat=semantic(resample(wav(y)))
    h=torch.as_tensor(pitch,dtype=torch.float32,device='cuda')[None]
    return model.length_regulator(feat,ylens=torch.tensor([n],device='cuda'),n_quantizers=3,f0=h)[0].float()
@torch.no_grad()
def prompt(pack,y):
    model,semantic,f0,vocoder,spk,mel,_=pack
    z=wav(y);r=resample(z);m=mel(z)
    h=remove_isolated_pitch_spikes(f0(r[0],thred=.03))
    return encode(model,semantic,y,m.shape[2],h),m,speaker(spk,r)
@torch.no_grad()
def sing(pack,ref,y,pitch,steps=36,cfg=.48,seedid=28471):
    model,semantic,_,voc,_,mel,_=pack
    p,m,style=ref
    c=encode(model,semantic,y,mel(wav(y)).shape[2],pitch)
    mu=torch.cat([p,c],1)
    torch.manual_seed(seedid)
    with torch.autocast("cuda",dtype=torch.float16):
        z=model.cfm.inference(mu,torch.tensor([mu.shape[1]],device='cuda'),m,style,None,steps,inference_cfg_rate=cfg)
    x=voc(z[:,:,m.shape[2]:].float()).squeeze().cpu().numpy()
    assert abs(len(x)-len(y))<=1024 and np.isfinite(x).all()
    return np.pad(x,(0,max(0,len(y)-len(x))))[:len(y)]
