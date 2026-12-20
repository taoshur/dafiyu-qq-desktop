"""Keep short sung note changes and the clarity of the following vowel."""

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import butter, sosfiltfilt


PITCH_HOP = .01


def falling_notes(f0):
    """Return landings with an audible upper note and a stable lower vowel."""
    if len(f0) < 13:
        return np.empty(0, dtype=int)
    pitch = 12 * np.log2(np.maximum(f0, 1))
    frames = np.lib.stride_tricks.sliding_window_view(pitch, 13)
    before, after = frames[:, :8], frames[:, 8:]
    lower = np.median(after, axis=1)
    higher = (before - lower[:, None] >= 1.5) & (before - lower[:, None] <= 9)
    plausible = (after.min(axis=1) >= 12 * np.log2(65)) & (np.ptp(after, axis=1) < 0.75)
    plausible &= (higher.sum(axis=1) >= 3) & higher[:, -4:].any(axis=1)
    candidates = np.flatnonzero(plausible) + 8
    return candidates[np.r_[True, np.diff(candidates) > 11]] if len(candidates) else candidates


def shape_condition(f0, landings):
    conditioned = f0.copy()
    for landing in landings:
        lower = np.median(f0[landing:landing + 5])
        # An unsupported fraction of the surrounding notes is an octave tracking error.
        for index in range(landing - 4, landing):
            neighbours = f0[index - 2:index + 3]
            higher = neighbours[neighbours > lower * 0.94]
            if (len(higher) >= 3 and 0 < f0[index] < lower * .75
                    and abs(12 * np.log2(2 * f0[index] / np.median(higher))) < 1.4):
                conditioned[index] *= 2
        # Start the descent one frame earlier when the guide contains continuous tone.
        # Leave consonants and spaces in place.
        index = landing - 1
        if conditioned[index] > lower * 1.04:
            conditioned[index] = np.sqrt(conditioned[index] * lower)
    return conditioned


def octave_errors(expected, converted, landings):
    count = min(len(expected), len(converted))
    expected, converted = expected[:count], converted[:count]
    distance = np.abs(12 * np.log2(np.maximum(converted, 1) / np.maximum(expected, 1)))
    wrong = (expected >= 140) & (converted >= 65) & (np.abs(distance - 12) <= 1.8)
    nearby = np.zeros(count, dtype=bool)
    for landing in landings:
        nearby[max(0, landing - 9):landing + 5] = True
    edges = np.flatnonzero(np.diff(np.r_[False, wrong & nearby, False]))
    return [(start, end) for start, end in edges.reshape(-1, 2) if end - start >= 3]


def repair_octaves(voice, expected, landings, predict, rate):
    if not len(landings):
        return voice
    errors = octave_errors(expected, predict(voice), landings)
    if not errors:
        return voice
    try:
        from parselmouth import Sound
        from parselmouth.praat import call
    except ImportError:
        print("Local vocal octave repair requires praat-parselmouth", flush=True)
        return voice

    result = voice.copy()
    hop = round(rate * PITCH_HOP)
    for start, end in errors:
        context = max(0, start - 17)
        stop = min(len(voice), (end + 17) * hop)
        clip = result[context * hop:stop]
        analysis = call(Sound(clip, rate), "To Manipulation", .005, 65, 1100)
        tier = call(analysis, "Extract pitch tier")
        points = np.arange(max(0, start - 2), min(end + 2, len(expected)))
        voiced = points[expected[points] >= 65]
        pitch = 2 ** np.interp(points, voiced, np.log2(expected[voiced]))
        times = (points - context) * PITCH_HOP
        call(tier, "Remove points between", times[0] - .0025, times[-1] + .0025)
        for time, hz in zip(times, pitch):
            call(tier, "Add point", float(time), float(hz))
        call([tier, analysis], "Replace pitch tier")
        rebuilt = call(analysis, "Get resynthesis (overlap-add)").values[0]
        first = max(0, start - context - 4) * hop
        last = min(len(clip), (end - context + 4) * hop)
        indices = np.arange(last - first)
        weight = np.clip(np.minimum(indices, indices[::-1]) / (1.5 * hop), 0, 1)
        weight = .5 - .5 * np.cos(np.pi * weight)
        candidate = clip.copy()
        candidate[first:last] += weight * (rebuilt[first:last] - clip[first:last])
        target = expected[start:end]
        pitch = predict(candidate)[start - context:end - context]
        if len(pitch) != len(target):
            continue
        distance = np.abs(12 * np.log2(np.maximum(pitch, 1) / target))
        if np.count_nonzero(distance <= 3) >= .75 * len(target):
            result[context * hop + first:context * hop + last] = candidate[first:last]
            print(f"Restored vocal octave at {start * PITCH_HOP:.2f}s", flush=True)
    return result


