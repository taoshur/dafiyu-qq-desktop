"""Shared paths, process lock, atomic MP3 publication and vocal dynamics."""
from contextlib import contextmanager
import msvcrt,os,shutil,subprocess,time
from pathlib import Path
from tempfile import NamedTemporaryFile
import numpy as np
import soundfile as sf
from scipy.ndimage import gaussian_filter1d

ROOT=Path(__file__).resolve().parent
BRIDGE=Path(os.environ.get('DAFIYU_BRIDGE',Path.home()/'qq-bridge'))
SEED=Path(os.environ.get('DAFIYU_SEED_DIR',ROOT/'Seed-VC'))
MODELS=Path(os.environ.get('DAFIYU_MODELS',ROOT/'models'))
CHECKPOINT=MODELS/'seed-svc.pth'
PRESET=MODELS/'seed-svc.yaml'
REFERENCE=Path(os.environ.get('DAFIYU_REFERENCE',ROOT/'voice.wav'))
def reference(kind):
    candidate=REFERENCE.with_name(f'{REFERENCE.stem}-{kind}.wav')
    return candidate if candidate.is_file() else REFERENCE

def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


@contextmanager
def conversion_lock():
    with (ROOT / "conversion.lock").open("a+b") as lock:
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                time.sleep(1)
        try:
            yield
        finally:
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def publish(ready, output):
    with NamedTemporaryFile(prefix=".dafiyu-", suffix=".tmp", dir=output.parent, delete=False) as target:
        staged = Path(target.name)
    try:
        shutil.copyfile(ready, staged)
        staged.replace(output)
    finally:
        staged.unlink(missing_ok=True)


def vocal_levels(audio, hop):
    if audio.ndim == 2:
        audio = audio.mean(axis=1)
    padded = np.pad(audio, (0, (-len(audio)) % hop))
    power = np.mean(padded.reshape(-1, hop) ** 2, axis=1)
    return 10 * np.log10(np.maximum(gaussian_filter1d(power, sigma=2), 1e-9))


def preserve_vocal_dynamics(source, converted, output):
    original, rate = sf.read(source, dtype="float32")
    voice, voice_rate = sf.read(converted, dtype="float32")
    if rate != voice_rate:
        raise ValueError("Source and converted vocals must have the same sample rate")
    if not len(original) or not len(voice):
        raise ValueError("Source and converted vocals must contain audio")

    hop = round(rate * 0.02)
    original_db = vocal_levels(original, hop)
    voice_db = vocal_levels(voice, hop)
    count = min(len(original_db), len(voice_db))
    original_db, voice_db = original_db[:count], voice_db[:count]
    active = (original_db > np.percentile(original_db, 90) - 28) & (
        voice_db > np.percentile(voice_db, 90) - 32
    )

    # Follow the phrasing envelopes gradually while leaving the output's timbre and pitch intact.
    if np.any(active):
        difference = original_db - voice_db
        gain_db = np.clip(0.8 * (difference - np.median(difference[active])), -7, 5)
        gain_db = np.where(active, gain_db, np.minimum(gain_db, 0))
        gain_db = gaussian_filter1d(gain_db, sigma=2.5)
        centers = (np.arange(count) + 0.5) * hop
        for start in range(0, len(voice), 262144):
            end = min(start + 262144, len(voice))
            gain = np.interp(np.arange(start, end), centers, gain_db)
            voice[start:end] *= 10 ** (gain / 20)

    peak = np.max(np.abs(voice))
    if peak > 0.95:
        voice *= 0.95 / peak
    sf.write(output, voice, rate, subtype="FLOAT")
