"""Two-pass singing using the speech reference, then the approved singing reference."""
from cover_transitions import remove_isolated_pitch_spikes
import os,sys,time,hashlib,subprocess,argparse,json
from pathlib import Path
import librosa,torch
import soundfile as sf
import numpy as np
from scipy import ndimage as nd
from cover_rvc_v4 import (ROOT,SEED_ROOT,SEED_CHECKPOINT,SEED_PRESET,preserve_vocal_dynamics)
from .pitch import choose,read_pitch
sr=44100
from cover import reference
VOICE=reference('speech')

def plan(source,lead,override=0):
    f=read_pitch(lead)
    duration=len(f)/100
    if override:
        return [(0.,duration,override)],(override+6)%12-6
    if np.count_nonzero(f)<100:
        return [(0.,duration,0)],0
    return registers(f)

def registers(f):
    # Preserve intervals within a phrase. Change octave only at real rests,
    # and only with strong evidence of two different vocal registers.
    cuts=[0]+[(a+b)//2 for a,b in np.flatnonzero(np.diff(np.r_[False,f<1,False])).reshape(-1,2)
              if b-a>=50 and a and b<len(f)]+[len(f)]
    groups=[]
    for l,r in zip(cuts,cuts[1:]):
        x=f[l:r]
        x=x[x>72]
        low=high=False
        if len(x)>35:
            p,mid,peak=np.percentile(x,[10,50,97])
            low=mid<222 and p<196 and 2*peak<=551
            high=mid>300 and peak>385
        groups.append((l,r,low,high,len(x)))
    total=sum(a[4] for a in groups)
    duet=all(sum(g[4] for g in groups if g[k])>max(100,.1*total) for k in [2,3])
    raised=f.copy()
    for l,r,low,_,_ in groups:
        if duet and low:raised[l:r]*=2
    p,mid,peak=np.percentile(raised[raised>72],[10,50,97])
    # The target profile comes from the target singing register.
    shift=0 if mid>=280 and p>=210 and peak<=570 else choose(raised)['vocal']
    parts=[]
    for l,r,low,_,_ in groups:
        st=shift+(12 if duet and low else 0)
        if parts and parts[-1][2]==st:
            parts[-1]=(parts[-1][0],r/100,st)
        else:
            parts.append((l/100,r/100,st))
    return parts,(shift+6)%12-6



def condition(f,item):
    # Smooth only small and rapid variations within a voiced run, on log pitch.
    z=f.copy()
    for l,r in np.flatnonzero(np.diff(np.r_[False,f>0,False])).reshape(-1,2):
        if r-l<6:continue
        p=1200*np.log2(f[l:r].astype(float))
        smooth=nd.gaussian_filter1d(nd.median_filter(p,3,mode='nearest'),1.32,mode='nearest')
        local=nd.maximum_filter1d(p,5)-nd.minimum_filter1d(p,5)
        amt=np.clip(1.2-local/220,.2,.86)
        # Repair isolated 10 ms octave slips, leave slides alone.
        med=nd.median_filter(p,5,mode='nearest')
        p=np.where(abs(p-med)>850,med,p)
        z[l:r]=2**((p+np.clip(smooth-p,-42,42)*amt)/1200)

    grid=np.arange(len(z))*.01+item['start']/sr
    shifts=np.array([part[2] for part in item['parts']])
    ix=np.searchsorted([part[1] for part in item['parts'][:-1]],grid,side='right')
    z*=2.**(shifts[ix]/12.)
    np.save(item['pitch'],z)
    return z

def guide(f,item):
 z=np.load(item["first_pitch"])
 if abs(len(f)-len(z))>10:
    raise ValueError("Unexpected drift between vocal passes")
 z=np.pad(z,(0,max(0,len(f)-len(z))))[:len(f)]
 # Soften only small entry scoops and residual wobble without flattening the melody.
 for l,r in np.flatnonzero(np.diff(np.r_[False,z>1,False])).reshape(-1,2):
    if r-l<13:continue
    cents=1200*np.log2(z[l:r])
    target=nd.gaussian_filter1d(cents,2)
    cents+=.25*np.clip(target-cents,-32,32)
    if r-l>=20:
        ramp=np.maximum(1-np.arange(r-l)/10.,0)
        cents+=ramp*np.clip(np.median(cents[7:12])-cents,-100,120)*.75
    z[l:r]=2**(cents/1200)
 np.save(item['pitch'],z)
 return z

