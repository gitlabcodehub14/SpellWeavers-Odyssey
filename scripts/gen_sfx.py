import os
import wave
import struct
import math
import numpy as np

SR = 24000
OUT_DIR = "assets/audio"
os.makedirs(OUT_DIR, exist_ok=True)


def save_wav(filename: str, samples: np.ndarray):
    peak = np.max(np.abs(samples))
    if peak > 0.92:
        samples = samples * (0.92 / peak)
    pcm = np.clip(samples * 32767.0, -32767, 32767).astype(np.int16)
    path = os.path.join(OUT_DIR, filename)
    with wave.open(path, "w") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())
    print(f"Wrote {path} ({len(samples)/SR:.2f}s)")


def env_ad(t, a, d):
    out = np.zeros_like(t)
    mask_a = t < a
    out[mask_a] = t[mask_a] / max(a, 1e-6)
    mask_d = ~mask_a
    out[mask_d] = np.exp(-(t[mask_d] - a) / max(d, 1e-6))
    return out


def sine_sweep(dur, f0, f1, amp=0.5):
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    phase = 2 * np.pi * (f0 * t + 0.5 * (f1 - f0) * (t ** 2) / max(dur, 1e-6))
    return amp * np.sin(phase), t


def chord(dur, freqs, amp=0.35, attack=0.01, decay=0.25, harmonics=True):
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    sig = np.zeros_like(t)
    for f in freqs:
        sig += np.sin(2 * np.pi * f * t)
        if harmonics:
            sig += 0.35 * np.sin(2 * np.pi * f * 2 * t)
            sig += 0.15 * np.sin(2 * np.pi * f * 3 * t)
    sig /= max(len(freqs), 1)
    return sig * env_ad(t, attack, decay) * amp


def filtered_noise(dur, cutoff_hz=1200, amp=0.3):
    n = int(SR * dur)
    rng = np.random.default_rng(42)
    noise = rng.normal(0, 1, n)
    alpha = min(1.0, (2 * np.pi * cutoff_hz / SR) / (1 + 2 * np.pi * cutoff_hz / SR))
    out = np.zeros(n)
    y = 0.0
    for i in range(n):
        y += alpha * (noise[i] - y)
        out[i] = y
    return out * amp, np.linspace(0, dur, n, endpoint=False)


# 1. UI Click (crisp wooden chime tap)
t = np.linspace(0, 0.09, int(SR * 0.09), endpoint=False)
s = (np.sin(2 * np.pi * 880 * t) + 0.4 * np.sin(2 * np.pi * 1760 * t)) * env_ad(t, 0.004, 0.025) * 0.45
save_wav("ui_click.wav", s)

# 2. Jump (light magical hop)
s, t = sine_sweep(0.18, 260, 560, 0.4)
s *= env_ad(t, 0.01, 0.08)
save_wav("jump.wav", s)

# 3. Card Draw (parchment swoosh + soft shimmer)
n_sig, t = filtered_noise(0.18, 2200, 0.45)
shimmer = np.sin(2 * np.pi * (900 + 600 * t / 0.18) * t) * 0.2
s = (n_sig + shimmer) * env_ad(t, 0.02, 0.07)
save_wav("card_draw.wav", s)

# 4. Card Play (arcane chime + magical whoosh)
s1, t = sine_sweep(0.28, 440, 1080, 0.4)
n_sig, _ = filtered_noise(0.28, 1800, 0.25)
s = (s1 + n_sig) * env_ad(t, 0.015, 0.12)
save_wav("card_play.wav", s)

# 5. Spell Ember (crackling fire whoosh + warm boom)
dur = 0.65
n_fire, t = filtered_noise(dur, 1100, 0.6)
boom, _ = sine_sweep(dur, 160, 55, 0.55)
crackle = np.sin(2 * np.pi * 320 * t + 6 * np.sin(2 * np.pi * 42 * t)) * 0.25
s = (n_fire * env_ad(t, 0.04, 0.25) + boom * env_ad(t, 0.02, 0.22) + crackle * env_ad(t, 0.03, 0.18))
save_wav("spell_ember.wav", s)

# 6. Spell Frost (crystalline chimes + icy shimmer)
dur = 0.65
t = np.linspace(0, dur, int(SR * dur), endpoint=False)
chime = (
    np.sin(2 * np.pi * 1318 * t) * env_ad(t, 0.005, 0.22)
    + np.sin(2 * np.pi * 1975 * t) * env_ad(t, 0.01, 0.18)
    + np.sin(2 * np.pi * 2637 * t) * env_ad(t, 0.02, 0.15)
) * 0.28
ice_n, _ = filtered_noise(dur, 3500, 0.35)
s = chime + ice_n * env_ad(t, 0.01, 0.2)
save_wav("spell_frost.wav", s)

