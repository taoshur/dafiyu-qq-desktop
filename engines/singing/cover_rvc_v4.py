"""QQ-compatible entry for the public Seed-VC two-pass renderer."""
import argparse, gc, json, os, re, subprocess, sys
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
import torch
import soundfile as sf
import cover
from cover import ROOT,MODELS,SEED as SEED_ROOT,CHECKPOINT as SEED_CHECKPOINT,PRESET as SEED_PRESET,conversion_lock,preserve_vocal_dynamics
AUDIOCPP_CLI=Path(os.environ.get('DAFIYU_AUDIOCPP',ROOT/'tools/audiocpp_cli.exe'))
SEP_DIR = MODELS / "sep"
ROFORMER_GGUF = SEP_DIR / "bs-roformer-ep368-q8_0.gguf"
KARA2_TS = SEP_DIR / "kara2_cuda_fp16.ts"
FOXJOY_TS = SEP_DIR / "foxjoy_cuda_fp16.ts"
def mdx_cuda_separate(audio_2ch, ts_path, n_fft, dim_f, dim_t, compensate, hop=1024, batch_size=6):
    """Run UVR MDX-Net TorchScript fp16 model on CUDA with overlap-add STFT."""
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    with open(ts_path, "rb") as fh:
        model = torch.jit.load(fh, map_location=device).eval()

    n_samples = audio_2ch.shape[1]
    chunk_size = hop * (dim_t - 1)
    pad = n_fft // 2
    step = int((chunk_size - 2 * pad) * 0.75)
    n_pad = step - ((n_samples - (chunk_size - 2 * pad)) % step)
    wav_pad = np.pad(audio_2ch, ((0, 0), (pad, pad + max(0, n_pad) + step)), mode="constant")

    win = torch.hann_window(n_fft, periodic=True, dtype=torch.float32, device=device)
    out_sum = np.zeros_like(wav_pad, dtype=np.float32)
    weight_sum = np.zeros(wav_pad.shape[1], dtype=np.float32)
    chunk_win = np.maximum(np.hanning(chunk_size).astype(np.float32), 1e-4)

    positions = list(range(0, wav_pad.shape[1] - chunk_size + 1, step))
    with torch.no_grad():
        for b0 in range(0, len(positions), batch_size):
            b_pos = positions[b0:b0 + batch_size]
            segs = np.stack([wav_pad[:, p:p + chunk_size] for p in b_pos], axis=0)
            B = len(b_pos)
            seg_t = torch.from_numpy(segs).reshape(B * 2, chunk_size).to(device=device, dtype=torch.float32)
            spec = torch.stft(seg_t, n_fft=n_fft, hop_length=hop, window=win, center=True, return_complex=True)
            spec_T = spec.shape[2]
            spec_r = torch.view_as_real(spec[:, :dim_f, :dim_t]).reshape(B, 2, dim_f, dim_t, 2)
            inp = spec_r.permute(0, 1, 4, 2, 3).reshape(B, 4, dim_f, dim_t)
            if device.type == "cuda":
                preds = model(inp.half()).float()
            else:
                preds = model.float()(inp)
            pred_r = preds.reshape(B, 2, 2, dim_f, dim_t).permute(0, 1, 3, 4, 2).contiguous()
            pred_c = torch.view_as_complex(pred_r).reshape(B * 2, dim_f, dim_t)
            full_c = torch.zeros((B * 2, n_fft // 2 + 1, spec_T), dtype=torch.complex64, device=device)
            full_c[:, :dim_f, :dim_t] = pred_c
            wav_segs = torch.istft(full_c, n_fft=n_fft, hop_length=hop, window=win, center=True, length=chunk_size)
            wav_np = wav_segs.reshape(B, 2, chunk_size).cpu().numpy()
            for idx_b, pos in enumerate(b_pos):
                out_sum[:, pos:pos + chunk_size] += wav_np[idx_b] * chunk_win[None, :]
                weight_sum[pos:pos + chunk_size] += chunk_win

    del model
    if device.type == "cuda":
        torch.cuda.empty_cache()

    primary = (out_sum / np.maximum(weight_sum[None, :], 1e-6))[:, pad:pad + n_samples] * compensate
    secondary = audio_2ch - primary
    return primary.astype(np.float32), secondary.astype(np.float32)


def suppress_break_vocal_bleed(inst_2ch, voc_2ch, sr=44100):
    """Suppress faint vocal whispers in quiet accompaniment drum-breaks (<0.5s on GPU) without dulling full music."""
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    n_samples = min(inst_2ch.shape[1], voc_2ch.shape[1])
    inst = inst_2ch[:, :n_samples]
    voc = voc_2ch[:, :n_samples]

    hop = 512
    n_fft = 2048
    win = torch.hann_window(n_fft, periodic=True, dtype=torch.float32, device=device)
    with torch.no_grad():
        t_inst = torch.from_numpy(inst).to(device)
        t_voc = torch.from_numpy(voc).to(device)
        S_i = torch.stft(t_inst, n_fft=n_fft, hop_length=hop, window=win, center=True, return_complex=True)
        S_v = torch.stft(t_voc, n_fft=n_fft, hop_length=hop, window=win, center=True, return_complex=True)

        mag_i = S_i.abs().mean(dim=0)
        mag_v = S_v.abs().mean(dim=0)
        freqs = torch.linspace(0, sr / 2, mag_i.shape[0], device=device)
        v_band = ((freqs >= 180) & (freqs <= 7500)).float()[:, None]

        e_i = (mag_i[4:300] ** 2).mean(dim=0) + 1e-9
        e_v = (mag_v[4:300] ** 2).mean(dim=0) + 1e-9
        solo_ratio = torch.clamp((torch.log10(e_v / e_i) - 0.15) / 0.85, 0.0, 1.0)

        wiener = (mag_i ** 2) / (mag_i ** 2 + 1.8 * (mag_v ** 2) * solo_ratio[None, :] * v_band + 1e-12)
        wiener = torch.clamp(wiener, 0.06, 1.0)
        S_clean = S_i * wiener[None, :, :]
        out = torch.istft(S_clean, n_fft=n_fft, hop_length=hop, window=win, center=True, length=n_samples).cpu().numpy()

    if device.type == "cuda":
        torch.cuda.empty_cache()
    return out.astype(np.float32)


def loudnorm_mp3(src_wav, dst_mp3, duration_sec, target_i=-14.0):
    # Trim by sample count at the output rate, independent of loudnorm timestamps.
    frames = round(duration_sec * 44100)
    cmd1 = [
        "ffmpeg", "-hide_banner", "-i", str(src_wav),
        "-af", f"loudnorm=I={target_i}:TP=-1.5:LRA=11:print_format=json",
        "-f", "null", "NUL" if os.name == "nt" else "/dev/null",
    ]
    res = subprocess.run(cmd1, capture_output=True, text=True, check=True)
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", res.stderr, re.S)
    if m:
        stats = json.loads(m.group(0))
        af = (
            f"loudnorm=I={target_i}:TP=-1.5:LRA=11:"
            f"measured_I={stats['input_i']}:measured_LRA={stats['input_lra']}:"
            f"measured_TP={stats['input_tp']}:measured_thresh={stats['input_thresh']}:"
            f"offset={stats['target_offset']}:linear=true,aresample=44100,asetpts=N/SR/TB,apad=whole_len={frames},atrim=end_sample={frames}"
        )
    else:
        af = f"loudnorm=I={target_i}:TP=-1.5:LRA=11,aresample=44100,asetpts=N/SR/TB,apad=whole_len={frames},atrim=end_sample={frames}"

    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
         "-i", str(src_wav), "-af", af, "-ar", "44100",
         "-c:a", "libmp3lame", "-b:a", "256k", str(dst_mp3)],
        check=True,
    )



