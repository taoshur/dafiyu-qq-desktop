"""Dafiyu B singing renderer. Invoked under the existing conversion lock."""
import os,subprocess,time,json
from pathlib import Path
import numpy as np
import soundfile as sf
from cover import publish,REFERENCE
from cover_rvc_v4 import (AUDIOCPP_CLI,ROFORMER_GGUF,KARA2_TS,FOXJOY_TS,
                          suppress_break_vocal_bleed, mdx_cuda_separate)
from .sing import prepare,infer
from .mix import finish

def separate(source, work):
    os.environ["RVC_CUDA_GRAPH"] = "0"
    src_wav = work / "source.wav"
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
         "-i", str(source), "-vn", "-ar", "44100", "-ac", "2", str(src_wav)],
        check=True,
    )
    src_2ch, sr = sf.read(src_wav, dtype="float32", always_2d=True)
    total_samples = len(src_2ch)
    total_sec = total_samples / sr

    # Stage 1: 1-pass BS-RoFormer ep368 on Vulkan:0 (NVIDIA RTX GPU)
    sep_out = work / "roformer"
    sep_out.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [str(AUDIOCPP_CLI), "--task", "sep", "--family", "bs_roformer",
         "--model", str(ROFORMER_GGUF), "--backend", "vulkan", "--device", "0", "--threads", "8",
         "--audio", str(src_wav), "--out-dir", str(sep_out)],
        cwd=AUDIOCPP_CLI.parent, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    voc_2ch = sf.read(sep_out / "vocals.wav", dtype="float32", always_2d=True)[0].T
    inst_2ch = sf.read(sep_out / "instrumental.wav", dtype="float32", always_2d=True)[0].T

    # Stage 1b: GPU Wiener vocal-break bleed suppressor on instrumental
    inst_clean_2ch = suppress_break_vocal_bleed(inst_2ch, voc_2ch, sr=sr).T

    # Stage 2 & 3: CUDA fp16 Kara2 de-harmony + FoxJoy de-reverb
    _, lead_rev = mdx_cuda_separate(voc_2ch, KARA2_TS, n_fft=5120, dim_f=2048, dim_t=256, compensate=1.065)
    _, lead_dry = mdx_cuda_separate(lead_rev, FOXJOY_TS, n_fft=6144, dim_f=3072, dim_t=512, compensate=1.035)
    _, voc_derev = mdx_cuda_separate(voc_2ch, FOXJOY_TS, n_fft=6144, dim_f=3072, dim_t=512, compensate=1.035)

    y_lead = lead_dry.mean(axis=0)[:total_samples]
    y_derev = voc_derev.mean(axis=0)[:total_samples]


    from .guard import protect
    guarded,regions=protect(.88*y_lead+.12*y_derev,voc_2ch)
    print('protected lead',regions,flush=True)
    sf.write(work/'lead.wav',guarded,sr,subtype='FLOAT')
    sf.write(work/'back.wav',inst_clean_2ch[:total_samples],sr,subtype='FLOAT')

from . import mix
import hashlib

def second_pass(work,first):
    second=dict(first,reference=str(REFERENCE),chunks=[])
    for c in first['chunks']:
        i=c['i']
        second['chunks'].append(dict(c,first_pitch=c['pitch'],pitch=str(work/f'final{i}.npy'),
            dic_in=c['dyn_out'],raw_in=c['raw_in'],raw_vc_out=str(work/f'sung{i}.wav'),
            dyn_out=str(work/f'styled{i}.wav')))
    return second

def synthesize(source,work,semitones=0):
    import torch,gc
    first=prepare(work,source,semitones)
    second=second_pass(work,first)
    infer(first,second)
    gc.collect()
    torch.cuda.empty_cache()
    finish(work,first,second)

def _render(source, output, semitones, work):
    prev=Path.cwd()
    try:
        separate(source,work)
        synthesize(source,work,semitones)
        publish(work/'finished.mp3',output)
    finally:
        os.chdir(prev)


def render(source, output, semitones, work):
    """Log a bounded local diagnostic before TemporaryDirectory removes failed jobs."""
    try:
        return _render(source,output,semitones,work)
    except Exception as exc:
        try:
            from cover import BRIDGE
            import traceback
            frames=traceback.extract_tb(exc.__traceback__)[-8:]
            trace=' > '.join(f'{Path(f.filename).name}:{f.lineno}:{f.name}' for f in frames)
            reason=str(exc).replace(str(source),'<source>').replace(str(output),'<output>').replace(str(work),'<work>')
            if isinstance(exc,subprocess.CalledProcessError):
                text=exc.stderr or ''
                if isinstance(text,bytes):text=text.decode('utf8','replace')
                reason=f'{Path(str(exc.cmd[0])).name} exit={exc.returncode} '+text[-320:]
            reason=' '.join(reason.replace(str(source),'<source>').replace(str(output),'<output>').split())[:450]
            event=dict(at=time.strftime('%Y-%m-%d %H:%M:%S'),job=hashlib.sha256(output.name.encode()).hexdigest()[:12],
                error=type(exc).__name__,detail=reason,trace=trace,
                first=len(list(work.glob('dyn*.wav'))),second=len(list(work.glob('styled*.wav'))),
                mixed=(work/'mix.wav').exists())
            logfile=BRIDGE/'state'/'cover-errors.jsonl'
            with logfile.open('a',encoding='utf8') as stream:
                stream.write(json.dumps(event,ensure_ascii=False)+'\n')
        except Exception:
            pass
        raise