# 7. Spell Tempest (electric crackle + thunder zap)
dur = 0.6
t = np.linspace(0, dur, int(SR * dur), endpoint=False)
zap = np.sign(np.sin(2 * np.pi * (480 - 300 * t / dur) * t + 8 * np.sin(2 * np.pi * 95 * t))) * 0.28
thunder, _ = filtered_noise(dur, 600, 0.6)
s = zap * env_ad(t, 0.005, 0.16) + thunder * env_ad(t, 0.02, 0.24)
save_wav("spell_tempest.wav", s)

# 8. Spell Verdant (lush harp arpeggio + breeze)
dur = 0.7
t = np.linspace(0, dur, int(SR * dur), endpoint=False)
s = np.zeros_like(t)
notes = [523.25, 659.25, 783.99, 1046.5]
for i, f in enumerate(notes):
    start = int(i * 0.07 * SR)
    sub_t = np.linspace(0, dur - i * 0.07, len(t) - start, endpoint=False)
    s[start:] += (np.sin(2 * np.pi * f * sub_t) + 0.3 * np.sin(2 * np.pi * 2 * f * sub_t)) * env_ad(sub_t, 0.01, 0.24) * 0.25
save_wav("spell_verdant.wav", s)

# 9. Shield Ward (resonant arcane barrier hum)
dur = 0.65
s = chord(dur, [392.0, 587.33, 783.99, 1174.66], amp=0.5, attack=0.04, decay=0.3)
save_wav("shield_ward.wav", s)

# 10. Hit Impact (punchy magic thump)
dur = 0.32
boom, t = sine_sweep(dur, 180, 48, 0.65)
n_hit, _ = filtered_noise(dur, 900, 0.4)
s = (boom + n_hit) * env_ad(t, 0.005, 0.1)
save_wav("hit_impact.wav", s)

# 11. Portal Travel (swirling astral vortex)
dur = 1.0
t = np.linspace(0, dur, int(SR * dur), endpoint=False)
swirl = np.sin(2 * np.pi * (240 + 480 * t) * t + 4 * np.sin(2 * np.pi * 9 * t)) * 0.35
pad = chord(dur, [261.63, 392.0, 523.25, 659.25], amp=0.35, attack=0.15, decay=0.4)
s = swirl * env_ad(t, 0.1, 0.45) + pad
save_wav("portal.wav", s)

# 12. Shard Pickup (sparkling twin chime)
dur = 0.45
t = np.linspace(0, dur, int(SR * dur), endpoint=False)
s = np.zeros_like(t)
for i, f in enumerate([880.0, 1318.5, 1760.0]):
    st = int(i * 0.06 * SR)
    sub_t = np.linspace(0, dur - i * 0.06, len(t) - st, endpoint=False)
    s[st:] += np.sin(2 * np.pi * f * sub_t) * env_ad(sub_t, 0.005, 0.14) * 0.3
save_wav("shard_pickup.wav", s)

# 13. Level Up / Quest Complete (triumphant fantasy fanfare)
dur = 1.25
t = np.linspace(0, dur, int(SR * dur), endpoint=False)
s = np.zeros_like(t)
fanfare = [(523.25, 0.0), (659.25, 0.12), (783.99, 0.24), (1046.5, 0.38)]
for f, offset in fanfare:
    st = int(offset * SR)
    sub_t = np.linspace(0, dur - offset, len(t) - st, endpoint=False)
    s[st:] += (
        np.sin(2 * np.pi * f * sub_t)
        + 0.4 * np.sin(2 * np.pi * 2 * f * sub_t)
        + 0.15 * np.sin(2 * np.pi * 3 * f * sub_t)
    ) * env_ad(sub_t, 0.015, 0.38) * 0.26
save_wav("level_up.wav", s)

# Quest Complete (bright harmonic resolution)
dur = 0.95
t = np.linspace(0, dur, int(SR * dur), endpoint=False)
s = np.zeros_like(t)
for f, offset in [(587.33, 0.0), (739.99, 0.11), (880.0, 0.22), (1174.66, 0.34)]:
    st = int(offset * SR)
    sub_t = np.linspace(0, dur - offset, len(t) - st, endpoint=False)
    s[st:] += (np.sin(2 * np.pi * f * sub_t) + 0.3 * np.sin(2 * np.pi * 2 * f * sub_t)) * env_ad(sub_t, 0.01, 0.3) * 0.28
save_wav("quest_complete.wav", s)