def band_power(audio, sos, hop):
    filtered = sosfiltfilt(sos, audio)
    padded = np.pad(filtered, (0, -len(filtered) % hop))
    power = np.mean(padded.reshape(-1, hop) ** 2, axis=1)
    return filtered, gaussian_filter1d(power, 1.6)


def restore_clarity(source, voice, rate, landings):
    """Recover some vowel presence where the conversion loses it after a drop."""
    count = min(len(source), len(voice))
    hop = round(rate * PITCH_HOP)
    if not len(landings) or count < 6 * hop:
        return voice
    source, voice_part = source[:count], voice[:count]
    presence = butter(2, [1450, 4500], btype="bandpass", output="sos", fs=rate)
    body = butter(2, [250, 1450], btype="bandpass", output="sos", fs=rate)
    _, source_high = band_power(source, presence, hop)
    voice_band, voice_high = band_power(voice_part, presence, hop)
    _, source_low = band_power(source, body, hop)
    _, voice_low = band_power(voice_part, body, hop)
    frames = np.arange(len(source_high))
    gain_db = np.zeros_like(source_high)
    source_floor = max(np.percentile(source_low, 85) * .03, 1e-7)
    voice_floor = max(np.percentile(voice_low, 85) * .03, 1e-7)
    deficit_db = 10 * np.log10(
        (source_high + 1e-8) * (voice_low + 1e-8) / ((source_low + 1e-8) * (voice_high + 1e-8))
    )
    for landing in landings:
        indices = frames[landing:min(landing + 15, len(frames))]
        if not len(indices):
            continue
        active = (source_low[indices] >= source_floor) & (voice_low[indices] >= voice_floor)
        tail = np.clip((landing + 15 - indices) / 7, 0, 1)
        gain_db[indices] = np.maximum(
            gain_db[indices], active * tail * np.clip((deficit_db[indices] - 4) * .7, 0, 5.5)
        )
    gain_db = gaussian_filter1d(gain_db, 1.8)
    result = voice.copy()
    # Add only the converted vocal's own presence band.
    for start in range(0, count, 262144):
        end = min(start + 262144, count)
        gain = np.interp(np.arange(start, end) / hop - .5, frames, gain_db)
        result[start:end] += voice_band[start:end] * (10 ** (gain / 20) - 1)
    return result

def remove_isolated_pitch_spikes(f0):
    """Repair a single displaced frame only when all four neighbours agree."""
    result = np.array(f0, copy=True)
    if len(result) < 5:
        return result
    context = np.lib.stride_tricks.sliding_window_view(result, 5)
    sides = context[:, [0, 1, 3, 4]]
    centre = context[:, 2]
    notes = np.log2(np.maximum(sides, 1.0)) * 12
    typical = np.median(notes, axis=1)
    stable = (sides.min(axis=1) > 1) & (np.ptp(notes, axis=1) < .45)
    distance = abs(12 * np.log2(np.maximum(centre, 1.0)) - typical)
    mask = stable & (centre > 1) & (distance > .69)
    result[2:-2][mask] = np.exp2(typical[mask] / 12)
    return result