def infer(*passes):
    """Single-process batch worker that loads Seed-VC once on CUDA fp16 and converts all phrase chunks."""
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.chdir(SEED_ROOT)
    for p in (str(SEED_ROOT), str(ROOT / "seed-deps"), str(ROOT)):
        if p not in sys.path:
            sys.path.insert(0, p)

    import torchaudio
    import inference as seed_inf
    from cover_transitions import falling_notes, shape_condition

    ns = argparse.Namespace(
        fp16=True,
        f0_condition=True,
        checkpoint=str(SEED_CHECKPOINT),
        config=str(SEED_PRESET),
    )
    model, semantic_fn, f0_fn, vocoder_fn, campplus_model, mel_fn, mel_fn_args = seed_inf.load_models(ns)
    device = seed_inf.device
    sr = 44100

    for manifest in passes:
        ref_wav, _ = librosa.load(manifest["reference"], sr=sr, mono=True)
        ref_audio = torch.tensor(ref_wav[:sr * 8]).unsqueeze(0).float().to(device)
        ori_waves_16k = torchaudio.functional.resample(ref_audio, sr, 16000)
        with torch.no_grad():
            S_ori = semantic_fn(ori_waves_16k)
            mel2 = mel_fn(ref_audio.float())
            target2_lengths = torch.LongTensor([mel2.size(2)]).to(mel2.device)
            feat2 = torchaudio.compliance.kaldi.fbank(ori_waves_16k, num_mel_bins=80, dither=0, sample_frequency=16000)
            feat2 = feat2 - feat2.mean(dim=0, keepdim=True)
            style2 = campplus_model(feat2.unsqueeze(0))
            F0_ori_np = remove_isolated_pitch_spikes(f0_fn(ori_waves_16k[0], thred=0.03))
            F0_ori = torch.from_numpy(F0_ori_np).to(device)[None]
            prompt_condition, _, _, _, _ = model.length_regulator(S_ori, ylens=target2_lengths, n_quantizers=3, f0=F0_ori)

            for item in manifest["chunks"]:
                src_np, _ = librosa.load(item["dic_in"], sr=sr, mono=True)
                if np.max(np.abs(src_np)) < 1e-4:
                    sf.write(item["dyn_out"], np.zeros_like(src_np, dtype=np.float32), sr, subtype="FLOAT")
                    continue
                source_audio = torch.tensor(src_np).unsqueeze(0).float().to(device)
                waves_16k = torchaudio.functional.resample(source_audio, sr, 16000)
                S_alt = semantic_fn(waves_16k)
                mel = mel_fn(source_audio.float())
                target_lengths = torch.LongTensor([mel.size(2)]).to(mel.device)

                F0_alt_np = remove_isolated_pitch_spikes(f0_fn(waves_16k[0], thred=0.03))
                landings = falling_notes(F0_alt_np)
                F0_alt_np = guide(F0_alt_np,item) if "first_pitch" in item else condition(shape_condition(F0_alt_np, landings), item)
                F0_alt = torch.from_numpy(F0_alt_np).to(device)[None]
                shifted_f0_alt = F0_alt.clone()
                st = int(item["semitones"])
                if st != 0:
                    shifted_f0_alt[F0_alt > 1] = seed_inf.adjust_f0_semitones(shifted_f0_alt[F0_alt > 1], st)

                cond, _, _, _, _ = model.length_regulator(S_alt, ylens=target_lengths, n_quantizers=3, f0=shifted_f0_alt)
                torch.manual_seed(28471)
                cat_condition = torch.cat([prompt_condition, cond], dim=1)
                with torch.autocast(device_type=device.type, dtype=torch.float16, enabled=True):
                    vc_target = model.cfm.inference(
                        cat_condition,
                        torch.LongTensor([cat_condition.size(1)]).to(mel2.device),
                        mel2,
                        style2,
                        None,
                        40,
                        inference_cfg_rate=0.52,
                    )
                    vc_target = vc_target[:, :, mel2.size(-1):]
                voice = vocoder_fn(vc_target.float()).squeeze().cpu().numpy()
                print("rendered", item["i"], flush=True)
                raw_vc_p = Path(item["raw_vc_out"])
                sf.write(raw_vc_p, voice.astype(np.float32), sr, subtype="FLOAT")
                preserve_vocal_dynamics(Path(item["raw_in"]), raw_vc_p, Path(item["dyn_out"]))


def prepare(work,source,override=0):
    path=work/'lead.wav'
    parts,inst=plan(source,path,override)
    x=sf.read(path,dtype='float32')[0]
    step=441
    n=len(x)
    envelope=np.sqrt(np.mean(np.pad(x,(0,(-n)%step)).reshape(-1,step)**2,axis=1))
    env=nd.uniform_filter1d(envelope,19)
    quiet=max(.0004,np.percentile(env,95)*.02)
    cuts=[0]
    while n-cuts[-1]>sr*19.5:
        a=cuts[-1]//step+1120
        e=min(a+680,len(env)-400)
        cuts.append((a+int(np.argmin(env[a:e]+np.linspace(.12*quiet,0,e-a))))*step)
    cuts.append(n)
    items=[]
    for i,(l,r) in enumerate(zip(cuts,cuts[1:])):
        start=max(0,l-round(sr*.88))
        end=min(n,r+round(sr*.88))
        if np.max(env[l//step:r//step],initial=0.)<=quiet:continue
        src=work/f'input{i}.wav'
        sf.write(src,x[start:end],sr,subtype='FLOAT')
        items.append(dict(i=i,start=start,end=end,l=l,r=r,parts=parts,pitch=str(work/f'guide{i}.npy'),
            dic_in=str(src),raw_in=str(src),raw_vc_out=str(work/f'raw{i}.wav'),dyn_out=str(work/f'dyn{i}.wav'),semitones=0))
    if not items:raise ValueError('No usable vocals')
    result=dict(chunks=items,reference=str(VOICE),backing=inst,parts=parts,length=n)
    (work/'manifest.json').write_text(json.dumps(result,ensure_ascii=False),encoding='utf8')
    print('settings',len(items),len(parts),parts[:2],inst,flush=True)
    return result
