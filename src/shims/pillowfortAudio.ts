export interface AudioOptions {
  bgmVolume?: number;
  sfxVolume?: number;
  muteStorageKey?: string;
}

export interface PlayBgmOptions {
  loop?: boolean;
  fadeMs?: number;
}

export interface GameAudioController {
  readonly context: AudioContext | null;
  load(manifest: Record<string, string>): Promise<void>;
  unlock(): void;
  playBgm(key: string, options?: PlayBgmOptions): void;
  playSfx(key: string): void;
  toggleMute(): boolean;
  isMuted(): boolean;
}

export function createAudio(options: AudioOptions = {}): GameAudioController {
  const bgmVolume = options.bgmVolume ?? 0.45;
  const sfxVolume = options.sfxVolume ?? 0.7;
  const muteKey = options.muteStorageKey ?? 'game_audio_muted';

  let muted = false;
  try {
    muted = window.localStorage.getItem(muteKey) === '1';
  } catch {
    muted = false;
  }

  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let bgmGain: GainNode | null = null;
  let sfxGain: GainNode | null = null;
  let activeBgmSource: AudioBufferSourceNode | null = null;
  let activeBgmKey: string | null = null;

  const rawArrayBuffers = new Map<string, ArrayBuffer>();
  const decodedBuffers = new Map<string, AudioBuffer>();

  function ensureContext(): AudioContext | null {
    if (ctx) return ctx;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      ctx = new AudioCtx();
      masterGain = ctx.createGain();
      masterGain.gain.value = muted ? 0 : 1;
      masterGain.connect(ctx.destination);

      bgmGain = ctx.createGain();
      bgmGain.gain.value = bgmVolume;
      bgmGain.connect(masterGain);

      sfxGain = ctx.createGain();
      sfxGain.gain.value = sfxVolume;
      sfxGain.connect(masterGain);
    } catch {
      return null;
    }
    return ctx;
  }

  async function decodeAllPending(): Promise<void> {
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    const entries = Array.from(rawArrayBuffers.entries());
    await Promise.all(
      entries.map(async ([key, arr]) => {
        if (decodedBuffers.has(key)) return;
        try {
          const decoded = await audioCtx.decodeAudioData(arr.slice(0));
          decodedBuffers.set(key, decoded);
        } catch {
          // Ignore individual decode errors so gameplay still proceeds.
        }
      })
    );
  }

  function startBgmNode(key: string, loop: boolean, fadeMs: number): void {
    const audioCtx = ensureContext();
    const buffer = decodedBuffers.get(key);
    if (!audioCtx || !bgmGain || !buffer) return;

    const now = audioCtx.currentTime;
    const fadeSec = Math.max(0, fadeMs) / 1000;

    if (activeBgmSource) {
      const prev = activeBgmSource;
      activeBgmSource = null;
      try {
        prev.stop(now + Math.min(0.05, fadeSec));
      } catch {
        // Already stopped
      }
    }

    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.loop = loop;
    src.connect(bgmGain);

    bgmGain.gain.cancelScheduledValues(now);
    if (fadeSec > 0) {
      bgmGain.gain.setValueAtTime(0.0001, now);
      bgmGain.gain.linearRampToValueAtTime(bgmVolume, now + fadeSec);
    } else {
      bgmGain.gain.setValueAtTime(bgmVolume, now);
    }

    src.start(now);
    activeBgmSource = src;
    activeBgmKey = key;
  }

  return {
    get context() {
      return ctx;
    },

    async load(manifest: Record<string, string>): Promise<void> {
      const entries = Object.entries(manifest);
      await Promise.all(
        entries.map(async ([key, url]) => {
          try {
            const resp = await fetch(url);
            if (!resp.ok) return;
            const buf = await resp.arrayBuffer();
            rawArrayBuffers.set(key, buf);
          } catch {
            // Skip missing audio assets gracefully.
          }
        })
      );
      if (ctx) {
        await decodeAllPending();
      }
    },

    unlock(): void {
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      void decodeAllPending().then(() => {
        if (activeBgmKey && !activeBgmSource) {
          startBgmNode(activeBgmKey, true, 300);
        }
      });
    },

    playBgm(key: string, playOptions: PlayBgmOptions = {}): void {
      const loop = playOptions.loop ?? true;
      const fadeMs = playOptions.fadeMs ?? 300;
      activeBgmKey = key;
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      if (!decodedBuffers.has(key)) {
        void decodeAllPending().then(() => {
          if (activeBgmKey === key) startBgmNode(key, loop, fadeMs);
        });
        return;
      }
      startBgmNode(key, loop, fadeMs);
    },

    playSfx(key: string): void {
      if (muted) return;
      const audioCtx = ensureContext();
      if (!audioCtx || !sfxGain) return;
      const buffer = decodedBuffers.get(key);
      if (!buffer) return;
      try {
        const src = audioCtx.createBufferSource();
        src.buffer = buffer;
        src.connect(sfxGain);
        src.start(audioCtx.currentTime);
      } catch {
        // Ignore playback errors
      }
    },

    toggleMute(): boolean {
      muted = !muted;
      try {
        window.localStorage.setItem(muteKey, muted ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      if (masterGain && ctx) {
        masterGain.gain.setValueAtTime(muted ? 0 : 1, ctx.currentTime);
      }
      return muted;
    },

    isMuted(): boolean {
      return muted;
    },
  };
}