def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--reference',type=Path,default=cover.REFERENCE)
    parser.add_argument('--cache',action='store_true')
    parser.add_argument('--semitones',type=int,default=0)
    args=parser.parse_args()
    source=args.source.resolve(strict=True)
    output=args.output.resolve()
    cover.REFERENCE=args.reference.resolve(strict=True)
    if not -12 <= args.semitones <= 12:
        parser.error('semitones must be between -12 and 12')
    refs={cover.REFERENCE,*(cover.reference(k) for k in ('speech','color','a','high'))}
    if output in refs or output==source or output.suffix.lower()!='.mp3':
        parser.error('Choose a separate output MP3')
    for ref in refs:
        info=sf.info(ref)
        if info.channels!=1 or info.samplerate!=44100 or info.frames<44100:
            parser.error('Reference files must be mono 44100 Hz WAVs with at least one second of audio')
    for file in (AUDIOCPP_CLI,ROFORMER_GGUF,KARA2_TS,FOXJOY_TS,SEED_CHECKPOINT,SEED_PRESET,SEED_ROOT/'inference.py'):
        if not file.is_file():parser.error(f'Missing local dependency: {file.name}')
    output.parent.mkdir(parents=True,exist_ok=True)
    sys.modules['cover_rvc_v4']=sys.modules[__name__]
    from dafiyu_render_1219 import render
    with conversion_lock():
        if args.cache and output.is_file() and output.stat().st_size>1024:return
        with TemporaryDirectory(prefix='dafiyu-cover-') as temp:
            render(source, output, args.semitones, Path(temp))

if __name__=='__main__':main()
