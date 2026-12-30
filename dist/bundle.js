// src/main.ts
import * as THREE4 from "three";

// ../opt/pillowfort/web-kit/platform.ts
var HOST_STORAGE_TIMEOUT_MS = 2e3;
var timedOutStorages = /* @__PURE__ */ new WeakSet();
function getPillowfort() {
  return globalThis.pillowfort;
}
function callHostStorage(storage, fn) {
  if (timedOutStorages.has(storage)) {
    return Promise.reject(new Error("Host storage timed out"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      timedOutStorages.add(storage);
      console.warn(
        "[web-kit] host storage timed out; falling back to localStorage for this session."
      );
      reject(new Error("Host storage timed out"));
    }, HOST_STORAGE_TIMEOUT_MS);
    Promise.resolve().then(fn).then(
      (value) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(value);
        }
      },
      (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}
function readLocalStorage(key, defaultValue) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw === null || raw === void 0) return defaultValue;
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}
function writeLocalStorage(key, value) {
  try {
    if (value === void 0) {
      globalThis.localStorage?.removeItem(key);
      return;
    }
    const serialized = JSON.stringify(value);
    if (serialized !== void 0) {
      globalThis.localStorage?.setItem(key, serialized);
    }
  } catch {
  }
}
async function loadState(key, defaultValue) {
  const storage = getPillowfort()?.storage;
  if (storage?.get) {
    try {
      const value = await callHostStorage(
        storage,
        () => storage.get(key, defaultValue)
      );
      return value === null || value === void 0 ? defaultValue : value;
    } catch {
    }
  }
  return readLocalStorage(key, defaultValue);
}
async function saveState(key, value) {
  const storage = getPillowfort()?.storage;
  if (storage?.set) {
    try {
      return await callHostStorage(storage, () => storage.set(key, value));
    } catch {
    }
  }
  writeLocalStorage(key, value);
  return value;
}
async function deleteState(key) {
  const storage = getPillowfort()?.storage;
  if (storage?.delete) {
    try {
      await callHostStorage(storage, () => storage.delete(key));
      return;
    } catch {
    }
  }
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
  }
}
function mirrorAutoSaveToLocalStorage(data, options) {
  if (data === void 0 || data === null) return;
  if (options.key) {
    writeLocalStorage(options.key, data);
  } else if (typeof data === "object" && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data)) {
      if (v !== void 0) writeLocalStorage(k, v);
    }
  }
}
async function persistAutoSaveResult(data, options) {
  if (data === void 0 || data === null) return;
  if (options.key) {
    await saveState(options.key, data);
  } else if (typeof data === "object" && !Array.isArray(data)) {
    await Promise.all(
      Object.entries(data).filter(([, v]) => v !== void 0).map(([k, v]) => saveState(k, v))
    );
  }
}
function registerAutoSave(callback, options = {}) {
  const storage = getPillowfort()?.storage;
  if (storage?.onAutoSave && !timedOutStorages.has(storage)) {
    return storage.onAutoSave(async (reason) => {
      const data = await callback(reason);
      if (timedOutStorages.has(storage)) {
        await persistAutoSaveResult(data, options);
        return void 0;
      }
      mirrorAutoSaveToLocalStorage(data, options);
      return data;
    }, options);
  }
  let disposed = false;
  const run = async (reason) => {
    if (disposed) return;
    try {
      const data = await callback(reason);
      await persistAutoSaveResult(data, options);
    } catch (error) {
      console.error("[web-kit] auto-save:", error);
    }
  };
  const abort = new AbortController();
  const listenerOpts = { signal: abort.signal };
  const doc = globalThis.document;
  const win = globalThis.window;
  doc?.addEventListener(
    "visibilitychange",
    () => {
      if (doc?.visibilityState === "hidden") void run("visibilitychange");
    },
    listenerOpts
  );
  win?.addEventListener("pagehide", () => void run("pagehide"), listenerOpts);
  const rawInterval = options.intervalMs ?? 1e4;
  let timer = null;
  if (Number.isFinite(rawInterval) && rawInterval > 0) {
    const clampedMs = Math.max(1e3, rawInterval);
    timer = setInterval(() => void run("interval"), clampedMs);
  }
  return () => {
    disposed = true;
    abort.abort();
    if (timer !== null) clearInterval(timer);
  };
}
function setTouchControls(controls) {
  try {
    globalThis.pillowfort?.gamepad?.setControls(controls);
  } catch {
  }
}

// ../opt/pillowfort/web-kit/audio.ts
function clamp01(v) {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
async function readSavedMute(key) {
  const val = await loadState(key, null);
  return typeof val === "boolean" ? val : null;
}
function writeSavedMute(key, muted) {
  void saveState(key, muted);
}
function createAudio(options = {}) {
  let bgmVolume = clamp01(options.bgmVolume ?? 0.5);
  let sfxVolume = clamp01(options.sfxVolume ?? 0.8);
  let muted = Boolean(options.muted ?? false);
  const muteStorageKey = options.muteStorageKey;
  const defaultSfxMinGapMs = Math.max(0, options.defaultSfxMinGapMs ?? 40);
  const now = options.now ?? (() => performance.now());
  let ctx = null;
  let masterGain = null;
  let bgmGain = null;
  let sfxGain = null;
  let disposed = false;
  let muteExplicitlySet = false;
  const rawBytes = /* @__PURE__ */ new Map();
  const decoded = /* @__PURE__ */ new Map();
  const pendingLoads = /* @__PURE__ */ new Map();
  const registeredKeys = /* @__PURE__ */ new Set();
  const pendingDecodes = /* @__PURE__ */ new Map();
  const lastSfxAt = /* @__PURE__ */ new Map();
  let currentBgm = null;
  let pendingBgm = null;
  let loadingBgmKey = null;
  let bgmGeneration = 0;
  if (muteStorageKey) {
    void readSavedMute(muteStorageKey).then((saved) => {
      if (!disposed && !muteExplicitlySet && saved !== null) {
        muted = saved;
        syncGains();
      }
    });
  }
  function syncGains() {
    if (masterGain) masterGain.gain.value = muted ? 0 : 1;
    if (bgmGain) bgmGain.gain.value = bgmVolume;
    if (sfxGain) sfxGain.gain.value = sfxVolume;
  }
  function ensureContext() {
    if (disposed) return null;
    if (ctx) return ctx;
    const ctor = options.createContext ?? (() => {
      const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!AudioCtx) throw new Error("AudioContext unavailable");
      return new AudioCtx();
    });
    try {
      ctx = ctor();
      masterGain = ctx.createGain();
      bgmGain = ctx.createGain();
      sfxGain = ctx.createGain();
      bgmGain.connect(masterGain);
      sfxGain.connect(masterGain);
      masterGain.connect(ctx.destination);
      syncGains();
      return ctx;
    } catch {
      ctx = null;
      return null;
    }
  }
  async function fetchBytes(url) {
    try {
      const res = await fetch(String(url));
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }
  async function resolveBuffer(keyOrUrl) {
    if (disposed) return null;
    const cached = decoded.get(keyOrUrl);
    if (cached) return cached;
    const inflight = pendingDecodes.get(keyOrUrl);
    if (inflight) return inflight;
    const task = (async () => {
      try {
        const pendingLoad = pendingLoads.get(keyOrUrl);
        if (pendingLoad) {
          await pendingLoad;
          if (disposed) return null;
          const afterLoad = decoded.get(keyOrUrl);
          if (afterLoad) return afterLoad;
        }
        const audioCtx = ensureContext();
        if (!audioCtx) return null;
        let bytes = rawBytes.get(keyOrUrl);
        if (!bytes) {
          if (registeredKeys.has(keyOrUrl)) return null;
          const fetched = await fetchBytes(keyOrUrl);
          if (!fetched || disposed) return null;
          bytes = fetched;
        }
        const buf = await audioCtx.decodeAudioData(bytes.slice(0));
        if (disposed) return null;
        rawBytes.delete(keyOrUrl);
        decoded.set(keyOrUrl, buf);
        return buf;
      } catch {
        rawBytes.delete(keyOrUrl);
        return null;
      } finally {
        pendingDecodes.delete(keyOrUrl);
      }
    })();
    pendingDecodes.set(keyOrUrl, task);
    return task;
  }
  function stopBgm(fadeMs = 0) {
    bgmGeneration++;
    pendingBgm = null;
    loadingBgmKey = null;
    if (!currentBgm) return;
    const active = currentBgm;
    currentBgm = null;
    try {
      if (fadeMs > 0 && ctx && active.gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        active.gain.gain.cancelScheduledValues?.(t);
        active.gain.gain.setValueAtTime?.(active.gain.gain.value, t);
        active.gain.gain.linearRampToValueAtTime(0, t + fadeMs / 1e3);
        active.source.stop(t + fadeMs / 1e3);
      } else {
        active.source.stop();
      }
    } catch {
    }
  }
  function startBgmNow(key, opts, gen) {
    loadingBgmKey = key;
    void resolveBuffer(key).then((buffer) => {
      if (gen === bgmGeneration && loadingBgmKey === key) {
        loadingBgmKey = null;
      }
      if (disposed || gen !== bgmGeneration || !buffer || !ctx || !bgmGain) {
        return;
      }
      if (ctx.state === "suspended") {
        pendingBgm = { key, opts };
        return;
      }
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      const targetVol = clamp01(opts.volume ?? 1);
      source.buffer = buffer;
      source.loop = opts.loop ?? true;
      source.connect(gain);
      gain.connect(bgmGain);
      const fadeMs = Math.max(0, opts.fadeMs ?? 0);
      if (fadeMs > 0 && gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        gain.gain.setValueAtTime?.(0, t);
        gain.gain.linearRampToValueAtTime(targetVol, t + fadeMs / 1e3);
      } else {
        gain.gain.value = targetVol;
      }
      source.onended = () => {
        if (currentBgm?.source === source) {
          currentBgm = null;
        }
      };
      source.start();
      currentBgm = { key, source, gain };
    });
  }
  function playBgm(keyOrUrl, opts = {}) {
    if (disposed) return;
    if (currentBgm?.key === keyOrUrl || loadingBgmKey === keyOrUrl) return;
    stopBgm(opts.fadeMs ?? 0);
    const gen = ++bgmGeneration;
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state === "suspended") {
      pendingBgm = { key: keyOrUrl, opts };
      return;
    }
    startBgmNow(keyOrUrl, opts, gen);
  }
  async function unlock() {
    if (disposed) return;
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    if (audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {
        return;
      }
    }
    if (audioCtx.state === "running") {
      abort.abort();
      if (pendingBgm && !disposed) {
        const { key, opts } = pendingBgm;
        pendingBgm = null;
        startBgmNow(key, opts, bgmGeneration);
      }
    }
  }
  const abort = new AbortController();
  const win = globalThis.window;
  if (win?.addEventListener) {
    const onGesture = () => {
      void unlock();
    };
    win.addEventListener("pointerdown", onGesture, { signal: abort.signal });
    win.addEventListener("keydown", onGesture, { signal: abort.signal });
  }
  return {
    get context() {
      return ctx;
    },
    get bgmGain() {
      return bgmGain;
    },
    get sfxGain() {
      return sfxGain;
    },
    unlock,
    async load(tracks) {
      if (disposed) return { loaded: [], failed: Object.keys(tracks) };
      const loaded = [];
      const failed = [];
      await Promise.all(
        Object.entries(tracks).map(([key, url]) => {
          registeredKeys.add(key);
          const task = (async () => {
            const bytes = await fetchBytes(url);
            if (!bytes || disposed) {
              failed.push(key);
              return;
            }
            if (ctx) {
              try {
                const buf = await ctx.decodeAudioData(bytes.slice(0));
                if (disposed) {
                  failed.push(key);
                  return;
                }
                decoded.set(key, buf);
                loaded.push(key);
                return;
              } catch {
                failed.push(key);
                return;
              }
            }
            rawBytes.set(key, bytes);
            loaded.push(key);
          })();
          const tracked = task.finally(() => {
            if (pendingLoads.get(key) === tracked) {
              pendingLoads.delete(key);
            }
          });
          pendingLoads.set(key, tracked);
          return tracked;
        })
      );
      return { loaded, failed };
    },
    playBgm,
    stopBgm,
    playSfx(keyOrUrl, opts = {}) {
      if (disposed || muted) return;
      const audioCtx = ensureContext();
      if (!audioCtx || audioCtx.state === "suspended" || !sfxGain) return;
      const minGap = opts.minGapMs ?? defaultSfxMinGapMs;
      const t = now();
      const prev = lastSfxAt.get(keyOrUrl);
      if (minGap > 0 && prev !== void 0 && t - prev < minGap) return;
      lastSfxAt.set(keyOrUrl, t);
      void resolveBuffer(keyOrUrl).then((buffer) => {
        if (disposed || muted || !buffer || !ctx || !sfxGain) return;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        const baseRate = opts.rate ?? 1;
        const jitter = opts.jitter ?? 0;
        if (source.playbackRate) {
          source.playbackRate.value = jitter > 0 ? Math.max(0.25, baseRate + (Math.random() * 2 - 1) * jitter) : baseRate;
        }
        gain.gain.value = clamp01(opts.volume ?? 1);
        source.connect(gain);
        gain.connect(sfxGain);
        source.start();
      });
    },
    setMuted(next) {
      muteExplicitlySet = true;
      muted = Boolean(next);
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
    },
    toggleMute() {
      muteExplicitlySet = true;
      muted = !muted;
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
      return muted;
    },
    isMuted: () => muted,
    setBgmVolume(volume) {
      bgmVolume = clamp01(volume);
      syncGains();
    },
    setSfxVolume(volume) {
      sfxVolume = clamp01(volume);
      syncGains();
    },
    dispose() {
      disposed = true;
      stopBgm();
      abort.abort();
      const toClose = ctx;
      ctx = null;
      masterGain = null;
      bgmGain = null;
      sfxGain = null;
      void toClose?.close?.().catch(() => {
      });
    }
  };
}

// src/data.ts
var SCHOOL_INFO = {
  ember: {
    name: "Ember",
    color: "#ff6b35",
    hex: 16739125,
    motto: "Blazing bursts & searing flame",
    badge: "Ember"
  },
  frost: {
    name: "Frost",
    color: "#4cc9f0",
    hex: 5032432,
    motto: "Glacial wards & piercing ice",
    badge: "Frost"
  },
  tempest: {
    name: "Tempest",
    color: "#b366ff",
    hex: 11757311,
    motto: "High-voltage storm surges",
    badge: "Tempest"
  },
  verdant: {
    name: "Verdant",
    color: "#4ade80",
    hex: 4906624,
    motto: "Living thorns & soothing blooms",
    badge: "Verdant"
  },
  astral: {
    name: "Astral",
    color: "#f4cc6c",
    hex: 16043116,
    motto: "Universal spire sorcery",
    badge: "Astral"
  }
};
var ROBE_PALETTES = [
  { name: "Cobalt", color: "#2b47a8" },
  { name: "Crimson", color: "#9e2634" },
  { name: "Emerald", color: "#1f7a4c" },
  { name: "Amethyst", color: "#643299" },
  { name: "Obsidian", color: "#2c293d" },
  { name: "Solar", color: "#b56e1d" }
];
var SKIN_TONES = ["#f2c9a6", "#e0ab82", "#c48a62", "#8f5d3e", "#593724"];
var HAIR_COLORS = ["#3b2416", "#1c1824", "#c9933c", "#9c3621", "#d8dee9"];
var DEFAULT_CUSTOMIZATION = {
  name: "AetherNovice",
  school: "ember",
  robeColor: "#2b47a8",
  hatStyle: "pointed",
  weaponStyle: "staff",
  skinColor: "#f2c9a6",
  hairColor: "#3b2416"
};
var PET_SNACKS = [
  {
    id: "star_berry",
    name: "Starlight Berry",
    rarity: "Common",
    costGold: 75,
    xpBonus: 28,
    powerGain: 1,
    guardGain: 1,
    critGain: 1,
    pipGain: 0,
    description: "Sweet luminous berries that grant steady Pet XP and balanced Power, Guard, and Crit.",
    color: "#38bdf8"
  },
  {
    id: "ember_biscuit",
    name: "Ember Biscuit",
    rarity: "Arcane",
    costGold: 185,
    xpBonus: 58,
    powerGain: 2,
    guardGain: 1,
    critGain: 2,
    pipGain: 1,
    description: "Spiced hearth-baked treats that supercharge offensive Power, Crit, and Pip Mastery.",
    color: "#ff6b35"
  },
  {
    id: "aether_tart",
    name: "Aether Tart",
    rarity: "Mythic",
    costGold: 420,
    xpBonus: 115,
    powerGain: 3,
    guardGain: 3,
    critGain: 2,
    pipGain: 2,
    description: "Exquisite spire-infused delicacy granting massive Pet XP and major permanent stat boosts.",
    color: "#f4cc6c"
  }
];
var PET_SNACK_MAP = Object.fromEntries(
  PET_SNACKS.map((s) => [s.id, s])
);
var MOUNT_DEFS = [
  {
    id: "flying_carpet",
    name: "Astral Flying Carpet",
    modelName: "MountCarpet",
    category: "Hovering Artifact",
    speedMultiplier: 1.55,
    jumpBoost: 0.4,
    riderHeight: 0.68,
    trailColor: 16043116,
    description: "An ornate enchanted rug woven with sky-runes. Hovers smoothly above the ground at +55% speed."
  },
  {
    id: "astral_stag",
    name: "Starlight Stag",
    modelName: "MountStag",
    category: "Enchanted Beast",
    speedMultiplier: 1.72,
    jumpBoost: 1.3,
    riderHeight: 1.08,
    trailColor: 5032432,
    description: "A luminous celestial stag with crystalline antlers. Gallops across realms at +72% speed with higher leaps.",
    unlockGold: 450,
    unlockEssence: 14,
    unlockQuestId: "q_stormlord_vanguard"
  }
];
var MOUNT_MAP = Object.fromEntries(
  MOUNT_DEFS.map((m) => [m.id, m])
);
var SPELL_CARDS = [
  // ===================== EMBER SCHOOL (10 cards) =====================
  {
    id: "ember_spark",
    name: "Ember Spark",
    school: "ember",
    type: "attack",
    pipCost: 1,
    accuracy: 92,
    power: 34,
    description: "Hurl a searing spark dealing 34 Ember damage.",
    unlockLevel: 1
  },
  {
    id: "cinder_lance",
    name: "Cinder Lance",
    school: "ember",
    type: "attack",
    pipCost: 2,
    accuracy: 88,
    power: 62,
    description: "Conjure a blazing spear dealing 62 Ember damage.",
    unlockLevel: 1
  },
  {
    id: "flame_blade",
    name: "Flame Blade",
    school: "ember",
    type: "blade",
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: "Ignite your focus: +40% damage on your next attack spell.",
    unlockLevel: 2
  },
  {
    id: "solar_flare",
    name: "Solar Flare",
    school: "ember",
    type: "attack",
    pipCost: 4,
    accuracy: 85,
    power: 128,
    description: "Unleash a radiant detonation dealing 128 Ember damage.",
    unlockLevel: 3
  },
  {
    id: "cinder_sweep",
    name: "Cinder Sweep",
    school: "ember",
    type: "attack",
    pipCost: 3,
    accuracy: 86,
    power: 76,
    aoe: true,
    description: "Sweep ALL enemies in roaring embers for 76 Ember damage.",
    unlockLevel: 4
  },
  {
    id: "searing_hex",
    name: "Searing Hex",
    school: "ember",
    type: "trap",
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: "Brand the target with fire: +45% damage on the next hit.",
    unlockLevel: 4
  },
  {
    id: "phoenix_nova",
    name: "Phoenix Nova",
    school: "ember",
    type: "attack",
    pipCost: 5,
    accuracy: 86,
    power: 175,
    description: "Summon fiery wings dealing 175 Ember damage.",
    unlockLevel: 6
  },
  {
    id: "magma_bulwark",
    name: "Magma Bulwark",
    school: "ember",
    type: "ward",
    pipCost: 1,
    accuracy: 100,
    power: 60,
    description: "Harden molten crust around you, reducing the next attack by 60%.",
    unlockLevel: 7
  },
  {
    id: "inferno_cascade",
    name: "Inferno Cascade",
    school: "ember",
    type: "attack",
    pipCost: 6,
    accuracy: 85,
    power: 165,
    aoe: true,
    description: "Rain volcanic meteors upon ALL foes for 165 Ember damage.",
    unlockLevel: 8
  },
  {
    id: "sunfire_zenith",
    name: "Sunfire Zenith",
    school: "ember",
    type: "attack",
    pipCost: 7,
    accuracy: 88,
    power: 265,
    description: "Call down a miniature sun dealing 265 catastrophic Ember damage.",
    unlockLevel: 9
  },
  // ===================== FROST SCHOOL (10 cards) =====================
  {
    id: "frost_shard",
    name: "Frost Shard",
    school: "frost",
    type: "attack",
    pipCost: 1,
    accuracy: 95,
    power: 30,
    description: "Launch an icy splinter dealing 30 Frost damage.",
    unlockLevel: 1
  },
  {
    id: "glacier_lance",
    name: "Glacier Lance",
    school: "frost",
    type: "attack",
    pipCost: 2,
    accuracy: 90,
    power: 56,
    description: "Impale the foe with 56 Frost damage.",
    unlockLevel: 1
  },
  {
    id: "frost_barrier",
    name: "Frost Barrier",
    school: "frost",
    type: "ward",
    pipCost: 1,
    accuracy: 100,
    power: 55,
    description: "Weave a crystalline ward absorbing 55% of the next attack.",
    unlockLevel: 1
  },
  {
    id: "blizzard_spire",
    name: "Blizzard Spire",
    school: "frost",
    type: "attack",
    pipCost: 4,
    accuracy: 88,
    power: 118,
    description: "Drop a freezing spire dealing 118 Frost damage.",
    unlockLevel: 3
  },
  {
    id: "rime_blade",
    name: "Rime Blade",
    school: "frost",
    type: "blade",
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: "Coat your staff in glacial runes: +40% next attack damage.",
    unlockLevel: 2
  },
  {
    id: "frostbite_gale",
    name: "Frostbite Gale",
    school: "frost",
    type: "attack",
    pipCost: 3,
    accuracy: 90,
    power: 68,
    aoe: true,
    description: "Blast ALL enemies with slicing hail for 68 Frost damage.",
    unlockLevel: 4
  },
  {
    id: "permafrost_trap",
    name: "Permafrost Trap",
    school: "frost",
    type: "trap",
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: "Chill the foe brittle: +45% damage taken on the next hit.",
    unlockLevel: 5
  },
  {
    id: "glacial_fortress",
    name: "Glacial Fortress",
    school: "frost",
    type: "ward",
    pipCost: 2,
    accuracy: 100,
    power: 75,
    bonusHeal: 35,
    description: "Raise a -75% Ice Ward and restore 35 Health.",
    unlockLevel: 7
  },
  {
    id: "avalanche_surge",
    name: "Avalanche Surge",
    school: "frost",
    type: "attack",
    pipCost: 6,
    accuracy: 88,
    power: 152,
    aoe: true,
    description: "Bury ALL enemies beneath a glacier for 152 Frost damage.",
    unlockLevel: 8
  },
  {
    id: "absolute_zero",
    name: "Absolute Zero",
    school: "frost",
    type: "attack",
    pipCost: 7,
    accuracy: 92,
    power: 240,
    bonusWard: 45,
    description: "Deal 240 Frost damage and form a -45% Frost Ward.",
    unlockLevel: 9
  },
  // ===================== TEMPEST SCHOOL (10 cards) =====================
  {
    id: "volt_jolt",
    name: "Volt Jolt",
    school: "tempest",
    type: "attack",
    pipCost: 1,
    accuracy: 84,
    power: 40,
    description: "Crackling bolt dealing 40 Tempest damage.",
    unlockLevel: 1
  },
  {
    id: "gale_strike",
    name: "Gale Strike",
    school: "tempest",
    type: "attack",
    pipCost: 2,
    accuracy: 82,
    power: 72,
    description: "Fierce storm blast dealing 72 Tempest damage.",
    unlockLevel: 1
  },
  {
    id: "thunder_crest",
    name: "Thunder Crest",
    school: "tempest",
    type: "attack",
    pipCost: 4,
    accuracy: 80,
    power: 145,
    description: "Call down roaring lightning for 145 Tempest damage.",
    unlockLevel: 3
  },
  {
    id: "storm_charge",
    name: "Storm Charge",
    school: "tempest",
    type: "blade",
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: "Overcharge your next spell for +45% attack damage.",
    unlockLevel: 2
  },
  {
    id: "chain_lightning",
    name: "Chain Lightning",
    school: "tempest",
    type: "attack",
    pipCost: 3,
    accuracy: 85,
    power: 86,
    aoe: true,
    description: "Arcing crag-bolts hit ALL enemies for 86 Tempest damage.",
    unlockLevel: 4
  },
  {
    id: "static_snare",
    name: "Static Snare",
    school: "tempest",
    type: "trap",
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: "Magnetize the target: +45% damage on the next hit.",
    unlockLevel: 4
  },
  {
    id: "storm_cataclysm",
    name: "Storm Cataclysm",
    school: "tempest",
    type: "attack",
    pipCost: 5,
    accuracy: 80,
    power: 195,
    description: "Shatter the arena with 195 Tempest damage.",
    unlockLevel: 6
  },
  {
    id: "cyclone_veil",
    name: "Cyclone Veil",
    school: "tempest",
    type: "ward",
    pipCost: 1,
    accuracy: 100,
    power: 55,
    drawCards: 1,
    description: "Spin up a -55% wind ward and draw 1 extra card.",
    unlockLevel: 7
  },
  {
    id: "tempest_maelstrom",
    name: "Tempest Maelstrom",
    school: "tempest",
    type: "attack",
    pipCost: 6,
    accuracy: 82,
    power: 180,
    aoe: true,
    description: "Engulf ALL foes in a thunderous vortex for 180 Tempest damage.",
    unlockLevel: 8
  },
  {
    id: "skybreaker_wrath",
    name: "Skybreaker Wrath",
    school: "tempest",
    type: "attack",
    pipCost: 7,
    accuracy: 84,
    power: 290,
    description: "Split the heavens with 290 devastating Tempest damage.",
    unlockLevel: 10
  },
  // ===================== VERDANT SCHOOL (10 cards) =====================
  {
    id: "briar_bolt",
    name: "Briar Bolt",
    school: "verdant",
    type: "attack",
    pipCost: 1,
    accuracy: 95,
    power: 30,
    description: "Lash with living thorns dealing 30 Verdant damage.",
    unlockLevel: 1
  },
  {
    id: "verdant_mend",
    name: "Verdant Mend",
    school: "verdant",
    type: "heal",
    pipCost: 2,
    accuracy: 100,
    power: 68,
    description: "Channel emerald bloom to restore 68 Health.",
    unlockLevel: 1
  },
  {
    id: "sylvan_wrath",
    name: "Sylvan Wrath",
    school: "verdant",
    type: "attack",
    pipCost: 3,
    accuracy: 92,
    power: 88,
    description: "Summon ancient roots dealing 88 Verdant damage.",
    unlockLevel: 3
  },
  {
    id: "thorn_blessing",
    name: "Thorn Blessing",
    school: "verdant",
    type: "blade",
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: "Infuse your magic with wild vigor: +40% next attack damage.",
    unlockLevel: 2
  },
  {
    id: "renewal_bloom",
    name: "Renewal Bloom",
    school: "verdant",
    type: "heal",
    pipCost: 3,
    accuracy: 100,
    power: 115,
    description: "Radiant forest light restoring 115 Health.",
    unlockLevel: 4
  },
  {
    id: "bramble_wave",
    name: "Bramble Wave",
    school: "verdant",
    type: "attack",
    pipCost: 3,
    accuracy: 92,
    power: 70,
    aoe: true,
    description: "Erupt razor vines under ALL enemies for 70 Verdant damage.",
    unlockLevel: 4
  },
  {
    id: "spore_hex",
    name: "Spore Hex",
    school: "verdant",
    type: "trap",
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: "Weaken the foe with glowing spores: +40% next hit damage.",
    unlockLevel: 5
  },
  {
    id: "ironbark_sanctuary",
    name: "Ironbark Sanctuary",
    school: "verdant",
    type: "heal",
    pipCost: 4,
    accuracy: 100,
    power: 145,
    bonusWard: 45,
    description: "Restore 145 Health and weave a -45% protective bark ward.",
    unlockLevel: 7
  },
  {
    id: "elderwood_stampede",
    name: "Elderwood Stampede",
    school: "verdant",
    type: "attack",
    pipCost: 6,
    accuracy: 92,
    power: 155,
    aoe: true,
    description: "Summon forest spirits crushing ALL foes for 155 Verdant damage.",
    unlockLevel: 8
  },
  {
    id: "worldtree_rebirth",
    name: "Worldtree Rebirth",
    school: "verdant",
    type: "heal",
    pipCost: 5,
    accuracy: 100,
    power: 240,
    bonusWard: 55,
    description: "Channel primal life to restore 240 Health and raise a -55% ward.",
    unlockLevel: 9
  },
  // ===================== ASTRAL & UNIQUE BOSS SPELLS (12 cards) =====================
  {
    id: "arcane_blade",
    name: "Arcane Blade",
    school: "astral",
    type: "blade",
    pipCost: 0,
    accuracy: 100,
    power: 35,
    description: "Enchant yourself: +35% damage on your next attack spell.",
    unlockLevel: 1
  },
  {
    id: "shatter_hex",
    name: "Shatter Hex",
    school: "astral",
    type: "trap",
    pipCost: 0,
    accuracy: 100,
    power: 35,
    description: "Place a trap on the foe: +35% damage on the next hit.",
    unlockLevel: 1
  },
  {
    id: "aegis_ward",
    name: "Aegis Ward",
    school: "astral",
    type: "ward",
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: "Raise a shimmering ward reducing the next attack by 45%.",
    unlockLevel: 1
  },
  {
    id: "mana_conduit",
    name: "Mana Conduit",
    school: "astral",
    type: "utility",
    pipCost: 0,
    accuracy: 100,
    power: 0,
    grantPips: 2,
    drawCards: 1,
    description: "Channel spire ley-lines: gain 2 Arcane Pips and draw 1 card.",
    unlockLevel: 3
  },
  {
    id: "astral_meteor",
    name: "Astral Meteor",
    school: "astral",
    type: "attack",
    pipCost: 3,
    accuracy: 92,
    power: 96,
    description: "Drop a starlit comet dealing 96 Astral damage.",
    unlockLevel: 4
  },
  {
    id: "aether_surge",
    name: "Aether Surge",
    school: "astral",
    type: "blade",
    pipCost: 1,
    accuracy: 100,
    power: 55,
    description: "Supercharge your focus: +55% damage on your next attack spell.",
    unlockLevel: 4
  },
  {
    id: "starfall_barrage",
    name: "Starfall Barrage",
    school: "astral",
    type: "attack",
    pipCost: 4,
    accuracy: 92,
    power: 105,
    aoe: true,
    description: "Shower ALL enemies with falling stars for 105 Astral damage.",
    unlockLevel: 5
  },
  {
    id: "celestial_insight",
    name: "Celestial Insight",
    school: "astral",
    type: "utility",
    pipCost: 1,
    accuracy: 100,
    power: 0,
    grantPips: 2,
    drawCards: 2,
    bonusWard: 35,
    description: "Gain 2 Pips, draw 2 cards, and weave a -35% Astral Ward.",
    unlockLevel: 7
  },
  // --- UNIQUE SCALING RIVAL BOSS REWARD SPELLS ---
  {
    id: "rival_eclipse",
    name: "Eclipse Grasp",
    school: "astral",
    type: "attack",
    pipCost: 4,
    accuracy: 94,
    power: 150,
    bonusHeal: 55,
    description: "Deal 150 Astral damage and siphon 55 Health from the foe.",
    unlockLevel: 99,
    unlockSource: "scaling_boss",
    unlockHint: "Defeat a Scaling Rival Wizard Boss"
  },
  {
    id: "astral_supernova",
    name: "Astral Supernova",
    school: "astral",
    type: "attack",
    pipCost: 5,
    accuracy: 92,
    power: 165,
    aoe: true,
    description: "Detonate a star core hitting ALL enemies for 165 Astral damage.",
    unlockLevel: 99,
    unlockSource: "scaling_boss",
    unlockHint: "Defeat 2 Scaling Rival Wizard Bosses"
  },
  // --- UNIQUE FINAL 4-REALM BOSS REWARD SPELLS ---
  {
    id: "cataclysm_singularity",
    name: "Cataclysm Singularity",
    school: "astral",
    type: "attack",
    pipCost: 6,
    accuracy: 95,
    power: 245,
    aoe: true,
    description: "Collapse a cosmic rift on ALL enemies for 245 Astral damage!",
    unlockLevel: 99,
    unlockSource: "final_boss",
    unlockHint: "Defeat the Cataclysmic Sovereign"
  },
  {
    id: "sovereign_aegis",
    name: "Sovereign's Aegis",
    school: "astral",
    type: "utility",
    pipCost: 2,
    accuracy: 100,
    power: 65,
    bonusHeal: 140,
    bonusWard: 70,
    grantPips: 1,
    description: "Restore 140 HP, raise a -70% Ward, and gain 1 Power Pip.",
    unlockLevel: 99,
    unlockSource: "final_boss",
    unlockHint: "Defeat the Cataclysmic Sovereign"
  }
];
var CARD_MAP = Object.fromEntries(
  SPELL_CARDS.map((c) => [c.id, c])
);
var GEAR_ITEMS = [
  // Starter Gear
  { id: "hat_novice", name: "Novice Aether Cap", slot: "hat", rarity: "Common", bonusHp: 10, bonusSpellPower: 2, bonusPowerPip: 2, bonusDefense: 2 },
  { id: "robe_novice", name: "Initiate Academy Robe", slot: "robe", rarity: "Common", bonusHp: 20, bonusSpellPower: 3, bonusPowerPip: 2, bonusDefense: 3 },
  { id: "boots_novice", name: "Courtyard Striders", slot: "boots", rarity: "Common", bonusHp: 10, bonusSpellPower: 0, bonusPowerPip: 3, bonusDefense: 2 },
  { id: "staff_novice", name: "Oakwood Focus Staff", slot: "staff", rarity: "Common", bonusHp: 5, bonusSpellPower: 5, bonusPowerPip: 4, bonusDefense: 0 },
  { id: "tome_novice", name: "Primer of Sparks", slot: "tome", rarity: "Common", bonusHp: 5, bonusSpellPower: 4, bonusPowerPip: 4, bonusDefense: 0 },
  // Arcane Tier (Drops & Craftable)
  { id: "hat_wilds", name: "Whispering Crown", slot: "hat", rarity: "Arcane", bonusHp: 28, bonusSpellPower: 8, bonusPowerPip: 6, bonusDefense: 5, craftGold: 180, craftEssence: 8 },
  { id: "robe_wilds", name: "Sylvan Weaver Mantle", slot: "robe", rarity: "Arcane", bonusHp: 48, bonusSpellPower: 10, bonusPowerPip: 6, bonusDefense: 7, craftGold: 250, craftEssence: 11, robeTint: "#1f7a4c" },
  { id: "boots_wilds", name: "Gale-Step Boots", slot: "boots", rarity: "Arcane", bonusHp: 24, bonusSpellPower: 5, bonusPowerPip: 8, bonusDefense: 4, craftGold: 165, craftEssence: 8 },
  { id: "staff_astral", name: "Starlight Spire Staff", slot: "staff", rarity: "Arcane", bonusHp: 15, bonusSpellPower: 16, bonusPowerPip: 10, bonusDefense: 2, craftGold: 290, craftEssence: 12 },
  { id: "tome_runes", name: "Codex of the Shattered Spire", slot: "tome", rarity: "Arcane", bonusHp: 18, bonusSpellPower: 14, bonusPowerPip: 12, bonusDefense: 3, craftGold: 270, craftEssence: 11 },
  // Tempest Crags Tier (Arcane / Mythic Storm Relics)
  { id: "hat_tempest", name: "Stormcaller Diadem", slot: "hat", rarity: "Arcane", bonusHp: 40, bonusSpellPower: 13, bonusPowerPip: 9, bonusDefense: 7, craftGold: 360, craftEssence: 15 },
  { id: "robe_tempest", name: "Tempest Sovereign Mantle", slot: "robe", rarity: "Mythic", bonusHp: 70, bonusSpellPower: 18, bonusPowerPip: 10, bonusDefense: 10, craftGold: 520, craftEssence: 20, robeTint: "#2b3e7a" },
  { id: "boots_tempest", name: "Cloudstrider Greaves", slot: "boots", rarity: "Arcane", bonusHp: 32, bonusSpellPower: 8, bonusPowerPip: 11, bonusDefense: 6, craftGold: 320, craftEssence: 14 },
  { id: "staff_tempest", name: "Fulmination Conduit", slot: "staff", rarity: "Mythic", bonusHp: 24, bonusSpellPower: 23, bonusPowerPip: 14, bonusDefense: 3, craftGold: 560, craftEssence: 22 },
  // Mythic Tier (Obsidian Spire & Boss)
  { id: "hat_archon", name: "Diadem of the Archon", slot: "hat", rarity: "Mythic", bonusHp: 55, bonusSpellPower: 16, bonusPowerPip: 12, bonusDefense: 9, craftGold: 540, craftEssence: 22 },
  { id: "robe_archon", name: "Obsidian Sovereign Vestments", slot: "robe", rarity: "Mythic", bonusHp: 85, bonusSpellPower: 20, bonusPowerPip: 12, bonusDefense: 12, craftGold: 680, craftEssence: 26, robeTint: "#482475" },
  { id: "boots_archon", name: "Riftwalker Greaves", slot: "boots", rarity: "Mythic", bonusHp: 42, bonusSpellPower: 10, bonusPowerPip: 14, bonusDefense: 8, craftGold: 480, craftEssence: 19 },
  { id: "staff_archon", name: "Scepter of Cosmic Fire", slot: "staff", rarity: "Mythic", bonusHp: 30, bonusSpellPower: 28, bonusPowerPip: 16, bonusDefense: 4, craftGold: 780, craftEssence: 30 },
  { id: "tome_archon", name: "Grimoire of Endless Stars", slot: "tome", rarity: "Mythic", bonusHp: 35, bonusSpellPower: 25, bonusPowerPip: 18, bonusDefense: 5, craftGold: 740, craftEssence: 28 }
];
var GEAR_MAP = Object.fromEntries(
  GEAR_ITEMS.map((g) => [g.id, g])
);
var ENEMY_TEMPLATES = {
  courtyard_golem: {
    id: "courtyard_golem",
    name: "Mossbound Golem",
    modelName: "EnemyGolem",
    school: "verdant",
    maxHp: 210,
    level: 1,
    xpReward: 28,
    goldReward: 14,
    essenceReward: 1,
    petXpReward: 16,
    dropGearIds: ["boots_wilds", "hat_wilds"],
    deckIds: ["briar_bolt", "sylvan_wrath", "thorn_blessing", "aegis_ward", "verdant_mend"],
    snackDropId: "star_berry"
  },
  wilds_wisp: {
    id: "wilds_wisp",
    name: "Rift Phantom",
    modelName: "EnemyWisp",
    school: "tempest",
    maxHp: 330,
    level: 3,
    xpReward: 45,
    goldReward: 22,
    essenceReward: 1,
    petXpReward: 24,
    dropGearIds: ["staff_astral", "tome_runes", "robe_wilds"],
    deckIds: ["volt_jolt", "gale_strike", "thunder_crest", "storm_charge", "static_snare", "cyclone_veil"],
    snackDropId: "star_berry"
  },
  wilds_golem: {
    id: "wilds_golem",
    name: "Bramble Sentinel",
    modelName: "EnemyGolem",
    school: "frost",
    maxHp: 410,
    level: 4,
    xpReward: 58,
    goldReward: 28,
    essenceReward: 1,
    petXpReward: 28,
    dropGearIds: ["robe_wilds", "hat_wilds", "boots_wilds"],
    deckIds: ["frost_shard", "glacier_lance", "blizzard_spire", "frost_barrier", "rime_blade", "permafrost_trap"],
    snackDropId: "ember_biscuit"
  },
  obsidian_acolyte: {
    id: "obsidian_acolyte",
    name: "Obsidian Acolyte",
    modelName: "EnemyRival",
    school: "ember",
    maxHp: 620,
    level: 7,
    xpReward: 92,
    goldReward: 42,
    essenceReward: 2,
    petXpReward: 42,
    dropGearIds: ["boots_archon", "hat_archon", "tome_archon"],
    deckIds: ["cinder_lance", "solar_flare", "phoenix_nova", "flame_blade", "searing_hex", "magma_bulwark"],
    snackDropId: "ember_biscuit"
  },
  archon_boss: {
    id: "archon_boss",
    name: "Archon Malakor",
    modelName: "EnemyRival",
    school: "ember",
    maxHp: 1080,
    level: 8,
    isBoss: true,
    xpReward: 175,
    goldReward: 90,
    essenceReward: 4,
    petXpReward: 75,
    dropGearIds: ["staff_archon", "robe_archon"],
    deckIds: ["solar_flare", "phoenix_nova", "inferno_cascade", "flame_blade", "aether_surge", "searing_hex", "magma_bulwark", "renewal_bloom"],
    snackDropId: "aether_tart"
  },
  tempest_elemental: {
    id: "tempest_elemental",
    name: "Galebound Elemental",
    modelName: "EnemyStormElemental",
    school: "tempest",
    maxHp: 510,
    level: 5,
    xpReward: 74,
    goldReward: 35,
    essenceReward: 2,
    petXpReward: 35,
    dropGearIds: ["hat_tempest", "boots_tempest"],
    deckIds: ["gale_strike", "chain_lightning", "thunder_crest", "storm_charge", "static_snare", "cyclone_veil"],
    snackDropId: "ember_biscuit"
  },
  frost_drifter: {
    id: "frost_drifter",
    name: "Glacier Wraith",
    modelName: "EnemyWisp",
    school: "frost",
    maxHp: 470,
    level: 5,
    xpReward: 68,
    goldReward: 32,
    essenceReward: 1,
    petXpReward: 32,
    dropGearIds: ["boots_tempest", "tome_runes"],
    deckIds: ["glacier_lance", "blizzard_spire", "glacial_fortress", "rime_blade", "permafrost_trap"],
    snackDropId: "star_berry"
  },
  stormlord_boss: {
    id: "stormlord_boss",
    name: "Stormlord Vaelis",
    modelName: "EnemyStormElemental",
    school: "tempest",
    maxHp: 880,
    level: 7,
    isBoss: true,
    xpReward: 150,
    goldReward: 75,
    essenceReward: 3,
    petXpReward: 65,
    dropGearIds: ["staff_tempest", "robe_tempest"],
    deckIds: ["chain_lightning", "thunder_crest", "storm_cataclysm", "storm_charge", "aether_surge", "cyclone_veil", "static_snare"],
    snackDropId: "aether_tart"
  },
  // --- SCALING ROAMING WIZARD BOSS ---
  scaling_rival_boss: {
    id: "scaling_rival_boss",
    name: "Rival Magister Vex",
    modelName: "EnemyRival",
    school: "tempest",
    maxHp: 420,
    // dynamically scaled at battle start
    level: 3,
    // dynamically scaled at battle start
    isBoss: true,
    isScalingBoss: true,
    xpReward: 120,
    goldReward: 65,
    essenceReward: 3,
    petXpReward: 55,
    dropGearIds: ["tome_runes", "hat_tempest", "boots_archon", "tome_archon"],
    deckIds: ["cinder_lance", "gale_strike", "solar_flare", "arcane_blade", "frost_barrier", "astral_meteor"],
    rewardCardIds: ["rival_eclipse", "astral_supernova"],
    snackDropId: "ember_biscuit"
  },
  // --- FINAL 4-REALM ENDGAME BOSS + 2 MINIONS ---
  cataclysm_sovereign: {
    id: "cataclysm_sovereign",
    name: "Grand Archmage Zephyros",
    modelName: "EnemyRival",
    school: "tempest",
    maxHp: 1650,
    level: 10,
    isBoss: true,
    isFinalBoss: true,
    minions: ["sovereign_minion_ember", "sovereign_minion_frost"],
    xpReward: 340,
    goldReward: 220,
    essenceReward: 8,
    petXpReward: 140,
    dropGearIds: ["staff_archon", "robe_archon", "tome_archon", "hat_archon"],
    deckIds: ["thunder_crest", "storm_cataclysm", "skybreaker_wrath", "aether_surge", "static_snare", "glacial_fortress", "ironbark_sanctuary", "starfall_barrage"],
    rewardCardIds: ["cataclysm_singularity", "sovereign_aegis"],
    snackDropId: "aether_tart"
  },
  sovereign_minion_ember: {
    id: "sovereign_minion_ember",
    name: "Cinder Weaver",
    modelName: "EnemyWisp",
    school: "ember",
    maxHp: 540,
    level: 8,
    xpReward: 0,
    goldReward: 0,
    essenceReward: 0,
    petXpReward: 0,
    dropGearIds: [],
    deckIds: ["cinder_lance", "solar_flare", "phoenix_nova", "flame_blade", "searing_hex", "magma_bulwark"]
  },
  sovereign_minion_frost: {
    id: "sovereign_minion_frost",
    name: "Glacier Warden",
    modelName: "EnemyStormElemental",
    school: "frost",
    maxHp: 580,
    level: 8,
    xpReward: 0,
    goldReward: 0,
    essenceReward: 0,
    petXpReward: 0,
    dropGearIds: [],
    deckIds: ["glacier_lance", "blizzard_spire", "glacial_fortress", "rime_blade", "permafrost_trap", "renewal_bloom"]
  }
};
var QUEST_DEFS = [
  {
    id: "q_academy_trial",
    title: "Academy Initiation",
    giverName: "Archmage Lyra",
    realm: "sunlit_courtyard",
    description: "Prove your spellcraft by defeating 3 Mossbound Golems patrolling the outer Courtyard.",
    objectiveType: "defeat_enemy",
    targetId: "courtyard_golem",
    targetCount: 3,
    rewardXp: 45,
    rewardGold: 30,
    rewardEssence: 1,
    rewardGearId: "hat_wilds",
    rewardSnackId: "star_berry",
    rewardSnackCount: 1
  },
  {
    id: "q_astral_shards",
    title: "Shards of the Spire",
    giverName: "Artificer Orin",
    realm: "sunlit_courtyard",
    description: "Gather 4 glowing Astral Shards scattered across the Sunlit Courtyard, Whispering Wilds, or Tempest Crags.",
    objectiveType: "collect_shard",
    targetId: "any_shard",
    targetCount: 4,
    rewardXp: 50,
    rewardGold: 35,
    rewardEssence: 2,
    rewardSnackId: "star_berry",
    rewardSnackCount: 1
  },
  {
    id: "q_wilds_phantoms",
    title: "Calming the Whispering Wilds",
    giverName: "Ranger Sylva",
    realm: "whispering_wilds",
    description: "Banish 4 Rift Phantoms destabilizing the enchanted forest grove.",
    objectiveType: "defeat_enemy",
    targetId: "wilds_wisp",
    targetCount: 4,
    rewardXp: 80,
    rewardGold: 55,
    rewardEssence: 2,
    rewardCardId: "aether_surge",
    rewardSnackId: "ember_biscuit",
    rewardSnackCount: 1
  },
  {
    id: "q_tempest_surge",
    title: "Taming the Tempest Surge",
    giverName: "Tempest Seer Kaelen",
    realm: "tempest_crags",
    description: "Defeat 4 Galebound Elementals surging across the lightning-scarred plateaus of Tempest Crags.",
    objectiveType: "defeat_enemy",
    targetId: "tempest_elemental",
    targetCount: 4,
    rewardXp: 105,
    rewardGold: 70,
    rewardEssence: 3,
    rewardCardId: "chain_lightning",
    rewardSnackId: "ember_biscuit",
    rewardSnackCount: 1
  },
  {
    id: "q_stormlord_vanguard",
    title: "Heart of the Stormlord",
    giverName: "Tempest Seer Kaelen",
    realm: "tempest_crags",
    description: "Ascend to the northern crags of Tempest Crags and defeat Stormlord Vaelis to earn the Starlight Stag mount!",
    objectiveType: "defeat_boss",
    targetId: "stormlord_boss",
    targetCount: 1,
    rewardXp: 150,
    rewardGold: 95,
    rewardEssence: 4,
    rewardMountId: "astral_stag",
    rewardSnackId: "aether_tart",
    rewardSnackCount: 1
  },
  {
    id: "q_obsidian_crown",
    title: "Crown of the Obsidian Spire",
    giverName: "Archmage Lyra",
    realm: "obsidian_spire",
    description: "Travel through the Astral Spire portal to Obsidian Spire and defeat Archon Malakor!",
    objectiveType: "defeat_boss",
    targetId: "archon_boss",
    targetCount: 1,
    rewardXp: 170,
    rewardGold: 110,
    rewardEssence: 5,
    rewardSnackId: "aether_tart",
    rewardSnackCount: 1
  },
  {
    id: "q_cataclysm_sovereign",
    title: "The Cataclysmic Sovereign",
    giverName: "Archmage Lyra",
    realm: "obsidian_spire",
    description: "Confront Grand Archmage Zephyros and his two elemental minions at the northern Spire Altar in Obsidian Spire!",
    objectiveType: "defeat_boss",
    targetId: "cataclysm_sovereign",
    targetCount: 1,
    rewardXp: 300,
    rewardGold: 200,
    rewardEssence: 8,
    rewardCardId: "cataclysm_singularity",
    rewardSnackId: "aether_tart",
    rewardSnackCount: 2
  }
];
var REALM_CONFIGS = {
  sunlit_courtyard: {
    id: "sunlit_courtyard",
    name: "Sunlit Courtyard",
    subtitle: "Aether Academy Sanctuary",
    texturePath: "assets/textures/courtyard_stone.png",
    skyZenith: "#2a5db0",
    skyHorizon: "#f4c587",
    skyGround: "#3d4f38",
    fogColor: 14271139,
    fogNear: 36,
    fogFar: 95,
    hemiSky: 16774102,
    hemiGround: 4939338,
    hemiIntensity: 1.45,
    sunColor: 16773324,
    sunIntensity: 2.5,
    spawnPos: { x: 0, z: 12 },
    hasFountain: true,
    petPavilionPos: { x: 10.5, z: 2.5 },
    portals: [
      {
        id: "portal_to_wilds",
        label: "Portal: Whispering Wilds",
        targetRealm: "whispering_wilds",
        x: -15,
        z: -10,
        rotY: 0.65,
        color: 4906624
      },
      {
        id: "portal_to_tempest",
        label: "Portal: Tempest Crags",
        targetRealm: "tempest_crags",
        x: 0,
        z: -14,
        rotY: 0,
        color: 3718648
      },
      {
        id: "portal_to_obsidian",
        label: "Portal: Obsidian Spire",
        targetRealm: "obsidian_spire",
        x: 15,
        z: -10,
        rotY: -0.65,
        color: 11757311
      }
    ],
    npcs: [
      {
        id: "npc_lyra",
        name: "Archmage Lyra",
        title: "Headmistress of Aether Academy",
        x: -4.2,
        z: 5.5,
        robeColor: "#3a4eb8",
        questIds: ["q_academy_trial", "q_obsidian_crown", "q_cataclysm_sovereign"],
        greeting: "Welcome to Aether Academy, young Spellweaver! Master the four realms, train your companion at the Pet Pavilion, and prepare to face the Cataclysmic Sovereign."
      },
      {
        id: "npc_orin",
        name: "Artificer Orin",
        title: "Relic Crafter",
        x: 4.5,
        z: 5.2,
        robeColor: "#9c5221",
        questIds: ["q_astral_shards"],
        greeting: "Bring me glowing Astral Shards and I shall forge you relics worthy of the Shattered Realms!"
      },
      {
        id: "npc_rowan",
        name: "Pet Master Rowan",
        title: "Sanctuary Pet Pavilion Keeper",
        x: 10.5,
        z: 2.5,
        robeColor: "#0e7490",
        questIds: [],
        greeting: "Welcome to the Pet Training Pavilion! Play training minigames with your familiar and feed them Pet Snacks to unlock permanent battle stats.",
        isPetMaster: true
      }
    ],
    enemies: [
      { id: "sc_golem_1", templateId: "courtyard_golem", x: -16, z: 6, patrolRadius: 4.5 },
      { id: "sc_golem_2", templateId: "courtyard_golem", x: 18, z: 10, patrolRadius: 4 },
      { id: "sc_golem_3", templateId: "courtyard_golem", x: -14, z: -19, patrolRadius: 4.5 }
    ],
    shards: [
      { id: "shard_sc_1", x: -11, z: 14 },
      { id: "shard_sc_2", x: 12, z: 13 }
    ],
    trees: [
      { x: -22, z: 14, scale: 1.15 },
      { x: 22, z: 14, scale: 1.2 },
      { x: -24, z: -4, scale: 1 },
      { x: 24, z: -4, scale: 1.1 },
      { x: -12, z: -24, scale: 1.25 },
      { x: 12, z: -24, scale: 1.15 }
    ],
    towers: [
      { x: -24, z: -22, scale: 1.1 },
      { x: 24, z: -22, scale: 1.1 },
      { x: 0, z: -28, scale: 1.25 }
    ]
  },
  whispering_wilds: {
    id: "whispering_wilds",
    name: "Whispering Wilds",
    subtitle: "Enchanted Emerald Grove",
    texturePath: "assets/textures/wilds_grass.png",
    skyZenith: "#14424d",
    skyHorizon: "#6ed4b8",
    skyGround: "#1a382b",
    fogColor: 6207652,
    fogNear: 30,
    fogFar: 85,
    hemiSky: 12779500,
    hemiGround: 2510134,
    hemiIntensity: 1.45,
    sunColor: 14286824,
    sunIntensity: 2.2,
    spawnPos: { x: 0, z: 14 },
    portals: [
      {
        id: "portal_wilds_courtyard",
        label: "Portal: Sunlit Courtyard",
        targetRealm: "sunlit_courtyard",
        x: 0,
        z: 21,
        rotY: Math.PI,
        color: 16043116
      },
      {
        id: "portal_wilds_tempest",
        label: "Portal: Tempest Crags",
        targetRealm: "tempest_crags",
        x: 15,
        z: -14,
        rotY: -0.6,
        color: 3718648
      },
      {
        id: "portal_wilds_obsidian",
        label: "Portal: Obsidian Spire",
        targetRealm: "obsidian_spire",
        x: -14,
        z: -16,
        rotY: 0.55,
        color: 11757311
      }
    ],
    npcs: [
      {
        id: "npc_sylva",
        name: "Ranger Sylva",
        title: "Keeper of the Grove",
        x: -4.5,
        z: 10,
        robeColor: "#1f7a4c",
        questIds: ["q_wilds_phantoms"],
        greeting: "The ancient trees whisper of Rift Phantoms drifting out from the Spire tears. Tread carefully!"
      }
    ],
    enemies: [
      { id: "ww_wisp_1", templateId: "wilds_wisp", x: -13, z: -2, patrolRadius: 5 },
      { id: "ww_wisp_2", templateId: "wilds_wisp", x: 13, z: -4, patrolRadius: 5 },
      { id: "ww_golem_1", templateId: "wilds_golem", x: 0, z: -10, patrolRadius: 4.5 }
    ],
    shards: [
      { id: "shard_ww_1", x: -16, z: 10 },
      { id: "shard_ww_2", x: 16, z: 8 },
      { id: "shard_ww_3", x: 9, z: -14 }
    ],
    trees: [
      { x: -14, z: 16, scale: 1.3 },
      { x: 14, z: 16, scale: 1.25 },
      { x: -22, z: 4, scale: 1.4 },
      { x: 22, z: 4, scale: 1.35 },
      { x: -18, z: -14, scale: 1.3 },
      { x: 18, z: -14, scale: 1.4 },
      { x: -8, z: -22, scale: 1.2 },
      { x: 8, z: -22, scale: 1.25 }
    ],
    towers: [
      { x: -24, z: -20, scale: 1, monolith: true },
      { x: 24, z: -20, scale: 1, monolith: true }
    ]
  },
  tempest_crags: {
    id: "tempest_crags",
    name: "Tempest Crags",
    subtitle: "Shattered Storm Highlands",
    texturePath: "assets/textures/tempest_crags.png",
    skyZenith: "#131d47",
    skyHorizon: "#5698d4",
    skyGround: "#1a2038",
    fogColor: 3889282,
    fogNear: 32,
    fogFar: 92,
    hemiSky: 13430527,
    hemiGround: 2897500,
    hemiIntensity: 1.4,
    sunColor: 14086143,
    sunIntensity: 2.35,
    spawnPos: { x: 0, z: 15 },
    portals: [
      {
        id: "portal_tempest_courtyard",
        label: "Portal: Sunlit Courtyard",
        targetRealm: "sunlit_courtyard",
        x: -11,
        z: 21,
        rotY: Math.PI - 0.3,
        color: 16043116
      },
      {
        id: "portal_tempest_wilds",
        label: "Portal: Whispering Wilds",
        targetRealm: "whispering_wilds",
        x: 11,
        z: 21,
        rotY: Math.PI + 0.3,
        color: 4906624
      },
      {
        id: "portal_tempest_obsidian",
        label: "Portal: Obsidian Spire",
        targetRealm: "obsidian_spire",
        x: 0,
        z: -22,
        rotY: 0,
        color: 11757311
      }
    ],
    npcs: [
      {
        id: "npc_kaelen",
        name: "Tempest Seer Kaelen",
        title: "Keeper of the Lightning Veins",
        x: -4.8,
        z: 10.5,
        robeColor: "#4b3088",
        questIds: ["q_tempest_surge", "q_stormlord_vanguard"],
        greeting: "Lightning splits the sky above Tempest Crags! Summon a mount to ride the storm winds and help quell the elemental surge."
      }
    ],
    enemies: [
      { id: "tc_elem_1", templateId: "tempest_elemental", x: -13, z: 0, patrolRadius: 4.8 },
      { id: "tc_elem_2", templateId: "tempest_elemental", x: 13, z: 1, patrolRadius: 4.8 },
      { id: "tc_wraith_1", templateId: "frost_drifter", x: 10, z: -11, patrolRadius: 4.2 },
      { id: "tc_boss_vaelis", templateId: "stormlord_boss", x: 0, z: -13, patrolRadius: 3.2 }
    ],
    shards: [
      { id: "shard_tc_1", x: -17, z: 11 },
      { id: "shard_tc_2", x: 17, z: 10 },
      { id: "shard_tc_3", x: -12, z: -14 }
    ],
    trees: [],
    towers: [],
    stormSpires: [
      { x: -19, z: -14, scale: 1.2 },
      { x: 19, z: -14, scale: 1.2 },
      { x: -23, z: 6, scale: 1.05 },
      { x: 23, z: 6, scale: 1.05 },
      { x: 0, z: -28, scale: 1.35 }
    ],
    cragRocks: [
      { x: -15, z: 16, scale: 1.1 },
      { x: 15, z: 16, scale: 1.15 },
      { x: -24, z: -4, scale: 1.25 },
      { x: 24, z: -4, scale: 1.2 },
      { x: -10, z: -21, scale: 1.1 },
      { x: 10, z: -21, scale: 1.1 }
    ]
  },
  obsidian_spire: {
    id: "obsidian_spire",
    name: "Obsidian Spire",
    subtitle: "Volcanic Arcane Citadel",
    texturePath: "assets/textures/obsidian_floor.png",
    skyZenith: "#1c1238",
    skyHorizon: "#b0485c",
    skyGround: "#24142b",
    fogColor: 6041672,
    fogNear: 32,
    fogFar: 90,
    hemiSky: 16765408,
    hemiGround: 4533076,
    hemiIntensity: 1.35,
    sunColor: 16757642,
    sunIntensity: 2.35,
    spawnPos: { x: 0, z: 15 },
    finalBossPos: { x: 0, z: -18.5 },
    portals: [
      {
        id: "portal_obs_courtyard",
        label: "Portal: Sunlit Courtyard",
        targetRealm: "sunlit_courtyard",
        x: -12,
        z: 20,
        rotY: Math.PI - 0.35,
        color: 16043116
      },
      {
        id: "portal_obs_tempest",
        label: "Portal: Tempest Crags",
        targetRealm: "tempest_crags",
        x: 0,
        z: 22,
        rotY: Math.PI,
        color: 3718648
      },
      {
        id: "portal_obs_wilds",
        label: "Portal: Whispering Wilds",
        targetRealm: "whispering_wilds",
        x: 12,
        z: 20,
        rotY: Math.PI + 0.35,
        color: 4906624
      }
    ],
    npcs: [],
    enemies: [
      { id: "os_acolyte_1", templateId: "obsidian_acolyte", x: -12, z: 2, patrolRadius: 4.5 },
      { id: "os_acolyte_2", templateId: "obsidian_acolyte", x: 12, z: 2, patrolRadius: 4.5 },
      { id: "os_boss_malakor", templateId: "archon_boss", x: 0, z: -9, patrolRadius: 2.8 }
    ],
    shards: [
      { id: "shard_os_1", x: -15, z: -8 },
      { id: "shard_os_2", x: 15, z: -8 }
    ],
    trees: [],
    towers: [
      { x: -18, z: 10, scale: 1.2, monolith: true },
      { x: 18, z: 10, scale: 1.2, monolith: true },
      { x: -18, z: -12, scale: 1.35, monolith: true },
      { x: 18, z: -12, scale: 1.35, monolith: true },
      { x: 0, z: -26, scale: 1.5, monolith: true }
    ]
  }
};
function createInitialProgression(school) {
  const starterSchoolCards = {
    ember: ["ember_spark", "ember_spark", "cinder_lance", "cinder_lance"],
    frost: ["frost_shard", "frost_shard", "glacier_lance", "frost_barrier"],
    tempest: ["volt_jolt", "volt_jolt", "gale_strike", "gale_strike"],
    verdant: ["briar_bolt", "briar_bolt", "verdant_mend", "verdant_mend"],
    astral: ["ember_spark", "frost_shard", "volt_jolt", "briar_bolt"]
  };
  const baseUnlocked = SPELL_CARDS.filter((c) => !c.unlockSource && c.unlockLevel <= 1).map((c) => c.id);
  const deck = [
    ...starterSchoolCards[school],
    "arcane_blade",
    "arcane_blade",
    "aegis_ward",
    "aegis_ward",
    "shatter_hex",
    "verdant_mend"
  ];
  const quests = {};
  for (const q of QUEST_DEFS) {
    quests[q.id] = {
      questId: q.id,
      status: q.id === "q_academy_trial" ? "active" : "available",
      count: 0
    };
  }
  return {
    level: 1,
    xp: 0,
    xpToNext: 280,
    hp: 150,
    gold: 25,
    essence: 0,
    score: 0,
    battlesWon: 0,
    ownedGearIds: ["hat_novice", "robe_novice", "boots_novice", "staff_novice", "tome_novice"],
    equipped: {
      hat: "hat_novice",
      robe: "robe_novice",
      boots: "boots_novice",
      staff: "staff_novice",
      tome: "tome_novice"
    },
    unlockedCardIds: baseUnlocked,
    deckCardIds: deck,
    pet: {
      name: "Lumi",
      level: 1,
      xp: 0,
      xpToNext: 140,
      stats: {
        power: 0,
        guard: 0,
        crit: 0,
        pip: 0
      }
    },
    petSnacks: {
      star_berry: 1,
      ember_biscuit: 0,
      aether_tart: 0
    },
    quests,
    trackedQuestId: "q_academy_trial",
    collectedShards: [],
    ownedMountIds: ["flying_carpet"],
    selectedMountId: "flying_carpet",
    scalingBossesDefeated: 0,
    finalBossDefeated: false,
    visitedRealms: ["sunlit_courtyard"]
  };
}
function computeWorldCompletion(prog) {
  const doneQuests = Object.values(prog.quests).filter(
    (q) => q.status === "completed" || q.status === "turned_in"
  ).length;
  const questRatio = Math.min(1, doneQuests / Math.max(1, QUEST_DEFS.length - 1));
  const shardRatio = Math.min(1, prog.collectedShards.length / 8);
  const realmRatio = Math.min(1, (prog.visitedRealms?.length || 1) / 4);
  const levelRatio = Math.min(1, (prog.level - 1) / 8);
  const ratio = Math.min(1, questRatio * 0.45 + levelRatio * 0.25 + realmRatio * 0.15 + shardRatio * 0.15);
  const tier = Math.max(1, Math.min(6, 1 + Math.floor(ratio * 5.2)));
  const realmMainQuests = ["q_academy_trial", "q_wilds_phantoms", "q_stormlord_vanguard", "q_obsidian_crown"];
  const realmsConquered = realmMainQuests.filter((id) => {
    const s = prog.quests[id]?.status;
    return s === "completed" || s === "turned_in";
  }).length;
  const scaledBossLevel = Math.max(3, Math.min(12, prog.level + 1 + Math.floor(tier / 2)));
  const scaledBossHp = Math.round(320 + tier * 135 + prog.level * 55);
  const scaledBossSpellPower = Math.round(14 + (tier - 1) * 14 + prog.level * 5);
  const scaledBossDefense = Math.min(36, 10 + tier * 4);
  const scaledBossDeck = tier <= 2 ? ["cinder_lance", "gale_strike", "solar_flare", "arcane_blade", "shatter_hex", "frost_barrier", "verdant_mend"] : tier <= 4 ? ["solar_flare", "thunder_crest", "phoenix_nova", "aether_surge", "searing_hex", "glacial_fortress", "renewal_bloom"] : ["phoenix_nova", "storm_cataclysm", "sunfire_zenith", "aether_surge", "static_snare", "glacial_fortress", "ironbark_sanctuary"];
  return {
    ratio,
    tier,
    realmsConquered,
    scaledBossLevel,
    scaledBossHp,
    scaledBossSpellPower,
    scaledBossDefense,
    scaledBossDeck
  };
}
function computePlayerStats(prog) {
  let maxHp = 100 + (prog.level - 1) * 35;
  let spellPowerPct = (prog.level - 1) * 5;
  let powerPipChance = 32 + (prog.level - 1) * 5;
  let defensePct = 0;
  let critChancePct = 5;
  const slots = ["hat", "robe", "boots", "staff", "tome"];
  for (const slot of slots) {
    const item = GEAR_MAP[prog.equipped[slot]];
    if (item) {
      maxHp += item.bonusHp;
      spellPowerPct += item.bonusSpellPower;
      powerPipChance += item.bonusPowerPip;
      defensePct += item.bonusDefense;
    }
  }
  maxHp += prog.pet.level * 12;
  spellPowerPct += prog.pet.level * 3;
  powerPipChance += prog.pet.level * 3;
  const pStats = prog.pet.stats || { power: 0, guard: 0, crit: 0, pip: 0 };
  maxHp += pStats.guard * 4;
  spellPowerPct += pStats.power * 1;
  defensePct += Math.floor(pStats.guard * 0.5);
  critChancePct += Math.round(pStats.crit * 1.5);
  powerPipChance += pStats.pip * 1;
  return {
    maxHp,
    spellPowerPct,
    powerPipChance: Math.min(95, powerPipChance),
    defensePct: Math.min(50, defensePct),
    critChancePct: Math.min(60, critChancePct)
  };
}
function getCardUnlockLabel(card) {
  if (card.unlockHint) return card.unlockHint;
  return `Requires Wizard Lv. ${card.unlockLevel}`;
}

// src/world.ts
import * as THREE3 from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

// src/shaderWarmup.ts
import * as THREE from "three";
async function warmupShaders({
  renderer,
  scene,
  camera,
  composer,
  deferredObjects = [],
  textures = []
}) {
  const savedState = [];
  const liveVisibleLights = /* @__PURE__ */ new Set();
  scene.traverseVisible((obj) => {
    if (obj instanceof THREE.Light) liveVisibleLights.add(obj);
  });
  const stagingGroup = new THREE.Group();
  stagingGroup.name = "_ShaderWarmupStaging";
  for (const obj of deferredObjects) {
    if (!obj.parent) stagingGroup.add(obj);
  }
  if (stagingGroup.children.length > 0) scene.add(stagingGroup);
  const prevTarget = renderer.getRenderTarget();
  const usesOffscreenPass = composer !== void 0 && composer.passes.filter((pass) => pass.enabled).length > 1;
  try {
    scene.traverse((obj) => {
      if (obj instanceof THREE.Light) {
        if (obj.visible && !liveVisibleLights.has(obj)) {
          savedState.push({
            obj,
            visible: obj.visible,
            frustumCulled: obj.frustumCulled
          });
          obj.visible = false;
        }
        return;
      }
      if (obj instanceof THREE.Camera) return;
      if (!obj.visible || obj.frustumCulled) {
        savedState.push({
          obj,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled
        });
        obj.visible = true;
        obj.frustumCulled = false;
      }
    });
    for (const tex of textures) renderer.initTexture(tex);
    if (usesOffscreenPass && composer) {
      renderer.setRenderTarget(composer.readBuffer);
    }
    await renderer.compileAsync(scene, camera);
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);
    if (composer) composer.render();
    else renderer.render(scene, camera);
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  } finally {
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);
    for (const entry of savedState) {
      entry.obj.visible = entry.visible;
      entry.obj.frustumCulled = entry.frustumCulled;
    }
    if (stagingGroup.parent) {
      for (const child of [...stagingGroup.children]) stagingGroup.remove(child);
      scene.remove(stagingGroup);
    }
  }
}

// src/elementalAura.ts
import * as THREE2 from "three";
var AURA_PALETTES = {
  ember: {
    index: 0,
    primary: new THREE2.Color("#ff4814"),
    secondary: new THREE2.Color("#ffbe2e"),
    light: new THREE2.Color("#ff6b24")
  },
  frost: {
    index: 1,
    primary: new THREE2.Color("#00a8f3"),
    secondary: new THREE2.Color("#a5f3fc"),
    light: new THREE2.Color("#38bdf8")
  },
  tempest: {
    index: 2,
    primary: new THREE2.Color("#9333ea"),
    secondary: new THREE2.Color("#38bdf8"),
    light: new THREE2.Color("#a855f7")
  },
  verdant: {
    index: 3,
    primary: new THREE2.Color("#16a34a"),
    secondary: new THREE2.Color("#a3e635"),
    light: new THREE2.Color("#22c55e")
  },
  astral: {
    index: 4,
    primary: new THREE2.Color("#eab308"),
    secondary: new THREE2.Color("#a855f7"),
    light: new THREE2.Color("#f4cc6c")
  }
};
var PARTICLE_COUNT = 56;
var ElementalAuraSystem = class {
  root = new THREE2.Group();
  activeSchool = "ember";
  surgeSchool = "ember";
  castBoost = 0;
  transitionPulse = 0;
  time = 0;
  // Permanent soft point light (kept visible=true so WebGL2 active light count never changes)
  auraLight;
  // Ground glowing elemental sigil ring
  groundSigil;
  groundMat;
  // Swirling translucent elemental energy veil around torso
  veilMesh;
  veilMat;
  // Pre-allocated GPU point particle cloud (zero per-frame allocations)
  points;
  pointsGeo;
  pointsMat;
  positions;
  sizes;
  alphas;
  mixes;
  particles = [];
  // Reusable scratch colors to avoid GC pressure
  curPrimary = new THREE2.Color("#ff4814");
  curSecondary = new THREE2.Color("#ffbe2e");
  curLight = new THREE2.Color("#ff6b24");
  targetPrimary = new THREE2.Color("#ff4814");
  targetSecondary = new THREE2.Color("#ffbe2e");
  targetLight = new THREE2.Color("#ff6b24");
  constructor(initialSchool = "ember") {
    this.root.name = "WizardElementalAura";
    this.auraLight = new THREE2.PointLight(16739108, 1.5, 6.8, 2);
    this.auraLight.position.set(0, 1.15, 0);
    this.auraLight.castShadow = false;
    this.root.add(this.auraLight);
    const groundGeo = new THREE2.PlaneGeometry(2.85, 2.85);
    groundGeo.rotateX(-Math.PI / 2);
    this.groundMat = new THREE2.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE2.NormalBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      uniforms: {
        uTime: { value: 0 },
        uPrimary: { value: this.curPrimary.clone() },
        uSecondary: { value: this.curSecondary.clone() },
        uSchool: { value: 0 },
        uIntensity: { value: 1 },
        uCastBoost: { value: 0 }
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uPrimary;
        uniform vec3 uSecondary;
        uniform float uSchool;
        uniform float uIntensity;
        uniform float uCastBoost;
        varying vec2 vUv;

        float sq(float v) { return v * v; }

        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;

          float ang = atan(p.y, p.x);
          float pulse = 0.88 + 0.12 * sin(uTime * 3.2);
          float boost = 1.0 + uCastBoost * 0.9;

          // Base soft inner floor glow
          float softDisc = exp(-r * r * 3.6) * 0.32;
          float ringPattern = 0.0;
          float accentMix = 0.25;

          if (uSchool < 0.5) {
            // 0: EMBER \u2014 Flickering flame corona & rising heat tongues
            float wave = 0.045 * sin(ang * 7.0 - uTime * 5.2) + 0.028 * cos(ang * 11.0 + uTime * 6.8);
            float mainRing = exp(-sq((r - (0.64 + wave)) * 13.0));
            float innerRing = exp(-sq((r - (0.42 - wave * 0.6)) * 16.0)) * 0.6;
            float tongues = smoothstep(0.35, 0.95, sin(ang * 6.0 + uTime * 3.4) * 0.5 + 0.5) * smoothstep(0.95, 0.45, r) * 0.38;
            ringPattern = mainRing + innerRing + tongues;
            accentMix = clamp(mainRing * 0.65 + 0.15, 0.0, 1.0);
          } else if (uSchool < 1.5) {
            // 1: FROST \u2014 6-pointed hexagonal snowflake crystal ring
            float rot = ang + uTime * 0.45;
            float hex = abs(cos(rot * 3.0));
            float crystalR = 0.62 + 0.09 * pow(max(hex, 1e-4), 2.5);
            float mainRing = exp(-sq((r - crystalR) * 18.0));
            float innerHex = exp(-sq((r - (0.38 + 0.04 * hex)) * 20.0)) * 0.65;
            float spokes = pow(max(abs(cos(rot * 3.0)), 1e-4), 18.0) * smoothstep(0.18, 0.36, r) * smoothstep(0.78, 0.58, r) * 0.85;
            ringPattern = mainRing + innerHex + spokes;
            accentMix = clamp(spokes + mainRing * 0.45, 0.0, 1.0);
          } else if (uSchool < 2.5) {
            // 2: TEMPEST \u2014 Jagged high-frequency crackling storm arcs
            float jitter = sin(ang * 14.0 + floor(uTime * 16.0) * 1.7) * 0.055 + cos(ang * 23.0 - uTime * 14.0) * 0.03;
            float mainRing = exp(-sq((r - (0.64 + jitter)) * 18.0));
            float arc2 = exp(-sq((r - (0.48 - jitter * 1.15)) * 22.0)) * (0.45 + 0.55 * step(0.15, sin(uTime * 22.0 + ang * 3.0)));
            float flash = 0.82 + 0.25 * sin(uTime * 24.0);
            ringPattern = (mainRing + arc2) * flash;
            accentMix = clamp(arc2 * 0.9 + 0.15, 0.0, 1.0);
          } else if (uSchool < 3.5) {
            // 3: VERDANT \u2014 Flowing 5-petal botanical swirl & emerald dew halo
            float rot = ang - uTime * 0.65;
            float petal = 0.08 * sin(rot * 5.0);
            float mainRing = exp(-sq((r - (0.62 + petal)) * 14.0));
            float vine = exp(-sq((r - (0.44 - petal * 0.7)) * 16.0)) * 0.68;
            float dew = pow(max(0.5 + 0.5 * sin(rot * 5.0 + 1.57), 1e-4), 8.0) * exp(-sq((r - 0.72) * 14.0)) * 0.85;
            ringPattern = mainRing + vine + dew;
            accentMix = clamp(dew + vine * 0.4, 0.0, 1.0);
          } else {
            // 4: ASTRAL \u2014 Counter-rotating celestial compass & 8-pointed starlight rays
            float rotA = ang + uTime * 0.7;
            float rotB = ang - uTime * 0.95;
            float outerRing = exp(-sq((r - 0.68) * 19.0));
            float innerRing = exp(-sq((r - 0.46) * 20.0)) * 0.75;
            float starRays = pow(max(abs(cos(rotA * 4.0)), 1e-4), 14.0) * smoothstep(0.15, 0.42, r) * smoothstep(0.84, 0.56, r) * 0.9;
            float runes = smoothstep(0.3, 0.8, sin(rotB * 12.0)) * exp(-sq((r - 0.57) * 16.0)) * 0.7;
            ringPattern = outerRing + innerRing + starRays + runes;
            accentMix = clamp(runes * 0.85 + outerRing * 0.25, 0.0, 1.0);
          }

          // Expanding shockwave ring during spell cast boost
          float castWave = uCastBoost * exp(-sq((r - (1.0 - uCastBoost * 0.85)) * 12.0)) * 0.95;

          float edgeFade = smoothstep(1.0, 0.78, r);
          float alpha = (softDisc + ringPattern * 0.78 + castWave) * edgeFade * pulse * boost * uIntensity * 0.82;
          vec3 col = mix(uPrimary, uSecondary, accentMix) * (1.28 + uCastBoost * 0.55);

          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
        }
      `
    });
    this.groundSigil = new THREE2.Mesh(groundGeo, this.groundMat);
    this.groundSigil.position.y = 0.065;
    this.groundSigil.renderOrder = 2;
    this.groundSigil.frustumCulled = false;
    this.root.add(this.groundSigil);
    const veilGeo = new THREE2.CylinderGeometry(0.84, 1.06, 1.75, 28, 1, true);
    this.veilMat = new THREE2.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE2.DoubleSide,
      blending: THREE2.NormalBlending,
      uniforms: {
        uTime: { value: 0 },
        uPrimary: { value: this.curPrimary.clone() },
        uSecondary: { value: this.curSecondary.clone() },
        uSchool: { value: 0 },
        uIntensity: { value: 1 },
        uCastBoost: { value: 0 }
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uPrimary;
        uniform vec3 uSecondary;
        uniform float uSchool;
        uniform float uIntensity;
        uniform float uCastBoost;
        varying vec2 vUv;

        void main() {
          float y = vUv.y;
          float ang = vUv.x * 6.2831853;
          float verticalFade = smoothstep(0.0, 0.22, y) * smoothstep(1.0, 0.35, y);

          float ribbon = 0.0;
          if (uSchool < 0.5) {
            // Ember: rising flickering flame bands
            float s1 = sin(ang * 3.0 - y * 5.0 - uTime * 4.5);
            float s2 = sin(ang * 5.0 + y * 4.0 - uTime * 6.2);
            ribbon = smoothstep(0.2, 0.95, (s1 * 0.6 + s2 * 0.4) * 0.5 + 0.5);
          } else if (uSchool < 1.5) {
            // Frost: slow descending icy mist curtains
            float s1 = sin(ang * 4.0 + y * 4.5 + uTime * 1.8);
            float s2 = cos(ang * 6.0 - y * 3.0 + uTime * 1.2);
            ribbon = smoothstep(0.25, 0.92, (s1 * 0.55 + s2 * 0.45) * 0.5 + 0.5);
          } else if (uSchool < 2.5) {
            // Tempest: sharp crackling diagonal lightning bands
            float s1 = abs(sin(ang * 4.0 - y * 8.0 + uTime * 9.5));
            float bolt = pow(max(1.0 - s1, 1e-4), 5.0);
            float strobe = 0.65 + 0.35 * sin(uTime * 20.0 + ang * 2.0);
            ribbon = bolt * strobe * 1.35;
          } else if (uSchool < 3.5) {
            // Verdant: graceful intertwining upward vines/wisps
            float s1 = sin(ang * 2.0 - y * 6.0 - uTime * 2.4);
            float s2 = sin(ang * 3.0 + y * 5.0 - uTime * 1.9);
            ribbon = smoothstep(0.3, 0.95, (s1 * 0.55 + s2 * 0.45) * 0.5 + 0.5);
          } else {
            // Astral: dual counter-spiraling starlight ribbons
            float s1 = pow(max(0.5 + 0.5 * sin(ang * 2.0 - y * 7.0 - uTime * 2.8), 1e-4), 3.0);
            float s2 = pow(max(0.5 + 0.5 * sin(ang * 3.0 + y * 6.0 + uTime * 2.2), 1e-4), 3.0);
            ribbon = (s1 + s2) * 0.72;
          }

          float baseOp = 0.16 + uCastBoost * 0.38;
          float alpha = ribbon * verticalFade * baseOp * uIntensity;
          vec3 col = mix(uPrimary, uSecondary, clamp(y * 0.7 + uCastBoost * 0.25, 0.0, 1.0)) * (1.22 + uCastBoost * 0.65);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.75));
        }
      `
    });
    this.veilMesh = new THREE2.Mesh(veilGeo, this.veilMat);
    this.veilMesh.position.y = 0.92;
    this.veilMesh.renderOrder = 3;
    this.veilMesh.frustumCulled = false;
    this.root.add(this.veilMesh);
    this.positions = new Float32Array(PARTICLE_COUNT * 3);
    this.sizes = new Float32Array(PARTICLE_COUNT);
    this.alphas = new Float32Array(PARTICLE_COUNT);
    this.mixes = new Float32Array(PARTICLE_COUNT);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      this.particles.push(this.createInitialParticle(i));
    }
    this.pointsGeo = new THREE2.BufferGeometry();
    this.pointsGeo.setAttribute("position", new THREE2.BufferAttribute(this.positions, 3));
    this.pointsGeo.setAttribute("aSize", new THREE2.BufferAttribute(this.sizes, 1));
    this.pointsGeo.setAttribute("aAlpha", new THREE2.BufferAttribute(this.alphas, 1));
    this.pointsGeo.setAttribute("aMix", new THREE2.BufferAttribute(this.mixes, 1));
    this.pointsMat = new THREE2.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE2.NormalBlending,
      uniforms: {
        uPrimary: { value: this.curPrimary.clone() },
        uSecondary: { value: this.curSecondary.clone() },
        uSchool: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) }
      },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        attribute float aMix;
        uniform float uPixelRatio;
        varying float vAlpha;
        varying float vMix;
        void main() {
          vAlpha = aAlpha;
          vMix = aMix;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (195.0 / max(-mvPos.z, 1.2)), 3.0, 44.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uPrimary;
        uniform vec3 uSecondary;
        uniform float uSchool;
        varying float vAlpha;
        varying float vMix;

        void main() {
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float d = length(p);
          if (d > 1.0) discard;

          float shape = 0.0;
          if (uSchool > 0.5 && uSchool < 1.5) {
            // Frost: crisp diamond/snowflake glint
            float diamond = abs(p.x) + abs(p.y);
            float core = smoothstep(0.75, 0.0, diamond);
            float halo = exp(-d * d * 4.0) * 0.7;
            shape = max(core, halo);
          } else if (uSchool > 1.5 && uSchool < 2.5) {
            // Tempest: sharp electric spark cross + hot core
            float crossGlow = exp(-abs(p.x) * 7.5) * exp(-abs(p.y) * 2.2) + exp(-abs(p.y) * 7.5) * exp(-abs(p.x) * 2.2);
            shape = clamp(exp(-d * d * 5.8) + crossGlow * 0.5, 0.0, 1.0);
          } else if (uSchool > 3.5) {
            // Astral: 4-point twinkling star mote
            float star = exp(-abs(p.x) * 6.5) * exp(-abs(p.y) * 1.9) + exp(-abs(p.y) * 6.5) * exp(-abs(p.x) * 1.9);
            shape = clamp(exp(-d * d * 5.0) + star * 0.6, 0.0, 1.0);
          } else {
            // Ember & Verdant: luminous soft orb with bright center
            shape = exp(-d * d * 3.6);
          }

          vec3 col = mix(uPrimary, uSecondary, vMix);
          col = mix(col, vec3(1.0), smoothstep(0.36, 0.0, d) * 0.32);
          float alpha = shape * vAlpha;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col * 1.42, alpha);
        }
      `
    });
    this.points = new THREE2.Points(this.pointsGeo, this.pointsMat);
    this.points.renderOrder = 4;
    this.points.frustumCulled = false;
    this.root.add(this.points);
    this.setSchool(initialSchool, false);
    this.update(0.016, "title", 0, 0);
  }
  createInitialParticle(index) {
    const frac = index / PARTICLE_COUNT;
    const maxLife = 1.2 + Math.random() * 1.4;
    return {
      angle: frac * Math.PI * 2 + Math.random() * 0.5,
      radius: 0.45 + Math.random() * 0.72,
      height: Math.random() * 2.2,
      speed: 0.75 + Math.random() * 0.9,
      orbitSpeed: (0.7 + Math.random() * 1.1) * (index % 2 === 0 ? 1 : -1),
      phase: Math.random() * Math.PI * 2,
      life: Math.random() * maxLife,
      maxLife,
      size: 0.65 + Math.random() * 0.65,
      mix: Math.random(),
      seed: Math.random() * 100
    };
  }
  respawnParticle(p) {
    p.life = 0;
    p.maxLife = 1.1 + Math.random() * 1.35;
    p.angle = Math.random() * Math.PI * 2;
    p.phase = Math.random() * Math.PI * 2;
    p.mix = Math.random();
    p.size = 0.6 + Math.random() * 0.7;
    if (this.activeSchool === "ember") {
      p.radius = 0.35 + Math.random() * 0.68;
      p.height = 0.08 + Math.random() * 0.35;
      p.speed = 1.15 + Math.random() * 1.05;
      p.orbitSpeed = (0.45 + Math.random() * 0.8) * (Math.random() < 0.5 ? 1 : -1);
    } else if (this.activeSchool === "frost") {
      p.radius = 0.48 + Math.random() * 0.85;
      p.height = 1.65 + Math.random() * 0.95;
      p.speed = 0.42 + Math.random() * 0.45;
      p.orbitSpeed = 0.55 + Math.random() * 0.55;
    } else if (this.activeSchool === "tempest") {
      p.radius = 0.42 + Math.random() * 0.78;
      p.height = 0.35 + Math.random() * 1.75;
      p.speed = 1.4 + Math.random() * 1.5;
      p.orbitSpeed = (2.2 + Math.random() * 2.4) * (Math.random() < 0.5 ? 1 : -1);
      p.maxLife = 0.55 + Math.random() * 0.65;
    } else if (this.activeSchool === "verdant") {
      p.radius = 0.48 + Math.random() * 0.72;
      p.height = 0.15 + Math.random() * 0.55;
      p.speed = 0.62 + Math.random() * 0.55;
      p.orbitSpeed = 0.95 + Math.random() * 0.85;
    } else {
      p.radius = 0.65 + Math.random() * 0.55;
      p.height = 0.85 + Math.random() * 0.85;
      p.speed = 0.5 + Math.random() * 0.5;
      p.orbitSpeed = (1.1 + Math.random() * 0.9) * (Math.random() < 0.5 ? 1 : -1);
    }
  }
  setSchool(school, triggerPulse = false) {
    const changed = this.activeSchool !== school;
    this.activeSchool = school;
    this.surgeSchool = school;
    const pal = AURA_PALETTES[school];
    this.targetPrimary.copy(pal.primary);
    this.targetSecondary.copy(pal.secondary);
    this.targetLight.copy(pal.light);
    if (!triggerPulse) {
      this.curPrimary.copy(pal.primary);
      this.curSecondary.copy(pal.secondary);
      this.curLight.copy(pal.light);
    } else if (changed || triggerPulse) {
      this.transitionPulse = 0.65;
      for (let i = 0; i < this.particles.length; i++) {
        this.respawnParticle(this.particles[i]);
        this.particles[i].life = Math.random() * this.particles[i].maxLife * 0.75;
      }
    }
  }
  triggerCastSurge(castSchool, intensity = 1) {
    this.surgeSchool = castSchool;
    this.castBoost = Math.max(this.castBoost, Math.min(1.25, intensity));
  }
  getSchool() {
    return this.activeSchool;
  }
  update(dt, mode, riderHeightOffset = 0, moveSpeed = 0) {
    this.time += dt;
    if (this.castBoost > 0) {
      this.castBoost = Math.max(0, this.castBoost - dt * 1.15);
    }
    if (this.transitionPulse > 0) {
      this.transitionPulse = Math.max(0, this.transitionPulse - dt * 1.45);
    }
    const totalBoost = Math.min(1.35, this.castBoost + this.transitionPulse);
    const activePal = AURA_PALETTES[this.activeSchool];
    const surgePal = AURA_PALETTES[this.surgeSchool];
    const surgeMix = this.castBoost > 0.05 ? Math.min(1, this.castBoost * 1.1) : 0;
    this.targetPrimary.copy(activePal.primary).lerp(surgePal.primary, surgeMix);
    this.targetSecondary.copy(activePal.secondary).lerp(surgePal.secondary, surgeMix);
    this.targetLight.copy(activePal.light).lerp(surgePal.light, surgeMix);
    const colorLerp = Math.min(1, dt * 10);
    this.curPrimary.lerp(this.targetPrimary, colorLerp);
    this.curSecondary.lerp(this.targetSecondary, colorLerp);
    this.curLight.lerp(this.targetLight, colorLerp);
    const modeMult = mode === "battle" ? 1.2 : mode === "title" ? 1.14 : 1;
    const schoolIdx = surgeMix > 0.45 ? surgePal.index : activePal.index;
    const flicker = this.activeSchool === "tempest" ? 0.85 + 0.35 * Math.sin(this.time * 24) : this.activeSchool === "ember" ? 0.92 + 0.16 * Math.sin(this.time * 9.5) : 0.95 + 0.1 * Math.sin(this.time * 3.2);
    this.auraLight.color.copy(this.curLight);
    this.auraLight.intensity = (1.45 * modeMult + totalBoost * 2.5) * flicker;
    this.auraLight.position.y = 1.15 + riderHeightOffset;
    this.groundSigil.position.y = 0.065;
    const ringScale = 1 + totalBoost * 0.24 + (riderHeightOffset > 0.1 ? 0.16 : 0);
    this.groundSigil.scale.setScalar(ringScale);
    this.groundMat.uniforms.uTime.value = this.time;
    this.groundMat.uniforms.uPrimary.value.copy(this.curPrimary);
    this.groundMat.uniforms.uSecondary.value.copy(this.curSecondary);
    this.groundMat.uniforms.uSchool.value = schoolIdx;
    this.groundMat.uniforms.uIntensity.value = modeMult;
    this.groundMat.uniforms.uCastBoost.value = totalBoost;
    this.veilMesh.position.y = 0.92 + riderHeightOffset;
    const veilScale = 1 + totalBoost * 0.18;
    this.veilMesh.scale.set(veilScale, 1 + totalBoost * 0.12, veilScale);
    this.veilMat.uniforms.uTime.value = this.time;
    this.veilMat.uniforms.uPrimary.value.copy(this.curPrimary);
    this.veilMat.uniforms.uSecondary.value.copy(this.curSecondary);
    this.veilMat.uniforms.uSchool.value = schoolIdx;
    this.veilMat.uniforms.uIntensity.value = modeMult;
    this.veilMat.uniforms.uCastBoost.value = totalBoost;
    this.pointsMat.uniforms.uPrimary.value.copy(this.curPrimary);
    this.pointsMat.uniforms.uSecondary.value.copy(this.curSecondary);
    this.pointsMat.uniforms.uSchool.value = schoolIdx;
    const speedBoost = 1 + totalBoost * 1.65 + Math.min(0.45, moveSpeed * 0.04);
    const visualSchool = surgeMix > 0.45 ? this.surgeSchool : this.activeSchool;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const p = this.particles[i];
      p.life += dt * (1 + totalBoost * 0.6);
      if (p.life >= p.maxLife) {
        this.respawnParticle(p);
      }
      const tNorm = p.life / p.maxLife;
      const env = Math.sin(tNorm * Math.PI);
      let x = 0;
      let y = 0;
      let z = 0;
      let alpha = env * (0.72 + totalBoost * 0.28);
      let size = p.size * (0.8 + totalBoost * 0.45);
      let mixVal = p.mix;
      if (visualSchool === "ember") {
        p.height += p.speed * speedBoost * dt;
        p.angle += p.orbitSpeed * dt;
        const r = p.radius * (1 - tNorm * 0.22) + Math.sin(this.time * 7.5 + p.phase) * 0.09;
        x = Math.cos(p.angle) * r;
        z = Math.sin(p.angle) * r;
        y = p.height + riderHeightOffset;
        size *= 1.15 - tNorm * 0.55;
        mixVal = Math.max(0, 1 - tNorm * 1.15);
      } else if (visualSchool === "frost") {
        p.height -= p.speed * (0.75 + totalBoost * 0.6) * dt;
        p.angle += p.orbitSpeed * dt;
        const drift = Math.sin(this.time * 2.2 + p.phase) * 0.16;
        const r = p.radius + drift;
        x = Math.cos(p.angle) * r;
        z = Math.sin(p.angle) * r;
        y = Math.max(0.08, p.height) + riderHeightOffset;
        const twinkle = 0.65 + 0.35 * Math.sin(this.time * 6.5 + p.seed);
        alpha *= twinkle;
        mixVal = 0.35 + 0.65 * twinkle;
      } else if (visualSchool === "tempest") {
        p.angle += p.orbitSpeed * speedBoost * dt;
        const snap = Math.floor(this.time * 18 + p.seed);
        const jitterX = Math.sin(snap * 12.9898) * 0.16;
        const jitterY = Math.cos(snap * 78.233) * 0.16;
        const jitterZ = Math.sin(snap * 39.425) * 0.16;
        const r = p.radius * (0.9 + totalBoost * 0.28);
        x = Math.cos(p.angle) * r + jitterX;
        z = Math.sin(p.angle) * r + jitterZ;
        y = p.height + Math.sin(this.time * 9 + p.phase) * 0.2 + jitterY + riderHeightOffset;
        const strobe = Math.sin(this.time * 28 + p.seed) > -0.25 ? 1 : 0.22;
        alpha *= strobe;
        size *= 0.85 + 0.45 * strobe;
        mixVal = strobe > 0.5 ? 0.85 : 0.15;
      } else if (visualSchool === "verdant") {
        p.height += p.speed * speedBoost * 0.68 * dt;
        p.angle += p.orbitSpeed * dt;
        const sway = Math.sin(this.time * 3.1 + p.phase) * 0.22;
        const r = p.radius + sway;
        x = Math.cos(p.angle) * r;
        z = Math.sin(p.angle) * r;
        y = p.height + Math.cos(this.time * 2.5 + p.phase) * 0.14 + riderHeightOffset;
        const pulse = 0.72 + 0.28 * Math.sin(this.time * 4.5 + p.seed);
        alpha *= pulse;
        size *= 0.9 + 0.3 * pulse;
        mixVal = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(this.time * 3.2 + p.phase));
      } else {
        p.angle += p.orbitSpeed * speedBoost * dt;
        const tilt = i % 2 === 0 ? 0.48 : -0.48;
        const r = p.radius * (1 + totalBoost * 0.22);
        const cx = Math.cos(p.angle) * r;
        const cz = Math.sin(p.angle) * r;
        x = cx;
        z = cz;
        y = p.height + cx * tilt + Math.sin(this.time * 2 + p.phase) * 0.12 + riderHeightOffset;
        const twinkle = 0.55 + 0.45 * Math.sin(this.time * 8 + p.seed);
        alpha *= twinkle;
        size *= 0.85 + 0.5 * twinkle;
        mixVal = i % 3 === 0 ? 0.85 : 0.2;
      }
      const idx3 = i * 3;
      this.positions[idx3] = x;
      this.positions[idx3 + 1] = y;
      this.positions[idx3 + 2] = z;
      this.sizes[i] = size;
      this.alphas[i] = Math.min(1, alpha * modeMult);
      this.mixes[i] = mixVal;
    }
    this.pointsGeo.attributes.position.needsUpdate = true;
    this.pointsGeo.attributes.aSize.needsUpdate = true;
    this.pointsGeo.attributes.aAlpha.needsUpdate = true;
    this.pointsGeo.attributes.aMix.needsUpdate = true;
  }
  dispose() {
    this.groundSigil.geometry.dispose();
    this.groundMat.dispose();
    this.veilMesh.geometry.dispose();
    this.veilMat.dispose();
    this.pointsGeo.dispose();
    this.pointsMat.dispose();
  }
};

// src/world.ts
var GameWorld = class {
  renderer;
  scene;
  camera;
  composer;
  bloomPass;
  isMobileViewport;
  hemiLight;
  sunLight;
  rimLight;
  skyMat;
  groundMesh;
  groundTextures = {};
  // Loaded GLB templates
  wizardTemplate = null;
  petTemplate = null;
  enemyTemplates = {};
  propTemplates = {};
  mountTemplates = {};
  // Live actors
  playerRoot = new THREE3.Group();
  playerModel = null;
  playerMaterials = {};
  playerParts = {};
  playerShadow;
  playerAura = new ElementalAuraSystem("ember");
  // Mount state
  mountRoot = new THREE3.Group();
  mountModel = null;
  activeMountId = null;
  mountPopTimer = 0;
  mountTrailAccum = 0;
  stagLegs = {};
  petRoot = new THREE3.Group();
  petModel = null;
  petWingL = null;
  petWingR = null;
  // Realm dynamic group & GPU resource trackers
  realmGroup = new THREE3.Group();
  realmDisposables = [];
  scalingBossDisposables = [];
  portals = [];
  npcs = [];
  enemies = [];
  shards = [];
  colliders = [];
  stormSpireOrbs = [];
  pavilionRing = null;
  pavilionPet = null;
  finalBossAltarPos = null;
  finalBossSealRing = null;
  // Dynamic Scaling Rival Boss entity in the current realm
  scalingBoss = null;
  // Battle stage (supports 1 or 3 enemies)
  battleGroup = new THREE3.Group();
  battleEnemyModels = [];
  battleEnemyPositions = [new THREE3.Vector3(0, 0, -4.5)];
  battleRingMesh;
  battleWardMesh;
  battleEnemyPos = new THREE3.Vector3(0, 0, -4.5);
  battlePlayerPos = new THREE3.Vector3(0, 0, 4.5);
  // VFX pools & shared geometries
  sparkPool = [];
  projectilePool = [];
  activeProjectiles = [];
  contactShadowMat;
  sharedShadowGeo;
  // Reusable scratch vectors to eliminate per-frame GC allocations
  tmpVec1 = new THREE3.Vector3();
  tmpVec2 = new THREE3.Vector3();
  tmpVec3 = new THREE3.Vector3();
  // Player physics & camera state
  playerPos = new THREE3.Vector3(0, 0, 12);
  playerVelY = 0;
  playerYaw = Math.PI;
  isGrounded = true;
  camYaw = 0;
  camPitch = 0.34;
  camShake = 0;
  animTime = 0;
  playerCastAnim = 0;
  enemyHitFlash = 0;
  enemyHitIndex = 0;
  playerHitFlash = 0;
  currentRealm = "sunlit_courtyard";
  constructor(canvas) {
    this.isMobileViewport = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    this.renderer = new THREE3.WebGLRenderer({ canvas, antialias: false, powerPreference: "default" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobileViewport ? 1.25 : 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE3.SRGBColorSpace;
    this.renderer.toneMapping = THREE3.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE3.PCFShadowMap;
    this.scene = new THREE3.Scene();
    this.scene.fog = new THREE3.Fog(14271139, 36, 95);
    this.camera = new THREE3.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.2, 240);
    this.hemiLight = new THREE3.HemisphereLight(16774102, 4939338, 1.45);
    this.scene.add(this.hemiLight);
    this.sunLight = new THREE3.DirectionalLight(16773324, 2.5);
    this.sunLight.position.set(18, 32, 16);
    this.sunLight.castShadow = true;
    const shadowSize = this.isMobileViewport ? 512 : 1024;
    this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 95;
    this.sunLight.shadow.camera.left = -28;
    this.sunLight.shadow.camera.right = 28;
    this.sunLight.shadow.camera.top = 28;
    this.sunLight.shadow.camera.bottom = -28;
    this.sunLight.shadow.bias = -5e-4;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
    this.rimLight = new THREE3.DirectionalLight(10405375, 0.65);
    this.rimLight.position.set(-20, 14, -18);
    this.scene.add(this.rimLight);
    this.skyMat = new THREE3.ShaderMaterial({
      side: THREE3.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE3.Color("#2a5db0") },
        uHorizon: { value: new THREE3.Color("#f4c587") },
        uGround: { value: new THREE3.Color("#3d4f38") }
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(mat3(modelMatrix) * position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldDir;
        void main() {
          float h = clamp(vWorldDir.y, -1.0, 1.0);
          vec3 col = h >= 0.0
            ? mix(uHorizon, uZenith, pow(max(h, 1e-4), 0.55))
            : mix(uHorizon, uGround, pow(max(-h, 1e-4), 0.45));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `
    });
    const skyDome = new THREE3.Mesh(new THREE3.SphereGeometry(140, 24, 16), this.skyMat);
    skyDome.frustumCulled = false;
    this.scene.add(skyDome);
    this.sharedShadowGeo = new THREE3.PlaneGeometry(1, 1);
    this.sharedShadowGeo.rotateX(-Math.PI / 2);
    this.contactShadowMat = new THREE3.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      uniforms: { uOpacity: { value: 0.45 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float alpha = (1.0 - smoothstep(0.15, 1.0, d)) * uOpacity;
          gl_FragColor = vec4(0.04, 0.03, 0.08, alpha);
        }
      `
    });
    const groundGeo = new THREE3.CircleGeometry(42, 48);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE3.MeshStandardMaterial({ color: 16777215, roughness: 0.85, metalness: 0.05 });
    this.groundMesh = new THREE3.Mesh(groundGeo, groundMat);
    this.groundMesh.receiveShadow = true;
    this.scene.add(this.groundMesh);
    this.playerShadow = this.createContactShadow(1.3);
    this.playerRoot.add(this.playerShadow);
    this.playerRoot.add(this.playerAura.root);
    this.playerRoot.add(this.mountRoot);
    this.scene.add(this.playerRoot);
    this.scene.add(this.petRoot);
    this.scene.add(this.realmGroup);
    this.battleGroup.visible = false;
    const ringGeo = new THREE3.RingGeometry(5.6, 6.2, 48);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE3.MeshStandardMaterial({
      color: 16043116,
      emissive: 16043116,
      emissiveIntensity: 1.5,
      side: THREE3.DoubleSide,
      roughness: 0.3
    });
    this.battleRingMesh = new THREE3.Mesh(ringGeo, ringMat);
    this.battleRingMesh.position.y = 0.05;
    this.battleGroup.add(this.battleRingMesh);
    const innerGeo = new THREE3.RingGeometry(2.2, 2.4, 32);
    innerGeo.rotateX(-Math.PI / 2);
    const innerMesh = new THREE3.Mesh(innerGeo, ringMat);
    innerMesh.position.y = 0.05;
    this.battleGroup.add(innerMesh);
    const wardGeo = new THREE3.SphereGeometry(1.35, 20, 14);
    const wardMat = new THREE3.MeshStandardMaterial({
      color: 5032432,
      emissive: 5032432,
      emissiveIntensity: 1.2,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      roughness: 0.15
    });
    this.battleWardMesh = new THREE3.Mesh(wardGeo, wardMat);
    this.battleWardMesh.position.set(0, 1.15, 0);
    this.battleWardMesh.visible = false;
    this.playerRoot.add(this.battleWardMesh);
    this.scene.add(this.battleGroup);
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE3.Vector2(Math.max(1, Math.floor(window.innerWidth / 2)), Math.max(1, Math.floor(window.innerHeight / 2))),
      0.28,
      0.42,
      0.9
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());
    const sparkGeo = new THREE3.OctahedronGeometry(0.14, 0);
    for (let i = 0; i < 90; i++) {
      const mat = new THREE3.MeshBasicMaterial({
        color: 16755268,
        toneMapped: false
      });
      const mesh = new THREE3.Mesh(sparkGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.sparkPool.push({ mesh, mat, vel: new THREE3.Vector3(), life: 0, maxLife: 1 });
    }
    const projGeo = new THREE3.SphereGeometry(0.32, 12, 10);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE3.MeshBasicMaterial({
        color: 16755268,
        toneMapped: false
      });
      const mesh = new THREE3.Mesh(projGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.projectilePool.push({ mesh, mat, inUse: false });
    }
  }
  async loadAssets() {
    const gltfLoader = new GLTFLoader();
    const texLoader = new THREE3.TextureLoader();
    const [wizGltf, petGltf, enemiesGltf, propsGltf, mountsGltf, tCourt, tWilds, tTempest, tObs] = await Promise.all([
      gltfLoader.loadAsync("assets/models/wizard.glb"),
      gltfLoader.loadAsync("assets/models/pet.glb"),
      gltfLoader.loadAsync("assets/models/enemies.glb"),
      gltfLoader.loadAsync("assets/models/props.glb"),
      gltfLoader.loadAsync("assets/models/mounts.glb"),
      texLoader.loadAsync(REALM_CONFIGS.sunlit_courtyard.texturePath),
      texLoader.loadAsync(REALM_CONFIGS.whispering_wilds.texturePath),
      texLoader.loadAsync(REALM_CONFIGS.tempest_crags.texturePath),
      texLoader.loadAsync(REALM_CONFIGS.obsidian_spire.texturePath)
    ]);
    for (const tex of [tCourt, tWilds, tTempest, tObs]) {
      tex.colorSpace = THREE3.SRGBColorSpace;
      tex.wrapS = THREE3.RepeatWrapping;
      tex.wrapT = THREE3.RepeatWrapping;
      tex.repeat.set(14, 14);
      tex.anisotropy = 4;
    }
    this.groundTextures.sunlit_courtyard = tCourt;
    this.groundTextures.whispering_wilds = tWilds;
    this.groundTextures.tempest_crags = tTempest;
    this.groundTextures.obsidian_spire = tObs;
    this.wizardTemplate = wizGltf.scene;
    this.petTemplate = petGltf.scene;
    for (const child of enemiesGltf.scene.children) {
      this.enemyTemplates[child.name] = child;
    }
    for (const child of propsGltf.scene.children) {
      this.propTemplates[child.name] = child;
    }
    for (const child of mountsGltf.scene.children) {
      this.mountTemplates[child.name] = child;
    }
    this.setupPlayerAndPet();
    this.loadRealm("sunlit_courtyard", []);
    await warmupShaders({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      composer: this.composer,
      deferredObjects: Object.values(this.mountTemplates),
      textures: [tCourt, tWilds, tTempest, tObs]
    });
  }
  setupPlayerAndPet() {
    if (this.wizardTemplate) {
      this.playerModel = this.wizardTemplate.clone(true);
      this.playerModel.rotation.y = Math.PI;
      this.playerModel.traverse((obj) => {
        if (obj instanceof THREE3.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          const orig = obj.material;
          if (orig && orig.name) {
            if (!this.playerMaterials[orig.name]) {
              this.playerMaterials[orig.name] = orig.clone();
            }
            obj.material = this.playerMaterials[orig.name];
          }
        }
        if (obj.name) {
          this.playerParts[obj.name] = obj;
        }
      });
      this.playerRoot.add(this.playerModel);
    }
    if (this.petTemplate) {
      this.petModel = this.petTemplate.clone(true);
      this.petModel.rotation.y = Math.PI;
      this.petModel.traverse((obj) => {
        if (obj instanceof THREE3.Mesh) {
          obj.castShadow = true;
        }
        if (obj.name === "PetWingLPivot") this.petWingL = obj;
        if (obj.name === "PetWingRPivot") this.petWingR = obj;
      });
      this.petRoot.add(this.petModel);
      this.petRoot.position.set(1.3, 1.3, 12.5);
    }
  }
  setMountVisual(mountId, silent = false) {
    const prevId = this.activeMountId;
    this.activeMountId = mountId;
    while (this.mountRoot.children.length > 0) {
      this.mountRoot.remove(this.mountRoot.children[0]);
    }
    this.mountModel = null;
    this.stagLegs = {};
    if (mountId) {
      const def = MOUNT_MAP[mountId];
      const tpl = this.mountTemplates[def.modelName];
      if (tpl) {
        const clone = tpl.clone(true);
        clone.rotation.y = Math.PI;
        this.enableShadows(clone);
        clone.traverse((obj) => {
          if (obj.name === "StagLegFL" || obj.name === "StagLegFR" || obj.name === "StagLegBL" || obj.name === "StagLegBR") {
            this.stagLegs[obj.name] = obj;
          }
        });
        this.mountModel = clone;
        this.mountRoot.add(clone);
      }
      this.mountRoot.position.set(0, mountId === "flying_carpet" ? 0.52 : 0, 0);
      this.mountRoot.rotation.set(0, 0, 0);
      this.mountPopTimer = 0.28;
      if (this.playerModel) {
        this.playerModel.position.y = def.riderHeight;
      }
      this.playerShadow.scale.setScalar(mountId === "astral_stag" ? 1.55 : 1.35);
      if (!silent) {
        this.spawnSparks(this.playerPos.clone().add(new THREE3.Vector3(0, 0.9, 0)), def.trailColor, 26);
      }
    } else {
      if (this.playerModel) {
        this.playerModel.position.y = 0;
        this.playerModel.rotation.x = 0;
      }
      this.playerShadow.scale.setScalar(1);
      if (!silent && prevId) {
        const prevColor = MOUNT_MAP[prevId]?.trailColor ?? 16043116;
        this.spawnSparks(this.playerPos.clone().add(new THREE3.Vector3(0, 0.8, 0)), prevColor, 18);
      }
    }
  }
  applyWizardCustomization(custom, equippedRobeId, triggerPulse = false) {
    const school = SCHOOL_INFO[custom.school];
    this.playerAura.setSchool(custom.school, triggerPulse);
    const robeGear = equippedRobeId ? GEAR_MAP[equippedRobeId] : void 0;
    const robeHex = robeGear?.robeTint || custom.robeColor;
    if (this.playerMaterials.WizardRobeMat) {
      this.playerMaterials.WizardRobeMat.color.set(robeHex);
    }
    if (this.playerMaterials.WizardHoodInnerMat) {
      this.playerMaterials.WizardHoodInnerMat.color.set(robeHex).multiplyScalar(0.16);
    }
    if (this.playerMaterials.WizardSkinMat) {
      this.playerMaterials.WizardSkinMat.color.set(custom.skinColor);
    }
    if (this.playerMaterials.WizardHairMat) {
      this.playerMaterials.WizardHairMat.color.set(custom.hairColor);
    }
    if (this.playerMaterials.StaffOrbMat) {
      this.playerMaterials.StaffOrbMat.color.set(school.color);
      this.playerMaterials.StaffOrbMat.emissive.set(school.color);
      this.playerMaterials.StaffOrbMat.emissiveIntensity = 1.8;
    }
    if (this.playerParts.HatPointed) this.playerParts.HatPointed.visible = custom.hatStyle === "pointed";
    if (this.playerParts.HatHood) this.playerParts.HatHood.visible = custom.hatStyle === "hood";
    if (this.playerParts.HatCrown) this.playerParts.HatCrown.visible = custom.hatStyle === "crown";
    if (this.playerParts.WeaponStaff) {
      this.playerParts.WeaponStaff.visible = custom.weaponStyle === "staff" || custom.weaponStyle === "twin";
    }
    if (this.playerParts.WeaponTome) {
      this.playerParts.WeaponTome.visible = custom.weaponStyle === "tome" || custom.weaponStyle === "twin";
    }
  }
  loadRealm(realmId, collectedShards) {
    this.currentRealm = realmId;
    const cfg = REALM_CONFIGS[realmId];
    this.clearScalingBoss();
    for (const res of this.realmDisposables) {
      res.dispose();
    }
    this.realmDisposables.length = 0;
    while (this.realmGroup.children.length > 0) {
      this.realmGroup.remove(this.realmGroup.children[0]);
    }
    this.portals = [];
    this.npcs = [];
    this.enemies = [];
    this.shards = [];
    this.colliders = [];
    this.stormSpireOrbs = [];
    this.pavilionRing = null;
    this.pavilionPet = null;
    this.finalBossAltarPos = null;
    this.finalBossSealRing = null;
    this.skyMat.uniforms.uZenith.value.set(cfg.skyZenith);
    this.skyMat.uniforms.uHorizon.value.set(cfg.skyHorizon);
    this.skyMat.uniforms.uGround.value.set(cfg.skyGround);
    const fog = this.scene.fog;
    fog.color.setHex(cfg.fogColor);
    fog.near = cfg.fogNear;
    fog.far = cfg.fogFar;
    this.hemiLight.color.setHex(cfg.hemiSky);
    this.hemiLight.groundColor.setHex(cfg.hemiGround);
    this.hemiLight.intensity = cfg.hemiIntensity;
    this.sunLight.color.setHex(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;
    const gMat = this.groundMesh.material;
    const nextMap = this.groundTextures[realmId] || null;
    const mapPresenceChanged = Boolean(gMat.map) !== Boolean(nextMap);
    gMat.map = nextMap;
    if (mapPresenceChanged) gMat.needsUpdate = true;
    if (cfg.hasFountain && this.propTemplates.ArcaneFountain) {
      const f = this.propTemplates.ArcaneFountain.clone(true);
      this.enableShadows(f);
      f.position.set(0, 0, 0);
      this.realmGroup.add(f);
      this.colliders.push({ x: 0, z: 0, r: 3.1 });
    }
    if (cfg.petPavilionPos) {
      const px = cfg.petPavilionPos.x;
      const pz = cfg.petPavilionPos.z;
      const pavRingGeo = new THREE3.RingGeometry(2.8, 3.25, 36);
      pavRingGeo.rotateX(-Math.PI / 2);
      const pavRingMat = new THREE3.MeshStandardMaterial({
        color: 3718648,
        emissive: 3718648,
        emissiveIntensity: 1.5,
        side: THREE3.DoubleSide,
        roughness: 0.25
      });
      this.realmDisposables.push(pavRingGeo, pavRingMat);
      this.pavilionRing = new THREE3.Mesh(pavRingGeo, pavRingMat);
      this.pavilionRing.position.set(px, 0.05, pz);
      this.realmGroup.add(this.pavilionRing);
      if (this.propTemplates.CrystalCluster) {
        for (let i = 0; i < 4; i++) {
          const ang = i / 4 * Math.PI * 2 + Math.PI / 4;
          const cx = px + Math.cos(ang) * 3.1;
          const cz = pz + Math.sin(ang) * 3.1;
          const cObj = this.propTemplates.CrystalCluster.clone(true);
          cObj.scale.setScalar(0.65);
          cObj.position.set(cx, 0, cz);
          this.enableShadows(cObj);
          this.realmGroup.add(cObj);
        }
      }
      if (this.petTemplate) {
        const pDemo = this.petTemplate.clone(true);
        pDemo.scale.setScalar(0.95);
        pDemo.position.set(px + 1.35, 1.4, pz + 0.6);
        this.realmGroup.add(pDemo);
        this.pavilionPet = pDemo;
      }
    }
    if (cfg.finalBossPos) {
      const bx = cfg.finalBossPos.x;
      const bz = cfg.finalBossPos.z;
      this.finalBossAltarPos = new THREE3.Vector3(bx, 0, bz);
      const sealGeo = new THREE3.RingGeometry(3.4, 4.1, 44);
      sealGeo.rotateX(-Math.PI / 2);
      const sealMat = new THREE3.MeshStandardMaterial({
        color: 12616956,
        emissive: 12616956,
        emissiveIntensity: 1.85,
        side: THREE3.DoubleSide,
        roughness: 0.2
      });
      this.realmDisposables.push(sealGeo, sealMat);
      this.finalBossSealRing = new THREE3.Mesh(sealGeo, sealMat);
      this.finalBossSealRing.position.set(bx, 0.06, bz);
      this.realmGroup.add(this.finalBossSealRing);
      const bossTpl = this.enemyTemplates.EnemyRival;
      if (bossTpl) {
        const bObj = bossTpl.clone(true);
        bObj.scale.setScalar(1.55);
        bObj.position.set(bx, 0, bz);
        bObj.lookAt(0, 0, 15);
        this.enableShadows(bObj);
        this.realmGroup.add(bObj);
        this.realmGroup.add(this.createContactShadowAt(bx, bz, 2.4));
      }
      const m1Tpl = this.enemyTemplates.EnemyWisp;
      if (m1Tpl) {
        const m1 = m1Tpl.clone(true);
        m1.scale.setScalar(1.05);
        m1.position.set(bx - 2.6, 0, bz + 1.1);
        m1.lookAt(0, 0, 15);
        this.enableShadows(m1);
        this.realmGroup.add(m1);
      }
      const m2Tpl = this.enemyTemplates.EnemyStormElemental;
      if (m2Tpl) {
        const m2 = m2Tpl.clone(true);
        m2.scale.setScalar(1.05);
        m2.position.set(bx + 2.6, 0, bz + 1.1);
        m2.lookAt(0, 0, 15);
        this.enableShadows(m2);
        this.realmGroup.add(m2);
      }
    }
    const borderMat = new THREE3.MeshStandardMaterial({
      color: realmId === "tempest_crags" ? 3885419 : 6051694,
      roughness: 0.78
    });
    const pillarGeo = new THREE3.CylinderGeometry(0.45, 0.6, 2.2, 6);
    this.realmDisposables.push(borderMat, pillarGeo);
    for (let i = 0; i < 24; i++) {
      const ang = i / 24 * Math.PI * 2;
      const px = Math.cos(ang) * 35;
      const pz = Math.sin(ang) * 35;
      const p = new THREE3.Mesh(pillarGeo, borderMat);
      p.position.set(px, 1.1, pz);
      this.realmGroup.add(p);
    }
    for (const t of cfg.towers) {
      const tpl = t.monolith ? this.propTemplates.ObsidianMonolith : this.propTemplates.AcademyTower;
      if (!tpl) continue;
      const obj = tpl.clone(true);
      obj.position.set(t.x, 0, t.z);
      obj.scale.setScalar(t.scale);
      this.enableShadows(obj);
      this.realmGroup.add(obj);
      this.colliders.push({ x: t.x, z: t.z, r: 2.5 * t.scale });
    }
    for (const tr of cfg.trees) {
      const tpl = this.propTemplates.FantasyTree;
      if (!tpl) continue;
      const obj = tpl.clone(true);
      obj.position.set(tr.x, 0, tr.z);
      obj.scale.setScalar(tr.scale);
      obj.rotation.y = (tr.x * 0.7 + tr.z * 0.3) % (Math.PI * 2);
      this.enableShadows(obj);
      this.realmGroup.add(obj);
      this.colliders.push({ x: tr.x, z: tr.z, r: 1.1 * tr.scale });
    }
    if (cfg.stormSpires && this.propTemplates.StormSpire) {
      for (const sp of cfg.stormSpires) {
        const obj = this.propTemplates.StormSpire.clone(true);
        obj.position.set(sp.x, 0, sp.z);
        obj.scale.setScalar(sp.scale);
        obj.rotation.y = (sp.x * 0.4 + sp.z * 0.5) % (Math.PI * 2);
        obj.traverse((child) => {
          if (child.name === "StormSpireOrb") {
            this.stormSpireOrbs.push(child);
          }
        });
        this.enableShadows(obj);
        this.realmGroup.add(obj);
        this.colliders.push({ x: sp.x, z: sp.z, r: 1.8 * sp.scale });
      }
    }
    if (cfg.cragRocks && this.propTemplates.TempestCragRock) {
      for (const rk of cfg.cragRocks) {
        const obj = this.propTemplates.TempestCragRock.clone(true);
        obj.position.set(rk.x, 0, rk.z);
        obj.scale.setScalar(rk.scale);
        obj.rotation.y = (rk.x * 0.9 + rk.z * 0.6) % (Math.PI * 2);
        this.enableShadows(obj);
        this.realmGroup.add(obj);
        this.colliders.push({ x: rk.x, z: rk.z, r: 1.7 * rk.scale });
      }
    }
    for (const pDef of cfg.portals) {
      const tpl = this.propTemplates.SpirePortal;
      const root = new THREE3.Group();
      let vortexMesh = null;
      if (tpl) {
        const clone = tpl.clone(true);
        clone.traverse((c) => {
          if (c instanceof THREE3.Mesh && c.name === "PortalVortex") {
            const mat = c.material.clone();
            mat.color.setHex(pDef.color);
            mat.emissive.setHex(pDef.color);
            mat.emissiveIntensity = 1.9;
            mat.transparent = true;
            mat.opacity = 0.78;
            c.material = mat;
            this.realmDisposables.push(mat);
            vortexMesh = c;
          }
        });
        this.enableShadows(clone);
        root.add(clone);
      }
      root.position.set(pDef.x, 0, pDef.z);
      root.rotation.y = pDef.rotY;
      this.realmGroup.add(root);
      this.portals.push({ def: pDef, root, vortexMesh });
    }
    const sharedMarkerGeo = new THREE3.OctahedronGeometry(0.28, 0);
    this.realmDisposables.push(sharedMarkerGeo);
    for (const npcDef of cfg.npcs) {
      const root = new THREE3.Group();
      if (this.wizardTemplate) {
        const npcModel = this.wizardTemplate.clone(true);
        npcModel.rotation.y = Math.PI;
        npcModel.traverse((obj) => {
          if (obj instanceof THREE3.Mesh) {
            obj.castShadow = true;
            const orig = obj.material;
            if (orig && (orig.name === "WizardRobeMat" || orig.name === "StaffOrbMat")) {
              const m = orig.clone();
              if (m.name === "WizardRobeMat") m.color.set(npcDef.robeColor);
              if (m.name === "StaffOrbMat") {
                m.color.set(npcDef.isPetMaster ? "#38bdf8" : "#f4cc6c");
                m.emissive.set(npcDef.isPetMaster ? "#38bdf8" : "#f4cc6c");
              }
              obj.material = m;
              this.realmDisposables.push(m);
            }
          }
          if (obj.name === "HatHood" || obj.name === "HatCrown") obj.visible = false;
          if (obj.name === "WeaponTome") obj.visible = false;
        });
        root.add(npcModel);
      }
      root.add(this.createContactShadow(1.2));
      const markerColor = npcDef.isPetMaster ? 3718648 : 16043116;
      const markerMat = new THREE3.MeshStandardMaterial({
        color: markerColor,
        emissive: markerColor,
        emissiveIntensity: 1.7,
        roughness: 0.2
      });
      this.realmDisposables.push(markerMat);
      const markerMesh = new THREE3.Mesh(sharedMarkerGeo, markerMat);
      markerMesh.position.set(0, 2.9, 0);
      root.add(markerMesh);
      root.position.set(npcDef.x, 0, npcDef.z);
      root.lookAt(0, 0, 12);
      this.realmGroup.add(root);
      this.npcs.push({ def: npcDef, root, markerMesh, markerMat });
      this.colliders.push({ x: npcDef.x, z: npcDef.z, r: 0.8 });
    }
    const sharedAggroRingGeo = new THREE3.RingGeometry(1.7, 1.95, 28);
    sharedAggroRingGeo.rotateX(-Math.PI / 2);
    this.realmDisposables.push(sharedAggroRingGeo);
    for (const eSpawn of cfg.enemies) {
      const tplData = ENEMY_TEMPLATES[eSpawn.templateId];
      const modelTpl = tplData ? this.enemyTemplates[tplData.modelName] : null;
      const root = new THREE3.Group();
      if (modelTpl) {
        const clone = modelTpl.clone(true);
        clone.rotation.y = Math.PI;
        if (tplData?.isBoss) clone.scale.setScalar(1.35);
        this.enableShadows(clone);
        root.add(clone);
      }
      root.add(this.createContactShadow(tplData?.isBoss ? 2 : 1.4));
      const ringMat = new THREE3.MeshStandardMaterial({
        color: tplData ? SCHOOL_INFO[tplData.school].hex : 16733525,
        emissive: tplData ? SCHOOL_INFO[tplData.school].hex : 16733525,
        emissiveIntensity: 1.1,
        transparent: true,
        opacity: 0.5,
        side: THREE3.DoubleSide
      });
      this.realmDisposables.push(ringMat);
      const aggroRing = new THREE3.Mesh(sharedAggroRingGeo, ringMat);
      aggroRing.position.y = 0.04;
      root.add(aggroRing);
      root.position.set(eSpawn.x, 0, eSpawn.z);
      this.realmGroup.add(root);
      this.enemies.push({
        id: eSpawn.id,
        templateId: eSpawn.templateId,
        root,
        homeX: eSpawn.x,
        homeZ: eSpawn.z,
        patrolRadius: eSpawn.patrolRadius,
        angle: Math.random() * Math.PI * 2,
        speed: tplData?.isBoss ? 0.55 : 0.85,
        defeated: false,
        respawnTimer: 0,
        aggroRing
      });
    }
    for (const sh of cfg.shards) {
      const collected = collectedShards.includes(sh.id);
      const root = new THREE3.Group();
      if (this.propTemplates.CrystalCluster) {
        const clone = this.propTemplates.CrystalCluster.clone(true);
        clone.scale.setScalar(0.95);
        this.enableShadows(clone);
        root.add(clone);
      }
      root.position.set(sh.x, 0, sh.z);
      root.visible = !collected;
      this.realmGroup.add(root);
      this.shards.push({ id: sh.id, root, collected });
    }
    this.playerPos.set(cfg.spawnPos.x, 0, cfg.spawnPos.z);
    this.playerVelY = 0;
    this.isGrounded = true;
    this.playerYaw = Math.PI;
    this.camYaw = 0;
    this.playerRoot.position.copy(this.playerPos);
    this.petRoot.position.set(cfg.spawnPos.x + 1.3, 1.3, cfg.spawnPos.z + 0.5);
  }
  spawnScalingBoss(level, tier) {
    this.clearScalingBoss();
    const spots = [
      { x: -10, z: -2 },
      { x: 10, z: -4 },
      { x: -8, z: 9 },
      { x: 9, z: -12 }
    ];
    const spot = spots[Math.floor(Math.random() * spots.length)];
    const root = new THREE3.Group();
    const rawModel = this.enemyTemplates.EnemyRival;
    if (rawModel) {
      const clone = rawModel.clone(true);
      clone.rotation.y = Math.PI;
      clone.scale.setScalar(1.38);
      this.enableShadows(clone);
      root.add(clone);
    }
    root.add(this.createContactShadow(2.1));
    const beaconGeo = new THREE3.CylinderGeometry(0.45, 0.95, 18, 14, 1, true);
    const beaconMat = new THREE3.MeshStandardMaterial({
      color: 16281969,
      emissive: 15680580,
      emissiveIntensity: 1.8,
      transparent: true,
      opacity: 0.24,
      side: THREE3.DoubleSide,
      depthWrite: false
    });
    const beacon = new THREE3.Mesh(beaconGeo, beaconMat);
    beacon.position.y = 9;
    root.add(beacon);
    const ringGeo = new THREE3.RingGeometry(2.1, 2.45, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE3.MeshStandardMaterial({
      color: 15680580,
      emissive: 16281969,
      emissiveIntensity: 1.6,
      transparent: true,
      opacity: 0.72,
      side: THREE3.DoubleSide
    });
    const ring = new THREE3.Mesh(ringGeo, ringMat);
    ring.position.y = 0.06;
    root.add(ring);
    this.scalingBossDisposables.push(beaconGeo, beaconMat, ringGeo, ringMat);
    root.position.set(spot.x, 0, spot.z);
    this.realmGroup.add(root);
    this.tmpVec1.set(spot.x, 1.5, spot.z);
    this.spawnSparks(this.tmpVec1, 15680580, 32);
    this.scalingBoss = {
      id: `scaling_boss_${Date.now()}`,
      level,
      tier,
      root,
      beacon,
      homeX: spot.x,
      homeZ: spot.z,
      angle: 0,
      timeRemaining: 95
    };
  }
  clearScalingBoss() {
    if (this.scalingBoss) {
      this.realmGroup.remove(this.scalingBoss.root);
      this.scalingBoss = null;
    }
    if (this.scalingBossDisposables.length > 0) {
      for (const res of this.scalingBossDisposables) {
        res.dispose();
      }
      this.scalingBossDisposables.length = 0;
    }
  }
  enterBattleStage(enemyTemplateId, minionTemplateIds = []) {
    this.realmGroup.visible = false;
    this.battleGroup.visible = true;
    for (const m of this.battleEnemyModels) {
      this.battleGroup.remove(m);
    }
    this.battleEnemyModels = [];
    this.battleEnemyPositions = [];
    const allIds = [enemyTemplateId, ...minionTemplateIds];
    const positions = allIds.length > 1 ? [
      new THREE3.Vector3(0, 0, -5),
      new THREE3.Vector3(-3.1, 0, -3.5),
      new THREE3.Vector3(3.1, 0, -3.5)
    ] : [new THREE3.Vector3(0, 0, -4.5)];
    allIds.forEach((tplId, idx) => {
      const tpl = ENEMY_TEMPLATES[tplId] || ENEMY_TEMPLATES.courtyard_golem;
      const pos = positions[idx] || new THREE3.Vector3(0, 0, -4.5);
      this.battleEnemyPositions.push(pos);
      const rawModel = this.enemyTemplates[tpl.modelName];
      const holder = new THREE3.Group();
      if (rawModel) {
        const clone = rawModel.clone(true);
        clone.rotation.y = Math.PI;
        if (tpl.isFinalBoss) clone.scale.setScalar(1.5);
        else if (tpl.isBoss) clone.scale.setScalar(1.36);
        this.enableShadows(clone);
        holder.add(clone);
      }
      holder.add(this.createContactShadow(tpl.isBoss ? 2.1 : 1.5));
      holder.position.copy(pos);
      holder.lookAt(this.battlePlayerPos);
      this.battleGroup.add(holder);
      this.battleEnemyModels.push(holder);
    });
    this.playerRoot.position.copy(this.battlePlayerPos);
    this.playerRoot.rotation.y = Math.PI;
    this.petRoot.position.set(this.battlePlayerPos.x + 1.4, 1.4, this.battlePlayerPos.z + 0.4);
    this.petRoot.rotation.y = Math.PI;
  }
  setBattleEnemyAlive(index, alive) {
    const model = this.battleEnemyModels[index];
    if (model) model.visible = alive;
  }
  exitBattleStage(markEnemyId) {
    this.battleGroup.visible = false;
    this.realmGroup.visible = true;
    this.battleWardMesh.visible = false;
    for (const pr of this.activeProjectiles) {
      pr.slot.mesh.visible = false;
      pr.slot.inUse = false;
    }
    this.activeProjectiles.length = 0;
    if (markEnemyId) {
      if (this.scalingBoss && this.scalingBoss.id === markEnemyId) {
        this.clearScalingBoss();
      } else {
        const e = this.enemies.find((en) => en.id === markEnemyId);
        if (e) {
          e.defeated = true;
          e.respawnTimer = 28;
          e.root.visible = false;
        }
      }
    }
    this.playerRoot.position.copy(this.playerPos);
    this.playerRoot.rotation.y = this.playerYaw;
  }
  setWardVisual(active) {
    this.battleWardMesh.visible = active;
  }
  triggerSpellVfx(caster, card, missed, onImpact, enemyIndex = 0) {
    const color = SCHOOL_INFO[card.school].hex;
    const enemyPos = this.battleEnemyPositions[enemyIndex] || this.battleEnemyPos;
    const fromBase = caster === "player" ? this.battlePlayerPos : enemyPos;
    const toBase = caster === "player" ? enemyPos : this.battlePlayerPos;
    const from = new THREE3.Vector3(fromBase.x, fromBase.y + 1.4, fromBase.z);
    const to = new THREE3.Vector3(toBase.x, toBase.y + 1.4, toBase.z);
    if (caster === "player") {
      this.playerCastAnim = 0.55;
      this.playerAura.triggerCastSurge(card.school, missed ? 0.35 : 1.1);
      if (!missed) {
        this.spawnSparks(from, color, 14);
      }
    }
    if (card.type === "heal" || card.type === "ward" || card.type === "blade" || card.type === "utility") {
      this.spawnSparks(from, color, 26);
      onImpact();
      return;
    }
    if (missed) {
      this.spawnSparks(from, 11184810, 12);
      onImpact();
      return;
    }
    const slot = this.projectilePool.find((s) => !s.inUse);
    if (!slot) {
      this.spawnSparks(to, color, 24);
      onImpact();
      return;
    }
    slot.inUse = true;
    slot.mat.color.setHex(color).multiplyScalar(1.85);
    slot.mesh.position.copy(from);
    slot.mesh.visible = true;
    this.activeProjectiles.push({
      slot,
      start: from,
      end: to,
      t: 0,
      duration: 0.42,
      color,
      onImpact: () => {
        this.spawnSparks(to, color, 30);
        this.camShake = 0.28;
        if (caster === "player") {
          this.enemyHitFlash = 0.25;
          this.enemyHitIndex = enemyIndex;
        } else {
          this.playerHitFlash = 0.25;
        }
        onImpact();
      }
    });
  }
  spawnSparks(origin, colorHex, count) {
    let spawned = 0;
    for (const p of this.sparkPool) {
      if (p.life <= 0) {
        p.life = 0.55 + Math.random() * 0.45;
        p.maxLife = p.life;
        p.mesh.visible = true;
        p.mesh.position.copy(origin);
        const speed = 2.4 + Math.random() * 4.2;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.random() * Math.PI - Math.PI * 0.35;
        p.vel.set(Math.cos(theta) * Math.cos(phi) * speed, Math.abs(Math.sin(phi)) * speed + 1.2, Math.sin(theta) * Math.cos(phi) * speed);
        p.mat.color.setHex(colorHex).multiplyScalar(1.65);
        spawned++;
        if (spawned >= count) break;
      }
    }
  }
  projectToScreen(worldPos) {
    const v = this.tmpVec3.copy(worldPos).project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight
    };
  }
  getBattleTargetScreenPos(target, enemyIndex = 0) {
    const base = target === "player" ? this.battlePlayerPos : this.battleEnemyPositions[enemyIndex] || this.battleEnemyPos;
    this.tmpVec2.set(base.x, base.y + 2.2, base.z);
    return this.projectToScreen(this.tmpVec2);
  }
  update(dt, mode, moveSpeed, questMarkerStates) {
    this.animTime += dt;
    const isMounted = mode === "playing" && this.activeMountId !== null;
    const walkAmp = mode === "playing" && !isMounted ? Math.min(1, moveSpeed / 5.5) : 0;
    const stride = Math.sin(this.animTime * 10) * 0.55 * walkAmp;
    if (this.playerParts.LeftLegPivot) this.playerParts.LeftLegPivot.rotation.x = isMounted ? -0.18 : stride;
    if (this.playerParts.RightLegPivot) this.playerParts.RightLegPivot.rotation.x = isMounted ? -0.18 : -stride;
    if (this.playerCastAnim > 0) {
      this.playerCastAnim = Math.max(0, this.playerCastAnim - dt);
      const lift = Math.sin(this.playerCastAnim / 0.55 * Math.PI) * 1.35;
      if (this.playerParts.RightArmPivot) this.playerParts.RightArmPivot.rotation.x = -lift;
      if (this.playerParts.LeftArmPivot) this.playerParts.LeftArmPivot.rotation.x = -lift * 0.6;
    } else if (isMounted) {
      const sway = Math.sin(this.animTime * 4) * 0.08;
      if (this.playerParts.LeftArmPivot) this.playerParts.LeftArmPivot.rotation.x = -0.35 + sway;
      if (this.playerParts.RightArmPivot) this.playerParts.RightArmPivot.rotation.x = -0.35 - sway;
    } else {
      if (this.playerParts.LeftArmPivot) this.playerParts.LeftArmPivot.rotation.x = -stride * 0.6;
      if (this.playerParts.RightArmPivot) this.playerParts.RightArmPivot.rotation.x = stride * 0.6 - 0.12;
    }
    if (isMounted && this.activeMountId && this.mountModel) {
      const def = MOUNT_MAP[this.activeMountId];
      if (this.mountPopTimer > 0) {
        this.mountPopTimer = Math.max(0, this.mountPopTimer - dt);
        const p = 1 - this.mountPopTimer / 0.28;
        const popScale = 0.2 + 0.8 * Math.min(1, p * 1.15);
        this.mountRoot.scale.setScalar(popScale);
      } else {
        this.mountRoot.scale.setScalar(1);
      }
      const speedRatio = Math.min(1, moveSpeed / 9);
      if (this.activeMountId === "flying_carpet") {
        const hover = 0.52 + Math.sin(this.animTime * 3.4) * 0.14;
        this.mountRoot.position.y = hover;
        this.mountRoot.rotation.x = speedRatio * 0.12;
        this.mountRoot.rotation.z = Math.sin(this.animTime * 2.4) * 0.05;
        if (this.playerModel) {
          this.playerModel.position.y = hover + 0.16;
          this.playerModel.rotation.x = speedRatio * 0.08;
        }
      } else if (this.activeMountId === "astral_stag") {
        const gallopFreq = 12.5;
        const gallopAmp = 0.68 * speedRatio;
        const fSwing = Math.sin(this.animTime * gallopFreq) * gallopAmp;
        const bSwing = Math.sin(this.animTime * gallopFreq + Math.PI * 0.85) * gallopAmp;
        if (this.stagLegs.StagLegFL) this.stagLegs.StagLegFL.rotation.x = fSwing;
        if (this.stagLegs.StagLegFR) this.stagLegs.StagLegFR.rotation.x = fSwing * 0.85 + 0.08 * speedRatio;
        if (this.stagLegs.StagLegBL) this.stagLegs.StagLegBL.rotation.x = bSwing;
        if (this.stagLegs.StagLegBR) this.stagLegs.StagLegBR.rotation.x = bSwing * 0.85 - 0.08 * speedRatio;
        const bob = Math.abs(Math.sin(this.animTime * gallopFreq * 0.5)) * 0.16 * speedRatio;
        this.mountRoot.position.y = bob;
        this.mountRoot.rotation.x = -Math.cos(this.animTime * gallopFreq) * 0.06 * speedRatio;
        if (this.playerModel) {
          this.playerModel.position.y = def.riderHeight + bob;
          this.playerModel.rotation.x = speedRatio * 0.1;
        }
      }
      if (moveSpeed > 1.5) {
        this.mountTrailAccum += dt;
        if (this.mountTrailAccum >= 0.07) {
          this.mountTrailAccum = 0;
          this.tmpVec1.set(
            this.playerPos.x - Math.sin(this.playerYaw) * 0.9,
            this.playerPos.y + (this.activeMountId === "flying_carpet" ? 0.55 : 0.35),
            this.playerPos.z - Math.cos(this.playerYaw) * 0.9
          );
          this.spawnSparks(this.tmpVec1, def.trailColor, 1);
        }
      }
    }
    const riderHeightOffset = isMounted && this.playerModel ? this.playerModel.position.y : 0;
    this.playerAura.update(dt, mode, riderHeightOffset, moveSpeed);
    if (this.petWingL && this.petWingR) {
      const flap = Math.sin(this.animTime * 11) * 0.5;
      this.petWingL.rotation.z = flap;
      this.petWingR.rotation.z = -flap;
    }
    if (mode === "playing") {
      const petHeight = isMounted ? 2.15 : 1.25;
      this.tmpVec1.set(
        this.playerPos.x + Math.cos(this.playerYaw) * 1.45,
        this.playerPos.y + petHeight + Math.sin(this.animTime * 3.2) * 0.18,
        this.playerPos.z - Math.sin(this.playerYaw) * 1.45
      );
      this.petRoot.position.lerp(this.tmpVec1, Math.min(1, dt * 6.5));
      this.petRoot.rotation.y = this.playerYaw;
    } else if (mode === "title") {
      this.playerPos.set(0, 0, 12);
      this.playerRoot.position.set(-1.3, 0, 11.2);
      this.playerRoot.rotation.y = Math.sin(this.animTime * 0.55) * 0.45 + 0.35;
      this.petRoot.position.set(-2.6, 1.35 + Math.sin(this.animTime * 3) * 0.16, 11.6);
      this.petRoot.rotation.y = 0.45;
      this.camera.position.set(-0.3, 2.05, 16);
      this.camera.lookAt(-0.5, 1.25, 10.6);
    }
    if (mode === "playing" || mode === "title") {
      for (const p of this.portals) {
        if (p.vortexMesh) {
          p.vortexMesh.rotation.z = this.animTime * 1.2;
        }
      }
      for (const orb of this.stormSpireOrbs) {
        orb.rotation.y = this.animTime * 1.8;
      }
      for (const sh of this.shards) {
        if (!sh.collected) {
          sh.root.rotation.y = this.animTime * 1.4;
          sh.root.position.y = Math.sin(this.animTime * 2.5 + sh.root.position.x) * 0.12;
        }
      }
      if (this.pavilionRing) {
        this.pavilionRing.rotation.z = this.animTime * 0.45;
      }
      if (this.pavilionPet) {
        this.pavilionPet.position.y = 1.4 + Math.sin(this.animTime * 3.4) * 0.18;
        this.pavilionPet.rotation.y = this.animTime * 1.1;
      }
      if (this.finalBossSealRing) {
        this.finalBossSealRing.rotation.z = -this.animTime * 0.55;
      }
      if (this.scalingBoss) {
        this.scalingBoss.angle += dt * 0.55;
        const bx = this.scalingBoss.homeX + Math.cos(this.scalingBoss.angle) * 2.8;
        const bz = this.scalingBoss.homeZ + Math.sin(this.scalingBoss.angle) * 2.8;
        const dx = bx - this.scalingBoss.root.position.x;
        const dz = bz - this.scalingBoss.root.position.z;
        this.scalingBoss.root.position.x = bx;
        this.scalingBoss.root.position.z = bz;
        if (dx * dx + dz * dz > 1e-6) {
          this.scalingBoss.root.rotation.y = Math.atan2(dx, dz);
        }
        this.scalingBoss.beacon.rotation.y = this.animTime * 1.6;
        if (mode === "playing") {
          this.scalingBoss.timeRemaining -= dt;
          if (this.scalingBoss.timeRemaining <= 0) {
            this.clearScalingBoss();
          }
        }
      }
      for (const npc of this.npcs) {
        if (npc.def.isPetMaster) {
          npc.markerMesh.visible = true;
          npc.markerMesh.position.y = 2.85 + Math.sin(this.animTime * 3.5) * 0.14;
          npc.markerMesh.rotation.y = this.animTime * 2.2;
          npc.markerMat.color.setHex(3718648);
          npc.markerMat.emissive.setHex(3718648);
          continue;
        }
        const st = questMarkerStates[npc.def.id] || "none";
        npc.markerMesh.visible = st !== "none";
        npc.markerMesh.position.y = 2.85 + Math.sin(this.animTime * 3.5) * 0.14;
        npc.markerMesh.rotation.y = this.animTime * 2.2;
        if (st === "completed") {
          npc.markerMat.color.setHex(4906624);
          npc.markerMat.emissive.setHex(4906624);
        } else {
          npc.markerMat.color.setHex(16043116);
          npc.markerMat.emissive.setHex(16043116);
        }
      }
      for (const en of this.enemies) {
        if (en.defeated) {
          en.respawnTimer -= dt;
          if (en.respawnTimer <= 0) {
            en.defeated = false;
            en.root.visible = true;
          }
          continue;
        }
        en.angle += dt * en.speed * 0.55;
        const nx = en.homeX + Math.cos(en.angle) * en.patrolRadius;
        const nz = en.homeZ + Math.sin(en.angle) * en.patrolRadius;
        const dx = nx - en.root.position.x;
        const dz = nz - en.root.position.z;
        en.root.position.x = nx;
        en.root.position.z = nz;
        if (dx * dx + dz * dz > 1e-6) {
          en.root.rotation.y = Math.atan2(dx, dz);
        }
        en.aggroRing.rotation.y = this.animTime * 0.8;
      }
    }
    if (mode === "playing") {
      const dist = 7.4;
      const camX = this.playerPos.x + Math.sin(this.camYaw) * Math.cos(this.camPitch) * dist;
      const camY = this.playerPos.y + 2 + Math.sin(this.camPitch) * dist;
      const camZ = this.playerPos.z + Math.cos(this.camYaw) * Math.cos(this.camPitch) * dist;
      this.tmpVec1.set(camX, camY, camZ);
      this.camera.position.lerp(this.tmpVec1, Math.min(1, dt * 10));
      this.camera.lookAt(this.playerPos.x, this.playerPos.y + 1.45, this.playerPos.z);
      this.sunLight.position.set(this.playerPos.x + 16, 30, this.playerPos.z + 14);
      this.sunLight.target.position.copy(this.playerPos);
      this.sunLight.target.updateMatrixWorld();
    }
    if (mode === "battle") {
      this.battleRingMesh.rotation.y = this.animTime * 0.35;
      if (this.enemyHitFlash > 0) {
        this.enemyHitFlash = Math.max(0, this.enemyHitFlash - dt);
      }
      this.battleEnemyModels.forEach((model, idx) => {
        const basePos = this.battleEnemyPositions[idx] || this.battleEnemyPos;
        model.position.y = Math.sin(this.animTime * 2.4 + idx * 1.4) * 0.08;
        if (this.enemyHitFlash > 0 && this.enemyHitIndex === idx) {
          model.position.z = basePos.z - Math.sin(this.enemyHitFlash / 0.25 * Math.PI) * 0.45;
        } else {
          model.position.z = basePos.z;
        }
      });
      if (this.playerHitFlash > 0) {
        this.playerHitFlash = Math.max(0, this.playerHitFlash - dt);
        this.playerRoot.position.z = this.battlePlayerPos.z + Math.sin(this.playerHitFlash / 0.25 * Math.PI) * 0.4;
      } else {
        this.playerRoot.position.z = this.battlePlayerPos.z;
      }
      const sway = Math.sin(this.animTime * 0.45) * 0.7;
      let sx = 0;
      let sy = 0;
      if (this.camShake > 0) {
        this.camShake = Math.max(0, this.camShake - dt);
        sx = (Math.random() - 0.5) * this.camShake * 1.1;
        sy = (Math.random() - 0.5) * this.camShake * 0.9;
      }
      const multiOffset = this.battleEnemyModels.length > 1 ? 1.3 : 0;
      this.tmpVec1.set(6.4 + sway + sx, 4.3 + multiOffset * 0.35 + sy, 7.8 + multiOffset);
      this.camera.position.lerp(this.tmpVec1, Math.min(1, dt * 6));
      this.camera.lookAt(0, 1.25, -0.8);
    }
    for (let i = this.activeProjectiles.length - 1; i >= 0; i--) {
      const pr = this.activeProjectiles[i];
      pr.t += dt / pr.duration;
      if (pr.t >= 1) {
        pr.slot.mesh.visible = false;
        pr.slot.inUse = false;
        this.activeProjectiles.splice(i, 1);
        pr.onImpact();
      } else {
        pr.slot.mesh.position.lerpVectors(pr.start, pr.end, pr.t);
        pr.slot.mesh.position.y += Math.sin(pr.t * Math.PI) * 1.1;
        if (Math.random() < 0.65) {
          this.spawnSparks(pr.slot.mesh.position, pr.color, 1);
        }
      }
    }
    for (const p of this.sparkPool) {
      if (p.life > 0) {
        p.life -= dt;
        if (p.life <= 0) {
          p.mesh.visible = false;
        } else {
          p.mesh.position.addScaledVector(p.vel, dt);
          p.vel.y -= 5.2 * dt;
          const s = Math.max(0.05, p.life / p.maxLife);
          p.mesh.scale.setScalar(s);
          p.mesh.rotation.x += dt * 7;
          p.mesh.rotation.y += dt * 6;
        }
      }
    }
  }
  isContextLost() {
    return this.renderer.getContext().isContextLost();
  }
  handleContextRestored() {
    for (const tex of Object.values(this.groundTextures)) {
      if (tex) this.renderer.initTexture(tex);
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
  }
  render() {
    if (this.isContextLost()) return;
    this.composer.render();
  }
  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
  }
  createContactShadow(size) {
    const mesh = new THREE3.Mesh(this.sharedShadowGeo, this.contactShadowMat);
    mesh.scale.setScalar(size);
    mesh.position.y = 0.03;
    return mesh;
  }
  createContactShadowAt(x, z, size) {
    const m = this.createContactShadow(size);
    m.position.set(x, 0.03, z);
    return m;
  }
  enableShadows(root) {
    root.traverse((obj) => {
      if (obj instanceof THREE3.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
  }
};

// src/battle.ts
var BattleEngine = class {
  state = null;
  cb;
  actionTimer = 0;
  pendingAction = null;
  enemyTurnQueue = [];
  constructor(cb) {
    this.cb = cb;
  }
  startBattle(customization, prog, enemyTemplateId, enemyInstanceId) {
    const template = ENEMY_TEMPLATES[enemyTemplateId] || ENEMY_TEMPLATES.courtyard_golem;
    const stats = computePlayerStats(prog);
    const startHp = Math.max(Math.min(prog.hp, stats.maxHp), Math.round(stats.maxHp * 0.35));
    const player = {
      id: "player",
      name: customization.name || "Spellweaver",
      school: customization.school,
      hp: startHp,
      maxHp: stats.maxHp,
      pips: [this.rollPip(stats.powerPipChance), this.rollPip(stats.powerPipChance)],
      blades: [],
      wards: [],
      traps: [],
      spellPowerPct: stats.spellPowerPct,
      powerPipChance: stats.powerPipChance,
      defensePct: stats.defensePct,
      critChancePct: stats.critChancePct
    };
    const enemies = [];
    let scalingTier;
    if (template.isScalingBoss) {
      const comp = computeWorldCompletion(prog);
      scalingTier = comp.tier;
      const bossPipChance = Math.min(90, 42 + comp.tier * 8);
      const startPips = [this.rollPip(bossPipChance), this.rollPip(bossPipChance)];
      if (comp.tier >= 3) startPips.push(this.rollPip(bossPipChance));
      enemies.push({
        id: "enemy_0",
        templateId: template.id,
        name: `${template.name} (Lv.${comp.scaledBossLevel})`,
        school: template.school,
        hp: comp.scaledBossHp,
        maxHp: comp.scaledBossHp,
        pips: startPips,
        blades: [],
        wards: [],
        traps: [],
        spellPowerPct: comp.scaledBossSpellPower,
        powerPipChance: bossPipChance,
        defensePct: comp.scaledBossDefense,
        critChancePct: Math.min(30, 12 + comp.tier * 3),
        deckIds: comp.scaledBossDeck
      });
    } else {
      const enemyPipChance = Math.min(
        90,
        32 + template.level * 7 + (template.isFinalBoss ? 18 : template.isBoss ? 12 : 0)
      );
      const enemyStartPips = template.isFinalBoss ? [this.rollPip(75), this.rollPip(70), this.rollPip(60)] : template.isBoss ? [this.rollPip(65), this.rollPip(55)] : [this.rollPip(40), this.rollPip(25)];
      enemies.push({
        id: "enemy_0",
        templateId: template.id,
        name: template.name,
        school: template.school,
        hp: template.maxHp,
        maxHp: template.maxHp,
        pips: enemyStartPips,
        blades: [],
        wards: [],
        traps: [],
        spellPowerPct: 10 + (template.level - 1) * 11 + (template.isFinalBoss ? 22 : template.isBoss ? 14 : 0),
        powerPipChance: enemyPipChance,
        defensePct: template.isFinalBoss ? 26 : template.isBoss ? 18 : Math.min(18, template.level * 2),
        critChancePct: template.isFinalBoss ? 24 : template.isBoss ? 16 : Math.min(14, 5 + template.level),
        deckIds: template.deckIds
      });
      if (template.minions && template.minions.length > 0) {
        template.minions.forEach((minionId, idx) => {
          const mTpl = ENEMY_TEMPLATES[minionId];
          if (!mTpl) return;
          enemies.push({
            id: `enemy_${idx + 1}`,
            templateId: mTpl.id,
            name: mTpl.name,
            school: mTpl.school,
            hp: mTpl.maxHp,
            maxHp: mTpl.maxHp,
            pips: [this.rollPip(50), this.rollPip(40)],
            blades: [],
            wards: [],
            traps: [],
            spellPowerPct: 8 + (mTpl.level - 1) * 9,
            powerPipChance: Math.min(80, 30 + mTpl.level * 6),
            defensePct: 12,
            critChancePct: 12,
            isMinion: true,
            deckIds: mTpl.deckIds
          });
        });
      }
    }
    const deck = [...prog.deckCardIds];
    this.shuffle(deck);
    const introLog = enemies.length > 1 ? `${enemies[0].name} and ${enemies.length - 1} elemental minions surround you! Select a target & cast!` : `${enemies[0].name} challenges you! Choose a spell card.`;
    this.state = {
      active: true,
      enemyTemplateId: template.id,
      enemyInstanceId,
      turn: "player",
      round: 1,
      player,
      enemy: enemies[0],
      enemies,
      selectedTargetIndex: 0,
      emergencyWardUsed: false,
      scalingTier,
      isMultiEnemy: enemies.length > 1,
      drawPile: deck,
      hand: [],
      discardPile: [],
      log: introLog
    };
    this.drawToHand(5);
    this.pendingAction = null;
    this.enemyTurnQueue = [];
    this.actionTimer = 0;
    this.cb.onPlaySfx("card_draw");
    this.cb.onStateChange();
    return this.state;
  }
  selectTarget(index) {
    const st = this.state;
    if (!st || !st.active) return;
    if (index < 0 || index >= st.enemies.length) return;
    if (st.enemies[index].hp <= 0) return;
    st.selectedTargetIndex = index;
    st.enemy = st.enemies[index];
    this.cb.onPlaySfx("ui_click");
    this.cb.onStateChange();
  }
  ensureValidTarget() {
    const st = this.state;
    if (!st) return;
    if (st.enemies[st.selectedTargetIndex] && st.enemies[st.selectedTargetIndex].hp > 0) {
      st.enemy = st.enemies[st.selectedTargetIndex];
      return;
    }
    const nextAlive = st.enemies.findIndex((e) => e.hp > 0);
    if (nextAlive >= 0) {
      st.selectedTargetIndex = nextAlive;
      st.enemy = st.enemies[nextAlive];
    }
  }
  update(dt) {
    if (!this.state || !this.state.active) return;
    if (this.pendingAction) {
      this.actionTimer -= dt;
      if (this.actionTimer <= 0) {
        const fn = this.pendingAction;
        this.pendingAction = null;
        fn();
      }
    }
  }
  getEffectivePipCount(combatant, cardSchool) {
    let total = 0;
    for (const p of combatant.pips) {
      if (p.power && (cardSchool === combatant.school || cardSchool === "astral")) {
        total += 2;
      } else {
        total += 1;
      }
    }
    return total;
  }
  canAffordCard(combatant, card) {
    return this.getEffectivePipCount(combatant, card.school) >= card.pipCost;
  }
  spendPips(combatant, cost, cardSchool) {
    if (cost <= 0) return;
    let remaining = cost;
    const isSchoolMatch = cardSchool === combatant.school || cardSchool === "astral";
    if (isSchoolMatch) {
      for (let i = combatant.pips.length - 1; i >= 0 && remaining >= 2; i--) {
        if (combatant.pips[i].power) {
          combatant.pips.splice(i, 1);
          remaining -= 2;
        }
      }
    }
    for (let i = combatant.pips.length - 1; i >= 0 && remaining > 0; i--) {
      if (!combatant.pips[i].power) {
        combatant.pips.splice(i, 1);
        remaining -= 1;
      }
    }
    while (remaining > 0 && combatant.pips.length > 0) {
      const pip = combatant.pips.pop();
      remaining -= pip.power && isSchoolMatch ? 2 : 1;
    }
  }
  playPlayerCard(handIndex, prog) {
    const st = this.state;
    if (!st || !st.active || st.turn !== "player") return false;
    const cardId = st.hand[handIndex];
    const card = CARD_MAP[cardId];
    if (!card || !this.canAffordCard(st.player, card)) return false;
    this.ensureValidTarget();
    st.hand.splice(handIndex, 1);
    st.discardPile.push(cardId);
    this.spendPips(st.player, card.pipCost, card.school);
    st.turn = "animating";
    this.cb.onPlaySfx("card_play");
    this.resolvePlayerSpell(card, prog);
    return true;
  }
  passTurn(prog) {
    const st = this.state;
    if (!st || !st.active || st.turn !== "player") return false;
    st.turn = "animating";
    if (st.player.pips.length < 7) {
      st.player.pips.push(this.rollPip(st.player.powerPipChance));
    }
    this.drawToHand(6);
    st.log = "You channel focus, drawing a card and gathering an extra pip.";
    this.cb.onPlaySfx("card_draw");
    this.cb.onStateChange();
    this.schedule(0.7, () => this.beginEnemyPhase(prog));
    return true;
  }
  retreat() {
    if (!this.state) return;
    this.state.active = false;
    this.state = null;
    this.pendingAction = null;
    this.enemyTurnQueue = [];
    this.cb.onStateChange();
  }
  resolvePlayerSpell(card, prog) {
    const st = this.state;
    if (!st) return;
    const caster = st.player;
    const roll = Math.random() * 100;
    const missed = roll > card.accuracy;
    if (missed) {
      st.log = `${caster.name}'s ${card.name} fizzled!`;
      this.cb.onCastVfx("player", card, 0, true, st.selectedTargetIndex);
    } else if (card.type === "attack") {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      const bladeBonus = caster.blades.length > 0 ? caster.blades.shift() : 0;
      const targetIndices = card.aoe ? st.enemies.map((e, i) => e.hp > 0 ? i : -1).filter((i) => i >= 0) : [st.selectedTargetIndex];
      let totalDmg = 0;
      for (const idx of targetIndices) {
        const target = st.enemies[idx];
        if (!target || target.hp <= 0) continue;
        let dmg = card.power * (1 + caster.spellPowerPct / 100);
        if (bladeBonus > 0) dmg *= 1 + bladeBonus / 100;
        if (target.traps.length > 0) {
          const trap = target.traps.shift();
          dmg *= 1 + trap / 100;
        }
        if (target.wards.length > 0) {
          const ward = target.wards.shift();
          dmg *= 1 - ward / 100;
        }
        dmg *= 1 - target.defensePct / 100;
        if (isCrit) dmg *= 1.45;
        const finalDmg = Math.max(5, Math.round(dmg));
        target.hp = Math.max(0, target.hp - finalDmg);
        totalDmg += finalDmg;
        this.cb.onCastVfx("player", card, finalDmg, false, idx, isCrit);
      }
      if (card.bonusHeal) {
        const h = Math.round(card.bonusHeal * (1 + caster.spellPowerPct / 220));
        caster.hp = Math.min(caster.maxHp, caster.hp + h);
      }
      if (card.bonusWard) {
        caster.wards.push(card.bonusWard);
      }
      this.cb.onPlaySfx(`spell_${card.school === "astral" ? "tempest" : card.school}`);
      const critTag = isCrit ? " CRITICAL!" : "";
      st.log = card.aoe ? `${caster.name} unleashes ${card.name} hitting ALL foes (${totalDmg} total dmg)!${critTag}` : `${caster.name} casts ${card.name} for ${totalDmg} ${SCHOOL_INFO[card.school].name} damage!${critTag}`;
    } else if (card.type === "heal") {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      const healAmt = Math.round(card.power * (1 + caster.spellPowerPct / 200) * (isCrit ? 1.35 : 1));
      caster.hp = Math.min(caster.maxHp, caster.hp + healAmt);
      if (card.bonusWard) caster.wards.push(card.bonusWard);
      st.log = `${caster.name} casts ${card.name}, restoring +${healAmt} HP!${isCrit ? " CRITICAL!" : ""}`;
      this.cb.onPlaySfx("spell_verdant");
      this.cb.onCastVfx("player", card, healAmt, false, st.selectedTargetIndex, isCrit);
    } else if (card.type === "ward") {
      caster.wards.push(card.power);
      if (card.bonusHeal) {
        caster.hp = Math.min(caster.maxHp, caster.hp + card.bonusHeal);
      }
      if (card.drawCards) {
        this.drawToHand(Math.min(7, st.hand.length + card.drawCards));
      }
      st.log = `${caster.name} raises ${card.name} (-${card.power}% next incoming hit)!`;
      this.cb.onPlaySfx("shield_ward");
      this.cb.onCastVfx("player", card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === "blade") {
      caster.blades.push(card.power);
      st.log = `${caster.name} weaves ${card.name} (+${card.power}% next attack)!`;
      this.cb.onPlaySfx("shield_ward");
      this.cb.onCastVfx("player", card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === "trap") {
      const target = st.enemies[st.selectedTargetIndex];
      if (target) target.traps.push(card.power);
      st.log = `${caster.name} places ${card.name} (+${card.power}% next hit on ${target?.name || "foe"})!`;
      this.cb.onPlaySfx("card_play");
      this.cb.onCastVfx("player", card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === "utility") {
      const parts = [];
      if (card.bonusHeal) {
        const h = Math.round(card.bonusHeal * (1 + caster.spellPowerPct / 200));
        caster.hp = Math.min(caster.maxHp, caster.hp + h);
        parts.push(`+${h} HP`);
      }
      if (card.bonusWard) {
        caster.wards.push(card.bonusWard);
        parts.push(`-${card.bonusWard}% Ward`);
      }
      if (card.grantPips) {
        for (let i = 0; i < card.grantPips && caster.pips.length < 7; i++) {
          caster.pips.push(this.rollPip(Math.min(95, caster.powerPipChance + 20)));
        }
        parts.push(`+${card.grantPips} Pip${card.grantPips > 1 ? "s" : ""}`);
      }
      if (card.drawCards) {
        this.drawToHand(Math.min(7, st.hand.length + card.drawCards));
        parts.push(`+${card.drawCards} Card${card.drawCards > 1 ? "s" : ""}`);
      }
      st.log = `${caster.name} channels ${card.name}: ${parts.join(", ")}!`;
      this.cb.onPlaySfx("shield_ward");
      this.cb.onCastVfx("player", card, card.bonusHeal || card.bonusWard || card.grantPips || 1, false, st.selectedTargetIndex);
    }
    prog.hp = st.player.hp;
    this.ensureValidTarget();
    this.cb.onStateChange();
    const anyAlive = st.enemies.some((e) => e.hp > 0);
    if (!anyAlive) {
      st.turn = "victory";
      this.schedule(0.95, () => this.finishVictory(prog));
      return;
    }
    this.schedule(1, () => this.beginEnemyPhase(prog));
  }
  beginEnemyPhase(prog) {
    const st = this.state;
    if (!st || !st.active) return;
    this.enemyTurnQueue = st.enemies.map((e, idx) => e.hp > 0 ? idx : -1).filter((idx) => idx >= 0);
    this.runNextEnemyInQueue(prog);
  }
  runNextEnemyInQueue(prog) {
    const st = this.state;
    if (!st || !st.active) return;
    if (this.enemyTurnQueue.length === 0) {
      this.startNextPlayerRound();
      return;
    }
    const enemyIdx = this.enemyTurnQueue.shift();
    const enemy = st.enemies[enemyIdx];
    if (!enemy || enemy.hp <= 0) {
      this.runNextEnemyInQueue(prog);
      return;
    }
    st.turn = "enemy";
    if (enemy.pips.length < 7) {
      enemy.pips.push(this.rollPip(enemy.powerPipChance));
    }
    const deckIds = enemy.deckIds || ENEMY_TEMPLATES[st.enemyTemplateId]?.deckIds || ["ember_spark"];
    const deckCards = deckIds.map((id) => CARD_MAP[id]).filter((c) => Boolean(c));
    const playable = deckCards.filter((c) => this.canAffordCard(enemy, c));
    if (playable.length === 0) {
      st.log = `${enemy.name} gathers arcane energy...`;
      this.cb.onStateChange();
      this.schedule(0.65, () => this.runNextEnemyInQueue(prog));
      return;
    }
    const chosen = this.chooseEnemyAction(enemy, st.player, deckCards, playable);
    if (!chosen) {
      st.log = `${enemy.name} channels arcane focus, saving pips for a devastating spell...`;
      this.cb.onStateChange();
      this.schedule(0.65, () => this.runNextEnemyInQueue(prog));
      return;
    }
    this.spendPips(enemy, chosen.pipCost, chosen.school);
    this.resolveEnemySpell(enemyIdx, enemy, chosen, prog);
  }
  estimateEnemyAttackDamage(enemy, player, card) {
    let dmg = card.power * (1 + enemy.spellPowerPct / 100);
    if (enemy.blades.length > 0) dmg *= 1 + enemy.blades[0] / 100;
    if (player.traps.length > 0) dmg *= 1 + player.traps[0] / 100;
    if (player.wards.length > 0) dmg *= 1 - player.wards[0] / 100;
    dmg *= 1 - player.defensePct / 100;
    return Math.max(5, Math.round(dmg));
  }
  chooseEnemyAction(enemy, player, deckCards, playable) {
    const hpRatio = enemy.hp / Math.max(1, enemy.maxHp);
    const playerWard = player.wards.length > 0 ? player.wards[0] : 0;
    const playerHasHeavyThreat = player.blades.length > 0 || player.pips.length >= 4;
    const enemyEffectivePips = this.getEffectivePipCount(enemy, enemy.school);
    const maxDeckAttackCost = deckCards.filter((c) => c.type === "attack").reduce((mx, c) => Math.max(mx, c.pipCost), 0);
    const waitingForBigNuke = maxDeckAttackCost >= 4 && enemyEffectivePips < maxDeckAttackCost && enemyEffectivePips >= maxDeckAttackCost - 2;
    let bestCard = null;
    let bestScore = -999;
    for (const card of playable) {
      let score = 0;
      if (card.type === "attack") {
        const expectedDmg = this.estimateEnemyAttackDamage(enemy, player, card);
        if (expectedDmg >= player.hp) {
          score += 240 + expectedDmg;
        } else {
          score += expectedDmg * 0.95 + card.pipCost * 10;
          if ((enemy.blades.length > 0 || player.traps.length > 0) && card.pipCost >= 3) {
            score += 55 + card.pipCost * 8;
          }
          if (playerWard >= 45) {
            if (card.pipCost >= 4) {
              score -= 75;
            } else if (card.pipCost <= 2) {
              score += 32;
            }
          }
          if (waitingForBigNuke && card.pipCost <= 2 && playerWard < 45) {
            score -= 48;
          }
        }
      } else if (card.type === "heal") {
        if (hpRatio < 0.38) {
          score += 145 + (1 - hpRatio) * 60;
        } else if (hpRatio < 0.62) {
          score += 85;
        } else {
          score -= 60;
        }
        if (card.bonusWard && enemy.wards.length === 0) {
          score += 22;
        }
      } else if (card.type === "ward") {
        if (enemy.wards.length >= 2) {
          score -= 80;
        } else {
          score += enemy.wards.length === 0 ? 48 : 15;
          if (playerHasHeavyThreat) score += 45;
          if (hpRatio < 0.55) score += 35;
          if (card.bonusHeal && hpRatio < 0.75) score += 30;
          if (playerWard >= 45) score += 20;
        }
      } else if (card.type === "blade") {
        if (enemy.blades.length >= 2) {
          score -= 90;
        } else {
          score += enemy.blades.length === 0 ? 64 : 26;
          if (waitingForBigNuke) score += 42;
          if (playerWard >= 45) score += 35;
          if (card.pipCost === 0) score += 16;
        }
      } else if (card.type === "trap") {
        if (player.traps.length >= 2) {
          score -= 90;
        } else {
          score += player.traps.length === 0 ? 60 : 22;
          if (waitingForBigNuke) score += 38;
          if (playerWard >= 45) score += 30;
          if (card.pipCost === 0) score += 15;
        }
      } else if (card.type === "utility") {
        score += 50;
        if (card.grantPips && enemy.pips.length <= 4) score += 40;
        if (card.bonusHeal && hpRatio < 0.6) score += 55;
        if (card.bonusWard && enemy.wards.length === 0) score += 25;
      }
      score += Math.random() * 14;
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }
    if (waitingForBigNuke && bestCard && bestCard.type === "attack" && bestCard.pipCost <= 2 && bestScore < 42) {
      return null;
    }
    return bestCard;
  }
  resolveEnemySpell(enemyIdx, caster, card, prog) {
    const st = this.state;
    if (!st) return;
    const target = st.player;
    const roll = Math.random() * 100;
    const missed = roll > card.accuracy;
    let finalAmount = 0;
    if (missed) {
      st.log = `${caster.name}'s ${card.name} fizzled!`;
      this.cb.onCastVfx("enemy", card, 0, true, enemyIdx);
    } else if (card.type === "attack") {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      let dmg = card.power * (1 + caster.spellPowerPct / 100);
      if (caster.blades.length > 0) {
        const blade = caster.blades.shift();
        dmg *= 1 + blade / 100;
      }
      if (target.traps.length > 0) {
        const trap = target.traps.shift();
        dmg *= 1 + trap / 100;
      }
      if (target.wards.length > 0) {
        const ward = target.wards.shift();
        dmg *= 1 - ward / 100;
      }
      dmg *= 1 - target.defensePct / 100;
      if (isCrit) dmg *= 1.4;
      finalAmount = Math.max(6, Math.round(dmg));
      target.hp = Math.max(0, target.hp - finalAmount);
      if (card.bonusHeal) {
        const h = Math.round(card.bonusHeal * (1 + caster.spellPowerPct / 220));
        caster.hp = Math.min(caster.maxHp, caster.hp + h);
      }
      if (card.bonusWard) {
        caster.wards.push(card.bonusWard);
      }
      st.log = `${caster.name} casts ${card.name} for ${finalAmount} ${SCHOOL_INFO[card.school].name} damage!${isCrit ? " CRITICAL!" : ""}`;
      this.cb.onPlaySfx(`spell_${card.school === "astral" ? "tempest" : card.school}`);
      this.cb.onCastVfx("enemy", card, finalAmount, false, enemyIdx, isCrit);
    } else if (card.type === "heal") {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      finalAmount = Math.round(card.power * (1 + caster.spellPowerPct / 200) * (isCrit ? 1.3 : 1));
      caster.hp = Math.min(caster.maxHp, caster.hp + finalAmount);
      if (card.bonusWard) caster.wards.push(card.bonusWard);
      st.log = `${caster.name} casts ${card.name}, restoring +${finalAmount} HP!${isCrit ? " CRITICAL!" : ""}`;
      this.cb.onPlaySfx("spell_verdant");
      this.cb.onCastVfx("enemy", card, finalAmount, false, enemyIdx, isCrit);
    } else if (card.type === "ward") {
      caster.wards.push(card.power);
      if (card.bonusHeal) {
        caster.hp = Math.min(caster.maxHp, caster.hp + card.bonusHeal);
      }
      st.log = `${caster.name} raises ${card.name} (-${card.power}% next incoming hit)!`;
      this.cb.onPlaySfx("shield_ward");
      this.cb.onCastVfx("enemy", card, card.power, false, enemyIdx);
    } else if (card.type === "blade") {
      caster.blades.push(card.power);
      st.log = `${caster.name} weaves ${card.name} (+${card.power}% next attack)!`;
      this.cb.onPlaySfx("shield_ward");
      this.cb.onCastVfx("enemy", card, card.power, false, enemyIdx);
    } else if (card.type === "trap") {
      target.traps.push(card.power);
      st.log = `${caster.name} places ${card.name} (+${card.power}% next hit on you)!`;
      this.cb.onPlaySfx("card_play");
      this.cb.onCastVfx("enemy", card, card.power, false, enemyIdx);
    } else if (card.type === "utility") {
      if (card.bonusHeal) {
        const h = Math.round(card.bonusHeal * (1 + caster.spellPowerPct / 200));
        caster.hp = Math.min(caster.maxHp, caster.hp + h);
      }
      if (card.bonusWard) {
        caster.wards.push(card.bonusWard);
      }
      if (card.grantPips) {
        for (let i = 0; i < card.grantPips && caster.pips.length < 7; i++) {
          caster.pips.push(this.rollPip(Math.min(95, caster.powerPipChance + 15)));
        }
      }
      st.log = `${caster.name} channels ${card.name}!`;
      this.cb.onPlaySfx("shield_ward");
      this.cb.onCastVfx("enemy", card, card.bonusHeal || card.bonusWard || 1, false, enemyIdx);
    }
    if (!st.emergencyWardUsed && target.hp > 0 && target.hp / target.maxHp <= 0.25) {
      st.emergencyWardUsed = true;
      target.wards.push(50);
      st.log += " \u2605 Emergency Aegis Ward (-50%) activated!";
      this.cb.onPlaySfx("shield_ward");
    }
    prog.hp = st.player.hp;
    this.cb.onStateChange();
    if (st.player.hp <= 0) {
      st.turn = "defeat";
      this.schedule(0.95, () => this.finishDefeat(prog));
      return;
    }
    this.schedule(0.95, () => this.runNextEnemyInQueue(prog));
  }
  startNextPlayerRound() {
    const st = this.state;
    if (!st || !st.active) return;
    st.round += 1;
    st.turn = "player";
    if (st.player.pips.length < 7) {
      st.player.pips.push(this.rollPip(st.player.powerPipChance));
    }
    this.drawToHand(5);
    this.ensureValidTarget();
    st.log = `Round ${st.round} \u2014 Select a Spell Card from your Grimoire!`;
    this.cb.onPlaySfx("card_draw");
    this.cb.onStateChange();
  }
  finishVictory(prog) {
    const st = this.state;
    if (!st) return;
    const template = ENEMY_TEMPLATES[st.enemyTemplateId] || ENEMY_TEMPLATES.courtyard_golem;
    const scaleMult = template.isScalingBoss ? 1 + ((st.scalingTier || 1) - 1) * 0.22 : 1;
    const xpGain = Math.round(template.xpReward * scaleMult);
    const goldGain = Math.round(template.goldReward * scaleMult);
    const essGain = Math.round(template.essenceReward * scaleMult);
    const petXpGain = Math.round(template.petXpReward * scaleMult);
    const lines = [];
    prog.battlesWon += 1;
    prog.xp += xpGain;
    prog.gold += goldGain;
    prog.essence += essGain;
    prog.score += xpGain * 10 + goldGain * 5;
    const titleName = st.isMultiEnemy ? `${template.name} & Minions` : st.enemies[0].name;
    lines.push(`Victory over ${titleName}!`);
    lines.push(`+${xpGain} XP \xB7 +${goldGain} Gold \xB7 +${essGain} Astral Essence`);
    if (template.snackDropId) {
      const dropChance = template.isBoss ? 0.75 : 0.35;
      if (Math.random() < dropChance) {
        const snackCount = template.isFinalBoss ? 2 : 1;
        prog.petSnacks[template.snackDropId] = (prog.petSnacks[template.snackDropId] || 0) + snackCount;
        const sDef = PET_SNACK_MAP[template.snackDropId];
        lines.push(`\u2726 Pet Snack Loot: +${snackCount}x ${sDef.name}!`);
      }
    }
    prog.pet.xp += petXpGain;
    lines.push(`Companion ${prog.pet.name} gained +${petXpGain} Pet XP!`);
    while (prog.pet.xp >= prog.pet.xpToNext) {
      prog.pet.xp -= prog.pet.xpToNext;
      prog.pet.level += 1;
      prog.pet.xpToNext = Math.round(prog.pet.xpToNext * 1.65);
      lines.push(`\u2605 ${prog.pet.name} reached Pet Level ${prog.pet.level}! (+HP, +Spell Power, +Power Pip%)`);
    }
    if (template.isScalingBoss) {
      prog.scalingBossesDefeated = (prog.scalingBossesDefeated || 0) + 1;
      const unlockOrder = ["rival_eclipse", "astral_supernova"];
      const toUnlock = unlockOrder[Math.min(prog.scalingBossesDefeated - 1, unlockOrder.length - 1)];
      if (toUnlock && !prog.unlockedCardIds.includes(toUnlock)) {
        prog.unlockedCardIds.push(toUnlock);
        prog.deckCardIds.push(toUnlock);
        const cDef = CARD_MAP[toUnlock];
        if (cDef) lines.push(`\u2605 UNIQUE BOSS SPELL UNLOCKED: ${cDef.name}!`);
      }
    }
    if (template.isFinalBoss) {
      prog.finalBossDefeated = true;
      for (const cid of template.rewardCardIds || []) {
        if (!prog.unlockedCardIds.includes(cid)) {
          prog.unlockedCardIds.push(cid);
          prog.deckCardIds.push(cid);
          const cDef = CARD_MAP[cid];
          if (cDef) lines.push(`\u2605 LEGENDARY SOVEREIGN SPELL UNLOCKED: ${cDef.name}!`);
        }
      }
    }
    const unownedDrops = template.dropGearIds.filter((id) => !prog.ownedGearIds.includes(id));
    const gearDropChance = template.isFinalBoss ? 0.65 : template.isBoss ? 0.45 : 0.2;
    if (unownedDrops.length > 0 && Math.random() < gearDropChance) {
      const dropId = unownedDrops[Math.floor(Math.random() * unownedDrops.length)];
      prog.ownedGearIds.push(dropId);
      const gear = GEAR_MAP[dropId];
      if (gear) {
        lines.push(`\u2726 Loot Drop: ${gear.name} (${gear.rarity} ${gear.slot})!`);
      }
    }
    let leveledUp = false;
    while (prog.xp >= prog.xpToNext) {
      prog.xp -= prog.xpToNext;
      prog.level += 1;
      prog.xpToNext = Math.round(prog.xpToNext * 1.65);
      leveledUp = true;
      for (const c of SPELL_CARDS) {
        if (!c.unlockSource && c.unlockLevel <= prog.level && !prog.unlockedCardIds.includes(c.id)) {
          prog.unlockedCardIds.push(c.id);
          lines.push(`\u2726 Level ${prog.level} Spell Unlocked: ${c.name} (${SCHOOL_INFO[c.school].name})!`);
        }
      }
    }
    const updatedStats = computePlayerStats(prog);
    if (leveledUp) {
      prog.hp = updatedStats.maxHp;
      lines.push(`\u2605 LEVEL UP! You are now Level ${prog.level} (Max HP ${updatedStats.maxHp})!`);
      this.cb.onPlaySfx("level_up");
    } else {
      prog.hp = Math.min(updatedStats.maxHp, prog.hp + Math.round(updatedStats.maxHp * 0.1));
      this.cb.onPlaySfx("quest_complete");
    }
    for (const q of QUEST_DEFS) {
      const qp = prog.quests[q.id];
      if (qp && qp.status === "active") {
        if ((q.objectiveType === "defeat_enemy" || q.objectiveType === "defeat_boss") && q.targetId === template.id) {
          qp.count = Math.min(q.targetCount, qp.count + 1);
          if (qp.count >= q.targetCount) {
            qp.status = "completed";
            lines.push(`\u2713 Quest Ready to Turn In: ${q.title}!`);
          }
        }
      }
    }
    st.active = false;
    this.state = null;
    this.cb.onBattleFinished(true, lines);
  }
  finishDefeat(prog) {
    const st = this.state;
    if (!st) return;
    const stats = computePlayerStats(prog);
    prog.hp = stats.maxHp;
    const lines = [
      `You were overwhelmed by ${st.enemies[0].name}!`,
      "The Astral Spire returns you safely to the Courtyard with restored Health.",
      "Train your companion at the Pet Pavilion, equip stronger gear, or refine your Spell Deck before trying again."
    ];
    st.active = false;
    this.state = null;
    this.cb.onBattleFinished(false, lines);
  }
  drawToHand(targetSize) {
    const st = this.state;
    if (!st) return;
    while (st.hand.length < targetSize) {
      if (st.drawPile.length === 0) {
        if (st.discardPile.length === 0) break;
        st.drawPile = [...st.discardPile];
        st.discardPile = [];
        this.shuffle(st.drawPile);
      }
      const next = st.drawPile.pop();
      if (next) st.hand.push(next);
    }
  }
  rollPip(powerChance) {
    return { power: Math.random() * 100 < powerChance };
  }
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }
  schedule(delay, fn) {
    this.actionTimer = delay;
    this.pendingAction = fn;
  }
};

// src/petMinigames.ts
var PET_MINIGAMES = [
  {
    id: "rune_catch",
    title: "Rune Catch",
    subtitle: "Guide your familiar to catch falling elemental runes while dodging dark void sparks!",
    statFocus: "power",
    statLabel: "+Bonus Power & Guard",
    controlsHint: "Drag / Mouse or A/D / Arrows",
    accent: "#ff6b35"
  },
  {
    id: "astral_dance",
    title: "Astral Dance",
    subtitle: "Watch the 4 elemental crystals chime, then mirror the dance sequence with your familiar!",
    statFocus: "pip",
    statLabel: "+Bonus Pip Mastery & Power",
    controlsHint: "Tap / Click Orbs or Keys 1\u20134",
    accent: "#b366ff"
  },
  {
    id: "target_dash",
    title: "Target Dash",
    subtitle: "Tap glowing arcane rings to dash your familiar through targets before they fade. Avoid mines!",
    statFocus: "crit",
    statLabel: "+Bonus Crit & Guard",
    controlsHint: "Click / Tap Glowing Targets",
    accent: "#4cc9f0"
  }
];
var PetMinigameRunner = class {
  canvas;
  ctx;
  minigameId;
  petName;
  onSfx;
  onFinish;
  rafId = null;
  lastTime = 0;
  disposed = false;
  finished = false;
  width = 560;
  height = 320;
  score = 0;
  timeLeft = 20;
  animTime = 0;
  particles = [];
  // Shared familiar position
  petX = 280;
  petY = 250;
  petTargetX = 280;
  petTargetY = 250;
  keys = /* @__PURE__ */ new Set();
  // Rune Catch state
  fallingItems = [];
  spawnTimer = 0;
  streak = 0;
  // Astral Dance state
  danceOrbs = [
    { x: 140, y: 115, color: "#ff6b35", label: "1", flash: 0 },
    { x: 420, y: 115, color: "#4cc9f0", label: "2", flash: 0 },
    { x: 140, y: 235, color: "#b366ff", label: "3", flash: 0 },
    { x: 420, y: 235, color: "#4ade80", label: "4", flash: 0 }
  ];
  danceRound = 1;
  danceSequence = [];
  danceShowIdx = 0;
  danceShowTimer = 0.7;
  dancePhase = "showing";
  danceInputIdx = 0;
  danceMistakes = 0;
  danceBanner = "Watch the runes...";
  // Target Dash state
  dashTargets = [];
  dashSpawnTimer = 0;
  dashTrail = [];
  // Bound event listeners for clean teardown
  boundKeyDown;
  boundKeyUp;
  boundPointerMove;
  boundPointerDown;
  constructor(canvas, minigameId, petName, onSfx, onFinish) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.minigameId = minigameId;
    this.petName = petName;
    this.onSfx = onSfx;
    this.onFinish = onFinish;
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.boundKeyDown = (e) => this.handleKeyDown(e);
    this.boundKeyUp = (e) => this.keys.delete(e.code);
    this.boundPointerMove = (e) => this.handlePointerMove(e);
    this.boundPointerDown = (e) => this.handlePointerDown(e);
    window.addEventListener("keydown", this.boundKeyDown);
    window.addEventListener("keyup", this.boundKeyUp);
    this.canvas.addEventListener("pointermove", this.boundPointerMove);
    this.canvas.addEventListener("pointerdown", this.boundPointerDown);
    this.initGame();
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }
  dispose() {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener("keydown", this.boundKeyDown);
    window.removeEventListener("keyup", this.boundKeyUp);
    this.canvas.removeEventListener("pointermove", this.boundPointerMove);
    this.canvas.removeEventListener("pointerdown", this.boundPointerDown);
  }
  initGame() {
    this.score = 0;
    this.particles = [];
    if (this.minigameId === "rune_catch") {
      this.timeLeft = 20;
      this.petX = this.width / 2;
      this.petY = this.height - 46;
      this.petTargetX = this.petX;
      this.fallingItems = [];
      this.spawnTimer = 0.25;
      this.streak = 0;
    } else if (this.minigameId === "astral_dance") {
      this.timeLeft = 35;
      this.petX = this.width / 2;
      this.petY = this.height / 2 + 12;
      this.petTargetX = this.petX;
      this.petTargetY = this.petY;
      this.danceRound = 1;
      this.danceMistakes = 0;
      this.startDanceRound(1);
    } else {
      this.timeLeft = 18;
      this.petX = this.width / 2;
      this.petY = this.height / 2;
      this.petTargetX = this.petX;
      this.petTargetY = this.petY;
      this.dashTargets = [];
      this.dashTrail = [];
      this.dashSpawnTimer = 0.2;
    }
  }
  startDanceRound(round) {
    this.danceRound = round;
    const len = 2 + round;
    this.danceSequence = [];
    for (let i = 0; i < len; i++) {
      this.danceSequence.push(Math.floor(Math.random() * 4));
    }
    this.dancePhase = "showing";
    this.danceShowIdx = 0;
    this.danceShowTimer = 0.55;
    this.danceInputIdx = 0;
    this.danceBanner = `Round ${round}/3 \u2014 Watch the sequence!`;
    this.petTargetX = this.width / 2;
    this.petTargetY = this.height / 2 + 12;
  }
  getCanvasCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / Math.max(1, rect.width) * this.width,
      y: (e.clientY - rect.top) / Math.max(1, rect.height) * this.height
    };
  }
  handleKeyDown(e) {
    this.keys.add(e.code);
    if (this.minigameId === "astral_dance" && this.dancePhase === "input") {
      if (e.code === "Digit1") this.triggerDanceOrb(0);
      else if (e.code === "Digit2") this.triggerDanceOrb(1);
      else if (e.code === "Digit3") this.triggerDanceOrb(2);
      else if (e.code === "Digit4") this.triggerDanceOrb(3);
    }
  }
  handlePointerMove(e) {
    if (this.minigameId === "rune_catch") {
      const pos = this.getCanvasCoords(e);
      this.petTargetX = Math.max(32, Math.min(this.width - 32, pos.x));
    }
  }
  handlePointerDown(e) {
    if (this.finished) return;
    const pos = this.getCanvasCoords(e);
    if (this.minigameId === "rune_catch") {
      this.petTargetX = Math.max(32, Math.min(this.width - 32, pos.x));
    } else if (this.minigameId === "astral_dance" && this.dancePhase === "input") {
      for (let i = 0; i < this.danceOrbs.length; i++) {
        const orb = this.danceOrbs[i];
        if (Math.hypot(pos.x - orb.x, pos.y - orb.y) <= 44) {
          this.triggerDanceOrb(i);
          break;
        }
      }
    } else if (this.minigameId === "target_dash") {
      this.handleDashTap(pos.x, pos.y);
    }
  }
  triggerDanceOrb(orbIdx) {
    const orb = this.danceOrbs[orbIdx];
    orb.flash = 0.45;
    this.petTargetX = orb.x;
    this.petTargetY = orb.y;
    if (this.danceSequence[this.danceInputIdx] === orbIdx) {
      this.score += 22;
      this.spawnParticles(orb.x, orb.y, orb.color, 14);
      this.onSfx("shard_pickup");
      this.danceInputIdx++;
      if (this.danceInputIdx >= this.danceSequence.length) {
        this.score += 35 * this.danceRound;
        this.onSfx("level_up");
        if (this.danceRound >= 3) {
          this.score += Math.round(this.timeLeft * 2);
          this.finishGame();
        } else {
          this.dancePhase = "success";
          this.danceBanner = "Magnificent! Next round...";
          this.danceShowTimer = 0.85;
        }
      }
    } else {
      this.danceMistakes++;
      this.score = Math.max(0, this.score - 15);
      this.spawnParticles(orb.x, orb.y, "#ef4444", 14);
      this.onSfx("hit_impact");
      this.danceBanner = "Oops! Watch closely again...";
      this.dancePhase = "showing";
      this.danceShowIdx = 0;
      this.danceShowTimer = 0.75;
      this.danceInputIdx = 0;
    }
  }
  handleDashTap(x, y) {
    let hitIndex = -1;
    for (let i = this.dashTargets.length - 1; i >= 0; i--) {
      const t = this.dashTargets[i];
      if (Math.hypot(x - t.x, y - t.y) <= t.r + 14) {
        hitIndex = i;
        break;
      }
    }
    if (hitIndex >= 0) {
      const t = this.dashTargets.splice(hitIndex, 1)[0];
      for (let s = 0; s < 6; s++) {
        const f = s / 6;
        this.dashTrail.push({
          x: this.petX + (t.x - this.petX) * f,
          y: this.petY + (t.y - this.petY) * f,
          alpha: 0.9 - f * 0.4
        });
      }
      this.petX = t.x;
      this.petY = t.y;
      this.petTargetX = t.x;
      this.petTargetY = t.y;
      if (t.isMine) {
        this.score = Math.max(0, this.score - 20);
        this.spawnParticles(t.x, t.y, "#ef4444", 18);
        this.onSfx("hit_impact");
      } else {
        const speedBonus = Math.round(t.life / t.maxLife * 12);
        this.score += 18 + speedBonus;
        this.spawnParticles(t.x, t.y, t.color, 18);
        this.onSfx("shard_pickup");
      }
    } else {
      this.petTargetX = Math.max(28, Math.min(this.width - 28, x));
      this.petTargetY = Math.max(54, Math.min(this.height - 28, y));
    }
  }
  spawnParticles(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 120;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.45 + Math.random() * 0.3,
        maxLife: 0.75,
        color,
        size: 2.5 + Math.random() * 3.5
      });
    }
  }
  loop(now) {
    if (this.disposed) return;
    const dt = Math.min(0.05, (now - this.lastTime) / 1e3);
    this.lastTime = now;
    this.animTime += dt;
    if (!this.finished) {
      this.update(dt);
    }
    this.render();
    if (!this.disposed && !this.finished) {
      this.rafId = requestAnimationFrame((t) => this.loop(t));
    }
  }
  update(dt) {
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (this.timeLeft <= 0) {
      this.finishGame();
      return;
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 0.96;
        p.vy *= 0.96;
      }
    }
    if (this.minigameId === "rune_catch") {
      this.updateRuneCatch(dt);
    } else if (this.minigameId === "astral_dance") {
      this.updateAstralDance(dt);
    } else {
      this.updateTargetDash(dt);
    }
  }
  updateRuneCatch(dt) {
    const moveSpd = 340;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) {
      this.petTargetX = Math.max(32, this.petTargetX - moveSpd * dt);
    }
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) {
      this.petTargetX = Math.min(this.width - 32, this.petTargetX + moveSpd * dt);
    }
    this.petX += (this.petTargetX - this.petX) * Math.min(1, dt * 15);
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 0.42 + Math.random() * 0.28;
      const roll = Math.random();
      const kind = roll < 0.24 ? "hazard" : roll < 0.42 ? "gold" : "rune";
      const colors = ["#4cc9f0", "#4ade80", "#b366ff", "#ff6b35"];
      this.fallingItems.push({
        x: 34 + Math.random() * (this.width - 68),
        y: -18,
        vy: kind === "gold" ? 175 : kind === "hazard" ? 155 : 135 + Math.random() * 40,
        r: kind === "gold" ? 14 : 16,
        kind,
        color: kind === "hazard" ? "#ef4444" : kind === "gold" ? "#f4cc6c" : colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI * 2
      });
    }
    for (let i = this.fallingItems.length - 1; i >= 0; i--) {
      const it = this.fallingItems[i];
      it.y += it.vy * dt;
      it.rot += dt * 2.5;
      const dist = Math.hypot(it.x - this.petX, it.y - this.petY);
      if (dist < it.r + 24) {
        if (it.kind === "hazard") {
          this.streak = 0;
          this.score = Math.max(0, this.score - 15);
          this.spawnParticles(it.x, it.y, "#ef4444", 16);
          this.onSfx("hit_impact");
        } else {
          this.streak++;
          const base = it.kind === "gold" ? 24 : 12;
          const bonus = Math.min(18, Math.floor(this.streak / 2) * 3);
          this.score += base + bonus;
          this.spawnParticles(it.x, it.y, it.color, 14);
          this.onSfx("shard_pickup");
        }
        this.fallingItems.splice(i, 1);
      } else if (it.y > this.height + 24) {
        this.fallingItems.splice(i, 1);
      }
    }
  }
  updateAstralDance(dt) {
    this.petX += (this.petTargetX - this.petX) * Math.min(1, dt * 10);
    this.petY += (this.petTargetY - this.petY) * Math.min(1, dt * 10);
    for (const orb of this.danceOrbs) {
      if (orb.flash > 0) orb.flash = Math.max(0, orb.flash - dt);
    }
    if (this.dancePhase === "showing") {
      this.danceShowTimer -= dt;
      if (this.danceShowTimer <= 0) {
        if (this.danceShowIdx < this.danceSequence.length) {
          const orbIdx = this.danceSequence[this.danceShowIdx];
          const orb = this.danceOrbs[orbIdx];
          orb.flash = 0.5;
          this.petTargetX = orb.x;
          this.petTargetY = orb.y;
          this.spawnParticles(orb.x, orb.y, orb.color, 10);
          this.onSfx("card_draw");
          this.danceShowIdx++;
          this.danceShowTimer = 0.62;
        } else {
          this.dancePhase = "input";
          this.danceBanner = `Round ${this.danceRound}/3 \u2014 Your turn! Mirror the runes!`;
          this.petTargetX = this.width / 2;
          this.petTargetY = this.height / 2 + 12;
        }
      }
    } else if (this.dancePhase === "success") {
      this.danceShowTimer -= dt;
      if (this.danceShowTimer <= 0) {
        this.startDanceRound(this.danceRound + 1);
      }
    }
  }
  updateTargetDash(dt) {
    this.petX += (this.petTargetX - this.petX) * Math.min(1, dt * 12);
    this.petY += (this.petTargetY - this.petY) * Math.min(1, dt * 12);
    for (let i = this.dashTrail.length - 1; i >= 0; i--) {
      this.dashTrail[i].alpha -= dt * 2.5;
      if (this.dashTrail[i].alpha <= 0) this.dashTrail.splice(i, 1);
    }
    this.dashSpawnTimer -= dt;
    if (this.dashSpawnTimer <= 0 && this.dashTargets.length < 5) {
      this.dashSpawnTimer = 0.55 + Math.random() * 0.35;
      const isMine = Math.random() < 0.22;
      const colors = ["#4cc9f0", "#f4cc6c", "#4ade80", "#b366ff"];
      this.dashTargets.push({
        x: 48 + Math.random() * (this.width - 96),
        y: 66 + Math.random() * (this.height - 108),
        r: isMine ? 20 : 24,
        life: isMine ? 2.4 : 2.6,
        maxLife: isMine ? 2.4 : 2.6,
        isMine,
        color: isMine ? "#ef4444" : colors[Math.floor(Math.random() * colors.length)]
      });
    }
    for (let i = this.dashTargets.length - 1; i >= 0; i--) {
      this.dashTargets[i].life -= dt;
      if (this.dashTargets[i].life <= 0) {
        this.dashTargets.splice(i, 1);
      }
    }
  }
  finishGame() {
    if (this.finished) return;
    this.finished = true;
    const meta = PET_MINIGAMES.find((m) => m.id === this.minigameId);
    let rank = "Bronze";
    let multiplier = 1;
    if (this.minigameId === "rune_catch") {
      if (this.score >= 210) {
        rank = "Gold";
        multiplier = 1.85;
      } else if (this.score >= 115) {
        rank = "Silver";
        multiplier = 1.4;
      }
    } else if (this.minigameId === "astral_dance") {
      if (this.score >= 340) {
        rank = "Gold";
        multiplier = 1.85;
      } else if (this.score >= 180) {
        rank = "Silver";
        multiplier = 1.4;
      }
    } else {
      if (this.score >= 195) {
        rank = "Gold";
        multiplier = 1.85;
      } else if (this.score >= 105) {
        rank = "Silver";
        multiplier = 1.4;
      }
    }
    this.onSfx("quest_complete");
    this.onFinish({
      minigameId: this.minigameId,
      score: this.score,
      rank,
      multiplier,
      statFocus: meta.statFocus
    });
  }
  render() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    const grad = ctx.createLinearGradient(0, 0, 0, this.height);
    grad.addColorStop(0, "#171130");
    grad.addColorStop(1, "#251c48");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.save();
    ctx.strokeStyle = "rgba(244, 204, 108, 0.14)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(this.width / 2, this.height / 2 + 12, 118, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(this.width / 2, this.height / 2 + 12, 74, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    if (this.minigameId === "rune_catch") {
      for (const it of this.fallingItems) {
        ctx.save();
        ctx.translate(it.x, it.y);
        ctx.rotate(it.rot);
        ctx.fillStyle = it.color;
        ctx.shadowColor = it.color;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        if (it.kind === "hazard") {
          for (let k = 0; k < 8; k++) {
            const rad = k % 2 === 0 ? it.r : it.r * 0.48;
            const a = k / 8 * Math.PI * 2;
            if (k === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
            else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
          }
          ctx.closePath();
        } else {
          ctx.moveTo(0, -it.r);
          ctx.lineTo(it.r * 0.78, 0);
          ctx.lineTo(0, it.r);
          ctx.lineTo(-it.r * 0.78, 0);
          ctx.closePath();
        }
        ctx.fill();
        ctx.restore();
      }
    } else if (this.minigameId === "astral_dance") {
      for (const orb of this.danceOrbs) {
        ctx.save();
        const lit = orb.flash > 0;
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, lit ? 38 : 32, 0, Math.PI * 2);
        ctx.fillStyle = lit ? orb.color : "rgba(20, 16, 40, 0.85)";
        ctx.shadowColor = orb.color;
        ctx.shadowBlur = lit ? 24 : 8;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = orb.color;
        ctx.stroke();
        ctx.fillStyle = lit ? "#100d1d" : "#f8f4e8";
        ctx.font = "bold 20px Spectral, Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(orb.label, orb.x, orb.y);
        ctx.restore();
      }
      ctx.fillStyle = "#f4cc6c";
      ctx.font = "bold 16px Spectral, Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText(this.danceBanner, this.width / 2, 56);
    } else if (this.minigameId === "target_dash") {
      for (const tr of this.dashTrail) {
        ctx.fillStyle = `rgba(76, 201, 240, ${Math.max(0, tr.alpha)})`;
        ctx.beginPath();
        ctx.arc(tr.x, tr.y, 8, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const t of this.dashTargets) {
        const ratio = Math.max(0, t.life / t.maxLife);
        ctx.save();
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2);
        ctx.fillStyle = t.isMine ? "rgba(185, 28, 28, 0.78)" : "rgba(24, 20, 48, 0.85)";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = t.color;
        ctx.shadowColor = t.color;
        ctx.shadowBlur = 14;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.r + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
        ctx.strokeStyle = t.isMine ? "#fca5a5" : "#fff3c4";
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.fillStyle = "#fff";
        ctx.font = "bold 15px Spectral, Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(t.isMine ? "\u2715" : "\u2726", t.x, t.y);
        ctx.restore();
      }
    }
    this.drawFamiliar(ctx, this.petX, this.petY);
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = "rgba(10, 8, 22, 0.72)";
    ctx.fillRect(0, 0, this.width, 36);
    ctx.fillStyle = "#f4cc6c";
    ctx.font = "bold 16px Spectral, Georgia, serif";
    ctx.textAlign = "left";
    ctx.fillText(`${this.petName} \xB7 Score: ${this.score}`, 14, 23);
    ctx.textAlign = "right";
    ctx.fillStyle = this.timeLeft <= 5 ? "#f87171" : "#e2e8f0";
    ctx.fillText(`Time: ${Math.ceil(this.timeLeft)}s`, this.width - 14, 23);
  }
  drawFamiliar(ctx, x, y) {
    const bob = Math.sin(this.animTime * 8) * 3;
    const flap = Math.sin(this.animTime * 16) * 0.45;
    ctx.save();
    ctx.translate(x, y + bob);
    ctx.fillStyle = "rgba(125, 211, 252, 0.85)";
    ctx.save();
    ctx.rotate(-0.4 + flap);
    ctx.beginPath();
    ctx.ellipse(-18, -2, 14, 7, -0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.rotate(0.4 - flap);
    ctx.beginPath();
    ctx.ellipse(18, -2, 14, 7, 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.shadowColor = "#38bdf8";
    ctx.shadowBlur = 16;
    const bodyGrad = ctx.createRadialGradient(-4, -4, 3, 0, 0, 17);
    bodyGrad.addColorStop(0, "#e0f2fe");
    bodyGrad.addColorStop(0.55, "#38bdf8");
    bodyGrad.addColorStop(1, "#1d4ed8");
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(-5, -2, 2.5, 0, Math.PI * 2);
    ctx.arc(5, -2, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(-4.2, -3, 1, 0, Math.PI * 2);
    ctx.arc(5.8, -3, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f4cc6c";
    ctx.beginPath();
    ctx.moveTo(0, -22);
    ctx.lineTo(4, -14);
    ctx.lineTo(-4, -14);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
};

// src/ui.ts
var REALM_BADGE_COLORS = {
  sunlit_courtyard: "#f4cc6c",
  whispering_wilds: "#4ade80",
  tempest_crags: "#38bdf8",
  obsidian_spire: "#c084fc"
};
var GameUI = class {
  cb;
  custom;
  toastTimeout = null;
  currentModalTab = "gear";
  questFilter = "active";
  deckSchoolFilter = "all";
  deckLockFilter = "all";
  activeMinigame = null;
  lastInteractLabel = null;
  modalOpen = false;
  // DOM references
  loadingGate = document.getElementById("loading-gate");
  titleScreen = document.getElementById("title-screen");
  exploreHud = document.getElementById("explore-hud");
  battleHud = document.getElementById("battle-hud");
  lowHpVignette = document.getElementById("low-health-vignette");
  toastBanner = document.getElementById("toast-banner");
  scalingBossBanner = document.getElementById("scaling-boss-banner");
  interactPrompt = document.getElementById("interact-prompt");
  interactLabel = document.getElementById("interact-label");
  floatingNumbers = document.getElementById("floating-numbers");
  modalBackdrop = document.getElementById("modal-backdrop");
  modalTitle = document.getElementById("modal-title");
  modalTabs = document.getElementById("modal-tabs");
  modalBody = document.getElementById("modal-body");
  constructor(initialCustom, cb) {
    this.custom = { ...initialCustom };
    this.cb = cb;
    this.initCreatorUI();
    this.initButtons();
    this.updatePointerCopy();
  }
  updatePointerCopy() {
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const hint = document.getElementById("controls-hint");
    if (hint && coarse) {
      hint.textContent = "Pad Move \xB7 Drag Orbit \xB7 Tap Mount / Quests \xB7 Tap Spell Cards";
    }
  }
  initButtons() {
    document.getElementById("btn-start-new").addEventListener("click", () => {
      const nameInput = document.getElementById("wizard-name-input");
      const cleanName = (nameInput.value || "AetherNovice").trim().slice(0, 16) || "AetherNovice";
      this.custom.name = cleanName;
      this.cb.onStartNewGame({ ...this.custom });
    });
    document.getElementById("btn-continue-save").addEventListener("click", () => {
      this.cb.onContinueSave();
    });
    document.getElementById("btn-toggle-mount").addEventListener("click", () => {
      this.cb.onToggleMount();
    });
    document.getElementById("btn-open-quests").addEventListener("click", () => {
      this.currentModalTab = "quests";
      this.cb.onModalToggle(true, "quests");
    });
    document.getElementById("hud-quest-tracker").addEventListener("click", () => {
      this.currentModalTab = "quests";
      this.cb.onModalToggle(true, "quests");
    });
    document.getElementById("btn-open-grimoire").addEventListener("click", () => {
      this.currentModalTab = "gear";
      this.cb.onModalToggle(true, "gear");
    });
    document.getElementById("btn-open-deck").addEventListener("click", () => {
      this.currentModalTab = "deck";
      this.cb.onModalToggle(true, "deck");
    });
    document.getElementById("btn-toggle-mute").addEventListener("click", () => this.cb.onToggleMute());
    document.getElementById("btn-battle-mute").addEventListener("click", () => this.cb.onToggleMute());
    document.getElementById("btn-battle-pass").addEventListener("click", () => this.cb.onPassTurn());
    document.getElementById("btn-battle-flee").addEventListener("click", () => this.cb.onRetreatBattle());
    this.interactPrompt.addEventListener("click", () => this.cb.onInteractClick());
    document.getElementById("btn-modal-close").addEventListener("click", () => this.closeModal());
  }
  initCreatorUI() {
    const nameInput = document.getElementById("wizard-name-input");
    nameInput.value = this.custom.name;
    nameInput.addEventListener("input", () => {
      this.custom.name = nameInput.value.trim() || "AetherNovice";
    });
    const schoolWrap = document.getElementById("school-options");
    const schools = ["ember", "frost", "tempest", "verdant", "astral"];
    const renderSchools = () => {
      schoolWrap.innerHTML = "";
      for (const s of schools) {
        const info = SCHOOL_INFO[s];
        const btn = document.createElement("button");
        btn.className = `chip-btn ${this.custom.school === s ? "selected" : ""}`;
        btn.style.borderColor = this.custom.school === s ? info.color : "";
        btn.title = info.motto;
        btn.textContent = info.name;
        btn.onclick = () => {
          this.custom.school = s;
          renderSchools();
          this.cb.onCustomizeChange({ ...this.custom });
        };
        schoolWrap.appendChild(btn);
      }
    };
    renderSchools();
    const robeWrap = document.getElementById("robe-options");
    const renderRobes = () => {
      robeWrap.innerHTML = "";
      for (const p of ROBE_PALETTES) {
        const el = document.createElement("button");
        el.className = `swatch ${this.custom.robeColor === p.color ? "selected" : ""}`;
        el.style.background = p.color;
        el.title = p.name;
        el.onclick = () => {
          this.custom.robeColor = p.color;
          renderRobes();
          this.cb.onCustomizeChange({ ...this.custom });
        };
        robeWrap.appendChild(el);
      }
    };
    renderRobes();
    const hatWrap = document.getElementById("hat-options");
    const hats = [
      { id: "pointed", label: "Pointed Hat" },
      { id: "hood", label: "Mystic Hood" },
      { id: "crown", label: "Astral Crown" }
    ];
    const renderHats = () => {
      hatWrap.innerHTML = "";
      for (const h of hats) {
        const btn = document.createElement("button");
        btn.className = `chip-btn ${this.custom.hatStyle === h.id ? "selected" : ""}`;
        btn.textContent = h.label;
        btn.onclick = () => {
          this.custom.hatStyle = h.id;
          renderHats();
          this.cb.onCustomizeChange({ ...this.custom });
        };
        hatWrap.appendChild(btn);
      }
    };
    renderHats();
    const weaponWrap = document.getElementById("weapon-options");
    const weapons = [
      { id: "staff", label: "Staff" },
      { id: "tome", label: "Tome" },
      { id: "twin", label: "Staff & Tome" }
    ];
    const renderWeapons = () => {
      weaponWrap.innerHTML = "";
      for (const w of weapons) {
        const btn = document.createElement("button");
        btn.className = `chip-btn ${this.custom.weaponStyle === w.id ? "selected" : ""}`;
        btn.textContent = w.label;
        btn.onclick = () => {
          this.custom.weaponStyle = w.id;
          renderWeapons();
          this.cb.onCustomizeChange({ ...this.custom });
        };
        weaponWrap.appendChild(btn);
      }
    };
    renderWeapons();
    const skinWrap = document.getElementById("skin-options");
    const renderSkins = () => {
      skinWrap.innerHTML = "";
      for (const c of SKIN_TONES) {
        const el = document.createElement("button");
        el.className = `swatch ${this.custom.skinColor === c ? "selected" : ""}`;
        el.style.background = c;
        el.onclick = () => {
          this.custom.skinColor = c;
          renderSkins();
          this.cb.onCustomizeChange({ ...this.custom });
        };
        skinWrap.appendChild(el);
      }
    };
    renderSkins();
    const hairWrap = document.getElementById("hair-options");
    const renderHair = () => {
      hairWrap.innerHTML = "";
      for (const c of HAIR_COLORS) {
        const el = document.createElement("button");
        el.className = `swatch ${this.custom.hairColor === c ? "selected" : ""}`;
        el.style.background = c;
        el.onclick = () => {
          this.custom.hairColor = c;
          renderHair();
          this.cb.onCustomizeChange({ ...this.custom });
        };
        hairWrap.appendChild(el);
      }
    };
    renderHair();
  }
  syncSelectedSchool(school) {
    this.custom.school = school;
    const schoolWrap = document.getElementById("school-options");
    if (schoolWrap) {
      const buttons = schoolWrap.querySelectorAll("button");
      const schools = ["ember", "frost", "tempest", "verdant", "astral"];
      buttons.forEach((btn, idx) => {
        const s = schools[idx];
        const selected = s === school;
        btn.classList.toggle("selected", selected);
        btn.style.borderColor = selected ? SCHOOL_INFO[s].color : "";
      });
    }
  }
  setReady(hasSave) {
    this.loadingGate.setAttribute("data-gate", "ready");
    this.loadingGate.classList.add("hidden");
    this.titleScreen.classList.remove("hidden");
    document.getElementById("btn-continue-save").classList.toggle("hidden", !hasSave);
  }
  setScreen(screen) {
    this.titleScreen.classList.toggle("hidden", screen !== "title");
    this.exploreHud.classList.toggle("hidden", screen !== "playing");
    this.battleHud.classList.toggle("hidden", screen !== "battle");
    if (screen !== "playing") {
      this.lastInteractLabel = null;
      this.interactPrompt.classList.add("hidden");
      this.toastBanner.classList.remove("show");
      this.toastBanner.textContent = "";
      if (this.toastTimeout !== null) {
        window.clearTimeout(this.toastTimeout);
        this.toastTimeout = null;
      }
      this.scalingBossBanner.classList.add("hidden");
    }
  }
  setMuteLabel(muted) {
    const txt = muted ? "Audio: Off" : "Audio: On";
    document.getElementById("btn-toggle-mute").textContent = txt;
    document.getElementById("btn-battle-mute").textContent = txt;
  }
  updateLowHealthPulse(hp, maxHp, active) {
    const low = active && maxHp > 0 && hp / maxHp <= 0.3;
    this.lowHpVignette.classList.toggle("active", low);
  }
  showToast(msg, durationMs = 2800) {
    this.toastBanner.textContent = msg;
    this.toastBanner.classList.add("show");
    if (this.toastTimeout !== null) window.clearTimeout(this.toastTimeout);
    this.toastTimeout = window.setTimeout(() => {
      this.toastBanner.classList.remove("show");
    }, durationMs);
  }
  setScalingBossBanner(text) {
    if (!text) {
      this.scalingBossBanner.classList.add("hidden");
    } else {
      this.scalingBossBanner.textContent = text;
      this.scalingBossBanner.classList.remove("hidden");
    }
  }
  setInteractPrompt(label) {
    if (label === this.lastInteractLabel) return;
    this.lastInteractLabel = label;
    if (!label) {
      this.interactPrompt.classList.add("hidden");
    } else {
      this.interactLabel.textContent = label;
      this.interactPrompt.classList.remove("hidden");
    }
  }
  spawnFloatingNumber(x, y, text, color) {
    while (this.floatingNumbers.children.length >= 16) {
      this.floatingNumbers.firstElementChild?.remove();
    }
    const el = document.createElement("div");
    el.className = "float-num";
    el.textContent = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.color = color;
    this.floatingNumbers.appendChild(el);
    window.setTimeout(() => el.remove(), 1150);
  }
  updateExploreHud(custom, prog, realmId, activeMountId) {
    this.custom.school = custom.school;
    const stats = computePlayerStats(prog);
    const realm = REALM_CONFIGS[realmId];
    document.getElementById("hud-name").textContent = custom.name;
    document.getElementById("hud-level").textContent = `Lv. ${prog.level}`;
    document.getElementById("hud-hp-text").textContent = `${prog.hp} / ${stats.maxHp}`;
    document.getElementById("hud-hp-bar").style.width = `${Math.max(0, Math.min(100, prog.hp / stats.maxHp * 100))}%`;
    document.getElementById("hud-xp-text").textContent = `${prog.xp} / ${prog.xpToNext}`;
    document.getElementById("hud-xp-bar").style.width = `${Math.max(0, Math.min(100, prog.xp / prog.xpToNext * 100))}%`;
    document.getElementById("hud-gold").textContent = `Gold: ${prog.gold}`;
    document.getElementById("hud-essence").textContent = `Essence: ${prog.essence}`;
    document.getElementById("hud-pet").textContent = `${prog.pet.name} Lv.${prog.pet.level}`;
    document.getElementById("hud-realm-name").textContent = realm.name;
    document.getElementById("hud-realm-sub").textContent = realm.subtitle;
    const mountBtn = document.getElementById("btn-toggle-mount");
    if (activeMountId) {
      mountBtn.textContent = "Dismount [M]";
      mountBtn.classList.add("btn-mount-active");
    } else {
      mountBtn.textContent = "Mount [M]";
      mountBtn.classList.remove("btn-mount-active");
    }
    const qList = document.getElementById("hud-quest-list");
    const activeQuests = QUEST_DEFS.filter((q) => {
      const st = prog.quests[q.id]?.status;
      return st === "active" || st === "completed";
    });
    if (activeQuests.length === 0) {
      const avail = QUEST_DEFS.find((q) => prog.quests[q.id]?.status === "available");
      if (avail) {
        const rName = REALM_CONFIGS[avail.realm].name;
        qList.innerHTML = `<div class="quest-item">
          <div class="quest-title">Next: ${avail.title}</div>
          <div class="quest-realm-hint">Speak to ${avail.giverName} in ${rName}</div>
        </div>`;
      } else {
        qList.innerHTML = `<div class="quest-item"><span class="quest-prog">All Realm Quests Completed!</span></div>`;
      }
      return;
    }
    const tracked = activeQuests.find((q) => q.id === prog.trackedQuestId) || activeQuests.find((q) => q.realm === realmId) || activeQuests[0];
    const qp = prog.quests[tracked.id];
    const done = qp.status === "completed";
    const pct = Math.min(100, Math.round(qp.count / tracked.targetCount * 100));
    const qRealmName = REALM_CONFIGS[tracked.realm].name;
    const realmHint = done ? `Return to ${tracked.giverName} (${qRealmName})` : tracked.realm !== realmId ? `Travel to ${qRealmName}` : `In ${qRealmName}`;
    const othersCount = activeQuests.length - 1;
    qList.innerHTML = `
      <div class="quest-item">
        <div class="quest-title">${done ? "\u2713 " : "\u2605 "}${tracked.title}</div>
        <div class="quest-realm-hint">${realmHint}</div>
        <div class="bar-track" style="height:7px; margin:2px 0;">
          <div class="bar-fill ${done ? "pet-fill" : "xp-fill"}" style="width:${pct}%"></div>
        </div>
        <div class="quest-prog">${done ? "Ready to Turn In!" : `Objective: ${qp.count} / ${tracked.targetCount}`}${othersCount > 0 ? ` \xB7 +${othersCount} more` : ""}</div>
      </div>
    `;
  }
  updateBattleHud(battle, canAfford) {
    document.getElementById("bat-player-name").textContent = battle.player.name;
    const pSchool = SCHOOL_INFO[battle.player.school];
    const pSchoolEl = document.getElementById("bat-player-school");
    pSchoolEl.textContent = pSchool.name;
    pSchoolEl.style.color = pSchool.color;
    document.getElementById("bat-player-hp-text").textContent = `${battle.player.hp} / ${battle.player.maxHp}`;
    document.getElementById("bat-player-hp-bar").style.width = `${Math.max(0, battle.player.hp / battle.player.maxHp * 100)}%`;
    this.renderPips(document.getElementById("bat-player-pips"), battle.player.pips);
    this.renderTags(document.getElementById("bat-player-tags"), battle.player.blades, battle.player.wards, battle.player.traps);
    const enemiesWrap = document.getElementById("bat-enemies-wrap");
    enemiesWrap.innerHTML = "";
    battle.enemies.forEach((enemy, idx) => {
      const eSchool = SCHOOL_INFO[enemy.school];
      const alive = enemy.hp > 0;
      const isTargeted = battle.selectedTargetIndex === idx && alive;
      const box = document.createElement("div");
      box.className = `grimoire-panel combatant-box ${battle.enemies.length > 1 ? "enemy-targetable" : ""} ${isTargeted ? "targeted" : ""} ${!alive ? "defeated" : ""}`;
      if (alive && battle.enemies.length > 1) {
        box.title = "Click to target this foe";
        box.onclick = () => this.cb.onSelectBattleTarget(idx);
      }
      const hpPct = Math.max(0, enemy.hp / enemy.maxHp * 100);
      box.innerHTML = `
        <div class="status-header">
          <span class="wizard-name" style="font-size:${battle.enemies.length > 1 ? "15px" : "18px"}">${enemy.name}</span>
          <span class="level-pill" style="color:${eSchool.color}">${eSchool.name}</span>
        </div>
        ${battle.enemies.length > 1 ? `<div style="display:flex; justify-content:space-between; align-items:center;">
          <span style="font-size:11px; color:var(--text-muted);">${enemy.isMinion ? "Minion" : "Boss"}</span>
          ${isTargeted ? '<span class="target-badge">Target</span>' : !alive ? '<span class="target-badge" style="border-color:#94a3b8;color:#94a3b8;">Defeated</span>' : '<span style="font-size:11px;color:var(--text-muted);">Tap to target</span>'}
        </div>` : ""}
        <div class="bar-wrap">
          <div class="bar-label"><span>HP</span><span>${enemy.hp} / ${enemy.maxHp}</span></div>
          <div class="bar-track"><div class="bar-fill hp-fill" style="width:${hpPct}%"></div></div>
        </div>
        <div class="pip-row" data-pips></div>
        <div class="status-tags" data-tags></div>
      `;
      this.renderPips(box.querySelector("[data-pips]"), enemy.pips);
      this.renderTags(box.querySelector("[data-tags]"), enemy.blades, enemy.wards, enemy.traps);
      enemiesWrap.appendChild(box);
    });
    document.getElementById("bat-log").textContent = battle.log;
    const passBtn = document.getElementById("btn-battle-pass");
    passBtn.disabled = battle.turn !== "player";
    const handEl = document.getElementById("bat-card-hand");
    handEl.innerHTML = "";
    battle.hand.forEach((cardId, idx) => {
      const card = CARD_MAP[cardId];
      if (!card) return;
      const affordable = battle.turn === "player" && canAfford(cardId);
      const sInfo = SCHOOL_INFO[card.school];
      const btn = document.createElement("button");
      btn.className = `spell-card ${affordable ? "" : "disabled"}`;
      btn.style.borderColor = affordable ? sInfo.color : "rgba(255,255,255,0.22)";
      btn.disabled = !affordable;
      btn.innerHTML = `
        <div class="card-top">
          <span class="card-cost">${card.pipCost}</span>
          <span class="card-school" style="color:${sInfo.color}">${sInfo.name}</span>
        </div>
        <div class="card-title">${card.name} ${card.aoe ? '<span class="aoe-badge">ALL</span>' : ""}</div>
        <div class="card-desc">${card.description}</div>
        <div class="card-meta">
          <span>${card.type.toUpperCase()}</span>
          <span>${card.accuracy}% Acc</span>
        </div>
      `;
      btn.onclick = () => this.cb.onPlayCard(idx);
      handEl.appendChild(btn);
    });
  }
  renderPips(container, pips) {
    container.innerHTML = "";
    for (let i = 0; i < 7; i++) {
      const orb = document.createElement("span");
      if (i < pips.length) {
        orb.className = `pip-orb ${pips[i].power ? "power" : ""}`;
        orb.title = pips[i].power ? "Power Pip (2x for matching school)" : "Arcane Pip";
      } else {
        orb.className = "pip-orb empty";
      }
      container.appendChild(orb);
    }
  }
  renderTags(container, blades, wards, traps) {
    container.innerHTML = "";
    blades.forEach((b) => {
      const s = document.createElement("span");
      s.className = "status-tag blade";
      s.textContent = `+${b}% Blade`;
      container.appendChild(s);
    });
    wards.forEach((w) => {
      const s = document.createElement("span");
      s.className = "status-tag";
      s.textContent = `-${w}% Ward`;
      container.appendChild(s);
    });
    traps.forEach((t) => {
      const s = document.createElement("span");
      s.className = "status-tag trap";
      s.textContent = `+${t}% Trap`;
      container.appendChild(s);
    });
  }
  openGrimoireModal(prog, tab, activeMountId = null, currentRealm = "sunlit_courtyard") {
    this.stopActiveMinigame();
    if (tab) this.currentModalTab = tab;
    this.modalOpen = true;
    this.modalTitle.textContent = this.currentModalTab === "quests" ? "Wizard Quest Log" : this.currentModalTab === "mounts" ? "Magical Mounts" : this.currentModalTab === "deck" ? "Spell Grimoire & Deckbuilder" : "Spellweaver Grimoire";
    this.modalBackdrop.classList.remove("hidden");
    this.modalTabs.classList.remove("hidden");
    const activeCount = QUEST_DEFS.filter((q) => {
      const s = prog.quests[q.id]?.status;
      return s === "active" || s === "completed";
    }).length;
    const tabs = [
      { id: "quests", label: `Quest Log (${activeCount})` },
      { id: "mounts", label: `Mounts (${prog.ownedMountIds.length}/${MOUNT_DEFS.length})` },
      { id: "gear", label: "Equipment & Craft" },
      { id: "deck", label: `Spell Deck (${prog.deckCardIds.length})` },
      { id: "pet", label: "Companion Pet" }
    ];
    this.modalTabs.innerHTML = "";
    for (const t of tabs) {
      const btn = document.createElement("button");
      btn.className = `chip-btn ${this.currentModalTab === t.id ? "selected" : ""}`;
      btn.textContent = t.label;
      btn.onclick = () => this.openGrimoireModal(prog, t.id, activeMountId, currentRealm);
      this.modalTabs.appendChild(btn);
    }
    this.modalBody.innerHTML = "";
    if (this.currentModalTab === "gear") {
      const stats = computePlayerStats(prog);
      const summary = document.createElement("div");
      summary.className = "item-card";
      summary.innerHTML = `
        <div class="item-title">Wizard Attributes (Lv. ${prog.level})</div>
        <div class="item-stats">
          Max HP: <strong>${stats.maxHp}</strong> \xB7 Spell Power: <strong>+${stats.spellPowerPct}%</strong> \xB7 Power Pip: <strong>${stats.powerPipChance}%</strong> \xB7 Defense: <strong>${stats.defensePct}%</strong> \xB7 Crit: <strong>${stats.critChancePct}%</strong>
        </div>
        <div class="item-stats">Gold: <strong>${prog.gold}</strong> \xB7 Astral Essence: <strong>${prog.essence}</strong></div>
      `;
      this.modalBody.appendChild(summary);
      const schoolCard = document.createElement("div");
      schoolCard.className = "item-card";
      const curInfo = SCHOOL_INFO[this.custom.school];
      schoolCard.innerHTML = `
        <div class="item-title">Active Elemental School <span style="color:${curInfo.color}; font-size:13px; margin-left:6px;">${curInfo.name} Aura</span></div>
        <div class="item-stats" style="margin-bottom:8px;">${curInfo.motto}</div>
        <div class="chip-row" data-school-attune></div>
      `;
      const attuneRow = schoolCard.querySelector("[data-school-attune]");
      const allSchools = ["ember", "frost", "tempest", "verdant", "astral"];
      for (const s of allSchools) {
        const info = SCHOOL_INFO[s];
        const btn = document.createElement("button");
        btn.className = `chip-btn ${this.custom.school === s ? "selected" : ""}`;
        btn.style.borderColor = this.custom.school === s ? info.color : "";
        btn.textContent = info.name;
        btn.title = info.motto;
        btn.onclick = () => {
          this.custom.school = s;
          this.cb.onChangeSchool(s);
        };
        attuneRow.appendChild(btn);
      }
      this.modalBody.appendChild(schoolCard);
      const grid = document.createElement("div");
      grid.className = "grid-2";
      for (const item of GEAR_ITEMS) {
        const owned = prog.ownedGearIds.includes(item.id);
        const equipped = prog.equipped[item.slot] === item.id;
        const card = document.createElement("div");
        card.className = `item-card ${equipped ? "equipped" : ""}`;
        card.innerHTML = `
          <div class="item-title">${item.name}</div>
          <div class="item-stats">${item.rarity} ${item.slot.toUpperCase()}</div>
          <div class="item-stats">+${item.bonusHp} HP \xB7 +${item.bonusSpellPower}% Pwr \xB7 +${item.bonusPowerPip}% PP \xB7 +${item.bonusDefense}% Def</div>
        `;
        const btn = document.createElement("button");
        btn.className = "btn btn-sm";
        if (equipped) {
          btn.textContent = "Equipped";
          btn.disabled = true;
        } else if (owned) {
          btn.textContent = "Equip";
          btn.onclick = () => this.cb.onEquipGear(item.id);
        } else if (item.craftGold !== void 0 && item.craftEssence !== void 0) {
          const canCraft = prog.gold >= item.craftGold && prog.essence >= item.craftEssence;
          btn.textContent = `Craft (${item.craftGold}g, ${item.craftEssence} Ess)`;
          btn.disabled = !canCraft;
          btn.onclick = () => this.cb.onCraftGear(item.id);
        } else {
          btn.textContent = "Locked";
          btn.disabled = true;
        }
        card.appendChild(btn);
        grid.appendChild(card);
      }
      this.modalBody.appendChild(grid);
    } else if (this.currentModalTab === "deck") {
      this.renderDeckTab(prog, activeMountId, currentRealm);
    } else if (this.currentModalTab === "mounts") {
      this.renderMountsTab(prog, activeMountId);
    } else if (this.currentModalTab === "pet") {
      this.renderPetTab(prog, currentRealm);
    } else if (this.currentModalTab === "quests") {
      this.renderQuestLogTab(prog, activeMountId, currentRealm);
    }
  }
  renderDeckTab(prog, activeMountId, currentRealm) {
    const unlockedCount = prog.unlockedCardIds.length;
    const totalCount = SPELL_CARDS.length;
    const unlockPct = Math.round(unlockedCount / totalCount * 100);
    const headerCard = document.createElement("div");
    headerCard.className = "item-card";
    headerCard.innerHTML = `
      <div class="quest-card-header">
        <div class="item-title">Spell Collection: ${unlockedCount} / ${totalCount} Unlocked</div>
        <span class="status-pill">Active Deck: ${prog.deckCardIds.length} Cards</span>
      </div>
      <div class="bar-track" style="height:8px; margin:2px 0;">
        <div class="bar-fill xp-fill" style="width:${unlockPct}%"></div>
      </div>
      <div class="item-stats">Level up your Wizard or defeat Scaling &amp; Sovereign Bosses to unlock powerful new spells! Click unlocked cards to add/remove copies (min 8 cards, max 2 copies each).</div>
    `;
    this.modalBody.appendChild(headerCard);
    const schoolRow = document.createElement("div");
    schoolRow.className = "quest-log-filters";
    const schoolChoices = [
      { id: "all", label: "All Schools" },
      { id: "ember", label: "Ember" },
      { id: "frost", label: "Frost" },
      { id: "tempest", label: "Tempest" },
      { id: "verdant", label: "Verdant" },
      { id: "astral", label: "Astral" }
    ];
    for (const sc of schoolChoices) {
      const btn = document.createElement("button");
      btn.className = `chip-btn ${this.deckSchoolFilter === sc.id ? "selected" : ""}`;
      if (sc.id !== "all") btn.style.borderColor = this.deckSchoolFilter === sc.id ? SCHOOL_INFO[sc.id].color : "";
      btn.textContent = sc.label;
      btn.onclick = () => {
        this.deckSchoolFilter = sc.id;
        this.openGrimoireModal(prog, "deck", activeMountId, currentRealm);
      };
      schoolRow.appendChild(btn);
    }
    this.modalBody.appendChild(schoolRow);
    const lockRow = document.createElement("div");
    lockRow.className = "quest-log-filters";
    const lockChoices = [
      { id: "all", label: "All Spells" },
      { id: "unlocked", label: `Unlocked (${unlockedCount})` },
      { id: "locked", label: `Locked (${totalCount - unlockedCount})` }
    ];
    for (const lk of lockChoices) {
      const btn = document.createElement("button");
      btn.className = `chip-btn ${this.deckLockFilter === lk.id ? "selected" : ""}`;
      btn.textContent = lk.label;
      btn.onclick = () => {
        this.deckLockFilter = lk.id;
        this.openGrimoireModal(prog, "deck", activeMountId, currentRealm);
      };
      lockRow.appendChild(btn);
    }
    this.modalBody.appendChild(lockRow);
    const filteredCards = SPELL_CARDS.filter((c) => {
      if (this.deckSchoolFilter !== "all" && c.school !== this.deckSchoolFilter) return false;
      const unlocked = prog.unlockedCardIds.includes(c.id);
      if (this.deckLockFilter === "unlocked" && !unlocked) return false;
      if (this.deckLockFilter === "locked" && unlocked) return false;
      return true;
    }).sort((a, b) => {
      const aUnl = prog.unlockedCardIds.includes(a.id) ? 0 : 1;
      const bUnl = prog.unlockedCardIds.includes(b.id) ? 0 : 1;
      if (aUnl !== bUnl) return aUnl - bUnl;
      return a.unlockLevel - b.unlockLevel || a.pipCost - b.pipCost;
    });
    const grid = document.createElement("div");
    grid.className = "grid-2";
    for (const c of filteredCards) {
      const unlocked = prog.unlockedCardIds.includes(c.id);
      const count = prog.deckCardIds.filter((id) => id === c.id).length;
      const sInfo = SCHOOL_INFO[c.school];
      const isBossCard = c.unlockSource === "scaling_boss" || c.unlockSource === "final_boss";
      const card = document.createElement("div");
      card.className = `item-card ${!unlocked ? "locked-card" : count > 0 ? "equipped" : ""}`;
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title" style="color:${sInfo.color}">${c.name} (${c.pipCost} Pip)</div>
          ${c.aoe ? '<span class="aoe-badge">ALL FOES</span>' : ""}
        </div>
        <div class="item-stats">${sInfo.name} \xB7 ${c.type.toUpperCase()} \xB7 ${c.accuracy}% Acc${c.unlockLevel < 90 ? ` \xB7 Lv.${c.unlockLevel}` : " \xB7 Boss Relic"}</div>
        <div class="item-stats">${c.description}</div>
      `;
      if (!unlocked) {
        const lockEl = document.createElement("div");
        lockEl.innerHTML = `<span class="lock-pill ${isBossCard ? "boss" : ""}">\u{1F512} ${getCardUnlockLabel(c)}</span>`;
        card.appendChild(lockEl);
      } else {
        const btn = document.createElement("button");
        btn.className = "btn btn-sm";
        btn.textContent = count === 0 ? "Add to Deck (0)" : count === 1 ? "In Deck: 1 (Add 2nd)" : "In Deck: 2 (Remove)";
        btn.onclick = () => this.cb.onToggleDeckCard(c.id);
        card.appendChild(btn);
      }
      grid.appendChild(card);
    }
    this.modalBody.appendChild(grid);
  }
  renderMountsTab(prog, activeMountId) {
    const intro = document.createElement("div");
    intro.className = "item-card";
    intro.innerHTML = `
      <div class="item-title">Summonable Magical Mounts</div>
      <div class="item-stats">Press <strong>M</strong> or click <strong>Mount</strong> on the HUD to summon your selected mount across any open realm. You will automatically dismount when entering duels or stepping through Astral Spire portals.</div>
      <div class="item-stats">Gold: <strong>${prog.gold}</strong> \xB7 Astral Essence: <strong>${prog.essence}</strong></div>
    `;
    this.modalBody.appendChild(intro);
    const grid = document.createElement("div");
    grid.className = "grid-2";
    for (const m of MOUNT_DEFS) {
      const owned = prog.ownedMountIds.includes(m.id);
      const selected = prog.selectedMountId === m.id;
      const riding = activeMountId === m.id;
      const speedPct = Math.round((m.speedMultiplier - 1) * 100);
      const card = document.createElement("div");
      card.className = `item-card ${selected ? "equipped" : ""}`;
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title">${m.name}</div>
          <span class="status-pill ${riding ? "ready" : ""}">${riding ? "RIDING" : selected ? "SELECTED" : owned ? "OWNED" : "LOCKED"}</span>
        </div>
        <div class="item-stats" style="color:var(--gold); font-weight:700;">${m.category} \xB7 +${speedPct}% Move Speed</div>
        <div class="item-stats">${m.description}</div>
      `;
      const actionRow = document.createElement("div");
      actionRow.style.display = "flex";
      actionRow.style.gap = "6px";
      actionRow.style.marginTop = "4px";
      if (owned) {
        if (!selected) {
          const selBtn = document.createElement("button");
          selBtn.className = "btn btn-sm";
          selBtn.textContent = "Select";
          selBtn.onclick = () => this.cb.onSelectMount(m.id);
          actionRow.appendChild(selBtn);
        }
        const rideBtn = document.createElement("button");
        rideBtn.className = `btn btn-sm ${riding ? "" : "btn-primary"}`;
        rideBtn.textContent = riding ? "Dismount" : "Summon & Ride";
        rideBtn.onclick = () => {
          if (!selected) this.cb.onSelectMount(m.id);
          this.cb.onToggleMount();
          this.closeModal();
        };
        actionRow.appendChild(rideBtn);
      } else if (m.unlockGold !== void 0 && m.unlockEssence !== void 0) {
        const canUnlock = prog.gold >= m.unlockGold && prog.essence >= m.unlockEssence;
        const unlockBtn = document.createElement("button");
        unlockBtn.className = "btn btn-sm btn-primary";
        unlockBtn.disabled = !canUnlock;
        unlockBtn.textContent = `Unlock (${m.unlockGold}g, ${m.unlockEssence} Ess)`;
        unlockBtn.onclick = () => this.cb.onUnlockMount(m.id);
        actionRow.appendChild(unlockBtn);
        if (m.unlockQuestId) {
          const qHint = document.createElement("div");
          qHint.className = "quest-realm-hint";
          qHint.textContent = 'Or complete "Heart of the Stormlord" in Tempest Crags.';
          card.appendChild(qHint);
        }
      }
      card.appendChild(actionRow);
      grid.appendChild(card);
    }
    this.modalBody.appendChild(grid);
  }
  renderPetTab(prog, currentRealm) {
    const pStats = prog.pet.stats || { power: 0, guard: 0, crit: 0, pip: 0 };
    const totalSnacks = (prog.petSnacks?.star_berry || 0) + (prog.petSnacks?.ember_biscuit || 0) + (prog.petSnacks?.aether_tart || 0);
    const petCard = document.createElement("div");
    petCard.className = "item-card equipped";
    petCard.innerHTML = `
      <div class="quest-card-header">
        <div class="item-title">${prog.pet.name} \u2014 Astral Familiar (Lv. ${prog.pet.level})</div>
        <span class="status-pill ready">Snacks: ${totalSnacks}</span>
      </div>
      <div class="item-stats">Pet XP: ${prog.pet.xp} / ${prog.pet.xpToNext}</div>
      <div class="bar-track" style="margin:4px 0;"><div class="bar-fill pet-fill" style="width:${Math.min(100, prog.pet.xp / prog.pet.xpToNext * 100)}%"></div></div>
      <div class="pet-stat-grid">
        <div class="pet-stat-pill"><div class="val">${pStats.power}</div><div class="lbl">Power (+${pStats.power}% Dmg)</div></div>
        <div class="pet-stat-pill"><div class="val">${pStats.guard}</div><div class="lbl">Guard (+${pStats.guard * 4} HP)</div></div>
        <div class="pet-stat-pill"><div class="val">${pStats.crit}</div><div class="lbl">Crit (+${Math.round(pStats.crit * 1.5)}%)</div></div>
        <div class="pet-stat-pill"><div class="val">${pStats.pip}</div><div class="lbl">Pip (+${pStats.pip}% PP)</div></div>
      </div>
      <div class="item-stats">Combined Battle Bonuses: <strong>+${prog.pet.level * 12 + pStats.guard * 4} HP</strong> \xB7 <strong>+${prog.pet.level * 3 + pStats.power}% Spell Power</strong> \xB7 <strong>+${prog.pet.level * 3 + pStats.pip}% Power Pip</strong> \xB7 <strong>+${Math.round(pStats.crit * 1.5)}% Crit</strong></div>
    `;
    const actionBtn = document.createElement("button");
    actionBtn.className = "btn btn-primary";
    actionBtn.style.marginTop = "8px";
    if (currentRealm === "sunlit_courtyard") {
      actionBtn.textContent = "Enter Pet Training Pavilion";
      actionBtn.onclick = () => this.cb.onOpenPetPavilion();
    } else {
      actionBtn.textContent = "Visit Pet Master Rowan in Sunlit Courtyard to Train";
      actionBtn.disabled = true;
    }
    petCard.appendChild(actionBtn);
    this.modalBody.appendChild(petCard);
    const pantry = document.createElement("div");
    pantry.className = "grid-2";
    for (const s of PET_SNACKS) {
      const qty = prog.petSnacks?.[s.id] || 0;
      const sc = document.createElement("div");
      sc.className = "item-card";
      sc.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title" style="color:${s.color}">${s.name}</div>
          <span class="status-pill">Owned: ${qty}</span>
        </div>
        <div class="item-stats">+${s.xpBonus} Base Pet XP \xB7 +${s.powerGain} Pwr \xB7 +${s.guardGain} Grd \xB7 +${s.critGain} Crit \xB7 +${s.pipGain} Pip</div>
        <div class="item-stats">${s.description}</div>
      `;
      pantry.appendChild(sc);
    }
    this.modalBody.appendChild(pantry);
  }
  openPetPavilion(prog, view = "hub") {
    this.stopActiveMinigame();
    this.modalOpen = true;
    this.modalTitle.textContent = "Sanctuary Pet Training Pavilion";
    this.modalBackdrop.classList.remove("hidden");
    this.modalTabs.classList.remove("hidden");
    const totalSnacks = (prog.petSnacks?.star_berry || 0) + (prog.petSnacks?.ember_biscuit || 0) + (prog.petSnacks?.aether_tart || 0);
    this.modalTabs.innerHTML = "";
    const tabDefs = [
      { id: "hub", label: `Training Games (${prog.pet.name} Lv.${prog.pet.level})` },
      { id: "shop", label: `Pet Snack Shop (${prog.gold}g \xB7 ${totalSnacks} Owned)` }
    ];
    for (const t of tabDefs) {
      const btn = document.createElement("button");
      btn.className = `chip-btn ${view === t.id ? "selected" : ""}`;
      btn.textContent = t.label;
      btn.onclick = () => this.openPetPavilion(prog, t.id);
      this.modalTabs.appendChild(btn);
    }
    this.modalBody.innerHTML = "";
    if (view === "hub") {
      const pStats = prog.pet.stats || { power: 0, guard: 0, crit: 0, pip: 0 };
      const banner = document.createElement("div");
      banner.className = "item-card equipped";
      banner.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title">${prog.pet.name} \u2014 Lv. ${prog.pet.level} (${prog.pet.xp}/${prog.pet.xpToNext} XP)</div>
          <span class="status-pill ready">Snacks Ready: ${totalSnacks}</span>
        </div>
        <div class="item-stats">Complete a quick training minigame to earn a Rank Multiplier (up to 1.85x), then feed ${prog.pet.name} a Pet Snack for massive XP and permanent battle stats!</div>
        <div class="pet-stat-grid">
          <div class="pet-stat-pill"><div class="val">${pStats.power}</div><div class="lbl">Power</div></div>
          <div class="pet-stat-pill"><div class="val">${pStats.guard}</div><div class="lbl">Guard</div></div>
          <div class="pet-stat-pill"><div class="val">${pStats.crit}</div><div class="lbl">Crit</div></div>
          <div class="pet-stat-pill"><div class="val">${pStats.pip}</div><div class="lbl">Pip Mastery</div></div>
        </div>
      `;
      this.modalBody.appendChild(banner);
      const grid = document.createElement("div");
      grid.className = "grid-2";
      for (const mg of PET_MINIGAMES) {
        const card = document.createElement("div");
        card.className = "item-card";
        card.style.borderColor = mg.accent;
        card.innerHTML = `
          <div class="quest-card-header">
            <div class="item-title" style="color:${mg.accent}">${mg.title}</div>
            <span class="status-pill">${mg.statLabel}</span>
          </div>
          <div class="item-stats">${mg.subtitle}</div>
          <div class="item-stats" style="color:var(--gold);">Controls: ${mg.controlsHint}</div>
        `;
        const playBtn = document.createElement("button");
        playBtn.className = "btn btn-sm btn-primary";
        playBtn.textContent = `Play ${mg.title}`;
        playBtn.onclick = () => this.launchMinigame(mg.id, prog);
        card.appendChild(playBtn);
        grid.appendChild(card);
      }
      this.modalBody.appendChild(grid);
    } else {
      const shopIntro = document.createElement("div");
      shopIntro.className = "item-card";
      shopIntro.innerHTML = `
        <div class="item-title">Pet Master Rowan's Snack Pantry</div>
        <div class="item-stats">Spend Gold to stock up on Pet Snacks, or earn them as drops from battles and quests! Current Gold: <strong>${prog.gold}g</strong></div>
      `;
      this.modalBody.appendChild(shopIntro);
      const grid = document.createElement("div");
      grid.className = "grid-2";
      for (const s of PET_SNACKS) {
        const qty = prog.petSnacks?.[s.id] || 0;
        const canBuy = prog.gold >= s.costGold;
        const card = document.createElement("div");
        card.className = "item-card";
        card.innerHTML = `
          <div class="quest-card-header">
            <div class="item-title" style="color:${s.color}">${s.name}</div>
            <span class="status-pill">Owned: ${qty}</span>
          </div>
          <div class="item-stats">${s.rarity} Snack \xB7 +${s.xpBonus} Base Pet XP</div>
          <div class="item-stats">Stats: +${s.powerGain} Pwr \xB7 +${s.guardGain} Grd \xB7 +${s.critGain} Crit \xB7 +${s.pipGain} Pip</div>
          <div class="item-stats">${s.description}</div>
        `;
        const buyBtn = document.createElement("button");
        buyBtn.className = "btn btn-sm btn-primary";
        buyBtn.disabled = !canBuy;
        buyBtn.textContent = `Buy for ${s.costGold} Gold`;
        buyBtn.onclick = () => this.cb.onBuyPetSnack(s.id);
        card.appendChild(buyBtn);
        grid.appendChild(card);
      }
      this.modalBody.appendChild(grid);
    }
  }
  launchMinigame(minigameId, prog) {
    this.stopActiveMinigame();
    const meta = PET_MINIGAMES.find((m) => m.id === minigameId);
    this.modalTitle.textContent = `Pet Training: ${meta.title}`;
    this.modalTabs.classList.add("hidden");
    this.modalBody.innerHTML = "";
    const stage = document.createElement("div");
    stage.className = "minigame-stage";
    const hint = document.createElement("div");
    hint.className = "item-stats";
    hint.style.textAlign = "center";
    hint.textContent = `${meta.subtitle} (${meta.controlsHint})`;
    stage.appendChild(hint);
    const canvas = document.createElement("canvas");
    canvas.className = "minigame-canvas";
    stage.appendChild(canvas);
    const backBtn = document.createElement("button");
    backBtn.className = "btn btn-sm";
    backBtn.textContent = "Cancel Training";
    backBtn.onclick = () => this.openPetPavilion(prog, "hub");
    stage.appendChild(backBtn);
    this.modalBody.appendChild(stage);
    this.activeMinigame = new PetMinigameRunner(
      canvas,
      minigameId,
      prog.pet.name,
      (sfx) => this.cb.onPlaySfx(sfx),
      (result) => this.showMinigameFeedScreen(result, prog)
    );
  }
  showMinigameFeedScreen(result, prog) {
    this.stopActiveMinigame();
    const meta = PET_MINIGAMES.find((m) => m.id === result.minigameId);
    this.modalTitle.textContent = `Training Complete \u2014 ${result.rank} Rank!`;
    this.modalTabs.classList.add("hidden");
    this.modalBody.innerHTML = "";
    const summary = document.createElement("div");
    summary.className = "item-card equipped";
    summary.innerHTML = `
      <div class="quest-card-header">
        <div class="item-title">${meta.title} Score: ${result.score}</div>
        <span class="status-pill ready">${result.rank} Rank (${result.multiplier}x Boost)</span>
      </div>
      <div class="item-stats">Feed <strong>${prog.pet.name}</strong> a Pet Snack below to apply your <strong>${result.multiplier}x</strong> training multiplier and gain permanent battle stats!</div>
    `;
    this.modalBody.appendChild(summary);
    const grid = document.createElement("div");
    grid.className = "grid-2";
    for (const s of PET_SNACKS) {
      const qty = prog.petSnacks?.[s.id] || 0;
      const boostedXp = Math.round(s.xpBonus * result.multiplier);
      const card = document.createElement("div");
      card.className = "item-card";
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title" style="color:${s.color}">${s.name}</div>
          <span class="status-pill">Owned: ${qty}</span>
        </div>
        <div class="item-stats" style="color:var(--gold); font-weight:700;">+${boostedXp} Pet XP (${result.multiplier}x)</div>
        <div class="item-stats">+${s.powerGain} Pwr \xB7 +${s.guardGain} Grd \xB7 +${s.critGain} Crit \xB7 +${s.pipGain} Pip (+Focus Bonus!)</div>
      `;
      const feedBtn = document.createElement("button");
      feedBtn.className = "btn btn-sm btn-primary";
      feedBtn.disabled = qty <= 0;
      feedBtn.textContent = qty > 0 ? `Feed ${s.name}` : "Out of Stock";
      feedBtn.onclick = () => {
        this.cb.onFeedPetSnack(s.id, result);
        this.openPetPavilion(prog, "hub");
      };
      card.appendChild(feedBtn);
      grid.appendChild(card);
    }
    this.modalBody.appendChild(grid);
    const row = document.createElement("div");
    row.style.display = "flex";
    row.style.gap = "8px";
    row.style.justifyContent = "center";
    const shopBtn = document.createElement("button");
    shopBtn.className = "btn btn-sm";
    shopBtn.textContent = "Buy More Snacks";
    shopBtn.onclick = () => this.openPetPavilion(prog, "shop");
    row.appendChild(shopBtn);
    const skipBtn = document.createElement("button");
    skipBtn.className = "btn btn-sm";
    skipBtn.textContent = "Return to Pavilion";
    skipBtn.onclick = () => this.openPetPavilion(prog, "hub");
    row.appendChild(skipBtn);
    this.modalBody.appendChild(row);
  }
  renderQuestLogTab(prog, activeMountId, currentRealm) {
    const counts = {
      active: QUEST_DEFS.filter((q) => {
        const s = prog.quests[q.id]?.status;
        return s === "active" || s === "completed";
      }).length,
      available: QUEST_DEFS.filter((q) => prog.quests[q.id]?.status === "available").length,
      completed: QUEST_DEFS.filter((q) => prog.quests[q.id]?.status === "turned_in").length,
      all: QUEST_DEFS.length
    };
    const filterRow = document.createElement("div");
    filterRow.className = "quest-log-filters";
    const filters = [
      { id: "active", label: `Active (${counts.active})` },
      { id: "available", label: `Available (${counts.available})` },
      { id: "completed", label: `Completed (${counts.completed})` },
      { id: "all", label: `All (${counts.all})` }
    ];
    for (const f of filters) {
      const btn = document.createElement("button");
      btn.className = `chip-btn ${this.questFilter === f.id ? "selected" : ""}`;
      btn.textContent = f.label;
      btn.onclick = () => {
        this.questFilter = f.id;
        this.openGrimoireModal(prog, "quests", activeMountId, currentRealm);
      };
      filterRow.appendChild(btn);
    }
    this.modalBody.appendChild(filterRow);
    const filtered = QUEST_DEFS.filter((q) => {
      const s = prog.quests[q.id]?.status || "available";
      if (this.questFilter === "active") return s === "active" || s === "completed";
      if (this.questFilter === "available") return s === "available";
      if (this.questFilter === "completed") return s === "turned_in";
      return true;
    });
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "item-card";
      empty.innerHTML = `<div class="item-stats">No quests in this category yet. Explore the realms and speak to NPCs marked with floating golden crystals!</div>`;
      this.modalBody.appendChild(empty);
      return;
    }
    for (const q of filtered) {
      const qp = prog.quests[q.id] || { questId: q.id, status: "available", count: 0 };
      const isTracked = prog.trackedQuestId === q.id && (qp.status === "active" || qp.status === "completed");
      const isReady = qp.status === "completed";
      const isTurnedIn = qp.status === "turned_in";
      const realmCfg = REALM_CONFIGS[q.realm];
      const realmColor = REALM_BADGE_COLORS[q.realm];
      const pct = isTurnedIn ? 100 : Math.min(100, Math.round(qp.count / q.targetCount * 100));
      const statusText = isTracked ? isReady ? "\u2605 TRACKED \xB7 READY" : "\u2605 TRACKED" : isReady ? "READY TO TURN IN" : isTurnedIn ? "COMPLETED" : qp.status === "active" ? "ACTIVE" : "AVAILABLE";
      const statusClass = isReady ? "ready" : isTurnedIn ? "done" : "";
      const rewardChips = [
        `<span class="reward-chip">+${q.rewardXp} XP</span>`,
        `<span class="reward-chip">+${q.rewardGold} Gold</span>`,
        `<span class="reward-chip">+${q.rewardEssence} Essence</span>`
      ];
      if (q.rewardGearId && GEAR_MAP[q.rewardGearId]) {
        const g = GEAR_MAP[q.rewardGearId];
        rewardChips.push(`<span class="reward-chip special">Gear: ${g.name}</span>`);
      }
      if (q.rewardCardId && CARD_MAP[q.rewardCardId]) {
        const c = CARD_MAP[q.rewardCardId];
        rewardChips.push(`<span class="reward-chip special">Spell: ${c.name}</span>`);
      }
      if (q.rewardMountId && MOUNT_MAP[q.rewardMountId]) {
        const m = MOUNT_MAP[q.rewardMountId];
        rewardChips.push(`<span class="reward-chip special">Mount: ${m.name}</span>`);
      }
      if (q.rewardSnackId && PET_SNACK_MAP[q.rewardSnackId]) {
        const s = PET_SNACK_MAP[q.rewardSnackId];
        rewardChips.push(`<span class="reward-chip special">${q.rewardSnackCount || 1}x ${s.name}</span>`);
      }
      const card = document.createElement("div");
      card.className = `item-card ${isTracked || isReady ? "equipped" : ""}`;
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title">${q.title}</div>
          <div class="quest-badges">
            <span class="realm-pill" style="border-color:${realmColor}; color:${realmColor};">${realmCfg.name}</span>
            <span class="status-pill ${statusClass}">${statusText}</span>
          </div>
        </div>
        <div class="item-stats">Quest Giver: <strong>${q.giverName}</strong> \xB7 Realm: <strong>${realmCfg.name}</strong></div>
        <div class="item-stats">${q.description}</div>
        <div class="bar-wrap" style="margin:2px 0;">
          <div class="bar-label">
            <span>${isReady ? `Return to ${q.giverName} in ${realmCfg.name}` : isTurnedIn ? "Objective Complete" : "Objective Progress"}</span>
            <span>${isTurnedIn ? q.targetCount : qp.count} / ${q.targetCount}</span>
          </div>
          <div class="bar-track" style="height:8px;">
            <div class="bar-fill ${isReady || isTurnedIn ? "pet-fill" : "xp-fill"}" style="width:${pct}%"></div>
          </div>
        </div>
        <div class="reward-row">${rewardChips.join("")}</div>
      `;
      if (qp.status === "active" || qp.status === "completed") {
        const trackBtn = document.createElement("button");
        trackBtn.className = `btn btn-sm ${isTracked ? "" : "btn-primary"}`;
        trackBtn.style.alignSelf = "flex-start";
        trackBtn.style.marginTop = "4px";
        trackBtn.textContent = isTracked ? "Tracking on HUD \u2605" : "Track Quest";
        trackBtn.disabled = isTracked;
        trackBtn.onclick = () => {
          this.cb.onTrackQuest(q.id);
          this.openGrimoireModal(prog, "quests", activeMountId, currentRealm);
        };
        card.appendChild(trackBtn);
      }
      this.modalBody.appendChild(card);
    }
  }
  openNpcDialogue(npc, prog) {
    this.stopActiveMinigame();
    if (npc.isPetMaster) {
      this.openPetPavilion(prog, "hub");
      return;
    }
    this.modalOpen = true;
    this.modalTitle.textContent = `${npc.name} \u2014 ${npc.title}`;
    this.modalBackdrop.classList.remove("hidden");
    this.modalTabs.classList.add("hidden");
    this.modalBody.innerHTML = "";
    const greet = document.createElement("p");
    greet.style.margin = "0 0 8px 0";
    greet.style.fontSize = "16px";
    greet.textContent = `"${npc.greeting}"`;
    this.modalBody.appendChild(greet);
    for (const qId of npc.questIds) {
      const q = QUEST_DEFS.find((d) => d.id === qId);
      const qp = prog.quests[qId];
      if (!q || !qp) continue;
      const card = document.createElement("div");
      card.className = "item-card";
      const extras = [];
      if (q.rewardGearId && GEAR_MAP[q.rewardGearId]) extras.push(GEAR_MAP[q.rewardGearId].name);
      if (q.rewardCardId && CARD_MAP[q.rewardCardId]) extras.push(`Spell: ${CARD_MAP[q.rewardCardId].name}`);
      if (q.rewardMountId && MOUNT_MAP[q.rewardMountId]) extras.push(`Mount: ${MOUNT_MAP[q.rewardMountId].name}`);
      if (q.rewardSnackId && PET_SNACK_MAP[q.rewardSnackId]) {
        extras.push(`${q.rewardSnackCount || 1}x ${PET_SNACK_MAP[q.rewardSnackId].name}`);
      }
      const extraText = extras.length > 0 ? ` + ${extras.join(" + ")}` : "";
      card.innerHTML = `
        <div class="item-title">${q.title}</div>
        <div class="item-stats">${q.description}</div>
        <div class="item-stats" style="color:var(--gold)">Rewards: ${q.rewardXp} XP, ${q.rewardGold} Gold, ${q.rewardEssence} Essence${extraText}</div>
      `;
      const btn = document.createElement("button");
      btn.className = "btn btn-sm";
      if (qp.status === "available") {
        btn.classList.add("btn-primary");
        btn.textContent = "Accept Quest";
        btn.onclick = () => {
          this.cb.onAcceptQuest(q.id);
          this.openNpcDialogue(npc, prog);
        };
      } else if (qp.status === "active") {
        btn.textContent = `In Progress (${qp.count} / ${q.targetCount})`;
        btn.disabled = true;
      } else if (qp.status === "completed") {
        btn.classList.add("btn-primary");
        btn.textContent = "Claim Reward!";
        btn.onclick = () => {
          this.cb.onTurnInQuest(q.id);
          this.openNpcDialogue(npc, prog);
        };
      } else {
        btn.textContent = "Completed";
        btn.disabled = true;
      }
      card.appendChild(btn);
      this.modalBody.appendChild(card);
    }
  }
  openBattleResult(victory, lines, onContinue) {
    this.stopActiveMinigame();
    this.modalOpen = true;
    this.modalTitle.textContent = victory ? "Spell Duel Victory!" : "Returned to Aether Academy";
    this.modalBackdrop.classList.remove("hidden");
    this.modalTabs.classList.add("hidden");
    this.modalBody.innerHTML = "";
    for (const line of lines) {
      const p = document.createElement("div");
      p.className = "item-card";
      p.textContent = line;
      this.modalBody.appendChild(p);
    }
    const btn = document.createElement("button");
    btn.className = "btn btn-primary";
    btn.textContent = "Continue Adventure";
    btn.onclick = () => {
      this.closeModal();
      onContinue();
    };
    this.modalBody.appendChild(btn);
  }
  stopActiveMinigame() {
    if (this.activeMinigame) {
      this.activeMinigame.dispose();
      this.activeMinigame = null;
    }
  }
  closeModal() {
    this.stopActiveMinigame();
    this.modalOpen = false;
    this.modalBackdrop.classList.add("hidden");
    this.cb.onModalToggle(false);
  }
};

// src/main.ts
var SAVE_KEY = "spellweaver_save_v1";
var SpellweaverGame = class {
  canvas;
  world;
  ui;
  battle;
  audio = createAudio({ bgmVolume: 0.42, sfxVolume: 0.65, muteStorageKey: "spellweaver_mute" });
  timer = new THREE4.Timer();
  screen = "title";
  paused = false;
  contextLost = false;
  audioUnlocked = false;
  currentBgm = null;
  boundLoop = (t) => this.loop(t);
  markerStates = {};
  customization = { ...DEFAULT_CUSTOMIZATION };
  progression = createInitialProgression(DEFAULT_CUSTOMIZATION.school);
  savedData = null;
  activeBattleEnemyId = null;
  postBattleImmunity = 0;
  scalingBossSpawnTimer = 38;
  // Input state
  keys = /* @__PURE__ */ new Set();
  draggingOrbit = false;
  lastPointerX = 0;
  lastPointerY = 0;
  nearestInteract = null;
  constructor() {
    this.canvas = document.getElementById("game-canvas");
    this.world = new GameWorld(this.canvas);
    this.battle = new BattleEngine({
      onPlaySfx: (key) => this.playSfx(key),
      onCastVfx: (caster, card, hitAmount, missed, targetIndex = 0, isCrit = false) => {
        const targetRole = card.type === "attack" || card.type === "trap" ? caster === "player" ? "enemy" : "player" : caster;
        this.world.triggerSpellVfx(
          caster,
          card,
          missed,
          () => {
            const pos = this.world.getBattleTargetScreenPos(targetRole, targetIndex);
            if (missed) {
              this.ui.spawnFloatingNumber(pos.x, pos.y, "Fizzle!", "#cbd5e1");
            } else if (card.type === "attack") {
              this.playSfx("hit_impact");
              const txt = isCrit ? `-${hitAmount} CRIT!` : `-${hitAmount}`;
              this.ui.spawnFloatingNumber(pos.x, pos.y, txt, isCrit ? "#f4cc6c" : SCHOOL_INFO[card.school].color);
            } else if (card.type === "heal") {
              this.ui.spawnFloatingNumber(pos.x, pos.y, `+${hitAmount} HP`, "#4ade80");
            } else if (card.type === "ward") {
              this.ui.spawnFloatingNumber(pos.x, pos.y, `-${hitAmount}% Ward`, "#4cc9f0");
            } else if (card.type === "blade") {
              this.ui.spawnFloatingNumber(pos.x, pos.y, `+${hitAmount}% Blade`, "#fbbf24");
            } else if (card.type === "trap") {
              this.ui.spawnFloatingNumber(pos.x, pos.y, `+${hitAmount}% Trap`, "#c084fc");
            } else if (card.type === "utility") {
              this.ui.spawnFloatingNumber(pos.x, pos.y, card.name, "#f4cc6c");
            }
          },
          targetIndex
        );
      },
      onStateChange: () => this.syncBattleUI(),
      onBattleFinished: (victory, summaryLines) => this.handleBattleFinished(victory, summaryLines)
    });
    this.ui = new GameUI(this.customization, {
      onCustomizeChange: (custom) => {
        const schoolChanged = custom.school !== this.customization.school;
        this.customization = custom;
        this.world.applyWizardCustomization(custom, void 0, schoolChanged);
        this.playSfx("ui_click");
      },
      onStartNewGame: (custom) => this.startNewGame(custom),
      onContinueSave: () => this.continueSavedGame(),
      onPlayCard: (idx) => this.battle.playPlayerCard(idx, this.progression),
      onSelectBattleTarget: (enemyIdx) => this.battle.selectTarget(enemyIdx),
      onPassTurn: () => this.battle.passTurn(this.progression),
      onRetreatBattle: () => this.retreatFromBattle(),
      onEquipGear: (gearId) => this.equipGear(gearId),
      onCraftGear: (gearId) => this.craftGear(gearId),
      onToggleDeckCard: (cardId) => this.toggleDeckCard(cardId),
      onAcceptQuest: (qId) => this.acceptQuest(qId),
      onTurnInQuest: (qId) => this.turnInQuest(qId),
      onTrackQuest: (qId) => this.trackQuest(qId),
      onToggleMount: () => this.toggleMount(),
      onSelectMount: (mountId) => this.selectMount(mountId),
      onUnlockMount: (mountId) => this.unlockMount(mountId),
      onBuyPetSnack: (snackId) => this.buyPetSnack(snackId),
      onFeedPetSnack: (snackId, result) => this.feedPetSnack(snackId, result),
      onOpenPetPavilion: () => this.openPetPavilion(),
      onPlaySfx: (key) => this.playSfx(key),
      onToggleMute: () => {
        this.unlockAudio();
        const muted = this.audio.toggleMute();
        this.ui.setMuteLabel(muted);
      },
      onInteractClick: () => this.triggerInteract(),
      onModalToggle: (open, tab) => {
        if (open && this.screen === "playing") {
          this.ui.openGrimoireModal(this.progression, tab, this.world.activeMountId, this.world.currentRealm);
          setTouchControls(null);
        } else if (!open && this.screen === "playing") {
          this.enableExploreTouchControls();
        }
      },
      onChangeSchool: (school) => this.changeActiveSchool(school)
    });
    this.bindEvents();
    this.registerWindowHandle();
    this.boot();
  }
  async boot() {
    try {
      await Promise.all([
        this.world.loadAssets(),
        this.audio.load({
          bgm_explore: "assets/audio/bgm_explore.mp3",
          bgm_battle: "assets/audio/bgm_battle.mp3",
          ui_click: "assets/audio/ui_click.wav",
          jump: "assets/audio/jump.wav",
          card_draw: "assets/audio/card_draw.wav",
          card_play: "assets/audio/card_play.wav",
          spell_ember: "assets/audio/spell_ember.wav",
          spell_frost: "assets/audio/spell_frost.wav",
          spell_tempest: "assets/audio/spell_tempest.wav",
          spell_verdant: "assets/audio/spell_verdant.wav",
          shield_ward: "assets/audio/shield_ward.wav",
          hit_impact: "assets/audio/hit_impact.wav",
          portal: "assets/audio/portal.wav",
          shard_pickup: "assets/audio/shard_pickup.wav",
          level_up: "assets/audio/level_up.wav",
          quest_complete: "assets/audio/quest_complete.wav"
        }),
        document.fonts?.ready ?? Promise.resolve()
      ]);
      const rawSave = await loadState(SAVE_KEY, null);
      if (rawSave && rawSave.schemaVersion === 1 && rawSave.customization && rawSave.progression) {
        this.savedData = rawSave;
      }
      this.world.applyWizardCustomization(this.customization);
      this.ui.setMuteLabel(this.audio.isMuted());
      this.ui.setReady(Boolean(this.savedData));
      registerAutoSave(() => {
        if (this.screen === "playing" || this.screen === "battle") {
          return { [SAVE_KEY]: this.buildSaveSnapshot() };
        }
        return void 0;
      }, { intervalMs: 12e3 });
      this.timer.reset();
      requestAnimationFrame(this.boundLoop);
    } catch (err) {
      console.error("Boot error:", err);
      const status = document.getElementById("loading-status");
      if (status) status.textContent = "Failed to load realm assets. Please reload.";
    }
  }
  bindEvents() {
    window.addEventListener("resize", () => this.world.resize());
    this.canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.contextLost = true;
      this.paused = true;
      if (this.screen !== "title") {
        this.ui.showToast("Graphics context interrupted \u2014 restoring...", 4e3);
      }
    });
    this.canvas.addEventListener("webglcontextrestored", () => {
      this.contextLost = false;
      this.world.handleContextRestored();
      this.timer.reset();
      this.paused = document.hidden;
      if (this.screen !== "title") {
        this.ui.showToast("Graphics restored!", 2200);
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.paused = true;
        this.audio.context?.suspend?.().catch(() => {
        });
      } else {
        if (!this.contextLost) {
          this.paused = false;
          this.timer.reset();
        }
        if (this.audioUnlocked && !this.audio.isMuted()) {
          this.audio.context?.resume?.().catch(() => {
          });
        }
      }
    });
    window.addEventListener("keydown", (e) => {
      if (document.activeElement?.tagName === "INPUT") return;
      this.keys.add(e.code);
      if (this.screen === "playing" && !this.ui.modalOpen) {
        if (e.code === "Space" && this.world.isGrounded) {
          const boost = this.world.activeMountId ? MOUNT_MAP[this.world.activeMountId].jumpBoost : 0;
          this.world.playerVelY = 7.8 + boost;
          this.world.isGrounded = false;
          this.playSfx("jump");
        } else if (e.code === "KeyE") {
          this.triggerInteract();
        } else if (e.code === "KeyM") {
          this.toggleMount();
        } else if (e.code === "KeyJ") {
          e.preventDefault();
          this.openGrimoire("quests");
        } else if (e.code === "Tab") {
          e.preventDefault();
          this.openGrimoire("gear");
        }
      } else if (this.ui.modalOpen && (e.code === "Escape" || e.code === "Tab")) {
        e.preventDefault();
        this.ui.closeModal();
      }
    });
    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
    });
    this.canvas.addEventListener("pointerdown", (e) => {
      this.unlockAudio();
      if (this.screen === "playing" && !this.ui.modalOpen) {
        this.draggingOrbit = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
      }
    });
    window.addEventListener("pointermove", (e) => {
      if (!this.draggingOrbit || this.screen !== "playing") return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.world.camYaw -= dx * 65e-4;
      this.world.camPitch = Math.max(0.14, Math.min(0.82, this.world.camPitch + dy * 5e-3));
    });
    window.addEventListener("pointerup", () => {
      this.draggingOrbit = false;
    });
  }
  unlockAudio() {
    if (this.audioUnlocked) return;
    this.audioUnlocked = true;
    this.audio.unlock();
    if (this.screen === "battle") this.switchBgm("battle");
    else if (this.screen === "playing") this.switchBgm("explore");
  }
  switchBgm(mode) {
    if (!this.audioUnlocked || this.currentBgm === mode) return;
    this.currentBgm = mode;
    this.audio.playBgm(mode === "battle" ? "bgm_battle" : "bgm_explore", { loop: true, fadeMs: 350 });
  }
  playSfx(key) {
    if (!this.audioUnlocked) return;
    this.audio.playSfx(key);
  }
  enableExploreTouchControls() {
    setTouchControls({
      dpad: "wasd",
      a: { label: "Jump", key: "Space" },
      b: { label: "Act", key: "KeyE" },
      x: { label: "Mount", key: "KeyM" },
      look: (dx, dy) => {
        if (this.screen === "playing" && !this.ui.modalOpen) {
          this.world.camYaw -= dx * 8e-3;
          this.world.camPitch = Math.max(0.14, Math.min(0.82, this.world.camPitch + dy * 6e-3));
        }
      }
    });
  }
  openGrimoire(tab) {
    if (this.screen !== "playing") return;
    this.playSfx("ui_click");
    this.ui.openGrimoireModal(this.progression, tab, this.world.activeMountId, this.world.currentRealm);
    setTouchControls(null);
  }
  openPetPavilion() {
    if (this.screen !== "playing") return;
    this.playSfx("ui_click");
    this.ui.openPetPavilion(this.progression, "hub");
    setTouchControls(null);
  }
  buyPetSnack(snackId) {
    const def = PET_SNACK_MAP[snackId];
    if (!def || this.progression.gold < def.costGold) return;
    this.progression.gold -= def.costGold;
    this.progression.petSnacks[snackId] = (this.progression.petSnacks[snackId] || 0) + 1;
    this.playSfx("shard_pickup");
    this.ui.showToast(`Purchased ${def.name}!`);
    this.refreshExploreHud();
    this.ui.openPetPavilion(this.progression, "shop");
    this.saveProgress();
  }
  feedPetSnack(snackId, result) {
    const def = PET_SNACK_MAP[snackId];
    const qty = this.progression.petSnacks[snackId] || 0;
    if (!def || qty <= 0) return;
    this.progression.petSnacks[snackId] = qty - 1;
    const mult = result ? result.multiplier : 1;
    const xpGain = Math.round(def.xpBonus * mult);
    const bonusFocus = result && (result.rank === "Gold" || result.rank === "Silver") ? result.rank === "Gold" ? 2 : 1 : 0;
    const stats = this.progression.pet.stats;
    stats.power += def.powerGain + (result?.statFocus === "power" ? bonusFocus : 0);
    stats.guard += def.guardGain + (result?.statFocus === "guard" ? bonusFocus : 0);
    stats.crit += def.critGain + (result?.statFocus === "crit" ? bonusFocus : 0);
    stats.pip += def.pipGain + (result?.statFocus === "pip" ? bonusFocus : 0);
    this.progression.pet.xp += xpGain;
    let petLeveled = false;
    while (this.progression.pet.xp >= this.progression.pet.xpToNext) {
      this.progression.pet.xp -= this.progression.pet.xpToNext;
      this.progression.pet.level += 1;
      this.progression.pet.xpToNext = Math.round(this.progression.pet.xpToNext * 1.65);
      petLeveled = true;
    }
    const updated = computePlayerStats(this.progression);
    this.progression.hp = Math.min(updated.maxHp, this.progression.hp + 15);
    this.progression.score += xpGain * 6;
    this.playSfx(petLeveled ? "level_up" : "quest_complete");
    this.ui.showToast(
      petLeveled ? `\u2605 ${this.progression.pet.name} reached Lv. ${this.progression.pet.level} (+${xpGain} XP & permanent stats)!` : `${this.progression.pet.name} loved the ${def.name}! (+${xpGain} Pet XP & stats!)`,
      3400
    );
    this.refreshExploreHud();
    this.saveProgress();
  }
  refreshExploreHud() {
    this.ui.updateExploreHud(
      this.customization,
      this.progression,
      this.world.currentRealm,
      this.world.activeMountId
    );
  }
  startNewGame(custom) {
    this.unlockAudio();
    this.customization = { ...custom };
    this.progression = createInitialProgression(custom.school);
    const stats = computePlayerStats(this.progression);
    this.progression.hp = stats.maxHp;
    this.scalingBossSpawnTimer = 34;
    deleteState(SAVE_KEY).catch(() => {
    });
    this.world.setMountVisual(null, true);
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe);
    this.world.loadRealm("sunlit_courtyard", this.progression.collectedShards);
    this.screen = "playing";
    this.ui.setScreen("playing");
    this.ui.setScalingBossBanner(null);
    this.refreshExploreHud();
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.enableExploreTouchControls();
    this.switchBgm("explore");
    this.playSfx("portal");
    this.ui.showToast(`Welcome to Aether Academy, ${custom.name}!`);
    this.saveProgress();
  }
  continueSavedGame() {
    if (!this.savedData) return;
    this.unlockAudio();
    this.customization = { ...DEFAULT_CUSTOMIZATION, ...this.savedData.customization };
    const defaults = createInitialProgression(this.customization.school);
    const savedProg = this.savedData.progression;
    const mergedQuests = { ...defaults.quests, ...savedProg.quests || {} };
    const ownedMountIds = Array.isArray(savedProg.ownedMountIds) && savedProg.ownedMountIds.length > 0 ? savedProg.ownedMountIds : ["flying_carpet"];
    const selectedMountId = savedProg.selectedMountId && ownedMountIds.includes(savedProg.selectedMountId) ? savedProg.selectedMountId : ownedMountIds[0];
    const mergedPet = {
      ...defaults.pet,
      ...savedProg.pet || {},
      stats: {
        ...defaults.pet.stats,
        ...savedProg.pet?.stats || {}
      }
    };
    const mergedSnacks = {
      ...defaults.petSnacks,
      ...savedProg.petSnacks || {}
    };
    const unlockedSet = new Set(savedProg.unlockedCardIds || defaults.unlockedCardIds);
    const currentLv = savedProg.level || 1;
    for (const c of SPELL_CARDS) {
      if (!c.unlockSource && c.unlockLevel <= currentLv) {
        unlockedSet.add(c.id);
      }
    }
    this.progression = {
      ...defaults,
      ...savedProg,
      pet: mergedPet,
      petSnacks: mergedSnacks,
      unlockedCardIds: Array.from(unlockedSet),
      quests: mergedQuests,
      trackedQuestId: savedProg.trackedQuestId ?? defaults.trackedQuestId,
      ownedMountIds,
      selectedMountId,
      scalingBossesDefeated: savedProg.scalingBossesDefeated || 0,
      finalBossDefeated: Boolean(savedProg.finalBossDefeated),
      visitedRealms: Array.isArray(savedProg.visitedRealms) ? savedProg.visitedRealms : ["sunlit_courtyard"]
    };
    const realm = REALM_CONFIGS[this.savedData.realm] ? this.savedData.realm : "sunlit_courtyard";
    this.world.setMountVisual(null, true);
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe);
    this.world.loadRealm(realm, this.progression.collectedShards);
    if (this.savedData.playerPos && Number.isFinite(this.savedData.playerPos.x)) {
      this.world.playerPos.set(
        Math.max(-30, Math.min(30, this.savedData.playerPos.x)),
        0,
        Math.max(-30, Math.min(30, this.savedData.playerPos.z))
      );
    }
    this.screen = "playing";
    this.ui.setScreen("playing");
    this.ui.setScalingBossBanner(null);
    this.refreshExploreHud();
    const stats = computePlayerStats(this.progression);
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.enableExploreTouchControls();
    this.switchBgm("explore");
    this.playSfx("portal");
    this.ui.showToast(`Welcome back, ${this.customization.name}!`);
  }
  toggleMount() {
    if (this.screen !== "playing") return;
    if (this.world.activeMountId) {
      this.dismount(false);
    } else {
      const mountId = this.progression.selectedMountId || "flying_carpet";
      if (!this.progression.ownedMountIds.includes(mountId)) return;
      this.world.setMountVisual(mountId, false);
      this.playSfx("shield_ward");
      this.ui.showToast(`Summoned ${MOUNT_MAP[mountId].name}!`);
      this.refreshExploreHud();
    }
  }
  dismount(silent = false) {
    if (!this.world.activeMountId) return;
    this.world.setMountVisual(null, silent);
    if (!silent) {
      this.playSfx("ui_click");
      this.ui.showToast("Dismounted.");
    }
    this.refreshExploreHud();
  }
  selectMount(mountId) {
    if (!this.progression.ownedMountIds.includes(mountId)) return;
    this.progression.selectedMountId = mountId;
    this.playSfx("ui_click");
    if (this.world.activeMountId && this.world.activeMountId !== mountId) {
      this.world.setMountVisual(mountId, false);
      this.ui.showToast(`Switched mount to ${MOUNT_MAP[mountId].name}!`);
    }
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, "mounts", this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }
  unlockMount(mountId) {
    const def = MOUNT_MAP[mountId];
    if (!def || this.progression.ownedMountIds.includes(mountId)) return;
    if (def.unlockGold === void 0 || def.unlockEssence === void 0) return;
    if (this.progression.gold < def.unlockGold || this.progression.essence < def.unlockEssence) return;
    this.progression.gold -= def.unlockGold;
    this.progression.essence -= def.unlockEssence;
    this.progression.ownedMountIds.push(mountId);
    this.progression.selectedMountId = mountId;
    this.playSfx("level_up");
    this.ui.showToast(`Unlocked ${def.name}! Press M to summon.`);
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, "mounts", this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }
  travelToRealm(targetRealm) {
    this.dismount(true);
    if (!this.progression.visitedRealms.includes(targetRealm)) {
      this.progression.visitedRealms.push(targetRealm);
    }
    this.world.loadRealm(targetRealm, this.progression.collectedShards);
    this.ui.setScalingBossBanner(null);
    this.playSfx("portal");
    this.world.spawnSparks(this.world.playerPos.clone().add(new THREE4.Vector3(0, 1.2, 0)), 5032432, 28);
    this.refreshExploreHud();
    this.ui.showToast(`Arrived at ${REALM_CONFIGS[targetRealm].name}!`);
    this.scalingBossSpawnTimer = 18 + Math.random() * 24;
    this.saveProgress();
  }
  spawnScalingBossInRealm() {
    if (this.screen !== "playing" || this.world.scalingBoss) return;
    const comp = computeWorldCompletion(this.progression);
    this.world.spawnScalingBoss(comp.scaledBossLevel, comp.tier);
    this.playSfx("portal");
    const msg = `\u26A1 Rival Magister Vex (Lv.${comp.scaledBossLevel}) appeared! Follow the Crimson Beacon!`;
    this.ui.showToast(msg, 4200);
    this.ui.setScalingBossBanner(`\u26A1 Scaling Boss Active: Rival Magister Vex (Lv.${comp.scaledBossLevel} \xB7 Tier ${comp.tier})`);
  }
  startBattle(enemyTemplateId, enemyInstanceId) {
    if (this.screen === "battle") return;
    this.dismount(true);
    this.activeBattleEnemyId = enemyInstanceId;
    this.screen = "battle";
    setTouchControls(null);
    this.ui.closeModal();
    this.ui.setScreen("battle");
    const tpl = ENEMY_TEMPLATES[enemyTemplateId] || ENEMY_TEMPLATES.courtyard_golem;
    this.world.enterBattleStage(enemyTemplateId, tpl.minions || []);
    this.battle.startBattle(this.customization, this.progression, enemyTemplateId, enemyInstanceId);
    this.switchBgm("battle");
    this.syncBattleUI();
  }
  syncBattleUI() {
    const st = this.battle.state;
    if (!st) return;
    this.world.setWardVisual(st.player.wards.length > 0);
    st.enemies.forEach((en, idx) => {
      this.world.setBattleEnemyAlive(idx, en.hp > 0);
    });
    this.ui.updateLowHealthPulse(st.player.hp, st.player.maxHp, true);
    this.ui.updateBattleHud(st, (cardId) => {
      const card = CARD_MAP[cardId];
      return card ? this.battle.canAffordCard(st.player, card) : false;
    });
  }
  handleBattleFinished(victory, summaryLines) {
    this.world.setWardVisual(false);
    const defeatedId = victory ? this.activeBattleEnemyId ?? void 0 : void 0;
    this.activeBattleEnemyId = null;
    if (!victory) {
      this.world.loadRealm("sunlit_courtyard", this.progression.collectedShards);
    }
    this.world.exitBattleStage(defeatedId);
    this.ui.setScalingBossBanner(
      this.world.scalingBoss ? `\u26A1 Scaling Boss Active: Rival Magister Vex (Lv.${this.world.scalingBoss.level} \xB7 Tier ${this.world.scalingBoss.tier})` : null
    );
    this.postBattleImmunity = 3.2;
    this.screen = "playing";
    this.ui.setScreen("playing");
    this.switchBgm("explore");
    const stats = computePlayerStats(this.progression);
    this.refreshExploreHud();
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.saveProgress();
    this.ui.openBattleResult(victory, summaryLines, () => {
      this.enableExploreTouchControls();
    });
  }
  retreatFromBattle() {
    this.battle.retreat();
    this.world.exitBattleStage();
    this.postBattleImmunity = 3.5;
    this.activeBattleEnemyId = null;
    this.screen = "playing";
    this.ui.setScreen("playing");
    this.enableExploreTouchControls();
    this.switchBgm("explore");
    const stats = computePlayerStats(this.progression);
    this.refreshExploreHud();
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.ui.showToast("Retreated from the duel circle.");
  }
  equipGear(gearId) {
    const item = GEAR_MAP[gearId];
    if (!item || !this.progression.ownedGearIds.includes(gearId)) return;
    this.progression.equipped[item.slot] = gearId;
    const stats = computePlayerStats(this.progression);
    this.progression.hp = Math.min(stats.maxHp, this.progression.hp + 15);
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe);
    this.playSfx("ui_click");
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, "gear", this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }
  craftGear(gearId) {
    const item = GEAR_MAP[gearId];
    if (!item || item.craftGold === void 0 || item.craftEssence === void 0) return;
    if (this.progression.gold < item.craftGold || this.progression.essence < item.craftEssence) return;
    this.progression.gold -= item.craftGold;
    this.progression.essence -= item.craftEssence;
    if (!this.progression.ownedGearIds.includes(gearId)) {
      this.progression.ownedGearIds.push(gearId);
    }
    this.progression.equipped[item.slot] = gearId;
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe);
    this.playSfx("level_up");
    this.ui.showToast(`Crafted & equipped ${item.name}!`);
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, "gear", this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }
  changeActiveSchool(school) {
    if (!SCHOOL_INFO[school]) return;
    this.customization.school = school;
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe, true);
    if (this.battle.state) {
      this.battle.state.player.school = school;
      this.syncBattleUI();
    }
    this.playSfx("shield_ward");
    this.ui.showToast(`Attuned to ${SCHOOL_INFO[school].name} School Aura!`);
    this.refreshExploreHud();
    if (this.ui.modalOpen) {
      this.ui.openGrimoireModal(this.progression, "gear", this.world.activeMountId, this.world.currentRealm);
    }
    this.saveProgress();
  }
  toggleDeckCard(cardId) {
    if (!this.progression.unlockedCardIds.includes(cardId)) return;
    const deck = this.progression.deckCardIds;
    const count = deck.filter((id) => id === cardId).length;
    if (count === 0 || count === 1) {
      deck.push(cardId);
    } else {
      if (deck.length - count < 8) {
        this.ui.showToast("Deck must have at least 8 spell cards!");
        return;
      }
      this.progression.deckCardIds = deck.filter((id) => id !== cardId);
    }
    this.playSfx("card_draw");
    this.ui.openGrimoireModal(this.progression, "deck", this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }
  trackQuest(questId) {
    const qp = this.progression.quests[questId];
    if (!qp || qp.status !== "active" && qp.status !== "completed") return;
    this.progression.trackedQuestId = questId;
    const q = QUEST_DEFS.find((d) => d.id === questId);
    this.playSfx("ui_click");
    if (q) this.ui.showToast(`Tracking Quest: ${q.title}`);
    this.refreshExploreHud();
    this.saveProgress();
  }
  acceptQuest(questId) {
    const qp = this.progression.quests[questId];
    if (!qp || qp.status !== "available") return;
    qp.status = "active";
    this.progression.trackedQuestId = questId;
    this.playSfx("ui_click");
    this.ui.showToast("Quest Accepted & Tracked!");
    this.refreshExploreHud();
    this.saveProgress();
  }
  turnInQuest(questId) {
    const q = QUEST_DEFS.find((d) => d.id === questId);
    const qp = this.progression.quests[questId];
    if (!q || !qp || qp.status !== "completed") return;
    qp.status = "turned_in";
    this.progression.xp += q.rewardXp;
    this.progression.gold += q.rewardGold;
    this.progression.essence += q.rewardEssence;
    this.progression.score += q.rewardXp * 15;
    if (q.rewardGearId && !this.progression.ownedGearIds.includes(q.rewardGearId)) {
      this.progression.ownedGearIds.push(q.rewardGearId);
    }
    if (q.rewardCardId && !this.progression.unlockedCardIds.includes(q.rewardCardId)) {
      this.progression.unlockedCardIds.push(q.rewardCardId);
      this.progression.deckCardIds.push(q.rewardCardId);
    }
    if (q.rewardMountId && !this.progression.ownedMountIds.includes(q.rewardMountId)) {
      this.progression.ownedMountIds.push(q.rewardMountId);
      this.progression.selectedMountId = q.rewardMountId;
    }
    if (q.rewardSnackId) {
      this.progression.petSnacks[q.rewardSnackId] = (this.progression.petSnacks[q.rewardSnackId] || 0) + (q.rewardSnackCount || 1);
    }
    const newlyUnlocked = [];
    while (this.progression.xp >= this.progression.xpToNext) {
      this.progression.xp -= this.progression.xpToNext;
      this.progression.level += 1;
      this.progression.xpToNext = Math.round(this.progression.xpToNext * 1.65);
      for (const c of SPELL_CARDS) {
        if (!c.unlockSource && c.unlockLevel <= this.progression.level && !this.progression.unlockedCardIds.includes(c.id)) {
          this.progression.unlockedCardIds.push(c.id);
          newlyUnlocked.push(c.name);
        }
      }
    }
    if (this.progression.trackedQuestId === questId) {
      const nextActive = QUEST_DEFS.find((d) => {
        const s = this.progression.quests[d.id]?.status;
        return s === "active" || s === "completed";
      });
      this.progression.trackedQuestId = nextActive ? nextActive.id : null;
    }
    const stats = computePlayerStats(this.progression);
    this.progression.hp = stats.maxHp;
    this.playSfx(newlyUnlocked.length > 0 ? "level_up" : "quest_complete");
    this.ui.showToast(
      newlyUnlocked.length > 0 ? `Quest Complete! Lv.${this.progression.level} \u2014 Unlocked ${newlyUnlocked.length} new spells!` : `Quest Completed: ${q.title}!`,
      3600
    );
    this.refreshExploreHud();
    this.saveProgress();
  }
  triggerInteract() {
    if (this.screen !== "playing" || this.ui.modalOpen || !this.nearestInteract) return;
    const item = this.nearestInteract;
    if (item.type === "portal") {
      const p = this.world.portals.find((pt) => pt.def.id === item.id);
      if (p) this.travelToRealm(p.def.targetRealm);
    } else if (item.type === "npc") {
      const npc = this.world.npcs.find((n) => n.def.id === item.id);
      if (npc) {
        this.playSfx("ui_click");
        setTouchControls(null);
        this.ui.openNpcDialogue(npc.def, this.progression);
      }
    } else if (item.type === "enemy") {
      const en = this.world.enemies.find((e) => e.id === item.id && !e.defeated);
      if (en) this.startBattle(en.templateId, en.id);
    } else if (item.type === "scaling_boss") {
      if (this.world.scalingBoss) {
        this.startBattle("scaling_rival_boss", this.world.scalingBoss.id);
      }
    } else if (item.type === "final_boss") {
      this.startBattle("cataclysm_sovereign", "final_sovereign_boss");
    } else if (item.type === "shard") {
      this.collectShard(item.id);
    }
  }
  collectShard(shardId) {
    const sh = this.world.shards.find((s) => s.id === shardId);
    if (!sh || sh.collected) return;
    sh.collected = true;
    sh.root.visible = false;
    if (!this.progression.collectedShards.includes(shardId)) {
      this.progression.collectedShards.push(shardId);
    }
    this.progression.essence += 1;
    this.progression.gold += 8;
    this.progression.score += 120;
    this.playSfx("shard_pickup");
    this.world.spawnSparks(sh.root.position.clone().add(new THREE4.Vector3(0, 0.8, 0)), 5032432, 22);
    const q = QUEST_DEFS.find((d) => d.objectiveType === "collect_shard");
    if (q) {
      const qp = this.progression.quests[q.id];
      if (qp && (qp.status === "active" || qp.status === "available")) {
        qp.status = "active";
        qp.count = Math.min(q.targetCount, qp.count + 1);
        if (qp.count >= q.targetCount) {
          qp.status = "completed";
          this.ui.showToast(`Collected Astral Shard! Quest "${q.title}" ready to turn in!`);
        } else {
          this.ui.showToast(`Collected Astral Shard (+1 Essence, +8 Gold)! (${qp.count}/${q.targetCount})`);
        }
      }
    } else {
      this.ui.showToast("Collected Astral Shard (+1 Essence, +8 Gold)!");
    }
    this.refreshExploreHud();
    this.saveProgress();
  }
  stepSimulation(dt) {
    if (this.postBattleImmunity > 0) {
      this.postBattleImmunity = Math.max(0, this.postBattleImmunity - dt);
    }
    let moveSpeed = 0;
    if (this.screen === "playing" && !this.ui.modalOpen) {
      if (!this.world.scalingBoss) {
        this.scalingBossSpawnTimer -= dt;
        if (this.scalingBossSpawnTimer <= 0) {
          this.scalingBossSpawnTimer = 50 + Math.random() * 25;
          this.spawnScalingBossInRealm();
        }
      }
      let ix = 0;
      let iz = 0;
      if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) iz -= 1;
      if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) iz += 1;
      if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) ix -= 1;
      if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) ix += 1;
      if (this.keys.has("KeyQ")) this.world.camYaw += 1.9 * dt;
      const pads = navigator.getGamepads?.() || [];
      for (const pad of pads) {
        if (!pad) continue;
        if (Math.abs(pad.axes[0] || 0) > 0.18) ix += pad.axes[0];
        if (Math.abs(pad.axes[1] || 0) > 0.18) iz += pad.axes[1];
        if (Math.abs(pad.axes[2] || 0) > 0.2) this.world.camYaw -= pad.axes[2] * 2.2 * dt;
        if (pad.buttons[0]?.pressed && this.world.isGrounded) {
          const boost = this.world.activeMountId ? MOUNT_MAP[this.world.activeMountId].jumpBoost : 0;
          this.world.playerVelY = 7.8 + boost;
          this.world.isGrounded = false;
          this.playSfx("jump");
        }
        if (pad.buttons[2]?.pressed) this.triggerInteract();
      }
      const len = Math.hypot(ix, iz);
      if (len > 0.05) {
        const nx = ix / Math.max(1, len);
        const nz = iz / Math.max(1, len);
        const mountMult = this.world.activeMountId ? MOUNT_MAP[this.world.activeMountId].speedMultiplier : 1;
        const speed = 7.6 * mountMult;
        const sinY = Math.sin(this.world.camYaw);
        const cosY = Math.cos(this.world.camYaw);
        const wx = nx * cosY + nz * sinY;
        const wz = -nx * sinY + nz * cosY;
        this.world.playerPos.x += wx * speed * dt;
        this.world.playerPos.z += wz * speed * dt;
        this.world.playerYaw = Math.atan2(wx, wz);
        moveSpeed = speed;
      }
      if (!this.world.isGrounded || this.world.playerVelY !== 0) {
        this.world.playerVelY -= 20 * dt;
        this.world.playerPos.y += this.world.playerVelY * dt;
        if (this.world.playerPos.y <= 0) {
          this.world.playerPos.y = 0;
          this.world.playerVelY = 0;
          this.world.isGrounded = true;
        }
      }
      const rDist = Math.hypot(this.world.playerPos.x, this.world.playerPos.z);
      if (rDist > 33) {
        this.world.playerPos.x = this.world.playerPos.x / rDist * 33;
        this.world.playerPos.z = this.world.playerPos.z / rDist * 33;
      }
      for (const col of this.world.colliders) {
        const dx = this.world.playerPos.x - col.x;
        const dz = this.world.playerPos.z - col.z;
        const d = Math.hypot(dx, dz);
        const minD = col.r + 0.55;
        if (d < minD && d > 1e-4) {
          this.world.playerPos.x = col.x + dx / d * minD;
          this.world.playerPos.z = col.z + dz / d * minD;
        }
      }
      this.world.playerRoot.position.copy(this.world.playerPos);
      this.world.playerRoot.rotation.y = this.world.playerYaw;
      let best = null;
      const consider = (cand) => {
        if (!best || cand.dist < best.dist) best = cand;
      };
      for (const sh of this.world.shards) {
        if (sh.collected) continue;
        const d = Math.hypot(this.world.playerPos.x - sh.root.position.x, this.world.playerPos.z - sh.root.position.z);
        if (d < 1.8) {
          this.collectShard(sh.id);
        } else if (d < 3.6) {
          consider({ type: "shard", id: sh.id, label: "Collect Astral Shard", dist: d });
        }
      }
      for (const p of this.world.portals) {
        const d = Math.hypot(this.world.playerPos.x - p.def.x, this.world.playerPos.z - p.def.z);
        if (d < 3.8) {
          consider({ type: "portal", id: p.def.id, label: p.def.label, dist: d });
        }
      }
      for (const npc of this.world.npcs) {
        const d = Math.hypot(this.world.playerPos.x - npc.def.x, this.world.playerPos.z - npc.def.z);
        if (d < 3.8) {
          const lbl = npc.def.isPetMaster ? "Enter Pet Training Pavilion" : `Speak to ${npc.def.name}`;
          consider({ type: "npc", id: npc.def.id, label: lbl, dist: d });
        }
      }
      if (this.world.finalBossAltarPos) {
        const d = Math.hypot(
          this.world.playerPos.x - this.world.finalBossAltarPos.x,
          this.world.playerPos.z - this.world.finalBossAltarPos.z
        );
        if (d < 5.2) {
          consider({
            type: "final_boss",
            id: "final_sovereign_boss",
            label: "Challenge Grand Archmage Zephyros & Minions (Lv. 10 Boss)",
            dist: d
          });
        }
      }
      if (this.world.scalingBoss) {
        const sb = this.world.scalingBoss;
        const d = Math.hypot(this.world.playerPos.x - sb.root.position.x, this.world.playerPos.z - sb.root.position.z);
        if (d < 2.2 && this.postBattleImmunity <= 0) {
          this.startBattle("scaling_rival_boss", sb.id);
        } else if (d < 5.2) {
          consider({
            type: "scaling_boss",
            id: sb.id,
            label: `Duel Rival Magister Vex (Lv.${sb.level} Scaling Boss)`,
            dist: d
          });
        }
      }
      for (const en of this.world.enemies) {
        if (en.defeated) continue;
        const d = Math.hypot(this.world.playerPos.x - en.root.position.x, this.world.playerPos.z - en.root.position.z);
        if (d < 2.05 && this.postBattleImmunity <= 0) {
          this.startBattle(en.templateId, en.id);
          break;
        } else if (d < 4.5) {
          const tpl = ENEMY_TEMPLATES[en.templateId];
          consider({ type: "enemy", id: en.id, label: `Duel ${tpl?.name || "Monster"}`, dist: d });
        }
      }
      this.nearestInteract = best;
      this.ui.setInteractPrompt(best ? best.label : null);
    }
    if (this.screen === "battle") {
      this.battle.update(dt);
    }
    const markerStates = this.markerStates;
    for (const npc of this.world.npcs) {
      let state = "none";
      for (const qId of npc.def.questIds) {
        const qp = this.progression.quests[qId];
        if (qp?.status === "completed") {
          state = "completed";
          break;
        }
        if (qp?.status === "available") {
          state = "available";
        }
      }
      markerStates[npc.def.id] = state;
    }
    const hadScalingBoss = Boolean(this.world.scalingBoss);
    this.world.update(dt, this.screen, moveSpeed, markerStates);
    if (hadScalingBoss && !this.world.scalingBoss && this.screen === "playing") {
      this.ui.setScalingBossBanner(null);
    }
    this.syncWindowState();
  }
  loop(time) {
    requestAnimationFrame(this.boundLoop);
    if (this.paused || this.contextLost || this.world.isContextLost()) return;
    this.timer.update(time);
    const dt = Math.min(this.timer.getDelta(), 0.05);
    this.stepSimulation(dt);
    try {
      this.world.render();
    } catch {
    }
  }
  buildSaveSnapshot() {
    return {
      schemaVersion: 1,
      customization: { ...this.customization },
      progression: structuredClone(this.progression),
      realm: this.world.currentRealm,
      playerPos: {
        x: Math.round(this.world.playerPos.x * 100) / 100,
        y: 0,
        z: Math.round(this.world.playerPos.z * 100) / 100
      }
    };
  }
  saveProgress() {
    saveState(SAVE_KEY, this.buildSaveSnapshot()).catch(() => {
    });
  }
  syncWindowState() {
    if (!window.game) return;
    const stats = computePlayerStats(this.progression);
    let activeQuests = 0;
    const quests = this.progression.quests;
    for (const key in quests) {
      const st = quests[key].status;
      if (st === "active" || st === "completed") activeQuests++;
    }
    const totalSnacks = (this.progression.petSnacks.star_berry || 0) + (this.progression.petSnacks.ember_biscuit || 0) + (this.progression.petSnacks.aether_tart || 0);
    const s = window.game.state;
    s.screen = this.screen;
    s.score = this.progression.score;
    s.lives = Math.max(1, this.progression.level);
    s.realm = this.world.currentRealm;
    s.school = this.customization.school;
    s.level = this.progression.level;
    s.hp = this.battle.state ? this.battle.state.player.hp : this.progression.hp;
    s.maxHp = stats.maxHp;
    s.inBattle = this.screen === "battle";
    s.player.x = Math.round(this.world.playerPos.x * 100) / 100;
    s.player.y = Math.round(this.world.playerPos.y * 100) / 100;
    s.player.z = Math.round(this.world.playerPos.z * 100) / 100;
    s.questsActive = activeQuests;
    s.trackedQuestId = this.progression.trackedQuestId;
    s.mounted = this.world.activeMountId !== null;
    s.mountId = this.world.activeMountId;
    s.unlockedCards = this.progression.unlockedCardIds.length;
    s.totalCards = SPELL_CARDS.length;
    s.petLevel = this.progression.pet.level;
    s.petSnacksTotal = totalSnacks;
    s.scalingBossActive = Boolean(this.world.scalingBoss);
    s.finalBossDefeated = this.progression.finalBossDefeated;
  }
  registerWindowHandle() {
    window.game = {
      state: {
        screen: "title",
        score: 0,
        lives: 1,
        realm: "sunlit_courtyard",
        school: this.customization.school,
        level: 1,
        hp: 150,
        maxHp: 150,
        inBattle: false,
        player: { x: 0, y: 0, z: 12 },
        questsActive: 1,
        trackedQuestId: "q_academy_trial",
        mounted: false,
        mountId: null,
        unlockedCards: 12,
        totalCards: SPELL_CARDS.length,
        petLevel: 1,
        petSnacksTotal: 1,
        scalingBossActive: false,
        finalBossDefeated: false
      },
      sim: (seconds) => {
        const steps = Math.max(1, Math.round(seconds * 60));
        for (let i = 0; i < steps; i++) {
          this.stepSimulation(1 / 60);
        }
      },
      pause: () => {
        this.paused = true;
      },
      resume: () => {
        this.paused = false;
        this.timer.reset();
      },
      travelTo: (realm) => {
        if (REALM_CONFIGS[realm]) this.travelToRealm(realm);
      },
      setSchool: (school) => {
        if (SCHOOL_INFO[school]) {
          if (this.screen === "title") {
            this.customization.school = school;
            this.ui.syncSelectedSchool(school);
            this.world.applyWizardCustomization(this.customization, void 0, true);
            this.syncWindowState();
          } else {
            this.changeActiveSchool(school);
          }
        }
      },
      startQuickBattle: () => {
        const firstEnemy = this.world.enemies.find((e) => !e.defeated);
        if (firstEnemy) this.startBattle(firstEnemy.templateId, firstEnemy.id);
        else this.startBattle("courtyard_golem", "quick_duel");
      },
      toggleMount: () => {
        this.toggleMount();
      },
      openQuestLog: () => {
        this.openGrimoire("quests");
      },
      openPetPavilion: () => {
        this.openPetPavilion();
      },
      openDeckBuilder: () => {
        this.openGrimoire("deck");
      },
      spawnScalingBoss: () => {
        this.spawnScalingBossInRealm();
      },
      startFinalBossBattle: () => {
        this.startBattle("cataclysm_sovereign", "final_sovereign_boss");
      }
    };
  }
};
new SpellweaverGame();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL21haW4udHMiLCAiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9kYXRhLnRzIiwgIi4uL3NyYy93b3JsZC50cyIsICIuLi9zcmMvc2hhZGVyV2FybXVwLnRzIiwgIi4uL3NyYy9lbGVtZW50YWxBdXJhLnRzIiwgIi4uL3NyYy9iYXR0bGUudHMiLCAiLi4vc3JjL3BldE1pbmlnYW1lcy50cyIsICIuLi9zcmMvdWkudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB7IGNyZWF0ZUF1ZGlvIH0gZnJvbSAnQHBpbGxvd2ZvcnQvd2ViLWtpdC9hdWRpbyc7XG5pbXBvcnQge1xuICBkZWxldGVTdGF0ZSxcbiAgbG9hZFN0YXRlLFxuICByZWdpc3RlckF1dG9TYXZlLFxuICBzYXZlU3RhdGUsXG4gIHNldFRvdWNoQ29udHJvbHMsXG59IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuaW1wb3J0IHtcbiAgTW91bnRJZCxcbiAgUGV0U25hY2tJZCxcbiAgUGxheWVyUHJvZ3Jlc3Npb24sXG4gIFJlYWxtSWQsXG4gIFNhdmVEYXRhLFxuICBTY2hvb2xJZCxcbiAgU2NyZWVuU3RhdGUsXG4gIFdpemFyZEN1c3RvbWl6YXRpb24sXG59IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHtcbiAgQ0FSRF9NQVAsXG4gIGNvbXB1dGVQbGF5ZXJTdGF0cyxcbiAgY29tcHV0ZVdvcmxkQ29tcGxldGlvbixcbiAgY3JlYXRlSW5pdGlhbFByb2dyZXNzaW9uLFxuICBERUZBVUxUX0NVU1RPTUlaQVRJT04sXG4gIEVORU1ZX1RFTVBMQVRFUyxcbiAgR0VBUl9NQVAsXG4gIE1PVU5UX01BUCxcbiAgUEVUX1NOQUNLX01BUCxcbiAgUVVFU1RfREVGUyxcbiAgUkVBTE1fQ09ORklHUyxcbiAgU0NIT09MX0lORk8sXG4gIFNQRUxMX0NBUkRTLFxufSBmcm9tICcuL2RhdGEnO1xuaW1wb3J0IHsgR2FtZVdvcmxkIH0gZnJvbSAnLi93b3JsZCc7XG5pbXBvcnQgeyBCYXR0bGVFbmdpbmUgfSBmcm9tICcuL2JhdHRsZSc7XG5pbXBvcnQgeyBHYW1lVUksIEdyaW1vaXJlVGFiIH0gZnJvbSAnLi91aSc7XG5pbXBvcnQgeyBNaW5pZ2FtZVJlc3VsdCB9IGZyb20gJy4vcGV0TWluaWdhbWVzJztcblxuY29uc3QgU0FWRV9LRVkgPSAnc3BlbGx3ZWF2ZXJfc2F2ZV92MSc7XG5cbmludGVyZmFjZSBOZWFyZXN0SW50ZXJhY3RhYmxlIHtcbiAgdHlwZTogJ3BvcnRhbCcgfCAnbnBjJyB8ICdlbmVteScgfCAnc2hhcmQnIHwgJ3NjYWxpbmdfYm9zcycgfCAnZmluYWxfYm9zcyc7XG4gIGlkOiBzdHJpbmc7XG4gIGxhYmVsOiBzdHJpbmc7XG4gIGRpc3Q6IG51bWJlcjtcbn1cblxuY2xhc3MgU3BlbGx3ZWF2ZXJHYW1lIHtcbiAgcHJpdmF0ZSBjYW52YXM6IEhUTUxDYW52YXNFbGVtZW50O1xuICBwcml2YXRlIHdvcmxkOiBHYW1lV29ybGQ7XG4gIHByaXZhdGUgdWk6IEdhbWVVSTtcbiAgcHJpdmF0ZSBiYXR0bGU6IEJhdHRsZUVuZ2luZTtcbiAgcHJpdmF0ZSBhdWRpbyA9IGNyZWF0ZUF1ZGlvKHsgYmdtVm9sdW1lOiAwLjQyLCBzZnhWb2x1bWU6IDAuNjUsIG11dGVTdG9yYWdlS2V5OiAnc3BlbGx3ZWF2ZXJfbXV0ZScgfSk7XG4gIHByaXZhdGUgdGltZXIgPSBuZXcgVEhSRUUuVGltZXIoKTtcblxuICBwcml2YXRlIHNjcmVlbjogU2NyZWVuU3RhdGUgPSAndGl0bGUnO1xuICBwcml2YXRlIHBhdXNlZCA9IGZhbHNlO1xuICBwcml2YXRlIGNvbnRleHRMb3N0ID0gZmFsc2U7XG4gIHByaXZhdGUgYXVkaW9VbmxvY2tlZCA9IGZhbHNlO1xuICBwcml2YXRlIGN1cnJlbnRCZ206ICdleHBsb3JlJyB8ICdiYXR0bGUnIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgYm91bmRMb29wID0gKHQ6IG51bWJlcikgPT4gdGhpcy5sb29wKHQpO1xuICBwcml2YXRlIG1hcmtlclN0YXRlczogUmVjb3JkPHN0cmluZywgJ2F2YWlsYWJsZScgfCAnY29tcGxldGVkJyB8ICdub25lJz4gPSB7fTtcblxuICBwcml2YXRlIGN1c3RvbWl6YXRpb246IFdpemFyZEN1c3RvbWl6YXRpb24gPSB7IC4uLkRFRkFVTFRfQ1VTVE9NSVpBVElPTiB9O1xuICBwcml2YXRlIHByb2dyZXNzaW9uOiBQbGF5ZXJQcm9ncmVzc2lvbiA9IGNyZWF0ZUluaXRpYWxQcm9ncmVzc2lvbihERUZBVUxUX0NVU1RPTUlaQVRJT04uc2Nob29sKTtcbiAgcHJpdmF0ZSBzYXZlZERhdGE6IFNhdmVEYXRhIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgYWN0aXZlQmF0dGxlRW5lbXlJZDogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgcG9zdEJhdHRsZUltbXVuaXR5ID0gMDtcbiAgcHJpdmF0ZSBzY2FsaW5nQm9zc1NwYXduVGltZXIgPSAzODtcblxuICAvLyBJbnB1dCBzdGF0ZVxuICBwcml2YXRlIGtleXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgcHJpdmF0ZSBkcmFnZ2luZ09yYml0ID0gZmFsc2U7XG4gIHByaXZhdGUgbGFzdFBvaW50ZXJYID0gMDtcbiAgcHJpdmF0ZSBsYXN0UG9pbnRlclkgPSAwO1xuICBwcml2YXRlIG5lYXJlc3RJbnRlcmFjdDogTmVhcmVzdEludGVyYWN0YWJsZSB8IG51bGwgPSBudWxsO1xuXG4gIGNvbnN0cnVjdG9yKCkge1xuICAgIHRoaXMuY2FudmFzID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2dhbWUtY2FudmFzJykgYXMgSFRNTENhbnZhc0VsZW1lbnQ7XG4gICAgdGhpcy53b3JsZCA9IG5ldyBHYW1lV29ybGQodGhpcy5jYW52YXMpO1xuXG4gICAgdGhpcy5iYXR0bGUgPSBuZXcgQmF0dGxlRW5naW5lKHtcbiAgICAgIG9uUGxheVNmeDogKGtleSkgPT4gdGhpcy5wbGF5U2Z4KGtleSksXG4gICAgICBvbkNhc3RWZng6IChjYXN0ZXIsIGNhcmQsIGhpdEFtb3VudCwgbWlzc2VkLCB0YXJnZXRJbmRleCA9IDAsIGlzQ3JpdCA9IGZhbHNlKSA9PiB7XG4gICAgICAgIGNvbnN0IHRhcmdldFJvbGUgPVxuICAgICAgICAgIGNhcmQudHlwZSA9PT0gJ2F0dGFjaycgfHwgY2FyZC50eXBlID09PSAndHJhcCdcbiAgICAgICAgICAgID8gY2FzdGVyID09PSAncGxheWVyJ1xuICAgICAgICAgICAgICA/ICdlbmVteSdcbiAgICAgICAgICAgICAgOiAncGxheWVyJ1xuICAgICAgICAgICAgOiBjYXN0ZXI7XG5cbiAgICAgICAgdGhpcy53b3JsZC50cmlnZ2VyU3BlbGxWZngoXG4gICAgICAgICAgY2FzdGVyLFxuICAgICAgICAgIGNhcmQsXG4gICAgICAgICAgbWlzc2VkLFxuICAgICAgICAgICgpID0+IHtcbiAgICAgICAgICAgIGNvbnN0IHBvcyA9IHRoaXMud29ybGQuZ2V0QmF0dGxlVGFyZ2V0U2NyZWVuUG9zKHRhcmdldFJvbGUsIHRhcmdldEluZGV4KTtcbiAgICAgICAgICAgIGlmIChtaXNzZWQpIHtcbiAgICAgICAgICAgICAgdGhpcy51aS5zcGF3bkZsb2F0aW5nTnVtYmVyKHBvcy54LCBwb3MueSwgJ0ZpenpsZSEnLCAnI2NiZDVlMScpO1xuICAgICAgICAgICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICdhdHRhY2snKSB7XG4gICAgICAgICAgICAgIHRoaXMucGxheVNmeCgnaGl0X2ltcGFjdCcpO1xuICAgICAgICAgICAgICBjb25zdCB0eHQgPSBpc0NyaXQgPyBgLSR7aGl0QW1vdW50fSBDUklUIWAgOiBgLSR7aGl0QW1vdW50fWA7XG4gICAgICAgICAgICAgIHRoaXMudWkuc3Bhd25GbG9hdGluZ051bWJlcihwb3MueCwgcG9zLnksIHR4dCwgaXNDcml0ID8gJyNmNGNjNmMnIDogU0NIT09MX0lORk9bY2FyZC5zY2hvb2xdLmNvbG9yKTtcbiAgICAgICAgICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAnaGVhbCcpIHtcbiAgICAgICAgICAgICAgdGhpcy51aS5zcGF3bkZsb2F0aW5nTnVtYmVyKHBvcy54LCBwb3MueSwgYCske2hpdEFtb3VudH0gSFBgLCAnIzRhZGU4MCcpO1xuICAgICAgICAgICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd3YXJkJykge1xuICAgICAgICAgICAgICB0aGlzLnVpLnNwYXduRmxvYXRpbmdOdW1iZXIocG9zLngsIHBvcy55LCBgLSR7aGl0QW1vdW50fSUgV2FyZGAsICcjNGNjOWYwJyk7XG4gICAgICAgICAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2JsYWRlJykge1xuICAgICAgICAgICAgICB0aGlzLnVpLnNwYXduRmxvYXRpbmdOdW1iZXIocG9zLngsIHBvcy55LCBgKyR7aGl0QW1vdW50fSUgQmxhZGVgLCAnI2ZiYmYyNCcpO1xuICAgICAgICAgICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd0cmFwJykge1xuICAgICAgICAgICAgICB0aGlzLnVpLnNwYXduRmxvYXRpbmdOdW1iZXIocG9zLngsIHBvcy55LCBgKyR7aGl0QW1vdW50fSUgVHJhcGAsICcjYzA4NGZjJyk7XG4gICAgICAgICAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ3V0aWxpdHknKSB7XG4gICAgICAgICAgICAgIHRoaXMudWkuc3Bhd25GbG9hdGluZ051bWJlcihwb3MueCwgcG9zLnksIGNhcmQubmFtZSwgJyNmNGNjNmMnKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9LFxuICAgICAgICAgIHRhcmdldEluZGV4XG4gICAgICAgICk7XG4gICAgICB9LFxuICAgICAgb25TdGF0ZUNoYW5nZTogKCkgPT4gdGhpcy5zeW5jQmF0dGxlVUkoKSxcbiAgICAgIG9uQmF0dGxlRmluaXNoZWQ6ICh2aWN0b3J5LCBzdW1tYXJ5TGluZXMpID0+IHRoaXMuaGFuZGxlQmF0dGxlRmluaXNoZWQodmljdG9yeSwgc3VtbWFyeUxpbmVzKSxcbiAgICB9KTtcblxuICAgIHRoaXMudWkgPSBuZXcgR2FtZVVJKHRoaXMuY3VzdG9taXphdGlvbiwge1xuICAgICAgb25DdXN0b21pemVDaGFuZ2U6IChjdXN0b20pID0+IHtcbiAgICAgICAgY29uc3Qgc2Nob29sQ2hhbmdlZCA9IGN1c3RvbS5zY2hvb2wgIT09IHRoaXMuY3VzdG9taXphdGlvbi5zY2hvb2w7XG4gICAgICAgIHRoaXMuY3VzdG9taXphdGlvbiA9IGN1c3RvbTtcbiAgICAgICAgdGhpcy53b3JsZC5hcHBseVdpemFyZEN1c3RvbWl6YXRpb24oY3VzdG9tLCB1bmRlZmluZWQsIHNjaG9vbENoYW5nZWQpO1xuICAgICAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgICB9LFxuICAgICAgb25TdGFydE5ld0dhbWU6IChjdXN0b20pID0+IHRoaXMuc3RhcnROZXdHYW1lKGN1c3RvbSksXG4gICAgICBvbkNvbnRpbnVlU2F2ZTogKCkgPT4gdGhpcy5jb250aW51ZVNhdmVkR2FtZSgpLFxuICAgICAgb25QbGF5Q2FyZDogKGlkeCkgPT4gdGhpcy5iYXR0bGUucGxheVBsYXllckNhcmQoaWR4LCB0aGlzLnByb2dyZXNzaW9uKSxcbiAgICAgIG9uU2VsZWN0QmF0dGxlVGFyZ2V0OiAoZW5lbXlJZHgpID0+IHRoaXMuYmF0dGxlLnNlbGVjdFRhcmdldChlbmVteUlkeCksXG4gICAgICBvblBhc3NUdXJuOiAoKSA9PiB0aGlzLmJhdHRsZS5wYXNzVHVybih0aGlzLnByb2dyZXNzaW9uKSxcbiAgICAgIG9uUmV0cmVhdEJhdHRsZTogKCkgPT4gdGhpcy5yZXRyZWF0RnJvbUJhdHRsZSgpLFxuICAgICAgb25FcXVpcEdlYXI6IChnZWFySWQpID0+IHRoaXMuZXF1aXBHZWFyKGdlYXJJZCksXG4gICAgICBvbkNyYWZ0R2VhcjogKGdlYXJJZCkgPT4gdGhpcy5jcmFmdEdlYXIoZ2VhcklkKSxcbiAgICAgIG9uVG9nZ2xlRGVja0NhcmQ6IChjYXJkSWQpID0+IHRoaXMudG9nZ2xlRGVja0NhcmQoY2FyZElkKSxcbiAgICAgIG9uQWNjZXB0UXVlc3Q6IChxSWQpID0+IHRoaXMuYWNjZXB0UXVlc3QocUlkKSxcbiAgICAgIG9uVHVybkluUXVlc3Q6IChxSWQpID0+IHRoaXMudHVybkluUXVlc3QocUlkKSxcbiAgICAgIG9uVHJhY2tRdWVzdDogKHFJZCkgPT4gdGhpcy50cmFja1F1ZXN0KHFJZCksXG4gICAgICBvblRvZ2dsZU1vdW50OiAoKSA9PiB0aGlzLnRvZ2dsZU1vdW50KCksXG4gICAgICBvblNlbGVjdE1vdW50OiAobW91bnRJZCkgPT4gdGhpcy5zZWxlY3RNb3VudChtb3VudElkKSxcbiAgICAgIG9uVW5sb2NrTW91bnQ6IChtb3VudElkKSA9PiB0aGlzLnVubG9ja01vdW50KG1vdW50SWQpLFxuICAgICAgb25CdXlQZXRTbmFjazogKHNuYWNrSWQpID0+IHRoaXMuYnV5UGV0U25hY2soc25hY2tJZCksXG4gICAgICBvbkZlZWRQZXRTbmFjazogKHNuYWNrSWQsIHJlc3VsdCkgPT4gdGhpcy5mZWVkUGV0U25hY2soc25hY2tJZCwgcmVzdWx0KSxcbiAgICAgIG9uT3BlblBldFBhdmlsaW9uOiAoKSA9PiB0aGlzLm9wZW5QZXRQYXZpbGlvbigpLFxuICAgICAgb25QbGF5U2Z4OiAoa2V5KSA9PiB0aGlzLnBsYXlTZngoa2V5KSxcbiAgICAgIG9uVG9nZ2xlTXV0ZTogKCkgPT4ge1xuICAgICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICAgIGNvbnN0IG11dGVkID0gdGhpcy5hdWRpby50b2dnbGVNdXRlKCk7XG4gICAgICAgIHRoaXMudWkuc2V0TXV0ZUxhYmVsKG11dGVkKTtcbiAgICAgIH0sXG4gICAgICBvbkludGVyYWN0Q2xpY2s6ICgpID0+IHRoaXMudHJpZ2dlckludGVyYWN0KCksXG4gICAgICBvbk1vZGFsVG9nZ2xlOiAob3BlbiwgdGFiKSA9PiB7XG4gICAgICAgIGlmIChvcGVuICYmIHRoaXMuc2NyZWVuID09PSAncGxheWluZycpIHtcbiAgICAgICAgICB0aGlzLnVpLm9wZW5Hcmltb2lyZU1vZGFsKHRoaXMucHJvZ3Jlc3Npb24sIHRhYiwgdGhpcy53b3JsZC5hY3RpdmVNb3VudElkLCB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSk7XG4gICAgICAgICAgc2V0VG91Y2hDb250cm9scyhudWxsKTtcbiAgICAgICAgfSBlbHNlIGlmICghb3BlbiAmJiB0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnKSB7XG4gICAgICAgICAgdGhpcy5lbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpO1xuICAgICAgICB9XG4gICAgICB9LFxuICAgICAgb25DaGFuZ2VTY2hvb2w6IChzY2hvb2wpID0+IHRoaXMuY2hhbmdlQWN0aXZlU2Nob29sKHNjaG9vbCksXG4gICAgfSk7XG5cbiAgICB0aGlzLmJpbmRFdmVudHMoKTtcbiAgICB0aGlzLnJlZ2lzdGVyV2luZG93SGFuZGxlKCk7XG4gICAgdGhpcy5ib290KCk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGJvb3QoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IFByb21pc2UuYWxsKFtcbiAgICAgICAgdGhpcy53b3JsZC5sb2FkQXNzZXRzKCksXG4gICAgICAgIHRoaXMuYXVkaW8ubG9hZCh7XG4gICAgICAgICAgYmdtX2V4cGxvcmU6ICdhc3NldHMvYXVkaW8vYmdtX2V4cGxvcmUubXAzJyxcbiAgICAgICAgICBiZ21fYmF0dGxlOiAnYXNzZXRzL2F1ZGlvL2JnbV9iYXR0bGUubXAzJyxcbiAgICAgICAgICB1aV9jbGljazogJ2Fzc2V0cy9hdWRpby91aV9jbGljay53YXYnLFxuICAgICAgICAgIGp1bXA6ICdhc3NldHMvYXVkaW8vanVtcC53YXYnLFxuICAgICAgICAgIGNhcmRfZHJhdzogJ2Fzc2V0cy9hdWRpby9jYXJkX2RyYXcud2F2JyxcbiAgICAgICAgICBjYXJkX3BsYXk6ICdhc3NldHMvYXVkaW8vY2FyZF9wbGF5LndhdicsXG4gICAgICAgICAgc3BlbGxfZW1iZXI6ICdhc3NldHMvYXVkaW8vc3BlbGxfZW1iZXIud2F2JyxcbiAgICAgICAgICBzcGVsbF9mcm9zdDogJ2Fzc2V0cy9hdWRpby9zcGVsbF9mcm9zdC53YXYnLFxuICAgICAgICAgIHNwZWxsX3RlbXBlc3Q6ICdhc3NldHMvYXVkaW8vc3BlbGxfdGVtcGVzdC53YXYnLFxuICAgICAgICAgIHNwZWxsX3ZlcmRhbnQ6ICdhc3NldHMvYXVkaW8vc3BlbGxfdmVyZGFudC53YXYnLFxuICAgICAgICAgIHNoaWVsZF93YXJkOiAnYXNzZXRzL2F1ZGlvL3NoaWVsZF93YXJkLndhdicsXG4gICAgICAgICAgaGl0X2ltcGFjdDogJ2Fzc2V0cy9hdWRpby9oaXRfaW1wYWN0LndhdicsXG4gICAgICAgICAgcG9ydGFsOiAnYXNzZXRzL2F1ZGlvL3BvcnRhbC53YXYnLFxuICAgICAgICAgIHNoYXJkX3BpY2t1cDogJ2Fzc2V0cy9hdWRpby9zaGFyZF9waWNrdXAud2F2JyxcbiAgICAgICAgICBsZXZlbF91cDogJ2Fzc2V0cy9hdWRpby9sZXZlbF91cC53YXYnLFxuICAgICAgICAgIHF1ZXN0X2NvbXBsZXRlOiAnYXNzZXRzL2F1ZGlvL3F1ZXN0X2NvbXBsZXRlLndhdicsXG4gICAgICAgIH0pLFxuICAgICAgICBkb2N1bWVudC5mb250cz8ucmVhZHkgPz8gUHJvbWlzZS5yZXNvbHZlKCksXG4gICAgICBdKTtcblxuICAgICAgY29uc3QgcmF3U2F2ZSA9IGF3YWl0IGxvYWRTdGF0ZTxTYXZlRGF0YSB8IG51bGw+KFNBVkVfS0VZLCBudWxsKTtcbiAgICAgIGlmIChyYXdTYXZlICYmIHJhd1NhdmUuc2NoZW1hVmVyc2lvbiA9PT0gMSAmJiByYXdTYXZlLmN1c3RvbWl6YXRpb24gJiYgcmF3U2F2ZS5wcm9ncmVzc2lvbikge1xuICAgICAgICB0aGlzLnNhdmVkRGF0YSA9IHJhd1NhdmU7XG4gICAgICB9XG5cbiAgICAgIHRoaXMud29ybGQuYXBwbHlXaXphcmRDdXN0b21pemF0aW9uKHRoaXMuY3VzdG9taXphdGlvbik7XG4gICAgICB0aGlzLnVpLnNldE11dGVMYWJlbCh0aGlzLmF1ZGlvLmlzTXV0ZWQoKSk7XG4gICAgICB0aGlzLnVpLnNldFJlYWR5KEJvb2xlYW4odGhpcy5zYXZlZERhdGEpKTtcblxuICAgICAgcmVnaXN0ZXJBdXRvU2F2ZSgoKSA9PiB7XG4gICAgICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnIHx8IHRoaXMuc2NyZWVuID09PSAnYmF0dGxlJykge1xuICAgICAgICAgIHJldHVybiB7IFtTQVZFX0tFWV06IHRoaXMuYnVpbGRTYXZlU25hcHNob3QoKSB9O1xuICAgICAgICB9XG4gICAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgICB9LCB7IGludGVydmFsTXM6IDEyMDAwIH0pO1xuXG4gICAgICB0aGlzLnRpbWVyLnJlc2V0KCk7XG4gICAgICByZXF1ZXN0QW5pbWF0aW9uRnJhbWUodGhpcy5ib3VuZExvb3ApO1xuICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgY29uc29sZS5lcnJvcignQm9vdCBlcnJvcjonLCBlcnIpO1xuICAgICAgY29uc3Qgc3RhdHVzID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2xvYWRpbmctc3RhdHVzJyk7XG4gICAgICBpZiAoc3RhdHVzKSBzdGF0dXMudGV4dENvbnRlbnQgPSAnRmFpbGVkIHRvIGxvYWQgcmVhbG0gYXNzZXRzLiBQbGVhc2UgcmVsb2FkLic7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBiaW5kRXZlbnRzKCk6IHZvaWQge1xuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdyZXNpemUnLCAoKSA9PiB0aGlzLndvcmxkLnJlc2l6ZSgpKTtcblxuICAgIHRoaXMuY2FudmFzLmFkZEV2ZW50TGlzdGVuZXIoJ3dlYmdsY29udGV4dGxvc3QnLCAoZSkgPT4ge1xuICAgICAgZS5wcmV2ZW50RGVmYXVsdCgpO1xuICAgICAgdGhpcy5jb250ZXh0TG9zdCA9IHRydWU7XG4gICAgICB0aGlzLnBhdXNlZCA9IHRydWU7XG4gICAgICBpZiAodGhpcy5zY3JlZW4gIT09ICd0aXRsZScpIHtcbiAgICAgICAgdGhpcy51aS5zaG93VG9hc3QoJ0dyYXBoaWNzIGNvbnRleHQgaW50ZXJydXB0ZWQgXHUyMDE0IHJlc3RvcmluZy4uLicsIDQwMDApO1xuICAgICAgfVxuICAgIH0pO1xuXG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcignd2ViZ2xjb250ZXh0cmVzdG9yZWQnLCAoKSA9PiB7XG4gICAgICB0aGlzLmNvbnRleHRMb3N0ID0gZmFsc2U7XG4gICAgICB0aGlzLndvcmxkLmhhbmRsZUNvbnRleHRSZXN0b3JlZCgpO1xuICAgICAgdGhpcy50aW1lci5yZXNldCgpO1xuICAgICAgdGhpcy5wYXVzZWQgPSBkb2N1bWVudC5oaWRkZW47XG4gICAgICBpZiAodGhpcy5zY3JlZW4gIT09ICd0aXRsZScpIHtcbiAgICAgICAgdGhpcy51aS5zaG93VG9hc3QoJ0dyYXBoaWNzIHJlc3RvcmVkIScsIDIyMDApO1xuICAgICAgfVxuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuYWRkRXZlbnRMaXN0ZW5lcigndmlzaWJpbGl0eWNoYW5nZScsICgpID0+IHtcbiAgICAgIGlmIChkb2N1bWVudC5oaWRkZW4pIHtcbiAgICAgICAgdGhpcy5wYXVzZWQgPSB0cnVlO1xuICAgICAgICB0aGlzLmF1ZGlvLmNvbnRleHQ/LnN1c3BlbmQ/LigpLmNhdGNoKCgpID0+IHt9KTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGlmICghdGhpcy5jb250ZXh0TG9zdCkge1xuICAgICAgICAgIHRoaXMucGF1c2VkID0gZmFsc2U7XG4gICAgICAgICAgdGhpcy50aW1lci5yZXNldCgpO1xuICAgICAgICB9XG4gICAgICAgIGlmICh0aGlzLmF1ZGlvVW5sb2NrZWQgJiYgIXRoaXMuYXVkaW8uaXNNdXRlZCgpKSB7XG4gICAgICAgICAgdGhpcy5hdWRpby5jb250ZXh0Py5yZXN1bWU/LigpLmNhdGNoKCgpID0+IHt9KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0pO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCAoZSkgPT4ge1xuICAgICAgaWYgKGRvY3VtZW50LmFjdGl2ZUVsZW1lbnQ/LnRhZ05hbWUgPT09ICdJTlBVVCcpIHJldHVybjtcbiAgICAgIHRoaXMua2V5cy5hZGQoZS5jb2RlKTtcblxuICAgICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMudWkubW9kYWxPcGVuKSB7XG4gICAgICAgIGlmIChlLmNvZGUgPT09ICdTcGFjZScgJiYgdGhpcy53b3JsZC5pc0dyb3VuZGVkKSB7XG4gICAgICAgICAgY29uc3QgYm9vc3QgPSB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgPyBNT1VOVF9NQVBbdGhpcy53b3JsZC5hY3RpdmVNb3VudElkXS5qdW1wQm9vc3QgOiAwO1xuICAgICAgICAgIHRoaXMud29ybGQucGxheWVyVmVsWSA9IDcuOCArIGJvb3N0O1xuICAgICAgICAgIHRoaXMud29ybGQuaXNHcm91bmRlZCA9IGZhbHNlO1xuICAgICAgICAgIHRoaXMucGxheVNmeCgnanVtcCcpO1xuICAgICAgICB9IGVsc2UgaWYgKGUuY29kZSA9PT0gJ0tleUUnKSB7XG4gICAgICAgICAgdGhpcy50cmlnZ2VySW50ZXJhY3QoKTtcbiAgICAgICAgfSBlbHNlIGlmIChlLmNvZGUgPT09ICdLZXlNJykge1xuICAgICAgICAgIHRoaXMudG9nZ2xlTW91bnQoKTtcbiAgICAgICAgfSBlbHNlIGlmIChlLmNvZGUgPT09ICdLZXlKJykge1xuICAgICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgICB0aGlzLm9wZW5Hcmltb2lyZSgncXVlc3RzJyk7XG4gICAgICAgIH0gZWxzZSBpZiAoZS5jb2RlID09PSAnVGFiJykge1xuICAgICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgICB0aGlzLm9wZW5Hcmltb2lyZSgnZ2VhcicpO1xuICAgICAgICB9XG4gICAgICB9IGVsc2UgaWYgKHRoaXMudWkubW9kYWxPcGVuICYmIChlLmNvZGUgPT09ICdFc2NhcGUnIHx8IGUuY29kZSA9PT0gJ1RhYicpKSB7XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgdGhpcy51aS5jbG9zZU1vZGFsKCk7XG4gICAgICB9XG4gICAgfSk7XG5cbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigna2V5dXAnLCAoZSkgPT4ge1xuICAgICAgdGhpcy5rZXlzLmRlbGV0ZShlLmNvZGUpO1xuICAgIH0pO1xuXG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCAoZSkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMudWkubW9kYWxPcGVuKSB7XG4gICAgICAgIHRoaXMuZHJhZ2dpbmdPcmJpdCA9IHRydWU7XG4gICAgICAgIHRoaXMubGFzdFBvaW50ZXJYID0gZS5jbGllbnRYO1xuICAgICAgICB0aGlzLmxhc3RQb2ludGVyWSA9IGUuY2xpZW50WTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIChlKSA9PiB7XG4gICAgICBpZiAoIXRoaXMuZHJhZ2dpbmdPcmJpdCB8fCB0aGlzLnNjcmVlbiAhPT0gJ3BsYXlpbmcnKSByZXR1cm47XG4gICAgICBjb25zdCBkeCA9IGUuY2xpZW50WCAtIHRoaXMubGFzdFBvaW50ZXJYO1xuICAgICAgY29uc3QgZHkgPSBlLmNsaWVudFkgLSB0aGlzLmxhc3RQb2ludGVyWTtcbiAgICAgIHRoaXMubGFzdFBvaW50ZXJYID0gZS5jbGllbnRYO1xuICAgICAgdGhpcy5sYXN0UG9pbnRlclkgPSBlLmNsaWVudFk7XG4gICAgICB0aGlzLndvcmxkLmNhbVlhdyAtPSBkeCAqIDAuMDA2NTtcbiAgICAgIHRoaXMud29ybGQuY2FtUGl0Y2ggPSBNYXRoLm1heCgwLjE0LCBNYXRoLm1pbigwLjgyLCB0aGlzLndvcmxkLmNhbVBpdGNoICsgZHkgKiAwLjAwNSkpO1xuICAgIH0pO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsICgpID0+IHtcbiAgICAgIHRoaXMuZHJhZ2dpbmdPcmJpdCA9IGZhbHNlO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSB1bmxvY2tBdWRpbygpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5hdWRpb1VubG9ja2VkKSByZXR1cm47XG4gICAgdGhpcy5hdWRpb1VubG9ja2VkID0gdHJ1ZTtcbiAgICB0aGlzLmF1ZGlvLnVubG9jaygpO1xuICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ2JhdHRsZScpIHRoaXMuc3dpdGNoQmdtKCdiYXR0bGUnKTtcbiAgICBlbHNlIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnKSB0aGlzLnN3aXRjaEJnbSgnZXhwbG9yZScpO1xuICB9XG5cbiAgcHJpdmF0ZSBzd2l0Y2hCZ20obW9kZTogJ2V4cGxvcmUnIHwgJ2JhdHRsZScpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMuYXVkaW9VbmxvY2tlZCB8fCB0aGlzLmN1cnJlbnRCZ20gPT09IG1vZGUpIHJldHVybjtcbiAgICB0aGlzLmN1cnJlbnRCZ20gPSBtb2RlO1xuICAgIHRoaXMuYXVkaW8ucGxheUJnbShtb2RlID09PSAnYmF0dGxlJyA/ICdiZ21fYmF0dGxlJyA6ICdiZ21fZXhwbG9yZScsIHsgbG9vcDogdHJ1ZSwgZmFkZU1zOiAzNTAgfSk7XG4gIH1cblxuICBwcml2YXRlIHBsYXlTZngoa2V5OiBzdHJpbmcpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMuYXVkaW9VbmxvY2tlZCkgcmV0dXJuO1xuICAgIHRoaXMuYXVkaW8ucGxheVNmeChrZXkpO1xuICB9XG5cbiAgcHJpdmF0ZSBlbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpOiB2b2lkIHtcbiAgICBzZXRUb3VjaENvbnRyb2xzKHtcbiAgICAgIGRwYWQ6ICd3YXNkJyxcbiAgICAgIGE6IHsgbGFiZWw6ICdKdW1wJywga2V5OiAnU3BhY2UnIH0sXG4gICAgICBiOiB7IGxhYmVsOiAnQWN0Jywga2V5OiAnS2V5RScgfSxcbiAgICAgIHg6IHsgbGFiZWw6ICdNb3VudCcsIGtleTogJ0tleU0nIH0sXG4gICAgICBsb29rOiAoZHgsIGR5KSA9PiB7XG4gICAgICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnICYmICF0aGlzLnVpLm1vZGFsT3Blbikge1xuICAgICAgICAgIHRoaXMud29ybGQuY2FtWWF3IC09IGR4ICogMC4wMDg7XG4gICAgICAgICAgdGhpcy53b3JsZC5jYW1QaXRjaCA9IE1hdGgubWF4KDAuMTQsIE1hdGgubWluKDAuODIsIHRoaXMud29ybGQuY2FtUGl0Y2ggKyBkeSAqIDAuMDA2KSk7XG4gICAgICAgIH1cbiAgICAgIH0sXG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5Hcmltb2lyZSh0YWI6IEdyaW1vaXJlVGFiKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycpIHJldHVybjtcbiAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCB0YWIsIHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCwgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0pO1xuICAgIHNldFRvdWNoQ29udHJvbHMobnVsbCk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5QZXRQYXZpbGlvbigpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5zY3JlZW4gIT09ICdwbGF5aW5nJykgcmV0dXJuO1xuICAgIHRoaXMucGxheVNmeCgndWlfY2xpY2snKTtcbiAgICB0aGlzLnVpLm9wZW5QZXRQYXZpbGlvbih0aGlzLnByb2dyZXNzaW9uLCAnaHViJyk7XG4gICAgc2V0VG91Y2hDb250cm9scyhudWxsKTtcbiAgfVxuXG4gIHByaXZhdGUgYnV5UGV0U25hY2soc25hY2tJZDogUGV0U25hY2tJZCk6IHZvaWQge1xuICAgIGNvbnN0IGRlZiA9IFBFVF9TTkFDS19NQVBbc25hY2tJZF07XG4gICAgaWYgKCFkZWYgfHwgdGhpcy5wcm9ncmVzc2lvbi5nb2xkIDwgZGVmLmNvc3RHb2xkKSByZXR1cm47XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5nb2xkIC09IGRlZi5jb3N0R29sZDtcbiAgICB0aGlzLnByb2dyZXNzaW9uLnBldFNuYWNrc1tzbmFja0lkXSA9ICh0aGlzLnByb2dyZXNzaW9uLnBldFNuYWNrc1tzbmFja0lkXSB8fCAwKSArIDE7XG4gICAgdGhpcy5wbGF5U2Z4KCdzaGFyZF9waWNrdXAnKTtcbiAgICB0aGlzLnVpLnNob3dUb2FzdChgUHVyY2hhc2VkICR7ZGVmLm5hbWV9IWApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnVpLm9wZW5QZXRQYXZpbGlvbih0aGlzLnByb2dyZXNzaW9uLCAnc2hvcCcpO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIGZlZWRQZXRTbmFjayhzbmFja0lkOiBQZXRTbmFja0lkLCByZXN1bHQ/OiBNaW5pZ2FtZVJlc3VsdCk6IHZvaWQge1xuICAgIGNvbnN0IGRlZiA9IFBFVF9TTkFDS19NQVBbc25hY2tJZF07XG4gICAgY29uc3QgcXR5ID0gdGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3Nbc25hY2tJZF0gfHwgMDtcbiAgICBpZiAoIWRlZiB8fCBxdHkgPD0gMCkgcmV0dXJuO1xuXG4gICAgdGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3Nbc25hY2tJZF0gPSBxdHkgLSAxO1xuICAgIGNvbnN0IG11bHQgPSByZXN1bHQgPyByZXN1bHQubXVsdGlwbGllciA6IDEuMDtcbiAgICBjb25zdCB4cEdhaW4gPSBNYXRoLnJvdW5kKGRlZi54cEJvbnVzICogbXVsdCk7XG4gICAgY29uc3QgYm9udXNGb2N1cyA9IHJlc3VsdCAmJiAocmVzdWx0LnJhbmsgPT09ICdHb2xkJyB8fCByZXN1bHQucmFuayA9PT0gJ1NpbHZlcicpID8gKHJlc3VsdC5yYW5rID09PSAnR29sZCcgPyAyIDogMSkgOiAwO1xuXG4gICAgY29uc3Qgc3RhdHMgPSB0aGlzLnByb2dyZXNzaW9uLnBldC5zdGF0cztcbiAgICBzdGF0cy5wb3dlciArPSBkZWYucG93ZXJHYWluICsgKHJlc3VsdD8uc3RhdEZvY3VzID09PSAncG93ZXInID8gYm9udXNGb2N1cyA6IDApO1xuICAgIHN0YXRzLmd1YXJkICs9IGRlZi5ndWFyZEdhaW4gKyAocmVzdWx0Py5zdGF0Rm9jdXMgPT09ICdndWFyZCcgPyBib251c0ZvY3VzIDogMCk7XG4gICAgc3RhdHMuY3JpdCArPSBkZWYuY3JpdEdhaW4gKyAocmVzdWx0Py5zdGF0Rm9jdXMgPT09ICdjcml0JyA/IGJvbnVzRm9jdXMgOiAwKTtcbiAgICBzdGF0cy5waXAgKz0gZGVmLnBpcEdhaW4gKyAocmVzdWx0Py5zdGF0Rm9jdXMgPT09ICdwaXAnID8gYm9udXNGb2N1cyA6IDApO1xuXG4gICAgdGhpcy5wcm9ncmVzc2lvbi5wZXQueHAgKz0geHBHYWluO1xuICAgIGxldCBwZXRMZXZlbGVkID0gZmFsc2U7XG4gICAgd2hpbGUgKHRoaXMucHJvZ3Jlc3Npb24ucGV0LnhwID49IHRoaXMucHJvZ3Jlc3Npb24ucGV0LnhwVG9OZXh0KSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnBldC54cCAtPSB0aGlzLnByb2dyZXNzaW9uLnBldC54cFRvTmV4dDtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24ucGV0LmxldmVsICs9IDE7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnBldC54cFRvTmV4dCA9IE1hdGgucm91bmQodGhpcy5wcm9ncmVzc2lvbi5wZXQueHBUb05leHQgKiAxLjY1KTtcbiAgICAgIHBldExldmVsZWQgPSB0cnVlO1xuICAgIH1cblxuICAgIGNvbnN0IHVwZGF0ZWQgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5ocCA9IE1hdGgubWluKHVwZGF0ZWQubWF4SHAsIHRoaXMucHJvZ3Jlc3Npb24uaHAgKyAxNSk7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5zY29yZSArPSB4cEdhaW4gKiA2O1xuXG4gICAgdGhpcy5wbGF5U2Z4KHBldExldmVsZWQgPyAnbGV2ZWxfdXAnIDogJ3F1ZXN0X2NvbXBsZXRlJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoXG4gICAgICBwZXRMZXZlbGVkXG4gICAgICAgID8gYFx1MjYwNSAke3RoaXMucHJvZ3Jlc3Npb24ucGV0Lm5hbWV9IHJlYWNoZWQgTHYuICR7dGhpcy5wcm9ncmVzc2lvbi5wZXQubGV2ZWx9ICgrJHt4cEdhaW59IFhQICYgcGVybWFuZW50IHN0YXRzKSFgXG4gICAgICAgIDogYCR7dGhpcy5wcm9ncmVzc2lvbi5wZXQubmFtZX0gbG92ZWQgdGhlICR7ZGVmLm5hbWV9ISAoKyR7eHBHYWlufSBQZXQgWFAgJiBzdGF0cyEpYCxcbiAgICAgIDM0MDBcbiAgICApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnNhdmVQcm9ncmVzcygpO1xuICB9XG5cbiAgcHJpdmF0ZSByZWZyZXNoRXhwbG9yZUh1ZCgpOiB2b2lkIHtcbiAgICB0aGlzLnVpLnVwZGF0ZUV4cGxvcmVIdWQoXG4gICAgICB0aGlzLmN1c3RvbWl6YXRpb24sXG4gICAgICB0aGlzLnByb2dyZXNzaW9uLFxuICAgICAgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0sXG4gICAgICB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWRcbiAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSBzdGFydE5ld0dhbWUoY3VzdG9tOiBXaXphcmRDdXN0b21pemF0aW9uKTogdm9pZCB7XG4gICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgIHRoaXMuY3VzdG9taXphdGlvbiA9IHsgLi4uY3VzdG9tIH07XG4gICAgdGhpcy5wcm9ncmVzc2lvbiA9IGNyZWF0ZUluaXRpYWxQcm9ncmVzc2lvbihjdXN0b20uc2Nob29sKTtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyh0aGlzLnByb2dyZXNzaW9uKTtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmhwID0gc3RhdHMubWF4SHA7XG4gICAgdGhpcy5zY2FsaW5nQm9zc1NwYXduVGltZXIgPSAzNDtcblxuICAgIGRlbGV0ZVN0YXRlKFNBVkVfS0VZKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgdGhpcy53b3JsZC5zZXRNb3VudFZpc3VhbChudWxsLCB0cnVlKTtcbiAgICB0aGlzLndvcmxkLmFwcGx5V2l6YXJkQ3VzdG9taXphdGlvbih0aGlzLmN1c3RvbWl6YXRpb24sIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWQucm9iZSk7XG4gICAgdGhpcy53b3JsZC5sb2FkUmVhbG0oJ3N1bmxpdF9jb3VydHlhcmQnLCB0aGlzLnByb2dyZXNzaW9uLmNvbGxlY3RlZFNoYXJkcyk7XG5cbiAgICB0aGlzLnNjcmVlbiA9ICdwbGF5aW5nJztcbiAgICB0aGlzLnVpLnNldFNjcmVlbigncGxheWluZycpO1xuICAgIHRoaXMudWkuc2V0U2NhbGluZ0Jvc3NCYW5uZXIobnVsbCk7XG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMudWkudXBkYXRlTG93SGVhbHRoUHVsc2UodGhpcy5wcm9ncmVzc2lvbi5ocCwgc3RhdHMubWF4SHAsIHRydWUpO1xuICAgIHRoaXMuZW5hYmxlRXhwbG9yZVRvdWNoQ29udHJvbHMoKTtcbiAgICB0aGlzLnN3aXRjaEJnbSgnZXhwbG9yZScpO1xuICAgIHRoaXMucGxheVNmeCgncG9ydGFsJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoYFdlbGNvbWUgdG8gQWV0aGVyIEFjYWRlbXksICR7Y3VzdG9tLm5hbWV9IWApO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIGNvbnRpbnVlU2F2ZWRHYW1lKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5zYXZlZERhdGEpIHJldHVybjtcbiAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgdGhpcy5jdXN0b21pemF0aW9uID0geyAuLi5ERUZBVUxUX0NVU1RPTUlaQVRJT04sIC4uLnRoaXMuc2F2ZWREYXRhLmN1c3RvbWl6YXRpb24gfTtcbiAgICBjb25zdCBkZWZhdWx0cyA9IGNyZWF0ZUluaXRpYWxQcm9ncmVzc2lvbih0aGlzLmN1c3RvbWl6YXRpb24uc2Nob29sKTtcbiAgICBjb25zdCBzYXZlZFByb2cgPSB0aGlzLnNhdmVkRGF0YS5wcm9ncmVzc2lvbjtcblxuICAgIGNvbnN0IG1lcmdlZFF1ZXN0cyA9IHsgLi4uZGVmYXVsdHMucXVlc3RzLCAuLi4oc2F2ZWRQcm9nLnF1ZXN0cyB8fCB7fSkgfTtcbiAgICBjb25zdCBvd25lZE1vdW50SWRzOiBNb3VudElkW10gPVxuICAgICAgQXJyYXkuaXNBcnJheShzYXZlZFByb2cub3duZWRNb3VudElkcykgJiYgc2F2ZWRQcm9nLm93bmVkTW91bnRJZHMubGVuZ3RoID4gMFxuICAgICAgICA/IHNhdmVkUHJvZy5vd25lZE1vdW50SWRzXG4gICAgICAgIDogWydmbHlpbmdfY2FycGV0J107XG4gICAgY29uc3Qgc2VsZWN0ZWRNb3VudElkOiBNb3VudElkID1cbiAgICAgIHNhdmVkUHJvZy5zZWxlY3RlZE1vdW50SWQgJiYgb3duZWRNb3VudElkcy5pbmNsdWRlcyhzYXZlZFByb2cuc2VsZWN0ZWRNb3VudElkKVxuICAgICAgICA/IHNhdmVkUHJvZy5zZWxlY3RlZE1vdW50SWRcbiAgICAgICAgOiBvd25lZE1vdW50SWRzWzBdO1xuXG4gICAgY29uc3QgbWVyZ2VkUGV0ID0ge1xuICAgICAgLi4uZGVmYXVsdHMucGV0LFxuICAgICAgLi4uKHNhdmVkUHJvZy5wZXQgfHwge30pLFxuICAgICAgc3RhdHM6IHtcbiAgICAgICAgLi4uZGVmYXVsdHMucGV0LnN0YXRzLFxuICAgICAgICAuLi4oc2F2ZWRQcm9nLnBldD8uc3RhdHMgfHwge30pLFxuICAgICAgfSxcbiAgICB9O1xuICAgIGNvbnN0IG1lcmdlZFNuYWNrcyA9IHtcbiAgICAgIC4uLmRlZmF1bHRzLnBldFNuYWNrcyxcbiAgICAgIC4uLihzYXZlZFByb2cucGV0U25hY2tzIHx8IHt9KSxcbiAgICB9O1xuXG4gICAgLy8gRW5zdXJlIGFsbCBsZXZlbC1sb2NrZWQgY2FyZHMgdXAgdG8gY3VycmVudCBsZXZlbCBhcmUgdW5sb2NrZWRcbiAgICBjb25zdCB1bmxvY2tlZFNldCA9IG5ldyBTZXQ8c3RyaW5nPihzYXZlZFByb2cudW5sb2NrZWRDYXJkSWRzIHx8IGRlZmF1bHRzLnVubG9ja2VkQ2FyZElkcyk7XG4gICAgY29uc3QgY3VycmVudEx2ID0gc2F2ZWRQcm9nLmxldmVsIHx8IDE7XG4gICAgZm9yIChjb25zdCBjIG9mIFNQRUxMX0NBUkRTKSB7XG4gICAgICBpZiAoIWMudW5sb2NrU291cmNlICYmIGMudW5sb2NrTGV2ZWwgPD0gY3VycmVudEx2KSB7XG4gICAgICAgIHVubG9ja2VkU2V0LmFkZChjLmlkKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICB0aGlzLnByb2dyZXNzaW9uID0ge1xuICAgICAgLi4uZGVmYXVsdHMsXG4gICAgICAuLi5zYXZlZFByb2csXG4gICAgICBwZXQ6IG1lcmdlZFBldCxcbiAgICAgIHBldFNuYWNrczogbWVyZ2VkU25hY2tzLFxuICAgICAgdW5sb2NrZWRDYXJkSWRzOiBBcnJheS5mcm9tKHVubG9ja2VkU2V0KSxcbiAgICAgIHF1ZXN0czogbWVyZ2VkUXVlc3RzLFxuICAgICAgdHJhY2tlZFF1ZXN0SWQ6IHNhdmVkUHJvZy50cmFja2VkUXVlc3RJZCA/PyBkZWZhdWx0cy50cmFja2VkUXVlc3RJZCxcbiAgICAgIG93bmVkTW91bnRJZHMsXG4gICAgICBzZWxlY3RlZE1vdW50SWQsXG4gICAgICBzY2FsaW5nQm9zc2VzRGVmZWF0ZWQ6IHNhdmVkUHJvZy5zY2FsaW5nQm9zc2VzRGVmZWF0ZWQgfHwgMCxcbiAgICAgIGZpbmFsQm9zc0RlZmVhdGVkOiBCb29sZWFuKHNhdmVkUHJvZy5maW5hbEJvc3NEZWZlYXRlZCksXG4gICAgICB2aXNpdGVkUmVhbG1zOiBBcnJheS5pc0FycmF5KHNhdmVkUHJvZy52aXNpdGVkUmVhbG1zKSA/IHNhdmVkUHJvZy52aXNpdGVkUmVhbG1zIDogWydzdW5saXRfY291cnR5YXJkJ10sXG4gICAgfTtcblxuICAgIGNvbnN0IHJlYWxtOiBSZWFsbUlkID0gUkVBTE1fQ09ORklHU1t0aGlzLnNhdmVkRGF0YS5yZWFsbV0gPyB0aGlzLnNhdmVkRGF0YS5yZWFsbSA6ICdzdW5saXRfY291cnR5YXJkJztcbiAgICB0aGlzLndvcmxkLnNldE1vdW50VmlzdWFsKG51bGwsIHRydWUpO1xuICAgIHRoaXMud29ybGQuYXBwbHlXaXphcmRDdXN0b21pemF0aW9uKHRoaXMuY3VzdG9taXphdGlvbiwgdGhpcy5wcm9ncmVzc2lvbi5lcXVpcHBlZC5yb2JlKTtcbiAgICB0aGlzLndvcmxkLmxvYWRSZWFsbShyZWFsbSwgdGhpcy5wcm9ncmVzc2lvbi5jb2xsZWN0ZWRTaGFyZHMpO1xuICAgIGlmICh0aGlzLnNhdmVkRGF0YS5wbGF5ZXJQb3MgJiYgTnVtYmVyLmlzRmluaXRlKHRoaXMuc2F2ZWREYXRhLnBsYXllclBvcy54KSkge1xuICAgICAgdGhpcy53b3JsZC5wbGF5ZXJQb3Muc2V0KFxuICAgICAgICBNYXRoLm1heCgtMzAsIE1hdGgubWluKDMwLCB0aGlzLnNhdmVkRGF0YS5wbGF5ZXJQb3MueCkpLFxuICAgICAgICAwLFxuICAgICAgICBNYXRoLm1heCgtMzAsIE1hdGgubWluKDMwLCB0aGlzLnNhdmVkRGF0YS5wbGF5ZXJQb3MueikpXG4gICAgICApO1xuICAgIH1cblxuICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIHRoaXMudWkuc2V0U2NyZWVuKCdwbGF5aW5nJyk7XG4gICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihudWxsKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy51aS51cGRhdGVMb3dIZWFsdGhQdWxzZSh0aGlzLnByb2dyZXNzaW9uLmhwLCBzdGF0cy5tYXhIcCwgdHJ1ZSk7XG4gICAgdGhpcy5lbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpO1xuICAgIHRoaXMuc3dpdGNoQmdtKCdleHBsb3JlJyk7XG4gICAgdGhpcy5wbGF5U2Z4KCdwb3J0YWwnKTtcbiAgICB0aGlzLnVpLnNob3dUb2FzdChgV2VsY29tZSBiYWNrLCAke3RoaXMuY3VzdG9taXphdGlvbi5uYW1lfSFgKTtcbiAgfVxuXG4gIHByaXZhdGUgdG9nZ2xlTW91bnQoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycpIHJldHVybjtcbiAgICBpZiAodGhpcy53b3JsZC5hY3RpdmVNb3VudElkKSB7XG4gICAgICB0aGlzLmRpc21vdW50KGZhbHNlKTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3QgbW91bnRJZCA9IHRoaXMucHJvZ3Jlc3Npb24uc2VsZWN0ZWRNb3VudElkIHx8ICdmbHlpbmdfY2FycGV0JztcbiAgICAgIGlmICghdGhpcy5wcm9ncmVzc2lvbi5vd25lZE1vdW50SWRzLmluY2x1ZGVzKG1vdW50SWQpKSByZXR1cm47XG4gICAgICB0aGlzLndvcmxkLnNldE1vdW50VmlzdWFsKG1vdW50SWQsIGZhbHNlKTtcbiAgICAgIHRoaXMucGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMudWkuc2hvd1RvYXN0KGBTdW1tb25lZCAke01PVU5UX01BUFttb3VudElkXS5uYW1lfSFgKTtcbiAgICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGRpc21vdW50KHNpbGVudCA9IGZhbHNlKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQpIHJldHVybjtcbiAgICB0aGlzLndvcmxkLnNldE1vdW50VmlzdWFsKG51bGwsIHNpbGVudCk7XG4gICAgaWYgKCFzaWxlbnQpIHtcbiAgICAgIHRoaXMucGxheVNmeCgndWlfY2xpY2snKTtcbiAgICAgIHRoaXMudWkuc2hvd1RvYXN0KCdEaXNtb3VudGVkLicpO1xuICAgIH1cbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gIH1cblxuICBwcml2YXRlIHNlbGVjdE1vdW50KG1vdW50SWQ6IE1vdW50SWQpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHJvZ3Jlc3Npb24ub3duZWRNb3VudElkcy5pbmNsdWRlcyhtb3VudElkKSkgcmV0dXJuO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uc2VsZWN0ZWRNb3VudElkID0gbW91bnRJZDtcbiAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgaWYgKHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCAmJiB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgIT09IG1vdW50SWQpIHtcbiAgICAgIHRoaXMud29ybGQuc2V0TW91bnRWaXN1YWwobW91bnRJZCwgZmFsc2UpO1xuICAgICAgdGhpcy51aS5zaG93VG9hc3QoYFN3aXRjaGVkIG1vdW50IHRvICR7TU9VTlRfTUFQW21vdW50SWRdLm5hbWV9IWApO1xuICAgIH1cbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnbW91bnRzJywgdGhpcy53b3JsZC5hY3RpdmVNb3VudElkLCB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdW5sb2NrTW91bnQobW91bnRJZDogTW91bnRJZCk6IHZvaWQge1xuICAgIGNvbnN0IGRlZiA9IE1PVU5UX01BUFttb3VudElkXTtcbiAgICBpZiAoIWRlZiB8fCB0aGlzLnByb2dyZXNzaW9uLm93bmVkTW91bnRJZHMuaW5jbHVkZXMobW91bnRJZCkpIHJldHVybjtcbiAgICBpZiAoZGVmLnVubG9ja0dvbGQgPT09IHVuZGVmaW5lZCB8fCBkZWYudW5sb2NrRXNzZW5jZSA9PT0gdW5kZWZpbmVkKSByZXR1cm47XG4gICAgaWYgKHRoaXMucHJvZ3Jlc3Npb24uZ29sZCA8IGRlZi51bmxvY2tHb2xkIHx8IHRoaXMucHJvZ3Jlc3Npb24uZXNzZW5jZSA8IGRlZi51bmxvY2tFc3NlbmNlKSByZXR1cm47XG5cbiAgICB0aGlzLnByb2dyZXNzaW9uLmdvbGQgLT0gZGVmLnVubG9ja0dvbGQ7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5lc3NlbmNlIC09IGRlZi51bmxvY2tFc3NlbmNlO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24ub3duZWRNb3VudElkcy5wdXNoKG1vdW50SWQpO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uc2VsZWN0ZWRNb3VudElkID0gbW91bnRJZDtcbiAgICB0aGlzLnBsYXlTZngoJ2xldmVsX3VwJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoYFVubG9ja2VkICR7ZGVmLm5hbWV9ISBQcmVzcyBNIHRvIHN1bW1vbi5gKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnbW91bnRzJywgdGhpcy53b3JsZC5hY3RpdmVNb3VudElkLCB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdHJhdmVsVG9SZWFsbSh0YXJnZXRSZWFsbTogUmVhbG1JZCk6IHZvaWQge1xuICAgIHRoaXMuZGlzbW91bnQodHJ1ZSk7XG4gICAgaWYgKCF0aGlzLnByb2dyZXNzaW9uLnZpc2l0ZWRSZWFsbXMuaW5jbHVkZXModGFyZ2V0UmVhbG0pKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnZpc2l0ZWRSZWFsbXMucHVzaCh0YXJnZXRSZWFsbSk7XG4gICAgfVxuICAgIHRoaXMud29ybGQubG9hZFJlYWxtKHRhcmdldFJlYWxtLCB0aGlzLnByb2dyZXNzaW9uLmNvbGxlY3RlZFNoYXJkcyk7XG4gICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihudWxsKTtcbiAgICB0aGlzLnBsYXlTZngoJ3BvcnRhbCcpO1xuICAgIHRoaXMud29ybGQuc3Bhd25TcGFya3ModGhpcy53b3JsZC5wbGF5ZXJQb3MuY2xvbmUoKS5hZGQobmV3IFRIUkVFLlZlY3RvcjMoMCwgMS4yLCAwKSksIDB4NGNjOWYwLCAyOCk7XG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMudWkuc2hvd1RvYXN0KGBBcnJpdmVkIGF0ICR7UkVBTE1fQ09ORklHU1t0YXJnZXRSZWFsbV0ubmFtZX0hYCk7XG5cbiAgICAvLyBDaGFuY2UgZm9yIGEgU2NhbGluZyBSaXZhbCBCb3NzIHRvIGFtYnVzaCBzaG9ydGx5IGFmdGVyIHJlYWxtIHRyYXZlbFxuICAgIHRoaXMuc2NhbGluZ0Jvc3NTcGF3blRpbWVyID0gMTggKyBNYXRoLnJhbmRvbSgpICogMjQ7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25TY2FsaW5nQm9zc0luUmVhbG0oKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycgfHwgdGhpcy53b3JsZC5zY2FsaW5nQm9zcykgcmV0dXJuO1xuICAgIGNvbnN0IGNvbXAgPSBjb21wdXRlV29ybGRDb21wbGV0aW9uKHRoaXMucHJvZ3Jlc3Npb24pO1xuICAgIHRoaXMud29ybGQuc3Bhd25TY2FsaW5nQm9zcyhjb21wLnNjYWxlZEJvc3NMZXZlbCwgY29tcC50aWVyKTtcbiAgICB0aGlzLnBsYXlTZngoJ3BvcnRhbCcpO1xuICAgIGNvbnN0IG1zZyA9IGBcdTI2QTEgUml2YWwgTWFnaXN0ZXIgVmV4IChMdi4ke2NvbXAuc2NhbGVkQm9zc0xldmVsfSkgYXBwZWFyZWQhIEZvbGxvdyB0aGUgQ3JpbXNvbiBCZWFjb24hYDtcbiAgICB0aGlzLnVpLnNob3dUb2FzdChtc2csIDQyMDApO1xuICAgIHRoaXMudWkuc2V0U2NhbGluZ0Jvc3NCYW5uZXIoYFx1MjZBMSBTY2FsaW5nIEJvc3MgQWN0aXZlOiBSaXZhbCBNYWdpc3RlciBWZXggKEx2LiR7Y29tcC5zY2FsZWRCb3NzTGV2ZWx9IFx1MDBCNyBUaWVyICR7Y29tcC50aWVyfSlgKTtcbiAgfVxuXG4gIHByaXZhdGUgc3RhcnRCYXR0bGUoZW5lbXlUZW1wbGF0ZUlkOiBzdHJpbmcsIGVuZW15SW5zdGFuY2VJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAnYmF0dGxlJykgcmV0dXJuO1xuICAgIHRoaXMuZGlzbW91bnQodHJ1ZSk7XG4gICAgdGhpcy5hY3RpdmVCYXR0bGVFbmVteUlkID0gZW5lbXlJbnN0YW5jZUlkO1xuICAgIHRoaXMuc2NyZWVuID0gJ2JhdHRsZSc7XG4gICAgc2V0VG91Y2hDb250cm9scyhudWxsKTtcbiAgICB0aGlzLnVpLmNsb3NlTW9kYWwoKTtcbiAgICB0aGlzLnVpLnNldFNjcmVlbignYmF0dGxlJyk7XG4gICAgY29uc3QgdHBsID0gRU5FTVlfVEVNUExBVEVTW2VuZW15VGVtcGxhdGVJZF0gfHwgRU5FTVlfVEVNUExBVEVTLmNvdXJ0eWFyZF9nb2xlbTtcbiAgICB0aGlzLndvcmxkLmVudGVyQmF0dGxlU3RhZ2UoZW5lbXlUZW1wbGF0ZUlkLCB0cGwubWluaW9ucyB8fCBbXSk7XG4gICAgdGhpcy5iYXR0bGUuc3RhcnRCYXR0bGUodGhpcy5jdXN0b21pemF0aW9uLCB0aGlzLnByb2dyZXNzaW9uLCBlbmVteVRlbXBsYXRlSWQsIGVuZW15SW5zdGFuY2VJZCk7XG4gICAgdGhpcy5zd2l0Y2hCZ20oJ2JhdHRsZScpO1xuICAgIHRoaXMuc3luY0JhdHRsZVVJKCk7XG4gIH1cblxuICBwcml2YXRlIHN5bmNCYXR0bGVVSSgpOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuYmF0dGxlLnN0YXRlO1xuICAgIGlmICghc3QpIHJldHVybjtcbiAgICB0aGlzLndvcmxkLnNldFdhcmRWaXN1YWwoc3QucGxheWVyLndhcmRzLmxlbmd0aCA+IDApO1xuICAgIHN0LmVuZW1pZXMuZm9yRWFjaCgoZW4sIGlkeCkgPT4ge1xuICAgICAgdGhpcy53b3JsZC5zZXRCYXR0bGVFbmVteUFsaXZlKGlkeCwgZW4uaHAgPiAwKTtcbiAgICB9KTtcbiAgICB0aGlzLnVpLnVwZGF0ZUxvd0hlYWx0aFB1bHNlKHN0LnBsYXllci5ocCwgc3QucGxheWVyLm1heEhwLCB0cnVlKTtcbiAgICB0aGlzLnVpLnVwZGF0ZUJhdHRsZUh1ZChzdCwgKGNhcmRJZCkgPT4ge1xuICAgICAgY29uc3QgY2FyZCA9IENBUkRfTUFQW2NhcmRJZF07XG4gICAgICByZXR1cm4gY2FyZCA/IHRoaXMuYmF0dGxlLmNhbkFmZm9yZENhcmQoc3QucGxheWVyLCBjYXJkKSA6IGZhbHNlO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVCYXR0bGVGaW5pc2hlZCh2aWN0b3J5OiBib29sZWFuLCBzdW1tYXJ5TGluZXM6IHN0cmluZ1tdKTogdm9pZCB7XG4gICAgdGhpcy53b3JsZC5zZXRXYXJkVmlzdWFsKGZhbHNlKTtcbiAgICBjb25zdCBkZWZlYXRlZElkID0gdmljdG9yeSA/IHRoaXMuYWN0aXZlQmF0dGxlRW5lbXlJZCA/PyB1bmRlZmluZWQgOiB1bmRlZmluZWQ7XG4gICAgdGhpcy5hY3RpdmVCYXR0bGVFbmVteUlkID0gbnVsbDtcblxuICAgIGlmICghdmljdG9yeSkge1xuICAgICAgdGhpcy53b3JsZC5sb2FkUmVhbG0oJ3N1bmxpdF9jb3VydHlhcmQnLCB0aGlzLnByb2dyZXNzaW9uLmNvbGxlY3RlZFNoYXJkcyk7XG4gICAgfVxuXG4gICAgdGhpcy53b3JsZC5leGl0QmF0dGxlU3RhZ2UoZGVmZWF0ZWRJZCk7XG4gICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihcbiAgICAgIHRoaXMud29ybGQuc2NhbGluZ0Jvc3NcbiAgICAgICAgPyBgXHUyNkExIFNjYWxpbmcgQm9zcyBBY3RpdmU6IFJpdmFsIE1hZ2lzdGVyIFZleCAoTHYuJHt0aGlzLndvcmxkLnNjYWxpbmdCb3NzLmxldmVsfSBcdTAwQjcgVGllciAke3RoaXMud29ybGQuc2NhbGluZ0Jvc3MudGllcn0pYFxuICAgICAgICA6IG51bGxcbiAgICApO1xuICAgIHRoaXMucG9zdEJhdHRsZUltbXVuaXR5ID0gMy4yO1xuICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIHRoaXMudWkuc2V0U2NyZWVuKCdwbGF5aW5nJyk7XG4gICAgdGhpcy5zd2l0Y2hCZ20oJ2V4cGxvcmUnKTtcblxuICAgIGNvbnN0IHN0YXRzID0gY29tcHV0ZVBsYXllclN0YXRzKHRoaXMucHJvZ3Jlc3Npb24pO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnVpLnVwZGF0ZUxvd0hlYWx0aFB1bHNlKHRoaXMucHJvZ3Jlc3Npb24uaHAsIHN0YXRzLm1heEhwLCB0cnVlKTtcbiAgICB0aGlzLnNhdmVQcm9ncmVzcygpO1xuXG4gICAgdGhpcy51aS5vcGVuQmF0dGxlUmVzdWx0KHZpY3RvcnksIHN1bW1hcnlMaW5lcywgKCkgPT4ge1xuICAgICAgdGhpcy5lbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSByZXRyZWF0RnJvbUJhdHRsZSgpOiB2b2lkIHtcbiAgICB0aGlzLmJhdHRsZS5yZXRyZWF0KCk7XG4gICAgdGhpcy53b3JsZC5leGl0QmF0dGxlU3RhZ2UoKTtcbiAgICB0aGlzLnBvc3RCYXR0bGVJbW11bml0eSA9IDMuNTtcbiAgICB0aGlzLmFjdGl2ZUJhdHRsZUVuZW15SWQgPSBudWxsO1xuICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIHRoaXMudWkuc2V0U2NyZWVuKCdwbGF5aW5nJyk7XG4gICAgdGhpcy5lbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpO1xuICAgIHRoaXMuc3dpdGNoQmdtKCdleHBsb3JlJyk7XG4gICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMudWkudXBkYXRlTG93SGVhbHRoUHVsc2UodGhpcy5wcm9ncmVzc2lvbi5ocCwgc3RhdHMubWF4SHAsIHRydWUpO1xuICAgIHRoaXMudWkuc2hvd1RvYXN0KCdSZXRyZWF0ZWQgZnJvbSB0aGUgZHVlbCBjaXJjbGUuJyk7XG4gIH1cblxuICBwcml2YXRlIGVxdWlwR2VhcihnZWFySWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IGl0ZW0gPSBHRUFSX01BUFtnZWFySWRdO1xuICAgIGlmICghaXRlbSB8fCAhdGhpcy5wcm9ncmVzc2lvbi5vd25lZEdlYXJJZHMuaW5jbHVkZXMoZ2VhcklkKSkgcmV0dXJuO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWRbaXRlbS5zbG90XSA9IGdlYXJJZDtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyh0aGlzLnByb2dyZXNzaW9uKTtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmhwID0gTWF0aC5taW4oc3RhdHMubWF4SHAsIHRoaXMucHJvZ3Jlc3Npb24uaHAgKyAxNSk7XG4gICAgdGhpcy53b3JsZC5hcHBseVdpemFyZEN1c3RvbWl6YXRpb24odGhpcy5jdXN0b21pemF0aW9uLCB0aGlzLnByb2dyZXNzaW9uLmVxdWlwcGVkLnJvYmUpO1xuICAgIHRoaXMucGxheVNmeCgndWlfY2xpY2snKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnZ2VhcicsIHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCwgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0pO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIGNyYWZ0R2VhcihnZWFySWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IGl0ZW0gPSBHRUFSX01BUFtnZWFySWRdO1xuICAgIGlmICghaXRlbSB8fCBpdGVtLmNyYWZ0R29sZCA9PT0gdW5kZWZpbmVkIHx8IGl0ZW0uY3JhZnRFc3NlbmNlID09PSB1bmRlZmluZWQpIHJldHVybjtcbiAgICBpZiAodGhpcy5wcm9ncmVzc2lvbi5nb2xkIDwgaXRlbS5jcmFmdEdvbGQgfHwgdGhpcy5wcm9ncmVzc2lvbi5lc3NlbmNlIDwgaXRlbS5jcmFmdEVzc2VuY2UpIHJldHVybjtcblxuICAgIHRoaXMucHJvZ3Jlc3Npb24uZ29sZCAtPSBpdGVtLmNyYWZ0R29sZDtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmVzc2VuY2UgLT0gaXRlbS5jcmFmdEVzc2VuY2U7XG4gICAgaWYgKCF0aGlzLnByb2dyZXNzaW9uLm93bmVkR2Vhcklkcy5pbmNsdWRlcyhnZWFySWQpKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLm93bmVkR2Vhcklkcy5wdXNoKGdlYXJJZCk7XG4gICAgfVxuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWRbaXRlbS5zbG90XSA9IGdlYXJJZDtcbiAgICB0aGlzLndvcmxkLmFwcGx5V2l6YXJkQ3VzdG9taXphdGlvbih0aGlzLmN1c3RvbWl6YXRpb24sIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWQucm9iZSk7XG4gICAgdGhpcy5wbGF5U2Z4KCdsZXZlbF91cCcpO1xuICAgIHRoaXMudWkuc2hvd1RvYXN0KGBDcmFmdGVkICYgZXF1aXBwZWQgJHtpdGVtLm5hbWV9IWApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnVpLm9wZW5Hcmltb2lyZU1vZGFsKHRoaXMucHJvZ3Jlc3Npb24sICdnZWFyJywgdGhpcy53b3JsZC5hY3RpdmVNb3VudElkLCB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgY2hhbmdlQWN0aXZlU2Nob29sKHNjaG9vbDogU2Nob29sSWQpOiB2b2lkIHtcbiAgICBpZiAoIVNDSE9PTF9JTkZPW3NjaG9vbF0pIHJldHVybjtcbiAgICB0aGlzLmN1c3RvbWl6YXRpb24uc2Nob29sID0gc2Nob29sO1xuICAgIHRoaXMud29ybGQuYXBwbHlXaXphcmRDdXN0b21pemF0aW9uKHRoaXMuY3VzdG9taXphdGlvbiwgdGhpcy5wcm9ncmVzc2lvbi5lcXVpcHBlZC5yb2JlLCB0cnVlKTtcbiAgICBpZiAodGhpcy5iYXR0bGUuc3RhdGUpIHtcbiAgICAgIHRoaXMuYmF0dGxlLnN0YXRlLnBsYXllci5zY2hvb2wgPSBzY2hvb2w7XG4gICAgICB0aGlzLnN5bmNCYXR0bGVVSSgpO1xuICAgIH1cbiAgICB0aGlzLnBsYXlTZngoJ3NoaWVsZF93YXJkJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoYEF0dHVuZWQgdG8gJHtTQ0hPT0xfSU5GT1tzY2hvb2xdLm5hbWV9IFNjaG9vbCBBdXJhIWApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICBpZiAodGhpcy51aS5tb2RhbE9wZW4pIHtcbiAgICAgIHRoaXMudWkub3BlbkdyaW1vaXJlTW9kYWwodGhpcy5wcm9ncmVzc2lvbiwgJ2dlYXInLCB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQsIHRoaXMud29ybGQuY3VycmVudFJlYWxtKTtcbiAgICB9XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdG9nZ2xlRGVja0NhcmQoY2FyZElkOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHJvZ3Jlc3Npb24udW5sb2NrZWRDYXJkSWRzLmluY2x1ZGVzKGNhcmRJZCkpIHJldHVybjtcbiAgICBjb25zdCBkZWNrID0gdGhpcy5wcm9ncmVzc2lvbi5kZWNrQ2FyZElkcztcbiAgICBjb25zdCBjb3VudCA9IGRlY2suZmlsdGVyKChpZCkgPT4gaWQgPT09IGNhcmRJZCkubGVuZ3RoO1xuICAgIGlmIChjb3VudCA9PT0gMCB8fCBjb3VudCA9PT0gMSkge1xuICAgICAgZGVjay5wdXNoKGNhcmRJZCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIGlmIChkZWNrLmxlbmd0aCAtIGNvdW50IDwgOCkge1xuICAgICAgICB0aGlzLnVpLnNob3dUb2FzdCgnRGVjayBtdXN0IGhhdmUgYXQgbGVhc3QgOCBzcGVsbCBjYXJkcyEnKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgdGhpcy5wcm9ncmVzc2lvbi5kZWNrQ2FyZElkcyA9IGRlY2suZmlsdGVyKChpZCkgPT4gaWQgIT09IGNhcmRJZCk7XG4gICAgfVxuICAgIHRoaXMucGxheVNmeCgnY2FyZF9kcmF3Jyk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnZGVjaycsIHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCwgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0pO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIHRyYWNrUXVlc3QocXVlc3RJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txdWVzdElkXTtcbiAgICBpZiAoIXFwIHx8IChxcC5zdGF0dXMgIT09ICdhY3RpdmUnICYmIHFwLnN0YXR1cyAhPT0gJ2NvbXBsZXRlZCcpKSByZXR1cm47XG4gICAgdGhpcy5wcm9ncmVzc2lvbi50cmFja2VkUXVlc3RJZCA9IHF1ZXN0SWQ7XG4gICAgY29uc3QgcSA9IFFVRVNUX0RFRlMuZmluZCgoZCkgPT4gZC5pZCA9PT0gcXVlc3RJZCk7XG4gICAgdGhpcy5wbGF5U2Z4KCd1aV9jbGljaycpO1xuICAgIGlmIChxKSB0aGlzLnVpLnNob3dUb2FzdChgVHJhY2tpbmcgUXVlc3Q6ICR7cS50aXRsZX1gKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgYWNjZXB0UXVlc3QocXVlc3RJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txdWVzdElkXTtcbiAgICBpZiAoIXFwIHx8IHFwLnN0YXR1cyAhPT0gJ2F2YWlsYWJsZScpIHJldHVybjtcbiAgICBxcC5zdGF0dXMgPSAnYWN0aXZlJztcbiAgICB0aGlzLnByb2dyZXNzaW9uLnRyYWNrZWRRdWVzdElkID0gcXVlc3RJZDtcbiAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoJ1F1ZXN0IEFjY2VwdGVkICYgVHJhY2tlZCEnKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdHVybkluUXVlc3QocXVlc3RJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcSA9IFFVRVNUX0RFRlMuZmluZCgoZCkgPT4gZC5pZCA9PT0gcXVlc3RJZCk7XG4gICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txdWVzdElkXTtcbiAgICBpZiAoIXEgfHwgIXFwIHx8IHFwLnN0YXR1cyAhPT0gJ2NvbXBsZXRlZCcpIHJldHVybjtcblxuICAgIHFwLnN0YXR1cyA9ICd0dXJuZWRfaW4nO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24ueHAgKz0gcS5yZXdhcmRYcDtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmdvbGQgKz0gcS5yZXdhcmRHb2xkO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXNzZW5jZSArPSBxLnJld2FyZEVzc2VuY2U7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5zY29yZSArPSBxLnJld2FyZFhwICogMTU7XG5cbiAgICBpZiAocS5yZXdhcmRHZWFySWQgJiYgIXRoaXMucHJvZ3Jlc3Npb24ub3duZWRHZWFySWRzLmluY2x1ZGVzKHEucmV3YXJkR2VhcklkKSkge1xuICAgICAgdGhpcy5wcm9ncmVzc2lvbi5vd25lZEdlYXJJZHMucHVzaChxLnJld2FyZEdlYXJJZCk7XG4gICAgfVxuICAgIGlmIChxLnJld2FyZENhcmRJZCAmJiAhdGhpcy5wcm9ncmVzc2lvbi51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMocS5yZXdhcmRDYXJkSWQpKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnVubG9ja2VkQ2FyZElkcy5wdXNoKHEucmV3YXJkQ2FyZElkKTtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24uZGVja0NhcmRJZHMucHVzaChxLnJld2FyZENhcmRJZCk7XG4gICAgfVxuICAgIGlmIChxLnJld2FyZE1vdW50SWQgJiYgIXRoaXMucHJvZ3Jlc3Npb24ub3duZWRNb3VudElkcy5pbmNsdWRlcyhxLnJld2FyZE1vdW50SWQpKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLm93bmVkTW91bnRJZHMucHVzaChxLnJld2FyZE1vdW50SWQpO1xuICAgICAgdGhpcy5wcm9ncmVzc2lvbi5zZWxlY3RlZE1vdW50SWQgPSBxLnJld2FyZE1vdW50SWQ7XG4gICAgfVxuICAgIGlmIChxLnJld2FyZFNuYWNrSWQpIHtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24ucGV0U25hY2tzW3EucmV3YXJkU25hY2tJZF0gPVxuICAgICAgICAodGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3NbcS5yZXdhcmRTbmFja0lkXSB8fCAwKSArIChxLnJld2FyZFNuYWNrQ291bnQgfHwgMSk7XG4gICAgfVxuXG4gICAgY29uc3QgbmV3bHlVbmxvY2tlZDogc3RyaW5nW10gPSBbXTtcbiAgICB3aGlsZSAodGhpcy5wcm9ncmVzc2lvbi54cCA+PSB0aGlzLnByb2dyZXNzaW9uLnhwVG9OZXh0KSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnhwIC09IHRoaXMucHJvZ3Jlc3Npb24ueHBUb05leHQ7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLmxldmVsICs9IDE7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnhwVG9OZXh0ID0gTWF0aC5yb3VuZCh0aGlzLnByb2dyZXNzaW9uLnhwVG9OZXh0ICogMS42NSk7XG4gICAgICBmb3IgKGNvbnN0IGMgb2YgU1BFTExfQ0FSRFMpIHtcbiAgICAgICAgaWYgKCFjLnVubG9ja1NvdXJjZSAmJiBjLnVubG9ja0xldmVsIDw9IHRoaXMucHJvZ3Jlc3Npb24ubGV2ZWwgJiYgIXRoaXMucHJvZ3Jlc3Npb24udW5sb2NrZWRDYXJkSWRzLmluY2x1ZGVzKGMuaWQpKSB7XG4gICAgICAgICAgdGhpcy5wcm9ncmVzc2lvbi51bmxvY2tlZENhcmRJZHMucHVzaChjLmlkKTtcbiAgICAgICAgICBuZXdseVVubG9ja2VkLnB1c2goYy5uYW1lKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh0aGlzLnByb2dyZXNzaW9uLnRyYWNrZWRRdWVzdElkID09PSBxdWVzdElkKSB7XG4gICAgICBjb25zdCBuZXh0QWN0aXZlID0gUVVFU1RfREVGUy5maW5kKChkKSA9PiB7XG4gICAgICAgIGNvbnN0IHMgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1tkLmlkXT8uc3RhdHVzO1xuICAgICAgICByZXR1cm4gcyA9PT0gJ2FjdGl2ZScgfHwgcyA9PT0gJ2NvbXBsZXRlZCc7XG4gICAgICB9KTtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24udHJhY2tlZFF1ZXN0SWQgPSBuZXh0QWN0aXZlID8gbmV4dEFjdGl2ZS5pZCA6IG51bGw7XG4gICAgfVxuXG4gICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5ocCA9IHN0YXRzLm1heEhwO1xuICAgIHRoaXMucGxheVNmeChuZXdseVVubG9ja2VkLmxlbmd0aCA+IDAgPyAnbGV2ZWxfdXAnIDogJ3F1ZXN0X2NvbXBsZXRlJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoXG4gICAgICBuZXdseVVubG9ja2VkLmxlbmd0aCA+IDBcbiAgICAgICAgPyBgUXVlc3QgQ29tcGxldGUhIEx2LiR7dGhpcy5wcm9ncmVzc2lvbi5sZXZlbH0gXHUyMDE0IFVubG9ja2VkICR7bmV3bHlVbmxvY2tlZC5sZW5ndGh9IG5ldyBzcGVsbHMhYFxuICAgICAgICA6IGBRdWVzdCBDb21wbGV0ZWQ6ICR7cS50aXRsZX0hYCxcbiAgICAgIDM2MDBcbiAgICApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnNhdmVQcm9ncmVzcygpO1xuICB9XG5cbiAgcHJpdmF0ZSB0cmlnZ2VySW50ZXJhY3QoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycgfHwgdGhpcy51aS5tb2RhbE9wZW4gfHwgIXRoaXMubmVhcmVzdEludGVyYWN0KSByZXR1cm47XG4gICAgY29uc3QgaXRlbSA9IHRoaXMubmVhcmVzdEludGVyYWN0O1xuICAgIGlmIChpdGVtLnR5cGUgPT09ICdwb3J0YWwnKSB7XG4gICAgICBjb25zdCBwID0gdGhpcy53b3JsZC5wb3J0YWxzLmZpbmQoKHB0KSA9PiBwdC5kZWYuaWQgPT09IGl0ZW0uaWQpO1xuICAgICAgaWYgKHApIHRoaXMudHJhdmVsVG9SZWFsbShwLmRlZi50YXJnZXRSZWFsbSk7XG4gICAgfSBlbHNlIGlmIChpdGVtLnR5cGUgPT09ICducGMnKSB7XG4gICAgICBjb25zdCBucGMgPSB0aGlzLndvcmxkLm5wY3MuZmluZCgobikgPT4gbi5kZWYuaWQgPT09IGl0ZW0uaWQpO1xuICAgICAgaWYgKG5wYykge1xuICAgICAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgICAgIHNldFRvdWNoQ29udHJvbHMobnVsbCk7XG4gICAgICAgIHRoaXMudWkub3Blbk5wY0RpYWxvZ3VlKG5wYy5kZWYsIHRoaXMucHJvZ3Jlc3Npb24pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAoaXRlbS50eXBlID09PSAnZW5lbXknKSB7XG4gICAgICBjb25zdCBlbiA9IHRoaXMud29ybGQuZW5lbWllcy5maW5kKChlKSA9PiBlLmlkID09PSBpdGVtLmlkICYmICFlLmRlZmVhdGVkKTtcbiAgICAgIGlmIChlbikgdGhpcy5zdGFydEJhdHRsZShlbi50ZW1wbGF0ZUlkLCBlbi5pZCk7XG4gICAgfSBlbHNlIGlmIChpdGVtLnR5cGUgPT09ICdzY2FsaW5nX2Jvc3MnKSB7XG4gICAgICBpZiAodGhpcy53b3JsZC5zY2FsaW5nQm9zcykge1xuICAgICAgICB0aGlzLnN0YXJ0QmF0dGxlKCdzY2FsaW5nX3JpdmFsX2Jvc3MnLCB0aGlzLndvcmxkLnNjYWxpbmdCb3NzLmlkKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKGl0ZW0udHlwZSA9PT0gJ2ZpbmFsX2Jvc3MnKSB7XG4gICAgICB0aGlzLnN0YXJ0QmF0dGxlKCdjYXRhY2x5c21fc292ZXJlaWduJywgJ2ZpbmFsX3NvdmVyZWlnbl9ib3NzJyk7XG4gICAgfSBlbHNlIGlmIChpdGVtLnR5cGUgPT09ICdzaGFyZCcpIHtcbiAgICAgIHRoaXMuY29sbGVjdFNoYXJkKGl0ZW0uaWQpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgY29sbGVjdFNoYXJkKHNoYXJkSWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IHNoID0gdGhpcy53b3JsZC5zaGFyZHMuZmluZCgocykgPT4gcy5pZCA9PT0gc2hhcmRJZCk7XG4gICAgaWYgKCFzaCB8fCBzaC5jb2xsZWN0ZWQpIHJldHVybjtcbiAgICBzaC5jb2xsZWN0ZWQgPSB0cnVlO1xuICAgIHNoLnJvb3QudmlzaWJsZSA9IGZhbHNlO1xuICAgIGlmICghdGhpcy5wcm9ncmVzc2lvbi5jb2xsZWN0ZWRTaGFyZHMuaW5jbHVkZXMoc2hhcmRJZCkpIHtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24uY29sbGVjdGVkU2hhcmRzLnB1c2goc2hhcmRJZCk7XG4gICAgfVxuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXNzZW5jZSArPSAxO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uZ29sZCArPSA4O1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uc2NvcmUgKz0gMTIwO1xuICAgIHRoaXMucGxheVNmeCgnc2hhcmRfcGlja3VwJyk7XG4gICAgdGhpcy53b3JsZC5zcGF3blNwYXJrcyhzaC5yb290LnBvc2l0aW9uLmNsb25lKCkuYWRkKG5ldyBUSFJFRS5WZWN0b3IzKDAsIDAuOCwgMCkpLCAweDRjYzlmMCwgMjIpO1xuXG4gICAgY29uc3QgcSA9IFFVRVNUX0RFRlMuZmluZCgoZCkgPT4gZC5vYmplY3RpdmVUeXBlID09PSAnY29sbGVjdF9zaGFyZCcpO1xuICAgIGlmIChxKSB7XG4gICAgICBjb25zdCBxcCA9IHRoaXMucHJvZ3Jlc3Npb24ucXVlc3RzW3EuaWRdO1xuICAgICAgaWYgKHFwICYmIChxcC5zdGF0dXMgPT09ICdhY3RpdmUnIHx8IHFwLnN0YXR1cyA9PT0gJ2F2YWlsYWJsZScpKSB7XG4gICAgICAgIHFwLnN0YXR1cyA9ICdhY3RpdmUnO1xuICAgICAgICBxcC5jb3VudCA9IE1hdGgubWluKHEudGFyZ2V0Q291bnQsIHFwLmNvdW50ICsgMSk7XG4gICAgICAgIGlmIChxcC5jb3VudCA+PSBxLnRhcmdldENvdW50KSB7XG4gICAgICAgICAgcXAuc3RhdHVzID0gJ2NvbXBsZXRlZCc7XG4gICAgICAgICAgdGhpcy51aS5zaG93VG9hc3QoYENvbGxlY3RlZCBBc3RyYWwgU2hhcmQhIFF1ZXN0IFwiJHtxLnRpdGxlfVwiIHJlYWR5IHRvIHR1cm4gaW4hYCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy51aS5zaG93VG9hc3QoYENvbGxlY3RlZCBBc3RyYWwgU2hhcmQgKCsxIEVzc2VuY2UsICs4IEdvbGQpISAoJHtxcC5jb3VudH0vJHtxLnRhcmdldENvdW50fSlgKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnVpLnNob3dUb2FzdCgnQ29sbGVjdGVkIEFzdHJhbCBTaGFyZCAoKzEgRXNzZW5jZSwgKzggR29sZCkhJyk7XG4gICAgfVxuXG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIHN0ZXBTaW11bGF0aW9uKGR0OiBudW1iZXIpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5wb3N0QmF0dGxlSW1tdW5pdHkgPiAwKSB7XG4gICAgICB0aGlzLnBvc3RCYXR0bGVJbW11bml0eSA9IE1hdGgubWF4KDAsIHRoaXMucG9zdEJhdHRsZUltbXVuaXR5IC0gZHQpO1xuICAgIH1cblxuICAgIGxldCBtb3ZlU3BlZWQgPSAwO1xuXG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMudWkubW9kYWxPcGVuKSB7XG4gICAgICAvLyBEeW5hbWljIFNjYWxpbmcgUml2YWwgQm9zcyByYW5kb20gc3Bhd24gdGltZXIgYWNyb3NzIGFsbCA0IHJlYWxtc1xuICAgICAgaWYgKCF0aGlzLndvcmxkLnNjYWxpbmdCb3NzKSB7XG4gICAgICAgIHRoaXMuc2NhbGluZ0Jvc3NTcGF3blRpbWVyIC09IGR0O1xuICAgICAgICBpZiAodGhpcy5zY2FsaW5nQm9zc1NwYXduVGltZXIgPD0gMCkge1xuICAgICAgICAgIHRoaXMuc2NhbGluZ0Jvc3NTcGF3blRpbWVyID0gNTAgKyBNYXRoLnJhbmRvbSgpICogMjU7XG4gICAgICAgICAgdGhpcy5zcGF3blNjYWxpbmdCb3NzSW5SZWFsbSgpO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGxldCBpeCA9IDA7XG4gICAgICBsZXQgaXogPSAwO1xuICAgICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleVcnKSB8fCB0aGlzLmtleXMuaGFzKCdBcnJvd1VwJykpIGl6IC09IDE7XG4gICAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5UycpIHx8IHRoaXMua2V5cy5oYXMoJ0Fycm93RG93bicpKSBpeiArPSAxO1xuICAgICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleUEnKSB8fCB0aGlzLmtleXMuaGFzKCdBcnJvd0xlZnQnKSkgaXggLT0gMTtcbiAgICAgIGlmICh0aGlzLmtleXMuaGFzKCdLZXlEJykgfHwgdGhpcy5rZXlzLmhhcygnQXJyb3dSaWdodCcpKSBpeCArPSAxO1xuICAgICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleVEnKSkgdGhpcy53b3JsZC5jYW1ZYXcgKz0gMS45ICogZHQ7XG5cbiAgICAgIGNvbnN0IHBhZHMgPSBuYXZpZ2F0b3IuZ2V0R2FtZXBhZHM/LigpIHx8IFtdO1xuICAgICAgZm9yIChjb25zdCBwYWQgb2YgcGFkcykge1xuICAgICAgICBpZiAoIXBhZCkgY29udGludWU7XG4gICAgICAgIGlmIChNYXRoLmFicyhwYWQuYXhlc1swXSB8fCAwKSA+IDAuMTgpIGl4ICs9IHBhZC5heGVzWzBdO1xuICAgICAgICBpZiAoTWF0aC5hYnMocGFkLmF4ZXNbMV0gfHwgMCkgPiAwLjE4KSBpeiArPSBwYWQuYXhlc1sxXTtcbiAgICAgICAgaWYgKE1hdGguYWJzKHBhZC5heGVzWzJdIHx8IDApID4gMC4yKSB0aGlzLndvcmxkLmNhbVlhdyAtPSBwYWQuYXhlc1syXSAqIDIuMiAqIGR0O1xuICAgICAgICBpZiAocGFkLmJ1dHRvbnNbMF0/LnByZXNzZWQgJiYgdGhpcy53b3JsZC5pc0dyb3VuZGVkKSB7XG4gICAgICAgICAgY29uc3QgYm9vc3QgPSB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgPyBNT1VOVF9NQVBbdGhpcy53b3JsZC5hY3RpdmVNb3VudElkXS5qdW1wQm9vc3QgOiAwO1xuICAgICAgICAgIHRoaXMud29ybGQucGxheWVyVmVsWSA9IDcuOCArIGJvb3N0O1xuICAgICAgICAgIHRoaXMud29ybGQuaXNHcm91bmRlZCA9IGZhbHNlO1xuICAgICAgICAgIHRoaXMucGxheVNmeCgnanVtcCcpO1xuICAgICAgICB9XG4gICAgICAgIGlmIChwYWQuYnV0dG9uc1syXT8ucHJlc3NlZCkgdGhpcy50cmlnZ2VySW50ZXJhY3QoKTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgbGVuID0gTWF0aC5oeXBvdChpeCwgaXopO1xuICAgICAgaWYgKGxlbiA+IDAuMDUpIHtcbiAgICAgICAgY29uc3QgbnggPSBpeCAvIE1hdGgubWF4KDEsIGxlbik7XG4gICAgICAgIGNvbnN0IG56ID0gaXogLyBNYXRoLm1heCgxLCBsZW4pO1xuICAgICAgICBjb25zdCBtb3VudE11bHQgPSB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgPyBNT1VOVF9NQVBbdGhpcy53b3JsZC5hY3RpdmVNb3VudElkXS5zcGVlZE11bHRpcGxpZXIgOiAxLjA7XG4gICAgICAgIGNvbnN0IHNwZWVkID0gNy42ICogbW91bnRNdWx0O1xuICAgICAgICBjb25zdCBzaW5ZID0gTWF0aC5zaW4odGhpcy53b3JsZC5jYW1ZYXcpO1xuICAgICAgICBjb25zdCBjb3NZID0gTWF0aC5jb3ModGhpcy53b3JsZC5jYW1ZYXcpO1xuICAgICAgICBjb25zdCB3eCA9IG54ICogY29zWSArIG56ICogc2luWTtcbiAgICAgICAgY29uc3Qgd3ogPSAtbnggKiBzaW5ZICsgbnogKiBjb3NZO1xuXG4gICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnggKz0gd3ggKiBzcGVlZCAqIGR0O1xuICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy56ICs9IHd6ICogc3BlZWQgKiBkdDtcbiAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJZYXcgPSBNYXRoLmF0YW4yKHd4LCB3eik7XG4gICAgICAgIG1vdmVTcGVlZCA9IHNwZWVkO1xuICAgICAgfVxuXG4gICAgICBpZiAoIXRoaXMud29ybGQuaXNHcm91bmRlZCB8fCB0aGlzLndvcmxkLnBsYXllclZlbFkgIT09IDApIHtcbiAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJWZWxZIC09IDIwICogZHQ7XG4gICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnkgKz0gdGhpcy53b3JsZC5wbGF5ZXJWZWxZICogZHQ7XG4gICAgICAgIGlmICh0aGlzLndvcmxkLnBsYXllclBvcy55IDw9IDApIHtcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy55ID0gMDtcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclZlbFkgPSAwO1xuICAgICAgICAgIHRoaXMud29ybGQuaXNHcm91bmRlZCA9IHRydWU7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgY29uc3QgckRpc3QgPSBNYXRoLmh5cG90KHRoaXMud29ybGQucGxheWVyUG9zLngsIHRoaXMud29ybGQucGxheWVyUG9zLnopO1xuICAgICAgaWYgKHJEaXN0ID4gMzMpIHtcbiAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJQb3MueCA9ICh0aGlzLndvcmxkLnBsYXllclBvcy54IC8gckRpc3QpICogMzM7XG4gICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnogPSAodGhpcy53b3JsZC5wbGF5ZXJQb3MueiAvIHJEaXN0KSAqIDMzO1xuICAgICAgfVxuXG4gICAgICBmb3IgKGNvbnN0IGNvbCBvZiB0aGlzLndvcmxkLmNvbGxpZGVycykge1xuICAgICAgICBjb25zdCBkeCA9IHRoaXMud29ybGQucGxheWVyUG9zLnggLSBjb2wueDtcbiAgICAgICAgY29uc3QgZHogPSB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gY29sLno7XG4gICAgICAgIGNvbnN0IGQgPSBNYXRoLmh5cG90KGR4LCBkeik7XG4gICAgICAgIGNvbnN0IG1pbkQgPSBjb2wuciArIDAuNTU7XG4gICAgICAgIGlmIChkIDwgbWluRCAmJiBkID4gMWUtNCkge1xuICAgICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnggPSBjb2wueCArIChkeCAvIGQpICogbWluRDtcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy56ID0gY29sLnogKyAoZHogLyBkKSAqIG1pbkQ7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgdGhpcy53b3JsZC5wbGF5ZXJSb290LnBvc2l0aW9uLmNvcHkodGhpcy53b3JsZC5wbGF5ZXJQb3MpO1xuICAgICAgdGhpcy53b3JsZC5wbGF5ZXJSb290LnJvdGF0aW9uLnkgPSB0aGlzLndvcmxkLnBsYXllcllhdztcblxuICAgICAgbGV0IGJlc3Q6IE5lYXJlc3RJbnRlcmFjdGFibGUgfCBudWxsID0gbnVsbDtcbiAgICAgIGNvbnN0IGNvbnNpZGVyID0gKGNhbmQ6IE5lYXJlc3RJbnRlcmFjdGFibGUpID0+IHtcbiAgICAgICAgaWYgKCFiZXN0IHx8IGNhbmQuZGlzdCA8IGJlc3QuZGlzdCkgYmVzdCA9IGNhbmQ7XG4gICAgICB9O1xuXG4gICAgICBmb3IgKGNvbnN0IHNoIG9mIHRoaXMud29ybGQuc2hhcmRzKSB7XG4gICAgICAgIGlmIChzaC5jb2xsZWN0ZWQpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBkID0gTWF0aC5oeXBvdCh0aGlzLndvcmxkLnBsYXllclBvcy54IC0gc2gucm9vdC5wb3NpdGlvbi54LCB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gc2gucm9vdC5wb3NpdGlvbi56KTtcbiAgICAgICAgaWYgKGQgPCAxLjgpIHtcbiAgICAgICAgICB0aGlzLmNvbGxlY3RTaGFyZChzaC5pZCk7XG4gICAgICAgIH0gZWxzZSBpZiAoZCA8IDMuNikge1xuICAgICAgICAgIGNvbnNpZGVyKHsgdHlwZTogJ3NoYXJkJywgaWQ6IHNoLmlkLCBsYWJlbDogJ0NvbGxlY3QgQXN0cmFsIFNoYXJkJywgZGlzdDogZCB9KTtcbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy53b3JsZC5wb3J0YWxzKSB7XG4gICAgICAgIGNvbnN0IGQgPSBNYXRoLmh5cG90KHRoaXMud29ybGQucGxheWVyUG9zLnggLSBwLmRlZi54LCB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gcC5kZWYueik7XG4gICAgICAgIGlmIChkIDwgMy44KSB7XG4gICAgICAgICAgY29uc2lkZXIoeyB0eXBlOiAncG9ydGFsJywgaWQ6IHAuZGVmLmlkLCBsYWJlbDogcC5kZWYubGFiZWwsIGRpc3Q6IGQgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgZm9yIChjb25zdCBucGMgb2YgdGhpcy53b3JsZC5ucGNzKSB7XG4gICAgICAgIGNvbnN0IGQgPSBNYXRoLmh5cG90KHRoaXMud29ybGQucGxheWVyUG9zLnggLSBucGMuZGVmLngsIHRoaXMud29ybGQucGxheWVyUG9zLnogLSBucGMuZGVmLnopO1xuICAgICAgICBpZiAoZCA8IDMuOCkge1xuICAgICAgICAgIGNvbnN0IGxibCA9IG5wYy5kZWYuaXNQZXRNYXN0ZXJcbiAgICAgICAgICAgID8gJ0VudGVyIFBldCBUcmFpbmluZyBQYXZpbGlvbidcbiAgICAgICAgICAgIDogYFNwZWFrIHRvICR7bnBjLmRlZi5uYW1lfWA7XG4gICAgICAgICAgY29uc2lkZXIoeyB0eXBlOiAnbnBjJywgaWQ6IG5wYy5kZWYuaWQsIGxhYmVsOiBsYmwsIGRpc3Q6IGQgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gQ2hlY2sgRmluYWwgNC1SZWFsbSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24gQm9zcyBBbHRhciBpbiBPYnNpZGlhbiBTcGlyZVxuICAgICAgaWYgKHRoaXMud29ybGQuZmluYWxCb3NzQWx0YXJQb3MpIHtcbiAgICAgICAgY29uc3QgZCA9IE1hdGguaHlwb3QoXG4gICAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJQb3MueCAtIHRoaXMud29ybGQuZmluYWxCb3NzQWx0YXJQb3MueCxcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gdGhpcy53b3JsZC5maW5hbEJvc3NBbHRhclBvcy56XG4gICAgICAgICk7XG4gICAgICAgIGlmIChkIDwgNS4yKSB7XG4gICAgICAgICAgY29uc2lkZXIoe1xuICAgICAgICAgICAgdHlwZTogJ2ZpbmFsX2Jvc3MnLFxuICAgICAgICAgICAgaWQ6ICdmaW5hbF9zb3ZlcmVpZ25fYm9zcycsXG4gICAgICAgICAgICBsYWJlbDogJ0NoYWxsZW5nZSBHcmFuZCBBcmNobWFnZSBaZXBoeXJvcyAmIE1pbmlvbnMgKEx2LiAxMCBCb3NzKScsXG4gICAgICAgICAgICBkaXN0OiBkLFxuICAgICAgICAgIH0pO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIC8vIENoZWNrIFNjYWxpbmcgUml2YWwgQm9zc1xuICAgICAgaWYgKHRoaXMud29ybGQuc2NhbGluZ0Jvc3MpIHtcbiAgICAgICAgY29uc3Qgc2IgPSB0aGlzLndvcmxkLnNjYWxpbmdCb3NzO1xuICAgICAgICBjb25zdCBkID0gTWF0aC5oeXBvdCh0aGlzLndvcmxkLnBsYXllclBvcy54IC0gc2Iucm9vdC5wb3NpdGlvbi54LCB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gc2Iucm9vdC5wb3NpdGlvbi56KTtcbiAgICAgICAgaWYgKGQgPCAyLjIgJiYgdGhpcy5wb3N0QmF0dGxlSW1tdW5pdHkgPD0gMCkge1xuICAgICAgICAgIHRoaXMuc3RhcnRCYXR0bGUoJ3NjYWxpbmdfcml2YWxfYm9zcycsIHNiLmlkKTtcbiAgICAgICAgfSBlbHNlIGlmIChkIDwgNS4yKSB7XG4gICAgICAgICAgY29uc2lkZXIoe1xuICAgICAgICAgICAgdHlwZTogJ3NjYWxpbmdfYm9zcycsXG4gICAgICAgICAgICBpZDogc2IuaWQsXG4gICAgICAgICAgICBsYWJlbDogYER1ZWwgUml2YWwgTWFnaXN0ZXIgVmV4IChMdi4ke3NiLmxldmVsfSBTY2FsaW5nIEJvc3MpYCxcbiAgICAgICAgICAgIGRpc3Q6IGQsXG4gICAgICAgICAgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gUm9hbWluZyBlbmVtaWVzOiBhbWJ1c2ggb24gY29udGFjdCBpbnNpZGUgYWdncm8gcmluZ1xuICAgICAgZm9yIChjb25zdCBlbiBvZiB0aGlzLndvcmxkLmVuZW1pZXMpIHtcbiAgICAgICAgaWYgKGVuLmRlZmVhdGVkKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgZCA9IE1hdGguaHlwb3QodGhpcy53b3JsZC5wbGF5ZXJQb3MueCAtIGVuLnJvb3QucG9zaXRpb24ueCwgdGhpcy53b3JsZC5wbGF5ZXJQb3MueiAtIGVuLnJvb3QucG9zaXRpb24ueik7XG4gICAgICAgIGlmIChkIDwgMi4wNSAmJiB0aGlzLnBvc3RCYXR0bGVJbW11bml0eSA8PSAwKSB7XG4gICAgICAgICAgdGhpcy5zdGFydEJhdHRsZShlbi50ZW1wbGF0ZUlkLCBlbi5pZCk7XG4gICAgICAgICAgYnJlYWs7XG4gICAgICAgIH0gZWxzZSBpZiAoZCA8IDQuNSkge1xuICAgICAgICAgIGNvbnN0IHRwbCA9IEVORU1ZX1RFTVBMQVRFU1tlbi50ZW1wbGF0ZUlkXTtcbiAgICAgICAgICBjb25zaWRlcih7IHR5cGU6ICdlbmVteScsIGlkOiBlbi5pZCwgbGFiZWw6IGBEdWVsICR7dHBsPy5uYW1lIHx8ICdNb25zdGVyJ31gLCBkaXN0OiBkIH0pO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIHRoaXMubmVhcmVzdEludGVyYWN0ID0gYmVzdDtcbiAgICAgIHRoaXMudWkuc2V0SW50ZXJhY3RQcm9tcHQoYmVzdCA/IChiZXN0IGFzIE5lYXJlc3RJbnRlcmFjdGFibGUpLmxhYmVsIDogbnVsbCk7XG4gICAgfVxuXG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAnYmF0dGxlJykge1xuICAgICAgdGhpcy5iYXR0bGUudXBkYXRlKGR0KTtcbiAgICB9XG5cbiAgICBjb25zdCBtYXJrZXJTdGF0ZXMgPSB0aGlzLm1hcmtlclN0YXRlcztcbiAgICBmb3IgKGNvbnN0IG5wYyBvZiB0aGlzLndvcmxkLm5wY3MpIHtcbiAgICAgIGxldCBzdGF0ZTogJ2F2YWlsYWJsZScgfCAnY29tcGxldGVkJyB8ICdub25lJyA9ICdub25lJztcbiAgICAgIGZvciAoY29uc3QgcUlkIG9mIG5wYy5kZWYucXVlc3RJZHMpIHtcbiAgICAgICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txSWRdO1xuICAgICAgICBpZiAocXA/LnN0YXR1cyA9PT0gJ2NvbXBsZXRlZCcpIHtcbiAgICAgICAgICBzdGF0ZSA9ICdjb21wbGV0ZWQnO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChxcD8uc3RhdHVzID09PSAnYXZhaWxhYmxlJykge1xuICAgICAgICAgIHN0YXRlID0gJ2F2YWlsYWJsZSc7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIG1hcmtlclN0YXRlc1tucGMuZGVmLmlkXSA9IHN0YXRlO1xuICAgIH1cblxuICAgIGNvbnN0IGhhZFNjYWxpbmdCb3NzID0gQm9vbGVhbih0aGlzLndvcmxkLnNjYWxpbmdCb3NzKTtcbiAgICB0aGlzLndvcmxkLnVwZGF0ZShkdCwgdGhpcy5zY3JlZW4sIG1vdmVTcGVlZCwgbWFya2VyU3RhdGVzKTtcbiAgICBpZiAoaGFkU2NhbGluZ0Jvc3MgJiYgIXRoaXMud29ybGQuc2NhbGluZ0Jvc3MgJiYgdGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJykge1xuICAgICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihudWxsKTtcbiAgICB9XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgbG9vcCh0aW1lOiBudW1iZXIpOiB2b2lkIHtcbiAgICByZXF1ZXN0QW5pbWF0aW9uRnJhbWUodGhpcy5ib3VuZExvb3ApO1xuICAgIGlmICh0aGlzLnBhdXNlZCB8fCB0aGlzLmNvbnRleHRMb3N0IHx8IHRoaXMud29ybGQuaXNDb250ZXh0TG9zdCgpKSByZXR1cm47XG4gICAgdGhpcy50aW1lci51cGRhdGUodGltZSk7XG4gICAgY29uc3QgZHQgPSBNYXRoLm1pbih0aGlzLnRpbWVyLmdldERlbHRhKCksIDAuMDUpO1xuICAgIHRoaXMuc3RlcFNpbXVsYXRpb24oZHQpO1xuICAgIHRyeSB7XG4gICAgICB0aGlzLndvcmxkLnJlbmRlcigpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gVHJhbnNpZW50IFdlYkdMIGVycm9yIGR1cmluZyBjb250ZXh0IGxvc3MgXHUyMDE0IHdhaXQgZm9yIHdlYmdsY29udGV4dHJlc3RvcmVkXG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBidWlsZFNhdmVTbmFwc2hvdCgpOiBTYXZlRGF0YSB7XG4gICAgcmV0dXJuIHtcbiAgICAgIHNjaGVtYVZlcnNpb246IDEsXG4gICAgICBjdXN0b21pemF0aW9uOiB7IC4uLnRoaXMuY3VzdG9taXphdGlvbiB9LFxuICAgICAgcHJvZ3Jlc3Npb246IHN0cnVjdHVyZWRDbG9uZSh0aGlzLnByb2dyZXNzaW9uKSxcbiAgICAgIHJlYWxtOiB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSxcbiAgICAgIHBsYXllclBvczoge1xuICAgICAgICB4OiBNYXRoLnJvdW5kKHRoaXMud29ybGQucGxheWVyUG9zLnggKiAxMDApIC8gMTAwLFxuICAgICAgICB5OiAwLFxuICAgICAgICB6OiBNYXRoLnJvdW5kKHRoaXMud29ybGQucGxheWVyUG9zLnogKiAxMDApIC8gMTAwLFxuICAgICAgfSxcbiAgICB9O1xuICB9XG5cbiAgcHJpdmF0ZSBzYXZlUHJvZ3Jlc3MoKTogdm9pZCB7XG4gICAgc2F2ZVN0YXRlKFNBVkVfS0VZLCB0aGlzLmJ1aWxkU2F2ZVNuYXBzaG90KCkpLmNhdGNoKCgpID0+IHt9KTtcbiAgfVxuXG4gIHByaXZhdGUgc3luY1dpbmRvd1N0YXRlKCk6IHZvaWQge1xuICAgIGlmICghd2luZG93LmdhbWUpIHJldHVybjtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyh0aGlzLnByb2dyZXNzaW9uKTtcbiAgICBsZXQgYWN0aXZlUXVlc3RzID0gMDtcbiAgICBjb25zdCBxdWVzdHMgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0cztcbiAgICBmb3IgKGNvbnN0IGtleSBpbiBxdWVzdHMpIHtcbiAgICAgIGNvbnN0IHN0ID0gcXVlc3RzW2tleV0uc3RhdHVzO1xuICAgICAgaWYgKHN0ID09PSAnYWN0aXZlJyB8fCBzdCA9PT0gJ2NvbXBsZXRlZCcpIGFjdGl2ZVF1ZXN0cysrO1xuICAgIH1cbiAgICBjb25zdCB0b3RhbFNuYWNrcyA9XG4gICAgICAodGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3Muc3Rhcl9iZXJyeSB8fCAwKSArXG4gICAgICAodGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3MuZW1iZXJfYmlzY3VpdCB8fCAwKSArXG4gICAgICAodGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3MuYWV0aGVyX3RhcnQgfHwgMCk7XG5cbiAgICBjb25zdCBzID0gd2luZG93LmdhbWUuc3RhdGU7XG4gICAgcy5zY3JlZW4gPSB0aGlzLnNjcmVlbjtcbiAgICBzLnNjb3JlID0gdGhpcy5wcm9ncmVzc2lvbi5zY29yZTtcbiAgICBzLmxpdmVzID0gTWF0aC5tYXgoMSwgdGhpcy5wcm9ncmVzc2lvbi5sZXZlbCk7XG4gICAgcy5yZWFsbSA9IHRoaXMud29ybGQuY3VycmVudFJlYWxtO1xuICAgIHMuc2Nob29sID0gdGhpcy5jdXN0b21pemF0aW9uLnNjaG9vbDtcbiAgICBzLmxldmVsID0gdGhpcy5wcm9ncmVzc2lvbi5sZXZlbDtcbiAgICBzLmhwID0gdGhpcy5iYXR0bGUuc3RhdGUgPyB0aGlzLmJhdHRsZS5zdGF0ZS5wbGF5ZXIuaHAgOiB0aGlzLnByb2dyZXNzaW9uLmhwO1xuICAgIHMubWF4SHAgPSBzdGF0cy5tYXhIcDtcbiAgICBzLmluQmF0dGxlID0gdGhpcy5zY3JlZW4gPT09ICdiYXR0bGUnO1xuICAgIHMucGxheWVyLnggPSBNYXRoLnJvdW5kKHRoaXMud29ybGQucGxheWVyUG9zLnggKiAxMDApIC8gMTAwO1xuICAgIHMucGxheWVyLnkgPSBNYXRoLnJvdW5kKHRoaXMud29ybGQucGxheWVyUG9zLnkgKiAxMDApIC8gMTAwO1xuICAgIHMucGxheWVyLnogPSBNYXRoLnJvdW5kKHRoaXMud29ybGQucGxheWVyUG9zLnogKiAxMDApIC8gMTAwO1xuICAgIHMucXVlc3RzQWN0aXZlID0gYWN0aXZlUXVlc3RzO1xuICAgIHMudHJhY2tlZFF1ZXN0SWQgPSB0aGlzLnByb2dyZXNzaW9uLnRyYWNrZWRRdWVzdElkO1xuICAgIHMubW91bnRlZCA9IHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCAhPT0gbnVsbDtcbiAgICBzLm1vdW50SWQgPSB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQ7XG4gICAgcy51bmxvY2tlZENhcmRzID0gdGhpcy5wcm9ncmVzc2lvbi51bmxvY2tlZENhcmRJZHMubGVuZ3RoO1xuICAgIHMudG90YWxDYXJkcyA9IFNQRUxMX0NBUkRTLmxlbmd0aDtcbiAgICBzLnBldExldmVsID0gdGhpcy5wcm9ncmVzc2lvbi5wZXQubGV2ZWw7XG4gICAgcy5wZXRTbmFja3NUb3RhbCA9IHRvdGFsU25hY2tzO1xuICAgIHMuc2NhbGluZ0Jvc3NBY3RpdmUgPSBCb29sZWFuKHRoaXMud29ybGQuc2NhbGluZ0Jvc3MpO1xuICAgIHMuZmluYWxCb3NzRGVmZWF0ZWQgPSB0aGlzLnByb2dyZXNzaW9uLmZpbmFsQm9zc0RlZmVhdGVkO1xuICB9XG5cbiAgcHJpdmF0ZSByZWdpc3RlcldpbmRvd0hhbmRsZSgpOiB2b2lkIHtcbiAgICB3aW5kb3cuZ2FtZSA9IHtcbiAgICAgIHN0YXRlOiB7XG4gICAgICAgIHNjcmVlbjogJ3RpdGxlJyxcbiAgICAgICAgc2NvcmU6IDAsXG4gICAgICAgIGxpdmVzOiAxLFxuICAgICAgICByZWFsbTogJ3N1bmxpdF9jb3VydHlhcmQnLFxuICAgICAgICBzY2hvb2w6IHRoaXMuY3VzdG9taXphdGlvbi5zY2hvb2wsXG4gICAgICAgIGxldmVsOiAxLFxuICAgICAgICBocDogMTUwLFxuICAgICAgICBtYXhIcDogMTUwLFxuICAgICAgICBpbkJhdHRsZTogZmFsc2UsXG4gICAgICAgIHBsYXllcjogeyB4OiAwLCB5OiAwLCB6OiAxMiB9LFxuICAgICAgICBxdWVzdHNBY3RpdmU6IDEsXG4gICAgICAgIHRyYWNrZWRRdWVzdElkOiAncV9hY2FkZW15X3RyaWFsJyxcbiAgICAgICAgbW91bnRlZDogZmFsc2UsXG4gICAgICAgIG1vdW50SWQ6IG51bGwsXG4gICAgICAgIHVubG9ja2VkQ2FyZHM6IDEyLFxuICAgICAgICB0b3RhbENhcmRzOiBTUEVMTF9DQVJEUy5sZW5ndGgsXG4gICAgICAgIHBldExldmVsOiAxLFxuICAgICAgICBwZXRTbmFja3NUb3RhbDogMSxcbiAgICAgICAgc2NhbGluZ0Jvc3NBY3RpdmU6IGZhbHNlLFxuICAgICAgICBmaW5hbEJvc3NEZWZlYXRlZDogZmFsc2UsXG4gICAgICB9LFxuICAgICAgc2ltOiAoc2Vjb25kczogbnVtYmVyKSA9PiB7XG4gICAgICAgIGNvbnN0IHN0ZXBzID0gTWF0aC5tYXgoMSwgTWF0aC5yb3VuZChzZWNvbmRzICogNjApKTtcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzdGVwczsgaSsrKSB7XG4gICAgICAgICAgdGhpcy5zdGVwU2ltdWxhdGlvbigxIC8gNjApO1xuICAgICAgICB9XG4gICAgICB9LFxuICAgICAgcGF1c2U6ICgpID0+IHtcbiAgICAgICAgdGhpcy5wYXVzZWQgPSB0cnVlO1xuICAgICAgfSxcbiAgICAgIHJlc3VtZTogKCkgPT4ge1xuICAgICAgICB0aGlzLnBhdXNlZCA9IGZhbHNlO1xuICAgICAgICB0aGlzLnRpbWVyLnJlc2V0KCk7XG4gICAgICB9LFxuICAgICAgdHJhdmVsVG86IChyZWFsbTogUmVhbG1JZCkgPT4ge1xuICAgICAgICBpZiAoUkVBTE1fQ09ORklHU1tyZWFsbV0pIHRoaXMudHJhdmVsVG9SZWFsbShyZWFsbSk7XG4gICAgICB9LFxuICAgICAgc2V0U2Nob29sOiAoc2Nob29sOiBTY2hvb2xJZCkgPT4ge1xuICAgICAgICBpZiAoU0NIT09MX0lORk9bc2Nob29sXSkge1xuICAgICAgICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3RpdGxlJykge1xuICAgICAgICAgICAgdGhpcy5jdXN0b21pemF0aW9uLnNjaG9vbCA9IHNjaG9vbDtcbiAgICAgICAgICAgIHRoaXMudWkuc3luY1NlbGVjdGVkU2Nob29sKHNjaG9vbCk7XG4gICAgICAgICAgICB0aGlzLndvcmxkLmFwcGx5V2l6YXJkQ3VzdG9taXphdGlvbih0aGlzLmN1c3RvbWl6YXRpb24sIHVuZGVmaW5lZCwgdHJ1ZSk7XG4gICAgICAgICAgICB0aGlzLnN5bmNXaW5kb3dTdGF0ZSgpO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICB0aGlzLmNoYW5nZUFjdGl2ZVNjaG9vbChzY2hvb2wpO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfSxcbiAgICAgIHN0YXJ0UXVpY2tCYXR0bGU6ICgpID0+IHtcbiAgICAgICAgY29uc3QgZmlyc3RFbmVteSA9IHRoaXMud29ybGQuZW5lbWllcy5maW5kKChlKSA9PiAhZS5kZWZlYXRlZCk7XG4gICAgICAgIGlmIChmaXJzdEVuZW15KSB0aGlzLnN0YXJ0QmF0dGxlKGZpcnN0RW5lbXkudGVtcGxhdGVJZCwgZmlyc3RFbmVteS5pZCk7XG4gICAgICAgIGVsc2UgdGhpcy5zdGFydEJhdHRsZSgnY291cnR5YXJkX2dvbGVtJywgJ3F1aWNrX2R1ZWwnKTtcbiAgICAgIH0sXG4gICAgICB0b2dnbGVNb3VudDogKCkgPT4ge1xuICAgICAgICB0aGlzLnRvZ2dsZU1vdW50KCk7XG4gICAgICB9LFxuICAgICAgb3BlblF1ZXN0TG9nOiAoKSA9PiB7XG4gICAgICAgIHRoaXMub3BlbkdyaW1vaXJlKCdxdWVzdHMnKTtcbiAgICAgIH0sXG4gICAgICBvcGVuUGV0UGF2aWxpb246ICgpID0+IHtcbiAgICAgICAgdGhpcy5vcGVuUGV0UGF2aWxpb24oKTtcbiAgICAgIH0sXG4gICAgICBvcGVuRGVja0J1aWxkZXI6ICgpID0+IHtcbiAgICAgICAgdGhpcy5vcGVuR3JpbW9pcmUoJ2RlY2snKTtcbiAgICAgIH0sXG4gICAgICBzcGF3blNjYWxpbmdCb3NzOiAoKSA9PiB7XG4gICAgICAgIHRoaXMuc3Bhd25TY2FsaW5nQm9zc0luUmVhbG0oKTtcbiAgICAgIH0sXG4gICAgICBzdGFydEZpbmFsQm9zc0JhdHRsZTogKCkgPT4ge1xuICAgICAgICB0aGlzLnN0YXJ0QmF0dGxlKCdjYXRhY2x5c21fc292ZXJlaWduJywgJ2ZpbmFsX3NvdmVyZWlnbl9ib3NzJyk7XG4gICAgICB9LFxuICAgIH07XG4gIH1cbn1cblxubmV3IFNwZWxsd2VhdmVyR2FtZSgpO1xuIiwgIi8qKlxuICogQGZpbGVvdmVydmlldyBQbGF0Zm9ybSBzdG9yYWdlLCBhdXRvLXNhdmUsIGFuZCB0b3VjaC1nYW1lcGFkIGhlbHBlcnMgZm9yXG4gKiBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBXcmFwcyBgd2luZG93LnBpbGxvd2ZvcnQ/LnN0b3JhZ2VgICh3aXRoIGEgc2FmZSBgbG9jYWxTdG9yYWdlYCBmYWxsYmFjayBmb3JcbiAqIGxvY2FsIHBsYXl0ZXN0cyBhbmQgc3RhbmRhbG9uZSBwcmV2aWV3cykgYW5kIGB3aW5kb3cucGlsbG93Zm9ydD8uZ2FtZXBhZGBcbiAqIHNvIGdhbWVzIGRvIG5vdCBuZWVkIHRvIHJlLWltcGxlbWVudCBwZXJzaXN0ZW5jZSBwbHVtYmluZyBvciByZWFkIFNESyBgLmQudHNgXG4gKiBmaWxlcyBvbiBldmVyeSBidWlsZC5cbiAqL1xuXG4vKiogQSB0b3VjaC1nYW1lcGFkIGJ1dHRvbiBzcGVjIG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgdHlwZSBHYW1lcGFkQnV0dG9uID0gdHJ1ZSB8IHN0cmluZyB8IHtsYWJlbDogc3RyaW5nOyBrZXk6IHN0cmluZ307XG5cbi8qKiBUb3VjaC1nYW1lcGFkIGNvbnRyb2wgbGF5b3V0IG1hdGNoaW5nIGBwaWxsb3dmb3J0L2dhbWVwYWQuZC50c2AuICovXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVwYWRDb250cm9scyB7XG4gIGRwYWQ/OiB0cnVlIHwgJ2Fycm93cycgfCAnd2FzZCc7XG4gIGE/OiBHYW1lcGFkQnV0dG9uO1xuICBiPzogR2FtZXBhZEJ1dHRvbjtcbiAgeD86IEdhbWVwYWRCdXR0b247XG4gIHk/OiBHYW1lcGFkQnV0dG9uO1xuICBsb29rPzogKGR4OiBudW1iZXIsIGR5OiBudW1iZXIpID0+IHZvaWQ7XG4gIHpvb20/OiB0cnVlO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcmVnaXN0ZXJBdXRvU2F2ZSgpLCBtYXRjaGluZyBgcGlsbG93Zm9ydC9zdG9yYWdlLmQudHNgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdXRvU2F2ZU9wdGlvbnMge1xuICAvKiogUGVyaW9kaWMgc2F2ZSBpbnRlcnZhbCBpbiBtcyAoZGVmYXVsdCAxMDAwMCwgbWluIDEwMDA7IDAgZGlzYWJsZXMpLiAqL1xuICBpbnRlcnZhbE1zPzogbnVtYmVyO1xuICAvKiogV2hlbiBzZXQsIHBlcnNpc3RzIHRoZSBjYWxsYmFjaydzIHJldHVybiB2YWx1ZSB1bmRlciB0aGlzIHNpbmdsZSBrZXkuICovXG4gIGtleT86IHN0cmluZztcbn1cblxuLyoqIENhbGxiYWNrIHBhc3NlZCB0byByZWdpc3RlckF1dG9TYXZlKCkuICovXG5leHBvcnQgdHlwZSBBdXRvU2F2ZUNhbGxiYWNrID0gKFxuICByZWFzb246IHN0cmluZyxcbikgPT5cbiAgfCBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICB8IHVua25vd25cbiAgfCB2b2lkXG4gIHwgUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IHVua25vd24gfCB2b2lkPjtcblxuaW50ZXJmYWNlIFBpbGxvd2ZvcnRTdG9yYWdlIHtcbiAgZ2V0PFQgPSB1bmtub3duPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlPzogVCk6IFByb21pc2U8VCB8IG51bGw+O1xuICBzZXQ8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPjtcbiAgZGVsZXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPjtcbiAgb25BdXRvU2F2ZShjYWxsYmFjazogQXV0b1NhdmVDYWxsYmFjaywgb3B0aW9ucz86IEF1dG9TYXZlT3B0aW9ucyk6ICgpID0+IHZvaWQ7XG59XG5cbmludGVyZmFjZSBQaWxsb3dmb3J0R2xvYmFsIHtcbiAgc3RvcmFnZT86IFBpbGxvd2ZvcnRTdG9yYWdlO1xuICBnYW1lcGFkPzoge1xuICAgIHNldENvbnRyb2xzKGNvbnRyb2xzOiBHYW1lcGFkQ29udHJvbHMgfCBudWxsKTogdm9pZDtcbiAgfTtcbn1cblxuLyoqXG4gKiBNYXggdGltZSAobXMpIHRvIHdhaXQgZm9yIHRoZSBwYXJlbnQtZnJhbWUgc3RvcmFnZSBicmlkZ2UgYmVmb3JlIGZhbGxpbmcgYmFja1xuICogdG8gYGxvY2FsU3RvcmFnZWAuIFByZXZlbnRzIDE1cyBmcmVlemVzIHdoZW4gYSBnYW1lIGlzIGVtYmVkZGVkIGluIGFuIGlmcmFtZVxuICogd2l0aG91dCBQaWxsb3dmb3J0J3Mgc3RvcmFnZSBob3N0IChlLmcuIFppcGxpbmUgU3hTIG9yIENyb3dkUGl4KS5cbiAqL1xuY29uc3QgSE9TVF9TVE9SQUdFX1RJTUVPVVRfTVMgPSAyMDAwO1xuXG4vKiogU3RvcmFnZSBpbnN0YW5jZXMgdGhhdCB0aW1lZCBvdXQgd2l0aCBubyBob3N0IHJlc3BvbmRlciAoY2lyY3VpdCBicmVha2VyKS4gKi9cbmNvbnN0IHRpbWVkT3V0U3RvcmFnZXMgPSBuZXcgV2Vha1NldDxQaWxsb3dmb3J0U3RvcmFnZT4oKTtcblxuZnVuY3Rpb24gZ2V0UGlsbG93Zm9ydCgpOiBQaWxsb3dmb3J0R2xvYmFsIHwgdW5kZWZpbmVkIHtcbiAgcmV0dXJuIChnbG9iYWxUaGlzIGFzIHtwaWxsb3dmb3J0PzogUGlsbG93Zm9ydEdsb2JhbH0pLnBpbGxvd2ZvcnQ7XG59XG5cbmZ1bmN0aW9uIGNhbGxIb3N0U3RvcmFnZTxUPihcbiAgc3RvcmFnZTogUGlsbG93Zm9ydFN0b3JhZ2UsXG4gIGZuOiAoKSA9PiBQcm9taXNlPFQ+LFxuKTogUHJvbWlzZTxUPiB7XG4gIGlmICh0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgIHJldHVybiBQcm9taXNlLnJlamVjdChuZXcgRXJyb3IoJ0hvc3Qgc3RvcmFnZSB0aW1lZCBvdXQnKSk7XG4gIH1cbiAgcmV0dXJuIG5ldyBQcm9taXNlPFQ+KChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlO1xuICAgIGNvbnN0IHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuO1xuICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICB0aW1lZE91dFN0b3JhZ2VzLmFkZChzdG9yYWdlKTtcbiAgICAgIGNvbnNvbGUud2FybihcbiAgICAgICAgJ1t3ZWIta2l0XSBob3N0IHN0b3JhZ2UgdGltZWQgb3V0OyBmYWxsaW5nIGJhY2sgdG8gbG9jYWxTdG9yYWdlIGZvciB0aGlzIHNlc3Npb24uJyxcbiAgICAgICk7XG4gICAgICByZWplY3QobmV3IEVycm9yKCdIb3N0IHN0b3JhZ2UgdGltZWQgb3V0JykpO1xuICAgIH0sIEhPU1RfU1RPUkFHRV9USU1FT1VUX01TKTtcblxuICAgIFByb21pc2UucmVzb2x2ZSgpXG4gICAgICAudGhlbihmbilcbiAgICAgIC50aGVuKFxuICAgICAgICAodmFsdWUpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZXNvbHZlKHZhbHVlKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICAgIChlcnIpID0+IHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgICAgICAgIGlmICghc2V0dGxlZCkge1xuICAgICAgICAgICAgc2V0dGxlZCA9IHRydWU7XG4gICAgICAgICAgICByZWplY3QoZXJyKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0sXG4gICAgICApO1xuICB9KTtcbn1cblxuZnVuY3Rpb24gcmVhZExvY2FsU3RvcmFnZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogVCB7XG4gIHRyeSB7XG4gICAgY29uc3QgcmF3ID0gZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LmdldEl0ZW0oa2V5KTtcbiAgICBpZiAocmF3ID09PSBudWxsIHx8IHJhdyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gZGVmYXVsdFZhbHVlO1xuICAgIHJldHVybiBKU09OLnBhcnNlKHJhdykgYXMgVDtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIGRlZmF1bHRWYWx1ZTtcbiAgfVxufVxuXG5mdW5jdGlvbiB3cml0ZUxvY2FsU3RvcmFnZShrZXk6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICBpZiAodmFsdWUgPT09IHVuZGVmaW5lZCkge1xuICAgICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgY29uc3Qgc2VyaWFsaXplZCA9IEpTT04uc3RyaW5naWZ5KHZhbHVlKTtcbiAgICBpZiAoc2VyaWFsaXplZCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8uc2V0SXRlbShrZXksIHNlcmlhbGl6ZWQpO1xuICAgIH1cbiAgfSBjYXRjaCB7XG4gICAgLy8gT3BhcXVlIGJsb2I6IGlmcmFtZXMgYW5kIHF1b3RhIGVycm9ycyB0aHJvdzsgaWdub3JlIHNhZmVseS5cbiAgfVxufVxuXG4vKipcbiAqIFJlYWRzIHBlcnNpc3RlZCBKU09OIGZvciBga2V5YCwgZmFsbGluZyBiYWNrIHRvIGBsb2NhbFN0b3JhZ2VgIGFuZCB0aGVuXG4gKiBgZGVmYXVsdFZhbHVlYCB3aGVuIG1pc3Npbmcgb3IgdW5yZWFkYWJsZS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxvYWRTdGF0ZTxUPihrZXk6IHN0cmluZywgZGVmYXVsdFZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5nZXQpIHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgdmFsdWUgPSBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT5cbiAgICAgICAgc3RvcmFnZS5nZXQ8VD4oa2V5LCBkZWZhdWx0VmFsdWUpLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA9PT0gdW5kZWZpbmVkID8gZGVmYXVsdFZhbHVlIDogdmFsdWU7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICByZXR1cm4gcmVhZExvY2FsU3RvcmFnZShrZXksIGRlZmF1bHRWYWx1ZSk7XG59XG5cbi8qKlxuICogUGVyc2lzdHMgSlNPTi1zZXJpYWxpemFibGUgYHZhbHVlYCB1bmRlciBga2V5YCB2aWEgcGxhdGZvcm0gc3RvcmFnZSwgZmFsbGluZ1xuICogYmFjayB0byBgbG9jYWxTdG9yYWdlYC4gTmV2ZXIgdGhyb3dzIG9uIHN0b3JhZ2UgdW5hdmFpbGFiaWxpdHkuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzYXZlU3RhdGU8VD4oa2V5OiBzdHJpbmcsIHZhbHVlOiBUKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5zZXQpIHtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLnNldChrZXksIHZhbHVlKSk7XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICB3cml0ZUxvY2FsU3RvcmFnZShrZXksIHZhbHVlKTtcbiAgcmV0dXJuIHZhbHVlO1xufVxuXG4vKiogRGVsZXRlcyBga2V5YCBmcm9tIHBsYXRmb3JtIHN0b3JhZ2UgKG9yIGBsb2NhbFN0b3JhZ2VgIGZhbGxiYWNrKS4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBkZWxldGVTdGF0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uZGVsZXRlKSB7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PiBzdG9yYWdlLmRlbGV0ZShrZXkpKTtcbiAgICAgIHJldHVybjtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHRyeSB7XG4gICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnJlbW92ZUl0ZW0oa2V5KTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIGluIG9wYXF1ZSBpZnJhbWVzLlxuICB9XG59XG5cbmZ1bmN0aW9uIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoXG4gIGRhdGE6IHVua25vd24sXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyxcbik6IHZvaWQge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkIHx8IGRhdGEgPT09IG51bGwpIHJldHVybjtcbiAgaWYgKG9wdGlvbnMua2V5KSB7XG4gICAgd3JpdGVMb2NhbFN0b3JhZ2Uob3B0aW9ucy5rZXksIGRhdGEpO1xuICB9IGVsc2UgaWYgKHR5cGVvZiBkYXRhID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShkYXRhKSkge1xuICAgIGZvciAoY29uc3QgW2ssIHZdIG9mIE9iamVjdC5lbnRyaWVzKGRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pKSB7XG4gICAgICBpZiAodiAhPT0gdW5kZWZpbmVkKSB3cml0ZUxvY2FsU3RvcmFnZShrLCB2KTtcbiAgICB9XG4gIH1cbn1cblxuYXN5bmMgZnVuY3Rpb24gcGVyc2lzdEF1dG9TYXZlUmVzdWx0KFxuICBkYXRhOiB1bmtub3duLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMsXG4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCB8fCBkYXRhID09PSBudWxsKSByZXR1cm47XG4gIGlmIChvcHRpb25zLmtleSkge1xuICAgIGF3YWl0IHNhdmVTdGF0ZShvcHRpb25zLmtleSwgZGF0YSk7XG4gIH0gZWxzZSBpZiAodHlwZW9mIGRhdGEgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGRhdGEpKSB7XG4gICAgYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgICBPYmplY3QuZW50cmllcyhkYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVxuICAgICAgICAuZmlsdGVyKChbLCB2XSkgPT4gdiAhPT0gdW5kZWZpbmVkKVxuICAgICAgICAubWFwKChbaywgdl0pID0+IHNhdmVTdGF0ZShrLCB2KSksXG4gICAgKTtcbiAgfVxufVxuXG4vKipcbiAqIFJlZ2lzdGVycyBhbiBhdXRvLXNhdmUgY2FsbGJhY2sgdXNpbmcgYHBpbGxvd2ZvcnQuc3RvcmFnZS5vbkF1dG9TYXZlYCB3aGVuXG4gKiBhdmFpbGFibGUsIG9yIGZhbGxzIGJhY2sgdG8gYHZpc2liaWxpdHljaGFuZ2VgLCBgcGFnZWhpZGVgLCBhbmQgYSBwZXJpb2RpY1xuICogdGltZXIgd3JpdGluZyB0aHJvdWdoIGBzYXZlU3RhdGVgLiBSZXR1cm5zIGB1bnN1YnNjcmliZSgpYC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyQXV0b1NhdmUoXG4gIGNhbGxiYWNrOiBBdXRvU2F2ZUNhbGxiYWNrLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMgPSB7fSxcbik6ICgpID0+IHZvaWQge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8ub25BdXRvU2F2ZSAmJiAhdGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICByZXR1cm4gc3RvcmFnZS5vbkF1dG9TYXZlKGFzeW5jIChyZWFzb24pID0+IHtcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBjYWxsYmFjayhyZWFzb24pO1xuICAgICAgaWYgKHRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgICAgIGF3YWl0IHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChkYXRhLCBvcHRpb25zKTtcbiAgICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICAgIH1cbiAgICAgIC8vIE1pcnJvciB0byBsb2NhbFN0b3JhZ2UgKGNhdWdodCBuby1vcCBpbiByZWFsIFBpbGxvd2ZvcnQgZ2FtZSBpZnJhbWVzKVxuICAgICAgLy8gc28gaG9zdGxlc3MgaWZyYW1lcyBzdGlsbCBwZXJzaXN0IGlmIG5vIGVhcmxpZXIgcmVhZCB0aW1lZCBvdXQsIHdoaWxlXG4gICAgICAvLyByZXR1cm5pbmcgYGRhdGFgIHByZXNlcnZlcyBzdG9yYWdlLmpzJ3Mgc2V0QmF0Y2ggKyBmbHVzaEltbWVkaWF0ZS5cbiAgICAgIG1pcnJvckF1dG9TYXZlVG9Mb2NhbFN0b3JhZ2UoZGF0YSwgb3B0aW9ucyk7XG4gICAgICByZXR1cm4gZGF0YTtcbiAgICB9LCBvcHRpb25zKTtcbiAgfVxuXG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBjb25zdCBydW4gPSBhc3luYyAocmVhc29uOiBzdHJpbmcpID0+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICB0cnkge1xuICAgICAgY29uc3QgZGF0YSA9IGF3YWl0IGNhbGxiYWNrKHJlYXNvbik7XG4gICAgICBhd2FpdCBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoZGF0YSwgb3B0aW9ucyk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnNvbGUuZXJyb3IoJ1t3ZWIta2l0XSBhdXRvLXNhdmU6JywgZXJyb3IpO1xuICAgIH1cbiAgfTtcblxuICBjb25zdCBhYm9ydCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3QgbGlzdGVuZXJPcHRzID0ge3NpZ25hbDogYWJvcnQuc2lnbmFsfTtcbiAgY29uc3QgZG9jID0gKGdsb2JhbFRoaXMgYXMge2RvY3VtZW50PzogRG9jdW1lbnR9KS5kb2N1bWVudDtcbiAgY29uc3Qgd2luID0gKGdsb2JhbFRoaXMgYXMge3dpbmRvdz86IFdpbmRvd30pLndpbmRvdztcbiAgZG9jPy5hZGRFdmVudExpc3RlbmVyKFxuICAgICd2aXNpYmlsaXR5Y2hhbmdlJyxcbiAgICAoKSA9PiB7XG4gICAgICBpZiAoZG9jPy52aXNpYmlsaXR5U3RhdGUgPT09ICdoaWRkZW4nKSB2b2lkIHJ1bigndmlzaWJpbGl0eWNoYW5nZScpO1xuICAgIH0sXG4gICAgbGlzdGVuZXJPcHRzLFxuICApO1xuICB3aW4/LmFkZEV2ZW50TGlzdGVuZXIoJ3BhZ2VoaWRlJywgKCkgPT4gdm9pZCBydW4oJ3BhZ2VoaWRlJyksIGxpc3RlbmVyT3B0cyk7XG5cbiAgY29uc3QgcmF3SW50ZXJ2YWwgPSBvcHRpb25zLmludGVydmFsTXMgPz8gMTAwMDA7XG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0SW50ZXJ2YWw+IHwgbnVsbCA9IG51bGw7XG4gIGlmIChOdW1iZXIuaXNGaW5pdGUocmF3SW50ZXJ2YWwpICYmIHJhd0ludGVydmFsID4gMCkge1xuICAgIGNvbnN0IGNsYW1wZWRNcyA9IE1hdGgubWF4KDEwMDAsIHJhd0ludGVydmFsKTtcbiAgICB0aW1lciA9IHNldEludGVydmFsKCgpID0+IHZvaWQgcnVuKCdpbnRlcnZhbCcpLCBjbGFtcGVkTXMpO1xuICB9XG5cbiAgcmV0dXJuICgpID0+IHtcbiAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgYWJvcnQuYWJvcnQoKTtcbiAgICBpZiAodGltZXIgIT09IG51bGwpIGNsZWFySW50ZXJ2YWwodGltZXIpO1xuICB9O1xufVxuXG4vKipcbiAqIFNob3dzIG9yIHVwZGF0ZXMgdG91Y2ggY29udHJvbHMgb24gcGhvbmVzLCBvciBoaWRlcyB0aGVtIHdoZW4gYG51bGxgLlxuICogU2FmZSBuby1vcCB3aGVuIHRoZSB0b3VjaC1nYW1lcGFkIHNjcmlwdCBpcyBub3QgbG9hZGVkLlxuICovXG5leHBvcnQgZnVuY3Rpb24gc2V0VG91Y2hDb250cm9scyhjb250cm9sczogR2FtZXBhZENvbnRyb2xzIHwgbnVsbCk6IHZvaWQge1xuICB0cnkge1xuICAgIChcbiAgICAgIGdsb2JhbFRoaXMgYXMge3BpbGxvd2ZvcnQ/OiBQaWxsb3dmb3J0R2xvYmFsfVxuICAgICkucGlsbG93Zm9ydD8uZ2FtZXBhZD8uc2V0Q29udHJvbHMoY29udHJvbHMpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgaWYgdG91Y2gtZ2FtZXBhZCBob3N0IHNjcmlwdCBpcyB1bmF2YWlsYWJsZS5cbiAgfVxufVxuIiwgIi8qKlxuICogQGZpbGVvdmVydmlldyBFbmdpbmUtYWdub3N0aWMgV2ViIEF1ZGlvIHBsdW1iaW5nIGZvciBQaWxsb3dmb3J0IFdlYiBnYW1lcy5cbiAqXG4gKiBIYW5kbGVzIGZpcnN0LWdlc3R1cmUgQXVkaW9Db250ZXh0IHVubG9jaywgaWZyYW1lLXNhZmUgYGZldGNoKHN0cmluZylgIGF1ZGlvXG4gKiBsb2FkaW5nLCBsb29waW5nIEJHTSB3aXRoIGNyb3NzZmFkZS9zdG9wLCByYXRlLWxpbWl0ZWQgb25lLXNob3QgU0ZYLCB2b2x1bWVcbiAqIGJ1c2VzLCBhbmQgb3B0aW9uYWwgbXV0ZSBwZXJzaXN0ZW5jZS4gQ29udGFpbnMgbm8gcHJlc2V0IHNvdW5kczsgZXhwb3Nlc1xuICogYGNvbnRleHRgIGFuZCBgc2Z4R2FpbmAvYGJnbUdhaW5gIHNvIGdhbWVzIHdpdGggY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMgY2FuXG4gKiBjb25uZWN0IGludG8gdGhlIHNhbWUgdW5sb2NrZWQsIG11dGUtYXdhcmUgYnVzLlxuICovXG5cbmltcG9ydCB7bG9hZFN0YXRlLCBzYXZlU3RhdGV9IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuXG4vKiogT3B0aW9ucyBmb3IgY3JlYXRlQXVkaW8oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9PcHRpb25zIHtcbiAgLyoqIEluaXRpYWwgQkdNIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjUuICovXG4gIGJnbVZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgU0ZYIGJ1cyBnYWluIGluIFswLCAxXS4gRGVmYXVsdCAwLjguICovXG4gIHNmeFZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEluaXRpYWwgbXV0ZSBzdGF0ZSAob3ZlcnJpZGRlbiBpZiBgbXV0ZVN0b3JhZ2VLZXlgIGhhcyBhIHNhdmVkIHZhbHVlKS4gKi9cbiAgbXV0ZWQ/OiBib29sZWFuO1xuICAvKiogV2hlbiBzZXQsIGxvYWRzIGFuZCBwZXJzaXN0cyB0aGUgbXV0ZSBib29sZWFuIHVuZGVyIHRoaXMgc3RvcmFnZSBrZXkuICovXG4gIG11dGVTdG9yYWdlS2V5Pzogc3RyaW5nO1xuICAvKiogRGVmYXVsdCBtaW5pbXVtIG1zIGJldHdlZW4gaWRlbnRpY2FsIFNGWCBwbGF5cy4gRGVmYXVsdCA0MC4gKi9cbiAgZGVmYXVsdFNmeE1pbkdhcE1zPzogbnVtYmVyO1xuICAvKiogVGVzdCBob29rIGZvciBzdXBwbHlpbmcgYSBmYWtlIEF1ZGlvQ29udGV4dC4gKi9cbiAgY3JlYXRlQ29udGV4dD86ICgpID0+IEF1ZGlvQ29udGV4dDtcbiAgLyoqIFRlc3QgaG9vayBmb3IgdGhlIG1vbm90b25pYyBjbG9jayAobXMpLiBEZWZhdWx0cyB0byBgcGVyZm9ybWFuY2Uubm93YC4gKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheUJnbSgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBCZ21QbGF5T3B0aW9ucyB7XG4gIGxvb3A/OiBib29sZWFuO1xuICAvKiogUGVyLXRyYWNrIGdhaW4gbXVsdGlwbGllciBpbiBbMCwgMV0uIERlZmF1bHQgMS4gKi9cbiAgdm9sdW1lPzogbnVtYmVyO1xuICAvKiogT3B0aW9uYWwgZmFkZS1pbi9vdXQgZHVyYXRpb24gaW4gbXMuIERlZmF1bHQgMC4gKi9cbiAgZmFkZU1zPzogbnVtYmVyO1xufVxuXG4vKiogT3B0aW9ucyBmb3IgcGxheVNmeCgpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBTZnhQbGF5T3B0aW9ucyB7XG4gIC8qKiBQZXItcGxheSBnYWluIG11bHRpcGxpZXIgaW4gWzAsIDFdLiBEZWZhdWx0IDEuICovXG4gIHZvbHVtZT86IG51bWJlcjtcbiAgLyoqIEJhc2UgcGxheWJhY2sgcmF0ZS4gRGVmYXVsdCAxLiAqL1xuICByYXRlPzogbnVtYmVyO1xuICAvKiogUmFuZG9tIFx1MDBCMSBwbGF5YmFjayByYXRlIHNwcmVhZCAoZS5nLiAwLjA4IFx1MjE5MiBbcmF0ZS0wLjA4LCByYXRlKzAuMDhdKS4gKi9cbiAgaml0dGVyPzogbnVtYmVyO1xuICAvKiogTWluaW11bSBtcyBiZXR3ZWVuIHBsYXlzIG9mIHRoZSBzYW1lIGtleS4gRGVmYXVsdHMgdG8gYGRlZmF1bHRTZnhNaW5HYXBNc2AuICovXG4gIG1pbkdhcE1zPzogbnVtYmVyO1xufVxuXG4vKiogSGFuZGxlIHJldHVybmVkIGJ5IGNyZWF0ZUF1ZGlvKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGlvTWFuYWdlciB7XG4gIC8qKiBVbmxvY2tlZCBBdWRpb0NvbnRleHQgKG51bGwgYmVmb3JlIGZpcnN0IHVubG9jayBvciB3aGVuIHVuc3VwcG9ydGVkKS4gKi9cbiAgcmVhZG9ubHkgY29udGV4dDogQXVkaW9Db250ZXh0IHwgbnVsbDtcbiAgLyoqIEJHTSBnYWluIGJ1cyBmb3IgY3VzdG9tIHJvdXRpbmcuICovXG4gIHJlYWRvbmx5IGJnbUdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIFNGWCBnYWluIGJ1cyBmb3IgY3VzdG9tIFdlYiBBdWRpbyBzeW50aHMuICovXG4gIHJlYWRvbmx5IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbDtcbiAgLyoqIExhemlseSBjcmVhdGVzIGFuZCByZXN1bWVzIHRoZSBBdWRpb0NvbnRleHQ7IHNhZmUgdG8gY2FsbCByZXBlYXRlZGx5LiAqL1xuICB1bmxvY2soKTogUHJvbWlzZTx2b2lkPjtcbiAgLyoqIFByZWxvYWRzIG5hbWVkIGF1ZGlvIFVSTHMgaW4gcGFyYWxsZWw7IG5ldmVyIHJlamVjdHMgb24gbWlzc2luZyBmaWxlcy4gKi9cbiAgbG9hZChcbiAgICB0cmFja3M6IFJlY29yZDxzdHJpbmcsIHN0cmluZyB8IFVSTD4sXG4gICk6IFByb21pc2U8e2xvYWRlZDogc3RyaW5nW107IGZhaWxlZDogc3RyaW5nW119PjtcbiAgLyoqIFBsYXlzIGEgcHJlbG9hZGVkIGtleSBvciBVUkwgYXMgbG9vcGluZyBCR00uICovXG4gIHBsYXlCZ20oa2V5T3JVcmw6IHN0cmluZywgb3B0aW9ucz86IEJnbVBsYXlPcHRpb25zKTogdm9pZDtcbiAgLyoqIFN0b3BzIGFjdGl2ZSBCR00gKHdpdGggb3B0aW9uYWwgZmFkZS1vdXQgaW4gbXMpLiAqL1xuICBzdG9wQmdtKGZhZGVNcz86IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBQbGF5cyBhIHByZWxvYWRlZCBrZXkgb3IgVVJMIGFzIGEgb25lLXNob3QgU0ZYLiAqL1xuICBwbGF5U2Z4KGtleU9yVXJsOiBzdHJpbmcsIG9wdGlvbnM/OiBTZnhQbGF5T3B0aW9ucyk6IHZvaWQ7XG4gIHNldE11dGVkKG11dGVkOiBib29sZWFuKTogdm9pZDtcbiAgdG9nZ2xlTXV0ZSgpOiBib29sZWFuO1xuICBpc011dGVkKCk6IGJvb2xlYW47XG4gIHNldEJnbVZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIHNldFNmeFZvbHVtZSh2b2x1bWU6IG51bWJlcik6IHZvaWQ7XG4gIC8qKiBTdG9wcyBhdWRpbywgcmVtb3ZlcyBnZXN0dXJlIGxpc3RlbmVycywgYW5kIGNsb3NlcyB0aGUgQXVkaW9Db250ZXh0LiAqL1xuICBkaXNwb3NlKCk6IHZvaWQ7XG59XG5cbmZ1bmN0aW9uIGNsYW1wMDEodjogbnVtYmVyKTogbnVtYmVyIHtcbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZSh2KSA/IE1hdGgubWluKDEsIE1hdGgubWF4KDAsIHYpKSA6IDA7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHJlYWRTYXZlZE11dGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4gfCBudWxsPiB7XG4gIGNvbnN0IHZhbCA9IGF3YWl0IGxvYWRTdGF0ZTxib29sZWFuIHwgbnVsbD4oa2V5LCBudWxsKTtcbiAgcmV0dXJuIHR5cGVvZiB2YWwgPT09ICdib29sZWFuJyA/IHZhbCA6IG51bGw7XG59XG5cbmZ1bmN0aW9uIHdyaXRlU2F2ZWRNdXRlKGtleTogc3RyaW5nLCBtdXRlZDogYm9vbGVhbik6IHZvaWQge1xuICB2b2lkIHNhdmVTdGF0ZShrZXksIG11dGVkKTtcbn1cblxuLyoqIENyZWF0ZXMgYW4gZW5naW5lLWFnbm9zdGljIFdlYiBBdWRpbyBtYW5hZ2VyIHdpdGggYXV0b21hdGljIGdlc3R1cmUgdW5sb2NrLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGlvKG9wdGlvbnM6IEF1ZGlvT3B0aW9ucyA9IHt9KTogQXVkaW9NYW5hZ2VyIHtcbiAgbGV0IGJnbVZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5iZ21Wb2x1bWUgPz8gMC41KTtcbiAgbGV0IHNmeFZvbHVtZSA9IGNsYW1wMDEob3B0aW9ucy5zZnhWb2x1bWUgPz8gMC44KTtcbiAgbGV0IG11dGVkID0gQm9vbGVhbihvcHRpb25zLm11dGVkID8/IGZhbHNlKTtcbiAgY29uc3QgbXV0ZVN0b3JhZ2VLZXkgPSBvcHRpb25zLm11dGVTdG9yYWdlS2V5O1xuICBjb25zdCBkZWZhdWx0U2Z4TWluR2FwTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLmRlZmF1bHRTZnhNaW5HYXBNcyA/PyA0MCk7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/ICgoKSA9PiBwZXJmb3JtYW5jZS5ub3coKSk7XG5cbiAgbGV0IGN0eDogQXVkaW9Db250ZXh0IHwgbnVsbCA9IG51bGw7XG4gIGxldCBtYXN0ZXJHYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgYmdtR2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IHNmeEdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBkaXNwb3NlZCA9IGZhbHNlO1xuICBsZXQgbXV0ZUV4cGxpY2l0bHlTZXQgPSBmYWxzZTtcblxuICBjb25zdCByYXdCeXRlcyA9IG5ldyBNYXA8c3RyaW5nLCBBcnJheUJ1ZmZlcj4oKTtcbiAgY29uc3QgZGVjb2RlZCA9IG5ldyBNYXA8c3RyaW5nLCBBdWRpb0J1ZmZlcj4oKTtcbiAgY29uc3QgcGVuZGluZ0xvYWRzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8dm9pZD4+KCk7XG4gIGNvbnN0IHJlZ2lzdGVyZWRLZXlzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGNvbnN0IHBlbmRpbmdEZWNvZGVzID0gbmV3IE1hcDxzdHJpbmcsIFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPj4oKTtcbiAgY29uc3QgbGFzdFNmeEF0ID0gbmV3IE1hcDxzdHJpbmcsIG51bWJlcj4oKTtcblxuICBsZXQgY3VycmVudEJnbToge1xuICAgIGtleTogc3RyaW5nO1xuICAgIHNvdXJjZTogQXVkaW9CdWZmZXJTb3VyY2VOb2RlO1xuICAgIGdhaW46IEdhaW5Ob2RlO1xuICB9IHwgbnVsbCA9IG51bGw7XG4gIGxldCBwZW5kaW5nQmdtOiB7a2V5OiBzdHJpbmc7IG9wdHM6IEJnbVBsYXlPcHRpb25zfSB8IG51bGwgPSBudWxsO1xuICBsZXQgbG9hZGluZ0JnbUtleTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZ21HZW5lcmF0aW9uID0gMDtcblxuICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHtcbiAgICB2b2lkIHJlYWRTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXkpLnRoZW4oKHNhdmVkKSA9PiB7XG4gICAgICBpZiAoIWRpc3Bvc2VkICYmICFtdXRlRXhwbGljaXRseVNldCAmJiBzYXZlZCAhPT0gbnVsbCkge1xuICAgICAgICBtdXRlZCA9IHNhdmVkO1xuICAgICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIH1cbiAgICB9KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHN5bmNHYWlucygpOiB2b2lkIHtcbiAgICBpZiAobWFzdGVyR2FpbikgbWFzdGVyR2Fpbi5nYWluLnZhbHVlID0gbXV0ZWQgPyAwIDogMTtcbiAgICBpZiAoYmdtR2FpbikgYmdtR2Fpbi5nYWluLnZhbHVlID0gYmdtVm9sdW1lO1xuICAgIGlmIChzZnhHYWluKSBzZnhHYWluLmdhaW4udmFsdWUgPSBzZnhWb2x1bWU7XG4gIH1cblxuICBmdW5jdGlvbiBlbnN1cmVDb250ZXh0KCk6IEF1ZGlvQ29udGV4dCB8IG51bGwge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgaWYgKGN0eCkgcmV0dXJuIGN0eDtcbiAgICBjb25zdCBjdG9yID1cbiAgICAgIG9wdGlvbnMuY3JlYXRlQ29udGV4dCA/P1xuICAgICAgKCgpID0+IHtcbiAgICAgICAgY29uc3QgQXVkaW9DdHggPVxuICAgICAgICAgIGdsb2JhbFRoaXMuQXVkaW9Db250ZXh0ID8/XG4gICAgICAgICAgKGdsb2JhbFRoaXMgYXMge3dlYmtpdEF1ZGlvQ29udGV4dD86IHR5cGVvZiBBdWRpb0NvbnRleHR9KVxuICAgICAgICAgICAgLndlYmtpdEF1ZGlvQ29udGV4dDtcbiAgICAgICAgaWYgKCFBdWRpb0N0eCkgdGhyb3cgbmV3IEVycm9yKCdBdWRpb0NvbnRleHQgdW5hdmFpbGFibGUnKTtcbiAgICAgICAgcmV0dXJuIG5ldyBBdWRpb0N0eCgpO1xuICAgICAgfSk7XG4gICAgdHJ5IHtcbiAgICAgIGN0eCA9IGN0b3IoKTtcbiAgICAgIG1hc3RlckdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgYmdtR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBzZnhHYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGJnbUdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIHNmeEdhaW4uY29ubmVjdChtYXN0ZXJHYWluKTtcbiAgICAgIG1hc3RlckdhaW4uY29ubmVjdChjdHguZGVzdGluYXRpb24pO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICByZXR1cm4gY3R4O1xuICAgIH0gY2F0Y2gge1xuICAgICAgY3R4ID0gbnVsbDtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIGZldGNoQnl0ZXModXJsOiBzdHJpbmcgfCBVUkwpOiBQcm9taXNlPEFycmF5QnVmZmVyIHwgbnVsbD4ge1xuICAgIHRyeSB7XG4gICAgICAvLyBQbGFpbiBzdHJpbmcgZmV0Y2goKSB3b3JrcyBpbnNpZGUgdGhlIGJsb2I6IHByZXZpZXcgaWZyYW1lIGJyaWRnZS5cbiAgICAgIGNvbnN0IHJlcyA9IGF3YWl0IGZldGNoKFN0cmluZyh1cmwpKTtcbiAgICAgIGlmICghcmVzLm9rKSByZXR1cm4gbnVsbDtcbiAgICAgIHJldHVybiBhd2FpdCByZXMuYXJyYXlCdWZmZXIoKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHJlc29sdmVCdWZmZXIoa2V5T3JVcmw6IHN0cmluZyk6IFByb21pc2U8QXVkaW9CdWZmZXIgfCBudWxsPiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICBjb25zdCBjYWNoZWQgPSBkZWNvZGVkLmdldChrZXlPclVybCk7XG4gICAgaWYgKGNhY2hlZCkgcmV0dXJuIGNhY2hlZDtcbiAgICBjb25zdCBpbmZsaWdodCA9IHBlbmRpbmdEZWNvZGVzLmdldChrZXlPclVybCk7XG4gICAgaWYgKGluZmxpZ2h0KSByZXR1cm4gaW5mbGlnaHQ7XG5cbiAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHBlbmRpbmdMb2FkID0gcGVuZGluZ0xvYWRzLmdldChrZXlPclVybCk7XG4gICAgICAgIGlmIChwZW5kaW5nTG9hZCkge1xuICAgICAgICAgIGF3YWl0IHBlbmRpbmdMb2FkO1xuICAgICAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgY29uc3QgYWZ0ZXJMb2FkID0gZGVjb2RlZC5nZXQoa2V5T3JVcmwpO1xuICAgICAgICAgIGlmIChhZnRlckxvYWQpIHJldHVybiBhZnRlckxvYWQ7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgICAgIGlmICghYXVkaW9DdHgpIHJldHVybiBudWxsO1xuICAgICAgICBsZXQgYnl0ZXMgPSByYXdCeXRlcy5nZXQoa2V5T3JVcmwpO1xuICAgICAgICBpZiAoIWJ5dGVzKSB7XG4gICAgICAgICAgaWYgKHJlZ2lzdGVyZWRLZXlzLmhhcyhrZXlPclVybCkpIHJldHVybiBudWxsO1xuICAgICAgICAgIGNvbnN0IGZldGNoZWQgPSBhd2FpdCBmZXRjaEJ5dGVzKGtleU9yVXJsKTtcbiAgICAgICAgICBpZiAoIWZldGNoZWQgfHwgZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICAgIGJ5dGVzID0gZmV0Y2hlZDtcbiAgICAgICAgfVxuICAgICAgICAvLyBTbGljZSBzbyBkZWNvZGVBdWRpb0RhdGEgZGV0YWNoaW5nIHRoZSBidWZmZXIgZG9lcyBub3QgY29ycnVwdCBjYWNoZS5cbiAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgYXVkaW9DdHguZGVjb2RlQXVkaW9EYXRhKGJ5dGVzLnNsaWNlKDApKTtcbiAgICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgZGVjb2RlZC5zZXQoa2V5T3JVcmwsIGJ1Zik7XG4gICAgICAgIHJldHVybiBidWY7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmF3Qnl0ZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgICAgcmV0dXJuIG51bGw7XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBwZW5kaW5nRGVjb2Rlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgfVxuICAgIH0pKCk7XG4gICAgcGVuZGluZ0RlY29kZXMuc2V0KGtleU9yVXJsLCB0YXNrKTtcbiAgICByZXR1cm4gdGFzaztcbiAgfVxuXG4gIGZ1bmN0aW9uIHN0b3BCZ20oZmFkZU1zID0gMCk6IHZvaWQge1xuICAgIGJnbUdlbmVyYXRpb24rKztcbiAgICBwZW5kaW5nQmdtID0gbnVsbDtcbiAgICBsb2FkaW5nQmdtS2V5ID0gbnVsbDtcbiAgICBpZiAoIWN1cnJlbnRCZ20pIHJldHVybjtcbiAgICBjb25zdCBhY3RpdmUgPSBjdXJyZW50QmdtO1xuICAgIGN1cnJlbnRCZ20gPSBudWxsO1xuICAgIHRyeSB7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBjdHggJiYgYWN0aXZlLmdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSkge1xuICAgICAgICBjb25zdCB0ID0gY3R4LmN1cnJlbnRUaW1lO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLmNhbmNlbFNjaGVkdWxlZFZhbHVlcz8uKHQpO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oYWN0aXZlLmdhaW4uZ2Fpbi52YWx1ZSwgdCk7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUoMCwgdCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgICBhY3RpdmUuc291cmNlLnN0b3AodCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgYWN0aXZlLnNvdXJjZS5zdG9wKCk7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBTb3VyY2UgbWF5IGFscmVhZHkgaGF2ZSBlbmRlZC5cbiAgICB9XG4gIH1cblxuICBmdW5jdGlvbiBzdGFydEJnbU5vdyhrZXk6IHN0cmluZywgb3B0czogQmdtUGxheU9wdGlvbnMsIGdlbjogbnVtYmVyKTogdm9pZCB7XG4gICAgbG9hZGluZ0JnbUtleSA9IGtleTtcbiAgICB2b2lkIHJlc29sdmVCdWZmZXIoa2V5KS50aGVuKChidWZmZXIpID0+IHtcbiAgICAgIGlmIChnZW4gPT09IGJnbUdlbmVyYXRpb24gJiYgbG9hZGluZ0JnbUtleSA9PT0ga2V5KSB7XG4gICAgICAgIGxvYWRpbmdCZ21LZXkgPSBudWxsO1xuICAgICAgfVxuICAgICAgaWYgKGRpc3Bvc2VkIHx8IGdlbiAhPT0gYmdtR2VuZXJhdGlvbiB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIWJnbUdhaW4pIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKGN0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgICAgcGVuZGluZ0JnbSA9IHtrZXksIG9wdHN9O1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBjb25zdCBzb3VyY2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGNvbnN0IHRhcmdldFZvbCA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICBzb3VyY2UuYnVmZmVyID0gYnVmZmVyO1xuICAgICAgc291cmNlLmxvb3AgPSBvcHRzLmxvb3AgPz8gdHJ1ZTtcbiAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgZ2Fpbi5jb25uZWN0KGJnbUdhaW4pO1xuICAgICAgY29uc3QgZmFkZU1zID0gTWF0aC5tYXgoMCwgb3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgICBpZiAoZmFkZU1zID4gMCAmJiBnYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUpIHtcbiAgICAgICAgY29uc3QgdCA9IGN0eC5jdXJyZW50VGltZTtcbiAgICAgICAgZ2Fpbi5nYWluLnNldFZhbHVlQXRUaW1lPy4oMCwgdCk7XG4gICAgICAgIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSh0YXJnZXRWb2wsIHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IHRhcmdldFZvbDtcbiAgICAgIH1cbiAgICAgIHNvdXJjZS5vbmVuZGVkID0gKCkgPT4ge1xuICAgICAgICBpZiAoY3VycmVudEJnbT8uc291cmNlID09PSBzb3VyY2UpIHtcbiAgICAgICAgICBjdXJyZW50QmdtID0gbnVsbDtcbiAgICAgICAgfVxuICAgICAgfTtcbiAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgY3VycmVudEJnbSA9IHtrZXksIHNvdXJjZSwgZ2Fpbn07XG4gICAgfSk7XG4gIH1cblxuICBmdW5jdGlvbiBwbGF5QmdtKGtleU9yVXJsOiBzdHJpbmcsIG9wdHM6IEJnbVBsYXlPcHRpb25zID0ge30pOiB2b2lkIHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBpZiAoY3VycmVudEJnbT8ua2V5ID09PSBrZXlPclVybCB8fCBsb2FkaW5nQmdtS2V5ID09PSBrZXlPclVybCkgcmV0dXJuO1xuICAgIHN0b3BCZ20ob3B0cy5mYWRlTXMgPz8gMCk7XG4gICAgY29uc3QgZ2VuID0gKytiZ21HZW5lcmF0aW9uO1xuICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICBwZW5kaW5nQmdtID0ge2tleToga2V5T3JVcmwsIG9wdHN9O1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBzdGFydEJnbU5vdyhrZXlPclVybCwgb3B0cywgZ2VuKTtcbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHVubG9jaygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybjtcbiAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICBpZiAoIWF1ZGlvQ3R4KSByZXR1cm47XG4gICAgaWYgKGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgYXVkaW9DdHgucmVzdW1lKCk7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgIH1cbiAgICBpZiAoYXVkaW9DdHguc3RhdGUgPT09ICdydW5uaW5nJykge1xuICAgICAgYWJvcnQuYWJvcnQoKTtcbiAgICAgIGlmIChwZW5kaW5nQmdtICYmICFkaXNwb3NlZCkge1xuICAgICAgICBjb25zdCB7a2V5LCBvcHRzfSA9IHBlbmRpbmdCZ207XG4gICAgICAgIHBlbmRpbmdCZ20gPSBudWxsO1xuICAgICAgICBzdGFydEJnbU5vdyhrZXksIG9wdHMsIGJnbUdlbmVyYXRpb24pO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCB3aW4gPSAoZ2xvYmFsVGhpcyBhcyB7d2luZG93PzogV2luZG93fSkud2luZG93O1xuICBpZiAod2luPy5hZGRFdmVudExpc3RlbmVyKSB7XG4gICAgY29uc3Qgb25HZXN0dXJlID0gKCkgPT4ge1xuICAgICAgdm9pZCB1bmxvY2soKTtcbiAgICB9O1xuICAgIHdpbi5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVyZG93bicsIG9uR2VzdHVyZSwge3NpZ25hbDogYWJvcnQuc2lnbmFsfSk7XG4gICAgd2luLmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCBvbkdlc3R1cmUsIHtzaWduYWw6IGFib3J0LnNpZ25hbH0pO1xuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBnZXQgY29udGV4dCgpIHtcbiAgICAgIHJldHVybiBjdHg7XG4gICAgfSxcbiAgICBnZXQgYmdtR2FpbigpIHtcbiAgICAgIHJldHVybiBiZ21HYWluO1xuICAgIH0sXG4gICAgZ2V0IHNmeEdhaW4oKSB7XG4gICAgICByZXR1cm4gc2Z4R2FpbjtcbiAgICB9LFxuICAgIHVubG9jayxcbiAgICBhc3luYyBsb2FkKHRyYWNrcykge1xuICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4ge2xvYWRlZDogW10sIGZhaWxlZDogT2JqZWN0LmtleXModHJhY2tzKX07XG4gICAgICBjb25zdCBsb2FkZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBjb25zdCBmYWlsZWQ6IHN0cmluZ1tdID0gW107XG4gICAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgICAgT2JqZWN0LmVudHJpZXModHJhY2tzKS5tYXAoKFtrZXksIHVybF0pID0+IHtcbiAgICAgICAgICByZWdpc3RlcmVkS2V5cy5hZGQoa2V5KTtcbiAgICAgICAgICBjb25zdCB0YXNrID0gKGFzeW5jICgpID0+IHtcbiAgICAgICAgICAgIGNvbnN0IGJ5dGVzID0gYXdhaXQgZmV0Y2hCeXRlcyh1cmwpO1xuICAgICAgICAgICAgaWYgKCFieXRlcyB8fCBkaXNwb3NlZCkge1xuICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBpZiAoY3R4KSB7XG4gICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgY29uc3QgYnVmID0gYXdhaXQgY3R4LmRlY29kZUF1ZGlvRGF0YShieXRlcy5zbGljZSgwKSk7XG4gICAgICAgICAgICAgICAgaWYgKGRpc3Bvc2VkKSB7XG4gICAgICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBkZWNvZGVkLnNldChrZXksIGJ1Zik7XG4gICAgICAgICAgICAgICAgbG9hZGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICByYXdCeXRlcy5zZXQoa2V5LCBieXRlcyk7XG4gICAgICAgICAgICBsb2FkZWQucHVzaChrZXkpO1xuICAgICAgICAgIH0pKCk7XG4gICAgICAgICAgY29uc3QgdHJhY2tlZCA9IHRhc2suZmluYWxseSgoKSA9PiB7XG4gICAgICAgICAgICBpZiAocGVuZGluZ0xvYWRzLmdldChrZXkpID09PSB0cmFja2VkKSB7XG4gICAgICAgICAgICAgIHBlbmRpbmdMb2Fkcy5kZWxldGUoa2V5KTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9KTtcbiAgICAgICAgICBwZW5kaW5nTG9hZHMuc2V0KGtleSwgdHJhY2tlZCk7XG4gICAgICAgICAgcmV0dXJuIHRyYWNrZWQ7XG4gICAgICAgIH0pLFxuICAgICAgKTtcbiAgICAgIHJldHVybiB7bG9hZGVkLCBmYWlsZWR9O1xuICAgIH0sXG4gICAgcGxheUJnbSxcbiAgICBzdG9wQmdtLFxuICAgIHBsYXlTZngoa2V5T3JVcmwsIG9wdHMgPSB7fSkge1xuICAgICAgaWYgKGRpc3Bvc2VkIHx8IG11dGVkKSByZXR1cm47XG4gICAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICAgIGlmICghYXVkaW9DdHggfHwgYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnIHx8ICFzZnhHYWluKSByZXR1cm47XG4gICAgICBjb25zdCBtaW5HYXAgPSBvcHRzLm1pbkdhcE1zID8/IGRlZmF1bHRTZnhNaW5HYXBNcztcbiAgICAgIGNvbnN0IHQgPSBub3coKTtcbiAgICAgIGNvbnN0IHByZXYgPSBsYXN0U2Z4QXQuZ2V0KGtleU9yVXJsKTtcbiAgICAgIGlmIChtaW5HYXAgPiAwICYmIHByZXYgIT09IHVuZGVmaW5lZCAmJiB0IC0gcHJldiA8IG1pbkdhcCkgcmV0dXJuO1xuICAgICAgbGFzdFNmeEF0LnNldChrZXlPclVybCwgdCk7XG5cbiAgICAgIHZvaWQgcmVzb2x2ZUJ1ZmZlcihrZXlPclVybCkudGhlbigoYnVmZmVyKSA9PiB7XG4gICAgICAgIGlmIChkaXNwb3NlZCB8fCBtdXRlZCB8fCAhYnVmZmVyIHx8ICFjdHggfHwgIXNmeEdhaW4pIHJldHVybjtcbiAgICAgICAgY29uc3Qgc291cmNlID0gY3R4LmNyZWF0ZUJ1ZmZlclNvdXJjZSgpO1xuICAgICAgICBjb25zdCBnYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgICAgc291cmNlLmJ1ZmZlciA9IGJ1ZmZlcjtcbiAgICAgICAgY29uc3QgYmFzZVJhdGUgPSBvcHRzLnJhdGUgPz8gMTtcbiAgICAgICAgY29uc3Qgaml0dGVyID0gb3B0cy5qaXR0ZXIgPz8gMDtcbiAgICAgICAgaWYgKHNvdXJjZS5wbGF5YmFja1JhdGUpIHtcbiAgICAgICAgICBzb3VyY2UucGxheWJhY2tSYXRlLnZhbHVlID1cbiAgICAgICAgICAgIGppdHRlciA+IDBcbiAgICAgICAgICAgICAgPyBNYXRoLm1heCgwLjI1LCBiYXNlUmF0ZSArIChNYXRoLnJhbmRvbSgpICogMiAtIDEpICogaml0dGVyKVxuICAgICAgICAgICAgICA6IGJhc2VSYXRlO1xuICAgICAgICB9XG4gICAgICAgIGdhaW4uZ2Fpbi52YWx1ZSA9IGNsYW1wMDEob3B0cy52b2x1bWUgPz8gMSk7XG4gICAgICAgIHNvdXJjZS5jb25uZWN0KGdhaW4pO1xuICAgICAgICBnYWluLmNvbm5lY3Qoc2Z4R2Fpbik7XG4gICAgICAgIHNvdXJjZS5zdGFydCgpO1xuICAgICAgfSk7XG4gICAgfSxcbiAgICBzZXRNdXRlZChuZXh0KSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9IEJvb2xlYW4obmV4dCk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIGlmIChtdXRlU3RvcmFnZUtleSkgd3JpdGVTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXksIG11dGVkKTtcbiAgICB9LFxuICAgIHRvZ2dsZU11dGUoKSB7XG4gICAgICBtdXRlRXhwbGljaXRseVNldCA9IHRydWU7XG4gICAgICBtdXRlZCA9ICFtdXRlZDtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgaWYgKG11dGVTdG9yYWdlS2V5KSB3cml0ZVNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSwgbXV0ZWQpO1xuICAgICAgcmV0dXJuIG11dGVkO1xuICAgIH0sXG4gICAgaXNNdXRlZDogKCkgPT4gbXV0ZWQsXG4gICAgc2V0QmdtVm9sdW1lKHZvbHVtZSkge1xuICAgICAgYmdtVm9sdW1lID0gY2xhbXAwMSh2b2x1bWUpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgfSxcbiAgICBzZXRTZnhWb2x1bWUodm9sdW1lKSB7XG4gICAgICBzZnhWb2x1bWUgPSBjbGFtcDAxKHZvbHVtZSk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICB9LFxuICAgIGRpc3Bvc2UoKSB7XG4gICAgICBkaXNwb3NlZCA9IHRydWU7XG4gICAgICBzdG9wQmdtKCk7XG4gICAgICBhYm9ydC5hYm9ydCgpO1xuICAgICAgY29uc3QgdG9DbG9zZSA9IGN0eDtcbiAgICAgIGN0eCA9IG51bGw7XG4gICAgICBtYXN0ZXJHYWluID0gbnVsbDtcbiAgICAgIGJnbUdhaW4gPSBudWxsO1xuICAgICAgc2Z4R2FpbiA9IG51bGw7XG4gICAgICB2b2lkIHRvQ2xvc2U/LmNsb3NlPy4oKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgfSxcbiAgfTtcbn1cbiIsICJpbXBvcnQge1xuICBFbmVteVRlbXBsYXRlLFxuICBHZWFySXRlbURlZixcbiAgR2VhclNsb3QsXG4gIE1vdW50RGVmLFxuICBNb3VudElkLFxuICBQZXRTbmFja0RlZixcbiAgUGV0U25hY2tJZCxcbiAgUGxheWVyUHJvZ3Jlc3Npb24sXG4gIFF1ZXN0RGVmLFxuICBRdWVzdFByb2dyZXNzLFxuICBSZWFsbUlkLFxuICBTY2hvb2xJZCxcbiAgU3BlbGxDYXJkRGVmLFxuICBXaXphcmRDdXN0b21pemF0aW9uLFxufSBmcm9tICcuL3R5cGVzJztcblxuZXhwb3J0IGNvbnN0IFNDSE9PTF9JTkZPOiBSZWNvcmQ8XG4gIFNjaG9vbElkLFxuICB7IG5hbWU6IHN0cmluZzsgY29sb3I6IHN0cmluZzsgaGV4OiBudW1iZXI7IG1vdHRvOiBzdHJpbmc7IGJhZGdlOiBzdHJpbmcgfVxuPiA9IHtcbiAgZW1iZXI6IHtcbiAgICBuYW1lOiAnRW1iZXInLFxuICAgIGNvbG9yOiAnI2ZmNmIzNScsXG4gICAgaGV4OiAweGZmNmIzNSxcbiAgICBtb3R0bzogJ0JsYXppbmcgYnVyc3RzICYgc2VhcmluZyBmbGFtZScsXG4gICAgYmFkZ2U6ICdFbWJlcicsXG4gIH0sXG4gIGZyb3N0OiB7XG4gICAgbmFtZTogJ0Zyb3N0JyxcbiAgICBjb2xvcjogJyM0Y2M5ZjAnLFxuICAgIGhleDogMHg0Y2M5ZjAsXG4gICAgbW90dG86ICdHbGFjaWFsIHdhcmRzICYgcGllcmNpbmcgaWNlJyxcbiAgICBiYWRnZTogJ0Zyb3N0JyxcbiAgfSxcbiAgdGVtcGVzdDoge1xuICAgIG5hbWU6ICdUZW1wZXN0JyxcbiAgICBjb2xvcjogJyNiMzY2ZmYnLFxuICAgIGhleDogMHhiMzY2ZmYsXG4gICAgbW90dG86ICdIaWdoLXZvbHRhZ2Ugc3Rvcm0gc3VyZ2VzJyxcbiAgICBiYWRnZTogJ1RlbXBlc3QnLFxuICB9LFxuICB2ZXJkYW50OiB7XG4gICAgbmFtZTogJ1ZlcmRhbnQnLFxuICAgIGNvbG9yOiAnIzRhZGU4MCcsXG4gICAgaGV4OiAweDRhZGU4MCxcbiAgICBtb3R0bzogJ0xpdmluZyB0aG9ybnMgJiBzb290aGluZyBibG9vbXMnLFxuICAgIGJhZGdlOiAnVmVyZGFudCcsXG4gIH0sXG4gIGFzdHJhbDoge1xuICAgIG5hbWU6ICdBc3RyYWwnLFxuICAgIGNvbG9yOiAnI2Y0Y2M2YycsXG4gICAgaGV4OiAweGY0Y2M2YyxcbiAgICBtb3R0bzogJ1VuaXZlcnNhbCBzcGlyZSBzb3JjZXJ5JyxcbiAgICBiYWRnZTogJ0FzdHJhbCcsXG4gIH0sXG59O1xuXG5leHBvcnQgY29uc3QgUk9CRV9QQUxFVFRFUyA9IFtcbiAgeyBuYW1lOiAnQ29iYWx0JywgY29sb3I6ICcjMmI0N2E4JyB9LFxuICB7IG5hbWU6ICdDcmltc29uJywgY29sb3I6ICcjOWUyNjM0JyB9LFxuICB7IG5hbWU6ICdFbWVyYWxkJywgY29sb3I6ICcjMWY3YTRjJyB9LFxuICB7IG5hbWU6ICdBbWV0aHlzdCcsIGNvbG9yOiAnIzY0MzI5OScgfSxcbiAgeyBuYW1lOiAnT2JzaWRpYW4nLCBjb2xvcjogJyMyYzI5M2QnIH0sXG4gIHsgbmFtZTogJ1NvbGFyJywgY29sb3I6ICcjYjU2ZTFkJyB9LFxuXTtcblxuZXhwb3J0IGNvbnN0IFNLSU5fVE9ORVMgPSBbJyNmMmM5YTYnLCAnI2UwYWI4MicsICcjYzQ4YTYyJywgJyM4ZjVkM2UnLCAnIzU5MzcyNCddO1xuZXhwb3J0IGNvbnN0IEhBSVJfQ09MT1JTID0gWycjM2IyNDE2JywgJyMxYzE4MjQnLCAnI2M5OTMzYycsICcjOWMzNjIxJywgJyNkOGRlZTknXTtcblxuZXhwb3J0IGNvbnN0IERFRkFVTFRfQ1VTVE9NSVpBVElPTjogV2l6YXJkQ3VzdG9taXphdGlvbiA9IHtcbiAgbmFtZTogJ0FldGhlck5vdmljZScsXG4gIHNjaG9vbDogJ2VtYmVyJyxcbiAgcm9iZUNvbG9yOiAnIzJiNDdhOCcsXG4gIGhhdFN0eWxlOiAncG9pbnRlZCcsXG4gIHdlYXBvblN0eWxlOiAnc3RhZmYnLFxuICBza2luQ29sb3I6ICcjZjJjOWE2JyxcbiAgaGFpckNvbG9yOiAnIzNiMjQxNicsXG59O1xuXG5leHBvcnQgY29uc3QgUEVUX1NOQUNLUzogUGV0U25hY2tEZWZbXSA9IFtcbiAge1xuICAgIGlkOiAnc3Rhcl9iZXJyeScsXG4gICAgbmFtZTogJ1N0YXJsaWdodCBCZXJyeScsXG4gICAgcmFyaXR5OiAnQ29tbW9uJyxcbiAgICBjb3N0R29sZDogNzUsXG4gICAgeHBCb251czogMjgsXG4gICAgcG93ZXJHYWluOiAxLFxuICAgIGd1YXJkR2FpbjogMSxcbiAgICBjcml0R2FpbjogMSxcbiAgICBwaXBHYWluOiAwLFxuICAgIGRlc2NyaXB0aW9uOiAnU3dlZXQgbHVtaW5vdXMgYmVycmllcyB0aGF0IGdyYW50IHN0ZWFkeSBQZXQgWFAgYW5kIGJhbGFuY2VkIFBvd2VyLCBHdWFyZCwgYW5kIENyaXQuJyxcbiAgICBjb2xvcjogJyMzOGJkZjgnLFxuICB9LFxuICB7XG4gICAgaWQ6ICdlbWJlcl9iaXNjdWl0JyxcbiAgICBuYW1lOiAnRW1iZXIgQmlzY3VpdCcsXG4gICAgcmFyaXR5OiAnQXJjYW5lJyxcbiAgICBjb3N0R29sZDogMTg1LFxuICAgIHhwQm9udXM6IDU4LFxuICAgIHBvd2VyR2FpbjogMixcbiAgICBndWFyZEdhaW46IDEsXG4gICAgY3JpdEdhaW46IDIsXG4gICAgcGlwR2FpbjogMSxcbiAgICBkZXNjcmlwdGlvbjogJ1NwaWNlZCBoZWFydGgtYmFrZWQgdHJlYXRzIHRoYXQgc3VwZXJjaGFyZ2Ugb2ZmZW5zaXZlIFBvd2VyLCBDcml0LCBhbmQgUGlwIE1hc3RlcnkuJyxcbiAgICBjb2xvcjogJyNmZjZiMzUnLFxuICB9LFxuICB7XG4gICAgaWQ6ICdhZXRoZXJfdGFydCcsXG4gICAgbmFtZTogJ0FldGhlciBUYXJ0JyxcbiAgICByYXJpdHk6ICdNeXRoaWMnLFxuICAgIGNvc3RHb2xkOiA0MjAsXG4gICAgeHBCb251czogMTE1LFxuICAgIHBvd2VyR2FpbjogMyxcbiAgICBndWFyZEdhaW46IDMsXG4gICAgY3JpdEdhaW46IDIsXG4gICAgcGlwR2FpbjogMixcbiAgICBkZXNjcmlwdGlvbjogJ0V4cXVpc2l0ZSBzcGlyZS1pbmZ1c2VkIGRlbGljYWN5IGdyYW50aW5nIG1hc3NpdmUgUGV0IFhQIGFuZCBtYWpvciBwZXJtYW5lbnQgc3RhdCBib29zdHMuJyxcbiAgICBjb2xvcjogJyNmNGNjNmMnLFxuICB9LFxuXTtcblxuZXhwb3J0IGNvbnN0IFBFVF9TTkFDS19NQVA6IFJlY29yZDxQZXRTbmFja0lkLCBQZXRTbmFja0RlZj4gPSBPYmplY3QuZnJvbUVudHJpZXMoXG4gIFBFVF9TTkFDS1MubWFwKChzKSA9PiBbcy5pZCwgc10pXG4pIGFzIFJlY29yZDxQZXRTbmFja0lkLCBQZXRTbmFja0RlZj47XG5cbmV4cG9ydCBjb25zdCBNT1VOVF9ERUZTOiBNb3VudERlZltdID0gW1xuICB7XG4gICAgaWQ6ICdmbHlpbmdfY2FycGV0JyxcbiAgICBuYW1lOiAnQXN0cmFsIEZseWluZyBDYXJwZXQnLFxuICAgIG1vZGVsTmFtZTogJ01vdW50Q2FycGV0JyxcbiAgICBjYXRlZ29yeTogJ0hvdmVyaW5nIEFydGlmYWN0JyxcbiAgICBzcGVlZE11bHRpcGxpZXI6IDEuNTUsXG4gICAganVtcEJvb3N0OiAwLjQsXG4gICAgcmlkZXJIZWlnaHQ6IDAuNjgsXG4gICAgdHJhaWxDb2xvcjogMHhmNGNjNmMsXG4gICAgZGVzY3JpcHRpb246ICdBbiBvcm5hdGUgZW5jaGFudGVkIHJ1ZyB3b3ZlbiB3aXRoIHNreS1ydW5lcy4gSG92ZXJzIHNtb290aGx5IGFib3ZlIHRoZSBncm91bmQgYXQgKzU1JSBzcGVlZC4nLFxuICB9LFxuICB7XG4gICAgaWQ6ICdhc3RyYWxfc3RhZycsXG4gICAgbmFtZTogJ1N0YXJsaWdodCBTdGFnJyxcbiAgICBtb2RlbE5hbWU6ICdNb3VudFN0YWcnLFxuICAgIGNhdGVnb3J5OiAnRW5jaGFudGVkIEJlYXN0JyxcbiAgICBzcGVlZE11bHRpcGxpZXI6IDEuNzIsXG4gICAganVtcEJvb3N0OiAxLjMsXG4gICAgcmlkZXJIZWlnaHQ6IDEuMDgsXG4gICAgdHJhaWxDb2xvcjogMHg0Y2M5ZjAsXG4gICAgZGVzY3JpcHRpb246ICdBIGx1bWlub3VzIGNlbGVzdGlhbCBzdGFnIHdpdGggY3J5c3RhbGxpbmUgYW50bGVycy4gR2FsbG9wcyBhY3Jvc3MgcmVhbG1zIGF0ICs3MiUgc3BlZWQgd2l0aCBoaWdoZXIgbGVhcHMuJyxcbiAgICB1bmxvY2tHb2xkOiA0NTAsXG4gICAgdW5sb2NrRXNzZW5jZTogMTQsXG4gICAgdW5sb2NrUXVlc3RJZDogJ3Ffc3Rvcm1sb3JkX3Zhbmd1YXJkJyxcbiAgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBNT1VOVF9NQVA6IFJlY29yZDxNb3VudElkLCBNb3VudERlZj4gPSBPYmplY3QuZnJvbUVudHJpZXMoXG4gIE1PVU5UX0RFRlMubWFwKChtKSA9PiBbbS5pZCwgbV0pXG4pIGFzIFJlY29yZDxNb3VudElkLCBNb3VudERlZj47XG5cbmV4cG9ydCBjb25zdCBTUEVMTF9DQVJEUzogU3BlbGxDYXJkRGVmW10gPSBbXG4gIC8vID09PT09PT09PT09PT09PT09PT09PSBFTUJFUiBTQ0hPT0wgKDEwIGNhcmRzKSA9PT09PT09PT09PT09PT09PT09PT1cbiAge1xuICAgIGlkOiAnZW1iZXJfc3BhcmsnLFxuICAgIG5hbWU6ICdFbWJlciBTcGFyaycsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiAzNCxcbiAgICBkZXNjcmlwdGlvbjogJ0h1cmwgYSBzZWFyaW5nIHNwYXJrIGRlYWxpbmcgMzQgRW1iZXIgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2NpbmRlcl9sYW5jZScsXG4gICAgbmFtZTogJ0NpbmRlciBMYW5jZScsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDIsXG4gICAgYWNjdXJhY3k6IDg4LFxuICAgIHBvd2VyOiA2MixcbiAgICBkZXNjcmlwdGlvbjogJ0Nvbmp1cmUgYSBibGF6aW5nIHNwZWFyIGRlYWxpbmcgNjIgRW1iZXIgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2ZsYW1lX2JsYWRlJyxcbiAgICBuYW1lOiAnRmxhbWUgQmxhZGUnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAnYmxhZGUnLFxuICAgIHBpcENvc3Q6IDAsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNDAsXG4gICAgZGVzY3JpcHRpb246ICdJZ25pdGUgeW91ciBmb2N1czogKzQwJSBkYW1hZ2Ugb24geW91ciBuZXh0IGF0dGFjayBzcGVsbC4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzb2xhcl9mbGFyZScsXG4gICAgbmFtZTogJ1NvbGFyIEZsYXJlJyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNCxcbiAgICBhY2N1cmFjeTogODUsXG4gICAgcG93ZXI6IDEyOCxcbiAgICBkZXNjcmlwdGlvbjogJ1VubGVhc2ggYSByYWRpYW50IGRldG9uYXRpb24gZGVhbGluZyAxMjggRW1iZXIgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDMsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2NpbmRlcl9zd2VlcCcsXG4gICAgbmFtZTogJ0NpbmRlciBTd2VlcCcsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDg2LFxuICAgIHBvd2VyOiA3NixcbiAgICBhb2U6IHRydWUsXG4gICAgZGVzY3JpcHRpb246ICdTd2VlcCBBTEwgZW5lbWllcyBpbiByb2FyaW5nIGVtYmVycyBmb3IgNzYgRW1iZXIgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDQsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NlYXJpbmdfaGV4JyxcbiAgICBuYW1lOiAnU2VhcmluZyBIZXgnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAndHJhcCcsXG4gICAgcGlwQ29zdDogMCxcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA0NSxcbiAgICBkZXNjcmlwdGlvbjogJ0JyYW5kIHRoZSB0YXJnZXQgd2l0aCBmaXJlOiArNDUlIGRhbWFnZSBvbiB0aGUgbmV4dCBoaXQuJyxcbiAgICB1bmxvY2tMZXZlbDogNCxcbiAgfSxcbiAge1xuICAgIGlkOiAncGhvZW5peF9ub3ZhJyxcbiAgICBuYW1lOiAnUGhvZW5peCBOb3ZhJyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNSxcbiAgICBhY2N1cmFjeTogODYsXG4gICAgcG93ZXI6IDE3NSxcbiAgICBkZXNjcmlwdGlvbjogJ1N1bW1vbiBmaWVyeSB3aW5ncyBkZWFsaW5nIDE3NSBFbWJlciBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogNixcbiAgfSxcbiAge1xuICAgIGlkOiAnbWFnbWFfYnVsd2FyaycsXG4gICAgbmFtZTogJ01hZ21hIEJ1bHdhcmsnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAnd2FyZCcsXG4gICAgcGlwQ29zdDogMSxcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA2MCxcbiAgICBkZXNjcmlwdGlvbjogJ0hhcmRlbiBtb2x0ZW4gY3J1c3QgYXJvdW5kIHlvdSwgcmVkdWNpbmcgdGhlIG5leHQgYXR0YWNrIGJ5IDYwJS4nLFxuICAgIHVubG9ja0xldmVsOiA3LFxuICB9LFxuICB7XG4gICAgaWQ6ICdpbmZlcm5vX2Nhc2NhZGUnLFxuICAgIG5hbWU6ICdJbmZlcm5vIENhc2NhZGUnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA2LFxuICAgIGFjY3VyYWN5OiA4NSxcbiAgICBwb3dlcjogMTY1LFxuICAgIGFvZTogdHJ1ZSxcbiAgICBkZXNjcmlwdGlvbjogJ1JhaW4gdm9sY2FuaWMgbWV0ZW9ycyB1cG9uIEFMTCBmb2VzIGZvciAxNjUgRW1iZXIgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDgsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3N1bmZpcmVfemVuaXRoJyxcbiAgICBuYW1lOiAnU3VuZmlyZSBaZW5pdGgnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA3LFxuICAgIGFjY3VyYWN5OiA4OCxcbiAgICBwb3dlcjogMjY1LFxuICAgIGRlc2NyaXB0aW9uOiAnQ2FsbCBkb3duIGEgbWluaWF0dXJlIHN1biBkZWFsaW5nIDI2NSBjYXRhc3Ryb3BoaWMgRW1iZXIgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDksXG4gIH0sXG5cbiAgLy8gPT09PT09PT09PT09PT09PT09PT09IEZST1NUIFNDSE9PTCAoMTAgY2FyZHMpID09PT09PT09PT09PT09PT09PT09PVxuICB7XG4gICAgaWQ6ICdmcm9zdF9zaGFyZCcsXG4gICAgbmFtZTogJ0Zyb3N0IFNoYXJkJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogMSxcbiAgICBhY2N1cmFjeTogOTUsXG4gICAgcG93ZXI6IDMwLFxuICAgIGRlc2NyaXB0aW9uOiAnTGF1bmNoIGFuIGljeSBzcGxpbnRlciBkZWFsaW5nIDMwIEZyb3N0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdnbGFjaWVyX2xhbmNlJyxcbiAgICBuYW1lOiAnR2xhY2llciBMYW5jZScsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDIsXG4gICAgYWNjdXJhY3k6IDkwLFxuICAgIHBvd2VyOiA1NixcbiAgICBkZXNjcmlwdGlvbjogJ0ltcGFsZSB0aGUgZm9lIHdpdGggNTYgRnJvc3QgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2Zyb3N0X2JhcnJpZXInLFxuICAgIG5hbWU6ICdGcm9zdCBCYXJyaWVyJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ3dhcmQnLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNTUsXG4gICAgZGVzY3JpcHRpb246ICdXZWF2ZSBhIGNyeXN0YWxsaW5lIHdhcmQgYWJzb3JiaW5nIDU1JSBvZiB0aGUgbmV4dCBhdHRhY2suJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAnYmxpenphcmRfc3BpcmUnLFxuICAgIG5hbWU6ICdCbGl6emFyZCBTcGlyZScsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDQsXG4gICAgYWNjdXJhY3k6IDg4LFxuICAgIHBvd2VyOiAxMTgsXG4gICAgZGVzY3JpcHRpb246ICdEcm9wIGEgZnJlZXppbmcgc3BpcmUgZGVhbGluZyAxMTggRnJvc3QgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDMsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3JpbWVfYmxhZGUnLFxuICAgIG5hbWU6ICdSaW1lIEJsYWRlJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDQwLFxuICAgIGRlc2NyaXB0aW9uOiAnQ29hdCB5b3VyIHN0YWZmIGluIGdsYWNpYWwgcnVuZXM6ICs0MCUgbmV4dCBhdHRhY2sgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2Zyb3N0Yml0ZV9nYWxlJyxcbiAgICBuYW1lOiAnRnJvc3RiaXRlIEdhbGUnLFxuICAgIHNjaG9vbDogJ2Zyb3N0JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAzLFxuICAgIGFjY3VyYWN5OiA5MCxcbiAgICBwb3dlcjogNjgsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnQmxhc3QgQUxMIGVuZW1pZXMgd2l0aCBzbGljaW5nIGhhaWwgZm9yIDY4IEZyb3N0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdwZXJtYWZyb3N0X3RyYXAnLFxuICAgIG5hbWU6ICdQZXJtYWZyb3N0IFRyYXAnLFxuICAgIHNjaG9vbDogJ2Zyb3N0JyxcbiAgICB0eXBlOiAndHJhcCcsXG4gICAgcGlwQ29zdDogMCxcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA0NSxcbiAgICBkZXNjcmlwdGlvbjogJ0NoaWxsIHRoZSBmb2UgYnJpdHRsZTogKzQ1JSBkYW1hZ2UgdGFrZW4gb24gdGhlIG5leHQgaGl0LicsXG4gICAgdW5sb2NrTGV2ZWw6IDUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2dsYWNpYWxfZm9ydHJlc3MnLFxuICAgIG5hbWU6ICdHbGFjaWFsIEZvcnRyZXNzJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ3dhcmQnLFxuICAgIHBpcENvc3Q6IDIsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNzUsXG4gICAgYm9udXNIZWFsOiAzNSxcbiAgICBkZXNjcmlwdGlvbjogJ1JhaXNlIGEgLTc1JSBJY2UgV2FyZCBhbmQgcmVzdG9yZSAzNSBIZWFsdGguJyxcbiAgICB1bmxvY2tMZXZlbDogNyxcbiAgfSxcbiAge1xuICAgIGlkOiAnYXZhbGFuY2hlX3N1cmdlJyxcbiAgICBuYW1lOiAnQXZhbGFuY2hlIFN1cmdlJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNixcbiAgICBhY2N1cmFjeTogODgsXG4gICAgcG93ZXI6IDE1MixcbiAgICBhb2U6IHRydWUsXG4gICAgZGVzY3JpcHRpb246ICdCdXJ5IEFMTCBlbmVtaWVzIGJlbmVhdGggYSBnbGFjaWVyIGZvciAxNTIgRnJvc3QgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDgsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2Fic29sdXRlX3plcm8nLFxuICAgIG5hbWU6ICdBYnNvbHV0ZSBaZXJvJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNyxcbiAgICBhY2N1cmFjeTogOTIsXG4gICAgcG93ZXI6IDI0MCxcbiAgICBib251c1dhcmQ6IDQ1LFxuICAgIGRlc2NyaXB0aW9uOiAnRGVhbCAyNDAgRnJvc3QgZGFtYWdlIGFuZCBmb3JtIGEgLTQ1JSBGcm9zdCBXYXJkLicsXG4gICAgdW5sb2NrTGV2ZWw6IDksXG4gIH0sXG5cbiAgLy8gPT09PT09PT09PT09PT09PT09PT09IFRFTVBFU1QgU0NIT09MICgxMCBjYXJkcykgPT09PT09PT09PT09PT09PT09PT09XG4gIHtcbiAgICBpZDogJ3ZvbHRfam9sdCcsXG4gICAgbmFtZTogJ1ZvbHQgSm9sdCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogMSxcbiAgICBhY2N1cmFjeTogODQsXG4gICAgcG93ZXI6IDQwLFxuICAgIGRlc2NyaXB0aW9uOiAnQ3JhY2tsaW5nIGJvbHQgZGVhbGluZyA0MCBUZW1wZXN0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdnYWxlX3N0cmlrZScsXG4gICAgbmFtZTogJ0dhbGUgU3RyaWtlJyxcbiAgICBzY2hvb2w6ICd0ZW1wZXN0JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAyLFxuICAgIGFjY3VyYWN5OiA4MixcbiAgICBwb3dlcjogNzIsXG4gICAgZGVzY3JpcHRpb246ICdGaWVyY2Ugc3Rvcm0gYmxhc3QgZGVhbGluZyA3MiBUZW1wZXN0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICd0aHVuZGVyX2NyZXN0JyxcbiAgICBuYW1lOiAnVGh1bmRlciBDcmVzdCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNCxcbiAgICBhY2N1cmFjeTogODAsXG4gICAgcG93ZXI6IDE0NSxcbiAgICBkZXNjcmlwdGlvbjogJ0NhbGwgZG93biByb2FyaW5nIGxpZ2h0bmluZyBmb3IgMTQ1IFRlbXBlc3QgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDMsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3N0b3JtX2NoYXJnZScsXG4gICAgbmFtZTogJ1N0b3JtIENoYXJnZScsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDQ1LFxuICAgIGRlc2NyaXB0aW9uOiAnT3ZlcmNoYXJnZSB5b3VyIG5leHQgc3BlbGwgZm9yICs0NSUgYXR0YWNrIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdjaGFpbl9saWdodG5pbmcnLFxuICAgIG5hbWU6ICdDaGFpbiBMaWdodG5pbmcnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDg1LFxuICAgIHBvd2VyOiA4NixcbiAgICBhb2U6IHRydWUsXG4gICAgZGVzY3JpcHRpb246ICdBcmNpbmcgY3JhZy1ib2x0cyBoaXQgQUxMIGVuZW1pZXMgZm9yIDg2IFRlbXBlc3QgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDQsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3N0YXRpY19zbmFyZScsXG4gICAgbmFtZTogJ1N0YXRpYyBTbmFyZScsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ3RyYXAnLFxuICAgIHBpcENvc3Q6IDAsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNDUsXG4gICAgZGVzY3JpcHRpb246ICdNYWduZXRpemUgdGhlIHRhcmdldDogKzQ1JSBkYW1hZ2Ugb24gdGhlIG5leHQgaGl0LicsXG4gICAgdW5sb2NrTGV2ZWw6IDQsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3N0b3JtX2NhdGFjbHlzbScsXG4gICAgbmFtZTogJ1N0b3JtIENhdGFjbHlzbScsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNSxcbiAgICBhY2N1cmFjeTogODAsXG4gICAgcG93ZXI6IDE5NSxcbiAgICBkZXNjcmlwdGlvbjogJ1NoYXR0ZXIgdGhlIGFyZW5hIHdpdGggMTk1IFRlbXBlc3QgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDYsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2N5Y2xvbmVfdmVpbCcsXG4gICAgbmFtZTogJ0N5Y2xvbmUgVmVpbCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ3dhcmQnLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNTUsXG4gICAgZHJhd0NhcmRzOiAxLFxuICAgIGRlc2NyaXB0aW9uOiAnU3BpbiB1cCBhIC01NSUgd2luZCB3YXJkIGFuZCBkcmF3IDEgZXh0cmEgY2FyZC4nLFxuICAgIHVubG9ja0xldmVsOiA3LFxuICB9LFxuICB7XG4gICAgaWQ6ICd0ZW1wZXN0X21hZWxzdHJvbScsXG4gICAgbmFtZTogJ1RlbXBlc3QgTWFlbHN0cm9tJyxcbiAgICBzY2hvb2w6ICd0ZW1wZXN0JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA2LFxuICAgIGFjY3VyYWN5OiA4MixcbiAgICBwb3dlcjogMTgwLFxuICAgIGFvZTogdHJ1ZSxcbiAgICBkZXNjcmlwdGlvbjogJ0VuZ3VsZiBBTEwgZm9lcyBpbiBhIHRodW5kZXJvdXMgdm9ydGV4IGZvciAxODAgVGVtcGVzdCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogOCxcbiAgfSxcbiAge1xuICAgIGlkOiAnc2t5YnJlYWtlcl93cmF0aCcsXG4gICAgbmFtZTogJ1NreWJyZWFrZXIgV3JhdGgnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDcsXG4gICAgYWNjdXJhY3k6IDg0LFxuICAgIHBvd2VyOiAyOTAsXG4gICAgZGVzY3JpcHRpb246ICdTcGxpdCB0aGUgaGVhdmVucyB3aXRoIDI5MCBkZXZhc3RhdGluZyBUZW1wZXN0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAxMCxcbiAgfSxcblxuICAvLyA9PT09PT09PT09PT09PT09PT09PT0gVkVSREFOVCBTQ0hPT0wgKDEwIGNhcmRzKSA9PT09PT09PT09PT09PT09PT09PT1cbiAge1xuICAgIGlkOiAnYnJpYXJfYm9sdCcsXG4gICAgbmFtZTogJ0JyaWFyIEJvbHQnLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDk1LFxuICAgIHBvd2VyOiAzMCxcbiAgICBkZXNjcmlwdGlvbjogJ0xhc2ggd2l0aCBsaXZpbmcgdGhvcm5zIGRlYWxpbmcgMzAgVmVyZGFudCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAndmVyZGFudF9tZW5kJyxcbiAgICBuYW1lOiAnVmVyZGFudCBNZW5kJyxcbiAgICBzY2hvb2w6ICd2ZXJkYW50JyxcbiAgICB0eXBlOiAnaGVhbCcsXG4gICAgcGlwQ29zdDogMixcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA2OCxcbiAgICBkZXNjcmlwdGlvbjogJ0NoYW5uZWwgZW1lcmFsZCBibG9vbSB0byByZXN0b3JlIDY4IEhlYWx0aC4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzeWx2YW5fd3JhdGgnLFxuICAgIG5hbWU6ICdTeWx2YW4gV3JhdGgnLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiA4OCxcbiAgICBkZXNjcmlwdGlvbjogJ1N1bW1vbiBhbmNpZW50IHJvb3RzIGRlYWxpbmcgODggVmVyZGFudCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMyxcbiAgfSxcbiAge1xuICAgIGlkOiAndGhvcm5fYmxlc3NpbmcnLFxuICAgIG5hbWU6ICdUaG9ybiBCbGVzc2luZycsXG4gICAgc2Nob29sOiAndmVyZGFudCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDQwLFxuICAgIGRlc2NyaXB0aW9uOiAnSW5mdXNlIHlvdXIgbWFnaWMgd2l0aCB3aWxkIHZpZ29yOiArNDAlIG5leHQgYXR0YWNrIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdyZW5ld2FsX2Jsb29tJyxcbiAgICBuYW1lOiAnUmVuZXdhbCBCbG9vbScsXG4gICAgc2Nob29sOiAndmVyZGFudCcsXG4gICAgdHlwZTogJ2hlYWwnLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogMTE1LFxuICAgIGRlc2NyaXB0aW9uOiAnUmFkaWFudCBmb3Jlc3QgbGlnaHQgcmVzdG9yaW5nIDExNSBIZWFsdGguJyxcbiAgICB1bmxvY2tMZXZlbDogNCxcbiAgfSxcbiAge1xuICAgIGlkOiAnYnJhbWJsZV93YXZlJyxcbiAgICBuYW1lOiAnQnJhbWJsZSBXYXZlJyxcbiAgICBzY2hvb2w6ICd2ZXJkYW50JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAzLFxuICAgIGFjY3VyYWN5OiA5MixcbiAgICBwb3dlcjogNzAsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnRXJ1cHQgcmF6b3IgdmluZXMgdW5kZXIgQUxMIGVuZW1pZXMgZm9yIDcwIFZlcmRhbnQgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDQsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3Nwb3JlX2hleCcsXG4gICAgbmFtZTogJ1Nwb3JlIEhleCcsXG4gICAgc2Nob29sOiAndmVyZGFudCcsXG4gICAgdHlwZTogJ3RyYXAnLFxuICAgIHBpcENvc3Q6IDAsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNDAsXG4gICAgZGVzY3JpcHRpb246ICdXZWFrZW4gdGhlIGZvZSB3aXRoIGdsb3dpbmcgc3BvcmVzOiArNDAlIG5leHQgaGl0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA1LFxuICB9LFxuICB7XG4gICAgaWQ6ICdpcm9uYmFya19zYW5jdHVhcnknLFxuICAgIG5hbWU6ICdJcm9uYmFyayBTYW5jdHVhcnknLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdoZWFsJyxcbiAgICBwaXBDb3N0OiA0LFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDE0NSxcbiAgICBib251c1dhcmQ6IDQ1LFxuICAgIGRlc2NyaXB0aW9uOiAnUmVzdG9yZSAxNDUgSGVhbHRoIGFuZCB3ZWF2ZSBhIC00NSUgcHJvdGVjdGl2ZSBiYXJrIHdhcmQuJyxcbiAgICB1bmxvY2tMZXZlbDogNyxcbiAgfSxcbiAge1xuICAgIGlkOiAnZWxkZXJ3b29kX3N0YW1wZWRlJyxcbiAgICBuYW1lOiAnRWxkZXJ3b29kIFN0YW1wZWRlJyxcbiAgICBzY2hvb2w6ICd2ZXJkYW50JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA2LFxuICAgIGFjY3VyYWN5OiA5MixcbiAgICBwb3dlcjogMTU1LFxuICAgIGFvZTogdHJ1ZSxcbiAgICBkZXNjcmlwdGlvbjogJ1N1bW1vbiBmb3Jlc3Qgc3Bpcml0cyBjcnVzaGluZyBBTEwgZm9lcyBmb3IgMTU1IFZlcmRhbnQgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDgsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3dvcmxkdHJlZV9yZWJpcnRoJyxcbiAgICBuYW1lOiAnV29ybGR0cmVlIFJlYmlydGgnLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdoZWFsJyxcbiAgICBwaXBDb3N0OiA1LFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDI0MCxcbiAgICBib251c1dhcmQ6IDU1LFxuICAgIGRlc2NyaXB0aW9uOiAnQ2hhbm5lbCBwcmltYWwgbGlmZSB0byByZXN0b3JlIDI0MCBIZWFsdGggYW5kIHJhaXNlIGEgLTU1JSB3YXJkLicsXG4gICAgdW5sb2NrTGV2ZWw6IDksXG4gIH0sXG5cbiAgLy8gPT09PT09PT09PT09PT09PT09PT09IEFTVFJBTCAmIFVOSVFVRSBCT1NTIFNQRUxMUyAoMTIgY2FyZHMpID09PT09PT09PT09PT09PT09PT09PVxuICB7XG4gICAgaWQ6ICdhcmNhbmVfYmxhZGUnLFxuICAgIG5hbWU6ICdBcmNhbmUgQmxhZGUnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDM1LFxuICAgIGRlc2NyaXB0aW9uOiAnRW5jaGFudCB5b3Vyc2VsZjogKzM1JSBkYW1hZ2Ugb24geW91ciBuZXh0IGF0dGFjayBzcGVsbC4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzaGF0dGVyX2hleCcsXG4gICAgbmFtZTogJ1NoYXR0ZXIgSGV4JyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICd0cmFwJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDM1LFxuICAgIGRlc2NyaXB0aW9uOiAnUGxhY2UgYSB0cmFwIG9uIHRoZSBmb2U6ICszNSUgZGFtYWdlIG9uIHRoZSBuZXh0IGhpdC4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdhZWdpc193YXJkJyxcbiAgICBuYW1lOiAnQWVnaXMgV2FyZCcsXG4gICAgc2Nob29sOiAnYXN0cmFsJyxcbiAgICB0eXBlOiAnd2FyZCcsXG4gICAgcGlwQ29zdDogMCxcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA0NSxcbiAgICBkZXNjcmlwdGlvbjogJ1JhaXNlIGEgc2hpbW1lcmluZyB3YXJkIHJlZHVjaW5nIHRoZSBuZXh0IGF0dGFjayBieSA0NSUuJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAnbWFuYV9jb25kdWl0JyxcbiAgICBuYW1lOiAnTWFuYSBDb25kdWl0JyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICd1dGlsaXR5JyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDAsXG4gICAgZ3JhbnRQaXBzOiAyLFxuICAgIGRyYXdDYXJkczogMSxcbiAgICBkZXNjcmlwdGlvbjogJ0NoYW5uZWwgc3BpcmUgbGV5LWxpbmVzOiBnYWluIDIgQXJjYW5lIFBpcHMgYW5kIGRyYXcgMSBjYXJkLicsXG4gICAgdW5sb2NrTGV2ZWw6IDMsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2FzdHJhbF9tZXRlb3InLFxuICAgIG5hbWU6ICdBc3RyYWwgTWV0ZW9yJyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiA5NixcbiAgICBkZXNjcmlwdGlvbjogJ0Ryb3AgYSBzdGFybGl0IGNvbWV0IGRlYWxpbmcgOTYgQXN0cmFsIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdhZXRoZXJfc3VyZ2UnLFxuICAgIG5hbWU6ICdBZXRoZXIgU3VyZ2UnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAxLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDU1LFxuICAgIGRlc2NyaXB0aW9uOiAnU3VwZXJjaGFyZ2UgeW91ciBmb2N1czogKzU1JSBkYW1hZ2Ugb24geW91ciBuZXh0IGF0dGFjayBzcGVsbC4nLFxuICAgIHVubG9ja0xldmVsOiA0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdzdGFyZmFsbF9iYXJyYWdlJyxcbiAgICBuYW1lOiAnU3RhcmZhbGwgQmFycmFnZScsXG4gICAgc2Nob29sOiAnYXN0cmFsJyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA0LFxuICAgIGFjY3VyYWN5OiA5MixcbiAgICBwb3dlcjogMTA1LFxuICAgIGFvZTogdHJ1ZSxcbiAgICBkZXNjcmlwdGlvbjogJ1Nob3dlciBBTEwgZW5lbWllcyB3aXRoIGZhbGxpbmcgc3RhcnMgZm9yIDEwNSBBc3RyYWwgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2NlbGVzdGlhbF9pbnNpZ2h0JyxcbiAgICBuYW1lOiAnQ2VsZXN0aWFsIEluc2lnaHQnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ3V0aWxpdHknLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogMCxcbiAgICBncmFudFBpcHM6IDIsXG4gICAgZHJhd0NhcmRzOiAyLFxuICAgIGJvbnVzV2FyZDogMzUsXG4gICAgZGVzY3JpcHRpb246ICdHYWluIDIgUGlwcywgZHJhdyAyIGNhcmRzLCBhbmQgd2VhdmUgYSAtMzUlIEFzdHJhbCBXYXJkLicsXG4gICAgdW5sb2NrTGV2ZWw6IDcsXG4gIH0sXG5cbiAgLy8gLS0tIFVOSVFVRSBTQ0FMSU5HIFJJVkFMIEJPU1MgUkVXQVJEIFNQRUxMUyAtLS1cbiAge1xuICAgIGlkOiAncml2YWxfZWNsaXBzZScsXG4gICAgbmFtZTogJ0VjbGlwc2UgR3Jhc3AnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNCxcbiAgICBhY2N1cmFjeTogOTQsXG4gICAgcG93ZXI6IDE1MCxcbiAgICBib251c0hlYWw6IDU1LFxuICAgIGRlc2NyaXB0aW9uOiAnRGVhbCAxNTAgQXN0cmFsIGRhbWFnZSBhbmQgc2lwaG9uIDU1IEhlYWx0aCBmcm9tIHRoZSBmb2UuJyxcbiAgICB1bmxvY2tMZXZlbDogOTksXG4gICAgdW5sb2NrU291cmNlOiAnc2NhbGluZ19ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IGEgU2NhbGluZyBSaXZhbCBXaXphcmQgQm9zcycsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2FzdHJhbF9zdXBlcm5vdmEnLFxuICAgIG5hbWU6ICdBc3RyYWwgU3VwZXJub3ZhJyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDUsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiAxNjUsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnRGV0b25hdGUgYSBzdGFyIGNvcmUgaGl0dGluZyBBTEwgZW5lbWllcyBmb3IgMTY1IEFzdHJhbCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogOTksXG4gICAgdW5sb2NrU291cmNlOiAnc2NhbGluZ19ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IDIgU2NhbGluZyBSaXZhbCBXaXphcmQgQm9zc2VzJyxcbiAgfSxcblxuICAvLyAtLS0gVU5JUVVFIEZJTkFMIDQtUkVBTE0gQk9TUyBSRVdBUkQgU1BFTExTIC0tLVxuICB7XG4gICAgaWQ6ICdjYXRhY2x5c21fc2luZ3VsYXJpdHknLFxuICAgIG5hbWU6ICdDYXRhY2x5c20gU2luZ3VsYXJpdHknLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNixcbiAgICBhY2N1cmFjeTogOTUsXG4gICAgcG93ZXI6IDI0NSxcbiAgICBhb2U6IHRydWUsXG4gICAgZGVzY3JpcHRpb246ICdDb2xsYXBzZSBhIGNvc21pYyByaWZ0IG9uIEFMTCBlbmVtaWVzIGZvciAyNDUgQXN0cmFsIGRhbWFnZSEnLFxuICAgIHVubG9ja0xldmVsOiA5OSxcbiAgICB1bmxvY2tTb3VyY2U6ICdmaW5hbF9ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IHRoZSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24nLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzb3ZlcmVpZ25fYWVnaXMnLFxuICAgIG5hbWU6IFwiU292ZXJlaWduJ3MgQWVnaXNcIixcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICd1dGlsaXR5JyxcbiAgICBwaXBDb3N0OiAyLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDY1LFxuICAgIGJvbnVzSGVhbDogMTQwLFxuICAgIGJvbnVzV2FyZDogNzAsXG4gICAgZ3JhbnRQaXBzOiAxLFxuICAgIGRlc2NyaXB0aW9uOiAnUmVzdG9yZSAxNDAgSFAsIHJhaXNlIGEgLTcwJSBXYXJkLCBhbmQgZ2FpbiAxIFBvd2VyIFBpcC4nLFxuICAgIHVubG9ja0xldmVsOiA5OSxcbiAgICB1bmxvY2tTb3VyY2U6ICdmaW5hbF9ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IHRoZSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24nLFxuICB9LFxuXTtcblxuZXhwb3J0IGNvbnN0IENBUkRfTUFQOiBSZWNvcmQ8c3RyaW5nLCBTcGVsbENhcmREZWY+ID0gT2JqZWN0LmZyb21FbnRyaWVzKFxuICBTUEVMTF9DQVJEUy5tYXAoKGMpID0+IFtjLmlkLCBjXSlcbik7XG5cbmV4cG9ydCBjb25zdCBHRUFSX0lURU1TOiBHZWFySXRlbURlZltdID0gW1xuICAvLyBTdGFydGVyIEdlYXJcbiAgeyBpZDogJ2hhdF9ub3ZpY2UnLCBuYW1lOiAnTm92aWNlIEFldGhlciBDYXAnLCBzbG90OiAnaGF0JywgcmFyaXR5OiAnQ29tbW9uJywgYm9udXNIcDogMTAsIGJvbnVzU3BlbGxQb3dlcjogMiwgYm9udXNQb3dlclBpcDogMiwgYm9udXNEZWZlbnNlOiAyIH0sXG4gIHsgaWQ6ICdyb2JlX25vdmljZScsIG5hbWU6ICdJbml0aWF0ZSBBY2FkZW15IFJvYmUnLCBzbG90OiAncm9iZScsIHJhcml0eTogJ0NvbW1vbicsIGJvbnVzSHA6IDIwLCBib251c1NwZWxsUG93ZXI6IDMsIGJvbnVzUG93ZXJQaXA6IDIsIGJvbnVzRGVmZW5zZTogMyB9LFxuICB7IGlkOiAnYm9vdHNfbm92aWNlJywgbmFtZTogJ0NvdXJ0eWFyZCBTdHJpZGVycycsIHNsb3Q6ICdib290cycsIHJhcml0eTogJ0NvbW1vbicsIGJvbnVzSHA6IDEwLCBib251c1NwZWxsUG93ZXI6IDAsIGJvbnVzUG93ZXJQaXA6IDMsIGJvbnVzRGVmZW5zZTogMiB9LFxuICB7IGlkOiAnc3RhZmZfbm92aWNlJywgbmFtZTogJ09ha3dvb2QgRm9jdXMgU3RhZmYnLCBzbG90OiAnc3RhZmYnLCByYXJpdHk6ICdDb21tb24nLCBib251c0hwOiA1LCBib251c1NwZWxsUG93ZXI6IDUsIGJvbnVzUG93ZXJQaXA6IDQsIGJvbnVzRGVmZW5zZTogMCB9LFxuICB7IGlkOiAndG9tZV9ub3ZpY2UnLCBuYW1lOiAnUHJpbWVyIG9mIFNwYXJrcycsIHNsb3Q6ICd0b21lJywgcmFyaXR5OiAnQ29tbW9uJywgYm9udXNIcDogNSwgYm9udXNTcGVsbFBvd2VyOiA0LCBib251c1Bvd2VyUGlwOiA0LCBib251c0RlZmVuc2U6IDAgfSxcblxuICAvLyBBcmNhbmUgVGllciAoRHJvcHMgJiBDcmFmdGFibGUpXG4gIHsgaWQ6ICdoYXRfd2lsZHMnLCBuYW1lOiAnV2hpc3BlcmluZyBDcm93bicsIHNsb3Q6ICdoYXQnLCByYXJpdHk6ICdBcmNhbmUnLCBib251c0hwOiAyOCwgYm9udXNTcGVsbFBvd2VyOiA4LCBib251c1Bvd2VyUGlwOiA2LCBib251c0RlZmVuc2U6IDUsIGNyYWZ0R29sZDogMTgwLCBjcmFmdEVzc2VuY2U6IDggfSxcbiAgeyBpZDogJ3JvYmVfd2lsZHMnLCBuYW1lOiAnU3lsdmFuIFdlYXZlciBNYW50bGUnLCBzbG90OiAncm9iZScsIHJhcml0eTogJ0FyY2FuZScsIGJvbnVzSHA6IDQ4LCBib251c1NwZWxsUG93ZXI6IDEwLCBib251c1Bvd2VyUGlwOiA2LCBib251c0RlZmVuc2U6IDcsIGNyYWZ0R29sZDogMjUwLCBjcmFmdEVzc2VuY2U6IDExLCByb2JlVGludDogJyMxZjdhNGMnIH0sXG4gIHsgaWQ6ICdib290c193aWxkcycsIG5hbWU6ICdHYWxlLVN0ZXAgQm9vdHMnLCBzbG90OiAnYm9vdHMnLCByYXJpdHk6ICdBcmNhbmUnLCBib251c0hwOiAyNCwgYm9udXNTcGVsbFBvd2VyOiA1LCBib251c1Bvd2VyUGlwOiA4LCBib251c0RlZmVuc2U6IDQsIGNyYWZ0R29sZDogMTY1LCBjcmFmdEVzc2VuY2U6IDggfSxcbiAgeyBpZDogJ3N0YWZmX2FzdHJhbCcsIG5hbWU6ICdTdGFybGlnaHQgU3BpcmUgU3RhZmYnLCBzbG90OiAnc3RhZmYnLCByYXJpdHk6ICdBcmNhbmUnLCBib251c0hwOiAxNSwgYm9udXNTcGVsbFBvd2VyOiAxNiwgYm9udXNQb3dlclBpcDogMTAsIGJvbnVzRGVmZW5zZTogMiwgY3JhZnRHb2xkOiAyOTAsIGNyYWZ0RXNzZW5jZTogMTIgfSxcbiAgeyBpZDogJ3RvbWVfcnVuZXMnLCBuYW1lOiAnQ29kZXggb2YgdGhlIFNoYXR0ZXJlZCBTcGlyZScsIHNsb3Q6ICd0b21lJywgcmFyaXR5OiAnQXJjYW5lJywgYm9udXNIcDogMTgsIGJvbnVzU3BlbGxQb3dlcjogMTQsIGJvbnVzUG93ZXJQaXA6IDEyLCBib251c0RlZmVuc2U6IDMsIGNyYWZ0R29sZDogMjcwLCBjcmFmdEVzc2VuY2U6IDExIH0sXG5cbiAgLy8gVGVtcGVzdCBDcmFncyBUaWVyIChBcmNhbmUgLyBNeXRoaWMgU3Rvcm0gUmVsaWNzKVxuICB7IGlkOiAnaGF0X3RlbXBlc3QnLCBuYW1lOiAnU3Rvcm1jYWxsZXIgRGlhZGVtJywgc2xvdDogJ2hhdCcsIHJhcml0eTogJ0FyY2FuZScsIGJvbnVzSHA6IDQwLCBib251c1NwZWxsUG93ZXI6IDEzLCBib251c1Bvd2VyUGlwOiA5LCBib251c0RlZmVuc2U6IDcsIGNyYWZ0R29sZDogMzYwLCBjcmFmdEVzc2VuY2U6IDE1IH0sXG4gIHsgaWQ6ICdyb2JlX3RlbXBlc3QnLCBuYW1lOiAnVGVtcGVzdCBTb3ZlcmVpZ24gTWFudGxlJywgc2xvdDogJ3JvYmUnLCByYXJpdHk6ICdNeXRoaWMnLCBib251c0hwOiA3MCwgYm9udXNTcGVsbFBvd2VyOiAxOCwgYm9udXNQb3dlclBpcDogMTAsIGJvbnVzRGVmZW5zZTogMTAsIGNyYWZ0R29sZDogNTIwLCBjcmFmdEVzc2VuY2U6IDIwLCByb2JlVGludDogJyMyYjNlN2EnIH0sXG4gIHsgaWQ6ICdib290c190ZW1wZXN0JywgbmFtZTogJ0Nsb3Vkc3RyaWRlciBHcmVhdmVzJywgc2xvdDogJ2Jvb3RzJywgcmFyaXR5OiAnQXJjYW5lJywgYm9udXNIcDogMzIsIGJvbnVzU3BlbGxQb3dlcjogOCwgYm9udXNQb3dlclBpcDogMTEsIGJvbnVzRGVmZW5zZTogNiwgY3JhZnRHb2xkOiAzMjAsIGNyYWZ0RXNzZW5jZTogMTQgfSxcbiAgeyBpZDogJ3N0YWZmX3RlbXBlc3QnLCBuYW1lOiAnRnVsbWluYXRpb24gQ29uZHVpdCcsIHNsb3Q6ICdzdGFmZicsIHJhcml0eTogJ015dGhpYycsIGJvbnVzSHA6IDI0LCBib251c1NwZWxsUG93ZXI6IDIzLCBib251c1Bvd2VyUGlwOiAxNCwgYm9udXNEZWZlbnNlOiAzLCBjcmFmdEdvbGQ6IDU2MCwgY3JhZnRFc3NlbmNlOiAyMiB9LFxuXG4gIC8vIE15dGhpYyBUaWVyIChPYnNpZGlhbiBTcGlyZSAmIEJvc3MpXG4gIHsgaWQ6ICdoYXRfYXJjaG9uJywgbmFtZTogJ0RpYWRlbSBvZiB0aGUgQXJjaG9uJywgc2xvdDogJ2hhdCcsIHJhcml0eTogJ015dGhpYycsIGJvbnVzSHA6IDU1LCBib251c1NwZWxsUG93ZXI6IDE2LCBib251c1Bvd2VyUGlwOiAxMiwgYm9udXNEZWZlbnNlOiA5LCBjcmFmdEdvbGQ6IDU0MCwgY3JhZnRFc3NlbmNlOiAyMiB9LFxuICB7IGlkOiAncm9iZV9hcmNob24nLCBuYW1lOiAnT2JzaWRpYW4gU292ZXJlaWduIFZlc3RtZW50cycsIHNsb3Q6ICdyb2JlJywgcmFyaXR5OiAnTXl0aGljJywgYm9udXNIcDogODUsIGJvbnVzU3BlbGxQb3dlcjogMjAsIGJvbnVzUG93ZXJQaXA6IDEyLCBib251c0RlZmVuc2U6IDEyLCBjcmFmdEdvbGQ6IDY4MCwgY3JhZnRFc3NlbmNlOiAyNiwgcm9iZVRpbnQ6ICcjNDgyNDc1JyB9LFxuICB7IGlkOiAnYm9vdHNfYXJjaG9uJywgbmFtZTogJ1JpZnR3YWxrZXIgR3JlYXZlcycsIHNsb3Q6ICdib290cycsIHJhcml0eTogJ015dGhpYycsIGJvbnVzSHA6IDQyLCBib251c1NwZWxsUG93ZXI6IDEwLCBib251c1Bvd2VyUGlwOiAxNCwgYm9udXNEZWZlbnNlOiA4LCBjcmFmdEdvbGQ6IDQ4MCwgY3JhZnRFc3NlbmNlOiAxOSB9LFxuICB7IGlkOiAnc3RhZmZfYXJjaG9uJywgbmFtZTogJ1NjZXB0ZXIgb2YgQ29zbWljIEZpcmUnLCBzbG90OiAnc3RhZmYnLCByYXJpdHk6ICdNeXRoaWMnLCBib251c0hwOiAzMCwgYm9udXNTcGVsbFBvd2VyOiAyOCwgYm9udXNQb3dlclBpcDogMTYsIGJvbnVzRGVmZW5zZTogNCwgY3JhZnRHb2xkOiA3ODAsIGNyYWZ0RXNzZW5jZTogMzAgfSxcbiAgeyBpZDogJ3RvbWVfYXJjaG9uJywgbmFtZTogJ0dyaW1vaXJlIG9mIEVuZGxlc3MgU3RhcnMnLCBzbG90OiAndG9tZScsIHJhcml0eTogJ015dGhpYycsIGJvbnVzSHA6IDM1LCBib251c1NwZWxsUG93ZXI6IDI1LCBib251c1Bvd2VyUGlwOiAxOCwgYm9udXNEZWZlbnNlOiA1LCBjcmFmdEdvbGQ6IDc0MCwgY3JhZnRFc3NlbmNlOiAyOCB9LFxuXTtcblxuZXhwb3J0IGNvbnN0IEdFQVJfTUFQOiBSZWNvcmQ8c3RyaW5nLCBHZWFySXRlbURlZj4gPSBPYmplY3QuZnJvbUVudHJpZXMoXG4gIEdFQVJfSVRFTVMubWFwKChnKSA9PiBbZy5pZCwgZ10pXG4pO1xuXG5leHBvcnQgY29uc3QgRU5FTVlfVEVNUExBVEVTOiBSZWNvcmQ8c3RyaW5nLCBFbmVteVRlbXBsYXRlPiA9IHtcbiAgY291cnR5YXJkX2dvbGVtOiB7XG4gICAgaWQ6ICdjb3VydHlhcmRfZ29sZW0nLFxuICAgIG5hbWU6ICdNb3NzYm91bmQgR29sZW0nLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15R29sZW0nLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIG1heEhwOiAyMTAsXG4gICAgbGV2ZWw6IDEsXG4gICAgeHBSZXdhcmQ6IDI4LFxuICAgIGdvbGRSZXdhcmQ6IDE0LFxuICAgIGVzc2VuY2VSZXdhcmQ6IDEsXG4gICAgcGV0WHBSZXdhcmQ6IDE2LFxuICAgIGRyb3BHZWFySWRzOiBbJ2Jvb3RzX3dpbGRzJywgJ2hhdF93aWxkcyddLFxuICAgIGRlY2tJZHM6IFsnYnJpYXJfYm9sdCcsICdzeWx2YW5fd3JhdGgnLCAndGhvcm5fYmxlc3NpbmcnLCAnYWVnaXNfd2FyZCcsICd2ZXJkYW50X21lbmQnXSxcbiAgICBzbmFja0Ryb3BJZDogJ3N0YXJfYmVycnknLFxuICB9LFxuICB3aWxkc193aXNwOiB7XG4gICAgaWQ6ICd3aWxkc193aXNwJyxcbiAgICBuYW1lOiAnUmlmdCBQaGFudG9tJyxcbiAgICBtb2RlbE5hbWU6ICdFbmVteVdpc3AnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIG1heEhwOiAzMzAsXG4gICAgbGV2ZWw6IDMsXG4gICAgeHBSZXdhcmQ6IDQ1LFxuICAgIGdvbGRSZXdhcmQ6IDIyLFxuICAgIGVzc2VuY2VSZXdhcmQ6IDEsXG4gICAgcGV0WHBSZXdhcmQ6IDI0LFxuICAgIGRyb3BHZWFySWRzOiBbJ3N0YWZmX2FzdHJhbCcsICd0b21lX3J1bmVzJywgJ3JvYmVfd2lsZHMnXSxcbiAgICBkZWNrSWRzOiBbJ3ZvbHRfam9sdCcsICdnYWxlX3N0cmlrZScsICd0aHVuZGVyX2NyZXN0JywgJ3N0b3JtX2NoYXJnZScsICdzdGF0aWNfc25hcmUnLCAnY3ljbG9uZV92ZWlsJ10sXG4gICAgc25hY2tEcm9wSWQ6ICdzdGFyX2JlcnJ5JyxcbiAgfSxcbiAgd2lsZHNfZ29sZW06IHtcbiAgICBpZDogJ3dpbGRzX2dvbGVtJyxcbiAgICBuYW1lOiAnQnJhbWJsZSBTZW50aW5lbCcsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlHb2xlbScsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIG1heEhwOiA0MTAsXG4gICAgbGV2ZWw6IDQsXG4gICAgeHBSZXdhcmQ6IDU4LFxuICAgIGdvbGRSZXdhcmQ6IDI4LFxuICAgIGVzc2VuY2VSZXdhcmQ6IDEsXG4gICAgcGV0WHBSZXdhcmQ6IDI4LFxuICAgIGRyb3BHZWFySWRzOiBbJ3JvYmVfd2lsZHMnLCAnaGF0X3dpbGRzJywgJ2Jvb3RzX3dpbGRzJ10sXG4gICAgZGVja0lkczogWydmcm9zdF9zaGFyZCcsICdnbGFjaWVyX2xhbmNlJywgJ2JsaXp6YXJkX3NwaXJlJywgJ2Zyb3N0X2JhcnJpZXInLCAncmltZV9ibGFkZScsICdwZXJtYWZyb3N0X3RyYXAnXSxcbiAgICBzbmFja0Ryb3BJZDogJ2VtYmVyX2Jpc2N1aXQnLFxuICB9LFxuICBvYnNpZGlhbl9hY29seXRlOiB7XG4gICAgaWQ6ICdvYnNpZGlhbl9hY29seXRlJyxcbiAgICBuYW1lOiAnT2JzaWRpYW4gQWNvbHl0ZScsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlSaXZhbCcsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIG1heEhwOiA2MjAsXG4gICAgbGV2ZWw6IDcsXG4gICAgeHBSZXdhcmQ6IDkyLFxuICAgIGdvbGRSZXdhcmQ6IDQyLFxuICAgIGVzc2VuY2VSZXdhcmQ6IDIsXG4gICAgcGV0WHBSZXdhcmQ6IDQyLFxuICAgIGRyb3BHZWFySWRzOiBbJ2Jvb3RzX2FyY2hvbicsICdoYXRfYXJjaG9uJywgJ3RvbWVfYXJjaG9uJ10sXG4gICAgZGVja0lkczogWydjaW5kZXJfbGFuY2UnLCAnc29sYXJfZmxhcmUnLCAncGhvZW5peF9ub3ZhJywgJ2ZsYW1lX2JsYWRlJywgJ3NlYXJpbmdfaGV4JywgJ21hZ21hX2J1bHdhcmsnXSxcbiAgICBzbmFja0Ryb3BJZDogJ2VtYmVyX2Jpc2N1aXQnLFxuICB9LFxuICBhcmNob25fYm9zczoge1xuICAgIGlkOiAnYXJjaG9uX2Jvc3MnLFxuICAgIG5hbWU6ICdBcmNob24gTWFsYWtvcicsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlSaXZhbCcsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIG1heEhwOiAxMDgwLFxuICAgIGxldmVsOiA4LFxuICAgIGlzQm9zczogdHJ1ZSxcbiAgICB4cFJld2FyZDogMTc1LFxuICAgIGdvbGRSZXdhcmQ6IDkwLFxuICAgIGVzc2VuY2VSZXdhcmQ6IDQsXG4gICAgcGV0WHBSZXdhcmQ6IDc1LFxuICAgIGRyb3BHZWFySWRzOiBbJ3N0YWZmX2FyY2hvbicsICdyb2JlX2FyY2hvbiddLFxuICAgIGRlY2tJZHM6IFsnc29sYXJfZmxhcmUnLCAncGhvZW5peF9ub3ZhJywgJ2luZmVybm9fY2FzY2FkZScsICdmbGFtZV9ibGFkZScsICdhZXRoZXJfc3VyZ2UnLCAnc2VhcmluZ19oZXgnLCAnbWFnbWFfYnVsd2FyaycsICdyZW5ld2FsX2Jsb29tJ10sXG4gICAgc25hY2tEcm9wSWQ6ICdhZXRoZXJfdGFydCcsXG4gIH0sXG4gIHRlbXBlc3RfZWxlbWVudGFsOiB7XG4gICAgaWQ6ICd0ZW1wZXN0X2VsZW1lbnRhbCcsXG4gICAgbmFtZTogJ0dhbGVib3VuZCBFbGVtZW50YWwnLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15U3Rvcm1FbGVtZW50YWwnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIG1heEhwOiA1MTAsXG4gICAgbGV2ZWw6IDUsXG4gICAgeHBSZXdhcmQ6IDc0LFxuICAgIGdvbGRSZXdhcmQ6IDM1LFxuICAgIGVzc2VuY2VSZXdhcmQ6IDIsXG4gICAgcGV0WHBSZXdhcmQ6IDM1LFxuICAgIGRyb3BHZWFySWRzOiBbJ2hhdF90ZW1wZXN0JywgJ2Jvb3RzX3RlbXBlc3QnXSxcbiAgICBkZWNrSWRzOiBbJ2dhbGVfc3RyaWtlJywgJ2NoYWluX2xpZ2h0bmluZycsICd0aHVuZGVyX2NyZXN0JywgJ3N0b3JtX2NoYXJnZScsICdzdGF0aWNfc25hcmUnLCAnY3ljbG9uZV92ZWlsJ10sXG4gICAgc25hY2tEcm9wSWQ6ICdlbWJlcl9iaXNjdWl0JyxcbiAgfSxcbiAgZnJvc3RfZHJpZnRlcjoge1xuICAgIGlkOiAnZnJvc3RfZHJpZnRlcicsXG4gICAgbmFtZTogJ0dsYWNpZXIgV3JhaXRoJyxcbiAgICBtb2RlbE5hbWU6ICdFbmVteVdpc3AnLFxuICAgIHNjaG9vbDogJ2Zyb3N0JyxcbiAgICBtYXhIcDogNDcwLFxuICAgIGxldmVsOiA1LFxuICAgIHhwUmV3YXJkOiA2OCxcbiAgICBnb2xkUmV3YXJkOiAzMixcbiAgICBlc3NlbmNlUmV3YXJkOiAxLFxuICAgIHBldFhwUmV3YXJkOiAzMixcbiAgICBkcm9wR2VhcklkczogWydib290c190ZW1wZXN0JywgJ3RvbWVfcnVuZXMnXSxcbiAgICBkZWNrSWRzOiBbJ2dsYWNpZXJfbGFuY2UnLCAnYmxpenphcmRfc3BpcmUnLCAnZ2xhY2lhbF9mb3J0cmVzcycsICdyaW1lX2JsYWRlJywgJ3Blcm1hZnJvc3RfdHJhcCddLFxuICAgIHNuYWNrRHJvcElkOiAnc3Rhcl9iZXJyeScsXG4gIH0sXG4gIHN0b3JtbG9yZF9ib3NzOiB7XG4gICAgaWQ6ICdzdG9ybWxvcmRfYm9zcycsXG4gICAgbmFtZTogJ1N0b3JtbG9yZCBWYWVsaXMnLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15U3Rvcm1FbGVtZW50YWwnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIG1heEhwOiA4ODAsXG4gICAgbGV2ZWw6IDcsXG4gICAgaXNCb3NzOiB0cnVlLFxuICAgIHhwUmV3YXJkOiAxNTAsXG4gICAgZ29sZFJld2FyZDogNzUsXG4gICAgZXNzZW5jZVJld2FyZDogMyxcbiAgICBwZXRYcFJld2FyZDogNjUsXG4gICAgZHJvcEdlYXJJZHM6IFsnc3RhZmZfdGVtcGVzdCcsICdyb2JlX3RlbXBlc3QnXSxcbiAgICBkZWNrSWRzOiBbJ2NoYWluX2xpZ2h0bmluZycsICd0aHVuZGVyX2NyZXN0JywgJ3N0b3JtX2NhdGFjbHlzbScsICdzdG9ybV9jaGFyZ2UnLCAnYWV0aGVyX3N1cmdlJywgJ2N5Y2xvbmVfdmVpbCcsICdzdGF0aWNfc25hcmUnXSxcbiAgICBzbmFja0Ryb3BJZDogJ2FldGhlcl90YXJ0JyxcbiAgfSxcblxuICAvLyAtLS0gU0NBTElORyBST0FNSU5HIFdJWkFSRCBCT1NTIC0tLVxuICBzY2FsaW5nX3JpdmFsX2Jvc3M6IHtcbiAgICBpZDogJ3NjYWxpbmdfcml2YWxfYm9zcycsXG4gICAgbmFtZTogJ1JpdmFsIE1hZ2lzdGVyIFZleCcsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlSaXZhbCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgbWF4SHA6IDQyMCwgLy8gZHluYW1pY2FsbHkgc2NhbGVkIGF0IGJhdHRsZSBzdGFydFxuICAgIGxldmVsOiAzLCAgIC8vIGR5bmFtaWNhbGx5IHNjYWxlZCBhdCBiYXR0bGUgc3RhcnRcbiAgICBpc0Jvc3M6IHRydWUsXG4gICAgaXNTY2FsaW5nQm9zczogdHJ1ZSxcbiAgICB4cFJld2FyZDogMTIwLFxuICAgIGdvbGRSZXdhcmQ6IDY1LFxuICAgIGVzc2VuY2VSZXdhcmQ6IDMsXG4gICAgcGV0WHBSZXdhcmQ6IDU1LFxuICAgIGRyb3BHZWFySWRzOiBbJ3RvbWVfcnVuZXMnLCAnaGF0X3RlbXBlc3QnLCAnYm9vdHNfYXJjaG9uJywgJ3RvbWVfYXJjaG9uJ10sXG4gICAgZGVja0lkczogWydjaW5kZXJfbGFuY2UnLCAnZ2FsZV9zdHJpa2UnLCAnc29sYXJfZmxhcmUnLCAnYXJjYW5lX2JsYWRlJywgJ2Zyb3N0X2JhcnJpZXInLCAnYXN0cmFsX21ldGVvciddLFxuICAgIHJld2FyZENhcmRJZHM6IFsncml2YWxfZWNsaXBzZScsICdhc3RyYWxfc3VwZXJub3ZhJ10sXG4gICAgc25hY2tEcm9wSWQ6ICdlbWJlcl9iaXNjdWl0JyxcbiAgfSxcblxuICAvLyAtLS0gRklOQUwgNC1SRUFMTSBFTkRHQU1FIEJPU1MgKyAyIE1JTklPTlMgLS0tXG4gIGNhdGFjbHlzbV9zb3ZlcmVpZ246IHtcbiAgICBpZDogJ2NhdGFjbHlzbV9zb3ZlcmVpZ24nLFxuICAgIG5hbWU6ICdHcmFuZCBBcmNobWFnZSBaZXBoeXJvcycsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlSaXZhbCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgbWF4SHA6IDE2NTAsXG4gICAgbGV2ZWw6IDEwLFxuICAgIGlzQm9zczogdHJ1ZSxcbiAgICBpc0ZpbmFsQm9zczogdHJ1ZSxcbiAgICBtaW5pb25zOiBbJ3NvdmVyZWlnbl9taW5pb25fZW1iZXInLCAnc292ZXJlaWduX21pbmlvbl9mcm9zdCddLFxuICAgIHhwUmV3YXJkOiAzNDAsXG4gICAgZ29sZFJld2FyZDogMjIwLFxuICAgIGVzc2VuY2VSZXdhcmQ6IDgsXG4gICAgcGV0WHBSZXdhcmQ6IDE0MCxcbiAgICBkcm9wR2VhcklkczogWydzdGFmZl9hcmNob24nLCAncm9iZV9hcmNob24nLCAndG9tZV9hcmNob24nLCAnaGF0X2FyY2hvbiddLFxuICAgIGRlY2tJZHM6IFsndGh1bmRlcl9jcmVzdCcsICdzdG9ybV9jYXRhY2x5c20nLCAnc2t5YnJlYWtlcl93cmF0aCcsICdhZXRoZXJfc3VyZ2UnLCAnc3RhdGljX3NuYXJlJywgJ2dsYWNpYWxfZm9ydHJlc3MnLCAnaXJvbmJhcmtfc2FuY3R1YXJ5JywgJ3N0YXJmYWxsX2JhcnJhZ2UnXSxcbiAgICByZXdhcmRDYXJkSWRzOiBbJ2NhdGFjbHlzbV9zaW5ndWxhcml0eScsICdzb3ZlcmVpZ25fYWVnaXMnXSxcbiAgICBzbmFja0Ryb3BJZDogJ2FldGhlcl90YXJ0JyxcbiAgfSxcbiAgc292ZXJlaWduX21pbmlvbl9lbWJlcjoge1xuICAgIGlkOiAnc292ZXJlaWduX21pbmlvbl9lbWJlcicsXG4gICAgbmFtZTogJ0NpbmRlciBXZWF2ZXInLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15V2lzcCcsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIG1heEhwOiA1NDAsXG4gICAgbGV2ZWw6IDgsXG4gICAgeHBSZXdhcmQ6IDAsXG4gICAgZ29sZFJld2FyZDogMCxcbiAgICBlc3NlbmNlUmV3YXJkOiAwLFxuICAgIHBldFhwUmV3YXJkOiAwLFxuICAgIGRyb3BHZWFySWRzOiBbXSxcbiAgICBkZWNrSWRzOiBbJ2NpbmRlcl9sYW5jZScsICdzb2xhcl9mbGFyZScsICdwaG9lbml4X25vdmEnLCAnZmxhbWVfYmxhZGUnLCAnc2VhcmluZ19oZXgnLCAnbWFnbWFfYnVsd2FyayddLFxuICB9LFxuICBzb3ZlcmVpZ25fbWluaW9uX2Zyb3N0OiB7XG4gICAgaWQ6ICdzb3ZlcmVpZ25fbWluaW9uX2Zyb3N0JyxcbiAgICBuYW1lOiAnR2xhY2llciBXYXJkZW4nLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15U3Rvcm1FbGVtZW50YWwnLFxuICAgIHNjaG9vbDogJ2Zyb3N0JyxcbiAgICBtYXhIcDogNTgwLFxuICAgIGxldmVsOiA4LFxuICAgIHhwUmV3YXJkOiAwLFxuICAgIGdvbGRSZXdhcmQ6IDAsXG4gICAgZXNzZW5jZVJld2FyZDogMCxcbiAgICBwZXRYcFJld2FyZDogMCxcbiAgICBkcm9wR2VhcklkczogW10sXG4gICAgZGVja0lkczogWydnbGFjaWVyX2xhbmNlJywgJ2JsaXp6YXJkX3NwaXJlJywgJ2dsYWNpYWxfZm9ydHJlc3MnLCAncmltZV9ibGFkZScsICdwZXJtYWZyb3N0X3RyYXAnLCAncmVuZXdhbF9ibG9vbSddLFxuICB9LFxufTtcblxuZXhwb3J0IGNvbnN0IFFVRVNUX0RFRlM6IFF1ZXN0RGVmW10gPSBbXG4gIHtcbiAgICBpZDogJ3FfYWNhZGVteV90cmlhbCcsXG4gICAgdGl0bGU6ICdBY2FkZW15IEluaXRpYXRpb24nLFxuICAgIGdpdmVyTmFtZTogJ0FyY2htYWdlIEx5cmEnLFxuICAgIHJlYWxtOiAnc3VubGl0X2NvdXJ0eWFyZCcsXG4gICAgZGVzY3JpcHRpb246ICdQcm92ZSB5b3VyIHNwZWxsY3JhZnQgYnkgZGVmZWF0aW5nIDMgTW9zc2JvdW5kIEdvbGVtcyBwYXRyb2xsaW5nIHRoZSBvdXRlciBDb3VydHlhcmQuJyxcbiAgICBvYmplY3RpdmVUeXBlOiAnZGVmZWF0X2VuZW15JyxcbiAgICB0YXJnZXRJZDogJ2NvdXJ0eWFyZF9nb2xlbScsXG4gICAgdGFyZ2V0Q291bnQ6IDMsXG4gICAgcmV3YXJkWHA6IDQ1LFxuICAgIHJld2FyZEdvbGQ6IDMwLFxuICAgIHJld2FyZEVzc2VuY2U6IDEsXG4gICAgcmV3YXJkR2VhcklkOiAnaGF0X3dpbGRzJyxcbiAgICByZXdhcmRTbmFja0lkOiAnc3Rhcl9iZXJyeScsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAncV9hc3RyYWxfc2hhcmRzJyxcbiAgICB0aXRsZTogJ1NoYXJkcyBvZiB0aGUgU3BpcmUnLFxuICAgIGdpdmVyTmFtZTogJ0FydGlmaWNlciBPcmluJyxcbiAgICByZWFsbTogJ3N1bmxpdF9jb3VydHlhcmQnLFxuICAgIGRlc2NyaXB0aW9uOiAnR2F0aGVyIDQgZ2xvd2luZyBBc3RyYWwgU2hhcmRzIHNjYXR0ZXJlZCBhY3Jvc3MgdGhlIFN1bmxpdCBDb3VydHlhcmQsIFdoaXNwZXJpbmcgV2lsZHMsIG9yIFRlbXBlc3QgQ3JhZ3MuJyxcbiAgICBvYmplY3RpdmVUeXBlOiAnY29sbGVjdF9zaGFyZCcsXG4gICAgdGFyZ2V0SWQ6ICdhbnlfc2hhcmQnLFxuICAgIHRhcmdldENvdW50OiA0LFxuICAgIHJld2FyZFhwOiA1MCxcbiAgICByZXdhcmRHb2xkOiAzNSxcbiAgICByZXdhcmRFc3NlbmNlOiAyLFxuICAgIHJld2FyZFNuYWNrSWQ6ICdzdGFyX2JlcnJ5JyxcbiAgICByZXdhcmRTbmFja0NvdW50OiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdxX3dpbGRzX3BoYW50b21zJyxcbiAgICB0aXRsZTogJ0NhbG1pbmcgdGhlIFdoaXNwZXJpbmcgV2lsZHMnLFxuICAgIGdpdmVyTmFtZTogJ1JhbmdlciBTeWx2YScsXG4gICAgcmVhbG06ICd3aGlzcGVyaW5nX3dpbGRzJyxcbiAgICBkZXNjcmlwdGlvbjogJ0JhbmlzaCA0IFJpZnQgUGhhbnRvbXMgZGVzdGFiaWxpemluZyB0aGUgZW5jaGFudGVkIGZvcmVzdCBncm92ZS4nLFxuICAgIG9iamVjdGl2ZVR5cGU6ICdkZWZlYXRfZW5lbXknLFxuICAgIHRhcmdldElkOiAnd2lsZHNfd2lzcCcsXG4gICAgdGFyZ2V0Q291bnQ6IDQsXG4gICAgcmV3YXJkWHA6IDgwLFxuICAgIHJld2FyZEdvbGQ6IDU1LFxuICAgIHJld2FyZEVzc2VuY2U6IDIsXG4gICAgcmV3YXJkQ2FyZElkOiAnYWV0aGVyX3N1cmdlJyxcbiAgICByZXdhcmRTbmFja0lkOiAnZW1iZXJfYmlzY3VpdCcsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAncV90ZW1wZXN0X3N1cmdlJyxcbiAgICB0aXRsZTogJ1RhbWluZyB0aGUgVGVtcGVzdCBTdXJnZScsXG4gICAgZ2l2ZXJOYW1lOiAnVGVtcGVzdCBTZWVyIEthZWxlbicsXG4gICAgcmVhbG06ICd0ZW1wZXN0X2NyYWdzJyxcbiAgICBkZXNjcmlwdGlvbjogJ0RlZmVhdCA0IEdhbGVib3VuZCBFbGVtZW50YWxzIHN1cmdpbmcgYWNyb3NzIHRoZSBsaWdodG5pbmctc2NhcnJlZCBwbGF0ZWF1cyBvZiBUZW1wZXN0IENyYWdzLicsXG4gICAgb2JqZWN0aXZlVHlwZTogJ2RlZmVhdF9lbmVteScsXG4gICAgdGFyZ2V0SWQ6ICd0ZW1wZXN0X2VsZW1lbnRhbCcsXG4gICAgdGFyZ2V0Q291bnQ6IDQsXG4gICAgcmV3YXJkWHA6IDEwNSxcbiAgICByZXdhcmRHb2xkOiA3MCxcbiAgICByZXdhcmRFc3NlbmNlOiAzLFxuICAgIHJld2FyZENhcmRJZDogJ2NoYWluX2xpZ2h0bmluZycsXG4gICAgcmV3YXJkU25hY2tJZDogJ2VtYmVyX2Jpc2N1aXQnLFxuICAgIHJld2FyZFNuYWNrQ291bnQ6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3Ffc3Rvcm1sb3JkX3Zhbmd1YXJkJyxcbiAgICB0aXRsZTogJ0hlYXJ0IG9mIHRoZSBTdG9ybWxvcmQnLFxuICAgIGdpdmVyTmFtZTogJ1RlbXBlc3QgU2VlciBLYWVsZW4nLFxuICAgIHJlYWxtOiAndGVtcGVzdF9jcmFncycsXG4gICAgZGVzY3JpcHRpb246ICdBc2NlbmQgdG8gdGhlIG5vcnRoZXJuIGNyYWdzIG9mIFRlbXBlc3QgQ3JhZ3MgYW5kIGRlZmVhdCBTdG9ybWxvcmQgVmFlbGlzIHRvIGVhcm4gdGhlIFN0YXJsaWdodCBTdGFnIG1vdW50IScsXG4gICAgb2JqZWN0aXZlVHlwZTogJ2RlZmVhdF9ib3NzJyxcbiAgICB0YXJnZXRJZDogJ3N0b3JtbG9yZF9ib3NzJyxcbiAgICB0YXJnZXRDb3VudDogMSxcbiAgICByZXdhcmRYcDogMTUwLFxuICAgIHJld2FyZEdvbGQ6IDk1LFxuICAgIHJld2FyZEVzc2VuY2U6IDQsXG4gICAgcmV3YXJkTW91bnRJZDogJ2FzdHJhbF9zdGFnJyxcbiAgICByZXdhcmRTbmFja0lkOiAnYWV0aGVyX3RhcnQnLFxuICAgIHJld2FyZFNuYWNrQ291bnQ6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3Ffb2JzaWRpYW5fY3Jvd24nLFxuICAgIHRpdGxlOiAnQ3Jvd24gb2YgdGhlIE9ic2lkaWFuIFNwaXJlJyxcbiAgICBnaXZlck5hbWU6ICdBcmNobWFnZSBMeXJhJyxcbiAgICByZWFsbTogJ29ic2lkaWFuX3NwaXJlJyxcbiAgICBkZXNjcmlwdGlvbjogJ1RyYXZlbCB0aHJvdWdoIHRoZSBBc3RyYWwgU3BpcmUgcG9ydGFsIHRvIE9ic2lkaWFuIFNwaXJlIGFuZCBkZWZlYXQgQXJjaG9uIE1hbGFrb3IhJyxcbiAgICBvYmplY3RpdmVUeXBlOiAnZGVmZWF0X2Jvc3MnLFxuICAgIHRhcmdldElkOiAnYXJjaG9uX2Jvc3MnLFxuICAgIHRhcmdldENvdW50OiAxLFxuICAgIHJld2FyZFhwOiAxNzAsXG4gICAgcmV3YXJkR29sZDogMTEwLFxuICAgIHJld2FyZEVzc2VuY2U6IDUsXG4gICAgcmV3YXJkU25hY2tJZDogJ2FldGhlcl90YXJ0JyxcbiAgICByZXdhcmRTbmFja0NvdW50OiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdxX2NhdGFjbHlzbV9zb3ZlcmVpZ24nLFxuICAgIHRpdGxlOiAnVGhlIENhdGFjbHlzbWljIFNvdmVyZWlnbicsXG4gICAgZ2l2ZXJOYW1lOiAnQXJjaG1hZ2UgTHlyYScsXG4gICAgcmVhbG06ICdvYnNpZGlhbl9zcGlyZScsXG4gICAgZGVzY3JpcHRpb246ICdDb25mcm9udCBHcmFuZCBBcmNobWFnZSBaZXBoeXJvcyBhbmQgaGlzIHR3byBlbGVtZW50YWwgbWluaW9ucyBhdCB0aGUgbm9ydGhlcm4gU3BpcmUgQWx0YXIgaW4gT2JzaWRpYW4gU3BpcmUhJyxcbiAgICBvYmplY3RpdmVUeXBlOiAnZGVmZWF0X2Jvc3MnLFxuICAgIHRhcmdldElkOiAnY2F0YWNseXNtX3NvdmVyZWlnbicsXG4gICAgdGFyZ2V0Q291bnQ6IDEsXG4gICAgcmV3YXJkWHA6IDMwMCxcbiAgICByZXdhcmRHb2xkOiAyMDAsXG4gICAgcmV3YXJkRXNzZW5jZTogOCxcbiAgICByZXdhcmRDYXJkSWQ6ICdjYXRhY2x5c21fc2luZ3VsYXJpdHknLFxuICAgIHJld2FyZFNuYWNrSWQ6ICdhZXRoZXJfdGFydCcsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMixcbiAgfSxcbl07XG5cbmV4cG9ydCBpbnRlcmZhY2UgUmVhbG1Qb3J0YWxEZWYge1xuICBpZDogc3RyaW5nO1xuICBsYWJlbDogc3RyaW5nO1xuICB0YXJnZXRSZWFsbTogUmVhbG1JZDtcbiAgeDogbnVtYmVyO1xuICB6OiBudW1iZXI7XG4gIHJvdFk6IG51bWJlcjtcbiAgY29sb3I6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBSZWFsbU5wY0RlZiB7XG4gIGlkOiBzdHJpbmc7XG4gIG5hbWU6IHN0cmluZztcbiAgdGl0bGU6IHN0cmluZztcbiAgeDogbnVtYmVyO1xuICB6OiBudW1iZXI7XG4gIHJvYmVDb2xvcjogc3RyaW5nO1xuICBxdWVzdElkczogc3RyaW5nW107XG4gIGdyZWV0aW5nOiBzdHJpbmc7XG4gIGlzUGV0TWFzdGVyPzogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBSZWFsbUVuZW15U3Bhd24ge1xuICBpZDogc3RyaW5nO1xuICB0ZW1wbGF0ZUlkOiBzdHJpbmc7XG4gIHg6IG51bWJlcjtcbiAgejogbnVtYmVyO1xuICBwYXRyb2xSYWRpdXM6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBSZWFsbVNoYXJkU3Bhd24ge1xuICBpZDogc3RyaW5nO1xuICB4OiBudW1iZXI7XG4gIHo6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBSZWFsbUNvbmZpZyB7XG4gIGlkOiBSZWFsbUlkO1xuICBuYW1lOiBzdHJpbmc7XG4gIHN1YnRpdGxlOiBzdHJpbmc7XG4gIHRleHR1cmVQYXRoOiBzdHJpbmc7XG4gIHNreVplbml0aDogc3RyaW5nO1xuICBza3lIb3Jpem9uOiBzdHJpbmc7XG4gIHNreUdyb3VuZDogc3RyaW5nO1xuICBmb2dDb2xvcjogbnVtYmVyO1xuICBmb2dOZWFyOiBudW1iZXI7XG4gIGZvZ0ZhcjogbnVtYmVyO1xuICBoZW1pU2t5OiBudW1iZXI7XG4gIGhlbWlHcm91bmQ6IG51bWJlcjtcbiAgaGVtaUludGVuc2l0eTogbnVtYmVyO1xuICBzdW5Db2xvcjogbnVtYmVyO1xuICBzdW5JbnRlbnNpdHk6IG51bWJlcjtcbiAgc3Bhd25Qb3M6IHsgeDogbnVtYmVyOyB6OiBudW1iZXIgfTtcbiAgcG9ydGFsczogUmVhbG1Qb3J0YWxEZWZbXTtcbiAgbnBjczogUmVhbG1OcGNEZWZbXTtcbiAgZW5lbWllczogUmVhbG1FbmVteVNwYXduW107XG4gIHNoYXJkczogUmVhbG1TaGFyZFNwYXduW107XG4gIHRyZWVzOiBBcnJheTx7IHg6IG51bWJlcjsgejogbnVtYmVyOyBzY2FsZTogbnVtYmVyIH0+O1xuICB0b3dlcnM6IEFycmF5PHsgeDogbnVtYmVyOyB6OiBudW1iZXI7IHNjYWxlOiBudW1iZXI7IG1vbm9saXRoPzogYm9vbGVhbiB9PjtcbiAgc3Rvcm1TcGlyZXM/OiBBcnJheTx7IHg6IG51bWJlcjsgejogbnVtYmVyOyBzY2FsZTogbnVtYmVyIH0+O1xuICBjcmFnUm9ja3M/OiBBcnJheTx7IHg6IG51bWJlcjsgejogbnVtYmVyOyBzY2FsZTogbnVtYmVyIH0+O1xuICBoYXNGb3VudGFpbj86IGJvb2xlYW47XG4gIHBldFBhdmlsaW9uUG9zPzogeyB4OiBudW1iZXI7IHo6IG51bWJlciB9O1xuICBmaW5hbEJvc3NQb3M/OiB7IHg6IG51bWJlcjsgejogbnVtYmVyIH07XG59XG5cbmV4cG9ydCBjb25zdCBSRUFMTV9DT05GSUdTOiBSZWNvcmQ8UmVhbG1JZCwgUmVhbG1Db25maWc+ID0ge1xuICBzdW5saXRfY291cnR5YXJkOiB7XG4gICAgaWQ6ICdzdW5saXRfY291cnR5YXJkJyxcbiAgICBuYW1lOiAnU3VubGl0IENvdXJ0eWFyZCcsXG4gICAgc3VidGl0bGU6ICdBZXRoZXIgQWNhZGVteSBTYW5jdHVhcnknLFxuICAgIHRleHR1cmVQYXRoOiAnYXNzZXRzL3RleHR1cmVzL2NvdXJ0eWFyZF9zdG9uZS5wbmcnLFxuICAgIHNreVplbml0aDogJyMyYTVkYjAnLFxuICAgIHNreUhvcml6b246ICcjZjRjNTg3JyxcbiAgICBza3lHcm91bmQ6ICcjM2Q0ZjM4JyxcbiAgICBmb2dDb2xvcjogMHhkOWMyYTMsXG4gICAgZm9nTmVhcjogMzYsXG4gICAgZm9nRmFyOiA5NSxcbiAgICBoZW1pU2t5OiAweGZmZjNkNixcbiAgICBoZW1pR3JvdW5kOiAweDRiNWU0YSxcbiAgICBoZW1pSW50ZW5zaXR5OiAxLjQ1LFxuICAgIHN1bkNvbG9yOiAweGZmZjBjYyxcbiAgICBzdW5JbnRlbnNpdHk6IDIuNSxcbiAgICBzcGF3blBvczogeyB4OiAwLCB6OiAxMiB9LFxuICAgIGhhc0ZvdW50YWluOiB0cnVlLFxuICAgIHBldFBhdmlsaW9uUG9zOiB7IHg6IDEwLjUsIHo6IDIuNSB9LFxuICAgIHBvcnRhbHM6IFtcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfdG9fd2lsZHMnLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogV2hpc3BlcmluZyBXaWxkcycsXG4gICAgICAgIHRhcmdldFJlYWxtOiAnd2hpc3BlcmluZ193aWxkcycsXG4gICAgICAgIHg6IC0xNSxcbiAgICAgICAgejogLTEwLFxuICAgICAgICByb3RZOiAwLjY1LFxuICAgICAgICBjb2xvcjogMHg0YWRlODAsXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBpZDogJ3BvcnRhbF90b190ZW1wZXN0JyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IFRlbXBlc3QgQ3JhZ3MnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ3RlbXBlc3RfY3JhZ3MnLFxuICAgICAgICB4OiAwLFxuICAgICAgICB6OiAtMTQsXG4gICAgICAgIHJvdFk6IDAsXG4gICAgICAgIGNvbG9yOiAweDM4YmRmOCxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3RvX29ic2lkaWFuJyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IE9ic2lkaWFuIFNwaXJlJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICdvYnNpZGlhbl9zcGlyZScsXG4gICAgICAgIHg6IDE1LFxuICAgICAgICB6OiAtMTAsXG4gICAgICAgIHJvdFk6IC0wLjY1LFxuICAgICAgICBjb2xvcjogMHhiMzY2ZmYsXG4gICAgICB9LFxuICAgIF0sXG4gICAgbnBjczogW1xuICAgICAge1xuICAgICAgICBpZDogJ25wY19seXJhJyxcbiAgICAgICAgbmFtZTogJ0FyY2htYWdlIEx5cmEnLFxuICAgICAgICB0aXRsZTogJ0hlYWRtaXN0cmVzcyBvZiBBZXRoZXIgQWNhZGVteScsXG4gICAgICAgIHg6IC00LjIsXG4gICAgICAgIHo6IDUuNSxcbiAgICAgICAgcm9iZUNvbG9yOiAnIzNhNGViOCcsXG4gICAgICAgIHF1ZXN0SWRzOiBbJ3FfYWNhZGVteV90cmlhbCcsICdxX29ic2lkaWFuX2Nyb3duJywgJ3FfY2F0YWNseXNtX3NvdmVyZWlnbiddLFxuICAgICAgICBncmVldGluZzogJ1dlbGNvbWUgdG8gQWV0aGVyIEFjYWRlbXksIHlvdW5nIFNwZWxsd2VhdmVyISBNYXN0ZXIgdGhlIGZvdXIgcmVhbG1zLCB0cmFpbiB5b3VyIGNvbXBhbmlvbiBhdCB0aGUgUGV0IFBhdmlsaW9uLCBhbmQgcHJlcGFyZSB0byBmYWNlIHRoZSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24uJyxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAnbnBjX29yaW4nLFxuICAgICAgICBuYW1lOiAnQXJ0aWZpY2VyIE9yaW4nLFxuICAgICAgICB0aXRsZTogJ1JlbGljIENyYWZ0ZXInLFxuICAgICAgICB4OiA0LjUsXG4gICAgICAgIHo6IDUuMixcbiAgICAgICAgcm9iZUNvbG9yOiAnIzljNTIyMScsXG4gICAgICAgIHF1ZXN0SWRzOiBbJ3FfYXN0cmFsX3NoYXJkcyddLFxuICAgICAgICBncmVldGluZzogJ0JyaW5nIG1lIGdsb3dpbmcgQXN0cmFsIFNoYXJkcyBhbmQgSSBzaGFsbCBmb3JnZSB5b3UgcmVsaWNzIHdvcnRoeSBvZiB0aGUgU2hhdHRlcmVkIFJlYWxtcyEnLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgaWQ6ICducGNfcm93YW4nLFxuICAgICAgICBuYW1lOiAnUGV0IE1hc3RlciBSb3dhbicsXG4gICAgICAgIHRpdGxlOiAnU2FuY3R1YXJ5IFBldCBQYXZpbGlvbiBLZWVwZXInLFxuICAgICAgICB4OiAxMC41LFxuICAgICAgICB6OiAyLjUsXG4gICAgICAgIHJvYmVDb2xvcjogJyMwZTc0OTAnLFxuICAgICAgICBxdWVzdElkczogW10sXG4gICAgICAgIGdyZWV0aW5nOiAnV2VsY29tZSB0byB0aGUgUGV0IFRyYWluaW5nIFBhdmlsaW9uISBQbGF5IHRyYWluaW5nIG1pbmlnYW1lcyB3aXRoIHlvdXIgZmFtaWxpYXIgYW5kIGZlZWQgdGhlbSBQZXQgU25hY2tzIHRvIHVubG9jayBwZXJtYW5lbnQgYmF0dGxlIHN0YXRzLicsXG4gICAgICAgIGlzUGV0TWFzdGVyOiB0cnVlLFxuICAgICAgfSxcbiAgICBdLFxuICAgIGVuZW1pZXM6IFtcbiAgICAgIHsgaWQ6ICdzY19nb2xlbV8xJywgdGVtcGxhdGVJZDogJ2NvdXJ0eWFyZF9nb2xlbScsIHg6IC0xNiwgejogNiwgcGF0cm9sUmFkaXVzOiA0LjUgfSxcbiAgICAgIHsgaWQ6ICdzY19nb2xlbV8yJywgdGVtcGxhdGVJZDogJ2NvdXJ0eWFyZF9nb2xlbScsIHg6IDE4LCB6OiAxMCwgcGF0cm9sUmFkaXVzOiA0LjAgfSxcbiAgICAgIHsgaWQ6ICdzY19nb2xlbV8zJywgdGVtcGxhdGVJZDogJ2NvdXJ0eWFyZF9nb2xlbScsIHg6IC0xNCwgejogLTE5LCBwYXRyb2xSYWRpdXM6IDQuNSB9LFxuICAgIF0sXG4gICAgc2hhcmRzOiBbXG4gICAgICB7IGlkOiAnc2hhcmRfc2NfMScsIHg6IC0xMSwgejogMTQgfSxcbiAgICAgIHsgaWQ6ICdzaGFyZF9zY18yJywgeDogMTIsIHo6IDEzIH0sXG4gICAgXSxcbiAgICB0cmVlczogW1xuICAgICAgeyB4OiAtMjIsIHo6IDE0LCBzY2FsZTogMS4xNSB9LFxuICAgICAgeyB4OiAyMiwgejogMTQsIHNjYWxlOiAxLjIgfSxcbiAgICAgIHsgeDogLTI0LCB6OiAtNCwgc2NhbGU6IDEuMCB9LFxuICAgICAgeyB4OiAyNCwgejogLTQsIHNjYWxlOiAxLjEgfSxcbiAgICAgIHsgeDogLTEyLCB6OiAtMjQsIHNjYWxlOiAxLjI1IH0sXG4gICAgICB7IHg6IDEyLCB6OiAtMjQsIHNjYWxlOiAxLjE1IH0sXG4gICAgXSxcbiAgICB0b3dlcnM6IFtcbiAgICAgIHsgeDogLTI0LCB6OiAtMjIsIHNjYWxlOiAxLjEgfSxcbiAgICAgIHsgeDogMjQsIHo6IC0yMiwgc2NhbGU6IDEuMSB9LFxuICAgICAgeyB4OiAwLCB6OiAtMjgsIHNjYWxlOiAxLjI1IH0sXG4gICAgXSxcbiAgfSxcblxuICB3aGlzcGVyaW5nX3dpbGRzOiB7XG4gICAgaWQ6ICd3aGlzcGVyaW5nX3dpbGRzJyxcbiAgICBuYW1lOiAnV2hpc3BlcmluZyBXaWxkcycsXG4gICAgc3VidGl0bGU6ICdFbmNoYW50ZWQgRW1lcmFsZCBHcm92ZScsXG4gICAgdGV4dHVyZVBhdGg6ICdhc3NldHMvdGV4dHVyZXMvd2lsZHNfZ3Jhc3MucG5nJyxcbiAgICBza3laZW5pdGg6ICcjMTQ0MjRkJyxcbiAgICBza3lIb3Jpem9uOiAnIzZlZDRiOCcsXG4gICAgc2t5R3JvdW5kOiAnIzFhMzgyYicsXG4gICAgZm9nQ29sb3I6IDB4NWViOGE0LFxuICAgIGZvZ05lYXI6IDMwLFxuICAgIGZvZ0ZhcjogODUsXG4gICAgaGVtaVNreTogMHhjMmZmZWMsXG4gICAgaGVtaUdyb3VuZDogMHgyNjRkMzYsXG4gICAgaGVtaUludGVuc2l0eTogMS40NSxcbiAgICBzdW5Db2xvcjogMHhkOWZmZTgsXG4gICAgc3VuSW50ZW5zaXR5OiAyLjIsXG4gICAgc3Bhd25Qb3M6IHsgeDogMCwgejogMTQgfSxcbiAgICBwb3J0YWxzOiBbXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3dpbGRzX2NvdXJ0eWFyZCcsXG4gICAgICAgIGxhYmVsOiAnUG9ydGFsOiBTdW5saXQgQ291cnR5YXJkJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICdzdW5saXRfY291cnR5YXJkJyxcbiAgICAgICAgeDogMCxcbiAgICAgICAgejogMjEsXG4gICAgICAgIHJvdFk6IE1hdGguUEksXG4gICAgICAgIGNvbG9yOiAweGY0Y2M2YyxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3dpbGRzX3RlbXBlc3QnLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogVGVtcGVzdCBDcmFncycsXG4gICAgICAgIHRhcmdldFJlYWxtOiAndGVtcGVzdF9jcmFncycsXG4gICAgICAgIHg6IDE1LFxuICAgICAgICB6OiAtMTQsXG4gICAgICAgIHJvdFk6IC0wLjYsXG4gICAgICAgIGNvbG9yOiAweDM4YmRmOCxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3dpbGRzX29ic2lkaWFuJyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IE9ic2lkaWFuIFNwaXJlJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICdvYnNpZGlhbl9zcGlyZScsXG4gICAgICAgIHg6IC0xNCxcbiAgICAgICAgejogLTE2LFxuICAgICAgICByb3RZOiAwLjU1LFxuICAgICAgICBjb2xvcjogMHhiMzY2ZmYsXG4gICAgICB9LFxuICAgIF0sXG4gICAgbnBjczogW1xuICAgICAge1xuICAgICAgICBpZDogJ25wY19zeWx2YScsXG4gICAgICAgIG5hbWU6ICdSYW5nZXIgU3lsdmEnLFxuICAgICAgICB0aXRsZTogJ0tlZXBlciBvZiB0aGUgR3JvdmUnLFxuICAgICAgICB4OiAtNC41LFxuICAgICAgICB6OiAxMCxcbiAgICAgICAgcm9iZUNvbG9yOiAnIzFmN2E0YycsXG4gICAgICAgIHF1ZXN0SWRzOiBbJ3Ffd2lsZHNfcGhhbnRvbXMnXSxcbiAgICAgICAgZ3JlZXRpbmc6ICdUaGUgYW5jaWVudCB0cmVlcyB3aGlzcGVyIG9mIFJpZnQgUGhhbnRvbXMgZHJpZnRpbmcgb3V0IGZyb20gdGhlIFNwaXJlIHRlYXJzLiBUcmVhZCBjYXJlZnVsbHkhJyxcbiAgICAgIH0sXG4gICAgXSxcbiAgICBlbmVtaWVzOiBbXG4gICAgICB7IGlkOiAnd3dfd2lzcF8xJywgdGVtcGxhdGVJZDogJ3dpbGRzX3dpc3AnLCB4OiAtMTMsIHo6IC0yLCBwYXRyb2xSYWRpdXM6IDUgfSxcbiAgICAgIHsgaWQ6ICd3d193aXNwXzInLCB0ZW1wbGF0ZUlkOiAnd2lsZHNfd2lzcCcsIHg6IDEzLCB6OiAtNCwgcGF0cm9sUmFkaXVzOiA1IH0sXG4gICAgICB7IGlkOiAnd3dfZ29sZW1fMScsIHRlbXBsYXRlSWQ6ICd3aWxkc19nb2xlbScsIHg6IDAsIHo6IC0xMCwgcGF0cm9sUmFkaXVzOiA0LjUgfSxcbiAgICBdLFxuICAgIHNoYXJkczogW1xuICAgICAgeyBpZDogJ3NoYXJkX3d3XzEnLCB4OiAtMTYsIHo6IDEwIH0sXG4gICAgICB7IGlkOiAnc2hhcmRfd3dfMicsIHg6IDE2LCB6OiA4IH0sXG4gICAgICB7IGlkOiAnc2hhcmRfd3dfMycsIHg6IDksIHo6IC0xNCB9LFxuICAgIF0sXG4gICAgdHJlZXM6IFtcbiAgICAgIHsgeDogLTE0LCB6OiAxNiwgc2NhbGU6IDEuMyB9LFxuICAgICAgeyB4OiAxNCwgejogMTYsIHNjYWxlOiAxLjI1IH0sXG4gICAgICB7IHg6IC0yMiwgejogNCwgc2NhbGU6IDEuNCB9LFxuICAgICAgeyB4OiAyMiwgejogNCwgc2NhbGU6IDEuMzUgfSxcbiAgICAgIHsgeDogLTE4LCB6OiAtMTQsIHNjYWxlOiAxLjMgfSxcbiAgICAgIHsgeDogMTgsIHo6IC0xNCwgc2NhbGU6IDEuNCB9LFxuICAgICAgeyB4OiAtOCwgejogLTIyLCBzY2FsZTogMS4yIH0sXG4gICAgICB7IHg6IDgsIHo6IC0yMiwgc2NhbGU6IDEuMjUgfSxcbiAgICBdLFxuICAgIHRvd2VyczogW1xuICAgICAgeyB4OiAtMjQsIHo6IC0yMCwgc2NhbGU6IDEuMCwgbW9ub2xpdGg6IHRydWUgfSxcbiAgICAgIHsgeDogMjQsIHo6IC0yMCwgc2NhbGU6IDEuMCwgbW9ub2xpdGg6IHRydWUgfSxcbiAgICBdLFxuICB9LFxuXG4gIHRlbXBlc3RfY3JhZ3M6IHtcbiAgICBpZDogJ3RlbXBlc3RfY3JhZ3MnLFxuICAgIG5hbWU6ICdUZW1wZXN0IENyYWdzJyxcbiAgICBzdWJ0aXRsZTogJ1NoYXR0ZXJlZCBTdG9ybSBIaWdobGFuZHMnLFxuICAgIHRleHR1cmVQYXRoOiAnYXNzZXRzL3RleHR1cmVzL3RlbXBlc3RfY3JhZ3MucG5nJyxcbiAgICBza3laZW5pdGg6ICcjMTMxZDQ3JyxcbiAgICBza3lIb3Jpem9uOiAnIzU2OThkNCcsXG4gICAgc2t5R3JvdW5kOiAnIzFhMjAzOCcsXG4gICAgZm9nQ29sb3I6IDB4M2I1ODgyLFxuICAgIGZvZ05lYXI6IDMyLFxuICAgIGZvZ0ZhcjogOTIsXG4gICAgaGVtaVNreTogMHhjY2VlZmYsXG4gICAgaGVtaUdyb3VuZDogMHgyYzM2NWMsXG4gICAgaGVtaUludGVuc2l0eTogMS40LFxuICAgIHN1bkNvbG9yOiAweGQ2ZWZmZixcbiAgICBzdW5JbnRlbnNpdHk6IDIuMzUsXG4gICAgc3Bhd25Qb3M6IHsgeDogMCwgejogMTUgfSxcbiAgICBwb3J0YWxzOiBbXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3RlbXBlc3RfY291cnR5YXJkJyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IFN1bmxpdCBDb3VydHlhcmQnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ3N1bmxpdF9jb3VydHlhcmQnLFxuICAgICAgICB4OiAtMTEsXG4gICAgICAgIHo6IDIxLFxuICAgICAgICByb3RZOiBNYXRoLlBJIC0gMC4zLFxuICAgICAgICBjb2xvcjogMHhmNGNjNmMsXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBpZDogJ3BvcnRhbF90ZW1wZXN0X3dpbGRzJyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IFdoaXNwZXJpbmcgV2lsZHMnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ3doaXNwZXJpbmdfd2lsZHMnLFxuICAgICAgICB4OiAxMSxcbiAgICAgICAgejogMjEsXG4gICAgICAgIHJvdFk6IE1hdGguUEkgKyAwLjMsXG4gICAgICAgIGNvbG9yOiAweDRhZGU4MCxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3RlbXBlc3Rfb2JzaWRpYW4nLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogT2JzaWRpYW4gU3BpcmUnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ29ic2lkaWFuX3NwaXJlJyxcbiAgICAgICAgeDogMCxcbiAgICAgICAgejogLTIyLFxuICAgICAgICByb3RZOiAwLFxuICAgICAgICBjb2xvcjogMHhiMzY2ZmYsXG4gICAgICB9LFxuICAgIF0sXG4gICAgbnBjczogW1xuICAgICAge1xuICAgICAgICBpZDogJ25wY19rYWVsZW4nLFxuICAgICAgICBuYW1lOiAnVGVtcGVzdCBTZWVyIEthZWxlbicsXG4gICAgICAgIHRpdGxlOiAnS2VlcGVyIG9mIHRoZSBMaWdodG5pbmcgVmVpbnMnLFxuICAgICAgICB4OiAtNC44LFxuICAgICAgICB6OiAxMC41LFxuICAgICAgICByb2JlQ29sb3I6ICcjNGIzMDg4JyxcbiAgICAgICAgcXVlc3RJZHM6IFsncV90ZW1wZXN0X3N1cmdlJywgJ3Ffc3Rvcm1sb3JkX3Zhbmd1YXJkJ10sXG4gICAgICAgIGdyZWV0aW5nOiAnTGlnaHRuaW5nIHNwbGl0cyB0aGUgc2t5IGFib3ZlIFRlbXBlc3QgQ3JhZ3MhIFN1bW1vbiBhIG1vdW50IHRvIHJpZGUgdGhlIHN0b3JtIHdpbmRzIGFuZCBoZWxwIHF1ZWxsIHRoZSBlbGVtZW50YWwgc3VyZ2UuJyxcbiAgICAgIH0sXG4gICAgXSxcbiAgICBlbmVtaWVzOiBbXG4gICAgICB7IGlkOiAndGNfZWxlbV8xJywgdGVtcGxhdGVJZDogJ3RlbXBlc3RfZWxlbWVudGFsJywgeDogLTEzLCB6OiAwLCBwYXRyb2xSYWRpdXM6IDQuOCB9LFxuICAgICAgeyBpZDogJ3RjX2VsZW1fMicsIHRlbXBsYXRlSWQ6ICd0ZW1wZXN0X2VsZW1lbnRhbCcsIHg6IDEzLCB6OiAxLCBwYXRyb2xSYWRpdXM6IDQuOCB9LFxuICAgICAgeyBpZDogJ3RjX3dyYWl0aF8xJywgdGVtcGxhdGVJZDogJ2Zyb3N0X2RyaWZ0ZXInLCB4OiAxMCwgejogLTExLCBwYXRyb2xSYWRpdXM6IDQuMiB9LFxuICAgICAgeyBpZDogJ3RjX2Jvc3NfdmFlbGlzJywgdGVtcGxhdGVJZDogJ3N0b3JtbG9yZF9ib3NzJywgeDogMCwgejogLTEzLCBwYXRyb2xSYWRpdXM6IDMuMiB9LFxuICAgIF0sXG4gICAgc2hhcmRzOiBbXG4gICAgICB7IGlkOiAnc2hhcmRfdGNfMScsIHg6IC0xNywgejogMTEgfSxcbiAgICAgIHsgaWQ6ICdzaGFyZF90Y18yJywgeDogMTcsIHo6IDEwIH0sXG4gICAgICB7IGlkOiAnc2hhcmRfdGNfMycsIHg6IC0xMiwgejogLTE0IH0sXG4gICAgXSxcbiAgICB0cmVlczogW10sXG4gICAgdG93ZXJzOiBbXSxcbiAgICBzdG9ybVNwaXJlczogW1xuICAgICAgeyB4OiAtMTksIHo6IC0xNCwgc2NhbGU6IDEuMiB9LFxuICAgICAgeyB4OiAxOSwgejogLTE0LCBzY2FsZTogMS4yIH0sXG4gICAgICB7IHg6IC0yMywgejogNiwgc2NhbGU6IDEuMDUgfSxcbiAgICAgIHsgeDogMjMsIHo6IDYsIHNjYWxlOiAxLjA1IH0sXG4gICAgICB7IHg6IDAsIHo6IC0yOCwgc2NhbGU6IDEuMzUgfSxcbiAgICBdLFxuICAgIGNyYWdSb2NrczogW1xuICAgICAgeyB4OiAtMTUsIHo6IDE2LCBzY2FsZTogMS4xIH0sXG4gICAgICB7IHg6IDE1LCB6OiAxNiwgc2NhbGU6IDEuMTUgfSxcbiAgICAgIHsgeDogLTI0LCB6OiAtNCwgc2NhbGU6IDEuMjUgfSxcbiAgICAgIHsgeDogMjQsIHo6IC00LCBzY2FsZTogMS4yIH0sXG4gICAgICB7IHg6IC0xMCwgejogLTIxLCBzY2FsZTogMS4xIH0sXG4gICAgICB7IHg6IDEwLCB6OiAtMjEsIHNjYWxlOiAxLjEgfSxcbiAgICBdLFxuICB9LFxuXG4gIG9ic2lkaWFuX3NwaXJlOiB7XG4gICAgaWQ6ICdvYnNpZGlhbl9zcGlyZScsXG4gICAgbmFtZTogJ09ic2lkaWFuIFNwaXJlJyxcbiAgICBzdWJ0aXRsZTogJ1ZvbGNhbmljIEFyY2FuZSBDaXRhZGVsJyxcbiAgICB0ZXh0dXJlUGF0aDogJ2Fzc2V0cy90ZXh0dXJlcy9vYnNpZGlhbl9mbG9vci5wbmcnLFxuICAgIHNreVplbml0aDogJyMxYzEyMzgnLFxuICAgIHNreUhvcml6b246ICcjYjA0ODVjJyxcbiAgICBza3lHcm91bmQ6ICcjMjQxNDJiJyxcbiAgICBmb2dDb2xvcjogMHg1YzMwNDgsXG4gICAgZm9nTmVhcjogMzIsXG4gICAgZm9nRmFyOiA5MCxcbiAgICBoZW1pU2t5OiAweGZmZDFlMCxcbiAgICBoZW1pR3JvdW5kOiAweDQ1MmI1NCxcbiAgICBoZW1pSW50ZW5zaXR5OiAxLjM1LFxuICAgIHN1bkNvbG9yOiAweGZmYjM4YSxcbiAgICBzdW5JbnRlbnNpdHk6IDIuMzUsXG4gICAgc3Bhd25Qb3M6IHsgeDogMCwgejogMTUgfSxcbiAgICBmaW5hbEJvc3NQb3M6IHsgeDogMCwgejogLTE4LjUgfSxcbiAgICBwb3J0YWxzOiBbXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX29ic19jb3VydHlhcmQnLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogU3VubGl0IENvdXJ0eWFyZCcsXG4gICAgICAgIHRhcmdldFJlYWxtOiAnc3VubGl0X2NvdXJ0eWFyZCcsXG4gICAgICAgIHg6IC0xMixcbiAgICAgICAgejogMjAsXG4gICAgICAgIHJvdFk6IE1hdGguUEkgLSAwLjM1LFxuICAgICAgICBjb2xvcjogMHhmNGNjNmMsXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBpZDogJ3BvcnRhbF9vYnNfdGVtcGVzdCcsXG4gICAgICAgIGxhYmVsOiAnUG9ydGFsOiBUZW1wZXN0IENyYWdzJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICd0ZW1wZXN0X2NyYWdzJyxcbiAgICAgICAgeDogMCxcbiAgICAgICAgejogMjIsXG4gICAgICAgIHJvdFk6IE1hdGguUEksXG4gICAgICAgIGNvbG9yOiAweDM4YmRmOCxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX29ic193aWxkcycsXG4gICAgICAgIGxhYmVsOiAnUG9ydGFsOiBXaGlzcGVyaW5nIFdpbGRzJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICd3aGlzcGVyaW5nX3dpbGRzJyxcbiAgICAgICAgeDogMTIsXG4gICAgICAgIHo6IDIwLFxuICAgICAgICByb3RZOiBNYXRoLlBJICsgMC4zNSxcbiAgICAgICAgY29sb3I6IDB4NGFkZTgwLFxuICAgICAgfSxcbiAgICBdLFxuICAgIG5wY3M6IFtdLFxuICAgIGVuZW1pZXM6IFtcbiAgICAgIHsgaWQ6ICdvc19hY29seXRlXzEnLCB0ZW1wbGF0ZUlkOiAnb2JzaWRpYW5fYWNvbHl0ZScsIHg6IC0xMiwgejogMiwgcGF0cm9sUmFkaXVzOiA0LjUgfSxcbiAgICAgIHsgaWQ6ICdvc19hY29seXRlXzInLCB0ZW1wbGF0ZUlkOiAnb2JzaWRpYW5fYWNvbHl0ZScsIHg6IDEyLCB6OiAyLCBwYXRyb2xSYWRpdXM6IDQuNSB9LFxuICAgICAgeyBpZDogJ29zX2Jvc3NfbWFsYWtvcicsIHRlbXBsYXRlSWQ6ICdhcmNob25fYm9zcycsIHg6IDAsIHo6IC05LCBwYXRyb2xSYWRpdXM6IDIuOCB9LFxuICAgIF0sXG4gICAgc2hhcmRzOiBbXG4gICAgICB7IGlkOiAnc2hhcmRfb3NfMScsIHg6IC0xNSwgejogLTggfSxcbiAgICAgIHsgaWQ6ICdzaGFyZF9vc18yJywgeDogMTUsIHo6IC04IH0sXG4gICAgXSxcbiAgICB0cmVlczogW10sXG4gICAgdG93ZXJzOiBbXG4gICAgICB7IHg6IC0xOCwgejogMTAsIHNjYWxlOiAxLjIsIG1vbm9saXRoOiB0cnVlIH0sXG4gICAgICB7IHg6IDE4LCB6OiAxMCwgc2NhbGU6IDEuMiwgbW9ub2xpdGg6IHRydWUgfSxcbiAgICAgIHsgeDogLTE4LCB6OiAtMTIsIHNjYWxlOiAxLjM1LCBtb25vbGl0aDogdHJ1ZSB9LFxuICAgICAgeyB4OiAxOCwgejogLTEyLCBzY2FsZTogMS4zNSwgbW9ub2xpdGg6IHRydWUgfSxcbiAgICAgIHsgeDogMCwgejogLTI2LCBzY2FsZTogMS41LCBtb25vbGl0aDogdHJ1ZSB9LFxuICAgIF0sXG4gIH0sXG59O1xuXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlSW5pdGlhbFByb2dyZXNzaW9uKHNjaG9vbDogU2Nob29sSWQpOiBQbGF5ZXJQcm9ncmVzc2lvbiB7XG4gIGNvbnN0IHN0YXJ0ZXJTY2hvb2xDYXJkczogUmVjb3JkPFNjaG9vbElkLCBzdHJpbmdbXT4gPSB7XG4gICAgZW1iZXI6IFsnZW1iZXJfc3BhcmsnLCAnZW1iZXJfc3BhcmsnLCAnY2luZGVyX2xhbmNlJywgJ2NpbmRlcl9sYW5jZSddLFxuICAgIGZyb3N0OiBbJ2Zyb3N0X3NoYXJkJywgJ2Zyb3N0X3NoYXJkJywgJ2dsYWNpZXJfbGFuY2UnLCAnZnJvc3RfYmFycmllciddLFxuICAgIHRlbXBlc3Q6IFsndm9sdF9qb2x0JywgJ3ZvbHRfam9sdCcsICdnYWxlX3N0cmlrZScsICdnYWxlX3N0cmlrZSddLFxuICAgIHZlcmRhbnQ6IFsnYnJpYXJfYm9sdCcsICdicmlhcl9ib2x0JywgJ3ZlcmRhbnRfbWVuZCcsICd2ZXJkYW50X21lbmQnXSxcbiAgICBhc3RyYWw6IFsnZW1iZXJfc3BhcmsnLCAnZnJvc3Rfc2hhcmQnLCAndm9sdF9qb2x0JywgJ2JyaWFyX2JvbHQnXSxcbiAgfTtcblxuICBjb25zdCBiYXNlVW5sb2NrZWQgPSBTUEVMTF9DQVJEUy5maWx0ZXIoKGMpID0+ICFjLnVubG9ja1NvdXJjZSAmJiBjLnVubG9ja0xldmVsIDw9IDEpLm1hcCgoYykgPT4gYy5pZCk7XG4gIGNvbnN0IGRlY2sgPSBbXG4gICAgLi4uc3RhcnRlclNjaG9vbENhcmRzW3NjaG9vbF0sXG4gICAgJ2FyY2FuZV9ibGFkZScsXG4gICAgJ2FyY2FuZV9ibGFkZScsXG4gICAgJ2FlZ2lzX3dhcmQnLFxuICAgICdhZWdpc193YXJkJyxcbiAgICAnc2hhdHRlcl9oZXgnLFxuICAgICd2ZXJkYW50X21lbmQnLFxuICBdO1xuXG4gIGNvbnN0IHF1ZXN0czogUmVjb3JkPHN0cmluZywgUXVlc3RQcm9ncmVzcz4gPSB7fTtcbiAgZm9yIChjb25zdCBxIG9mIFFVRVNUX0RFRlMpIHtcbiAgICBxdWVzdHNbcS5pZF0gPSB7XG4gICAgICBxdWVzdElkOiBxLmlkLFxuICAgICAgc3RhdHVzOiBxLmlkID09PSAncV9hY2FkZW15X3RyaWFsJyA/ICdhY3RpdmUnIDogJ2F2YWlsYWJsZScsXG4gICAgICBjb3VudDogMCxcbiAgICB9O1xuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBsZXZlbDogMSxcbiAgICB4cDogMCxcbiAgICB4cFRvTmV4dDogMjgwLFxuICAgIGhwOiAxNTAsXG4gICAgZ29sZDogMjUsXG4gICAgZXNzZW5jZTogMCxcbiAgICBzY29yZTogMCxcbiAgICBiYXR0bGVzV29uOiAwLFxuICAgIG93bmVkR2VhcklkczogWydoYXRfbm92aWNlJywgJ3JvYmVfbm92aWNlJywgJ2Jvb3RzX25vdmljZScsICdzdGFmZl9ub3ZpY2UnLCAndG9tZV9ub3ZpY2UnXSxcbiAgICBlcXVpcHBlZDoge1xuICAgICAgaGF0OiAnaGF0X25vdmljZScsXG4gICAgICByb2JlOiAncm9iZV9ub3ZpY2UnLFxuICAgICAgYm9vdHM6ICdib290c19ub3ZpY2UnLFxuICAgICAgc3RhZmY6ICdzdGFmZl9ub3ZpY2UnLFxuICAgICAgdG9tZTogJ3RvbWVfbm92aWNlJyxcbiAgICB9LFxuICAgIHVubG9ja2VkQ2FyZElkczogYmFzZVVubG9ja2VkLFxuICAgIGRlY2tDYXJkSWRzOiBkZWNrLFxuICAgIHBldDoge1xuICAgICAgbmFtZTogJ0x1bWknLFxuICAgICAgbGV2ZWw6IDEsXG4gICAgICB4cDogMCxcbiAgICAgIHhwVG9OZXh0OiAxNDAsXG4gICAgICBzdGF0czoge1xuICAgICAgICBwb3dlcjogMCxcbiAgICAgICAgZ3VhcmQ6IDAsXG4gICAgICAgIGNyaXQ6IDAsXG4gICAgICAgIHBpcDogMCxcbiAgICAgIH0sXG4gICAgfSxcbiAgICBwZXRTbmFja3M6IHtcbiAgICAgIHN0YXJfYmVycnk6IDEsXG4gICAgICBlbWJlcl9iaXNjdWl0OiAwLFxuICAgICAgYWV0aGVyX3RhcnQ6IDAsXG4gICAgfSxcbiAgICBxdWVzdHMsXG4gICAgdHJhY2tlZFF1ZXN0SWQ6ICdxX2FjYWRlbXlfdHJpYWwnLFxuICAgIGNvbGxlY3RlZFNoYXJkczogW10sXG4gICAgb3duZWRNb3VudElkczogWydmbHlpbmdfY2FycGV0J10sXG4gICAgc2VsZWN0ZWRNb3VudElkOiAnZmx5aW5nX2NhcnBldCcsXG4gICAgc2NhbGluZ0Jvc3Nlc0RlZmVhdGVkOiAwLFxuICAgIGZpbmFsQm9zc0RlZmVhdGVkOiBmYWxzZSxcbiAgICB2aXNpdGVkUmVhbG1zOiBbJ3N1bmxpdF9jb3VydHlhcmQnXSxcbiAgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXB1dGVXb3JsZENvbXBsZXRpb24ocHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB7XG4gIHJhdGlvOiBudW1iZXI7IC8vIDAuMCB0byAxLjBcbiAgdGllcjogbnVtYmVyOyAgLy8gMSB0byA2XG4gIHJlYWxtc0NvbnF1ZXJlZDogbnVtYmVyO1xuICBzY2FsZWRCb3NzTGV2ZWw6IG51bWJlcjtcbiAgc2NhbGVkQm9zc0hwOiBudW1iZXI7XG4gIHNjYWxlZEJvc3NTcGVsbFBvd2VyOiBudW1iZXI7XG4gIHNjYWxlZEJvc3NEZWZlbnNlOiBudW1iZXI7XG4gIHNjYWxlZEJvc3NEZWNrOiBzdHJpbmdbXTtcbn0ge1xuICBjb25zdCBkb25lUXVlc3RzID0gT2JqZWN0LnZhbHVlcyhwcm9nLnF1ZXN0cykuZmlsdGVyKFxuICAgIChxKSA9PiBxLnN0YXR1cyA9PT0gJ2NvbXBsZXRlZCcgfHwgcS5zdGF0dXMgPT09ICd0dXJuZWRfaW4nXG4gICkubGVuZ3RoO1xuICBjb25zdCBxdWVzdFJhdGlvID0gTWF0aC5taW4oMSwgZG9uZVF1ZXN0cyAvIE1hdGgubWF4KDEsIFFVRVNUX0RFRlMubGVuZ3RoIC0gMSkpO1xuICBjb25zdCBzaGFyZFJhdGlvID0gTWF0aC5taW4oMSwgcHJvZy5jb2xsZWN0ZWRTaGFyZHMubGVuZ3RoIC8gOCk7XG4gIGNvbnN0IHJlYWxtUmF0aW8gPSBNYXRoLm1pbigxLCAocHJvZy52aXNpdGVkUmVhbG1zPy5sZW5ndGggfHwgMSkgLyA0KTtcbiAgY29uc3QgbGV2ZWxSYXRpbyA9IE1hdGgubWluKDEsIChwcm9nLmxldmVsIC0gMSkgLyA4KTtcblxuICBjb25zdCByYXRpbyA9IE1hdGgubWluKDEsIHF1ZXN0UmF0aW8gKiAwLjQ1ICsgbGV2ZWxSYXRpbyAqIDAuMjUgKyByZWFsbVJhdGlvICogMC4xNSArIHNoYXJkUmF0aW8gKiAwLjE1KTtcbiAgY29uc3QgdGllciA9IE1hdGgubWF4KDEsIE1hdGgubWluKDYsIDEgKyBNYXRoLmZsb29yKHJhdGlvICogNS4yKSkpO1xuXG4gIC8vIENvdW50IGhvdyBtYW55IHJlYWxtIHN0b3J5bGluZXMgYXJlIGNvbXBsZXRlZFxuICBjb25zdCByZWFsbU1haW5RdWVzdHMgPSBbJ3FfYWNhZGVteV90cmlhbCcsICdxX3dpbGRzX3BoYW50b21zJywgJ3Ffc3Rvcm1sb3JkX3Zhbmd1YXJkJywgJ3Ffb2JzaWRpYW5fY3Jvd24nXTtcbiAgY29uc3QgcmVhbG1zQ29ucXVlcmVkID0gcmVhbG1NYWluUXVlc3RzLmZpbHRlcigoaWQpID0+IHtcbiAgICBjb25zdCBzID0gcHJvZy5xdWVzdHNbaWRdPy5zdGF0dXM7XG4gICAgcmV0dXJuIHMgPT09ICdjb21wbGV0ZWQnIHx8IHMgPT09ICd0dXJuZWRfaW4nO1xuICB9KS5sZW5ndGg7XG5cbiAgY29uc3Qgc2NhbGVkQm9zc0xldmVsID0gTWF0aC5tYXgoMywgTWF0aC5taW4oMTIsIHByb2cubGV2ZWwgKyAxICsgTWF0aC5mbG9vcih0aWVyIC8gMikpKTtcbiAgY29uc3Qgc2NhbGVkQm9zc0hwID0gTWF0aC5yb3VuZCgzMjAgKyB0aWVyICogMTM1ICsgcHJvZy5sZXZlbCAqIDU1KTtcbiAgY29uc3Qgc2NhbGVkQm9zc1NwZWxsUG93ZXIgPSBNYXRoLnJvdW5kKDE0ICsgKHRpZXIgLSAxKSAqIDE0ICsgcHJvZy5sZXZlbCAqIDUpO1xuICBjb25zdCBzY2FsZWRCb3NzRGVmZW5zZSA9IE1hdGgubWluKDM2LCAxMCArIHRpZXIgKiA0KTtcblxuICBjb25zdCBzY2FsZWRCb3NzRGVjayA9XG4gICAgdGllciA8PSAyXG4gICAgICA/IFsnY2luZGVyX2xhbmNlJywgJ2dhbGVfc3RyaWtlJywgJ3NvbGFyX2ZsYXJlJywgJ2FyY2FuZV9ibGFkZScsICdzaGF0dGVyX2hleCcsICdmcm9zdF9iYXJyaWVyJywgJ3ZlcmRhbnRfbWVuZCddXG4gICAgICA6IHRpZXIgPD0gNFxuICAgICAgICA/IFsnc29sYXJfZmxhcmUnLCAndGh1bmRlcl9jcmVzdCcsICdwaG9lbml4X25vdmEnLCAnYWV0aGVyX3N1cmdlJywgJ3NlYXJpbmdfaGV4JywgJ2dsYWNpYWxfZm9ydHJlc3MnLCAncmVuZXdhbF9ibG9vbSddXG4gICAgICAgIDogWydwaG9lbml4X25vdmEnLCAnc3Rvcm1fY2F0YWNseXNtJywgJ3N1bmZpcmVfemVuaXRoJywgJ2FldGhlcl9zdXJnZScsICdzdGF0aWNfc25hcmUnLCAnZ2xhY2lhbF9mb3J0cmVzcycsICdpcm9uYmFya19zYW5jdHVhcnknXTtcblxuICByZXR1cm4ge1xuICAgIHJhdGlvLFxuICAgIHRpZXIsXG4gICAgcmVhbG1zQ29ucXVlcmVkLFxuICAgIHNjYWxlZEJvc3NMZXZlbCxcbiAgICBzY2FsZWRCb3NzSHAsXG4gICAgc2NhbGVkQm9zc1NwZWxsUG93ZXIsXG4gICAgc2NhbGVkQm9zc0RlZmVuc2UsXG4gICAgc2NhbGVkQm9zc0RlY2ssXG4gIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb21wdXRlUGxheWVyU3RhdHMocHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB7XG4gIG1heEhwOiBudW1iZXI7XG4gIHNwZWxsUG93ZXJQY3Q6IG51bWJlcjtcbiAgcG93ZXJQaXBDaGFuY2U6IG51bWJlcjtcbiAgZGVmZW5zZVBjdDogbnVtYmVyO1xuICBjcml0Q2hhbmNlUGN0OiBudW1iZXI7XG59IHtcbiAgbGV0IG1heEhwID0gMTAwICsgKHByb2cubGV2ZWwgLSAxKSAqIDM1O1xuICBsZXQgc3BlbGxQb3dlclBjdCA9IChwcm9nLmxldmVsIC0gMSkgKiA1O1xuICBsZXQgcG93ZXJQaXBDaGFuY2UgPSAzMiArIChwcm9nLmxldmVsIC0gMSkgKiA1O1xuICBsZXQgZGVmZW5zZVBjdCA9IDA7XG4gIGxldCBjcml0Q2hhbmNlUGN0ID0gNTtcblxuICBjb25zdCBzbG90czogR2VhclNsb3RbXSA9IFsnaGF0JywgJ3JvYmUnLCAnYm9vdHMnLCAnc3RhZmYnLCAndG9tZSddO1xuICBmb3IgKGNvbnN0IHNsb3Qgb2Ygc2xvdHMpIHtcbiAgICBjb25zdCBpdGVtID0gR0VBUl9NQVBbcHJvZy5lcXVpcHBlZFtzbG90XV07XG4gICAgaWYgKGl0ZW0pIHtcbiAgICAgIG1heEhwICs9IGl0ZW0uYm9udXNIcDtcbiAgICAgIHNwZWxsUG93ZXJQY3QgKz0gaXRlbS5ib251c1NwZWxsUG93ZXI7XG4gICAgICBwb3dlclBpcENoYW5jZSArPSBpdGVtLmJvbnVzUG93ZXJQaXA7XG4gICAgICBkZWZlbnNlUGN0ICs9IGl0ZW0uYm9udXNEZWZlbnNlO1xuICAgIH1cbiAgfVxuXG4gIC8vIFBldCBsZXZlbCBwYXNzaXZlIGJvbnVzZXNcbiAgbWF4SHAgKz0gcHJvZy5wZXQubGV2ZWwgKiAxMjtcbiAgc3BlbGxQb3dlclBjdCArPSBwcm9nLnBldC5sZXZlbCAqIDM7XG4gIHBvd2VyUGlwQ2hhbmNlICs9IHByb2cucGV0LmxldmVsICogMztcblxuICAvLyBQZXQgdHJhaW5lZCBzdGF0cyBib251c2VzXG4gIGNvbnN0IHBTdGF0cyA9IHByb2cucGV0LnN0YXRzIHx8IHsgcG93ZXI6IDAsIGd1YXJkOiAwLCBjcml0OiAwLCBwaXA6IDAgfTtcbiAgbWF4SHAgKz0gcFN0YXRzLmd1YXJkICogNDtcbiAgc3BlbGxQb3dlclBjdCArPSBwU3RhdHMucG93ZXIgKiAxO1xuICBkZWZlbnNlUGN0ICs9IE1hdGguZmxvb3IocFN0YXRzLmd1YXJkICogMC41KTtcbiAgY3JpdENoYW5jZVBjdCArPSBNYXRoLnJvdW5kKHBTdGF0cy5jcml0ICogMS41KTtcbiAgcG93ZXJQaXBDaGFuY2UgKz0gcFN0YXRzLnBpcCAqIDE7XG5cbiAgcmV0dXJuIHtcbiAgICBtYXhIcCxcbiAgICBzcGVsbFBvd2VyUGN0LFxuICAgIHBvd2VyUGlwQ2hhbmNlOiBNYXRoLm1pbig5NSwgcG93ZXJQaXBDaGFuY2UpLFxuICAgIGRlZmVuc2VQY3Q6IE1hdGgubWluKDUwLCBkZWZlbnNlUGN0KSxcbiAgICBjcml0Q2hhbmNlUGN0OiBNYXRoLm1pbig2MCwgY3JpdENoYW5jZVBjdCksXG4gIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBnZXRDYXJkVW5sb2NrTGFiZWwoY2FyZDogU3BlbGxDYXJkRGVmKTogc3RyaW5nIHtcbiAgaWYgKGNhcmQudW5sb2NrSGludCkgcmV0dXJuIGNhcmQudW5sb2NrSGludDtcbiAgcmV0dXJuIGBSZXF1aXJlcyBXaXphcmQgTHYuICR7Y2FyZC51bmxvY2tMZXZlbH1gO1xufVxuIiwgImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB7IEdMVEZMb2FkZXIgfSBmcm9tICd0aHJlZS9hZGRvbnMvbG9hZGVycy9HTFRGTG9hZGVyLmpzJztcbmltcG9ydCB7IEVmZmVjdENvbXBvc2VyIH0gZnJvbSAndGhyZWUvYWRkb25zL3Bvc3Rwcm9jZXNzaW5nL0VmZmVjdENvbXBvc2VyLmpzJztcbmltcG9ydCB7IFJlbmRlclBhc3MgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvUmVuZGVyUGFzcy5qcyc7XG5pbXBvcnQgeyBVbnJlYWxCbG9vbVBhc3MgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvVW5yZWFsQmxvb21QYXNzLmpzJztcbmltcG9ydCB7IE91dHB1dFBhc3MgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvT3V0cHV0UGFzcy5qcyc7XG5pbXBvcnQge1xuICBNb3VudElkLFxuICBSZWFsbUlkLFxuICBTcGVsbENhcmREZWYsXG4gIFdpemFyZEN1c3RvbWl6YXRpb24sXG59IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHtcbiAgRU5FTVlfVEVNUExBVEVTLFxuICBHRUFSX01BUCxcbiAgTU9VTlRfTUFQLFxuICBSRUFMTV9DT05GSUdTLFxuICBSZWFsbU5wY0RlZixcbiAgUmVhbG1Qb3J0YWxEZWYsXG4gIFNDSE9PTF9JTkZPLFxufSBmcm9tICcuL2RhdGEnO1xuaW1wb3J0IHsgd2FybXVwU2hhZGVycyB9IGZyb20gJy4vc2hhZGVyV2FybXVwJztcbmltcG9ydCB7IEVsZW1lbnRhbEF1cmFTeXN0ZW0gfSBmcm9tICcuL2VsZW1lbnRhbEF1cmEnO1xuXG5leHBvcnQgaW50ZXJmYWNlIFJvYW1pbmdFbmVteUVudGl0eSB7XG4gIGlkOiBzdHJpbmc7XG4gIHRlbXBsYXRlSWQ6IHN0cmluZztcbiAgcm9vdDogVEhSRUUuR3JvdXA7XG4gIGhvbWVYOiBudW1iZXI7XG4gIGhvbWVaOiBudW1iZXI7XG4gIHBhdHJvbFJhZGl1czogbnVtYmVyO1xuICBhbmdsZTogbnVtYmVyO1xuICBzcGVlZDogbnVtYmVyO1xuICBkZWZlYXRlZDogYm9vbGVhbjtcbiAgcmVzcGF3blRpbWVyOiBudW1iZXI7XG4gIGFnZ3JvUmluZzogVEhSRUUuTWVzaDtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBXb3JsZFBvcnRhbEVudGl0eSB7XG4gIGRlZjogUmVhbG1Qb3J0YWxEZWY7XG4gIHJvb3Q6IFRIUkVFLkdyb3VwO1xuICB2b3J0ZXhNZXNoOiBUSFJFRS5PYmplY3QzRCB8IG51bGw7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgV29ybGROcGNFbnRpdHkge1xuICBkZWY6IFJlYWxtTnBjRGVmO1xuICByb290OiBUSFJFRS5Hcm91cDtcbiAgbWFya2VyTWVzaDogVEhSRUUuTWVzaDtcbiAgbWFya2VyTWF0OiBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbDtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBXb3JsZFNoYXJkRW50aXR5IHtcbiAgaWQ6IHN0cmluZztcbiAgcm9vdDogVEhSRUUuR3JvdXA7XG4gIGNvbGxlY3RlZDogYm9vbGVhbjtcbn1cblxuaW50ZXJmYWNlIFNwYXJrUGFydGljbGUge1xuICBtZXNoOiBUSFJFRS5NZXNoO1xuICBtYXQ6IFRIUkVFLk1lc2hCYXNpY01hdGVyaWFsO1xuICB2ZWw6IFRIUkVFLlZlY3RvcjM7XG4gIGxpZmU6IG51bWJlcjtcbiAgbWF4TGlmZTogbnVtYmVyO1xufVxuXG5pbnRlcmZhY2UgUG9vbGVkUHJvamVjdGlsZSB7XG4gIG1lc2g6IFRIUkVFLk1lc2g7XG4gIG1hdDogVEhSRUUuTWVzaEJhc2ljTWF0ZXJpYWw7XG4gIGluVXNlOiBib29sZWFuO1xufVxuXG5pbnRlcmZhY2UgU3BlbGxQcm9qZWN0aWxlIHtcbiAgc2xvdDogUG9vbGVkUHJvamVjdGlsZTtcbiAgc3RhcnQ6IFRIUkVFLlZlY3RvcjM7XG4gIGVuZDogVEhSRUUuVmVjdG9yMztcbiAgdDogbnVtYmVyO1xuICBkdXJhdGlvbjogbnVtYmVyO1xuICBjb2xvcjogbnVtYmVyO1xuICBvbkltcGFjdDogKCkgPT4gdm9pZDtcbn1cblxuZXhwb3J0IGNsYXNzIEdhbWVXb3JsZCB7XG4gIHB1YmxpYyByZW5kZXJlcjogVEhSRUUuV2ViR0xSZW5kZXJlcjtcbiAgcHVibGljIHNjZW5lOiBUSFJFRS5TY2VuZTtcbiAgcHVibGljIGNhbWVyYTogVEhSRUUuUGVyc3BlY3RpdmVDYW1lcmE7XG4gIHB1YmxpYyBjb21wb3NlcjogRWZmZWN0Q29tcG9zZXI7XG4gIHByaXZhdGUgYmxvb21QYXNzOiBVbnJlYWxCbG9vbVBhc3M7XG4gIHByaXZhdGUgaXNNb2JpbGVWaWV3cG9ydDogYm9vbGVhbjtcblxuICBwcml2YXRlIGhlbWlMaWdodDogVEhSRUUuSGVtaXNwaGVyZUxpZ2h0O1xuICBwcml2YXRlIHN1bkxpZ2h0OiBUSFJFRS5EaXJlY3Rpb25hbExpZ2h0O1xuICBwcml2YXRlIHJpbUxpZ2h0OiBUSFJFRS5EaXJlY3Rpb25hbExpZ2h0O1xuICBwcml2YXRlIHNreU1hdDogVEhSRUUuU2hhZGVyTWF0ZXJpYWw7XG4gIHByaXZhdGUgZ3JvdW5kTWVzaDogVEhSRUUuTWVzaDtcbiAgcHJpdmF0ZSBncm91bmRUZXh0dXJlczogUGFydGlhbDxSZWNvcmQ8UmVhbG1JZCwgVEhSRUUuVGV4dHVyZT4+ID0ge307XG5cbiAgLy8gTG9hZGVkIEdMQiB0ZW1wbGF0ZXNcbiAgcHJpdmF0ZSB3aXphcmRUZW1wbGF0ZTogVEhSRUUuR3JvdXAgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwZXRUZW1wbGF0ZTogVEhSRUUuR3JvdXAgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBlbmVteVRlbXBsYXRlczogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG4gIHByaXZhdGUgcHJvcFRlbXBsYXRlczogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG4gIHByaXZhdGUgbW91bnRUZW1wbGF0ZXM6IFJlY29yZDxzdHJpbmcsIFRIUkVFLk9iamVjdDNEPiA9IHt9O1xuXG4gIC8vIExpdmUgYWN0b3JzXG4gIHB1YmxpYyBwbGF5ZXJSb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIHByaXZhdGUgcGxheWVyTW9kZWw6IFRIUkVFLkdyb3VwIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgcGxheWVyTWF0ZXJpYWxzOiBSZWNvcmQ8c3RyaW5nLCBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbD4gPSB7fTtcbiAgcHJpdmF0ZSBwbGF5ZXJQYXJ0czogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG4gIHByaXZhdGUgcGxheWVyU2hhZG93OiBUSFJFRS5NZXNoO1xuICBwcml2YXRlIHBsYXllckF1cmEgPSBuZXcgRWxlbWVudGFsQXVyYVN5c3RlbSgnZW1iZXInKTtcblxuICAvLyBNb3VudCBzdGF0ZVxuICBwcml2YXRlIG1vdW50Um9vdCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBwcml2YXRlIG1vdW50TW9kZWw6IFRIUkVFLk9iamVjdDNEIHwgbnVsbCA9IG51bGw7XG4gIHB1YmxpYyBhY3RpdmVNb3VudElkOiBNb3VudElkIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbW91bnRQb3BUaW1lciA9IDA7XG4gIHByaXZhdGUgbW91bnRUcmFpbEFjY3VtID0gMDtcbiAgcHJpdmF0ZSBzdGFnTGVnczogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG5cbiAgcHVibGljIHBldFJvb3QgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgcHJpdmF0ZSBwZXRNb2RlbDogVEhSRUUuR3JvdXAgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwZXRXaW5nTDogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwZXRXaW5nUjogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcblxuICAvLyBSZWFsbSBkeW5hbWljIGdyb3VwICYgR1BVIHJlc291cmNlIHRyYWNrZXJzXG4gIHByaXZhdGUgcmVhbG1Hcm91cCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBwcml2YXRlIHJlYWxtRGlzcG9zYWJsZXM6IEFycmF5PFRIUkVFLkJ1ZmZlckdlb21ldHJ5IHwgVEhSRUUuTWF0ZXJpYWw+ID0gW107XG4gIHByaXZhdGUgc2NhbGluZ0Jvc3NEaXNwb3NhYmxlczogQXJyYXk8VEhSRUUuQnVmZmVyR2VvbWV0cnkgfCBUSFJFRS5NYXRlcmlhbD4gPSBbXTtcbiAgcHVibGljIHBvcnRhbHM6IFdvcmxkUG9ydGFsRW50aXR5W10gPSBbXTtcbiAgcHVibGljIG5wY3M6IFdvcmxkTnBjRW50aXR5W10gPSBbXTtcbiAgcHVibGljIGVuZW1pZXM6IFJvYW1pbmdFbmVteUVudGl0eVtdID0gW107XG4gIHB1YmxpYyBzaGFyZHM6IFdvcmxkU2hhcmRFbnRpdHlbXSA9IFtdO1xuICBwdWJsaWMgY29sbGlkZXJzOiBBcnJheTx7IHg6IG51bWJlcjsgejogbnVtYmVyOyByOiBudW1iZXIgfT4gPSBbXTtcbiAgcHJpdmF0ZSBzdG9ybVNwaXJlT3JiczogVEhSRUUuT2JqZWN0M0RbXSA9IFtdO1xuICBwcml2YXRlIHBhdmlsaW9uUmluZzogVEhSRUUuTWVzaCB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIHBhdmlsaW9uUGV0OiBUSFJFRS5PYmplY3QzRCB8IG51bGwgPSBudWxsO1xuICBwdWJsaWMgZmluYWxCb3NzQWx0YXJQb3M6IFRIUkVFLlZlY3RvcjMgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBmaW5hbEJvc3NTZWFsUmluZzogVEhSRUUuTWVzaCB8IG51bGwgPSBudWxsO1xuXG4gIC8vIER5bmFtaWMgU2NhbGluZyBSaXZhbCBCb3NzIGVudGl0eSBpbiB0aGUgY3VycmVudCByZWFsbVxuICBwdWJsaWMgc2NhbGluZ0Jvc3M6IHtcbiAgICBpZDogc3RyaW5nO1xuICAgIGxldmVsOiBudW1iZXI7XG4gICAgdGllcjogbnVtYmVyO1xuICAgIHJvb3Q6IFRIUkVFLkdyb3VwO1xuICAgIGJlYWNvbjogVEhSRUUuTWVzaDtcbiAgICBob21lWDogbnVtYmVyO1xuICAgIGhvbWVaOiBudW1iZXI7XG4gICAgYW5nbGU6IG51bWJlcjtcbiAgICB0aW1lUmVtYWluaW5nOiBudW1iZXI7XG4gIH0gfCBudWxsID0gbnVsbDtcblxuICAvLyBCYXR0bGUgc3RhZ2UgKHN1cHBvcnRzIDEgb3IgMyBlbmVtaWVzKVxuICBwcml2YXRlIGJhdHRsZUdyb3VwID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIHByaXZhdGUgYmF0dGxlRW5lbXlNb2RlbHM6IFRIUkVFLk9iamVjdDNEW10gPSBbXTtcbiAgcHJpdmF0ZSBiYXR0bGVFbmVteVBvc2l0aW9uczogVEhSRUUuVmVjdG9yM1tdID0gW25ldyBUSFJFRS5WZWN0b3IzKDAsIDAsIC00LjUpXTtcbiAgcHJpdmF0ZSBiYXR0bGVSaW5nTWVzaDogVEhSRUUuTWVzaDtcbiAgcHJpdmF0ZSBiYXR0bGVXYXJkTWVzaDogVEhSRUUuTWVzaDtcbiAgcHJpdmF0ZSBiYXR0bGVFbmVteVBvcyA9IG5ldyBUSFJFRS5WZWN0b3IzKDAsIDAsIC00LjUpO1xuICBwcml2YXRlIGJhdHRsZVBsYXllclBvcyA9IG5ldyBUSFJFRS5WZWN0b3IzKDAsIDAsIDQuNSk7XG5cbiAgLy8gVkZYIHBvb2xzICYgc2hhcmVkIGdlb21ldHJpZXNcbiAgcHJpdmF0ZSBzcGFya1Bvb2w6IFNwYXJrUGFydGljbGVbXSA9IFtdO1xuICBwcml2YXRlIHByb2plY3RpbGVQb29sOiBQb29sZWRQcm9qZWN0aWxlW10gPSBbXTtcbiAgcHJpdmF0ZSBhY3RpdmVQcm9qZWN0aWxlczogU3BlbGxQcm9qZWN0aWxlW10gPSBbXTtcbiAgcHJpdmF0ZSBjb250YWN0U2hhZG93TWF0OiBUSFJFRS5TaGFkZXJNYXRlcmlhbDtcbiAgcHJpdmF0ZSBzaGFyZWRTaGFkb3dHZW86IFRIUkVFLlBsYW5lR2VvbWV0cnk7XG5cbiAgLy8gUmV1c2FibGUgc2NyYXRjaCB2ZWN0b3JzIHRvIGVsaW1pbmF0ZSBwZXItZnJhbWUgR0MgYWxsb2NhdGlvbnNcbiAgcHJpdmF0ZSB0bXBWZWMxID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgcHJpdmF0ZSB0bXBWZWMyID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcbiAgcHJpdmF0ZSB0bXBWZWMzID0gbmV3IFRIUkVFLlZlY3RvcjMoKTtcblxuICAvLyBQbGF5ZXIgcGh5c2ljcyAmIGNhbWVyYSBzdGF0ZVxuICBwdWJsaWMgcGxheWVyUG9zID0gbmV3IFRIUkVFLlZlY3RvcjMoMCwgMCwgMTIpO1xuICBwdWJsaWMgcGxheWVyVmVsWSA9IDA7XG4gIHB1YmxpYyBwbGF5ZXJZYXcgPSBNYXRoLlBJO1xuICBwdWJsaWMgaXNHcm91bmRlZCA9IHRydWU7XG4gIHB1YmxpYyBjYW1ZYXcgPSAwO1xuICBwdWJsaWMgY2FtUGl0Y2ggPSAwLjM0O1xuICBwcml2YXRlIGNhbVNoYWtlID0gMDtcbiAgcHJpdmF0ZSBhbmltVGltZSA9IDA7XG4gIHByaXZhdGUgcGxheWVyQ2FzdEFuaW0gPSAwO1xuICBwcml2YXRlIGVuZW15SGl0Rmxhc2ggPSAwO1xuICBwcml2YXRlIGVuZW15SGl0SW5kZXggPSAwO1xuICBwcml2YXRlIHBsYXllckhpdEZsYXNoID0gMDtcblxuICBwdWJsaWMgY3VycmVudFJlYWxtOiBSZWFsbUlkID0gJ3N1bmxpdF9jb3VydHlhcmQnO1xuXG4gIGNvbnN0cnVjdG9yKGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQpIHtcbiAgICB0aGlzLmlzTW9iaWxlVmlld3BvcnQgPSB3aW5kb3cubWF0Y2hNZWRpYT8uKCcocG9pbnRlcjogY29hcnNlKScpLm1hdGNoZXMgPz8gZmFsc2U7XG4gICAgdGhpcy5yZW5kZXJlciA9IG5ldyBUSFJFRS5XZWJHTFJlbmRlcmVyKHsgY2FudmFzLCBhbnRpYWxpYXM6IGZhbHNlLCBwb3dlclByZWZlcmVuY2U6ICdkZWZhdWx0JyB9KTtcbiAgICB0aGlzLnJlbmRlcmVyLnNldFBpeGVsUmF0aW8oTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgdGhpcy5pc01vYmlsZVZpZXdwb3J0ID8gMS4yNSA6IDEuNSkpO1xuICAgIHRoaXMucmVuZGVyZXIuc2V0U2l6ZSh3aW5kb3cuaW5uZXJXaWR0aCwgd2luZG93LmlubmVySGVpZ2h0KTtcbiAgICB0aGlzLnJlbmRlcmVyLm91dHB1dENvbG9yU3BhY2UgPSBUSFJFRS5TUkdCQ29sb3JTcGFjZTtcbiAgICB0aGlzLnJlbmRlcmVyLnRvbmVNYXBwaW5nID0gVEhSRUUuQUNFU0ZpbG1pY1RvbmVNYXBwaW5nO1xuICAgIHRoaXMucmVuZGVyZXIudG9uZU1hcHBpbmdFeHBvc3VyZSA9IDEuMDU7XG4gICAgdGhpcy5yZW5kZXJlci5zaGFkb3dNYXAuZW5hYmxlZCA9IHRydWU7XG4gICAgdGhpcy5yZW5kZXJlci5zaGFkb3dNYXAudHlwZSA9IFRIUkVFLlBDRlNoYWRvd01hcDtcblxuICAgIHRoaXMuc2NlbmUgPSBuZXcgVEhSRUUuU2NlbmUoKTtcbiAgICB0aGlzLnNjZW5lLmZvZyA9IG5ldyBUSFJFRS5Gb2coMHhkOWMyYTMsIDM2LCA5NSk7XG5cbiAgICB0aGlzLmNhbWVyYSA9IG5ldyBUSFJFRS5QZXJzcGVjdGl2ZUNhbWVyYSg1Niwgd2luZG93LmlubmVyV2lkdGggLyB3aW5kb3cuaW5uZXJIZWlnaHQsIDAuMiwgMjQwKTtcblxuICAgIC8vIDMtcG9pbnQgd29ybGQgbGlnaHQgcmlnIChrZXB0IGNvbnN0YW50IGZvciBXZWJHTDIgc2hhZGVyIHN0YWJpbGl0eSlcbiAgICB0aGlzLmhlbWlMaWdodCA9IG5ldyBUSFJFRS5IZW1pc3BoZXJlTGlnaHQoMHhmZmYzZDYsIDB4NGI1ZTRhLCAxLjQ1KTtcbiAgICB0aGlzLnNjZW5lLmFkZCh0aGlzLmhlbWlMaWdodCk7XG5cbiAgICB0aGlzLnN1bkxpZ2h0ID0gbmV3IFRIUkVFLkRpcmVjdGlvbmFsTGlnaHQoMHhmZmYwY2MsIDIuNSk7XG4gICAgdGhpcy5zdW5MaWdodC5wb3NpdGlvbi5zZXQoMTgsIDMyLCAxNik7XG4gICAgdGhpcy5zdW5MaWdodC5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICBjb25zdCBzaGFkb3dTaXplID0gdGhpcy5pc01vYmlsZVZpZXdwb3J0ID8gNTEyIDogMTAyNDtcbiAgICB0aGlzLnN1bkxpZ2h0LnNoYWRvdy5tYXBTaXplLnNldChzaGFkb3dTaXplLCBzaGFkb3dTaXplKTtcbiAgICB0aGlzLnN1bkxpZ2h0LnNoYWRvdy5jYW1lcmEubmVhciA9IDI7XG4gICAgdGhpcy5zdW5MaWdodC5zaGFkb3cuY2FtZXJhLmZhciA9IDk1O1xuICAgIHRoaXMuc3VuTGlnaHQuc2hhZG93LmNhbWVyYS5sZWZ0ID0gLTI4O1xuICAgIHRoaXMuc3VuTGlnaHQuc2hhZG93LmNhbWVyYS5yaWdodCA9IDI4O1xuICAgIHRoaXMuc3VuTGlnaHQuc2hhZG93LmNhbWVyYS50b3AgPSAyODtcbiAgICB0aGlzLnN1bkxpZ2h0LnNoYWRvdy5jYW1lcmEuYm90dG9tID0gLTI4O1xuICAgIHRoaXMuc3VuTGlnaHQuc2hhZG93LmJpYXMgPSAtMC4wMDA1O1xuICAgIHRoaXMuc2NlbmUuYWRkKHRoaXMuc3VuTGlnaHQpO1xuICAgIHRoaXMuc2NlbmUuYWRkKHRoaXMuc3VuTGlnaHQudGFyZ2V0KTtcblxuICAgIHRoaXMucmltTGlnaHQgPSBuZXcgVEhSRUUuRGlyZWN0aW9uYWxMaWdodCgweDllYzVmZiwgMC42NSk7XG4gICAgdGhpcy5yaW1MaWdodC5wb3NpdGlvbi5zZXQoLTIwLCAxNCwgLTE4KTtcbiAgICB0aGlzLnNjZW5lLmFkZCh0aGlzLnJpbUxpZ2h0KTtcblxuICAgIC8vIEF0bW9zcGhlcmljIGdyYWRpZW50IHNreSBkb21lXG4gICAgdGhpcy5za3lNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgICAgc2lkZTogVEhSRUUuQmFja1NpZGUsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICAgIHVuaWZvcm1zOiB7XG4gICAgICAgIHVaZW5pdGg6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignIzJhNWRiMCcpIH0sXG4gICAgICAgIHVIb3Jpem9uOiB7IHZhbHVlOiBuZXcgVEhSRUUuQ29sb3IoJyNmNGM1ODcnKSB9LFxuICAgICAgICB1R3JvdW5kOiB7IHZhbHVlOiBuZXcgVEhSRUUuQ29sb3IoJyMzZDRmMzgnKSB9LFxuICAgICAgfSxcbiAgICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgICB2YXJ5aW5nIHZlYzMgdldvcmxkRGlyO1xuICAgICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgICAgdmVjNCB3cCA9IG1vZGVsTWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgICB2V29ybGREaXIgPSBub3JtYWxpemUobWF0Myhtb2RlbE1hdHJpeCkgKiBwb3NpdGlvbik7XG4gICAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogdmlld01hdHJpeCAqIHdwO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVaZW5pdGg7XG4gICAgICAgIHVuaWZvcm0gdmVjMyB1SG9yaXpvbjtcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVHcm91bmQ7XG4gICAgICAgIHZhcnlpbmcgdmVjMyB2V29ybGREaXI7XG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICBmbG9hdCBoID0gY2xhbXAodldvcmxkRGlyLnksIC0xLjAsIDEuMCk7XG4gICAgICAgICAgdmVjMyBjb2wgPSBoID49IDAuMFxuICAgICAgICAgICAgPyBtaXgodUhvcml6b24sIHVaZW5pdGgsIHBvdyhtYXgoaCwgMWUtNCksIDAuNTUpKVxuICAgICAgICAgICAgOiBtaXgodUhvcml6b24sIHVHcm91bmQsIHBvdyhtYXgoLWgsIDFlLTQpLCAwLjQ1KSk7XG4gICAgICAgICAgZ2xfRnJhZ0NvbG9yID0gdmVjNChjb2wsIDEuMCk7XG4gICAgICAgICAgI2luY2x1ZGUgPHRvbmVtYXBwaW5nX2ZyYWdtZW50PlxuICAgICAgICAgICNpbmNsdWRlIDxjb2xvcnNwYWNlX2ZyYWdtZW50PlxuICAgICAgICB9XG4gICAgICBgLFxuICAgIH0pO1xuICAgIGNvbnN0IHNreURvbWUgPSBuZXcgVEhSRUUuTWVzaChuZXcgVEhSRUUuU3BoZXJlR2VvbWV0cnkoMTQwLCAyNCwgMTYpLCB0aGlzLnNreU1hdCk7XG4gICAgc2t5RG9tZS5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG4gICAgdGhpcy5zY2VuZS5hZGQoc2t5RG9tZSk7XG5cbiAgICAvLyBDb250YWN0IHNoYWRvdyBzaGFkZXIgbWF0ZXJpYWwgKyBzaW5nbGUgc2hhcmVkIHVuaXQgZ2VvbWV0cnlcbiAgICB0aGlzLnNoYXJlZFNoYWRvd0dlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDEsIDEpO1xuICAgIHRoaXMuc2hhcmVkU2hhZG93R2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgICB0aGlzLmNvbnRhY3RTaGFkb3dNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICAgIHBvbHlnb25PZmZzZXQ6IHRydWUsXG4gICAgICBwb2x5Z29uT2Zmc2V0RmFjdG9yOiAtMSxcbiAgICAgIHVuaWZvcm1zOiB7IHVPcGFjaXR5OiB7IHZhbHVlOiAwLjQ1IH0gfSxcbiAgICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgICB2YXJ5aW5nIHZlYzIgdlV2O1xuICAgICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgICAgdlV2ID0gdXY7XG4gICAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogbW9kZWxWaWV3TWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgfVxuICAgICAgYCxcbiAgICAgIGZyYWdtZW50U2hhZGVyOiBgXG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdU9wYWNpdHk7XG4gICAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICBmbG9hdCBkID0gbGVuZ3RoKHZVdiAtIDAuNSkgKiAyLjA7XG4gICAgICAgICAgZmxvYXQgYWxwaGEgPSAoMS4wIC0gc21vb3Roc3RlcCgwLjE1LCAxLjAsIGQpKSAqIHVPcGFjaXR5O1xuICAgICAgICAgIGdsX0ZyYWdDb2xvciA9IHZlYzQoMC4wNCwgMC4wMywgMC4wOCwgYWxwaGEpO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgIH0pO1xuXG4gICAgLy8gR3JvdW5kIHBsYW5lXG4gICAgY29uc3QgZ3JvdW5kR2VvID0gbmV3IFRIUkVFLkNpcmNsZUdlb21ldHJ5KDQyLCA0OCk7XG4gICAgZ3JvdW5kR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgICBjb25zdCBncm91bmRNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoeyBjb2xvcjogMHhmZmZmZmYsIHJvdWdobmVzczogMC44NSwgbWV0YWxuZXNzOiAwLjA1IH0pO1xuICAgIHRoaXMuZ3JvdW5kTWVzaCA9IG5ldyBUSFJFRS5NZXNoKGdyb3VuZEdlbywgZ3JvdW5kTWF0KTtcbiAgICB0aGlzLmdyb3VuZE1lc2gucmVjZWl2ZVNoYWRvdyA9IHRydWU7XG4gICAgdGhpcy5zY2VuZS5hZGQodGhpcy5ncm91bmRNZXNoKTtcblxuICAgIC8vIFBsYXllciAmIFBldCBncm91cHNcbiAgICB0aGlzLnBsYXllclNoYWRvdyA9IHRoaXMuY3JlYXRlQ29udGFjdFNoYWRvdygxLjMpO1xuICAgIHRoaXMucGxheWVyUm9vdC5hZGQodGhpcy5wbGF5ZXJTaGFkb3cpO1xuICAgIHRoaXMucGxheWVyUm9vdC5hZGQodGhpcy5wbGF5ZXJBdXJhLnJvb3QpO1xuICAgIHRoaXMucGxheWVyUm9vdC5hZGQodGhpcy5tb3VudFJvb3QpO1xuICAgIHRoaXMuc2NlbmUuYWRkKHRoaXMucGxheWVyUm9vdCk7XG4gICAgdGhpcy5zY2VuZS5hZGQodGhpcy5wZXRSb290KTtcbiAgICB0aGlzLnNjZW5lLmFkZCh0aGlzLnJlYWxtR3JvdXApO1xuXG4gICAgLy8gQmF0dGxlIER1ZWwgQ2lyY2xlIGdyb3VwXG4gICAgdGhpcy5iYXR0bGVHcm91cC52aXNpYmxlID0gZmFsc2U7XG4gICAgY29uc3QgcmluZ0dlbyA9IG5ldyBUSFJFRS5SaW5nR2VvbWV0cnkoNS42LCA2LjIsIDQ4KTtcbiAgICByaW5nR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgICBjb25zdCByaW5nTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgIGNvbG9yOiAweGY0Y2M2YyxcbiAgICAgIGVtaXNzaXZlOiAweGY0Y2M2YyxcbiAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjUsXG4gICAgICBzaWRlOiBUSFJFRS5Eb3VibGVTaWRlLFxuICAgICAgcm91Z2huZXNzOiAwLjMsXG4gICAgfSk7XG4gICAgdGhpcy5iYXR0bGVSaW5nTWVzaCA9IG5ldyBUSFJFRS5NZXNoKHJpbmdHZW8sIHJpbmdNYXQpO1xuICAgIHRoaXMuYmF0dGxlUmluZ01lc2gucG9zaXRpb24ueSA9IDAuMDU7XG4gICAgdGhpcy5iYXR0bGVHcm91cC5hZGQodGhpcy5iYXR0bGVSaW5nTWVzaCk7XG5cbiAgICAvLyBJbm5lciBydW5lIHNpZ2lsXG4gICAgY29uc3QgaW5uZXJHZW8gPSBuZXcgVEhSRUUuUmluZ0dlb21ldHJ5KDIuMiwgMi40LCAzMik7XG4gICAgaW5uZXJHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgIGNvbnN0IGlubmVyTWVzaCA9IG5ldyBUSFJFRS5NZXNoKGlubmVyR2VvLCByaW5nTWF0KTtcbiAgICBpbm5lck1lc2gucG9zaXRpb24ueSA9IDAuMDU7XG4gICAgdGhpcy5iYXR0bGVHcm91cC5hZGQoaW5uZXJNZXNoKTtcblxuICAgIC8vIFdhcmQgc2hpZWxkIHNwaGVyZSAoc2hvd24gd2hlbiBwbGF5ZXIgaGFzIGFjdGl2ZSBwbGF5ZXItY2FzdCB3YXJkKVxuICAgIGNvbnN0IHdhcmRHZW8gPSBuZXcgVEhSRUUuU3BoZXJlR2VvbWV0cnkoMS4zNSwgMjAsIDE0KTtcbiAgICBjb25zdCB3YXJkTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgIGNvbG9yOiAweDRjYzlmMCxcbiAgICAgIGVtaXNzaXZlOiAweDRjYzlmMCxcbiAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjIsXG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIG9wYWNpdHk6IDAuMjgsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICAgIHJvdWdobmVzczogMC4xNSxcbiAgICB9KTtcbiAgICB0aGlzLmJhdHRsZVdhcmRNZXNoID0gbmV3IFRIUkVFLk1lc2god2FyZEdlbywgd2FyZE1hdCk7XG4gICAgdGhpcy5iYXR0bGVXYXJkTWVzaC5wb3NpdGlvbi5zZXQoMCwgMS4xNSwgMCk7XG4gICAgdGhpcy5iYXR0bGVXYXJkTWVzaC52aXNpYmxlID0gZmFsc2U7XG4gICAgdGhpcy5wbGF5ZXJSb290LmFkZCh0aGlzLmJhdHRsZVdhcmRNZXNoKTtcblxuICAgIHRoaXMuc2NlbmUuYWRkKHRoaXMuYmF0dGxlR3JvdXApO1xuXG4gICAgLy8gUG9zdC1wcm9jZXNzaW5nIGNvbXBvc2VyIChzZWxlY3RpdmUgYmxvb20ga2VwdCBhdCBoYWxmIHJlc29sdXRpb24pXG4gICAgdGhpcy5jb21wb3NlciA9IG5ldyBFZmZlY3RDb21wb3Nlcih0aGlzLnJlbmRlcmVyKTtcbiAgICB0aGlzLmNvbXBvc2VyLmFkZFBhc3MobmV3IFJlbmRlclBhc3ModGhpcy5zY2VuZSwgdGhpcy5jYW1lcmEpKTtcbiAgICB0aGlzLmJsb29tUGFzcyA9IG5ldyBVbnJlYWxCbG9vbVBhc3MoXG4gICAgICBuZXcgVEhSRUUuVmVjdG9yMihNYXRoLm1heCgxLCBNYXRoLmZsb29yKHdpbmRvdy5pbm5lcldpZHRoIC8gMikpLCBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHdpbmRvdy5pbm5lckhlaWdodCAvIDIpKSksXG4gICAgICAwLjI4LFxuICAgICAgMC40MixcbiAgICAgIDAuOVxuICAgICk7XG4gICAgdGhpcy5jb21wb3Nlci5hZGRQYXNzKHRoaXMuYmxvb21QYXNzKTtcbiAgICB0aGlzLmNvbXBvc2VyLmFkZFBhc3MobmV3IE91dHB1dFBhc3MoKSk7XG5cbiAgICAvLyBQcmUtYWxsb2NhdGUgbGlnaHR3ZWlnaHQgc3BhcmsgcGFydGljbGUgcG9vbCAodW5saXQgSERSIE1lc2hCYXNpY01hdGVyaWFsIHRyaWdnZXJzIGJsb29tIGNoZWFwbHkpXG4gICAgY29uc3Qgc3BhcmtHZW8gPSBuZXcgVEhSRUUuT2N0YWhlZHJvbkdlb21ldHJ5KDAuMTQsIDApO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgOTA7IGkrKykge1xuICAgICAgY29uc3QgbWF0ID0gbmV3IFRIUkVFLk1lc2hCYXNpY01hdGVyaWFsKHtcbiAgICAgICAgY29sb3I6IDB4ZmZhYTQ0LFxuICAgICAgICB0b25lTWFwcGVkOiBmYWxzZSxcbiAgICAgIH0pO1xuICAgICAgY29uc3QgbWVzaCA9IG5ldyBUSFJFRS5NZXNoKHNwYXJrR2VvLCBtYXQpO1xuICAgICAgbWVzaC52aXNpYmxlID0gZmFsc2U7XG4gICAgICB0aGlzLnNjZW5lLmFkZChtZXNoKTtcbiAgICAgIHRoaXMuc3BhcmtQb29sLnB1c2goeyBtZXNoLCBtYXQsIHZlbDogbmV3IFRIUkVFLlZlY3RvcjMoKSwgbGlmZTogMCwgbWF4TGlmZTogMSB9KTtcbiAgICB9XG5cbiAgICAvLyBQcmUtYWxsb2NhdGUgc3BlbGwgcHJvamVjdGlsZSBwb29sICh6ZXJvIHJ1bnRpbWUgZ2VvbWV0cnkvbWF0ZXJpYWwgYWxsb2NhdGlvbiBpbiBiYXR0bGUpXG4gICAgY29uc3QgcHJvakdlbyA9IG5ldyBUSFJFRS5TcGhlcmVHZW9tZXRyeSgwLjMyLCAxMiwgMTApO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgNjsgaSsrKSB7XG4gICAgICBjb25zdCBtYXQgPSBuZXcgVEhSRUUuTWVzaEJhc2ljTWF0ZXJpYWwoe1xuICAgICAgICBjb2xvcjogMHhmZmFhNDQsXG4gICAgICAgIHRvbmVNYXBwZWQ6IGZhbHNlLFxuICAgICAgfSk7XG4gICAgICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2gocHJvakdlbywgbWF0KTtcbiAgICAgIG1lc2gudmlzaWJsZSA9IGZhbHNlO1xuICAgICAgdGhpcy5zY2VuZS5hZGQobWVzaCk7XG4gICAgICB0aGlzLnByb2plY3RpbGVQb29sLnB1c2goeyBtZXNoLCBtYXQsIGluVXNlOiBmYWxzZSB9KTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgbG9hZEFzc2V0cygpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBnbHRmTG9hZGVyID0gbmV3IEdMVEZMb2FkZXIoKTtcbiAgICBjb25zdCB0ZXhMb2FkZXIgPSBuZXcgVEhSRUUuVGV4dHVyZUxvYWRlcigpO1xuXG4gICAgY29uc3QgW3dpekdsdGYsIHBldEdsdGYsIGVuZW1pZXNHbHRmLCBwcm9wc0dsdGYsIG1vdW50c0dsdGYsIHRDb3VydCwgdFdpbGRzLCB0VGVtcGVzdCwgdE9ic10gPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgICBnbHRmTG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL21vZGVscy93aXphcmQuZ2xiJyksXG4gICAgICBnbHRmTG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL21vZGVscy9wZXQuZ2xiJyksXG4gICAgICBnbHRmTG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL21vZGVscy9lbmVtaWVzLmdsYicpLFxuICAgICAgZ2x0ZkxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvcHJvcHMuZ2xiJyksXG4gICAgICBnbHRmTG9hZGVyLmxvYWRBc3luYygnYXNzZXRzL21vZGVscy9tb3VudHMuZ2xiJyksXG4gICAgICB0ZXhMb2FkZXIubG9hZEFzeW5jKFJFQUxNX0NPTkZJR1Muc3VubGl0X2NvdXJ0eWFyZC50ZXh0dXJlUGF0aCksXG4gICAgICB0ZXhMb2FkZXIubG9hZEFzeW5jKFJFQUxNX0NPTkZJR1Mud2hpc3BlcmluZ193aWxkcy50ZXh0dXJlUGF0aCksXG4gICAgICB0ZXhMb2FkZXIubG9hZEFzeW5jKFJFQUxNX0NPTkZJR1MudGVtcGVzdF9jcmFncy50ZXh0dXJlUGF0aCksXG4gICAgICB0ZXhMb2FkZXIubG9hZEFzeW5jKFJFQUxNX0NPTkZJR1Mub2JzaWRpYW5fc3BpcmUudGV4dHVyZVBhdGgpLFxuICAgIF0pO1xuXG4gICAgZm9yIChjb25zdCB0ZXggb2YgW3RDb3VydCwgdFdpbGRzLCB0VGVtcGVzdCwgdE9ic10pIHtcbiAgICAgIHRleC5jb2xvclNwYWNlID0gVEhSRUUuU1JHQkNvbG9yU3BhY2U7XG4gICAgICB0ZXgud3JhcFMgPSBUSFJFRS5SZXBlYXRXcmFwcGluZztcbiAgICAgIHRleC53cmFwVCA9IFRIUkVFLlJlcGVhdFdyYXBwaW5nO1xuICAgICAgdGV4LnJlcGVhdC5zZXQoMTQsIDE0KTtcbiAgICAgIHRleC5hbmlzb3Ryb3B5ID0gNDtcbiAgICB9XG4gICAgdGhpcy5ncm91bmRUZXh0dXJlcy5zdW5saXRfY291cnR5YXJkID0gdENvdXJ0O1xuICAgIHRoaXMuZ3JvdW5kVGV4dHVyZXMud2hpc3BlcmluZ193aWxkcyA9IHRXaWxkcztcbiAgICB0aGlzLmdyb3VuZFRleHR1cmVzLnRlbXBlc3RfY3JhZ3MgPSB0VGVtcGVzdDtcbiAgICB0aGlzLmdyb3VuZFRleHR1cmVzLm9ic2lkaWFuX3NwaXJlID0gdE9icztcblxuICAgIHRoaXMud2l6YXJkVGVtcGxhdGUgPSB3aXpHbHRmLnNjZW5lO1xuICAgIHRoaXMucGV0VGVtcGxhdGUgPSBwZXRHbHRmLnNjZW5lO1xuXG4gICAgZm9yIChjb25zdCBjaGlsZCBvZiBlbmVtaWVzR2x0Zi5zY2VuZS5jaGlsZHJlbikge1xuICAgICAgdGhpcy5lbmVteVRlbXBsYXRlc1tjaGlsZC5uYW1lXSA9IGNoaWxkO1xuICAgIH1cbiAgICBmb3IgKGNvbnN0IGNoaWxkIG9mIHByb3BzR2x0Zi5zY2VuZS5jaGlsZHJlbikge1xuICAgICAgdGhpcy5wcm9wVGVtcGxhdGVzW2NoaWxkLm5hbWVdID0gY2hpbGQ7XG4gICAgfVxuICAgIGZvciAoY29uc3QgY2hpbGQgb2YgbW91bnRzR2x0Zi5zY2VuZS5jaGlsZHJlbikge1xuICAgICAgdGhpcy5tb3VudFRlbXBsYXRlc1tjaGlsZC5uYW1lXSA9IGNoaWxkO1xuICAgIH1cblxuICAgIHRoaXMuc2V0dXBQbGF5ZXJBbmRQZXQoKTtcbiAgICB0aGlzLmxvYWRSZWFsbSgnc3VubGl0X2NvdXJ0eWFyZCcsIFtdKTtcblxuICAgIGF3YWl0IHdhcm11cFNoYWRlcnMoe1xuICAgICAgcmVuZGVyZXI6IHRoaXMucmVuZGVyZXIsXG4gICAgICBzY2VuZTogdGhpcy5zY2VuZSxcbiAgICAgIGNhbWVyYTogdGhpcy5jYW1lcmEsXG4gICAgICBjb21wb3NlcjogdGhpcy5jb21wb3NlcixcbiAgICAgIGRlZmVycmVkT2JqZWN0czogT2JqZWN0LnZhbHVlcyh0aGlzLm1vdW50VGVtcGxhdGVzKSxcbiAgICAgIHRleHR1cmVzOiBbdENvdXJ0LCB0V2lsZHMsIHRUZW1wZXN0LCB0T2JzXSxcbiAgICB9KTtcbiAgfVxuXG4gIHByaXZhdGUgc2V0dXBQbGF5ZXJBbmRQZXQoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMud2l6YXJkVGVtcGxhdGUpIHtcbiAgICAgIHRoaXMucGxheWVyTW9kZWwgPSB0aGlzLndpemFyZFRlbXBsYXRlLmNsb25lKHRydWUpO1xuICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5yb3RhdGlvbi55ID0gTWF0aC5QSTtcbiAgICAgIHRoaXMucGxheWVyTW9kZWwudHJhdmVyc2UoKG9iaikgPT4ge1xuICAgICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgICAgIG9iai5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICAgICAgICBvYmoucmVjZWl2ZVNoYWRvdyA9IHRydWU7XG4gICAgICAgICAgY29uc3Qgb3JpZyA9IG9iai5tYXRlcmlhbCBhcyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbDtcbiAgICAgICAgICBpZiAob3JpZyAmJiBvcmlnLm5hbWUpIHtcbiAgICAgICAgICAgIGlmICghdGhpcy5wbGF5ZXJNYXRlcmlhbHNbb3JpZy5uYW1lXSkge1xuICAgICAgICAgICAgICB0aGlzLnBsYXllck1hdGVyaWFsc1tvcmlnLm5hbWVdID0gb3JpZy5jbG9uZSgpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgb2JqLm1hdGVyaWFsID0gdGhpcy5wbGF5ZXJNYXRlcmlhbHNbb3JpZy5uYW1lXTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgICAgaWYgKG9iai5uYW1lKSB7XG4gICAgICAgICAgdGhpcy5wbGF5ZXJQYXJ0c1tvYmoubmFtZV0gPSBvYmo7XG4gICAgICAgIH1cbiAgICAgIH0pO1xuICAgICAgdGhpcy5wbGF5ZXJSb290LmFkZCh0aGlzLnBsYXllck1vZGVsKTtcbiAgICB9XG5cbiAgICBpZiAodGhpcy5wZXRUZW1wbGF0ZSkge1xuICAgICAgdGhpcy5wZXRNb2RlbCA9IHRoaXMucGV0VGVtcGxhdGUuY2xvbmUodHJ1ZSk7XG4gICAgICB0aGlzLnBldE1vZGVsLnJvdGF0aW9uLnkgPSBNYXRoLlBJO1xuICAgICAgdGhpcy5wZXRNb2RlbC50cmF2ZXJzZSgob2JqKSA9PiB7XG4gICAgICAgIGlmIChvYmogaW5zdGFuY2VvZiBUSFJFRS5NZXNoKSB7XG4gICAgICAgICAgb2JqLmNhc3RTaGFkb3cgPSB0cnVlO1xuICAgICAgICB9XG4gICAgICAgIGlmIChvYmoubmFtZSA9PT0gJ1BldFdpbmdMUGl2b3QnKSB0aGlzLnBldFdpbmdMID0gb2JqO1xuICAgICAgICBpZiAob2JqLm5hbWUgPT09ICdQZXRXaW5nUlBpdm90JykgdGhpcy5wZXRXaW5nUiA9IG9iajtcbiAgICAgIH0pO1xuICAgICAgdGhpcy5wZXRSb290LmFkZCh0aGlzLnBldE1vZGVsKTtcbiAgICAgIHRoaXMucGV0Um9vdC5wb3NpdGlvbi5zZXQoMS4zLCAxLjMsIDEyLjUpO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBzZXRNb3VudFZpc3VhbChtb3VudElkOiBNb3VudElkIHwgbnVsbCwgc2lsZW50ID0gZmFsc2UpOiB2b2lkIHtcbiAgICBjb25zdCBwcmV2SWQgPSB0aGlzLmFjdGl2ZU1vdW50SWQ7XG4gICAgdGhpcy5hY3RpdmVNb3VudElkID0gbW91bnRJZDtcblxuICAgIHdoaWxlICh0aGlzLm1vdW50Um9vdC5jaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgICB0aGlzLm1vdW50Um9vdC5yZW1vdmUodGhpcy5tb3VudFJvb3QuY2hpbGRyZW5bMF0pO1xuICAgIH1cbiAgICB0aGlzLm1vdW50TW9kZWwgPSBudWxsO1xuICAgIHRoaXMuc3RhZ0xlZ3MgPSB7fTtcblxuICAgIGlmIChtb3VudElkKSB7XG4gICAgICBjb25zdCBkZWYgPSBNT1VOVF9NQVBbbW91bnRJZF07XG4gICAgICBjb25zdCB0cGwgPSB0aGlzLm1vdW50VGVtcGxhdGVzW2RlZi5tb2RlbE5hbWVdO1xuICAgICAgaWYgKHRwbCkge1xuICAgICAgICBjb25zdCBjbG9uZSA9IHRwbC5jbG9uZSh0cnVlKTtcbiAgICAgICAgY2xvbmUucm90YXRpb24ueSA9IE1hdGguUEk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhjbG9uZSk7XG4gICAgICAgIGNsb25lLnRyYXZlcnNlKChvYmopID0+IHtcbiAgICAgICAgICBpZiAob2JqLm5hbWUgPT09ICdTdGFnTGVnRkwnIHx8IG9iai5uYW1lID09PSAnU3RhZ0xlZ0ZSJyB8fCBvYmoubmFtZSA9PT0gJ1N0YWdMZWdCTCcgfHwgb2JqLm5hbWUgPT09ICdTdGFnTGVnQlInKSB7XG4gICAgICAgICAgICB0aGlzLnN0YWdMZWdzW29iai5uYW1lXSA9IG9iajtcbiAgICAgICAgICB9XG4gICAgICAgIH0pO1xuICAgICAgICB0aGlzLm1vdW50TW9kZWwgPSBjbG9uZTtcbiAgICAgICAgdGhpcy5tb3VudFJvb3QuYWRkKGNsb25lKTtcbiAgICAgIH1cbiAgICAgIHRoaXMubW91bnRSb290LnBvc2l0aW9uLnNldCgwLCBtb3VudElkID09PSAnZmx5aW5nX2NhcnBldCcgPyAwLjUyIDogMCwgMCk7XG4gICAgICB0aGlzLm1vdW50Um9vdC5yb3RhdGlvbi5zZXQoMCwgMCwgMCk7XG4gICAgICB0aGlzLm1vdW50UG9wVGltZXIgPSAwLjI4O1xuICAgICAgaWYgKHRoaXMucGxheWVyTW9kZWwpIHtcbiAgICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5wb3NpdGlvbi55ID0gZGVmLnJpZGVySGVpZ2h0O1xuICAgICAgfVxuICAgICAgdGhpcy5wbGF5ZXJTaGFkb3cuc2NhbGUuc2V0U2NhbGFyKG1vdW50SWQgPT09ICdhc3RyYWxfc3RhZycgPyAxLjU1IDogMS4zNSk7XG4gICAgICBpZiAoIXNpbGVudCkge1xuICAgICAgICB0aGlzLnNwYXduU3BhcmtzKHRoaXMucGxheWVyUG9zLmNsb25lKCkuYWRkKG5ldyBUSFJFRS5WZWN0b3IzKDAsIDAuOSwgMCkpLCBkZWYudHJhaWxDb2xvciwgMjYpO1xuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICBpZiAodGhpcy5wbGF5ZXJNb2RlbCkge1xuICAgICAgICB0aGlzLnBsYXllck1vZGVsLnBvc2l0aW9uLnkgPSAwO1xuICAgICAgICB0aGlzLnBsYXllck1vZGVsLnJvdGF0aW9uLnggPSAwO1xuICAgICAgfVxuICAgICAgdGhpcy5wbGF5ZXJTaGFkb3cuc2NhbGUuc2V0U2NhbGFyKDEuMCk7XG4gICAgICBpZiAoIXNpbGVudCAmJiBwcmV2SWQpIHtcbiAgICAgICAgY29uc3QgcHJldkNvbG9yID0gTU9VTlRfTUFQW3ByZXZJZF0/LnRyYWlsQ29sb3IgPz8gMHhmNGNjNmM7XG4gICAgICAgIHRoaXMuc3Bhd25TcGFya3ModGhpcy5wbGF5ZXJQb3MuY2xvbmUoKS5hZGQobmV3IFRIUkVFLlZlY3RvcjMoMCwgMC44LCAwKSksIHByZXZDb2xvciwgMTgpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBhcHBseVdpemFyZEN1c3RvbWl6YXRpb24oXG4gICAgY3VzdG9tOiBXaXphcmRDdXN0b21pemF0aW9uLFxuICAgIGVxdWlwcGVkUm9iZUlkPzogc3RyaW5nLFxuICAgIHRyaWdnZXJQdWxzZSA9IGZhbHNlXG4gICk6IHZvaWQge1xuICAgIGNvbnN0IHNjaG9vbCA9IFNDSE9PTF9JTkZPW2N1c3RvbS5zY2hvb2xdO1xuICAgIHRoaXMucGxheWVyQXVyYS5zZXRTY2hvb2woY3VzdG9tLnNjaG9vbCwgdHJpZ2dlclB1bHNlKTtcbiAgICBjb25zdCByb2JlR2VhciA9IGVxdWlwcGVkUm9iZUlkID8gR0VBUl9NQVBbZXF1aXBwZWRSb2JlSWRdIDogdW5kZWZpbmVkO1xuICAgIGNvbnN0IHJvYmVIZXggPSByb2JlR2Vhcj8ucm9iZVRpbnQgfHwgY3VzdG9tLnJvYmVDb2xvcjtcblxuICAgIGlmICh0aGlzLnBsYXllck1hdGVyaWFscy5XaXphcmRSb2JlTWF0KSB7XG4gICAgICB0aGlzLnBsYXllck1hdGVyaWFscy5XaXphcmRSb2JlTWF0LmNvbG9yLnNldChyb2JlSGV4KTtcbiAgICB9XG4gICAgaWYgKHRoaXMucGxheWVyTWF0ZXJpYWxzLldpemFyZEhvb2RJbm5lck1hdCkge1xuICAgICAgdGhpcy5wbGF5ZXJNYXRlcmlhbHMuV2l6YXJkSG9vZElubmVyTWF0LmNvbG9yLnNldChyb2JlSGV4KS5tdWx0aXBseVNjYWxhcigwLjE2KTtcbiAgICB9XG4gICAgaWYgKHRoaXMucGxheWVyTWF0ZXJpYWxzLldpemFyZFNraW5NYXQpIHtcbiAgICAgIHRoaXMucGxheWVyTWF0ZXJpYWxzLldpemFyZFNraW5NYXQuY29sb3Iuc2V0KGN1c3RvbS5za2luQ29sb3IpO1xuICAgIH1cbiAgICBpZiAodGhpcy5wbGF5ZXJNYXRlcmlhbHMuV2l6YXJkSGFpck1hdCkge1xuICAgICAgdGhpcy5wbGF5ZXJNYXRlcmlhbHMuV2l6YXJkSGFpck1hdC5jb2xvci5zZXQoY3VzdG9tLmhhaXJDb2xvcik7XG4gICAgfVxuICAgIGlmICh0aGlzLnBsYXllck1hdGVyaWFscy5TdGFmZk9yYk1hdCkge1xuICAgICAgdGhpcy5wbGF5ZXJNYXRlcmlhbHMuU3RhZmZPcmJNYXQuY29sb3Iuc2V0KHNjaG9vbC5jb2xvcik7XG4gICAgICB0aGlzLnBsYXllck1hdGVyaWFscy5TdGFmZk9yYk1hdC5lbWlzc2l2ZS5zZXQoc2Nob29sLmNvbG9yKTtcbiAgICAgIHRoaXMucGxheWVyTWF0ZXJpYWxzLlN0YWZmT3JiTWF0LmVtaXNzaXZlSW50ZW5zaXR5ID0gMS44O1xuICAgIH1cblxuICAgIGlmICh0aGlzLnBsYXllclBhcnRzLkhhdFBvaW50ZWQpIHRoaXMucGxheWVyUGFydHMuSGF0UG9pbnRlZC52aXNpYmxlID0gY3VzdG9tLmhhdFN0eWxlID09PSAncG9pbnRlZCc7XG4gICAgaWYgKHRoaXMucGxheWVyUGFydHMuSGF0SG9vZCkgdGhpcy5wbGF5ZXJQYXJ0cy5IYXRIb29kLnZpc2libGUgPSBjdXN0b20uaGF0U3R5bGUgPT09ICdob29kJztcbiAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5IYXRDcm93bikgdGhpcy5wbGF5ZXJQYXJ0cy5IYXRDcm93bi52aXNpYmxlID0gY3VzdG9tLmhhdFN0eWxlID09PSAnY3Jvd24nO1xuXG4gICAgaWYgKHRoaXMucGxheWVyUGFydHMuV2VhcG9uU3RhZmYpIHtcbiAgICAgIHRoaXMucGxheWVyUGFydHMuV2VhcG9uU3RhZmYudmlzaWJsZSA9IGN1c3RvbS53ZWFwb25TdHlsZSA9PT0gJ3N0YWZmJyB8fCBjdXN0b20ud2VhcG9uU3R5bGUgPT09ICd0d2luJztcbiAgICB9XG4gICAgaWYgKHRoaXMucGxheWVyUGFydHMuV2VhcG9uVG9tZSkge1xuICAgICAgdGhpcy5wbGF5ZXJQYXJ0cy5XZWFwb25Ub21lLnZpc2libGUgPSBjdXN0b20ud2VhcG9uU3R5bGUgPT09ICd0b21lJyB8fCBjdXN0b20ud2VhcG9uU3R5bGUgPT09ICd0d2luJztcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgbG9hZFJlYWxtKHJlYWxtSWQ6IFJlYWxtSWQsIGNvbGxlY3RlZFNoYXJkczogc3RyaW5nW10pOiB2b2lkIHtcbiAgICB0aGlzLmN1cnJlbnRSZWFsbSA9IHJlYWxtSWQ7XG4gICAgY29uc3QgY2ZnID0gUkVBTE1fQ09ORklHU1tyZWFsbUlkXTtcblxuICAgIC8vIERpc3Bvc2UgcHJldmlvdXNseSBhbGxvY2F0ZWQgcmVhbG0gZ2VvbWV0cmllcyAmIGNsb25lZCBtYXRlcmlhbHMgYmVmb3JlIGNsZWFyaW5nXG4gICAgdGhpcy5jbGVhclNjYWxpbmdCb3NzKCk7XG4gICAgZm9yIChjb25zdCByZXMgb2YgdGhpcy5yZWFsbURpc3Bvc2FibGVzKSB7XG4gICAgICByZXMuZGlzcG9zZSgpO1xuICAgIH1cbiAgICB0aGlzLnJlYWxtRGlzcG9zYWJsZXMubGVuZ3RoID0gMDtcblxuICAgIC8vIENsZWFyIHByZXZpb3VzIHJlYWxtIG9iamVjdHNcbiAgICB3aGlsZSAodGhpcy5yZWFsbUdyb3VwLmNoaWxkcmVuLmxlbmd0aCA+IDApIHtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5yZW1vdmUodGhpcy5yZWFsbUdyb3VwLmNoaWxkcmVuWzBdKTtcbiAgICB9XG4gICAgdGhpcy5wb3J0YWxzID0gW107XG4gICAgdGhpcy5ucGNzID0gW107XG4gICAgdGhpcy5lbmVtaWVzID0gW107XG4gICAgdGhpcy5zaGFyZHMgPSBbXTtcbiAgICB0aGlzLmNvbGxpZGVycyA9IFtdO1xuICAgIHRoaXMuc3Rvcm1TcGlyZU9yYnMgPSBbXTtcbiAgICB0aGlzLnBhdmlsaW9uUmluZyA9IG51bGw7XG4gICAgdGhpcy5wYXZpbGlvblBldCA9IG51bGw7XG4gICAgdGhpcy5maW5hbEJvc3NBbHRhclBvcyA9IG51bGw7XG4gICAgdGhpcy5maW5hbEJvc3NTZWFsUmluZyA9IG51bGw7XG5cbiAgICAvLyBBdG1vc3BoZXJlICYgTGlnaHRpbmdcbiAgICB0aGlzLnNreU1hdC51bmlmb3Jtcy51WmVuaXRoLnZhbHVlLnNldChjZmcuc2t5WmVuaXRoKTtcbiAgICB0aGlzLnNreU1hdC51bmlmb3Jtcy51SG9yaXpvbi52YWx1ZS5zZXQoY2ZnLnNreUhvcml6b24pO1xuICAgIHRoaXMuc2t5TWF0LnVuaWZvcm1zLnVHcm91bmQudmFsdWUuc2V0KGNmZy5za3lHcm91bmQpO1xuICAgIGNvbnN0IGZvZyA9IHRoaXMuc2NlbmUuZm9nIGFzIFRIUkVFLkZvZztcbiAgICBmb2cuY29sb3Iuc2V0SGV4KGNmZy5mb2dDb2xvcik7XG4gICAgZm9nLm5lYXIgPSBjZmcuZm9nTmVhcjtcbiAgICBmb2cuZmFyID0gY2ZnLmZvZ0ZhcjtcblxuICAgIHRoaXMuaGVtaUxpZ2h0LmNvbG9yLnNldEhleChjZmcuaGVtaVNreSk7XG4gICAgdGhpcy5oZW1pTGlnaHQuZ3JvdW5kQ29sb3Iuc2V0SGV4KGNmZy5oZW1pR3JvdW5kKTtcbiAgICB0aGlzLmhlbWlMaWdodC5pbnRlbnNpdHkgPSBjZmcuaGVtaUludGVuc2l0eTtcbiAgICB0aGlzLnN1bkxpZ2h0LmNvbG9yLnNldEhleChjZmcuc3VuQ29sb3IpO1xuICAgIHRoaXMuc3VuTGlnaHQuaW50ZW5zaXR5ID0gY2ZnLnN1bkludGVuc2l0eTtcblxuICAgIGNvbnN0IGdNYXQgPSB0aGlzLmdyb3VuZE1lc2gubWF0ZXJpYWwgYXMgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWw7XG4gICAgY29uc3QgbmV4dE1hcCA9IHRoaXMuZ3JvdW5kVGV4dHVyZXNbcmVhbG1JZF0gfHwgbnVsbDtcbiAgICBjb25zdCBtYXBQcmVzZW5jZUNoYW5nZWQgPSBCb29sZWFuKGdNYXQubWFwKSAhPT0gQm9vbGVhbihuZXh0TWFwKTtcbiAgICBnTWF0Lm1hcCA9IG5leHRNYXA7XG4gICAgaWYgKG1hcFByZXNlbmNlQ2hhbmdlZCkgZ01hdC5uZWVkc1VwZGF0ZSA9IHRydWU7XG5cbiAgICAvLyBDZW50cmFsIEFyY2FuZSBGb3VudGFpbiAoU3VubGl0IENvdXJ0eWFyZClcbiAgICBpZiAoY2ZnLmhhc0ZvdW50YWluICYmIHRoaXMucHJvcFRlbXBsYXRlcy5BcmNhbmVGb3VudGFpbikge1xuICAgICAgY29uc3QgZiA9IHRoaXMucHJvcFRlbXBsYXRlcy5BcmNhbmVGb3VudGFpbi5jbG9uZSh0cnVlKTtcbiAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhmKTtcbiAgICAgIGYucG9zaXRpb24uc2V0KDAsIDAsIDApO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChmKTtcbiAgICAgIHRoaXMuY29sbGlkZXJzLnB1c2goeyB4OiAwLCB6OiAwLCByOiAzLjEgfSk7XG4gICAgfVxuXG4gICAgLy8gUGV0IFRyYWluaW5nIFBhdmlsaW9uIExhbmRtYXJrIChTdW5saXQgQ291cnR5YXJkKVxuICAgIGlmIChjZmcucGV0UGF2aWxpb25Qb3MpIHtcbiAgICAgIGNvbnN0IHB4ID0gY2ZnLnBldFBhdmlsaW9uUG9zLng7XG4gICAgICBjb25zdCBweiA9IGNmZy5wZXRQYXZpbGlvblBvcy56O1xuICAgICAgY29uc3QgcGF2UmluZ0dlbyA9IG5ldyBUSFJFRS5SaW5nR2VvbWV0cnkoMi44LCAzLjI1LCAzNik7XG4gICAgICBwYXZSaW5nR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgICAgIGNvbnN0IHBhdlJpbmdNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgICBjb2xvcjogMHgzOGJkZjgsXG4gICAgICAgIGVtaXNzaXZlOiAweDM4YmRmOCxcbiAgICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuNSxcbiAgICAgICAgc2lkZTogVEhSRUUuRG91YmxlU2lkZSxcbiAgICAgICAgcm91Z2huZXNzOiAwLjI1LFxuICAgICAgfSk7XG4gICAgICB0aGlzLnJlYWxtRGlzcG9zYWJsZXMucHVzaChwYXZSaW5nR2VvLCBwYXZSaW5nTWF0KTtcbiAgICAgIHRoaXMucGF2aWxpb25SaW5nID0gbmV3IFRIUkVFLk1lc2gocGF2UmluZ0dlbywgcGF2UmluZ01hdCk7XG4gICAgICB0aGlzLnBhdmlsaW9uUmluZy5wb3NpdGlvbi5zZXQocHgsIDAuMDUsIHB6KTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQodGhpcy5wYXZpbGlvblJpbmcpO1xuXG4gICAgICAvLyBGb3VyIGRlY29yYXRpdmUgY3J5c3RhbCBweWxvbnMgYXJvdW5kIHRoZSBQZXQgUGF2aWxpb25cbiAgICAgIGlmICh0aGlzLnByb3BUZW1wbGF0ZXMuQ3J5c3RhbENsdXN0ZXIpIHtcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCA0OyBpKyspIHtcbiAgICAgICAgICBjb25zdCBhbmcgPSAoaSAvIDQpICogTWF0aC5QSSAqIDIgKyBNYXRoLlBJIC8gNDtcbiAgICAgICAgICBjb25zdCBjeCA9IHB4ICsgTWF0aC5jb3MoYW5nKSAqIDMuMTtcbiAgICAgICAgICBjb25zdCBjeiA9IHB6ICsgTWF0aC5zaW4oYW5nKSAqIDMuMTtcbiAgICAgICAgICBjb25zdCBjT2JqID0gdGhpcy5wcm9wVGVtcGxhdGVzLkNyeXN0YWxDbHVzdGVyLmNsb25lKHRydWUpO1xuICAgICAgICAgIGNPYmouc2NhbGUuc2V0U2NhbGFyKDAuNjUpO1xuICAgICAgICAgIGNPYmoucG9zaXRpb24uc2V0KGN4LCAwLCBjeik7XG4gICAgICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKGNPYmopO1xuICAgICAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQoY09iaik7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gSG92ZXJpbmcgZGVtb25zdHJhdGlvbiBmYW1pbGlhciBuZXh0IHRvIFBldCBNYXN0ZXIgUm93YW5cbiAgICAgIGlmICh0aGlzLnBldFRlbXBsYXRlKSB7XG4gICAgICAgIGNvbnN0IHBEZW1vID0gdGhpcy5wZXRUZW1wbGF0ZS5jbG9uZSh0cnVlKTtcbiAgICAgICAgcERlbW8uc2NhbGUuc2V0U2NhbGFyKDAuOTUpO1xuICAgICAgICBwRGVtby5wb3NpdGlvbi5zZXQocHggKyAxLjM1LCAxLjQsIHB6ICsgMC42KTtcbiAgICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChwRGVtbyk7XG4gICAgICAgIHRoaXMucGF2aWxpb25QZXQgPSBwRGVtbztcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBGaW5hbCA0LVJlYWxtIENhdGFjbHlzbWljIFNvdmVyZWlnbiBCb3NzIEFsdGFyIChPYnNpZGlhbiBTcGlyZSlcbiAgICBpZiAoY2ZnLmZpbmFsQm9zc1Bvcykge1xuICAgICAgY29uc3QgYnggPSBjZmcuZmluYWxCb3NzUG9zLng7XG4gICAgICBjb25zdCBieiA9IGNmZy5maW5hbEJvc3NQb3MuejtcbiAgICAgIHRoaXMuZmluYWxCb3NzQWx0YXJQb3MgPSBuZXcgVEhSRUUuVmVjdG9yMyhieCwgMCwgYnopO1xuXG4gICAgICBjb25zdCBzZWFsR2VvID0gbmV3IFRIUkVFLlJpbmdHZW9tZXRyeSgzLjQsIDQuMSwgNDQpO1xuICAgICAgc2VhbEdlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gICAgICBjb25zdCBzZWFsTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgICAgY29sb3I6IDB4YzA4NGZjLFxuICAgICAgICBlbWlzc2l2ZTogMHhjMDg0ZmMsXG4gICAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjg1LFxuICAgICAgICBzaWRlOiBUSFJFRS5Eb3VibGVTaWRlLFxuICAgICAgICByb3VnaG5lc3M6IDAuMixcbiAgICAgIH0pO1xuICAgICAgdGhpcy5yZWFsbURpc3Bvc2FibGVzLnB1c2goc2VhbEdlbywgc2VhbE1hdCk7XG4gICAgICB0aGlzLmZpbmFsQm9zc1NlYWxSaW5nID0gbmV3IFRIUkVFLk1lc2goc2VhbEdlbywgc2VhbE1hdCk7XG4gICAgICB0aGlzLmZpbmFsQm9zc1NlYWxSaW5nLnBvc2l0aW9uLnNldChieCwgMC4wNiwgYnopO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZCh0aGlzLmZpbmFsQm9zc1NlYWxSaW5nKTtcblxuICAgICAgLy8gU3RhZ2UgR3JhbmQgQXJjaG1hZ2UgWmVwaHlyb3MgKyAyIGZsYW5raW5nIG1pbmlvbnMgb24gdGhlIG5vcnRoZXJuIGFsdGFyXG4gICAgICBjb25zdCBib3NzVHBsID0gdGhpcy5lbmVteVRlbXBsYXRlcy5FbmVteVJpdmFsO1xuICAgICAgaWYgKGJvc3NUcGwpIHtcbiAgICAgICAgY29uc3QgYk9iaiA9IGJvc3NUcGwuY2xvbmUodHJ1ZSk7XG4gICAgICAgIGJPYmouc2NhbGUuc2V0U2NhbGFyKDEuNTUpO1xuICAgICAgICBiT2JqLnBvc2l0aW9uLnNldChieCwgMCwgYnopO1xuICAgICAgICBiT2JqLmxvb2tBdCgwLCAwLCAxNSk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhiT2JqKTtcbiAgICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChiT2JqKTtcbiAgICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZCh0aGlzLmNyZWF0ZUNvbnRhY3RTaGFkb3dBdChieCwgYnosIDIuNCkpO1xuICAgICAgfVxuICAgICAgY29uc3QgbTFUcGwgPSB0aGlzLmVuZW15VGVtcGxhdGVzLkVuZW15V2lzcDtcbiAgICAgIGlmIChtMVRwbCkge1xuICAgICAgICBjb25zdCBtMSA9IG0xVHBsLmNsb25lKHRydWUpO1xuICAgICAgICBtMS5zY2FsZS5zZXRTY2FsYXIoMS4wNSk7XG4gICAgICAgIG0xLnBvc2l0aW9uLnNldChieCAtIDIuNiwgMCwgYnogKyAxLjEpO1xuICAgICAgICBtMS5sb29rQXQoMCwgMCwgMTUpO1xuICAgICAgICB0aGlzLmVuYWJsZVNoYWRvd3MobTEpO1xuICAgICAgICB0aGlzLnJlYWxtR3JvdXAuYWRkKG0xKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IG0yVHBsID0gdGhpcy5lbmVteVRlbXBsYXRlcy5FbmVteVN0b3JtRWxlbWVudGFsO1xuICAgICAgaWYgKG0yVHBsKSB7XG4gICAgICAgIGNvbnN0IG0yID0gbTJUcGwuY2xvbmUodHJ1ZSk7XG4gICAgICAgIG0yLnNjYWxlLnNldFNjYWxhcigxLjA1KTtcbiAgICAgICAgbTIucG9zaXRpb24uc2V0KGJ4ICsgMi42LCAwLCBieiArIDEuMSk7XG4gICAgICAgIG0yLmxvb2tBdCgwLCAwLCAxNSk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhtMik7XG4gICAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQobTIpO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFBlcmltZXRlciBnbG93aW5nIGJvcmRlciBzdG9uZXNcbiAgICBjb25zdCBib3JkZXJNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IHJlYWxtSWQgPT09ICd0ZW1wZXN0X2NyYWdzJyA/IDB4M2I0OTZiIDogMHg1YzU3NmUsXG4gICAgICByb3VnaG5lc3M6IDAuNzgsXG4gICAgfSk7XG4gICAgY29uc3QgcGlsbGFyR2VvID0gbmV3IFRIUkVFLkN5bGluZGVyR2VvbWV0cnkoMC40NSwgMC42LCAyLjIsIDYpO1xuICAgIHRoaXMucmVhbG1EaXNwb3NhYmxlcy5wdXNoKGJvcmRlck1hdCwgcGlsbGFyR2VvKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDI0OyBpKyspIHtcbiAgICAgIGNvbnN0IGFuZyA9IChpIC8gMjQpICogTWF0aC5QSSAqIDI7XG4gICAgICBjb25zdCBweCA9IE1hdGguY29zKGFuZykgKiAzNTtcbiAgICAgIGNvbnN0IHB6ID0gTWF0aC5zaW4oYW5nKSAqIDM1O1xuICAgICAgY29uc3QgcCA9IG5ldyBUSFJFRS5NZXNoKHBpbGxhckdlbywgYm9yZGVyTWF0KTtcbiAgICAgIHAucG9zaXRpb24uc2V0KHB4LCAxLjEsIHB6KTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQocCk7XG4gICAgfVxuXG4gICAgLy8gVG93ZXJzIC8gTW9ub2xpdGhzXG4gICAgZm9yIChjb25zdCB0IG9mIGNmZy50b3dlcnMpIHtcbiAgICAgIGNvbnN0IHRwbCA9IHQubW9ub2xpdGggPyB0aGlzLnByb3BUZW1wbGF0ZXMuT2JzaWRpYW5Nb25vbGl0aCA6IHRoaXMucHJvcFRlbXBsYXRlcy5BY2FkZW15VG93ZXI7XG4gICAgICBpZiAoIXRwbCkgY29udGludWU7XG4gICAgICBjb25zdCBvYmogPSB0cGwuY2xvbmUodHJ1ZSk7XG4gICAgICBvYmoucG9zaXRpb24uc2V0KHQueCwgMCwgdC56KTtcbiAgICAgIG9iai5zY2FsZS5zZXRTY2FsYXIodC5zY2FsZSk7XG4gICAgICB0aGlzLmVuYWJsZVNoYWRvd3Mob2JqKTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQob2JqKTtcbiAgICAgIHRoaXMuY29sbGlkZXJzLnB1c2goeyB4OiB0LngsIHo6IHQueiwgcjogMi41ICogdC5zY2FsZSB9KTtcbiAgICB9XG5cbiAgICAvLyBUcmVlc1xuICAgIGZvciAoY29uc3QgdHIgb2YgY2ZnLnRyZWVzKSB7XG4gICAgICBjb25zdCB0cGwgPSB0aGlzLnByb3BUZW1wbGF0ZXMuRmFudGFzeVRyZWU7XG4gICAgICBpZiAoIXRwbCkgY29udGludWU7XG4gICAgICBjb25zdCBvYmogPSB0cGwuY2xvbmUodHJ1ZSk7XG4gICAgICBvYmoucG9zaXRpb24uc2V0KHRyLngsIDAsIHRyLnopO1xuICAgICAgb2JqLnNjYWxlLnNldFNjYWxhcih0ci5zY2FsZSk7XG4gICAgICBvYmoucm90YXRpb24ueSA9ICh0ci54ICogMC43ICsgdHIueiAqIDAuMykgJSAoTWF0aC5QSSAqIDIpO1xuICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKG9iaik7XG4gICAgICB0aGlzLnJlYWxtR3JvdXAuYWRkKG9iaik7XG4gICAgICB0aGlzLmNvbGxpZGVycy5wdXNoKHsgeDogdHIueCwgejogdHIueiwgcjogMS4xICogdHIuc2NhbGUgfSk7XG4gICAgfVxuXG4gICAgLy8gVGVtcGVzdCBMaWdodG5pbmcgU3BpcmVzIChUZW1wZXN0IENyYWdzKVxuICAgIGlmIChjZmcuc3Rvcm1TcGlyZXMgJiYgdGhpcy5wcm9wVGVtcGxhdGVzLlN0b3JtU3BpcmUpIHtcbiAgICAgIGZvciAoY29uc3Qgc3Agb2YgY2ZnLnN0b3JtU3BpcmVzKSB7XG4gICAgICAgIGNvbnN0IG9iaiA9IHRoaXMucHJvcFRlbXBsYXRlcy5TdG9ybVNwaXJlLmNsb25lKHRydWUpO1xuICAgICAgICBvYmoucG9zaXRpb24uc2V0KHNwLngsIDAsIHNwLnopO1xuICAgICAgICBvYmouc2NhbGUuc2V0U2NhbGFyKHNwLnNjYWxlKTtcbiAgICAgICAgb2JqLnJvdGF0aW9uLnkgPSAoc3AueCAqIDAuNCArIHNwLnogKiAwLjUpICUgKE1hdGguUEkgKiAyKTtcbiAgICAgICAgb2JqLnRyYXZlcnNlKChjaGlsZCkgPT4ge1xuICAgICAgICAgIGlmIChjaGlsZC5uYW1lID09PSAnU3Rvcm1TcGlyZU9yYicpIHtcbiAgICAgICAgICAgIHRoaXMuc3Rvcm1TcGlyZU9yYnMucHVzaChjaGlsZCk7XG4gICAgICAgICAgfVxuICAgICAgICB9KTtcbiAgICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKG9iaik7XG4gICAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQob2JqKTtcbiAgICAgICAgdGhpcy5jb2xsaWRlcnMucHVzaCh7IHg6IHNwLngsIHo6IHNwLnosIHI6IDEuOCAqIHNwLnNjYWxlIH0pO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFRlbXBlc3QgQ3JhZyBSb2NrIEZvcm1hdGlvbnNcbiAgICBpZiAoY2ZnLmNyYWdSb2NrcyAmJiB0aGlzLnByb3BUZW1wbGF0ZXMuVGVtcGVzdENyYWdSb2NrKSB7XG4gICAgICBmb3IgKGNvbnN0IHJrIG9mIGNmZy5jcmFnUm9ja3MpIHtcbiAgICAgICAgY29uc3Qgb2JqID0gdGhpcy5wcm9wVGVtcGxhdGVzLlRlbXBlc3RDcmFnUm9jay5jbG9uZSh0cnVlKTtcbiAgICAgICAgb2JqLnBvc2l0aW9uLnNldChyay54LCAwLCByay56KTtcbiAgICAgICAgb2JqLnNjYWxlLnNldFNjYWxhcihyay5zY2FsZSk7XG4gICAgICAgIG9iai5yb3RhdGlvbi55ID0gKHJrLnggKiAwLjkgKyByay56ICogMC42KSAlIChNYXRoLlBJICogMik7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhvYmopO1xuICAgICAgICB0aGlzLnJlYWxtR3JvdXAuYWRkKG9iaik7XG4gICAgICAgIHRoaXMuY29sbGlkZXJzLnB1c2goeyB4OiByay54LCB6OiByay56LCByOiAxLjcgKiByay5zY2FsZSB9KTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBBc3RyYWwgU3BpcmUgUG9ydGFsc1xuICAgIGZvciAoY29uc3QgcERlZiBvZiBjZmcucG9ydGFscykge1xuICAgICAgY29uc3QgdHBsID0gdGhpcy5wcm9wVGVtcGxhdGVzLlNwaXJlUG9ydGFsO1xuICAgICAgY29uc3Qgcm9vdCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICAgICAgbGV0IHZvcnRleE1lc2g6IFRIUkVFLk9iamVjdDNEIHwgbnVsbCA9IG51bGw7XG4gICAgICBpZiAodHBsKSB7XG4gICAgICAgIGNvbnN0IGNsb25lID0gdHBsLmNsb25lKHRydWUpO1xuICAgICAgICBjbG9uZS50cmF2ZXJzZSgoYykgPT4ge1xuICAgICAgICAgIGlmIChjIGluc3RhbmNlb2YgVEhSRUUuTWVzaCAmJiBjLm5hbWUgPT09ICdQb3J0YWxWb3J0ZXgnKSB7XG4gICAgICAgICAgICBjb25zdCBtYXQgPSAoYy5tYXRlcmlhbCBhcyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCkuY2xvbmUoKTtcbiAgICAgICAgICAgIG1hdC5jb2xvci5zZXRIZXgocERlZi5jb2xvcik7XG4gICAgICAgICAgICBtYXQuZW1pc3NpdmUuc2V0SGV4KHBEZWYuY29sb3IpO1xuICAgICAgICAgICAgbWF0LmVtaXNzaXZlSW50ZW5zaXR5ID0gMS45O1xuICAgICAgICAgICAgbWF0LnRyYW5zcGFyZW50ID0gdHJ1ZTtcbiAgICAgICAgICAgIG1hdC5vcGFjaXR5ID0gMC43ODtcbiAgICAgICAgICAgIGMubWF0ZXJpYWwgPSBtYXQ7XG4gICAgICAgICAgICB0aGlzLnJlYWxtRGlzcG9zYWJsZXMucHVzaChtYXQpO1xuICAgICAgICAgICAgdm9ydGV4TWVzaCA9IGM7XG4gICAgICAgICAgfVxuICAgICAgICB9KTtcbiAgICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKGNsb25lKTtcbiAgICAgICAgcm9vdC5hZGQoY2xvbmUpO1xuICAgICAgfVxuICAgICAgcm9vdC5wb3NpdGlvbi5zZXQocERlZi54LCAwLCBwRGVmLnopO1xuICAgICAgcm9vdC5yb3RhdGlvbi55ID0gcERlZi5yb3RZO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChyb290KTtcbiAgICAgIHRoaXMucG9ydGFscy5wdXNoKHsgZGVmOiBwRGVmLCByb290LCB2b3J0ZXhNZXNoIH0pO1xuICAgIH1cblxuICAgIC8vIFF1ZXN0IE5QQ3MgKGJ1aWx0IGZyb20gd2l6YXJkIHRlbXBsYXRlIHdpdGggZGlzdGluY3Qgcm9iZSArIGZsb2F0aW5nIHF1ZXN0IG1hcmtlcilcbiAgICBjb25zdCBzaGFyZWRNYXJrZXJHZW8gPSBuZXcgVEhSRUUuT2N0YWhlZHJvbkdlb21ldHJ5KDAuMjgsIDApO1xuICAgIHRoaXMucmVhbG1EaXNwb3NhYmxlcy5wdXNoKHNoYXJlZE1hcmtlckdlbyk7XG4gICAgZm9yIChjb25zdCBucGNEZWYgb2YgY2ZnLm5wY3MpIHtcbiAgICAgIGNvbnN0IHJvb3QgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgICAgIGlmICh0aGlzLndpemFyZFRlbXBsYXRlKSB7XG4gICAgICAgIGNvbnN0IG5wY01vZGVsID0gdGhpcy53aXphcmRUZW1wbGF0ZS5jbG9uZSh0cnVlKTtcbiAgICAgICAgbnBjTW9kZWwucm90YXRpb24ueSA9IE1hdGguUEk7XG4gICAgICAgIG5wY01vZGVsLnRyYXZlcnNlKChvYmopID0+IHtcbiAgICAgICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgICAgICAgb2JqLmNhc3RTaGFkb3cgPSB0cnVlO1xuICAgICAgICAgICAgY29uc3Qgb3JpZyA9IG9iai5tYXRlcmlhbCBhcyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbDtcbiAgICAgICAgICAgIGlmIChvcmlnICYmIChvcmlnLm5hbWUgPT09ICdXaXphcmRSb2JlTWF0JyB8fCBvcmlnLm5hbWUgPT09ICdTdGFmZk9yYk1hdCcpKSB7XG4gICAgICAgICAgICAgIGNvbnN0IG0gPSBvcmlnLmNsb25lKCk7XG4gICAgICAgICAgICAgIGlmIChtLm5hbWUgPT09ICdXaXphcmRSb2JlTWF0JykgbS5jb2xvci5zZXQobnBjRGVmLnJvYmVDb2xvcik7XG4gICAgICAgICAgICAgIGlmIChtLm5hbWUgPT09ICdTdGFmZk9yYk1hdCcpIHtcbiAgICAgICAgICAgICAgICBtLmNvbG9yLnNldChucGNEZWYuaXNQZXRNYXN0ZXIgPyAnIzM4YmRmOCcgOiAnI2Y0Y2M2YycpO1xuICAgICAgICAgICAgICAgIG0uZW1pc3NpdmUuc2V0KG5wY0RlZi5pc1BldE1hc3RlciA/ICcjMzhiZGY4JyA6ICcjZjRjYzZjJyk7XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgb2JqLm1hdGVyaWFsID0gbTtcbiAgICAgICAgICAgICAgdGhpcy5yZWFsbURpc3Bvc2FibGVzLnB1c2gobSk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfVxuICAgICAgICAgIGlmIChvYmoubmFtZSA9PT0gJ0hhdEhvb2QnIHx8IG9iai5uYW1lID09PSAnSGF0Q3Jvd24nKSBvYmoudmlzaWJsZSA9IGZhbHNlO1xuICAgICAgICAgIGlmIChvYmoubmFtZSA9PT0gJ1dlYXBvblRvbWUnKSBvYmoudmlzaWJsZSA9IGZhbHNlO1xuICAgICAgICB9KTtcbiAgICAgICAgcm9vdC5hZGQobnBjTW9kZWwpO1xuICAgICAgfVxuICAgICAgcm9vdC5hZGQodGhpcy5jcmVhdGVDb250YWN0U2hhZG93KDEuMikpO1xuXG4gICAgICAvLyBGbG9hdGluZyBtYXJrZXIgZGlhbW9uZFxuICAgICAgY29uc3QgbWFya2VyQ29sb3IgPSBucGNEZWYuaXNQZXRNYXN0ZXIgPyAweDM4YmRmOCA6IDB4ZjRjYzZjO1xuICAgICAgY29uc3QgbWFya2VyTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgICAgY29sb3I6IG1hcmtlckNvbG9yLFxuICAgICAgICBlbWlzc2l2ZTogbWFya2VyQ29sb3IsXG4gICAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjcsXG4gICAgICAgIHJvdWdobmVzczogMC4yLFxuICAgICAgfSk7XG4gICAgICB0aGlzLnJlYWxtRGlzcG9zYWJsZXMucHVzaChtYXJrZXJNYXQpO1xuICAgICAgY29uc3QgbWFya2VyTWVzaCA9IG5ldyBUSFJFRS5NZXNoKHNoYXJlZE1hcmtlckdlbywgbWFya2VyTWF0KTtcbiAgICAgIG1hcmtlck1lc2gucG9zaXRpb24uc2V0KDAsIDIuOSwgMCk7XG4gICAgICByb290LmFkZChtYXJrZXJNZXNoKTtcblxuICAgICAgcm9vdC5wb3NpdGlvbi5zZXQobnBjRGVmLngsIDAsIG5wY0RlZi56KTtcbiAgICAgIHJvb3QubG9va0F0KDAsIDAsIDEyKTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQocm9vdCk7XG4gICAgICB0aGlzLm5wY3MucHVzaCh7IGRlZjogbnBjRGVmLCByb290LCBtYXJrZXJNZXNoLCBtYXJrZXJNYXQgfSk7XG4gICAgICB0aGlzLmNvbGxpZGVycy5wdXNoKHsgeDogbnBjRGVmLngsIHo6IG5wY0RlZi56LCByOiAwLjggfSk7XG4gICAgfVxuXG4gICAgLy8gUm9hbWluZyBFbmVtaWVzXG4gICAgY29uc3Qgc2hhcmVkQWdncm9SaW5nR2VvID0gbmV3IFRIUkVFLlJpbmdHZW9tZXRyeSgxLjcsIDEuOTUsIDI4KTtcbiAgICBzaGFyZWRBZ2dyb1JpbmdHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgIHRoaXMucmVhbG1EaXNwb3NhYmxlcy5wdXNoKHNoYXJlZEFnZ3JvUmluZ0dlbyk7XG4gICAgZm9yIChjb25zdCBlU3Bhd24gb2YgY2ZnLmVuZW1pZXMpIHtcbiAgICAgIGNvbnN0IHRwbERhdGEgPSBFTkVNWV9URU1QTEFURVNbZVNwYXduLnRlbXBsYXRlSWRdO1xuICAgICAgY29uc3QgbW9kZWxUcGwgPSB0cGxEYXRhID8gdGhpcy5lbmVteVRlbXBsYXRlc1t0cGxEYXRhLm1vZGVsTmFtZV0gOiBudWxsO1xuICAgICAgY29uc3Qgcm9vdCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICAgICAgaWYgKG1vZGVsVHBsKSB7XG4gICAgICAgIGNvbnN0IGNsb25lID0gbW9kZWxUcGwuY2xvbmUodHJ1ZSk7XG4gICAgICAgIGNsb25lLnJvdGF0aW9uLnkgPSBNYXRoLlBJO1xuICAgICAgICBpZiAodHBsRGF0YT8uaXNCb3NzKSBjbG9uZS5zY2FsZS5zZXRTY2FsYXIoMS4zNSk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhjbG9uZSk7XG4gICAgICAgIHJvb3QuYWRkKGNsb25lKTtcbiAgICAgIH1cbiAgICAgIHJvb3QuYWRkKHRoaXMuY3JlYXRlQ29udGFjdFNoYWRvdyh0cGxEYXRhPy5pc0Jvc3MgPyAyLjAgOiAxLjQpKTtcblxuICAgICAgLy8gVmlzaWJsZSBhZ2dybyByaW5nIG9uIGdyb3VuZFxuICAgICAgY29uc3QgcmluZ01hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICAgIGNvbG9yOiB0cGxEYXRhID8gU0NIT09MX0lORk9bdHBsRGF0YS5zY2hvb2xdLmhleCA6IDB4ZmY1NTU1LFxuICAgICAgICBlbWlzc2l2ZTogdHBsRGF0YSA/IFNDSE9PTF9JTkZPW3RwbERhdGEuc2Nob29sXS5oZXggOiAweGZmNTU1NSxcbiAgICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuMSxcbiAgICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICAgIG9wYWNpdHk6IDAuNSxcbiAgICAgICAgc2lkZTogVEhSRUUuRG91YmxlU2lkZSxcbiAgICAgIH0pO1xuICAgICAgdGhpcy5yZWFsbURpc3Bvc2FibGVzLnB1c2gocmluZ01hdCk7XG4gICAgICBjb25zdCBhZ2dyb1JpbmcgPSBuZXcgVEhSRUUuTWVzaChzaGFyZWRBZ2dyb1JpbmdHZW8sIHJpbmdNYXQpO1xuICAgICAgYWdncm9SaW5nLnBvc2l0aW9uLnkgPSAwLjA0O1xuICAgICAgcm9vdC5hZGQoYWdncm9SaW5nKTtcblxuICAgICAgcm9vdC5wb3NpdGlvbi5zZXQoZVNwYXduLngsIDAsIGVTcGF3bi56KTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQocm9vdCk7XG4gICAgICB0aGlzLmVuZW1pZXMucHVzaCh7XG4gICAgICAgIGlkOiBlU3Bhd24uaWQsXG4gICAgICAgIHRlbXBsYXRlSWQ6IGVTcGF3bi50ZW1wbGF0ZUlkLFxuICAgICAgICByb290LFxuICAgICAgICBob21lWDogZVNwYXduLngsXG4gICAgICAgIGhvbWVaOiBlU3Bhd24ueixcbiAgICAgICAgcGF0cm9sUmFkaXVzOiBlU3Bhd24ucGF0cm9sUmFkaXVzLFxuICAgICAgICBhbmdsZTogTWF0aC5yYW5kb20oKSAqIE1hdGguUEkgKiAyLFxuICAgICAgICBzcGVlZDogdHBsRGF0YT8uaXNCb3NzID8gMC41NSA6IDAuODUsXG4gICAgICAgIGRlZmVhdGVkOiBmYWxzZSxcbiAgICAgICAgcmVzcGF3blRpbWVyOiAwLFxuICAgICAgICBhZ2dyb1JpbmcsXG4gICAgICB9KTtcbiAgICB9XG5cbiAgICAvLyBDb2xsZWN0aWJsZSBBc3RyYWwgU2hhcmRzXG4gICAgZm9yIChjb25zdCBzaCBvZiBjZmcuc2hhcmRzKSB7XG4gICAgICBjb25zdCBjb2xsZWN0ZWQgPSBjb2xsZWN0ZWRTaGFyZHMuaW5jbHVkZXMoc2guaWQpO1xuICAgICAgY29uc3Qgcm9vdCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICAgICAgaWYgKHRoaXMucHJvcFRlbXBsYXRlcy5DcnlzdGFsQ2x1c3Rlcikge1xuICAgICAgICBjb25zdCBjbG9uZSA9IHRoaXMucHJvcFRlbXBsYXRlcy5DcnlzdGFsQ2x1c3Rlci5jbG9uZSh0cnVlKTtcbiAgICAgICAgY2xvbmUuc2NhbGUuc2V0U2NhbGFyKDAuOTUpO1xuICAgICAgICB0aGlzLmVuYWJsZVNoYWRvd3MoY2xvbmUpO1xuICAgICAgICByb290LmFkZChjbG9uZSk7XG4gICAgICB9XG4gICAgICByb290LnBvc2l0aW9uLnNldChzaC54LCAwLCBzaC56KTtcbiAgICAgIHJvb3QudmlzaWJsZSA9ICFjb2xsZWN0ZWQ7XG4gICAgICB0aGlzLnJlYWxtR3JvdXAuYWRkKHJvb3QpO1xuICAgICAgdGhpcy5zaGFyZHMucHVzaCh7IGlkOiBzaC5pZCwgcm9vdCwgY29sbGVjdGVkIH0pO1xuICAgIH1cblxuICAgIC8vIFBsYWNlIHBsYXllciBhdCByZWFsbSBzcGF3biB3aXRoIGNsZWFyIHNpZ2h0bGluZSB0b3dhcmQgbGFuZG1hcmtzXG4gICAgdGhpcy5wbGF5ZXJQb3Muc2V0KGNmZy5zcGF3blBvcy54LCAwLCBjZmcuc3Bhd25Qb3Mueik7XG4gICAgdGhpcy5wbGF5ZXJWZWxZID0gMDtcbiAgICB0aGlzLmlzR3JvdW5kZWQgPSB0cnVlO1xuICAgIHRoaXMucGxheWVyWWF3ID0gTWF0aC5QSTtcbiAgICB0aGlzLmNhbVlhdyA9IDA7XG4gICAgdGhpcy5wbGF5ZXJSb290LnBvc2l0aW9uLmNvcHkodGhpcy5wbGF5ZXJQb3MpO1xuICAgIHRoaXMucGV0Um9vdC5wb3NpdGlvbi5zZXQoY2ZnLnNwYXduUG9zLnggKyAxLjMsIDEuMywgY2ZnLnNwYXduUG9zLnogKyAwLjUpO1xuICB9XG5cbiAgcHVibGljIHNwYXduU2NhbGluZ0Jvc3MobGV2ZWw6IG51bWJlciwgdGllcjogbnVtYmVyKTogdm9pZCB7XG4gICAgdGhpcy5jbGVhclNjYWxpbmdCb3NzKCk7XG4gICAgY29uc3Qgc3BvdHMgPSBbXG4gICAgICB7IHg6IC0xMCwgejogLTIgfSxcbiAgICAgIHsgeDogMTAsIHo6IC00IH0sXG4gICAgICB7IHg6IC04LCB6OiA5IH0sXG4gICAgICB7IHg6IDksIHo6IC0xMiB9LFxuICAgIF07XG4gICAgY29uc3Qgc3BvdCA9IHNwb3RzW01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIHNwb3RzLmxlbmd0aCldO1xuXG4gICAgY29uc3Qgcm9vdCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICAgIGNvbnN0IHJhd01vZGVsID0gdGhpcy5lbmVteVRlbXBsYXRlcy5FbmVteVJpdmFsO1xuICAgIGlmIChyYXdNb2RlbCkge1xuICAgICAgY29uc3QgY2xvbmUgPSByYXdNb2RlbC5jbG9uZSh0cnVlKTtcbiAgICAgIGNsb25lLnJvdGF0aW9uLnkgPSBNYXRoLlBJO1xuICAgICAgY2xvbmUuc2NhbGUuc2V0U2NhbGFyKDEuMzgpO1xuICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKGNsb25lKTtcbiAgICAgIHJvb3QuYWRkKGNsb25lKTtcbiAgICB9XG4gICAgcm9vdC5hZGQodGhpcy5jcmVhdGVDb250YWN0U2hhZG93KDIuMSkpO1xuXG4gICAgLy8gRHJhbWF0aWMgdGFsbCBjcmltc29uL2dvbGQgYXJjYW5lIGJlYWNvbiBjb2x1bW5cbiAgICBjb25zdCBiZWFjb25HZW8gPSBuZXcgVEhSRUUuQ3lsaW5kZXJHZW9tZXRyeSgwLjQ1LCAwLjk1LCAxOCwgMTQsIDEsIHRydWUpO1xuICAgIGNvbnN0IGJlYWNvbk1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICBjb2xvcjogMHhmODcxNzEsXG4gICAgICBlbWlzc2l2ZTogMHhlZjQ0NDQsXG4gICAgICBlbWlzc2l2ZUludGVuc2l0eTogMS44LFxuICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICBvcGFjaXR5OiAwLjI0LFxuICAgICAgc2lkZTogVEhSRUUuRG91YmxlU2lkZSxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgIH0pO1xuICAgIGNvbnN0IGJlYWNvbiA9IG5ldyBUSFJFRS5NZXNoKGJlYWNvbkdlbywgYmVhY29uTWF0KTtcbiAgICBiZWFjb24ucG9zaXRpb24ueSA9IDk7XG4gICAgcm9vdC5hZGQoYmVhY29uKTtcblxuICAgIC8vIFB1bHNpbmcgY3JpbXNvbiBib3NzIHJpbmdcbiAgICBjb25zdCByaW5nR2VvID0gbmV3IFRIUkVFLlJpbmdHZW9tZXRyeSgyLjEsIDIuNDUsIDMyKTtcbiAgICByaW5nR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgICBjb25zdCByaW5nTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgIGNvbG9yOiAweGVmNDQ0NCxcbiAgICAgIGVtaXNzaXZlOiAweGY4NzE3MSxcbiAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjYsXG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIG9wYWNpdHk6IDAuNzIsXG4gICAgICBzaWRlOiBUSFJFRS5Eb3VibGVTaWRlLFxuICAgIH0pO1xuICAgIGNvbnN0IHJpbmcgPSBuZXcgVEhSRUUuTWVzaChyaW5nR2VvLCByaW5nTWF0KTtcbiAgICByaW5nLnBvc2l0aW9uLnkgPSAwLjA2O1xuICAgIHJvb3QuYWRkKHJpbmcpO1xuXG4gICAgdGhpcy5zY2FsaW5nQm9zc0Rpc3Bvc2FibGVzLnB1c2goYmVhY29uR2VvLCBiZWFjb25NYXQsIHJpbmdHZW8sIHJpbmdNYXQpO1xuXG4gICAgcm9vdC5wb3NpdGlvbi5zZXQoc3BvdC54LCAwLCBzcG90LnopO1xuICAgIHRoaXMucmVhbG1Hcm91cC5hZGQocm9vdCk7XG4gICAgdGhpcy50bXBWZWMxLnNldChzcG90LngsIDEuNSwgc3BvdC56KTtcbiAgICB0aGlzLnNwYXduU3BhcmtzKHRoaXMudG1wVmVjMSwgMHhlZjQ0NDQsIDMyKTtcblxuICAgIHRoaXMuc2NhbGluZ0Jvc3MgPSB7XG4gICAgICBpZDogYHNjYWxpbmdfYm9zc18ke0RhdGUubm93KCl9YCxcbiAgICAgIGxldmVsLFxuICAgICAgdGllcixcbiAgICAgIHJvb3QsXG4gICAgICBiZWFjb24sXG4gICAgICBob21lWDogc3BvdC54LFxuICAgICAgaG9tZVo6IHNwb3QueixcbiAgICAgIGFuZ2xlOiAwLFxuICAgICAgdGltZVJlbWFpbmluZzogOTUsXG4gICAgfTtcbiAgfVxuXG4gIHB1YmxpYyBjbGVhclNjYWxpbmdCb3NzKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLnNjYWxpbmdCb3NzKSB7XG4gICAgICB0aGlzLnJlYWxtR3JvdXAucmVtb3ZlKHRoaXMuc2NhbGluZ0Jvc3Mucm9vdCk7XG4gICAgICB0aGlzLnNjYWxpbmdCb3NzID0gbnVsbDtcbiAgICB9XG4gICAgaWYgKHRoaXMuc2NhbGluZ0Jvc3NEaXNwb3NhYmxlcy5sZW5ndGggPiAwKSB7XG4gICAgICBmb3IgKGNvbnN0IHJlcyBvZiB0aGlzLnNjYWxpbmdCb3NzRGlzcG9zYWJsZXMpIHtcbiAgICAgICAgcmVzLmRpc3Bvc2UoKTtcbiAgICAgIH1cbiAgICAgIHRoaXMuc2NhbGluZ0Jvc3NEaXNwb3NhYmxlcy5sZW5ndGggPSAwO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBlbnRlckJhdHRsZVN0YWdlKGVuZW15VGVtcGxhdGVJZDogc3RyaW5nLCBtaW5pb25UZW1wbGF0ZUlkczogc3RyaW5nW10gPSBbXSk6IHZvaWQge1xuICAgIHRoaXMucmVhbG1Hcm91cC52aXNpYmxlID0gZmFsc2U7XG4gICAgdGhpcy5iYXR0bGVHcm91cC52aXNpYmxlID0gdHJ1ZTtcblxuICAgIGZvciAoY29uc3QgbSBvZiB0aGlzLmJhdHRsZUVuZW15TW9kZWxzKSB7XG4gICAgICB0aGlzLmJhdHRsZUdyb3VwLnJlbW92ZShtKTtcbiAgICB9XG4gICAgdGhpcy5iYXR0bGVFbmVteU1vZGVscyA9IFtdO1xuICAgIHRoaXMuYmF0dGxlRW5lbXlQb3NpdGlvbnMgPSBbXTtcblxuICAgIGNvbnN0IGFsbElkcyA9IFtlbmVteVRlbXBsYXRlSWQsIC4uLm1pbmlvblRlbXBsYXRlSWRzXTtcbiAgICBjb25zdCBwb3NpdGlvbnMgPVxuICAgICAgYWxsSWRzLmxlbmd0aCA+IDFcbiAgICAgICAgPyBbXG4gICAgICAgICAgICBuZXcgVEhSRUUuVmVjdG9yMygwLCAwLCAtNS4wKSxcbiAgICAgICAgICAgIG5ldyBUSFJFRS5WZWN0b3IzKC0zLjEsIDAsIC0zLjUpLFxuICAgICAgICAgICAgbmV3IFRIUkVFLlZlY3RvcjMoMy4xLCAwLCAtMy41KSxcbiAgICAgICAgICBdXG4gICAgICAgIDogW25ldyBUSFJFRS5WZWN0b3IzKDAsIDAsIC00LjUpXTtcblxuICAgIGFsbElkcy5mb3JFYWNoKCh0cGxJZCwgaWR4KSA9PiB7XG4gICAgICBjb25zdCB0cGwgPSBFTkVNWV9URU1QTEFURVNbdHBsSWRdIHx8IEVORU1ZX1RFTVBMQVRFUy5jb3VydHlhcmRfZ29sZW07XG4gICAgICBjb25zdCBwb3MgPSBwb3NpdGlvbnNbaWR4XSB8fCBuZXcgVEhSRUUuVmVjdG9yMygwLCAwLCAtNC41KTtcbiAgICAgIHRoaXMuYmF0dGxlRW5lbXlQb3NpdGlvbnMucHVzaChwb3MpO1xuXG4gICAgICBjb25zdCByYXdNb2RlbCA9IHRoaXMuZW5lbXlUZW1wbGF0ZXNbdHBsLm1vZGVsTmFtZV07XG4gICAgICBjb25zdCBob2xkZXIgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgICAgIGlmIChyYXdNb2RlbCkge1xuICAgICAgICBjb25zdCBjbG9uZSA9IHJhd01vZGVsLmNsb25lKHRydWUpO1xuICAgICAgICBjbG9uZS5yb3RhdGlvbi55ID0gTWF0aC5QSTtcbiAgICAgICAgaWYgKHRwbC5pc0ZpbmFsQm9zcykgY2xvbmUuc2NhbGUuc2V0U2NhbGFyKDEuNSk7XG4gICAgICAgIGVsc2UgaWYgKHRwbC5pc0Jvc3MpIGNsb25lLnNjYWxlLnNldFNjYWxhcigxLjM2KTtcbiAgICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKGNsb25lKTtcbiAgICAgICAgaG9sZGVyLmFkZChjbG9uZSk7XG4gICAgICB9XG4gICAgICBob2xkZXIuYWRkKHRoaXMuY3JlYXRlQ29udGFjdFNoYWRvdyh0cGwuaXNCb3NzID8gMi4xIDogMS41KSk7XG4gICAgICBob2xkZXIucG9zaXRpb24uY29weShwb3MpO1xuICAgICAgaG9sZGVyLmxvb2tBdCh0aGlzLmJhdHRsZVBsYXllclBvcyk7XG4gICAgICB0aGlzLmJhdHRsZUdyb3VwLmFkZChob2xkZXIpO1xuICAgICAgdGhpcy5iYXR0bGVFbmVteU1vZGVscy5wdXNoKGhvbGRlcik7XG4gICAgfSk7XG5cbiAgICB0aGlzLnBsYXllclJvb3QucG9zaXRpb24uY29weSh0aGlzLmJhdHRsZVBsYXllclBvcyk7XG4gICAgdGhpcy5wbGF5ZXJSb290LnJvdGF0aW9uLnkgPSBNYXRoLlBJO1xuICAgIHRoaXMucGV0Um9vdC5wb3NpdGlvbi5zZXQodGhpcy5iYXR0bGVQbGF5ZXJQb3MueCArIDEuNCwgMS40LCB0aGlzLmJhdHRsZVBsYXllclBvcy56ICsgMC40KTtcbiAgICB0aGlzLnBldFJvb3Qucm90YXRpb24ueSA9IE1hdGguUEk7XG4gIH1cblxuICBwdWJsaWMgc2V0QmF0dGxlRW5lbXlBbGl2ZShpbmRleDogbnVtYmVyLCBhbGl2ZTogYm9vbGVhbik6IHZvaWQge1xuICAgIGNvbnN0IG1vZGVsID0gdGhpcy5iYXR0bGVFbmVteU1vZGVsc1tpbmRleF07XG4gICAgaWYgKG1vZGVsKSBtb2RlbC52aXNpYmxlID0gYWxpdmU7XG4gIH1cblxuICBwdWJsaWMgZXhpdEJhdHRsZVN0YWdlKG1hcmtFbmVteUlkPzogc3RyaW5nKTogdm9pZCB7XG4gICAgdGhpcy5iYXR0bGVHcm91cC52aXNpYmxlID0gZmFsc2U7XG4gICAgdGhpcy5yZWFsbUdyb3VwLnZpc2libGUgPSB0cnVlO1xuICAgIHRoaXMuYmF0dGxlV2FyZE1lc2gudmlzaWJsZSA9IGZhbHNlO1xuICAgIC8vIFJldHVybiBhbnkgaW4tZmxpZ2h0IHNwZWxsIHByb2plY3RpbGVzIHRvIHRoZSBwb29sXG4gICAgZm9yIChjb25zdCBwciBvZiB0aGlzLmFjdGl2ZVByb2plY3RpbGVzKSB7XG4gICAgICBwci5zbG90Lm1lc2gudmlzaWJsZSA9IGZhbHNlO1xuICAgICAgcHIuc2xvdC5pblVzZSA9IGZhbHNlO1xuICAgIH1cbiAgICB0aGlzLmFjdGl2ZVByb2plY3RpbGVzLmxlbmd0aCA9IDA7XG5cbiAgICBpZiAobWFya0VuZW15SWQpIHtcbiAgICAgIGlmICh0aGlzLnNjYWxpbmdCb3NzICYmIHRoaXMuc2NhbGluZ0Jvc3MuaWQgPT09IG1hcmtFbmVteUlkKSB7XG4gICAgICAgIHRoaXMuY2xlYXJTY2FsaW5nQm9zcygpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgY29uc3QgZSA9IHRoaXMuZW5lbWllcy5maW5kKChlbikgPT4gZW4uaWQgPT09IG1hcmtFbmVteUlkKTtcbiAgICAgICAgaWYgKGUpIHtcbiAgICAgICAgICBlLmRlZmVhdGVkID0gdHJ1ZTtcbiAgICAgICAgICBlLnJlc3Bhd25UaW1lciA9IDI4O1xuICAgICAgICAgIGUucm9vdC52aXNpYmxlID0gZmFsc2U7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgdGhpcy5wbGF5ZXJSb290LnBvc2l0aW9uLmNvcHkodGhpcy5wbGF5ZXJQb3MpO1xuICAgIHRoaXMucGxheWVyUm9vdC5yb3RhdGlvbi55ID0gdGhpcy5wbGF5ZXJZYXc7XG4gIH1cblxuICBwdWJsaWMgc2V0V2FyZFZpc3VhbChhY3RpdmU6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICB0aGlzLmJhdHRsZVdhcmRNZXNoLnZpc2libGUgPSBhY3RpdmU7XG4gIH1cblxuICBwdWJsaWMgdHJpZ2dlclNwZWxsVmZ4KFxuICAgIGNhc3RlcjogJ3BsYXllcicgfCAnZW5lbXknLFxuICAgIGNhcmQ6IFNwZWxsQ2FyZERlZixcbiAgICBtaXNzZWQ6IGJvb2xlYW4sXG4gICAgb25JbXBhY3Q6ICgpID0+IHZvaWQsXG4gICAgZW5lbXlJbmRleCA9IDBcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgY29sb3IgPSBTQ0hPT0xfSU5GT1tjYXJkLnNjaG9vbF0uaGV4O1xuICAgIGNvbnN0IGVuZW15UG9zID0gdGhpcy5iYXR0bGVFbmVteVBvc2l0aW9uc1tlbmVteUluZGV4XSB8fCB0aGlzLmJhdHRsZUVuZW15UG9zO1xuICAgIGNvbnN0IGZyb21CYXNlID0gY2FzdGVyID09PSAncGxheWVyJyA/IHRoaXMuYmF0dGxlUGxheWVyUG9zIDogZW5lbXlQb3M7XG4gICAgY29uc3QgdG9CYXNlID0gY2FzdGVyID09PSAncGxheWVyJyA/IGVuZW15UG9zIDogdGhpcy5iYXR0bGVQbGF5ZXJQb3M7XG4gICAgY29uc3QgZnJvbSA9IG5ldyBUSFJFRS5WZWN0b3IzKGZyb21CYXNlLngsIGZyb21CYXNlLnkgKyAxLjQsIGZyb21CYXNlLnopO1xuICAgIGNvbnN0IHRvID0gbmV3IFRIUkVFLlZlY3RvcjModG9CYXNlLngsIHRvQmFzZS55ICsgMS40LCB0b0Jhc2Uueik7XG5cbiAgICBpZiAoY2FzdGVyID09PSAncGxheWVyJykge1xuICAgICAgdGhpcy5wbGF5ZXJDYXN0QW5pbSA9IDAuNTU7XG4gICAgICB0aGlzLnBsYXllckF1cmEudHJpZ2dlckNhc3RTdXJnZShjYXJkLnNjaG9vbCwgbWlzc2VkID8gMC4zNSA6IDEuMSk7XG4gICAgICBpZiAoIW1pc3NlZCkge1xuICAgICAgICB0aGlzLnNwYXduU3BhcmtzKGZyb20sIGNvbG9yLCAxNCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGNhcmQudHlwZSA9PT0gJ2hlYWwnIHx8IGNhcmQudHlwZSA9PT0gJ3dhcmQnIHx8IGNhcmQudHlwZSA9PT0gJ2JsYWRlJyB8fCBjYXJkLnR5cGUgPT09ICd1dGlsaXR5Jykge1xuICAgICAgdGhpcy5zcGF3blNwYXJrcyhmcm9tLCBjb2xvciwgMjYpO1xuICAgICAgb25JbXBhY3QoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBpZiAobWlzc2VkKSB7XG4gICAgICB0aGlzLnNwYXduU3BhcmtzKGZyb20sIDB4YWFhYWFhLCAxMik7XG4gICAgICBvbkltcGFjdCgpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIC8vIEdyYWIgYSBwb29sZWQgcHJvamVjdGlsZSBtZXNoICh6ZXJvIHJ1bnRpbWUgZ2VvbWV0cnkvbWF0ZXJpYWwgYWxsb2NhdGlvbilcbiAgICBjb25zdCBzbG90ID0gdGhpcy5wcm9qZWN0aWxlUG9vbC5maW5kKChzKSA9PiAhcy5pblVzZSk7XG4gICAgaWYgKCFzbG90KSB7XG4gICAgICB0aGlzLnNwYXduU3BhcmtzKHRvLCBjb2xvciwgMjQpO1xuICAgICAgb25JbXBhY3QoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgc2xvdC5pblVzZSA9IHRydWU7XG4gICAgc2xvdC5tYXQuY29sb3Iuc2V0SGV4KGNvbG9yKS5tdWx0aXBseVNjYWxhcigxLjg1KTtcbiAgICBzbG90Lm1lc2gucG9zaXRpb24uY29weShmcm9tKTtcbiAgICBzbG90Lm1lc2gudmlzaWJsZSA9IHRydWU7XG5cbiAgICB0aGlzLmFjdGl2ZVByb2plY3RpbGVzLnB1c2goe1xuICAgICAgc2xvdCxcbiAgICAgIHN0YXJ0OiBmcm9tLFxuICAgICAgZW5kOiB0byxcbiAgICAgIHQ6IDAsXG4gICAgICBkdXJhdGlvbjogMC40MixcbiAgICAgIGNvbG9yLFxuICAgICAgb25JbXBhY3Q6ICgpID0+IHtcbiAgICAgICAgdGhpcy5zcGF3blNwYXJrcyh0bywgY29sb3IsIDMwKTtcbiAgICAgICAgdGhpcy5jYW1TaGFrZSA9IDAuMjg7XG4gICAgICAgIGlmIChjYXN0ZXIgPT09ICdwbGF5ZXInKSB7XG4gICAgICAgICAgdGhpcy5lbmVteUhpdEZsYXNoID0gMC4yNTtcbiAgICAgICAgICB0aGlzLmVuZW15SGl0SW5kZXggPSBlbmVteUluZGV4O1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHRoaXMucGxheWVySGl0Rmxhc2ggPSAwLjI1O1xuICAgICAgICB9XG4gICAgICAgIG9uSW1wYWN0KCk7XG4gICAgICB9LFxuICAgIH0pO1xuICB9XG5cbiAgcHVibGljIHNwYXduU3BhcmtzKG9yaWdpbjogVEhSRUUuVmVjdG9yMywgY29sb3JIZXg6IG51bWJlciwgY291bnQ6IG51bWJlcik6IHZvaWQge1xuICAgIGxldCBzcGF3bmVkID0gMDtcbiAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5zcGFya1Bvb2wpIHtcbiAgICAgIGlmIChwLmxpZmUgPD0gMCkge1xuICAgICAgICBwLmxpZmUgPSAwLjU1ICsgTWF0aC5yYW5kb20oKSAqIDAuNDU7XG4gICAgICAgIHAubWF4TGlmZSA9IHAubGlmZTtcbiAgICAgICAgcC5tZXNoLnZpc2libGUgPSB0cnVlO1xuICAgICAgICBwLm1lc2gucG9zaXRpb24uY29weShvcmlnaW4pO1xuICAgICAgICBjb25zdCBzcGVlZCA9IDIuNCArIE1hdGgucmFuZG9tKCkgKiA0LjI7XG4gICAgICAgIGNvbnN0IHRoZXRhID0gTWF0aC5yYW5kb20oKSAqIE1hdGguUEkgKiAyO1xuICAgICAgICBjb25zdCBwaGkgPSBNYXRoLnJhbmRvbSgpICogTWF0aC5QSSAtIE1hdGguUEkgKiAwLjM1O1xuICAgICAgICBwLnZlbC5zZXQoTWF0aC5jb3ModGhldGEpICogTWF0aC5jb3MocGhpKSAqIHNwZWVkLCBNYXRoLmFicyhNYXRoLnNpbihwaGkpKSAqIHNwZWVkICsgMS4yLCBNYXRoLnNpbih0aGV0YSkgKiBNYXRoLmNvcyhwaGkpICogc3BlZWQpO1xuICAgICAgICBwLm1hdC5jb2xvci5zZXRIZXgoY29sb3JIZXgpLm11bHRpcGx5U2NhbGFyKDEuNjUpO1xuICAgICAgICBzcGF3bmVkKys7XG4gICAgICAgIGlmIChzcGF3bmVkID49IGNvdW50KSBicmVhaztcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcHJvamVjdFRvU2NyZWVuKHdvcmxkUG9zOiBUSFJFRS5WZWN0b3IzKTogeyB4OiBudW1iZXI7IHk6IG51bWJlciB9IHtcbiAgICBjb25zdCB2ID0gdGhpcy50bXBWZWMzLmNvcHkod29ybGRQb3MpLnByb2plY3QodGhpcy5jYW1lcmEpO1xuICAgIHJldHVybiB7XG4gICAgICB4OiAodi54ICogMC41ICsgMC41KSAqIHdpbmRvdy5pbm5lcldpZHRoLFxuICAgICAgeTogKC12LnkgKiAwLjUgKyAwLjUpICogd2luZG93LmlubmVySGVpZ2h0LFxuICAgIH07XG4gIH1cblxuICBwdWJsaWMgZ2V0QmF0dGxlVGFyZ2V0U2NyZWVuUG9zKHRhcmdldDogJ3BsYXllcicgfCAnZW5lbXknLCBlbmVteUluZGV4ID0gMCk6IHsgeDogbnVtYmVyOyB5OiBudW1iZXIgfSB7XG4gICAgY29uc3QgYmFzZSA9IHRhcmdldCA9PT0gJ3BsYXllcidcbiAgICAgID8gdGhpcy5iYXR0bGVQbGF5ZXJQb3NcbiAgICAgIDogdGhpcy5iYXR0bGVFbmVteVBvc2l0aW9uc1tlbmVteUluZGV4XSB8fCB0aGlzLmJhdHRsZUVuZW15UG9zO1xuICAgIHRoaXMudG1wVmVjMi5zZXQoYmFzZS54LCBiYXNlLnkgKyAyLjIsIGJhc2Uueik7XG4gICAgcmV0dXJuIHRoaXMucHJvamVjdFRvU2NyZWVuKHRoaXMudG1wVmVjMik7XG4gIH1cblxuICBwdWJsaWMgdXBkYXRlKFxuICAgIGR0OiBudW1iZXIsXG4gICAgbW9kZTogJ3RpdGxlJyB8ICdwbGF5aW5nJyB8ICdiYXR0bGUnIHwgJ2dhbWVvdmVyJyxcbiAgICBtb3ZlU3BlZWQ6IG51bWJlcixcbiAgICBxdWVzdE1hcmtlclN0YXRlczogUmVjb3JkPHN0cmluZywgJ2F2YWlsYWJsZScgfCAnY29tcGxldGVkJyB8ICdub25lJz5cbiAgKTogdm9pZCB7XG4gICAgdGhpcy5hbmltVGltZSArPSBkdDtcblxuICAgIC8vIFVwZGF0ZSB3aXphcmQgbGltYiBhbmltYXRpb24gJiBtb3VudCBhbmltYXRpb25cbiAgICBjb25zdCBpc01vdW50ZWQgPSBtb2RlID09PSAncGxheWluZycgJiYgdGhpcy5hY3RpdmVNb3VudElkICE9PSBudWxsO1xuICAgIGNvbnN0IHdhbGtBbXAgPSBtb2RlID09PSAncGxheWluZycgJiYgIWlzTW91bnRlZCA/IE1hdGgubWluKDEsIG1vdmVTcGVlZCAvIDUuNSkgOiAwO1xuICAgIGNvbnN0IHN0cmlkZSA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAxMCkgKiAwLjU1ICogd2Fsa0FtcDtcbiAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5MZWZ0TGVnUGl2b3QpIHRoaXMucGxheWVyUGFydHMuTGVmdExlZ1Bpdm90LnJvdGF0aW9uLnggPSBpc01vdW50ZWQgPyAtMC4xOCA6IHN0cmlkZTtcbiAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5SaWdodExlZ1Bpdm90KSB0aGlzLnBsYXllclBhcnRzLlJpZ2h0TGVnUGl2b3Qucm90YXRpb24ueCA9IGlzTW91bnRlZCA/IC0wLjE4IDogLXN0cmlkZTtcblxuICAgIGlmICh0aGlzLnBsYXllckNhc3RBbmltID4gMCkge1xuICAgICAgdGhpcy5wbGF5ZXJDYXN0QW5pbSA9IE1hdGgubWF4KDAsIHRoaXMucGxheWVyQ2FzdEFuaW0gLSBkdCk7XG4gICAgICBjb25zdCBsaWZ0ID0gTWF0aC5zaW4oKHRoaXMucGxheWVyQ2FzdEFuaW0gLyAwLjU1KSAqIE1hdGguUEkpICogMS4zNTtcbiAgICAgIGlmICh0aGlzLnBsYXllclBhcnRzLlJpZ2h0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuUmlnaHRBcm1QaXZvdC5yb3RhdGlvbi54ID0gLWxpZnQ7XG4gICAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5MZWZ0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuTGVmdEFybVBpdm90LnJvdGF0aW9uLnggPSAtbGlmdCAqIDAuNjtcbiAgICB9IGVsc2UgaWYgKGlzTW91bnRlZCkge1xuICAgICAgY29uc3Qgc3dheSA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiA0KSAqIDAuMDg7XG4gICAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5MZWZ0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuTGVmdEFybVBpdm90LnJvdGF0aW9uLnggPSAtMC4zNSArIHN3YXk7XG4gICAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5SaWdodEFybVBpdm90KSB0aGlzLnBsYXllclBhcnRzLlJpZ2h0QXJtUGl2b3Qucm90YXRpb24ueCA9IC0wLjM1IC0gc3dheTtcbiAgICB9IGVsc2Uge1xuICAgICAgaWYgKHRoaXMucGxheWVyUGFydHMuTGVmdEFybVBpdm90KSB0aGlzLnBsYXllclBhcnRzLkxlZnRBcm1QaXZvdC5yb3RhdGlvbi54ID0gLXN0cmlkZSAqIDAuNjtcbiAgICAgIGlmICh0aGlzLnBsYXllclBhcnRzLlJpZ2h0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuUmlnaHRBcm1QaXZvdC5yb3RhdGlvbi54ID0gc3RyaWRlICogMC42IC0gMC4xMjtcbiAgICB9XG5cbiAgICAvLyBNb3VudCB2aXN1YWwgYW5pbWF0aW9uIChob3ZlcmluZyBjYXJwZXQgb3IgZ2FsbG9waW5nIHN0YWcpXG4gICAgaWYgKGlzTW91bnRlZCAmJiB0aGlzLmFjdGl2ZU1vdW50SWQgJiYgdGhpcy5tb3VudE1vZGVsKSB7XG4gICAgICBjb25zdCBkZWYgPSBNT1VOVF9NQVBbdGhpcy5hY3RpdmVNb3VudElkXTtcbiAgICAgIGlmICh0aGlzLm1vdW50UG9wVGltZXIgPiAwKSB7XG4gICAgICAgIHRoaXMubW91bnRQb3BUaW1lciA9IE1hdGgubWF4KDAsIHRoaXMubW91bnRQb3BUaW1lciAtIGR0KTtcbiAgICAgICAgY29uc3QgcCA9IDEgLSB0aGlzLm1vdW50UG9wVGltZXIgLyAwLjI4O1xuICAgICAgICBjb25zdCBwb3BTY2FsZSA9IDAuMiArIDAuOCAqIE1hdGgubWluKDEsIHAgKiAxLjE1KTtcbiAgICAgICAgdGhpcy5tb3VudFJvb3Quc2NhbGUuc2V0U2NhbGFyKHBvcFNjYWxlKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMubW91bnRSb290LnNjYWxlLnNldFNjYWxhcigxKTtcbiAgICAgIH1cblxuICAgICAgY29uc3Qgc3BlZWRSYXRpbyA9IE1hdGgubWluKDEsIG1vdmVTcGVlZCAvIDkuMCk7XG4gICAgICBpZiAodGhpcy5hY3RpdmVNb3VudElkID09PSAnZmx5aW5nX2NhcnBldCcpIHtcbiAgICAgICAgY29uc3QgaG92ZXIgPSAwLjUyICsgTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDMuNCkgKiAwLjE0O1xuICAgICAgICB0aGlzLm1vdW50Um9vdC5wb3NpdGlvbi55ID0gaG92ZXI7XG4gICAgICAgIHRoaXMubW91bnRSb290LnJvdGF0aW9uLnggPSBzcGVlZFJhdGlvICogMC4xMjtcbiAgICAgICAgdGhpcy5tb3VudFJvb3Qucm90YXRpb24ueiA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAyLjQpICogMC4wNTtcbiAgICAgICAgaWYgKHRoaXMucGxheWVyTW9kZWwpIHtcbiAgICAgICAgICB0aGlzLnBsYXllck1vZGVsLnBvc2l0aW9uLnkgPSBob3ZlciArIDAuMTY7XG4gICAgICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5yb3RhdGlvbi54ID0gc3BlZWRSYXRpbyAqIDAuMDg7XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSBpZiAodGhpcy5hY3RpdmVNb3VudElkID09PSAnYXN0cmFsX3N0YWcnKSB7XG4gICAgICAgIGNvbnN0IGdhbGxvcEZyZXEgPSAxMi41O1xuICAgICAgICBjb25zdCBnYWxsb3BBbXAgPSAwLjY4ICogc3BlZWRSYXRpbztcbiAgICAgICAgY29uc3QgZlN3aW5nID0gTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIGdhbGxvcEZyZXEpICogZ2FsbG9wQW1wO1xuICAgICAgICBjb25zdCBiU3dpbmcgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogZ2FsbG9wRnJlcSArIE1hdGguUEkgKiAwLjg1KSAqIGdhbGxvcEFtcDtcbiAgICAgICAgaWYgKHRoaXMuc3RhZ0xlZ3MuU3RhZ0xlZ0ZMKSB0aGlzLnN0YWdMZWdzLlN0YWdMZWdGTC5yb3RhdGlvbi54ID0gZlN3aW5nO1xuICAgICAgICBpZiAodGhpcy5zdGFnTGVncy5TdGFnTGVnRlIpIHRoaXMuc3RhZ0xlZ3MuU3RhZ0xlZ0ZSLnJvdGF0aW9uLnggPSBmU3dpbmcgKiAwLjg1ICsgMC4wOCAqIHNwZWVkUmF0aW87XG4gICAgICAgIGlmICh0aGlzLnN0YWdMZWdzLlN0YWdMZWdCTCkgdGhpcy5zdGFnTGVncy5TdGFnTGVnQkwucm90YXRpb24ueCA9IGJTd2luZztcbiAgICAgICAgaWYgKHRoaXMuc3RhZ0xlZ3MuU3RhZ0xlZ0JSKSB0aGlzLnN0YWdMZWdzLlN0YWdMZWdCUi5yb3RhdGlvbi54ID0gYlN3aW5nICogMC44NSAtIDAuMDggKiBzcGVlZFJhdGlvO1xuICAgICAgICBjb25zdCBib2IgPSBNYXRoLmFicyhNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogZ2FsbG9wRnJlcSAqIDAuNSkpICogMC4xNiAqIHNwZWVkUmF0aW87XG4gICAgICAgIHRoaXMubW91bnRSb290LnBvc2l0aW9uLnkgPSBib2I7XG4gICAgICAgIHRoaXMubW91bnRSb290LnJvdGF0aW9uLnggPSAtTWF0aC5jb3ModGhpcy5hbmltVGltZSAqIGdhbGxvcEZyZXEpICogMC4wNiAqIHNwZWVkUmF0aW87XG4gICAgICAgIGlmICh0aGlzLnBsYXllck1vZGVsKSB7XG4gICAgICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5wb3NpdGlvbi55ID0gZGVmLnJpZGVySGVpZ2h0ICsgYm9iO1xuICAgICAgICAgIHRoaXMucGxheWVyTW9kZWwucm90YXRpb24ueCA9IHNwZWVkUmF0aW8gKiAwLjEwO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIC8vIE1hZ2ljYWwgdHJhaWwgc3BhcmtzIHdoaWxlIHJpZGluZ1xuICAgICAgaWYgKG1vdmVTcGVlZCA+IDEuNSkge1xuICAgICAgICB0aGlzLm1vdW50VHJhaWxBY2N1bSArPSBkdDtcbiAgICAgICAgaWYgKHRoaXMubW91bnRUcmFpbEFjY3VtID49IDAuMDcpIHtcbiAgICAgICAgICB0aGlzLm1vdW50VHJhaWxBY2N1bSA9IDA7XG4gICAgICAgICAgdGhpcy50bXBWZWMxLnNldChcbiAgICAgICAgICAgIHRoaXMucGxheWVyUG9zLnggLSBNYXRoLnNpbih0aGlzLnBsYXllcllhdykgKiAwLjksXG4gICAgICAgICAgICB0aGlzLnBsYXllclBvcy55ICsgKHRoaXMuYWN0aXZlTW91bnRJZCA9PT0gJ2ZseWluZ19jYXJwZXQnID8gMC41NSA6IDAuMzUpLFxuICAgICAgICAgICAgdGhpcy5wbGF5ZXJQb3MueiAtIE1hdGguY29zKHRoaXMucGxheWVyWWF3KSAqIDAuOVxuICAgICAgICAgICk7XG4gICAgICAgICAgdGhpcy5zcGF3blNwYXJrcyh0aGlzLnRtcFZlYzEsIGRlZi50cmFpbENvbG9yLCAxKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFVwZGF0ZSB3aXphcmQgZWxlbWVudGFsIHNjaG9vbCBhdXJhICYgcGFydGljbGVzXG4gICAgY29uc3QgcmlkZXJIZWlnaHRPZmZzZXQgPSBpc01vdW50ZWQgJiYgdGhpcy5wbGF5ZXJNb2RlbCA/IHRoaXMucGxheWVyTW9kZWwucG9zaXRpb24ueSA6IDA7XG4gICAgdGhpcy5wbGF5ZXJBdXJhLnVwZGF0ZShkdCwgbW9kZSwgcmlkZXJIZWlnaHRPZmZzZXQsIG1vdmVTcGVlZCk7XG5cbiAgICAvLyBDb21wYW5pb24gcGV0IGhvdmVyICYgd2luZyBmbGFwXG4gICAgaWYgKHRoaXMucGV0V2luZ0wgJiYgdGhpcy5wZXRXaW5nUikge1xuICAgICAgY29uc3QgZmxhcCA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAxMSkgKiAwLjU7XG4gICAgICB0aGlzLnBldFdpbmdMLnJvdGF0aW9uLnogPSBmbGFwO1xuICAgICAgdGhpcy5wZXRXaW5nUi5yb3RhdGlvbi56ID0gLWZsYXA7XG4gICAgfVxuXG4gICAgaWYgKG1vZGUgPT09ICdwbGF5aW5nJykge1xuICAgICAgY29uc3QgcGV0SGVpZ2h0ID0gaXNNb3VudGVkID8gMi4xNSA6IDEuMjU7XG4gICAgICB0aGlzLnRtcFZlYzEuc2V0KFxuICAgICAgICB0aGlzLnBsYXllclBvcy54ICsgTWF0aC5jb3ModGhpcy5wbGF5ZXJZYXcpICogMS40NSxcbiAgICAgICAgdGhpcy5wbGF5ZXJQb3MueSArIHBldEhlaWdodCArIE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAzLjIpICogMC4xOCxcbiAgICAgICAgdGhpcy5wbGF5ZXJQb3MueiAtIE1hdGguc2luKHRoaXMucGxheWVyWWF3KSAqIDEuNDVcbiAgICAgICk7XG4gICAgICB0aGlzLnBldFJvb3QucG9zaXRpb24ubGVycCh0aGlzLnRtcFZlYzEsIE1hdGgubWluKDEsIGR0ICogNi41KSk7XG4gICAgICB0aGlzLnBldFJvb3Qucm90YXRpb24ueSA9IHRoaXMucGxheWVyWWF3O1xuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gJ3RpdGxlJykge1xuICAgICAgLy8gTGl2ZSB3aXphcmQgdHVybnRhYmxlIHNob3djYXNlIGluIFN1bmxpdCBDb3VydHlhcmRcbiAgICAgIHRoaXMucGxheWVyUG9zLnNldCgwLCAwLCAxMik7XG4gICAgICB0aGlzLnBsYXllclJvb3QucG9zaXRpb24uc2V0KC0xLjMsIDAsIDExLjIpO1xuICAgICAgdGhpcy5wbGF5ZXJSb290LnJvdGF0aW9uLnkgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogMC41NSkgKiAwLjQ1ICsgMC4zNTtcbiAgICAgIHRoaXMucGV0Um9vdC5wb3NpdGlvbi5zZXQoLTIuNiwgMS4zNSArIE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAzKSAqIDAuMTYsIDExLjYpO1xuICAgICAgdGhpcy5wZXRSb290LnJvdGF0aW9uLnkgPSAwLjQ1O1xuICAgICAgdGhpcy5jYW1lcmEucG9zaXRpb24uc2V0KC0wLjMsIDIuMDUsIDE2LjApO1xuICAgICAgdGhpcy5jYW1lcmEubG9va0F0KC0wLjUsIDEuMjUsIDEwLjYpO1xuICAgIH1cblxuICAgIC8vIFVwZGF0ZSByZWFsbSBwb3J0YWxzLCBOUENzLCBzaGFyZHMsIHN0b3JtIHNwaXJlcywgYW5kIHJvYW1pbmcgZW5lbWllc1xuICAgIGlmIChtb2RlID09PSAncGxheWluZycgfHwgbW9kZSA9PT0gJ3RpdGxlJykge1xuICAgICAgZm9yIChjb25zdCBwIG9mIHRoaXMucG9ydGFscykge1xuICAgICAgICBpZiAocC52b3J0ZXhNZXNoKSB7XG4gICAgICAgICAgcC52b3J0ZXhNZXNoLnJvdGF0aW9uLnogPSB0aGlzLmFuaW1UaW1lICogMS4yO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICBmb3IgKGNvbnN0IG9yYiBvZiB0aGlzLnN0b3JtU3BpcmVPcmJzKSB7XG4gICAgICAgIG9yYi5yb3RhdGlvbi55ID0gdGhpcy5hbmltVGltZSAqIDEuODtcbiAgICAgIH1cbiAgICAgIGZvciAoY29uc3Qgc2ggb2YgdGhpcy5zaGFyZHMpIHtcbiAgICAgICAgaWYgKCFzaC5jb2xsZWN0ZWQpIHtcbiAgICAgICAgICBzaC5yb290LnJvdGF0aW9uLnkgPSB0aGlzLmFuaW1UaW1lICogMS40O1xuICAgICAgICAgIHNoLnJvb3QucG9zaXRpb24ueSA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAyLjUgKyBzaC5yb290LnBvc2l0aW9uLngpICogMC4xMjtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKHRoaXMucGF2aWxpb25SaW5nKSB7XG4gICAgICAgIHRoaXMucGF2aWxpb25SaW5nLnJvdGF0aW9uLnogPSB0aGlzLmFuaW1UaW1lICogMC40NTtcbiAgICAgIH1cbiAgICAgIGlmICh0aGlzLnBhdmlsaW9uUGV0KSB7XG4gICAgICAgIHRoaXMucGF2aWxpb25QZXQucG9zaXRpb24ueSA9IDEuNCArIE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAzLjQpICogMC4xODtcbiAgICAgICAgdGhpcy5wYXZpbGlvblBldC5yb3RhdGlvbi55ID0gdGhpcy5hbmltVGltZSAqIDEuMTtcbiAgICAgIH1cbiAgICAgIGlmICh0aGlzLmZpbmFsQm9zc1NlYWxSaW5nKSB7XG4gICAgICAgIHRoaXMuZmluYWxCb3NzU2VhbFJpbmcucm90YXRpb24ueiA9IC10aGlzLmFuaW1UaW1lICogMC41NTtcbiAgICAgIH1cbiAgICAgIGlmICh0aGlzLnNjYWxpbmdCb3NzKSB7XG4gICAgICAgIHRoaXMuc2NhbGluZ0Jvc3MuYW5nbGUgKz0gZHQgKiAwLjU1O1xuICAgICAgICBjb25zdCBieCA9IHRoaXMuc2NhbGluZ0Jvc3MuaG9tZVggKyBNYXRoLmNvcyh0aGlzLnNjYWxpbmdCb3NzLmFuZ2xlKSAqIDIuODtcbiAgICAgICAgY29uc3QgYnogPSB0aGlzLnNjYWxpbmdCb3NzLmhvbWVaICsgTWF0aC5zaW4odGhpcy5zY2FsaW5nQm9zcy5hbmdsZSkgKiAyLjg7XG4gICAgICAgIGNvbnN0IGR4ID0gYnggLSB0aGlzLnNjYWxpbmdCb3NzLnJvb3QucG9zaXRpb24ueDtcbiAgICAgICAgY29uc3QgZHogPSBieiAtIHRoaXMuc2NhbGluZ0Jvc3Mucm9vdC5wb3NpdGlvbi56O1xuICAgICAgICB0aGlzLnNjYWxpbmdCb3NzLnJvb3QucG9zaXRpb24ueCA9IGJ4O1xuICAgICAgICB0aGlzLnNjYWxpbmdCb3NzLnJvb3QucG9zaXRpb24ueiA9IGJ6O1xuICAgICAgICBpZiAoZHggKiBkeCArIGR6ICogZHogPiAxZS02KSB7XG4gICAgICAgICAgdGhpcy5zY2FsaW5nQm9zcy5yb290LnJvdGF0aW9uLnkgPSBNYXRoLmF0YW4yKGR4LCBkeik7XG4gICAgICAgIH1cbiAgICAgICAgdGhpcy5zY2FsaW5nQm9zcy5iZWFjb24ucm90YXRpb24ueSA9IHRoaXMuYW5pbVRpbWUgKiAxLjY7XG4gICAgICAgIGlmIChtb2RlID09PSAncGxheWluZycpIHtcbiAgICAgICAgICB0aGlzLnNjYWxpbmdCb3NzLnRpbWVSZW1haW5pbmcgLT0gZHQ7XG4gICAgICAgICAgaWYgKHRoaXMuc2NhbGluZ0Jvc3MudGltZVJlbWFpbmluZyA8PSAwKSB7XG4gICAgICAgICAgICB0aGlzLmNsZWFyU2NhbGluZ0Jvc3MoKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGZvciAoY29uc3QgbnBjIG9mIHRoaXMubnBjcykge1xuICAgICAgICBpZiAobnBjLmRlZi5pc1BldE1hc3Rlcikge1xuICAgICAgICAgIG5wYy5tYXJrZXJNZXNoLnZpc2libGUgPSB0cnVlO1xuICAgICAgICAgIG5wYy5tYXJrZXJNZXNoLnBvc2l0aW9uLnkgPSAyLjg1ICsgTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDMuNSkgKiAwLjE0O1xuICAgICAgICAgIG5wYy5tYXJrZXJNZXNoLnJvdGF0aW9uLnkgPSB0aGlzLmFuaW1UaW1lICogMi4yO1xuICAgICAgICAgIG5wYy5tYXJrZXJNYXQuY29sb3Iuc2V0SGV4KDB4MzhiZGY4KTtcbiAgICAgICAgICBucGMubWFya2VyTWF0LmVtaXNzaXZlLnNldEhleCgweDM4YmRmOCk7XG4gICAgICAgICAgY29udGludWU7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3Qgc3QgPSBxdWVzdE1hcmtlclN0YXRlc1tucGMuZGVmLmlkXSB8fCAnbm9uZSc7XG4gICAgICAgIG5wYy5tYXJrZXJNZXNoLnZpc2libGUgPSBzdCAhPT0gJ25vbmUnO1xuICAgICAgICBucGMubWFya2VyTWVzaC5wb3NpdGlvbi55ID0gMi44NSArIE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAzLjUpICogMC4xNDtcbiAgICAgICAgbnBjLm1hcmtlck1lc2gucm90YXRpb24ueSA9IHRoaXMuYW5pbVRpbWUgKiAyLjI7XG4gICAgICAgIGlmIChzdCA9PT0gJ2NvbXBsZXRlZCcpIHtcbiAgICAgICAgICBucGMubWFya2VyTWF0LmNvbG9yLnNldEhleCgweDRhZGU4MCk7XG4gICAgICAgICAgbnBjLm1hcmtlck1hdC5lbWlzc2l2ZS5zZXRIZXgoMHg0YWRlODApO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIG5wYy5tYXJrZXJNYXQuY29sb3Iuc2V0SGV4KDB4ZjRjYzZjKTtcbiAgICAgICAgICBucGMubWFya2VyTWF0LmVtaXNzaXZlLnNldEhleCgweGY0Y2M2Yyk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGZvciAoY29uc3QgZW4gb2YgdGhpcy5lbmVtaWVzKSB7XG4gICAgICAgIGlmIChlbi5kZWZlYXRlZCkge1xuICAgICAgICAgIGVuLnJlc3Bhd25UaW1lciAtPSBkdDtcbiAgICAgICAgICBpZiAoZW4ucmVzcGF3blRpbWVyIDw9IDApIHtcbiAgICAgICAgICAgIGVuLmRlZmVhdGVkID0gZmFsc2U7XG4gICAgICAgICAgICBlbi5yb290LnZpc2libGUgPSB0cnVlO1xuICAgICAgICAgIH1cbiAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgfVxuICAgICAgICBlbi5hbmdsZSArPSBkdCAqIGVuLnNwZWVkICogMC41NTtcbiAgICAgICAgY29uc3QgbnggPSBlbi5ob21lWCArIE1hdGguY29zKGVuLmFuZ2xlKSAqIGVuLnBhdHJvbFJhZGl1cztcbiAgICAgICAgY29uc3QgbnogPSBlbi5ob21lWiArIE1hdGguc2luKGVuLmFuZ2xlKSAqIGVuLnBhdHJvbFJhZGl1cztcbiAgICAgICAgY29uc3QgZHggPSBueCAtIGVuLnJvb3QucG9zaXRpb24ueDtcbiAgICAgICAgY29uc3QgZHogPSBueiAtIGVuLnJvb3QucG9zaXRpb24uejtcbiAgICAgICAgZW4ucm9vdC5wb3NpdGlvbi54ID0gbng7XG4gICAgICAgIGVuLnJvb3QucG9zaXRpb24ueiA9IG56O1xuICAgICAgICBpZiAoZHggKiBkeCArIGR6ICogZHogPiAxZS02KSB7XG4gICAgICAgICAgZW4ucm9vdC5yb3RhdGlvbi55ID0gTWF0aC5hdGFuMihkeCwgZHopO1xuICAgICAgICB9XG4gICAgICAgIGVuLmFnZ3JvUmluZy5yb3RhdGlvbi55ID0gdGhpcy5hbmltVGltZSAqIDAuODtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBVcGRhdGUgVGhpcmQtUGVyc29uIENhbWVyYSBkdXJpbmcgZXhwbG9yYXRpb25cbiAgICBpZiAobW9kZSA9PT0gJ3BsYXlpbmcnKSB7XG4gICAgICBjb25zdCBkaXN0ID0gNy40O1xuICAgICAgY29uc3QgY2FtWCA9IHRoaXMucGxheWVyUG9zLnggKyBNYXRoLnNpbih0aGlzLmNhbVlhdykgKiBNYXRoLmNvcyh0aGlzLmNhbVBpdGNoKSAqIGRpc3Q7XG4gICAgICBjb25zdCBjYW1ZID0gdGhpcy5wbGF5ZXJQb3MueSArIDIuMCArIE1hdGguc2luKHRoaXMuY2FtUGl0Y2gpICogZGlzdDtcbiAgICAgIGNvbnN0IGNhbVogPSB0aGlzLnBsYXllclBvcy56ICsgTWF0aC5jb3ModGhpcy5jYW1ZYXcpICogTWF0aC5jb3ModGhpcy5jYW1QaXRjaCkgKiBkaXN0O1xuICAgICAgdGhpcy50bXBWZWMxLnNldChjYW1YLCBjYW1ZLCBjYW1aKTtcbiAgICAgIHRoaXMuY2FtZXJhLnBvc2l0aW9uLmxlcnAodGhpcy50bXBWZWMxLCBNYXRoLm1pbigxLCBkdCAqIDEwKSk7XG4gICAgICB0aGlzLmNhbWVyYS5sb29rQXQodGhpcy5wbGF5ZXJQb3MueCwgdGhpcy5wbGF5ZXJQb3MueSArIDEuNDUsIHRoaXMucGxheWVyUG9zLnopO1xuXG4gICAgICAvLyBLZWVwIHNoYWRvdyBmcnVzdHVtIGNlbnRlcmVkIG9uIHBsYXllclxuICAgICAgdGhpcy5zdW5MaWdodC5wb3NpdGlvbi5zZXQodGhpcy5wbGF5ZXJQb3MueCArIDE2LCAzMCwgdGhpcy5wbGF5ZXJQb3MueiArIDE0KTtcbiAgICAgIHRoaXMuc3VuTGlnaHQudGFyZ2V0LnBvc2l0aW9uLmNvcHkodGhpcy5wbGF5ZXJQb3MpO1xuICAgICAgdGhpcy5zdW5MaWdodC50YXJnZXQudXBkYXRlTWF0cml4V29ybGQoKTtcbiAgICB9XG5cbiAgICAvLyBVcGRhdGUgQmF0dGxlIENhbWVyYSAmIElkbGUgQW5pbWF0aW9uc1xuICAgIGlmIChtb2RlID09PSAnYmF0dGxlJykge1xuICAgICAgdGhpcy5iYXR0bGVSaW5nTWVzaC5yb3RhdGlvbi55ID0gdGhpcy5hbmltVGltZSAqIDAuMzU7XG4gICAgICBpZiAodGhpcy5lbmVteUhpdEZsYXNoID4gMCkge1xuICAgICAgICB0aGlzLmVuZW15SGl0Rmxhc2ggPSBNYXRoLm1heCgwLCB0aGlzLmVuZW15SGl0Rmxhc2ggLSBkdCk7XG4gICAgICB9XG4gICAgICB0aGlzLmJhdHRsZUVuZW15TW9kZWxzLmZvckVhY2goKG1vZGVsLCBpZHgpID0+IHtcbiAgICAgICAgY29uc3QgYmFzZVBvcyA9IHRoaXMuYmF0dGxlRW5lbXlQb3NpdGlvbnNbaWR4XSB8fCB0aGlzLmJhdHRsZUVuZW15UG9zO1xuICAgICAgICBtb2RlbC5wb3NpdGlvbi55ID0gTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDIuNCArIGlkeCAqIDEuNCkgKiAwLjA4O1xuICAgICAgICBpZiAodGhpcy5lbmVteUhpdEZsYXNoID4gMCAmJiB0aGlzLmVuZW15SGl0SW5kZXggPT09IGlkeCkge1xuICAgICAgICAgIG1vZGVsLnBvc2l0aW9uLnogPSBiYXNlUG9zLnogLSBNYXRoLnNpbigodGhpcy5lbmVteUhpdEZsYXNoIC8gMC4yNSkgKiBNYXRoLlBJKSAqIDAuNDU7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgbW9kZWwucG9zaXRpb24ueiA9IGJhc2VQb3MuejtcbiAgICAgICAgfVxuICAgICAgfSk7XG5cbiAgICAgIGlmICh0aGlzLnBsYXllckhpdEZsYXNoID4gMCkge1xuICAgICAgICB0aGlzLnBsYXllckhpdEZsYXNoID0gTWF0aC5tYXgoMCwgdGhpcy5wbGF5ZXJIaXRGbGFzaCAtIGR0KTtcbiAgICAgICAgdGhpcy5wbGF5ZXJSb290LnBvc2l0aW9uLnogPSB0aGlzLmJhdHRsZVBsYXllclBvcy56ICsgTWF0aC5zaW4oKHRoaXMucGxheWVySGl0Rmxhc2ggLyAwLjI1KSAqIE1hdGguUEkpICogMC40O1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5wbGF5ZXJSb290LnBvc2l0aW9uLnogPSB0aGlzLmJhdHRsZVBsYXllclBvcy56O1xuICAgICAgfVxuXG4gICAgICBjb25zdCBzd2F5ID0gTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDAuNDUpICogMC43O1xuICAgICAgbGV0IHN4ID0gMDtcbiAgICAgIGxldCBzeSA9IDA7XG4gICAgICBpZiAodGhpcy5jYW1TaGFrZSA+IDApIHtcbiAgICAgICAgdGhpcy5jYW1TaGFrZSA9IE1hdGgubWF4KDAsIHRoaXMuY2FtU2hha2UgLSBkdCk7XG4gICAgICAgIHN4ID0gKE1hdGgucmFuZG9tKCkgLSAwLjUpICogdGhpcy5jYW1TaGFrZSAqIDEuMTtcbiAgICAgICAgc3kgPSAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiB0aGlzLmNhbVNoYWtlICogMC45O1xuICAgICAgfVxuICAgICAgY29uc3QgbXVsdGlPZmZzZXQgPSB0aGlzLmJhdHRsZUVuZW15TW9kZWxzLmxlbmd0aCA+IDEgPyAxLjMgOiAwO1xuICAgICAgdGhpcy50bXBWZWMxLnNldCg2LjQgKyBzd2F5ICsgc3gsIDQuMyArIG11bHRpT2Zmc2V0ICogMC4zNSArIHN5LCA3LjggKyBtdWx0aU9mZnNldCk7XG4gICAgICB0aGlzLmNhbWVyYS5wb3NpdGlvbi5sZXJwKHRoaXMudG1wVmVjMSwgTWF0aC5taW4oMSwgZHQgKiA2KSk7XG4gICAgICB0aGlzLmNhbWVyYS5sb29rQXQoMCwgMS4yNSwgLTAuOCk7XG4gICAgfVxuXG4gICAgLy8gVXBkYXRlIHBvb2xlZCBwcm9qZWN0aWxlc1xuICAgIGZvciAobGV0IGkgPSB0aGlzLmFjdGl2ZVByb2plY3RpbGVzLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICBjb25zdCBwciA9IHRoaXMuYWN0aXZlUHJvamVjdGlsZXNbaV07XG4gICAgICBwci50ICs9IGR0IC8gcHIuZHVyYXRpb247XG4gICAgICBpZiAocHIudCA+PSAxKSB7XG4gICAgICAgIHByLnNsb3QubWVzaC52aXNpYmxlID0gZmFsc2U7XG4gICAgICAgIHByLnNsb3QuaW5Vc2UgPSBmYWxzZTtcbiAgICAgICAgdGhpcy5hY3RpdmVQcm9qZWN0aWxlcy5zcGxpY2UoaSwgMSk7XG4gICAgICAgIHByLm9uSW1wYWN0KCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBwci5zbG90Lm1lc2gucG9zaXRpb24ubGVycFZlY3RvcnMocHIuc3RhcnQsIHByLmVuZCwgcHIudCk7XG4gICAgICAgIHByLnNsb3QubWVzaC5wb3NpdGlvbi55ICs9IE1hdGguc2luKHByLnQgKiBNYXRoLlBJKSAqIDEuMTtcbiAgICAgICAgaWYgKE1hdGgucmFuZG9tKCkgPCAwLjY1KSB7XG4gICAgICAgICAgdGhpcy5zcGF3blNwYXJrcyhwci5zbG90Lm1lc2gucG9zaXRpb24sIHByLmNvbG9yLCAxKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFVwZGF0ZSBzcGFyayBwYXJ0aWNsZXNcbiAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5zcGFya1Bvb2wpIHtcbiAgICAgIGlmIChwLmxpZmUgPiAwKSB7XG4gICAgICAgIHAubGlmZSAtPSBkdDtcbiAgICAgICAgaWYgKHAubGlmZSA8PSAwKSB7XG4gICAgICAgICAgcC5tZXNoLnZpc2libGUgPSBmYWxzZTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBwLm1lc2gucG9zaXRpb24uYWRkU2NhbGVkVmVjdG9yKHAudmVsLCBkdCk7XG4gICAgICAgICAgcC52ZWwueSAtPSA1LjIgKiBkdDtcbiAgICAgICAgICBjb25zdCBzID0gTWF0aC5tYXgoMC4wNSwgcC5saWZlIC8gcC5tYXhMaWZlKTtcbiAgICAgICAgICBwLm1lc2guc2NhbGUuc2V0U2NhbGFyKHMpO1xuICAgICAgICAgIHAubWVzaC5yb3RhdGlvbi54ICs9IGR0ICogNztcbiAgICAgICAgICBwLm1lc2gucm90YXRpb24ueSArPSBkdCAqIDY7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwdWJsaWMgaXNDb250ZXh0TG9zdCgpOiBib29sZWFuIHtcbiAgICByZXR1cm4gdGhpcy5yZW5kZXJlci5nZXRDb250ZXh0KCkuaXNDb250ZXh0TG9zdCgpO1xuICB9XG5cbiAgcHVibGljIGhhbmRsZUNvbnRleHRSZXN0b3JlZCgpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IHRleCBvZiBPYmplY3QudmFsdWVzKHRoaXMuZ3JvdW5kVGV4dHVyZXMpKSB7XG4gICAgICBpZiAodGV4KSB0aGlzLnJlbmRlcmVyLmluaXRUZXh0dXJlKHRleCk7XG4gICAgfVxuICAgIHRoaXMucmVuZGVyZXIuc2hhZG93TWFwLm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgICB0aGlzLnJlc2l6ZSgpO1xuICB9XG5cbiAgcHVibGljIHJlbmRlcigpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5pc0NvbnRleHRMb3N0KCkpIHJldHVybjtcbiAgICB0aGlzLmNvbXBvc2VyLnJlbmRlcigpO1xuICB9XG5cbiAgcHVibGljIHJlc2l6ZSgpOiB2b2lkIHtcbiAgICBjb25zdCB3ID0gd2luZG93LmlubmVyV2lkdGg7XG4gICAgY29uc3QgaCA9IHdpbmRvdy5pbm5lckhlaWdodDtcbiAgICBpZiAodyA8PSAwIHx8IGggPD0gMCkgcmV0dXJuO1xuICAgIHRoaXMuY2FtZXJhLmFzcGVjdCA9IHcgLyBoO1xuICAgIHRoaXMuY2FtZXJhLnVwZGF0ZVByb2plY3Rpb25NYXRyaXgoKTtcbiAgICB0aGlzLnJlbmRlcmVyLnNldFNpemUodywgaCk7XG4gICAgdGhpcy5jb21wb3Nlci5zZXRTaXplKHcsIGgpO1xuICAgIC8vIEtlZXAgYmxvb20gcGFzcyBhdCBoYWxmIHJlc29sdXRpb24gdG8gcHJldmVudCBmdWxsLURQUiBWUkFNIHNwaWtlcyBvbiByZXNpemVcbiAgICB0aGlzLmJsb29tUGFzcy5zZXRTaXplKE1hdGgubWF4KDEsIE1hdGguZmxvb3IodyAvIDIpKSwgTWF0aC5tYXgoMSwgTWF0aC5mbG9vcihoIC8gMikpKTtcbiAgfVxuXG4gIHByaXZhdGUgY3JlYXRlQ29udGFjdFNoYWRvdyhzaXplOiBudW1iZXIpOiBUSFJFRS5NZXNoIHtcbiAgICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2godGhpcy5zaGFyZWRTaGFkb3dHZW8sIHRoaXMuY29udGFjdFNoYWRvd01hdCk7XG4gICAgbWVzaC5zY2FsZS5zZXRTY2FsYXIoc2l6ZSk7XG4gICAgbWVzaC5wb3NpdGlvbi55ID0gMC4wMztcbiAgICByZXR1cm4gbWVzaDtcbiAgfVxuXG4gIHByaXZhdGUgY3JlYXRlQ29udGFjdFNoYWRvd0F0KHg6IG51bWJlciwgejogbnVtYmVyLCBzaXplOiBudW1iZXIpOiBUSFJFRS5NZXNoIHtcbiAgICBjb25zdCBtID0gdGhpcy5jcmVhdGVDb250YWN0U2hhZG93KHNpemUpO1xuICAgIG0ucG9zaXRpb24uc2V0KHgsIDAuMDMsIHopO1xuICAgIHJldHVybiBtO1xuICB9XG5cbiAgcHJpdmF0ZSBlbmFibGVTaGFkb3dzKHJvb3Q6IFRIUkVFLk9iamVjdDNEKTogdm9pZCB7XG4gICAgcm9vdC50cmF2ZXJzZSgob2JqKSA9PiB7XG4gICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgICBvYmouY2FzdFNoYWRvdyA9IHRydWU7XG4gICAgICAgIG9iai5yZWNlaXZlU2hhZG93ID0gdHJ1ZTtcbiAgICAgIH1cbiAgICB9KTtcbiAgfVxufVxuIiwgImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB0eXBlIHsgRWZmZWN0Q29tcG9zZXIgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvRWZmZWN0Q29tcG9zZXIuanMnO1xuXG5leHBvcnQgaW50ZXJmYWNlIFdhcm11cE9wdGlvbnMge1xuICByZW5kZXJlcjogVEhSRUUuV2ViR0xSZW5kZXJlcjtcbiAgc2NlbmU6IFRIUkVFLlNjZW5lO1xuICBjYW1lcmE6IFRIUkVFLkNhbWVyYTtcbiAgY29tcG9zZXI/OiBFZmZlY3RDb21wb3NlcjtcbiAgZGVmZXJyZWRPYmplY3RzPzogVEhSRUUuT2JqZWN0M0RbXTtcbiAgdGV4dHVyZXM/OiBUSFJFRS5UZXh0dXJlW107XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB3YXJtdXBTaGFkZXJzKHtcbiAgcmVuZGVyZXIsXG4gIHNjZW5lLFxuICBjYW1lcmEsXG4gIGNvbXBvc2VyLFxuICBkZWZlcnJlZE9iamVjdHMgPSBbXSxcbiAgdGV4dHVyZXMgPSBbXSxcbn06IFdhcm11cE9wdGlvbnMpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgc2F2ZWRTdGF0ZTogQXJyYXk8e1xuICAgIG9iajogVEhSRUUuT2JqZWN0M0Q7XG4gICAgdmlzaWJsZTogYm9vbGVhbjtcbiAgICBmcnVzdHVtQ3VsbGVkOiBib29sZWFuO1xuICB9PiA9IFtdO1xuXG4gIGNvbnN0IGxpdmVWaXNpYmxlTGlnaHRzID0gbmV3IFNldDxUSFJFRS5MaWdodD4oKTtcbiAgc2NlbmUudHJhdmVyc2VWaXNpYmxlKChvYmopID0+IHtcbiAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTGlnaHQpIGxpdmVWaXNpYmxlTGlnaHRzLmFkZChvYmopO1xuICB9KTtcblxuICBjb25zdCBzdGFnaW5nR3JvdXAgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgc3RhZ2luZ0dyb3VwLm5hbWUgPSAnX1NoYWRlcldhcm11cFN0YWdpbmcnO1xuICBmb3IgKGNvbnN0IG9iaiBvZiBkZWZlcnJlZE9iamVjdHMpIHtcbiAgICBpZiAoIW9iai5wYXJlbnQpIHN0YWdpbmdHcm91cC5hZGQob2JqKTtcbiAgfVxuICBpZiAoc3RhZ2luZ0dyb3VwLmNoaWxkcmVuLmxlbmd0aCA+IDApIHNjZW5lLmFkZChzdGFnaW5nR3JvdXApO1xuXG4gIGNvbnN0IHByZXZUYXJnZXQgPSByZW5kZXJlci5nZXRSZW5kZXJUYXJnZXQoKTtcbiAgY29uc3QgdXNlc09mZnNjcmVlblBhc3MgPVxuICAgIGNvbXBvc2VyICE9PSB1bmRlZmluZWQgJiZcbiAgICBjb21wb3Nlci5wYXNzZXMuZmlsdGVyKChwYXNzKSA9PiBwYXNzLmVuYWJsZWQpLmxlbmd0aCA+IDE7XG5cbiAgdHJ5IHtcbiAgICBzY2VuZS50cmF2ZXJzZSgob2JqKSA9PiB7XG4gICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTGlnaHQpIHtcbiAgICAgICAgaWYgKG9iai52aXNpYmxlICYmICFsaXZlVmlzaWJsZUxpZ2h0cy5oYXMob2JqKSkge1xuICAgICAgICAgIHNhdmVkU3RhdGUucHVzaCh7XG4gICAgICAgICAgICBvYmosXG4gICAgICAgICAgICB2aXNpYmxlOiBvYmoudmlzaWJsZSxcbiAgICAgICAgICAgIGZydXN0dW1DdWxsZWQ6IG9iai5mcnVzdHVtQ3VsbGVkLFxuICAgICAgICAgIH0pO1xuICAgICAgICAgIG9iai52aXNpYmxlID0gZmFsc2U7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKG9iaiBpbnN0YW5jZW9mIFRIUkVFLkNhbWVyYSkgcmV0dXJuO1xuICAgICAgaWYgKCFvYmoudmlzaWJsZSB8fCBvYmouZnJ1c3R1bUN1bGxlZCkge1xuICAgICAgICBzYXZlZFN0YXRlLnB1c2goe1xuICAgICAgICAgIG9iaixcbiAgICAgICAgICB2aXNpYmxlOiBvYmoudmlzaWJsZSxcbiAgICAgICAgICBmcnVzdHVtQ3VsbGVkOiBvYmouZnJ1c3R1bUN1bGxlZCxcbiAgICAgICAgfSk7XG4gICAgICAgIG9iai52aXNpYmxlID0gdHJ1ZTtcbiAgICAgICAgb2JqLmZydXN0dW1DdWxsZWQgPSBmYWxzZTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIGZvciAoY29uc3QgdGV4IG9mIHRleHR1cmVzKSByZW5kZXJlci5pbml0VGV4dHVyZSh0ZXgpO1xuXG4gICAgaWYgKHVzZXNPZmZzY3JlZW5QYXNzICYmIGNvbXBvc2VyKSB7XG4gICAgICByZW5kZXJlci5zZXRSZW5kZXJUYXJnZXQoY29tcG9zZXIucmVhZEJ1ZmZlcik7XG4gICAgfVxuICAgIGF3YWl0IHJlbmRlcmVyLmNvbXBpbGVBc3luYyhzY2VuZSwgY2FtZXJhKTtcbiAgICBpZiAodXNlc09mZnNjcmVlblBhc3MpIHJlbmRlcmVyLnNldFJlbmRlclRhcmdldChwcmV2VGFyZ2V0KTtcblxuICAgIGlmIChjb21wb3NlcikgY29tcG9zZXIucmVuZGVyKCk7XG4gICAgZWxzZSByZW5kZXJlci5yZW5kZXIoc2NlbmUsIGNhbWVyYSk7XG5cbiAgICBhd2FpdCBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCgpID0+IHJlc29sdmUoKSkpO1xuICB9IGZpbmFsbHkge1xuICAgIGlmICh1c2VzT2Zmc2NyZWVuUGFzcykgcmVuZGVyZXIuc2V0UmVuZGVyVGFyZ2V0KHByZXZUYXJnZXQpO1xuICAgIGZvciAoY29uc3QgZW50cnkgb2Ygc2F2ZWRTdGF0ZSkge1xuICAgICAgZW50cnkub2JqLnZpc2libGUgPSBlbnRyeS52aXNpYmxlO1xuICAgICAgZW50cnkub2JqLmZydXN0dW1DdWxsZWQgPSBlbnRyeS5mcnVzdHVtQ3VsbGVkO1xuICAgIH1cbiAgICBpZiAoc3RhZ2luZ0dyb3VwLnBhcmVudCkge1xuICAgICAgZm9yIChjb25zdCBjaGlsZCBvZiBbLi4uc3RhZ2luZ0dyb3VwLmNoaWxkcmVuXSkgc3RhZ2luZ0dyb3VwLnJlbW92ZShjaGlsZCk7XG4gICAgICBzY2VuZS5yZW1vdmUoc3RhZ2luZ0dyb3VwKTtcbiAgICB9XG4gIH1cbn1cbiIsICJpbXBvcnQgKiBhcyBUSFJFRSBmcm9tICd0aHJlZSc7XG5pbXBvcnQgeyBTY2hvb2xJZCB9IGZyb20gJy4vdHlwZXMnO1xuXG5pbnRlcmZhY2UgQXVyYVBhbGV0dGUge1xuICBpbmRleDogbnVtYmVyO1xuICBwcmltYXJ5OiBUSFJFRS5Db2xvcjtcbiAgc2Vjb25kYXJ5OiBUSFJFRS5Db2xvcjtcbiAgbGlnaHQ6IFRIUkVFLkNvbG9yO1xufVxuXG5jb25zdCBBVVJBX1BBTEVUVEVTOiBSZWNvcmQ8U2Nob29sSWQsIEF1cmFQYWxldHRlPiA9IHtcbiAgZW1iZXI6IHtcbiAgICBpbmRleDogMCxcbiAgICBwcmltYXJ5OiBuZXcgVEhSRUUuQ29sb3IoJyNmZjQ4MTQnKSxcbiAgICBzZWNvbmRhcnk6IG5ldyBUSFJFRS5Db2xvcignI2ZmYmUyZScpLFxuICAgIGxpZ2h0OiBuZXcgVEhSRUUuQ29sb3IoJyNmZjZiMjQnKSxcbiAgfSxcbiAgZnJvc3Q6IHtcbiAgICBpbmRleDogMSxcbiAgICBwcmltYXJ5OiBuZXcgVEhSRUUuQ29sb3IoJyMwMGE4ZjMnKSxcbiAgICBzZWNvbmRhcnk6IG5ldyBUSFJFRS5Db2xvcignI2E1ZjNmYycpLFxuICAgIGxpZ2h0OiBuZXcgVEhSRUUuQ29sb3IoJyMzOGJkZjgnKSxcbiAgfSxcbiAgdGVtcGVzdDoge1xuICAgIGluZGV4OiAyLFxuICAgIHByaW1hcnk6IG5ldyBUSFJFRS5Db2xvcignIzkzMzNlYScpLFxuICAgIHNlY29uZGFyeTogbmV3IFRIUkVFLkNvbG9yKCcjMzhiZGY4JyksXG4gICAgbGlnaHQ6IG5ldyBUSFJFRS5Db2xvcignI2E4NTVmNycpLFxuICB9LFxuICB2ZXJkYW50OiB7XG4gICAgaW5kZXg6IDMsXG4gICAgcHJpbWFyeTogbmV3IFRIUkVFLkNvbG9yKCcjMTZhMzRhJyksXG4gICAgc2Vjb25kYXJ5OiBuZXcgVEhSRUUuQ29sb3IoJyNhM2U2MzUnKSxcbiAgICBsaWdodDogbmV3IFRIUkVFLkNvbG9yKCcjMjJjNTVlJyksXG4gIH0sXG4gIGFzdHJhbDoge1xuICAgIGluZGV4OiA0LFxuICAgIHByaW1hcnk6IG5ldyBUSFJFRS5Db2xvcignI2VhYjMwOCcpLFxuICAgIHNlY29uZGFyeTogbmV3IFRIUkVFLkNvbG9yKCcjYTg1NWY3JyksXG4gICAgbGlnaHQ6IG5ldyBUSFJFRS5Db2xvcignI2Y0Y2M2YycpLFxuICB9LFxufTtcblxuaW50ZXJmYWNlIEF1cmFQYXJ0aWNsZSB7XG4gIGFuZ2xlOiBudW1iZXI7XG4gIHJhZGl1czogbnVtYmVyO1xuICBoZWlnaHQ6IG51bWJlcjtcbiAgc3BlZWQ6IG51bWJlcjtcbiAgb3JiaXRTcGVlZDogbnVtYmVyO1xuICBwaGFzZTogbnVtYmVyO1xuICBsaWZlOiBudW1iZXI7XG4gIG1heExpZmU6IG51bWJlcjtcbiAgc2l6ZTogbnVtYmVyO1xuICBtaXg6IG51bWJlcjtcbiAgc2VlZDogbnVtYmVyO1xufVxuXG5jb25zdCBQQVJUSUNMRV9DT1VOVCA9IDU2O1xuXG5leHBvcnQgY2xhc3MgRWxlbWVudGFsQXVyYVN5c3RlbSB7XG4gIHB1YmxpYyByZWFkb25seSByb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG5cbiAgcHJpdmF0ZSBhY3RpdmVTY2hvb2w6IFNjaG9vbElkID0gJ2VtYmVyJztcbiAgcHJpdmF0ZSBzdXJnZVNjaG9vbDogU2Nob29sSWQgPSAnZW1iZXInO1xuICBwcml2YXRlIGNhc3RCb29zdCA9IDA7XG4gIHByaXZhdGUgdHJhbnNpdGlvblB1bHNlID0gMDtcbiAgcHJpdmF0ZSB0aW1lID0gMDtcblxuICAvLyBQZXJtYW5lbnQgc29mdCBwb2ludCBsaWdodCAoa2VwdCB2aXNpYmxlPXRydWUgc28gV2ViR0wyIGFjdGl2ZSBsaWdodCBjb3VudCBuZXZlciBjaGFuZ2VzKVxuICBwcml2YXRlIGF1cmFMaWdodDogVEhSRUUuUG9pbnRMaWdodDtcblxuICAvLyBHcm91bmQgZ2xvd2luZyBlbGVtZW50YWwgc2lnaWwgcmluZ1xuICBwcml2YXRlIGdyb3VuZFNpZ2lsOiBUSFJFRS5NZXNoO1xuICBwcml2YXRlIGdyb3VuZE1hdDogVEhSRUUuU2hhZGVyTWF0ZXJpYWw7XG5cbiAgLy8gU3dpcmxpbmcgdHJhbnNsdWNlbnQgZWxlbWVudGFsIGVuZXJneSB2ZWlsIGFyb3VuZCB0b3Jzb1xuICBwcml2YXRlIHZlaWxNZXNoOiBUSFJFRS5NZXNoO1xuICBwcml2YXRlIHZlaWxNYXQ6IFRIUkVFLlNoYWRlck1hdGVyaWFsO1xuXG4gIC8vIFByZS1hbGxvY2F0ZWQgR1BVIHBvaW50IHBhcnRpY2xlIGNsb3VkICh6ZXJvIHBlci1mcmFtZSBhbGxvY2F0aW9ucylcbiAgcHJpdmF0ZSBwb2ludHM6IFRIUkVFLlBvaW50cztcbiAgcHJpdmF0ZSBwb2ludHNHZW86IFRIUkVFLkJ1ZmZlckdlb21ldHJ5O1xuICBwcml2YXRlIHBvaW50c01hdDogVEhSRUUuU2hhZGVyTWF0ZXJpYWw7XG4gIHByaXZhdGUgcG9zaXRpb25zOiBGbG9hdDMyQXJyYXk7XG4gIHByaXZhdGUgc2l6ZXM6IEZsb2F0MzJBcnJheTtcbiAgcHJpdmF0ZSBhbHBoYXM6IEZsb2F0MzJBcnJheTtcbiAgcHJpdmF0ZSBtaXhlczogRmxvYXQzMkFycmF5O1xuICBwcml2YXRlIHBhcnRpY2xlczogQXVyYVBhcnRpY2xlW10gPSBbXTtcblxuICAvLyBSZXVzYWJsZSBzY3JhdGNoIGNvbG9ycyB0byBhdm9pZCBHQyBwcmVzc3VyZVxuICBwcml2YXRlIGN1clByaW1hcnkgPSBuZXcgVEhSRUUuQ29sb3IoJyNmZjQ4MTQnKTtcbiAgcHJpdmF0ZSBjdXJTZWNvbmRhcnkgPSBuZXcgVEhSRUUuQ29sb3IoJyNmZmJlMmUnKTtcbiAgcHJpdmF0ZSBjdXJMaWdodCA9IG5ldyBUSFJFRS5Db2xvcignI2ZmNmIyNCcpO1xuICBwcml2YXRlIHRhcmdldFByaW1hcnkgPSBuZXcgVEhSRUUuQ29sb3IoJyNmZjQ4MTQnKTtcbiAgcHJpdmF0ZSB0YXJnZXRTZWNvbmRhcnkgPSBuZXcgVEhSRUUuQ29sb3IoJyNmZmJlMmUnKTtcbiAgcHJpdmF0ZSB0YXJnZXRMaWdodCA9IG5ldyBUSFJFRS5Db2xvcignI2ZmNmIyNCcpO1xuXG4gIGNvbnN0cnVjdG9yKGluaXRpYWxTY2hvb2w6IFNjaG9vbElkID0gJ2VtYmVyJykge1xuICAgIHRoaXMucm9vdC5uYW1lID0gJ1dpemFyZEVsZW1lbnRhbEF1cmEnO1xuXG4gICAgLy8gMS4gU29mdCBlbGVtZW50YWwgUG9pbnRMaWdodCBpbGx1bWluYXRpbmcgdGhlIHdpemFyZCdzIHJvYmVzICYgbmVhcmJ5IGdyb3VuZFxuICAgIHRoaXMuYXVyYUxpZ2h0ID0gbmV3IFRIUkVFLlBvaW50TGlnaHQoMHhmZjZiMjQsIDEuNSwgNi44LCAyKTtcbiAgICB0aGlzLmF1cmFMaWdodC5wb3NpdGlvbi5zZXQoMCwgMS4xNSwgMCk7XG4gICAgdGhpcy5hdXJhTGlnaHQuY2FzdFNoYWRvdyA9IGZhbHNlO1xuICAgIHRoaXMucm9vdC5hZGQodGhpcy5hdXJhTGlnaHQpO1xuXG4gICAgLy8gMi4gR3JvdW5kIGdsb3dpbmcgYXJjYW5lIHNpZ2lsIHJpbmcgKGN1c3RvbSBzaGFkZXIgdGFpbG9yZWQgcGVyIHNjaG9vbClcbiAgICBjb25zdCBncm91bmRHZW8gPSBuZXcgVEhSRUUuUGxhbmVHZW9tZXRyeSgyLjg1LCAyLjg1KTtcbiAgICBncm91bmRHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgIHRoaXMuZ3JvdW5kTWF0ID0gbmV3IFRIUkVFLlNoYWRlck1hdGVyaWFsKHtcbiAgICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgICAgZGVwdGhXcml0ZTogZmFsc2UsXG4gICAgICBibGVuZGluZzogVEhSRUUuTm9ybWFsQmxlbmRpbmcsXG4gICAgICBwb2x5Z29uT2Zmc2V0OiB0cnVlLFxuICAgICAgcG9seWdvbk9mZnNldEZhY3RvcjogLTIsXG4gICAgICB1bmlmb3Jtczoge1xuICAgICAgICB1VGltZTogeyB2YWx1ZTogMCB9LFxuICAgICAgICB1UHJpbWFyeTogeyB2YWx1ZTogdGhpcy5jdXJQcmltYXJ5LmNsb25lKCkgfSxcbiAgICAgICAgdVNlY29uZGFyeTogeyB2YWx1ZTogdGhpcy5jdXJTZWNvbmRhcnkuY2xvbmUoKSB9LFxuICAgICAgICB1U2Nob29sOiB7IHZhbHVlOiAwIH0sXG4gICAgICAgIHVJbnRlbnNpdHk6IHsgdmFsdWU6IDEuMCB9LFxuICAgICAgICB1Q2FzdEJvb3N0OiB7IHZhbHVlOiAwLjAgfSxcbiAgICAgIH0sXG4gICAgICB2ZXJ0ZXhTaGFkZXI6IGBcbiAgICAgICAgdmFyeWluZyB2ZWMyIHZVdjtcbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIHZVdiA9IHV2O1xuICAgICAgICAgIGdsX1Bvc2l0aW9uID0gcHJvamVjdGlvbk1hdHJpeCAqIG1vZGVsVmlld01hdHJpeCAqIHZlYzQocG9zaXRpb24sIDEuMCk7XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgICBmcmFnbWVudFNoYWRlcjogYFxuICAgICAgICB1bmlmb3JtIGZsb2F0IHVUaW1lO1xuICAgICAgICB1bmlmb3JtIHZlYzMgdVByaW1hcnk7XG4gICAgICAgIHVuaWZvcm0gdmVjMyB1U2Vjb25kYXJ5O1xuICAgICAgICB1bmlmb3JtIGZsb2F0IHVTY2hvb2w7XG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdUludGVuc2l0eTtcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1Q2FzdEJvb3N0O1xuICAgICAgICB2YXJ5aW5nIHZlYzIgdlV2O1xuXG4gICAgICAgIGZsb2F0IHNxKGZsb2F0IHYpIHsgcmV0dXJuIHYgKiB2OyB9XG5cbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIHZlYzIgcCA9ICh2VXYgLSAwLjUpICogMi4wO1xuICAgICAgICAgIGZsb2F0IHIgPSBsZW5ndGgocCk7XG4gICAgICAgICAgaWYgKHIgPiAxLjApIGRpc2NhcmQ7XG5cbiAgICAgICAgICBmbG9hdCBhbmcgPSBhdGFuKHAueSwgcC54KTtcbiAgICAgICAgICBmbG9hdCBwdWxzZSA9IDAuODggKyAwLjEyICogc2luKHVUaW1lICogMy4yKTtcbiAgICAgICAgICBmbG9hdCBib29zdCA9IDEuMCArIHVDYXN0Qm9vc3QgKiAwLjk7XG5cbiAgICAgICAgICAvLyBCYXNlIHNvZnQgaW5uZXIgZmxvb3IgZ2xvd1xuICAgICAgICAgIGZsb2F0IHNvZnREaXNjID0gZXhwKC1yICogciAqIDMuNikgKiAwLjMyO1xuICAgICAgICAgIGZsb2F0IHJpbmdQYXR0ZXJuID0gMC4wO1xuICAgICAgICAgIGZsb2F0IGFjY2VudE1peCA9IDAuMjU7XG5cbiAgICAgICAgICBpZiAodVNjaG9vbCA8IDAuNSkge1xuICAgICAgICAgICAgLy8gMDogRU1CRVIgXHUyMDE0IEZsaWNrZXJpbmcgZmxhbWUgY29yb25hICYgcmlzaW5nIGhlYXQgdG9uZ3Vlc1xuICAgICAgICAgICAgZmxvYXQgd2F2ZSA9IDAuMDQ1ICogc2luKGFuZyAqIDcuMCAtIHVUaW1lICogNS4yKSArIDAuMDI4ICogY29zKGFuZyAqIDExLjAgKyB1VGltZSAqIDYuOCk7XG4gICAgICAgICAgICBmbG9hdCBtYWluUmluZyA9IGV4cCgtc3EoKHIgLSAoMC42NCArIHdhdmUpKSAqIDEzLjApKTtcbiAgICAgICAgICAgIGZsb2F0IGlubmVyUmluZyA9IGV4cCgtc3EoKHIgLSAoMC40MiAtIHdhdmUgKiAwLjYpKSAqIDE2LjApKSAqIDAuNjtcbiAgICAgICAgICAgIGZsb2F0IHRvbmd1ZXMgPSBzbW9vdGhzdGVwKDAuMzUsIDAuOTUsIHNpbihhbmcgKiA2LjAgKyB1VGltZSAqIDMuNCkgKiAwLjUgKyAwLjUpICogc21vb3Roc3RlcCgwLjk1LCAwLjQ1LCByKSAqIDAuMzg7XG4gICAgICAgICAgICByaW5nUGF0dGVybiA9IG1haW5SaW5nICsgaW5uZXJSaW5nICsgdG9uZ3VlcztcbiAgICAgICAgICAgIGFjY2VudE1peCA9IGNsYW1wKG1haW5SaW5nICogMC42NSArIDAuMTUsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9IGVsc2UgaWYgKHVTY2hvb2wgPCAxLjUpIHtcbiAgICAgICAgICAgIC8vIDE6IEZST1NUIFx1MjAxNCA2LXBvaW50ZWQgaGV4YWdvbmFsIHNub3dmbGFrZSBjcnlzdGFsIHJpbmdcbiAgICAgICAgICAgIGZsb2F0IHJvdCA9IGFuZyArIHVUaW1lICogMC40NTtcbiAgICAgICAgICAgIGZsb2F0IGhleCA9IGFicyhjb3Mocm90ICogMy4wKSk7XG4gICAgICAgICAgICBmbG9hdCBjcnlzdGFsUiA9IDAuNjIgKyAwLjA5ICogcG93KG1heChoZXgsIDFlLTQpLCAyLjUpO1xuICAgICAgICAgICAgZmxvYXQgbWFpblJpbmcgPSBleHAoLXNxKChyIC0gY3J5c3RhbFIpICogMTguMCkpO1xuICAgICAgICAgICAgZmxvYXQgaW5uZXJIZXggPSBleHAoLXNxKChyIC0gKDAuMzggKyAwLjA0ICogaGV4KSkgKiAyMC4wKSkgKiAwLjY1O1xuICAgICAgICAgICAgZmxvYXQgc3Bva2VzID0gcG93KG1heChhYnMoY29zKHJvdCAqIDMuMCkpLCAxZS00KSwgMTguMCkgKiBzbW9vdGhzdGVwKDAuMTgsIDAuMzYsIHIpICogc21vb3Roc3RlcCgwLjc4LCAwLjU4LCByKSAqIDAuODU7XG4gICAgICAgICAgICByaW5nUGF0dGVybiA9IG1haW5SaW5nICsgaW5uZXJIZXggKyBzcG9rZXM7XG4gICAgICAgICAgICBhY2NlbnRNaXggPSBjbGFtcChzcG9rZXMgKyBtYWluUmluZyAqIDAuNDUsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9IGVsc2UgaWYgKHVTY2hvb2wgPCAyLjUpIHtcbiAgICAgICAgICAgIC8vIDI6IFRFTVBFU1QgXHUyMDE0IEphZ2dlZCBoaWdoLWZyZXF1ZW5jeSBjcmFja2xpbmcgc3Rvcm0gYXJjc1xuICAgICAgICAgICAgZmxvYXQgaml0dGVyID0gc2luKGFuZyAqIDE0LjAgKyBmbG9vcih1VGltZSAqIDE2LjApICogMS43KSAqIDAuMDU1ICsgY29zKGFuZyAqIDIzLjAgLSB1VGltZSAqIDE0LjApICogMC4wMztcbiAgICAgICAgICAgIGZsb2F0IG1haW5SaW5nID0gZXhwKC1zcSgociAtICgwLjY0ICsgaml0dGVyKSkgKiAxOC4wKSk7XG4gICAgICAgICAgICBmbG9hdCBhcmMyID0gZXhwKC1zcSgociAtICgwLjQ4IC0gaml0dGVyICogMS4xNSkpICogMjIuMCkpICogKDAuNDUgKyAwLjU1ICogc3RlcCgwLjE1LCBzaW4odVRpbWUgKiAyMi4wICsgYW5nICogMy4wKSkpO1xuICAgICAgICAgICAgZmxvYXQgZmxhc2ggPSAwLjgyICsgMC4yNSAqIHNpbih1VGltZSAqIDI0LjApO1xuICAgICAgICAgICAgcmluZ1BhdHRlcm4gPSAobWFpblJpbmcgKyBhcmMyKSAqIGZsYXNoO1xuICAgICAgICAgICAgYWNjZW50TWl4ID0gY2xhbXAoYXJjMiAqIDAuOSArIDAuMTUsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9IGVsc2UgaWYgKHVTY2hvb2wgPCAzLjUpIHtcbiAgICAgICAgICAgIC8vIDM6IFZFUkRBTlQgXHUyMDE0IEZsb3dpbmcgNS1wZXRhbCBib3RhbmljYWwgc3dpcmwgJiBlbWVyYWxkIGRldyBoYWxvXG4gICAgICAgICAgICBmbG9hdCByb3QgPSBhbmcgLSB1VGltZSAqIDAuNjU7XG4gICAgICAgICAgICBmbG9hdCBwZXRhbCA9IDAuMDggKiBzaW4ocm90ICogNS4wKTtcbiAgICAgICAgICAgIGZsb2F0IG1haW5SaW5nID0gZXhwKC1zcSgociAtICgwLjYyICsgcGV0YWwpKSAqIDE0LjApKTtcbiAgICAgICAgICAgIGZsb2F0IHZpbmUgPSBleHAoLXNxKChyIC0gKDAuNDQgLSBwZXRhbCAqIDAuNykpICogMTYuMCkpICogMC42ODtcbiAgICAgICAgICAgIGZsb2F0IGRldyA9IHBvdyhtYXgoMC41ICsgMC41ICogc2luKHJvdCAqIDUuMCArIDEuNTcpLCAxZS00KSwgOC4wKSAqIGV4cCgtc3EoKHIgLSAwLjcyKSAqIDE0LjApKSAqIDAuODU7XG4gICAgICAgICAgICByaW5nUGF0dGVybiA9IG1haW5SaW5nICsgdmluZSArIGRldztcbiAgICAgICAgICAgIGFjY2VudE1peCA9IGNsYW1wKGRldyArIHZpbmUgKiAwLjQsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgLy8gNDogQVNUUkFMIFx1MjAxNCBDb3VudGVyLXJvdGF0aW5nIGNlbGVzdGlhbCBjb21wYXNzICYgOC1wb2ludGVkIHN0YXJsaWdodCByYXlzXG4gICAgICAgICAgICBmbG9hdCByb3RBID0gYW5nICsgdVRpbWUgKiAwLjc7XG4gICAgICAgICAgICBmbG9hdCByb3RCID0gYW5nIC0gdVRpbWUgKiAwLjk1O1xuICAgICAgICAgICAgZmxvYXQgb3V0ZXJSaW5nID0gZXhwKC1zcSgociAtIDAuNjgpICogMTkuMCkpO1xuICAgICAgICAgICAgZmxvYXQgaW5uZXJSaW5nID0gZXhwKC1zcSgociAtIDAuNDYpICogMjAuMCkpICogMC43NTtcbiAgICAgICAgICAgIGZsb2F0IHN0YXJSYXlzID0gcG93KG1heChhYnMoY29zKHJvdEEgKiA0LjApKSwgMWUtNCksIDE0LjApICogc21vb3Roc3RlcCgwLjE1LCAwLjQyLCByKSAqIHNtb290aHN0ZXAoMC44NCwgMC41NiwgcikgKiAwLjk7XG4gICAgICAgICAgICBmbG9hdCBydW5lcyA9IHNtb290aHN0ZXAoMC4zLCAwLjgsIHNpbihyb3RCICogMTIuMCkpICogZXhwKC1zcSgociAtIDAuNTcpICogMTYuMCkpICogMC43O1xuICAgICAgICAgICAgcmluZ1BhdHRlcm4gPSBvdXRlclJpbmcgKyBpbm5lclJpbmcgKyBzdGFyUmF5cyArIHJ1bmVzO1xuICAgICAgICAgICAgYWNjZW50TWl4ID0gY2xhbXAocnVuZXMgKiAwLjg1ICsgb3V0ZXJSaW5nICogMC4yNSwgMC4wLCAxLjApO1xuICAgICAgICAgIH1cblxuICAgICAgICAgIC8vIEV4cGFuZGluZyBzaG9ja3dhdmUgcmluZyBkdXJpbmcgc3BlbGwgY2FzdCBib29zdFxuICAgICAgICAgIGZsb2F0IGNhc3RXYXZlID0gdUNhc3RCb29zdCAqIGV4cCgtc3EoKHIgLSAoMS4wIC0gdUNhc3RCb29zdCAqIDAuODUpKSAqIDEyLjApKSAqIDAuOTU7XG5cbiAgICAgICAgICBmbG9hdCBlZGdlRmFkZSA9IHNtb290aHN0ZXAoMS4wLCAwLjc4LCByKTtcbiAgICAgICAgICBmbG9hdCBhbHBoYSA9IChzb2Z0RGlzYyArIHJpbmdQYXR0ZXJuICogMC43OCArIGNhc3RXYXZlKSAqIGVkZ2VGYWRlICogcHVsc2UgKiBib29zdCAqIHVJbnRlbnNpdHkgKiAwLjgyO1xuICAgICAgICAgIHZlYzMgY29sID0gbWl4KHVQcmltYXJ5LCB1U2Vjb25kYXJ5LCBhY2NlbnRNaXgpICogKDEuMjggKyB1Q2FzdEJvb3N0ICogMC41NSk7XG5cbiAgICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCwgY2xhbXAoYWxwaGEsIDAuMCwgMC45NSkpO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgIH0pO1xuICAgIHRoaXMuZ3JvdW5kU2lnaWwgPSBuZXcgVEhSRUUuTWVzaChncm91bmRHZW8sIHRoaXMuZ3JvdW5kTWF0KTtcbiAgICB0aGlzLmdyb3VuZFNpZ2lsLnBvc2l0aW9uLnkgPSAwLjA2NTtcbiAgICB0aGlzLmdyb3VuZFNpZ2lsLnJlbmRlck9yZGVyID0gMjtcbiAgICB0aGlzLmdyb3VuZFNpZ2lsLmZydXN0dW1DdWxsZWQgPSBmYWxzZTtcbiAgICB0aGlzLnJvb3QuYWRkKHRoaXMuZ3JvdW5kU2lnaWwpO1xuXG4gICAgLy8gMy4gU3dpcmxpbmcgdHJhbnNsdWNlbnQgZWxlbWVudGFsIGVuZXJneSB2ZWlsIGFyb3VuZCB0aGUgd2l6YXJkJ3MgdG9yc29cbiAgICBjb25zdCB2ZWlsR2VvID0gbmV3IFRIUkVFLkN5bGluZGVyR2VvbWV0cnkoMC44NCwgMS4wNiwgMS43NSwgMjgsIDEsIHRydWUpO1xuICAgIHRoaXMudmVpbE1hdCA9IG5ldyBUSFJFRS5TaGFkZXJNYXRlcmlhbCh7XG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgICAgc2lkZTogVEhSRUUuRG91YmxlU2lkZSxcbiAgICAgIGJsZW5kaW5nOiBUSFJFRS5Ob3JtYWxCbGVuZGluZyxcbiAgICAgIHVuaWZvcm1zOiB7XG4gICAgICAgIHVUaW1lOiB7IHZhbHVlOiAwIH0sXG4gICAgICAgIHVQcmltYXJ5OiB7IHZhbHVlOiB0aGlzLmN1clByaW1hcnkuY2xvbmUoKSB9LFxuICAgICAgICB1U2Vjb25kYXJ5OiB7IHZhbHVlOiB0aGlzLmN1clNlY29uZGFyeS5jbG9uZSgpIH0sXG4gICAgICAgIHVTY2hvb2w6IHsgdmFsdWU6IDAgfSxcbiAgICAgICAgdUludGVuc2l0eTogeyB2YWx1ZTogMS4wIH0sXG4gICAgICAgIHVDYXN0Qm9vc3Q6IHsgdmFsdWU6IDAuMCB9LFxuICAgICAgfSxcbiAgICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgICB2YXJ5aW5nIHZlYzIgdlV2O1xuICAgICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgICAgdlV2ID0gdXY7XG4gICAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogbW9kZWxWaWV3TWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgfVxuICAgICAgYCxcbiAgICAgIGZyYWdtZW50U2hhZGVyOiBgXG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdVRpbWU7XG4gICAgICAgIHVuaWZvcm0gdmVjMyB1UHJpbWFyeTtcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVTZWNvbmRhcnk7XG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdVNjaG9vbDtcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1SW50ZW5zaXR5O1xuICAgICAgICB1bmlmb3JtIGZsb2F0IHVDYXN0Qm9vc3Q7XG4gICAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG5cbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIGZsb2F0IHkgPSB2VXYueTtcbiAgICAgICAgICBmbG9hdCBhbmcgPSB2VXYueCAqIDYuMjgzMTg1MztcbiAgICAgICAgICBmbG9hdCB2ZXJ0aWNhbEZhZGUgPSBzbW9vdGhzdGVwKDAuMCwgMC4yMiwgeSkgKiBzbW9vdGhzdGVwKDEuMCwgMC4zNSwgeSk7XG5cbiAgICAgICAgICBmbG9hdCByaWJib24gPSAwLjA7XG4gICAgICAgICAgaWYgKHVTY2hvb2wgPCAwLjUpIHtcbiAgICAgICAgICAgIC8vIEVtYmVyOiByaXNpbmcgZmxpY2tlcmluZyBmbGFtZSBiYW5kc1xuICAgICAgICAgICAgZmxvYXQgczEgPSBzaW4oYW5nICogMy4wIC0geSAqIDUuMCAtIHVUaW1lICogNC41KTtcbiAgICAgICAgICAgIGZsb2F0IHMyID0gc2luKGFuZyAqIDUuMCArIHkgKiA0LjAgLSB1VGltZSAqIDYuMik7XG4gICAgICAgICAgICByaWJib24gPSBzbW9vdGhzdGVwKDAuMiwgMC45NSwgKHMxICogMC42ICsgczIgKiAwLjQpICogMC41ICsgMC41KTtcbiAgICAgICAgICB9IGVsc2UgaWYgKHVTY2hvb2wgPCAxLjUpIHtcbiAgICAgICAgICAgIC8vIEZyb3N0OiBzbG93IGRlc2NlbmRpbmcgaWN5IG1pc3QgY3VydGFpbnNcbiAgICAgICAgICAgIGZsb2F0IHMxID0gc2luKGFuZyAqIDQuMCArIHkgKiA0LjUgKyB1VGltZSAqIDEuOCk7XG4gICAgICAgICAgICBmbG9hdCBzMiA9IGNvcyhhbmcgKiA2LjAgLSB5ICogMy4wICsgdVRpbWUgKiAxLjIpO1xuICAgICAgICAgICAgcmliYm9uID0gc21vb3Roc3RlcCgwLjI1LCAwLjkyLCAoczEgKiAwLjU1ICsgczIgKiAwLjQ1KSAqIDAuNSArIDAuNSk7XG4gICAgICAgICAgfSBlbHNlIGlmICh1U2Nob29sIDwgMi41KSB7XG4gICAgICAgICAgICAvLyBUZW1wZXN0OiBzaGFycCBjcmFja2xpbmcgZGlhZ29uYWwgbGlnaHRuaW5nIGJhbmRzXG4gICAgICAgICAgICBmbG9hdCBzMSA9IGFicyhzaW4oYW5nICogNC4wIC0geSAqIDguMCArIHVUaW1lICogOS41KSk7XG4gICAgICAgICAgICBmbG9hdCBib2x0ID0gcG93KG1heCgxLjAgLSBzMSwgMWUtNCksIDUuMCk7XG4gICAgICAgICAgICBmbG9hdCBzdHJvYmUgPSAwLjY1ICsgMC4zNSAqIHNpbih1VGltZSAqIDIwLjAgKyBhbmcgKiAyLjApO1xuICAgICAgICAgICAgcmliYm9uID0gYm9sdCAqIHN0cm9iZSAqIDEuMzU7XG4gICAgICAgICAgfSBlbHNlIGlmICh1U2Nob29sIDwgMy41KSB7XG4gICAgICAgICAgICAvLyBWZXJkYW50OiBncmFjZWZ1bCBpbnRlcnR3aW5pbmcgdXB3YXJkIHZpbmVzL3dpc3BzXG4gICAgICAgICAgICBmbG9hdCBzMSA9IHNpbihhbmcgKiAyLjAgLSB5ICogNi4wIC0gdVRpbWUgKiAyLjQpO1xuICAgICAgICAgICAgZmxvYXQgczIgPSBzaW4oYW5nICogMy4wICsgeSAqIDUuMCAtIHVUaW1lICogMS45KTtcbiAgICAgICAgICAgIHJpYmJvbiA9IHNtb290aHN0ZXAoMC4zLCAwLjk1LCAoczEgKiAwLjU1ICsgczIgKiAwLjQ1KSAqIDAuNSArIDAuNSk7XG4gICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgIC8vIEFzdHJhbDogZHVhbCBjb3VudGVyLXNwaXJhbGluZyBzdGFybGlnaHQgcmliYm9uc1xuICAgICAgICAgICAgZmxvYXQgczEgPSBwb3cobWF4KDAuNSArIDAuNSAqIHNpbihhbmcgKiAyLjAgLSB5ICogNy4wIC0gdVRpbWUgKiAyLjgpLCAxZS00KSwgMy4wKTtcbiAgICAgICAgICAgIGZsb2F0IHMyID0gcG93KG1heCgwLjUgKyAwLjUgKiBzaW4oYW5nICogMy4wICsgeSAqIDYuMCArIHVUaW1lICogMi4yKSwgMWUtNCksIDMuMCk7XG4gICAgICAgICAgICByaWJib24gPSAoczEgKyBzMikgKiAwLjcyO1xuICAgICAgICAgIH1cblxuICAgICAgICAgIGZsb2F0IGJhc2VPcCA9IDAuMTYgKyB1Q2FzdEJvb3N0ICogMC4zODtcbiAgICAgICAgICBmbG9hdCBhbHBoYSA9IHJpYmJvbiAqIHZlcnRpY2FsRmFkZSAqIGJhc2VPcCAqIHVJbnRlbnNpdHk7XG4gICAgICAgICAgdmVjMyBjb2wgPSBtaXgodVByaW1hcnksIHVTZWNvbmRhcnksIGNsYW1wKHkgKiAwLjcgKyB1Q2FzdEJvb3N0ICogMC4yNSwgMC4wLCAxLjApKSAqICgxLjIyICsgdUNhc3RCb29zdCAqIDAuNjUpO1xuICAgICAgICAgIGdsX0ZyYWdDb2xvciA9IHZlYzQoY29sLCBjbGFtcChhbHBoYSwgMC4wLCAwLjc1KSk7XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgfSk7XG4gICAgdGhpcy52ZWlsTWVzaCA9IG5ldyBUSFJFRS5NZXNoKHZlaWxHZW8sIHRoaXMudmVpbE1hdCk7XG4gICAgdGhpcy52ZWlsTWVzaC5wb3NpdGlvbi55ID0gMC45MjtcbiAgICB0aGlzLnZlaWxNZXNoLnJlbmRlck9yZGVyID0gMztcbiAgICB0aGlzLnZlaWxNZXNoLmZydXN0dW1DdWxsZWQgPSBmYWxzZTtcbiAgICB0aGlzLnJvb3QuYWRkKHRoaXMudmVpbE1lc2gpO1xuXG4gICAgLy8gNC4gUHJlLWFsbG9jYXRlZCBHUFUgUGFydGljbGUgQ2xvdWQgKDU2IGVsZW1lbnRhbCBtb3RlcylcbiAgICB0aGlzLnBvc2l0aW9ucyA9IG5ldyBGbG9hdDMyQXJyYXkoUEFSVElDTEVfQ09VTlQgKiAzKTtcbiAgICB0aGlzLnNpemVzID0gbmV3IEZsb2F0MzJBcnJheShQQVJUSUNMRV9DT1VOVCk7XG4gICAgdGhpcy5hbHBoYXMgPSBuZXcgRmxvYXQzMkFycmF5KFBBUlRJQ0xFX0NPVU5UKTtcbiAgICB0aGlzLm1peGVzID0gbmV3IEZsb2F0MzJBcnJheShQQVJUSUNMRV9DT1VOVCk7XG5cbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IFBBUlRJQ0xFX0NPVU5UOyBpKyspIHtcbiAgICAgIHRoaXMucGFydGljbGVzLnB1c2godGhpcy5jcmVhdGVJbml0aWFsUGFydGljbGUoaSkpO1xuICAgIH1cblxuICAgIHRoaXMucG9pbnRzR2VvID0gbmV3IFRIUkVFLkJ1ZmZlckdlb21ldHJ5KCk7XG4gICAgdGhpcy5wb2ludHNHZW8uc2V0QXR0cmlidXRlKCdwb3NpdGlvbicsIG5ldyBUSFJFRS5CdWZmZXJBdHRyaWJ1dGUodGhpcy5wb3NpdGlvbnMsIDMpKTtcbiAgICB0aGlzLnBvaW50c0dlby5zZXRBdHRyaWJ1dGUoJ2FTaXplJywgbmV3IFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZSh0aGlzLnNpemVzLCAxKSk7XG4gICAgdGhpcy5wb2ludHNHZW8uc2V0QXR0cmlidXRlKCdhQWxwaGEnLCBuZXcgVEhSRUUuQnVmZmVyQXR0cmlidXRlKHRoaXMuYWxwaGFzLCAxKSk7XG4gICAgdGhpcy5wb2ludHNHZW8uc2V0QXR0cmlidXRlKCdhTWl4JywgbmV3IFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZSh0aGlzLm1peGVzLCAxKSk7XG5cbiAgICB0aGlzLnBvaW50c01hdCA9IG5ldyBUSFJFRS5TaGFkZXJNYXRlcmlhbCh7XG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgICAgYmxlbmRpbmc6IFRIUkVFLk5vcm1hbEJsZW5kaW5nLFxuICAgICAgdW5pZm9ybXM6IHtcbiAgICAgICAgdVByaW1hcnk6IHsgdmFsdWU6IHRoaXMuY3VyUHJpbWFyeS5jbG9uZSgpIH0sXG4gICAgICAgIHVTZWNvbmRhcnk6IHsgdmFsdWU6IHRoaXMuY3VyU2Vjb25kYXJ5LmNsb25lKCkgfSxcbiAgICAgICAgdVNjaG9vbDogeyB2YWx1ZTogMCB9LFxuICAgICAgICB1UGl4ZWxSYXRpbzogeyB2YWx1ZTogTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMS41KSB9LFxuICAgICAgfSxcbiAgICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgICBhdHRyaWJ1dGUgZmxvYXQgYVNpemU7XG4gICAgICAgIGF0dHJpYnV0ZSBmbG9hdCBhQWxwaGE7XG4gICAgICAgIGF0dHJpYnV0ZSBmbG9hdCBhTWl4O1xuICAgICAgICB1bmlmb3JtIGZsb2F0IHVQaXhlbFJhdGlvO1xuICAgICAgICB2YXJ5aW5nIGZsb2F0IHZBbHBoYTtcbiAgICAgICAgdmFyeWluZyBmbG9hdCB2TWl4O1xuICAgICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgICAgdkFscGhhID0gYUFscGhhO1xuICAgICAgICAgIHZNaXggPSBhTWl4O1xuICAgICAgICAgIHZlYzQgbXZQb3MgPSBtb2RlbFZpZXdNYXRyaXggKiB2ZWM0KHBvc2l0aW9uLCAxLjApO1xuICAgICAgICAgIGdsX1BvaW50U2l6ZSA9IGNsYW1wKGFTaXplICogdVBpeGVsUmF0aW8gKiAoMTk1LjAgLyBtYXgoLW12UG9zLnosIDEuMikpLCAzLjAsIDQ0LjApO1xuICAgICAgICAgIGdsX1Bvc2l0aW9uID0gcHJvamVjdGlvbk1hdHJpeCAqIG12UG9zO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVQcmltYXJ5O1xuICAgICAgICB1bmlmb3JtIHZlYzMgdVNlY29uZGFyeTtcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1U2Nob29sO1xuICAgICAgICB2YXJ5aW5nIGZsb2F0IHZBbHBoYTtcbiAgICAgICAgdmFyeWluZyBmbG9hdCB2TWl4O1xuXG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICB2ZWMyIHAgPSAoZ2xfUG9pbnRDb29yZCAtIDAuNSkgKiAyLjA7XG4gICAgICAgICAgZmxvYXQgZCA9IGxlbmd0aChwKTtcbiAgICAgICAgICBpZiAoZCA+IDEuMCkgZGlzY2FyZDtcblxuICAgICAgICAgIGZsb2F0IHNoYXBlID0gMC4wO1xuICAgICAgICAgIGlmICh1U2Nob29sID4gMC41ICYmIHVTY2hvb2wgPCAxLjUpIHtcbiAgICAgICAgICAgIC8vIEZyb3N0OiBjcmlzcCBkaWFtb25kL3Nub3dmbGFrZSBnbGludFxuICAgICAgICAgICAgZmxvYXQgZGlhbW9uZCA9IGFicyhwLngpICsgYWJzKHAueSk7XG4gICAgICAgICAgICBmbG9hdCBjb3JlID0gc21vb3Roc3RlcCgwLjc1LCAwLjAsIGRpYW1vbmQpO1xuICAgICAgICAgICAgZmxvYXQgaGFsbyA9IGV4cCgtZCAqIGQgKiA0LjApICogMC43O1xuICAgICAgICAgICAgc2hhcGUgPSBtYXgoY29yZSwgaGFsbyk7XG4gICAgICAgICAgfSBlbHNlIGlmICh1U2Nob29sID4gMS41ICYmIHVTY2hvb2wgPCAyLjUpIHtcbiAgICAgICAgICAgIC8vIFRlbXBlc3Q6IHNoYXJwIGVsZWN0cmljIHNwYXJrIGNyb3NzICsgaG90IGNvcmVcbiAgICAgICAgICAgIGZsb2F0IGNyb3NzR2xvdyA9IGV4cCgtYWJzKHAueCkgKiA3LjUpICogZXhwKC1hYnMocC55KSAqIDIuMikgKyBleHAoLWFicyhwLnkpICogNy41KSAqIGV4cCgtYWJzKHAueCkgKiAyLjIpO1xuICAgICAgICAgICAgc2hhcGUgPSBjbGFtcChleHAoLWQgKiBkICogNS44KSArIGNyb3NzR2xvdyAqIDAuNSwgMC4wLCAxLjApO1xuICAgICAgICAgIH0gZWxzZSBpZiAodVNjaG9vbCA+IDMuNSkge1xuICAgICAgICAgICAgLy8gQXN0cmFsOiA0LXBvaW50IHR3aW5rbGluZyBzdGFyIG1vdGVcbiAgICAgICAgICAgIGZsb2F0IHN0YXIgPSBleHAoLWFicyhwLngpICogNi41KSAqIGV4cCgtYWJzKHAueSkgKiAxLjkpICsgZXhwKC1hYnMocC55KSAqIDYuNSkgKiBleHAoLWFicyhwLngpICogMS45KTtcbiAgICAgICAgICAgIHNoYXBlID0gY2xhbXAoZXhwKC1kICogZCAqIDUuMCkgKyBzdGFyICogMC42LCAwLjAsIDEuMCk7XG4gICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgIC8vIEVtYmVyICYgVmVyZGFudDogbHVtaW5vdXMgc29mdCBvcmIgd2l0aCBicmlnaHQgY2VudGVyXG4gICAgICAgICAgICBzaGFwZSA9IGV4cCgtZCAqIGQgKiAzLjYpO1xuICAgICAgICAgIH1cblxuICAgICAgICAgIHZlYzMgY29sID0gbWl4KHVQcmltYXJ5LCB1U2Vjb25kYXJ5LCB2TWl4KTtcbiAgICAgICAgICBjb2wgPSBtaXgoY29sLCB2ZWMzKDEuMCksIHNtb290aHN0ZXAoMC4zNiwgMC4wLCBkKSAqIDAuMzIpO1xuICAgICAgICAgIGZsb2F0IGFscGhhID0gc2hhcGUgKiB2QWxwaGE7XG4gICAgICAgICAgaWYgKGFscGhhIDwgMC4wMSkgZGlzY2FyZDtcbiAgICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCAqIDEuNDIsIGFscGhhKTtcbiAgICAgICAgfVxuICAgICAgYCxcbiAgICB9KTtcblxuICAgIHRoaXMucG9pbnRzID0gbmV3IFRIUkVFLlBvaW50cyh0aGlzLnBvaW50c0dlbywgdGhpcy5wb2ludHNNYXQpO1xuICAgIHRoaXMucG9pbnRzLnJlbmRlck9yZGVyID0gNDtcbiAgICB0aGlzLnBvaW50cy5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG4gICAgdGhpcy5yb290LmFkZCh0aGlzLnBvaW50cyk7XG5cbiAgICB0aGlzLnNldFNjaG9vbChpbml0aWFsU2Nob29sLCBmYWxzZSk7XG4gICAgdGhpcy51cGRhdGUoMC4wMTYsICd0aXRsZScsIDAsIDApO1xuICB9XG5cbiAgcHJpdmF0ZSBjcmVhdGVJbml0aWFsUGFydGljbGUoaW5kZXg6IG51bWJlcik6IEF1cmFQYXJ0aWNsZSB7XG4gICAgY29uc3QgZnJhYyA9IGluZGV4IC8gUEFSVElDTEVfQ09VTlQ7XG4gICAgY29uc3QgbWF4TGlmZSA9IDEuMiArIE1hdGgucmFuZG9tKCkgKiAxLjQ7XG4gICAgcmV0dXJuIHtcbiAgICAgIGFuZ2xlOiBmcmFjICogTWF0aC5QSSAqIDIgKyBNYXRoLnJhbmRvbSgpICogMC41LFxuICAgICAgcmFkaXVzOiAwLjQ1ICsgTWF0aC5yYW5kb20oKSAqIDAuNzIsXG4gICAgICBoZWlnaHQ6IE1hdGgucmFuZG9tKCkgKiAyLjIsXG4gICAgICBzcGVlZDogMC43NSArIE1hdGgucmFuZG9tKCkgKiAwLjksXG4gICAgICBvcmJpdFNwZWVkOiAoMC43ICsgTWF0aC5yYW5kb20oKSAqIDEuMSkgKiAoaW5kZXggJSAyID09PSAwID8gMSA6IC0xKSxcbiAgICAgIHBoYXNlOiBNYXRoLnJhbmRvbSgpICogTWF0aC5QSSAqIDIsXG4gICAgICBsaWZlOiBNYXRoLnJhbmRvbSgpICogbWF4TGlmZSxcbiAgICAgIG1heExpZmUsXG4gICAgICBzaXplOiAwLjY1ICsgTWF0aC5yYW5kb20oKSAqIDAuNjUsXG4gICAgICBtaXg6IE1hdGgucmFuZG9tKCksXG4gICAgICBzZWVkOiBNYXRoLnJhbmRvbSgpICogMTAwLFxuICAgIH07XG4gIH1cblxuICBwcml2YXRlIHJlc3Bhd25QYXJ0aWNsZShwOiBBdXJhUGFydGljbGUpOiB2b2lkIHtcbiAgICBwLmxpZmUgPSAwO1xuICAgIHAubWF4TGlmZSA9IDEuMSArIE1hdGgucmFuZG9tKCkgKiAxLjM1O1xuICAgIHAuYW5nbGUgPSBNYXRoLnJhbmRvbSgpICogTWF0aC5QSSAqIDI7XG4gICAgcC5waGFzZSA9IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMjtcbiAgICBwLm1peCA9IE1hdGgucmFuZG9tKCk7XG4gICAgcC5zaXplID0gMC42ICsgTWF0aC5yYW5kb20oKSAqIDAuNztcblxuICAgIGlmICh0aGlzLmFjdGl2ZVNjaG9vbCA9PT0gJ2VtYmVyJykge1xuICAgICAgcC5yYWRpdXMgPSAwLjM1ICsgTWF0aC5yYW5kb20oKSAqIDAuNjg7XG4gICAgICBwLmhlaWdodCA9IDAuMDggKyBNYXRoLnJhbmRvbSgpICogMC4zNTtcbiAgICAgIHAuc3BlZWQgPSAxLjE1ICsgTWF0aC5yYW5kb20oKSAqIDEuMDU7XG4gICAgICBwLm9yYml0U3BlZWQgPSAoMC40NSArIE1hdGgucmFuZG9tKCkgKiAwLjgpICogKE1hdGgucmFuZG9tKCkgPCAwLjUgPyAxIDogLTEpO1xuICAgIH0gZWxzZSBpZiAodGhpcy5hY3RpdmVTY2hvb2wgPT09ICdmcm9zdCcpIHtcbiAgICAgIHAucmFkaXVzID0gMC40OCArIE1hdGgucmFuZG9tKCkgKiAwLjg1O1xuICAgICAgcC5oZWlnaHQgPSAxLjY1ICsgTWF0aC5yYW5kb20oKSAqIDAuOTU7XG4gICAgICBwLnNwZWVkID0gMC40MiArIE1hdGgucmFuZG9tKCkgKiAwLjQ1O1xuICAgICAgcC5vcmJpdFNwZWVkID0gMC41NSArIE1hdGgucmFuZG9tKCkgKiAwLjU1O1xuICAgIH0gZWxzZSBpZiAodGhpcy5hY3RpdmVTY2hvb2wgPT09ICd0ZW1wZXN0Jykge1xuICAgICAgcC5yYWRpdXMgPSAwLjQyICsgTWF0aC5yYW5kb20oKSAqIDAuNzg7XG4gICAgICBwLmhlaWdodCA9IDAuMzUgKyBNYXRoLnJhbmRvbSgpICogMS43NTtcbiAgICAgIHAuc3BlZWQgPSAxLjQgKyBNYXRoLnJhbmRvbSgpICogMS41O1xuICAgICAgcC5vcmJpdFNwZWVkID0gKDIuMiArIE1hdGgucmFuZG9tKCkgKiAyLjQpICogKE1hdGgucmFuZG9tKCkgPCAwLjUgPyAxIDogLTEpO1xuICAgICAgcC5tYXhMaWZlID0gMC41NSArIE1hdGgucmFuZG9tKCkgKiAwLjY1O1xuICAgIH0gZWxzZSBpZiAodGhpcy5hY3RpdmVTY2hvb2wgPT09ICd2ZXJkYW50Jykge1xuICAgICAgcC5yYWRpdXMgPSAwLjQ4ICsgTWF0aC5yYW5kb20oKSAqIDAuNzI7XG4gICAgICBwLmhlaWdodCA9IDAuMTUgKyBNYXRoLnJhbmRvbSgpICogMC41NTtcbiAgICAgIHAuc3BlZWQgPSAwLjYyICsgTWF0aC5yYW5kb20oKSAqIDAuNTU7XG4gICAgICBwLm9yYml0U3BlZWQgPSAwLjk1ICsgTWF0aC5yYW5kb20oKSAqIDAuODU7XG4gICAgfSBlbHNlIHtcbiAgICAgIC8vIEFzdHJhbDogZHVhbCBjZWxlc3RpYWwgcmluZ3NcbiAgICAgIHAucmFkaXVzID0gMC42NSArIE1hdGgucmFuZG9tKCkgKiAwLjU1O1xuICAgICAgcC5oZWlnaHQgPSAwLjg1ICsgTWF0aC5yYW5kb20oKSAqIDAuODU7XG4gICAgICBwLnNwZWVkID0gMC41ICsgTWF0aC5yYW5kb20oKSAqIDAuNTtcbiAgICAgIHAub3JiaXRTcGVlZCA9ICgxLjEgKyBNYXRoLnJhbmRvbSgpICogMC45KSAqIChNYXRoLnJhbmRvbSgpIDwgMC41ID8gMSA6IC0xKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgc2V0U2Nob29sKHNjaG9vbDogU2Nob29sSWQsIHRyaWdnZXJQdWxzZSA9IGZhbHNlKTogdm9pZCB7XG4gICAgY29uc3QgY2hhbmdlZCA9IHRoaXMuYWN0aXZlU2Nob29sICE9PSBzY2hvb2w7XG4gICAgdGhpcy5hY3RpdmVTY2hvb2wgPSBzY2hvb2w7XG4gICAgdGhpcy5zdXJnZVNjaG9vbCA9IHNjaG9vbDtcbiAgICBjb25zdCBwYWwgPSBBVVJBX1BBTEVUVEVTW3NjaG9vbF07XG4gICAgdGhpcy50YXJnZXRQcmltYXJ5LmNvcHkocGFsLnByaW1hcnkpO1xuICAgIHRoaXMudGFyZ2V0U2Vjb25kYXJ5LmNvcHkocGFsLnNlY29uZGFyeSk7XG4gICAgdGhpcy50YXJnZXRMaWdodC5jb3B5KHBhbC5saWdodCk7XG5cbiAgICBpZiAoIXRyaWdnZXJQdWxzZSkge1xuICAgICAgdGhpcy5jdXJQcmltYXJ5LmNvcHkocGFsLnByaW1hcnkpO1xuICAgICAgdGhpcy5jdXJTZWNvbmRhcnkuY29weShwYWwuc2Vjb25kYXJ5KTtcbiAgICAgIHRoaXMuY3VyTGlnaHQuY29weShwYWwubGlnaHQpO1xuICAgIH0gZWxzZSBpZiAoY2hhbmdlZCB8fCB0cmlnZ2VyUHVsc2UpIHtcbiAgICAgIHRoaXMudHJhbnNpdGlvblB1bHNlID0gMC42NTtcbiAgICAgIC8vIFNjYXR0ZXIgcGFydGljbGVzIGltbWVkaWF0ZWx5IGludG8gdGhlIG5ldyBzY2hvb2wncyBzaWduYXR1cmUgbGF5b3V0XG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRoaXMucGFydGljbGVzLmxlbmd0aDsgaSsrKSB7XG4gICAgICAgIHRoaXMucmVzcGF3blBhcnRpY2xlKHRoaXMucGFydGljbGVzW2ldKTtcbiAgICAgICAgdGhpcy5wYXJ0aWNsZXNbaV0ubGlmZSA9IE1hdGgucmFuZG9tKCkgKiB0aGlzLnBhcnRpY2xlc1tpXS5tYXhMaWZlICogMC43NTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwdWJsaWMgdHJpZ2dlckNhc3RTdXJnZShjYXN0U2Nob29sOiBTY2hvb2xJZCwgaW50ZW5zaXR5ID0gMS4wKTogdm9pZCB7XG4gICAgdGhpcy5zdXJnZVNjaG9vbCA9IGNhc3RTY2hvb2w7XG4gICAgdGhpcy5jYXN0Qm9vc3QgPSBNYXRoLm1heCh0aGlzLmNhc3RCb29zdCwgTWF0aC5taW4oMS4yNSwgaW50ZW5zaXR5KSk7XG4gIH1cblxuICBwdWJsaWMgZ2V0U2Nob29sKCk6IFNjaG9vbElkIHtcbiAgICByZXR1cm4gdGhpcy5hY3RpdmVTY2hvb2w7XG4gIH1cblxuICBwdWJsaWMgdXBkYXRlKFxuICAgIGR0OiBudW1iZXIsXG4gICAgbW9kZTogJ3RpdGxlJyB8ICdwbGF5aW5nJyB8ICdiYXR0bGUnIHwgJ2dhbWVvdmVyJyxcbiAgICByaWRlckhlaWdodE9mZnNldCA9IDAsXG4gICAgbW92ZVNwZWVkID0gMFxuICApOiB2b2lkIHtcbiAgICB0aGlzLnRpbWUgKz0gZHQ7XG5cbiAgICBpZiAodGhpcy5jYXN0Qm9vc3QgPiAwKSB7XG4gICAgICB0aGlzLmNhc3RCb29zdCA9IE1hdGgubWF4KDAsIHRoaXMuY2FzdEJvb3N0IC0gZHQgKiAxLjE1KTtcbiAgICB9XG4gICAgaWYgKHRoaXMudHJhbnNpdGlvblB1bHNlID4gMCkge1xuICAgICAgdGhpcy50cmFuc2l0aW9uUHVsc2UgPSBNYXRoLm1heCgwLCB0aGlzLnRyYW5zaXRpb25QdWxzZSAtIGR0ICogMS40NSk7XG4gICAgfVxuXG4gICAgY29uc3QgdG90YWxCb29zdCA9IE1hdGgubWluKDEuMzUsIHRoaXMuY2FzdEJvb3N0ICsgdGhpcy50cmFuc2l0aW9uUHVsc2UpO1xuICAgIGNvbnN0IGFjdGl2ZVBhbCA9IEFVUkFfUEFMRVRURVNbdGhpcy5hY3RpdmVTY2hvb2xdO1xuICAgIGNvbnN0IHN1cmdlUGFsID0gQVVSQV9QQUxFVFRFU1t0aGlzLnN1cmdlU2Nob29sXTtcblxuICAgIC8vIEJsZW5kIHNtb290aGx5IHRvd2FyZCBhY3RpdmUgc2Nob29sLCBvciBmbGFzaCBjYXN0IHNwZWxsJ3Mgc2Nob29sIGR1cmluZyBjYXN0IHN1cmdlXG4gICAgY29uc3Qgc3VyZ2VNaXggPSB0aGlzLmNhc3RCb29zdCA+IDAuMDUgPyBNYXRoLm1pbigxLCB0aGlzLmNhc3RCb29zdCAqIDEuMSkgOiAwO1xuICAgIHRoaXMudGFyZ2V0UHJpbWFyeS5jb3B5KGFjdGl2ZVBhbC5wcmltYXJ5KS5sZXJwKHN1cmdlUGFsLnByaW1hcnksIHN1cmdlTWl4KTtcbiAgICB0aGlzLnRhcmdldFNlY29uZGFyeS5jb3B5KGFjdGl2ZVBhbC5zZWNvbmRhcnkpLmxlcnAoc3VyZ2VQYWwuc2Vjb25kYXJ5LCBzdXJnZU1peCk7XG4gICAgdGhpcy50YXJnZXRMaWdodC5jb3B5KGFjdGl2ZVBhbC5saWdodCkubGVycChzdXJnZVBhbC5saWdodCwgc3VyZ2VNaXgpO1xuXG4gICAgY29uc3QgY29sb3JMZXJwID0gTWF0aC5taW4oMSwgZHQgKiAxMCk7XG4gICAgdGhpcy5jdXJQcmltYXJ5LmxlcnAodGhpcy50YXJnZXRQcmltYXJ5LCBjb2xvckxlcnApO1xuICAgIHRoaXMuY3VyU2Vjb25kYXJ5LmxlcnAodGhpcy50YXJnZXRTZWNvbmRhcnksIGNvbG9yTGVycCk7XG4gICAgdGhpcy5jdXJMaWdodC5sZXJwKHRoaXMudGFyZ2V0TGlnaHQsIGNvbG9yTGVycCk7XG5cbiAgICBjb25zdCBtb2RlTXVsdCA9IG1vZGUgPT09ICdiYXR0bGUnID8gMS4yIDogbW9kZSA9PT0gJ3RpdGxlJyA/IDEuMTQgOiAxLjA7XG4gICAgY29uc3Qgc2Nob29sSWR4ID0gc3VyZ2VNaXggPiAwLjQ1ID8gc3VyZ2VQYWwuaW5kZXggOiBhY3RpdmVQYWwuaW5kZXg7XG5cbiAgICAvLyBVcGRhdGUgUG9pbnRMaWdodFxuICAgIGNvbnN0IGZsaWNrZXIgPVxuICAgICAgdGhpcy5hY3RpdmVTY2hvb2wgPT09ICd0ZW1wZXN0J1xuICAgICAgICA/IDAuODUgKyAwLjM1ICogTWF0aC5zaW4odGhpcy50aW1lICogMjQpXG4gICAgICAgIDogdGhpcy5hY3RpdmVTY2hvb2wgPT09ICdlbWJlcidcbiAgICAgICAgICA/IDAuOTIgKyAwLjE2ICogTWF0aC5zaW4odGhpcy50aW1lICogOS41KVxuICAgICAgICAgIDogMC45NSArIDAuMSAqIE1hdGguc2luKHRoaXMudGltZSAqIDMuMik7XG4gICAgdGhpcy5hdXJhTGlnaHQuY29sb3IuY29weSh0aGlzLmN1ckxpZ2h0KTtcbiAgICB0aGlzLmF1cmFMaWdodC5pbnRlbnNpdHkgPSAoMS40NSAqIG1vZGVNdWx0ICsgdG90YWxCb29zdCAqIDIuNSkgKiBmbGlja2VyO1xuICAgIHRoaXMuYXVyYUxpZ2h0LnBvc2l0aW9uLnkgPSAxLjE1ICsgcmlkZXJIZWlnaHRPZmZzZXQ7XG5cbiAgICAvLyBVcGRhdGUgR3JvdW5kIFNpZ2lsIChzdGF5cyBncm91bmRlZCBvbiB5PTAuMDY1KVxuICAgIHRoaXMuZ3JvdW5kU2lnaWwucG9zaXRpb24ueSA9IDAuMDY1O1xuICAgIGNvbnN0IHJpbmdTY2FsZSA9IDEuMCArIHRvdGFsQm9vc3QgKiAwLjI0ICsgKHJpZGVySGVpZ2h0T2Zmc2V0ID4gMC4xID8gMC4xNiA6IDApO1xuICAgIHRoaXMuZ3JvdW5kU2lnaWwuc2NhbGUuc2V0U2NhbGFyKHJpbmdTY2FsZSk7XG4gICAgdGhpcy5ncm91bmRNYXQudW5pZm9ybXMudVRpbWUudmFsdWUgPSB0aGlzLnRpbWU7XG4gICAgdGhpcy5ncm91bmRNYXQudW5pZm9ybXMudVByaW1hcnkudmFsdWUuY29weSh0aGlzLmN1clByaW1hcnkpO1xuICAgIHRoaXMuZ3JvdW5kTWF0LnVuaWZvcm1zLnVTZWNvbmRhcnkudmFsdWUuY29weSh0aGlzLmN1clNlY29uZGFyeSk7XG4gICAgdGhpcy5ncm91bmRNYXQudW5pZm9ybXMudVNjaG9vbC52YWx1ZSA9IHNjaG9vbElkeDtcbiAgICB0aGlzLmdyb3VuZE1hdC51bmlmb3Jtcy51SW50ZW5zaXR5LnZhbHVlID0gbW9kZU11bHQ7XG4gICAgdGhpcy5ncm91bmRNYXQudW5pZm9ybXMudUNhc3RCb29zdC52YWx1ZSA9IHRvdGFsQm9vc3Q7XG5cbiAgICAvLyBVcGRhdGUgRW5lcmd5IFZlaWwgKGZvbGxvd3Mgd2l6YXJkIHRvcnNvIGhlaWdodClcbiAgICB0aGlzLnZlaWxNZXNoLnBvc2l0aW9uLnkgPSAwLjkyICsgcmlkZXJIZWlnaHRPZmZzZXQ7XG4gICAgY29uc3QgdmVpbFNjYWxlID0gMS4wICsgdG90YWxCb29zdCAqIDAuMTg7XG4gICAgdGhpcy52ZWlsTWVzaC5zY2FsZS5zZXQodmVpbFNjYWxlLCAxLjAgKyB0b3RhbEJvb3N0ICogMC4xMiwgdmVpbFNjYWxlKTtcbiAgICB0aGlzLnZlaWxNYXQudW5pZm9ybXMudVRpbWUudmFsdWUgPSB0aGlzLnRpbWU7XG4gICAgdGhpcy52ZWlsTWF0LnVuaWZvcm1zLnVQcmltYXJ5LnZhbHVlLmNvcHkodGhpcy5jdXJQcmltYXJ5KTtcbiAgICB0aGlzLnZlaWxNYXQudW5pZm9ybXMudVNlY29uZGFyeS52YWx1ZS5jb3B5KHRoaXMuY3VyU2Vjb25kYXJ5KTtcbiAgICB0aGlzLnZlaWxNYXQudW5pZm9ybXMudVNjaG9vbC52YWx1ZSA9IHNjaG9vbElkeDtcbiAgICB0aGlzLnZlaWxNYXQudW5pZm9ybXMudUludGVuc2l0eS52YWx1ZSA9IG1vZGVNdWx0O1xuICAgIHRoaXMudmVpbE1hdC51bmlmb3Jtcy51Q2FzdEJvb3N0LnZhbHVlID0gdG90YWxCb29zdDtcblxuICAgIC8vIFVwZGF0ZSBFbGVtZW50YWwgUGFydGljbGVzXG4gICAgdGhpcy5wb2ludHNNYXQudW5pZm9ybXMudVByaW1hcnkudmFsdWUuY29weSh0aGlzLmN1clByaW1hcnkpO1xuICAgIHRoaXMucG9pbnRzTWF0LnVuaWZvcm1zLnVTZWNvbmRhcnkudmFsdWUuY29weSh0aGlzLmN1clNlY29uZGFyeSk7XG4gICAgdGhpcy5wb2ludHNNYXQudW5pZm9ybXMudVNjaG9vbC52YWx1ZSA9IHNjaG9vbElkeDtcblxuICAgIGNvbnN0IHNwZWVkQm9vc3QgPSAxLjAgKyB0b3RhbEJvb3N0ICogMS42NSArIE1hdGgubWluKDAuNDUsIG1vdmVTcGVlZCAqIDAuMDQpO1xuICAgIGNvbnN0IHZpc3VhbFNjaG9vbCA9IHN1cmdlTWl4ID4gMC40NSA/IHRoaXMuc3VyZ2VTY2hvb2wgOiB0aGlzLmFjdGl2ZVNjaG9vbDtcblxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgUEFSVElDTEVfQ09VTlQ7IGkrKykge1xuICAgICAgY29uc3QgcCA9IHRoaXMucGFydGljbGVzW2ldO1xuICAgICAgcC5saWZlICs9IGR0ICogKDEuMCArIHRvdGFsQm9vc3QgKiAwLjYpO1xuICAgICAgaWYgKHAubGlmZSA+PSBwLm1heExpZmUpIHtcbiAgICAgICAgdGhpcy5yZXNwYXduUGFydGljbGUocCk7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHROb3JtID0gcC5saWZlIC8gcC5tYXhMaWZlO1xuICAgICAgY29uc3QgZW52ID0gTWF0aC5zaW4odE5vcm0gKiBNYXRoLlBJKTsgLy8gU21vb3RoIGZhZGUtaW4gYW5kIGZhZGUtb3V0XG4gICAgICBsZXQgeCA9IDA7XG4gICAgICBsZXQgeSA9IDA7XG4gICAgICBsZXQgeiA9IDA7XG4gICAgICBsZXQgYWxwaGEgPSBlbnYgKiAoMC43MiArIHRvdGFsQm9vc3QgKiAwLjI4KTtcbiAgICAgIGxldCBzaXplID0gcC5zaXplICogKDAuOCArIHRvdGFsQm9vc3QgKiAwLjQ1KTtcbiAgICAgIGxldCBtaXhWYWwgPSBwLm1peDtcblxuICAgICAgaWYgKHZpc3VhbFNjaG9vbCA9PT0gJ2VtYmVyJykge1xuICAgICAgICAvLyBXYXJtIHJpc2luZyBlbWJlcnMgd2l0aCBidW95YW50IHRoZXJtYWwgZmxpY2tlclxuICAgICAgICBwLmhlaWdodCArPSBwLnNwZWVkICogc3BlZWRCb29zdCAqIGR0O1xuICAgICAgICBwLmFuZ2xlICs9IHAub3JiaXRTcGVlZCAqIGR0O1xuICAgICAgICBjb25zdCByID0gcC5yYWRpdXMgKiAoMS4wIC0gdE5vcm0gKiAwLjIyKSArIE1hdGguc2luKHRoaXMudGltZSAqIDcuNSArIHAucGhhc2UpICogMC4wOTtcbiAgICAgICAgeCA9IE1hdGguY29zKHAuYW5nbGUpICogcjtcbiAgICAgICAgeiA9IE1hdGguc2luKHAuYW5nbGUpICogcjtcbiAgICAgICAgeSA9IHAuaGVpZ2h0ICsgcmlkZXJIZWlnaHRPZmZzZXQ7XG4gICAgICAgIHNpemUgKj0gMS4xNSAtIHROb3JtICogMC41NTtcbiAgICAgICAgbWl4VmFsID0gTWF0aC5tYXgoMCwgMS4wIC0gdE5vcm0gKiAxLjE1KTsgLy8gQnJpZ2h0IGdvbGQtd2hpdGUgYXQgYmFzZSAtPiBkZWVwIG9yYW5nZSBoaWdoZXIgdXBcbiAgICAgIH0gZWxzZSBpZiAodmlzdWFsU2Nob29sID09PSAnZnJvc3QnKSB7XG4gICAgICAgIC8vIENvb2wgZHJpZnRpbmcgZnJvc3QgbW90ZXMgJiBpY3kgY3J5c3RhbHMgZ2VudGx5IHN3aXJsaW5nIGRvd253YXJkXG4gICAgICAgIHAuaGVpZ2h0IC09IHAuc3BlZWQgKiAoMC43NSArIHRvdGFsQm9vc3QgKiAwLjYpICogZHQ7XG4gICAgICAgIHAuYW5nbGUgKz0gcC5vcmJpdFNwZWVkICogZHQ7XG4gICAgICAgIGNvbnN0IGRyaWZ0ID0gTWF0aC5zaW4odGhpcy50aW1lICogMi4yICsgcC5waGFzZSkgKiAwLjE2O1xuICAgICAgICBjb25zdCByID0gcC5yYWRpdXMgKyBkcmlmdDtcbiAgICAgICAgeCA9IE1hdGguY29zKHAuYW5nbGUpICogcjtcbiAgICAgICAgeiA9IE1hdGguc2luKHAuYW5nbGUpICogcjtcbiAgICAgICAgeSA9IE1hdGgubWF4KDAuMDgsIHAuaGVpZ2h0KSArIHJpZGVySGVpZ2h0T2Zmc2V0O1xuICAgICAgICBjb25zdCB0d2lua2xlID0gMC42NSArIDAuMzUgKiBNYXRoLnNpbih0aGlzLnRpbWUgKiA2LjUgKyBwLnNlZWQpO1xuICAgICAgICBhbHBoYSAqPSB0d2lua2xlO1xuICAgICAgICBtaXhWYWwgPSAwLjM1ICsgMC42NSAqIHR3aW5rbGU7XG4gICAgICB9IGVsc2UgaWYgKHZpc3VhbFNjaG9vbCA9PT0gJ3RlbXBlc3QnKSB7XG4gICAgICAgIC8vIENyYWNrbGluZyBlbGVjdHJpYyBzcGFya3Mgd2l0aCBmYXN0IGVycmF0aWMgb3JiaXRhbCB6aXBzICYgbWljcm8tanVtcHNcbiAgICAgICAgcC5hbmdsZSArPSBwLm9yYml0U3BlZWQgKiBzcGVlZEJvb3N0ICogZHQ7XG4gICAgICAgIGNvbnN0IHNuYXAgPSBNYXRoLmZsb29yKHRoaXMudGltZSAqIDE4ICsgcC5zZWVkKTtcbiAgICAgICAgY29uc3Qgaml0dGVyWCA9IE1hdGguc2luKHNuYXAgKiAxMi45ODk4KSAqIDAuMTY7XG4gICAgICAgIGNvbnN0IGppdHRlclkgPSBNYXRoLmNvcyhzbmFwICogNzguMjMzKSAqIDAuMTY7XG4gICAgICAgIGNvbnN0IGppdHRlclogPSBNYXRoLnNpbihzbmFwICogMzkuNDI1KSAqIDAuMTY7XG4gICAgICAgIGNvbnN0IHIgPSBwLnJhZGl1cyAqICgwLjkgKyB0b3RhbEJvb3N0ICogMC4yOCk7XG4gICAgICAgIHggPSBNYXRoLmNvcyhwLmFuZ2xlKSAqIHIgKyBqaXR0ZXJYO1xuICAgICAgICB6ID0gTWF0aC5zaW4ocC5hbmdsZSkgKiByICsgaml0dGVyWjtcbiAgICAgICAgeSA9IHAuaGVpZ2h0ICsgTWF0aC5zaW4odGhpcy50aW1lICogOSArIHAucGhhc2UpICogMC4yICsgaml0dGVyWSArIHJpZGVySGVpZ2h0T2Zmc2V0O1xuICAgICAgICBjb25zdCBzdHJvYmUgPSBNYXRoLnNpbih0aGlzLnRpbWUgKiAyOCArIHAuc2VlZCkgPiAtMC4yNSA/IDEuMCA6IDAuMjI7XG4gICAgICAgIGFscGhhICo9IHN0cm9iZTtcbiAgICAgICAgc2l6ZSAqPSAwLjg1ICsgMC40NSAqIHN0cm9iZTtcbiAgICAgICAgbWl4VmFsID0gc3Ryb2JlID4gMC41ID8gMC44NSA6IDAuMTU7XG4gICAgICB9IGVsc2UgaWYgKHZpc3VhbFNjaG9vbCA9PT0gJ3ZlcmRhbnQnKSB7XG4gICAgICAgIC8vIFZlcmRhbnQgZmxvYXRpbmcgd2lzcHMgZHJpZnRpbmcgaW4gZ3JhY2VmdWwgaGVsaWNhbC9maWd1cmUtOCBvcmJpdHNcbiAgICAgICAgcC5oZWlnaHQgKz0gcC5zcGVlZCAqIHNwZWVkQm9vc3QgKiAwLjY4ICogZHQ7XG4gICAgICAgIHAuYW5nbGUgKz0gcC5vcmJpdFNwZWVkICogZHQ7XG4gICAgICAgIGNvbnN0IHN3YXkgPSBNYXRoLnNpbih0aGlzLnRpbWUgKiAzLjEgKyBwLnBoYXNlKSAqIDAuMjI7XG4gICAgICAgIGNvbnN0IHIgPSBwLnJhZGl1cyArIHN3YXk7XG4gICAgICAgIHggPSBNYXRoLmNvcyhwLmFuZ2xlKSAqIHI7XG4gICAgICAgIHogPSBNYXRoLnNpbihwLmFuZ2xlKSAqIHI7XG4gICAgICAgIHkgPSBwLmhlaWdodCArIE1hdGguY29zKHRoaXMudGltZSAqIDIuNSArIHAucGhhc2UpICogMC4xNCArIHJpZGVySGVpZ2h0T2Zmc2V0O1xuICAgICAgICBjb25zdCBwdWxzZSA9IDAuNzIgKyAwLjI4ICogTWF0aC5zaW4odGhpcy50aW1lICogNC41ICsgcC5zZWVkKTtcbiAgICAgICAgYWxwaGEgKj0gcHVsc2U7XG4gICAgICAgIHNpemUgKj0gMC45ICsgMC4zICogcHVsc2U7XG4gICAgICAgIG1peFZhbCA9IDAuMjUgKyAwLjc1ICogKDAuNSArIDAuNSAqIE1hdGguc2luKHRoaXMudGltZSAqIDMuMiArIHAucGhhc2UpKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIC8vIEFzdHJhbDogZHVhbCBjb3VudGVyLW9yYml0aW5nIHRpbHRlZCBjb25zdGVsbGF0aW9uIHJpbmdzIG9mIHN0YXJsaWdodCBtb3Rlc1xuICAgICAgICBwLmFuZ2xlICs9IHAub3JiaXRTcGVlZCAqIHNwZWVkQm9vc3QgKiBkdDtcbiAgICAgICAgY29uc3QgdGlsdCA9IGkgJSAyID09PSAwID8gMC40OCA6IC0wLjQ4O1xuICAgICAgICBjb25zdCByID0gcC5yYWRpdXMgKiAoMS4wICsgdG90YWxCb29zdCAqIDAuMjIpO1xuICAgICAgICBjb25zdCBjeCA9IE1hdGguY29zKHAuYW5nbGUpICogcjtcbiAgICAgICAgY29uc3QgY3ogPSBNYXRoLnNpbihwLmFuZ2xlKSAqIHI7XG4gICAgICAgIHggPSBjeDtcbiAgICAgICAgeiA9IGN6O1xuICAgICAgICB5ID0gcC5oZWlnaHQgKyBjeCAqIHRpbHQgKyBNYXRoLnNpbih0aGlzLnRpbWUgKiAyLjAgKyBwLnBoYXNlKSAqIDAuMTIgKyByaWRlckhlaWdodE9mZnNldDtcbiAgICAgICAgY29uc3QgdHdpbmtsZSA9IDAuNTUgKyAwLjQ1ICogTWF0aC5zaW4odGhpcy50aW1lICogOC4wICsgcC5zZWVkKTtcbiAgICAgICAgYWxwaGEgKj0gdHdpbmtsZTtcbiAgICAgICAgc2l6ZSAqPSAwLjg1ICsgMC41ICogdHdpbmtsZTtcbiAgICAgICAgbWl4VmFsID0gaSAlIDMgPT09IDAgPyAwLjg1IDogMC4yO1xuICAgICAgfVxuXG4gICAgICBjb25zdCBpZHgzID0gaSAqIDM7XG4gICAgICB0aGlzLnBvc2l0aW9uc1tpZHgzXSA9IHg7XG4gICAgICB0aGlzLnBvc2l0aW9uc1tpZHgzICsgMV0gPSB5O1xuICAgICAgdGhpcy5wb3NpdGlvbnNbaWR4MyArIDJdID0gejtcbiAgICAgIHRoaXMuc2l6ZXNbaV0gPSBzaXplO1xuICAgICAgdGhpcy5hbHBoYXNbaV0gPSBNYXRoLm1pbigxLCBhbHBoYSAqIG1vZGVNdWx0KTtcbiAgICAgIHRoaXMubWl4ZXNbaV0gPSBtaXhWYWw7XG4gICAgfVxuXG4gICAgKHRoaXMucG9pbnRzR2VvLmF0dHJpYnV0ZXMucG9zaXRpb24gYXMgVEhSRUUuQnVmZmVyQXR0cmlidXRlKS5uZWVkc1VwZGF0ZSA9IHRydWU7XG4gICAgKHRoaXMucG9pbnRzR2VvLmF0dHJpYnV0ZXMuYVNpemUgYXMgVEhSRUUuQnVmZmVyQXR0cmlidXRlKS5uZWVkc1VwZGF0ZSA9IHRydWU7XG4gICAgKHRoaXMucG9pbnRzR2VvLmF0dHJpYnV0ZXMuYUFscGhhIGFzIFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZSkubmVlZHNVcGRhdGUgPSB0cnVlO1xuICAgICh0aGlzLnBvaW50c0dlby5hdHRyaWJ1dGVzLmFNaXggYXMgVEhSRUUuQnVmZmVyQXR0cmlidXRlKS5uZWVkc1VwZGF0ZSA9IHRydWU7XG4gIH1cblxuICBwdWJsaWMgZGlzcG9zZSgpOiB2b2lkIHtcbiAgICB0aGlzLmdyb3VuZFNpZ2lsLmdlb21ldHJ5LmRpc3Bvc2UoKTtcbiAgICB0aGlzLmdyb3VuZE1hdC5kaXNwb3NlKCk7XG4gICAgdGhpcy52ZWlsTWVzaC5nZW9tZXRyeS5kaXNwb3NlKCk7XG4gICAgdGhpcy52ZWlsTWF0LmRpc3Bvc2UoKTtcbiAgICB0aGlzLnBvaW50c0dlby5kaXNwb3NlKCk7XG4gICAgdGhpcy5wb2ludHNNYXQuZGlzcG9zZSgpO1xuICB9XG59XG4iLCAiaW1wb3J0IHtcbiAgQmF0dGxlQ29tYmF0YW50LFxuICBCYXR0bGVTdGF0ZSxcbiAgUGxheWVyUHJvZ3Jlc3Npb24sXG4gIFNjaG9vbElkLFxuICBTcGVsbENhcmREZWYsXG4gIFdpemFyZEN1c3RvbWl6YXRpb24sXG59IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHtcbiAgQ0FSRF9NQVAsXG4gIGNvbXB1dGVQbGF5ZXJTdGF0cyxcbiAgY29tcHV0ZVdvcmxkQ29tcGxldGlvbixcbiAgRU5FTVlfVEVNUExBVEVTLFxuICBHRUFSX01BUCxcbiAgUEVUX1NOQUNLX01BUCxcbiAgUVVFU1RfREVGUyxcbiAgU0NIT09MX0lORk8sXG4gIFNQRUxMX0NBUkRTLFxufSBmcm9tICcuL2RhdGEnO1xuXG5leHBvcnQgaW50ZXJmYWNlIEJhdHRsZUNhbGxiYWNrcyB7XG4gIG9uUGxheVNmeDogKGtleTogc3RyaW5nKSA9PiB2b2lkO1xuICBvbkNhc3RWZng6IChcbiAgICBjYXN0ZXI6ICdwbGF5ZXInIHwgJ2VuZW15JyxcbiAgICBjYXJkOiBTcGVsbENhcmREZWYsXG4gICAgaGl0QW1vdW50OiBudW1iZXIsXG4gICAgbWlzc2VkOiBib29sZWFuLFxuICAgIHRhcmdldEluZGV4PzogbnVtYmVyLFxuICAgIGlzQ3JpdD86IGJvb2xlYW5cbiAgKSA9PiB2b2lkO1xuICBvblN0YXRlQ2hhbmdlOiAoKSA9PiB2b2lkO1xuICBvbkJhdHRsZUZpbmlzaGVkOiAodmljdG9yeTogYm9vbGVhbiwgc3VtbWFyeUxpbmVzOiBzdHJpbmdbXSkgPT4gdm9pZDtcbn1cblxuZXhwb3J0IGNsYXNzIEJhdHRsZUVuZ2luZSB7XG4gIHB1YmxpYyBzdGF0ZTogQmF0dGxlU3RhdGUgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBjYjogQmF0dGxlQ2FsbGJhY2tzO1xuICBwcml2YXRlIGFjdGlvblRpbWVyID0gMDtcbiAgcHJpdmF0ZSBwZW5kaW5nQWN0aW9uOiAoKCkgPT4gdm9pZCkgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBlbmVteVR1cm5RdWV1ZTogbnVtYmVyW10gPSBbXTtcblxuICBjb25zdHJ1Y3RvcihjYjogQmF0dGxlQ2FsbGJhY2tzKSB7XG4gICAgdGhpcy5jYiA9IGNiO1xuICB9XG5cbiAgcHVibGljIHN0YXJ0QmF0dGxlKFxuICAgIGN1c3RvbWl6YXRpb246IFdpemFyZEN1c3RvbWl6YXRpb24sXG4gICAgcHJvZzogUGxheWVyUHJvZ3Jlc3Npb24sXG4gICAgZW5lbXlUZW1wbGF0ZUlkOiBzdHJpbmcsXG4gICAgZW5lbXlJbnN0YW5jZUlkOiBzdHJpbmdcbiAgKTogQmF0dGxlU3RhdGUge1xuICAgIGNvbnN0IHRlbXBsYXRlID0gRU5FTVlfVEVNUExBVEVTW2VuZW15VGVtcGxhdGVJZF0gfHwgRU5FTVlfVEVNUExBVEVTLmNvdXJ0eWFyZF9nb2xlbTtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyhwcm9nKTtcbiAgICBjb25zdCBzdGFydEhwID0gTWF0aC5tYXgoTWF0aC5taW4ocHJvZy5ocCwgc3RhdHMubWF4SHApLCBNYXRoLnJvdW5kKHN0YXRzLm1heEhwICogMC4zNSkpO1xuXG4gICAgY29uc3QgcGxheWVyOiBCYXR0bGVDb21iYXRhbnQgPSB7XG4gICAgICBpZDogJ3BsYXllcicsXG4gICAgICBuYW1lOiBjdXN0b21pemF0aW9uLm5hbWUgfHwgJ1NwZWxsd2VhdmVyJyxcbiAgICAgIHNjaG9vbDogY3VzdG9taXphdGlvbi5zY2hvb2wsXG4gICAgICBocDogc3RhcnRIcCxcbiAgICAgIG1heEhwOiBzdGF0cy5tYXhIcCxcbiAgICAgIHBpcHM6IFt0aGlzLnJvbGxQaXAoc3RhdHMucG93ZXJQaXBDaGFuY2UpLCB0aGlzLnJvbGxQaXAoc3RhdHMucG93ZXJQaXBDaGFuY2UpXSxcbiAgICAgIGJsYWRlczogW10sXG4gICAgICB3YXJkczogW10sXG4gICAgICB0cmFwczogW10sXG4gICAgICBzcGVsbFBvd2VyUGN0OiBzdGF0cy5zcGVsbFBvd2VyUGN0LFxuICAgICAgcG93ZXJQaXBDaGFuY2U6IHN0YXRzLnBvd2VyUGlwQ2hhbmNlLFxuICAgICAgZGVmZW5zZVBjdDogc3RhdHMuZGVmZW5zZVBjdCxcbiAgICAgIGNyaXRDaGFuY2VQY3Q6IHN0YXRzLmNyaXRDaGFuY2VQY3QsXG4gICAgfTtcblxuICAgIGNvbnN0IGVuZW1pZXM6IEJhdHRsZUNvbWJhdGFudFtdID0gW107XG4gICAgbGV0IHNjYWxpbmdUaWVyOiBudW1iZXIgfCB1bmRlZmluZWQ7XG5cbiAgICBpZiAodGVtcGxhdGUuaXNTY2FsaW5nQm9zcykge1xuICAgICAgY29uc3QgY29tcCA9IGNvbXB1dGVXb3JsZENvbXBsZXRpb24ocHJvZyk7XG4gICAgICBzY2FsaW5nVGllciA9IGNvbXAudGllcjtcbiAgICAgIGNvbnN0IGJvc3NQaXBDaGFuY2UgPSBNYXRoLm1pbig5MCwgNDIgKyBjb21wLnRpZXIgKiA4KTtcbiAgICAgIGNvbnN0IHN0YXJ0UGlwcyA9IFt0aGlzLnJvbGxQaXAoYm9zc1BpcENoYW5jZSksIHRoaXMucm9sbFBpcChib3NzUGlwQ2hhbmNlKV07XG4gICAgICBpZiAoY29tcC50aWVyID49IDMpIHN0YXJ0UGlwcy5wdXNoKHRoaXMucm9sbFBpcChib3NzUGlwQ2hhbmNlKSk7XG4gICAgICBlbmVtaWVzLnB1c2goe1xuICAgICAgICBpZDogJ2VuZW15XzAnLFxuICAgICAgICB0ZW1wbGF0ZUlkOiB0ZW1wbGF0ZS5pZCxcbiAgICAgICAgbmFtZTogYCR7dGVtcGxhdGUubmFtZX0gKEx2LiR7Y29tcC5zY2FsZWRCb3NzTGV2ZWx9KWAsXG4gICAgICAgIHNjaG9vbDogdGVtcGxhdGUuc2Nob29sLFxuICAgICAgICBocDogY29tcC5zY2FsZWRCb3NzSHAsXG4gICAgICAgIG1heEhwOiBjb21wLnNjYWxlZEJvc3NIcCxcbiAgICAgICAgcGlwczogc3RhcnRQaXBzLFxuICAgICAgICBibGFkZXM6IFtdLFxuICAgICAgICB3YXJkczogW10sXG4gICAgICAgIHRyYXBzOiBbXSxcbiAgICAgICAgc3BlbGxQb3dlclBjdDogY29tcC5zY2FsZWRCb3NzU3BlbGxQb3dlcixcbiAgICAgICAgcG93ZXJQaXBDaGFuY2U6IGJvc3NQaXBDaGFuY2UsXG4gICAgICAgIGRlZmVuc2VQY3Q6IGNvbXAuc2NhbGVkQm9zc0RlZmVuc2UsXG4gICAgICAgIGNyaXRDaGFuY2VQY3Q6IE1hdGgubWluKDMwLCAxMiArIGNvbXAudGllciAqIDMpLFxuICAgICAgICBkZWNrSWRzOiBjb21wLnNjYWxlZEJvc3NEZWNrLFxuICAgICAgfSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIGNvbnN0IGVuZW15UGlwQ2hhbmNlID0gTWF0aC5taW4oXG4gICAgICAgIDkwLFxuICAgICAgICAzMiArIHRlbXBsYXRlLmxldmVsICogNyArICh0ZW1wbGF0ZS5pc0ZpbmFsQm9zcyA/IDE4IDogdGVtcGxhdGUuaXNCb3NzID8gMTIgOiAwKVxuICAgICAgKTtcbiAgICAgIGNvbnN0IGVuZW15U3RhcnRQaXBzID0gdGVtcGxhdGUuaXNGaW5hbEJvc3NcbiAgICAgICAgPyBbdGhpcy5yb2xsUGlwKDc1KSwgdGhpcy5yb2xsUGlwKDcwKSwgdGhpcy5yb2xsUGlwKDYwKV1cbiAgICAgICAgOiB0ZW1wbGF0ZS5pc0Jvc3NcbiAgICAgICAgICA/IFt0aGlzLnJvbGxQaXAoNjUpLCB0aGlzLnJvbGxQaXAoNTUpXVxuICAgICAgICAgIDogW3RoaXMucm9sbFBpcCg0MCksIHRoaXMucm9sbFBpcCgyNSldO1xuXG4gICAgICBlbmVtaWVzLnB1c2goe1xuICAgICAgICBpZDogJ2VuZW15XzAnLFxuICAgICAgICB0ZW1wbGF0ZUlkOiB0ZW1wbGF0ZS5pZCxcbiAgICAgICAgbmFtZTogdGVtcGxhdGUubmFtZSxcbiAgICAgICAgc2Nob29sOiB0ZW1wbGF0ZS5zY2hvb2wsXG4gICAgICAgIGhwOiB0ZW1wbGF0ZS5tYXhIcCxcbiAgICAgICAgbWF4SHA6IHRlbXBsYXRlLm1heEhwLFxuICAgICAgICBwaXBzOiBlbmVteVN0YXJ0UGlwcyxcbiAgICAgICAgYmxhZGVzOiBbXSxcbiAgICAgICAgd2FyZHM6IFtdLFxuICAgICAgICB0cmFwczogW10sXG4gICAgICAgIHNwZWxsUG93ZXJQY3Q6XG4gICAgICAgICAgMTAgKyAodGVtcGxhdGUubGV2ZWwgLSAxKSAqIDExICsgKHRlbXBsYXRlLmlzRmluYWxCb3NzID8gMjIgOiB0ZW1wbGF0ZS5pc0Jvc3MgPyAxNCA6IDApLFxuICAgICAgICBwb3dlclBpcENoYW5jZTogZW5lbXlQaXBDaGFuY2UsXG4gICAgICAgIGRlZmVuc2VQY3Q6IHRlbXBsYXRlLmlzRmluYWxCb3NzID8gMjYgOiB0ZW1wbGF0ZS5pc0Jvc3MgPyAxOCA6IE1hdGgubWluKDE4LCB0ZW1wbGF0ZS5sZXZlbCAqIDIpLFxuICAgICAgICBjcml0Q2hhbmNlUGN0OiB0ZW1wbGF0ZS5pc0ZpbmFsQm9zcyA/IDI0IDogdGVtcGxhdGUuaXNCb3NzID8gMTYgOiBNYXRoLm1pbigxNCwgNSArIHRlbXBsYXRlLmxldmVsKSxcbiAgICAgICAgZGVja0lkczogdGVtcGxhdGUuZGVja0lkcyxcbiAgICAgIH0pO1xuXG4gICAgICAvLyBTcGF3biBhY2NvbXBhbnlpbmcgbWluaW9ucyBmb3IgbXVsdGktZW5lbXkgYm9zcyBlbmNvdW50ZXJzXG4gICAgICBpZiAodGVtcGxhdGUubWluaW9ucyAmJiB0ZW1wbGF0ZS5taW5pb25zLmxlbmd0aCA+IDApIHtcbiAgICAgICAgdGVtcGxhdGUubWluaW9ucy5mb3JFYWNoKChtaW5pb25JZCwgaWR4KSA9PiB7XG4gICAgICAgICAgY29uc3QgbVRwbCA9IEVORU1ZX1RFTVBMQVRFU1ttaW5pb25JZF07XG4gICAgICAgICAgaWYgKCFtVHBsKSByZXR1cm47XG4gICAgICAgICAgZW5lbWllcy5wdXNoKHtcbiAgICAgICAgICAgIGlkOiBgZW5lbXlfJHtpZHggKyAxfWAsXG4gICAgICAgICAgICB0ZW1wbGF0ZUlkOiBtVHBsLmlkLFxuICAgICAgICAgICAgbmFtZTogbVRwbC5uYW1lLFxuICAgICAgICAgICAgc2Nob29sOiBtVHBsLnNjaG9vbCxcbiAgICAgICAgICAgIGhwOiBtVHBsLm1heEhwLFxuICAgICAgICAgICAgbWF4SHA6IG1UcGwubWF4SHAsXG4gICAgICAgICAgICBwaXBzOiBbdGhpcy5yb2xsUGlwKDUwKSwgdGhpcy5yb2xsUGlwKDQwKV0sXG4gICAgICAgICAgICBibGFkZXM6IFtdLFxuICAgICAgICAgICAgd2FyZHM6IFtdLFxuICAgICAgICAgICAgdHJhcHM6IFtdLFxuICAgICAgICAgICAgc3BlbGxQb3dlclBjdDogOCArIChtVHBsLmxldmVsIC0gMSkgKiA5LFxuICAgICAgICAgICAgcG93ZXJQaXBDaGFuY2U6IE1hdGgubWluKDgwLCAzMCArIG1UcGwubGV2ZWwgKiA2KSxcbiAgICAgICAgICAgIGRlZmVuc2VQY3Q6IDEyLFxuICAgICAgICAgICAgY3JpdENoYW5jZVBjdDogMTIsXG4gICAgICAgICAgICBpc01pbmlvbjogdHJ1ZSxcbiAgICAgICAgICAgIGRlY2tJZHM6IG1UcGwuZGVja0lkcyxcbiAgICAgICAgICB9KTtcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgY29uc3QgZGVjayA9IFsuLi5wcm9nLmRlY2tDYXJkSWRzXTtcbiAgICB0aGlzLnNodWZmbGUoZGVjayk7XG5cbiAgICBjb25zdCBpbnRyb0xvZyA9XG4gICAgICBlbmVtaWVzLmxlbmd0aCA+IDFcbiAgICAgICAgPyBgJHtlbmVtaWVzWzBdLm5hbWV9IGFuZCAke2VuZW1pZXMubGVuZ3RoIC0gMX0gZWxlbWVudGFsIG1pbmlvbnMgc3Vycm91bmQgeW91ISBTZWxlY3QgYSB0YXJnZXQgJiBjYXN0IWBcbiAgICAgICAgOiBgJHtlbmVtaWVzWzBdLm5hbWV9IGNoYWxsZW5nZXMgeW91ISBDaG9vc2UgYSBzcGVsbCBjYXJkLmA7XG5cbiAgICB0aGlzLnN0YXRlID0ge1xuICAgICAgYWN0aXZlOiB0cnVlLFxuICAgICAgZW5lbXlUZW1wbGF0ZUlkOiB0ZW1wbGF0ZS5pZCxcbiAgICAgIGVuZW15SW5zdGFuY2VJZCxcbiAgICAgIHR1cm46ICdwbGF5ZXInLFxuICAgICAgcm91bmQ6IDEsXG4gICAgICBwbGF5ZXIsXG4gICAgICBlbmVteTogZW5lbWllc1swXSxcbiAgICAgIGVuZW1pZXMsXG4gICAgICBzZWxlY3RlZFRhcmdldEluZGV4OiAwLFxuICAgICAgZW1lcmdlbmN5V2FyZFVzZWQ6IGZhbHNlLFxuICAgICAgc2NhbGluZ1RpZXIsXG4gICAgICBpc011bHRpRW5lbXk6IGVuZW1pZXMubGVuZ3RoID4gMSxcbiAgICAgIGRyYXdQaWxlOiBkZWNrLFxuICAgICAgaGFuZDogW10sXG4gICAgICBkaXNjYXJkUGlsZTogW10sXG4gICAgICBsb2c6IGludHJvTG9nLFxuICAgIH07XG5cbiAgICB0aGlzLmRyYXdUb0hhbmQoNSk7XG4gICAgdGhpcy5wZW5kaW5nQWN0aW9uID0gbnVsbDtcbiAgICB0aGlzLmVuZW15VHVyblF1ZXVlID0gW107XG4gICAgdGhpcy5hY3Rpb25UaW1lciA9IDA7XG4gICAgdGhpcy5jYi5vblBsYXlTZngoJ2NhcmRfZHJhdycpO1xuICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuICAgIHJldHVybiB0aGlzLnN0YXRlO1xuICB9XG5cbiAgcHVibGljIHNlbGVjdFRhcmdldChpbmRleDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3Qgc3QgPSB0aGlzLnN0YXRlO1xuICAgIGlmICghc3QgfHwgIXN0LmFjdGl2ZSkgcmV0dXJuO1xuICAgIGlmIChpbmRleCA8IDAgfHwgaW5kZXggPj0gc3QuZW5lbWllcy5sZW5ndGgpIHJldHVybjtcbiAgICBpZiAoc3QuZW5lbWllc1tpbmRleF0uaHAgPD0gMCkgcmV0dXJuO1xuICAgIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXggPSBpbmRleDtcbiAgICBzdC5lbmVteSA9IHN0LmVuZW1pZXNbaW5kZXhdO1xuICAgIHRoaXMuY2Iub25QbGF5U2Z4KCd1aV9jbGljaycpO1xuICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBlbnN1cmVWYWxpZFRhcmdldCgpOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIGlmIChzdC5lbmVtaWVzW3N0LnNlbGVjdGVkVGFyZ2V0SW5kZXhdICYmIHN0LmVuZW1pZXNbc3Quc2VsZWN0ZWRUYXJnZXRJbmRleF0uaHAgPiAwKSB7XG4gICAgICBzdC5lbmVteSA9IHN0LmVuZW1pZXNbc3Quc2VsZWN0ZWRUYXJnZXRJbmRleF07XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IG5leHRBbGl2ZSA9IHN0LmVuZW1pZXMuZmluZEluZGV4KChlKSA9PiBlLmhwID4gMCk7XG4gICAgaWYgKG5leHRBbGl2ZSA+PSAwKSB7XG4gICAgICBzdC5zZWxlY3RlZFRhcmdldEluZGV4ID0gbmV4dEFsaXZlO1xuICAgICAgc3QuZW5lbXkgPSBzdC5lbmVtaWVzW25leHRBbGl2ZV07XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHVwZGF0ZShkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnN0YXRlIHx8ICF0aGlzLnN0YXRlLmFjdGl2ZSkgcmV0dXJuO1xuICAgIGlmICh0aGlzLnBlbmRpbmdBY3Rpb24pIHtcbiAgICAgIHRoaXMuYWN0aW9uVGltZXIgLT0gZHQ7XG4gICAgICBpZiAodGhpcy5hY3Rpb25UaW1lciA8PSAwKSB7XG4gICAgICAgIGNvbnN0IGZuID0gdGhpcy5wZW5kaW5nQWN0aW9uO1xuICAgICAgICB0aGlzLnBlbmRpbmdBY3Rpb24gPSBudWxsO1xuICAgICAgICBmbigpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBnZXRFZmZlY3RpdmVQaXBDb3VudChjb21iYXRhbnQ6IEJhdHRsZUNvbWJhdGFudCwgY2FyZFNjaG9vbDogU2Nob29sSWQpOiBudW1iZXIge1xuICAgIGxldCB0b3RhbCA9IDA7XG4gICAgZm9yIChjb25zdCBwIG9mIGNvbWJhdGFudC5waXBzKSB7XG4gICAgICBpZiAocC5wb3dlciAmJiAoY2FyZFNjaG9vbCA9PT0gY29tYmF0YW50LnNjaG9vbCB8fCBjYXJkU2Nob29sID09PSAnYXN0cmFsJykpIHtcbiAgICAgICAgdG90YWwgKz0gMjtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRvdGFsICs9IDE7XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiB0b3RhbDtcbiAgfVxuXG4gIHB1YmxpYyBjYW5BZmZvcmRDYXJkKGNvbWJhdGFudDogQmF0dGxlQ29tYmF0YW50LCBjYXJkOiBTcGVsbENhcmREZWYpOiBib29sZWFuIHtcbiAgICByZXR1cm4gdGhpcy5nZXRFZmZlY3RpdmVQaXBDb3VudChjb21iYXRhbnQsIGNhcmQuc2Nob29sKSA+PSBjYXJkLnBpcENvc3Q7XG4gIH1cblxuICBwcml2YXRlIHNwZW5kUGlwcyhjb21iYXRhbnQ6IEJhdHRsZUNvbWJhdGFudCwgY29zdDogbnVtYmVyLCBjYXJkU2Nob29sOiBTY2hvb2xJZCk6IHZvaWQge1xuICAgIGlmIChjb3N0IDw9IDApIHJldHVybjtcbiAgICBsZXQgcmVtYWluaW5nID0gY29zdDtcbiAgICBjb25zdCBpc1NjaG9vbE1hdGNoID0gY2FyZFNjaG9vbCA9PT0gY29tYmF0YW50LnNjaG9vbCB8fCBjYXJkU2Nob29sID09PSAnYXN0cmFsJztcblxuICAgIGlmIChpc1NjaG9vbE1hdGNoKSB7XG4gICAgICBmb3IgKGxldCBpID0gY29tYmF0YW50LnBpcHMubGVuZ3RoIC0gMTsgaSA+PSAwICYmIHJlbWFpbmluZyA+PSAyOyBpLS0pIHtcbiAgICAgICAgaWYgKGNvbWJhdGFudC5waXBzW2ldLnBvd2VyKSB7XG4gICAgICAgICAgY29tYmF0YW50LnBpcHMuc3BsaWNlKGksIDEpO1xuICAgICAgICAgIHJlbWFpbmluZyAtPSAyO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIGZvciAobGV0IGkgPSBjb21iYXRhbnQucGlwcy5sZW5ndGggLSAxOyBpID49IDAgJiYgcmVtYWluaW5nID4gMDsgaS0tKSB7XG4gICAgICBpZiAoIWNvbWJhdGFudC5waXBzW2ldLnBvd2VyKSB7XG4gICAgICAgIGNvbWJhdGFudC5waXBzLnNwbGljZShpLCAxKTtcbiAgICAgICAgcmVtYWluaW5nIC09IDE7XG4gICAgICB9XG4gICAgfVxuICAgIHdoaWxlIChyZW1haW5pbmcgPiAwICYmIGNvbWJhdGFudC5waXBzLmxlbmd0aCA+IDApIHtcbiAgICAgIGNvbnN0IHBpcCA9IGNvbWJhdGFudC5waXBzLnBvcCgpITtcbiAgICAgIHJlbWFpbmluZyAtPSBwaXAucG93ZXIgJiYgaXNTY2hvb2xNYXRjaCA/IDIgOiAxO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBwbGF5UGxheWVyQ2FyZChoYW5kSW5kZXg6IG51bWJlciwgcHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiBib29sZWFuIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCB8fCAhc3QuYWN0aXZlIHx8IHN0LnR1cm4gIT09ICdwbGF5ZXInKSByZXR1cm4gZmFsc2U7XG4gICAgY29uc3QgY2FyZElkID0gc3QuaGFuZFtoYW5kSW5kZXhdO1xuICAgIGNvbnN0IGNhcmQgPSBDQVJEX01BUFtjYXJkSWRdO1xuICAgIGlmICghY2FyZCB8fCAhdGhpcy5jYW5BZmZvcmRDYXJkKHN0LnBsYXllciwgY2FyZCkpIHJldHVybiBmYWxzZTtcblxuICAgIHRoaXMuZW5zdXJlVmFsaWRUYXJnZXQoKTtcblxuICAgIHN0LmhhbmQuc3BsaWNlKGhhbmRJbmRleCwgMSk7XG4gICAgc3QuZGlzY2FyZFBpbGUucHVzaChjYXJkSWQpO1xuICAgIHRoaXMuc3BlbmRQaXBzKHN0LnBsYXllciwgY2FyZC5waXBDb3N0LCBjYXJkLnNjaG9vbCk7XG4gICAgc3QudHVybiA9ICdhbmltYXRpbmcnO1xuICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdjYXJkX3BsYXknKTtcblxuICAgIHRoaXMucmVzb2x2ZVBsYXllclNwZWxsKGNhcmQsIHByb2cpO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcHVibGljIHBhc3NUdXJuKHByb2c6IFBsYXllclByb2dyZXNzaW9uKTogYm9vbGVhbiB7XG4gICAgY29uc3Qgc3QgPSB0aGlzLnN0YXRlO1xuICAgIGlmICghc3QgfHwgIXN0LmFjdGl2ZSB8fCBzdC50dXJuICE9PSAncGxheWVyJykgcmV0dXJuIGZhbHNlO1xuXG4gICAgc3QudHVybiA9ICdhbmltYXRpbmcnO1xuICAgIGlmIChzdC5wbGF5ZXIucGlwcy5sZW5ndGggPCA3KSB7XG4gICAgICBzdC5wbGF5ZXIucGlwcy5wdXNoKHRoaXMucm9sbFBpcChzdC5wbGF5ZXIucG93ZXJQaXBDaGFuY2UpKTtcbiAgICB9XG4gICAgdGhpcy5kcmF3VG9IYW5kKDYpO1xuICAgIHN0LmxvZyA9ICdZb3UgY2hhbm5lbCBmb2N1cywgZHJhd2luZyBhIGNhcmQgYW5kIGdhdGhlcmluZyBhbiBleHRyYSBwaXAuJztcbiAgICB0aGlzLmNiLm9uUGxheVNmeCgnY2FyZF9kcmF3Jyk7XG4gICAgdGhpcy5jYi5vblN0YXRlQ2hhbmdlKCk7XG5cbiAgICB0aGlzLnNjaGVkdWxlKDAuNywgKCkgPT4gdGhpcy5iZWdpbkVuZW15UGhhc2UocHJvZykpO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcHVibGljIHJldHJlYXQoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnN0YXRlKSByZXR1cm47XG4gICAgdGhpcy5zdGF0ZS5hY3RpdmUgPSBmYWxzZTtcbiAgICB0aGlzLnN0YXRlID0gbnVsbDtcbiAgICB0aGlzLnBlbmRpbmdBY3Rpb24gPSBudWxsO1xuICAgIHRoaXMuZW5lbXlUdXJuUXVldWUgPSBbXTtcbiAgICB0aGlzLmNiLm9uU3RhdGVDaGFuZ2UoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVzb2x2ZVBsYXllclNwZWxsKGNhcmQ6IFNwZWxsQ2FyZERlZiwgcHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuXG4gICAgY29uc3QgY2FzdGVyID0gc3QucGxheWVyO1xuICAgIGNvbnN0IHJvbGwgPSBNYXRoLnJhbmRvbSgpICogMTAwO1xuICAgIGNvbnN0IG1pc3NlZCA9IHJvbGwgPiBjYXJkLmFjY3VyYWN5O1xuXG4gICAgaWYgKG1pc3NlZCkge1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9J3MgJHtjYXJkLm5hbWV9IGZpenpsZWQhYDtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdwbGF5ZXInLCBjYXJkLCAwLCB0cnVlLCBzdC5zZWxlY3RlZFRhcmdldEluZGV4KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2F0dGFjaycpIHtcbiAgICAgIGNvbnN0IGlzQ3JpdCA9IE1hdGgucmFuZG9tKCkgKiAxMDAgPCBjYXN0ZXIuY3JpdENoYW5jZVBjdDtcbiAgICAgIGNvbnN0IGJsYWRlQm9udXMgPSBjYXN0ZXIuYmxhZGVzLmxlbmd0aCA+IDAgPyBjYXN0ZXIuYmxhZGVzLnNoaWZ0KCkhIDogMDtcblxuICAgICAgY29uc3QgdGFyZ2V0SW5kaWNlcyA9IGNhcmQuYW9lXG4gICAgICAgID8gc3QuZW5lbWllcy5tYXAoKGUsIGkpID0+IChlLmhwID4gMCA/IGkgOiAtMSkpLmZpbHRlcigoaSkgPT4gaSA+PSAwKVxuICAgICAgICA6IFtzdC5zZWxlY3RlZFRhcmdldEluZGV4XTtcblxuICAgICAgbGV0IHRvdGFsRG1nID0gMDtcbiAgICAgIGZvciAoY29uc3QgaWR4IG9mIHRhcmdldEluZGljZXMpIHtcbiAgICAgICAgY29uc3QgdGFyZ2V0ID0gc3QuZW5lbWllc1tpZHhdO1xuICAgICAgICBpZiAoIXRhcmdldCB8fCB0YXJnZXQuaHAgPD0gMCkgY29udGludWU7XG4gICAgICAgIGxldCBkbWcgPSBjYXJkLnBvd2VyICogKDEgKyBjYXN0ZXIuc3BlbGxQb3dlclBjdCAvIDEwMCk7XG4gICAgICAgIGlmIChibGFkZUJvbnVzID4gMCkgZG1nICo9IDEgKyBibGFkZUJvbnVzIC8gMTAwO1xuICAgICAgICBpZiAodGFyZ2V0LnRyYXBzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgICBjb25zdCB0cmFwID0gdGFyZ2V0LnRyYXBzLnNoaWZ0KCkhO1xuICAgICAgICAgIGRtZyAqPSAxICsgdHJhcCAvIDEwMDtcbiAgICAgICAgfVxuICAgICAgICBpZiAodGFyZ2V0LndhcmRzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgICBjb25zdCB3YXJkID0gdGFyZ2V0LndhcmRzLnNoaWZ0KCkhO1xuICAgICAgICAgIGRtZyAqPSAxIC0gd2FyZCAvIDEwMDtcbiAgICAgICAgfVxuICAgICAgICBkbWcgKj0gMSAtIHRhcmdldC5kZWZlbnNlUGN0IC8gMTAwO1xuICAgICAgICBpZiAoaXNDcml0KSBkbWcgKj0gMS40NTtcbiAgICAgICAgY29uc3QgZmluYWxEbWcgPSBNYXRoLm1heCg1LCBNYXRoLnJvdW5kKGRtZykpO1xuICAgICAgICB0YXJnZXQuaHAgPSBNYXRoLm1heCgwLCB0YXJnZXQuaHAgLSBmaW5hbERtZyk7XG4gICAgICAgIHRvdGFsRG1nICs9IGZpbmFsRG1nO1xuICAgICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgZmluYWxEbWcsIGZhbHNlLCBpZHgsIGlzQ3JpdCk7XG4gICAgICB9XG5cbiAgICAgIGlmIChjYXJkLmJvbnVzSGVhbCkge1xuICAgICAgICBjb25zdCBoID0gTWF0aC5yb3VuZChjYXJkLmJvbnVzSGVhbCAqICgxICsgY2FzdGVyLnNwZWxsUG93ZXJQY3QgLyAyMjApKTtcbiAgICAgICAgY2FzdGVyLmhwID0gTWF0aC5taW4oY2FzdGVyLm1heEhwLCBjYXN0ZXIuaHAgKyBoKTtcbiAgICAgIH1cbiAgICAgIGlmIChjYXJkLmJvbnVzV2FyZCkge1xuICAgICAgICBjYXN0ZXIud2FyZHMucHVzaChjYXJkLmJvbnVzV2FyZCk7XG4gICAgICB9XG5cbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KGBzcGVsbF8ke2NhcmQuc2Nob29sID09PSAnYXN0cmFsJyA/ICd0ZW1wZXN0JyA6IGNhcmQuc2Nob29sfWApO1xuICAgICAgY29uc3QgY3JpdFRhZyA9IGlzQ3JpdCA/ICcgQ1JJVElDQUwhJyA6ICcnO1xuICAgICAgc3QubG9nID0gY2FyZC5hb2VcbiAgICAgICAgPyBgJHtjYXN0ZXIubmFtZX0gdW5sZWFzaGVzICR7Y2FyZC5uYW1lfSBoaXR0aW5nIEFMTCBmb2VzICgke3RvdGFsRG1nfSB0b3RhbCBkbWcpISR7Y3JpdFRhZ31gXG4gICAgICAgIDogYCR7Y2FzdGVyLm5hbWV9IGNhc3RzICR7Y2FyZC5uYW1lfSBmb3IgJHt0b3RhbERtZ30gJHtTQ0hPT0xfSU5GT1tjYXJkLnNjaG9vbF0ubmFtZX0gZGFtYWdlISR7Y3JpdFRhZ31gO1xuICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAnaGVhbCcpIHtcbiAgICAgIGNvbnN0IGlzQ3JpdCA9IE1hdGgucmFuZG9tKCkgKiAxMDAgPCBjYXN0ZXIuY3JpdENoYW5jZVBjdDtcbiAgICAgIGNvbnN0IGhlYWxBbXQgPSBNYXRoLnJvdW5kKGNhcmQucG93ZXIgKiAoMSArIGNhc3Rlci5zcGVsbFBvd2VyUGN0IC8gMjAwKSAqIChpc0NyaXQgPyAxLjM1IDogMSkpO1xuICAgICAgY2FzdGVyLmhwID0gTWF0aC5taW4oY2FzdGVyLm1heEhwLCBjYXN0ZXIuaHAgKyBoZWFsQW10KTtcbiAgICAgIGlmIChjYXJkLmJvbnVzV2FyZCkgY2FzdGVyLndhcmRzLnB1c2goY2FyZC5ib251c1dhcmQpO1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IGNhc3RzICR7Y2FyZC5uYW1lfSwgcmVzdG9yaW5nICske2hlYWxBbXR9IEhQISR7aXNDcml0ID8gJyBDUklUSUNBTCEnIDogJyd9YDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzcGVsbF92ZXJkYW50Jyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgaGVhbEFtdCwgZmFsc2UsIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXgsIGlzQ3JpdCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd3YXJkJykge1xuICAgICAgY2FzdGVyLndhcmRzLnB1c2goY2FyZC5wb3dlcik7XG4gICAgICBpZiAoY2FyZC5ib251c0hlYWwpIHtcbiAgICAgICAgY2FzdGVyLmhwID0gTWF0aC5taW4oY2FzdGVyLm1heEhwLCBjYXN0ZXIuaHAgKyBjYXJkLmJvbnVzSGVhbCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5kcmF3Q2FyZHMpIHtcbiAgICAgICAgdGhpcy5kcmF3VG9IYW5kKE1hdGgubWluKDcsIHN0LmhhbmQubGVuZ3RoICsgY2FyZC5kcmF3Q2FyZHMpKTtcbiAgICAgIH1cbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSByYWlzZXMgJHtjYXJkLm5hbWV9ICgtJHtjYXJkLnBvd2VyfSUgbmV4dCBpbmNvbWluZyBoaXQpIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdwbGF5ZXInLCBjYXJkLCBjYXJkLnBvd2VyLCBmYWxzZSwgc3Quc2VsZWN0ZWRUYXJnZXRJbmRleCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICdibGFkZScpIHtcbiAgICAgIGNhc3Rlci5ibGFkZXMucHVzaChjYXJkLnBvd2VyKTtcbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSB3ZWF2ZXMgJHtjYXJkLm5hbWV9ICgrJHtjYXJkLnBvd2VyfSUgbmV4dCBhdHRhY2spIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdwbGF5ZXInLCBjYXJkLCBjYXJkLnBvd2VyLCBmYWxzZSwgc3Quc2VsZWN0ZWRUYXJnZXRJbmRleCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd0cmFwJykge1xuICAgICAgY29uc3QgdGFyZ2V0ID0gc3QuZW5lbWllc1tzdC5zZWxlY3RlZFRhcmdldEluZGV4XTtcbiAgICAgIGlmICh0YXJnZXQpIHRhcmdldC50cmFwcy5wdXNoKGNhcmQucG93ZXIpO1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IHBsYWNlcyAke2NhcmQubmFtZX0gKCske2NhcmQucG93ZXJ9JSBuZXh0IGhpdCBvbiAke3RhcmdldD8ubmFtZSB8fCAnZm9lJ30pIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnY2FyZF9wbGF5Jyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgY2FyZC5wb3dlciwgZmFsc2UsIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXgpO1xuICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAndXRpbGl0eScpIHtcbiAgICAgIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgaWYgKGNhcmQuYm9udXNIZWFsKSB7XG4gICAgICAgIGNvbnN0IGggPSBNYXRoLnJvdW5kKGNhcmQuYm9udXNIZWFsICogKDEgKyBjYXN0ZXIuc3BlbGxQb3dlclBjdCAvIDIwMCkpO1xuICAgICAgICBjYXN0ZXIuaHAgPSBNYXRoLm1pbihjYXN0ZXIubWF4SHAsIGNhc3Rlci5ocCArIGgpO1xuICAgICAgICBwYXJ0cy5wdXNoKGArJHtofSBIUGApO1xuICAgICAgfVxuICAgICAgaWYgKGNhcmQuYm9udXNXYXJkKSB7XG4gICAgICAgIGNhc3Rlci53YXJkcy5wdXNoKGNhcmQuYm9udXNXYXJkKTtcbiAgICAgICAgcGFydHMucHVzaChgLSR7Y2FyZC5ib251c1dhcmR9JSBXYXJkYCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5ncmFudFBpcHMpIHtcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBjYXJkLmdyYW50UGlwcyAmJiBjYXN0ZXIucGlwcy5sZW5ndGggPCA3OyBpKyspIHtcbiAgICAgICAgICBjYXN0ZXIucGlwcy5wdXNoKHRoaXMucm9sbFBpcChNYXRoLm1pbig5NSwgY2FzdGVyLnBvd2VyUGlwQ2hhbmNlICsgMjApKSk7XG4gICAgICAgIH1cbiAgICAgICAgcGFydHMucHVzaChgKyR7Y2FyZC5ncmFudFBpcHN9IFBpcCR7Y2FyZC5ncmFudFBpcHMgPiAxID8gJ3MnIDogJyd9YCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5kcmF3Q2FyZHMpIHtcbiAgICAgICAgdGhpcy5kcmF3VG9IYW5kKE1hdGgubWluKDcsIHN0LmhhbmQubGVuZ3RoICsgY2FyZC5kcmF3Q2FyZHMpKTtcbiAgICAgICAgcGFydHMucHVzaChgKyR7Y2FyZC5kcmF3Q2FyZHN9IENhcmQke2NhcmQuZHJhd0NhcmRzID4gMSA/ICdzJyA6ICcnfWApO1xuICAgICAgfVxuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IGNoYW5uZWxzICR7Y2FyZC5uYW1lfTogJHtwYXJ0cy5qb2luKCcsICcpfSFgO1xuICAgICAgdGhpcy5jYi5vblBsYXlTZngoJ3NoaWVsZF93YXJkJyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgY2FyZC5ib251c0hlYWwgfHwgY2FyZC5ib251c1dhcmQgfHwgY2FyZC5ncmFudFBpcHMgfHwgMSwgZmFsc2UsIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXgpO1xuICAgIH1cblxuICAgIHByb2cuaHAgPSBzdC5wbGF5ZXIuaHA7XG4gICAgdGhpcy5lbnN1cmVWYWxpZFRhcmdldCgpO1xuICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuXG4gICAgY29uc3QgYW55QWxpdmUgPSBzdC5lbmVtaWVzLnNvbWUoKGUpID0+IGUuaHAgPiAwKTtcbiAgICBpZiAoIWFueUFsaXZlKSB7XG4gICAgICBzdC50dXJuID0gJ3ZpY3RvcnknO1xuICAgICAgdGhpcy5zY2hlZHVsZSgwLjk1LCAoKSA9PiB0aGlzLmZpbmlzaFZpY3RvcnkocHJvZykpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIHRoaXMuc2NoZWR1bGUoMS4wLCAoKSA9PiB0aGlzLmJlZ2luRW5lbXlQaGFzZShwcm9nKSk7XG4gIH1cblxuICBwcml2YXRlIGJlZ2luRW5lbXlQaGFzZShwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbik6IHZvaWQge1xuICAgIGNvbnN0IHN0ID0gdGhpcy5zdGF0ZTtcbiAgICBpZiAoIXN0IHx8ICFzdC5hY3RpdmUpIHJldHVybjtcbiAgICB0aGlzLmVuZW15VHVyblF1ZXVlID0gc3QuZW5lbWllc1xuICAgICAgLm1hcCgoZSwgaWR4KSA9PiAoZS5ocCA+IDAgPyBpZHggOiAtMSkpXG4gICAgICAuZmlsdGVyKChpZHgpID0+IGlkeCA+PSAwKTtcblxuICAgIHRoaXMucnVuTmV4dEVuZW15SW5RdWV1ZShwcm9nKTtcbiAgfVxuXG4gIHByaXZhdGUgcnVuTmV4dEVuZW15SW5RdWV1ZShwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbik6IHZvaWQge1xuICAgIGNvbnN0IHN0ID0gdGhpcy5zdGF0ZTtcbiAgICBpZiAoIXN0IHx8ICFzdC5hY3RpdmUpIHJldHVybjtcblxuICAgIGlmICh0aGlzLmVuZW15VHVyblF1ZXVlLmxlbmd0aCA9PT0gMCkge1xuICAgICAgdGhpcy5zdGFydE5leHRQbGF5ZXJSb3VuZCgpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IGVuZW15SWR4ID0gdGhpcy5lbmVteVR1cm5RdWV1ZS5zaGlmdCgpITtcbiAgICBjb25zdCBlbmVteSA9IHN0LmVuZW1pZXNbZW5lbXlJZHhdO1xuICAgIGlmICghZW5lbXkgfHwgZW5lbXkuaHAgPD0gMCkge1xuICAgICAgdGhpcy5ydW5OZXh0RW5lbXlJblF1ZXVlKHByb2cpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIHN0LnR1cm4gPSAnZW5lbXknO1xuICAgIGlmIChlbmVteS5waXBzLmxlbmd0aCA8IDcpIHtcbiAgICAgIGVuZW15LnBpcHMucHVzaCh0aGlzLnJvbGxQaXAoZW5lbXkucG93ZXJQaXBDaGFuY2UpKTtcbiAgICB9XG5cbiAgICBjb25zdCBkZWNrSWRzID0gZW5lbXkuZGVja0lkcyB8fCBFTkVNWV9URU1QTEFURVNbc3QuZW5lbXlUZW1wbGF0ZUlkXT8uZGVja0lkcyB8fCBbJ2VtYmVyX3NwYXJrJ107XG4gICAgY29uc3QgZGVja0NhcmRzID0gZGVja0lkc1xuICAgICAgLm1hcCgoaWQpID0+IENBUkRfTUFQW2lkXSlcbiAgICAgIC5maWx0ZXIoKGMpOiBjIGlzIFNwZWxsQ2FyZERlZiA9PiBCb29sZWFuKGMpKTtcbiAgICBjb25zdCBwbGF5YWJsZSA9IGRlY2tDYXJkcy5maWx0ZXIoKGMpID0+IHRoaXMuY2FuQWZmb3JkQ2FyZChlbmVteSwgYykpO1xuXG4gICAgaWYgKHBsYXlhYmxlLmxlbmd0aCA9PT0gMCkge1xuICAgICAgc3QubG9nID0gYCR7ZW5lbXkubmFtZX0gZ2F0aGVycyBhcmNhbmUgZW5lcmd5Li4uYDtcbiAgICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuICAgICAgdGhpcy5zY2hlZHVsZSgwLjY1LCAoKSA9PiB0aGlzLnJ1bk5leHRFbmVteUluUXVldWUocHJvZykpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IGNob3NlbiA9IHRoaXMuY2hvb3NlRW5lbXlBY3Rpb24oZW5lbXksIHN0LnBsYXllciwgZGVja0NhcmRzLCBwbGF5YWJsZSk7XG4gICAgaWYgKCFjaG9zZW4pIHtcbiAgICAgIC8vIFRhY3RpY2FsIHBpcC1zYXZpbmcgcGFzcyB0byB1bmxlYXNoIGEgZGV2YXN0YXRpbmcgaGlnaC1waXAgc3BlbGwgbmV4dCB0dXJuXG4gICAgICBzdC5sb2cgPSBgJHtlbmVteS5uYW1lfSBjaGFubmVscyBhcmNhbmUgZm9jdXMsIHNhdmluZyBwaXBzIGZvciBhIGRldmFzdGF0aW5nIHNwZWxsLi4uYDtcbiAgICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuICAgICAgdGhpcy5zY2hlZHVsZSgwLjY1LCAoKSA9PiB0aGlzLnJ1bk5leHRFbmVteUluUXVldWUocHJvZykpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIHRoaXMuc3BlbmRQaXBzKGVuZW15LCBjaG9zZW4ucGlwQ29zdCwgY2hvc2VuLnNjaG9vbCk7XG4gICAgdGhpcy5yZXNvbHZlRW5lbXlTcGVsbChlbmVteUlkeCwgZW5lbXksIGNob3NlbiwgcHJvZyk7XG4gIH1cblxuICBwcml2YXRlIGVzdGltYXRlRW5lbXlBdHRhY2tEYW1hZ2UoXG4gICAgZW5lbXk6IEJhdHRsZUNvbWJhdGFudCxcbiAgICBwbGF5ZXI6IEJhdHRsZUNvbWJhdGFudCxcbiAgICBjYXJkOiBTcGVsbENhcmREZWZcbiAgKTogbnVtYmVyIHtcbiAgICBsZXQgZG1nID0gY2FyZC5wb3dlciAqICgxICsgZW5lbXkuc3BlbGxQb3dlclBjdCAvIDEwMCk7XG4gICAgaWYgKGVuZW15LmJsYWRlcy5sZW5ndGggPiAwKSBkbWcgKj0gMSArIGVuZW15LmJsYWRlc1swXSAvIDEwMDtcbiAgICBpZiAocGxheWVyLnRyYXBzLmxlbmd0aCA+IDApIGRtZyAqPSAxICsgcGxheWVyLnRyYXBzWzBdIC8gMTAwO1xuICAgIGlmIChwbGF5ZXIud2FyZHMubGVuZ3RoID4gMCkgZG1nICo9IDEgLSBwbGF5ZXIud2FyZHNbMF0gLyAxMDA7XG4gICAgZG1nICo9IDEgLSBwbGF5ZXIuZGVmZW5zZVBjdCAvIDEwMDtcbiAgICByZXR1cm4gTWF0aC5tYXgoNSwgTWF0aC5yb3VuZChkbWcpKTtcbiAgfVxuXG4gIHByaXZhdGUgY2hvb3NlRW5lbXlBY3Rpb24oXG4gICAgZW5lbXk6IEJhdHRsZUNvbWJhdGFudCxcbiAgICBwbGF5ZXI6IEJhdHRsZUNvbWJhdGFudCxcbiAgICBkZWNrQ2FyZHM6IFNwZWxsQ2FyZERlZltdLFxuICAgIHBsYXlhYmxlOiBTcGVsbENhcmREZWZbXVxuICApOiBTcGVsbENhcmREZWYgfCBudWxsIHtcbiAgICBjb25zdCBocFJhdGlvID0gZW5lbXkuaHAgLyBNYXRoLm1heCgxLCBlbmVteS5tYXhIcCk7XG4gICAgY29uc3QgcGxheWVyV2FyZCA9IHBsYXllci53YXJkcy5sZW5ndGggPiAwID8gcGxheWVyLndhcmRzWzBdIDogMDtcbiAgICBjb25zdCBwbGF5ZXJIYXNIZWF2eVRocmVhdCA9IHBsYXllci5ibGFkZXMubGVuZ3RoID4gMCB8fCBwbGF5ZXIucGlwcy5sZW5ndGggPj0gNDtcbiAgICBjb25zdCBlbmVteUVmZmVjdGl2ZVBpcHMgPSB0aGlzLmdldEVmZmVjdGl2ZVBpcENvdW50KGVuZW15LCBlbmVteS5zY2hvb2wpO1xuXG4gICAgLy8gQ2hlY2sgaWYgdGhlcmUgaXMgYSBoZWF2aWVyIGF0dGFjayBpbiBkZWNrIHdlIGNhbiBzYXZlIHVwIGZvciBzb29uXG4gICAgY29uc3QgbWF4RGVja0F0dGFja0Nvc3QgPSBkZWNrQ2FyZHNcbiAgICAgIC5maWx0ZXIoKGMpID0+IGMudHlwZSA9PT0gJ2F0dGFjaycpXG4gICAgICAucmVkdWNlKChteCwgYykgPT4gTWF0aC5tYXgobXgsIGMucGlwQ29zdCksIDApO1xuICAgIGNvbnN0IHdhaXRpbmdGb3JCaWdOdWtlID1cbiAgICAgIG1heERlY2tBdHRhY2tDb3N0ID49IDQgJiZcbiAgICAgIGVuZW15RWZmZWN0aXZlUGlwcyA8IG1heERlY2tBdHRhY2tDb3N0ICYmXG4gICAgICBlbmVteUVmZmVjdGl2ZVBpcHMgPj0gbWF4RGVja0F0dGFja0Nvc3QgLSAyO1xuXG4gICAgbGV0IGJlc3RDYXJkOiBTcGVsbENhcmREZWYgfCBudWxsID0gbnVsbDtcbiAgICBsZXQgYmVzdFNjb3JlID0gLTk5OTtcblxuICAgIGZvciAoY29uc3QgY2FyZCBvZiBwbGF5YWJsZSkge1xuICAgICAgbGV0IHNjb3JlID0gMDtcblxuICAgICAgaWYgKGNhcmQudHlwZSA9PT0gJ2F0dGFjaycpIHtcbiAgICAgICAgY29uc3QgZXhwZWN0ZWREbWcgPSB0aGlzLmVzdGltYXRlRW5lbXlBdHRhY2tEYW1hZ2UoZW5lbXksIHBsYXllciwgY2FyZCk7XG5cbiAgICAgICAgLy8gSW1tZWRpYXRlIGxldGhhbCBwcmlvcml0eVxuICAgICAgICBpZiAoZXhwZWN0ZWREbWcgPj0gcGxheWVyLmhwKSB7XG4gICAgICAgICAgc2NvcmUgKz0gMjQwICsgZXhwZWN0ZWREbWc7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgc2NvcmUgKz0gZXhwZWN0ZWREbWcgKiAwLjk1ICsgY2FyZC5waXBDb3N0ICogMTA7XG5cbiAgICAgICAgICAvLyBQdW5pc2ggaGVhdmlseSB3aGVuIGJ1ZmZlZCB3aXRoIGEgYmxhZGUgb3IgcGxheWVyIGhhcyBhIHRyYXBcbiAgICAgICAgICBpZiAoKGVuZW15LmJsYWRlcy5sZW5ndGggPiAwIHx8IHBsYXllci50cmFwcy5sZW5ndGggPiAwKSAmJiBjYXJkLnBpcENvc3QgPj0gMykge1xuICAgICAgICAgICAgc2NvcmUgKz0gNTUgKyBjYXJkLnBpcENvc3QgKiA4O1xuICAgICAgICAgIH1cblxuICAgICAgICAgIC8vIERvbid0IHdhc3RlIGEgaHVnZSBudWtlIGludG8gYSBoZWF2eSBwbGF5ZXIgd2FyZDsgc3RyaXAgaXQgd2l0aCBhIGNoZWFwIGhpdCBvciBidWZmIGluc3RlYWRcbiAgICAgICAgICBpZiAocGxheWVyV2FyZCA+PSA0NSkge1xuICAgICAgICAgICAgaWYgKGNhcmQucGlwQ29zdCA+PSA0KSB7XG4gICAgICAgICAgICAgIHNjb3JlIC09IDc1O1xuICAgICAgICAgICAgfSBlbHNlIGlmIChjYXJkLnBpcENvc3QgPD0gMikge1xuICAgICAgICAgICAgICBzY29yZSArPSAzMjtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9XG5cbiAgICAgICAgICAvLyBJZiBzYXZpbmcgZm9yIGEgaGlnaC1waXAgbnVrZSwgZGlzY291cmFnZSBibG93aW5nIHBpcHMgb24gYSB3ZWFrIDEtMiBwaXAgYXR0YWNrXG4gICAgICAgICAgaWYgKHdhaXRpbmdGb3JCaWdOdWtlICYmIGNhcmQucGlwQ29zdCA8PSAyICYmIHBsYXllcldhcmQgPCA0NSkge1xuICAgICAgICAgICAgc2NvcmUgLT0gNDg7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2hlYWwnKSB7XG4gICAgICAgIGlmIChocFJhdGlvIDwgMC4zOCkge1xuICAgICAgICAgIHNjb3JlICs9IDE0NSArICgxIC0gaHBSYXRpbykgKiA2MDtcbiAgICAgICAgfSBlbHNlIGlmIChocFJhdGlvIDwgMC42Mikge1xuICAgICAgICAgIHNjb3JlICs9IDg1O1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHNjb3JlIC09IDYwOyAvLyBEb24ndCB3YXN0ZSBoZWFsIGF0IGhpZ2ggSFBcbiAgICAgICAgfVxuICAgICAgICBpZiAoY2FyZC5ib251c1dhcmQgJiYgZW5lbXkud2FyZHMubGVuZ3RoID09PSAwKSB7XG4gICAgICAgICAgc2NvcmUgKz0gMjI7XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAnd2FyZCcpIHtcbiAgICAgICAgaWYgKGVuZW15LndhcmRzLmxlbmd0aCA+PSAyKSB7XG4gICAgICAgICAgc2NvcmUgLT0gODA7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgc2NvcmUgKz0gZW5lbXkud2FyZHMubGVuZ3RoID09PSAwID8gNDggOiAxNTtcbiAgICAgICAgICBpZiAocGxheWVySGFzSGVhdnlUaHJlYXQpIHNjb3JlICs9IDQ1O1xuICAgICAgICAgIGlmIChocFJhdGlvIDwgMC41NSkgc2NvcmUgKz0gMzU7XG4gICAgICAgICAgaWYgKGNhcmQuYm9udXNIZWFsICYmIGhwUmF0aW8gPCAwLjc1KSBzY29yZSArPSAzMDtcbiAgICAgICAgICBpZiAocGxheWVyV2FyZCA+PSA0NSkgc2NvcmUgKz0gMjA7XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAnYmxhZGUnKSB7XG4gICAgICAgIGlmIChlbmVteS5ibGFkZXMubGVuZ3RoID49IDIpIHtcbiAgICAgICAgICBzY29yZSAtPSA5MDtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBzY29yZSArPSBlbmVteS5ibGFkZXMubGVuZ3RoID09PSAwID8gNjQgOiAyNjtcbiAgICAgICAgICBpZiAod2FpdGluZ0ZvckJpZ051a2UpIHNjb3JlICs9IDQyO1xuICAgICAgICAgIGlmIChwbGF5ZXJXYXJkID49IDQ1KSBzY29yZSArPSAzNTtcbiAgICAgICAgICBpZiAoY2FyZC5waXBDb3N0ID09PSAwKSBzY29yZSArPSAxNjtcbiAgICAgICAgfVxuICAgICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd0cmFwJykge1xuICAgICAgICBpZiAocGxheWVyLnRyYXBzLmxlbmd0aCA+PSAyKSB7XG4gICAgICAgICAgc2NvcmUgLT0gOTA7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgc2NvcmUgKz0gcGxheWVyLnRyYXBzLmxlbmd0aCA9PT0gMCA/IDYwIDogMjI7XG4gICAgICAgICAgaWYgKHdhaXRpbmdGb3JCaWdOdWtlKSBzY29yZSArPSAzODtcbiAgICAgICAgICBpZiAocGxheWVyV2FyZCA+PSA0NSkgc2NvcmUgKz0gMzA7XG4gICAgICAgICAgaWYgKGNhcmQucGlwQ29zdCA9PT0gMCkgc2NvcmUgKz0gMTU7XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAndXRpbGl0eScpIHtcbiAgICAgICAgc2NvcmUgKz0gNTA7XG4gICAgICAgIGlmIChjYXJkLmdyYW50UGlwcyAmJiBlbmVteS5waXBzLmxlbmd0aCA8PSA0KSBzY29yZSArPSA0MDtcbiAgICAgICAgaWYgKGNhcmQuYm9udXNIZWFsICYmIGhwUmF0aW8gPCAwLjYpIHNjb3JlICs9IDU1O1xuICAgICAgICBpZiAoY2FyZC5ib251c1dhcmQgJiYgZW5lbXkud2FyZHMubGVuZ3RoID09PSAwKSBzY29yZSArPSAyNTtcbiAgICAgIH1cblxuICAgICAgLy8gU21hbGwgY29udHJvbGxlZCB0YWN0aWNhbCBqaXR0ZXIgc28gYmF0dGxlcyByZW1haW4gZHluYW1pY1xuICAgICAgc2NvcmUgKz0gTWF0aC5yYW5kb20oKSAqIDE0O1xuICAgICAgaWYgKHNjb3JlID4gYmVzdFNjb3JlKSB7XG4gICAgICAgIGJlc3RTY29yZSA9IHNjb3JlO1xuICAgICAgICBiZXN0Q2FyZCA9IGNhcmQ7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gSWYgd2FpdGluZyBmb3IgYSBiaWcgbnVrZSBhbmQgdGhlIG9ubHkgYWZmb3JkYWJsZSBtb3ZlcyBhcmUgd2VhayBsb3ctc2NvcmUgaGl0cywgcGFzcyB0byBiYW5rIHBpcHNcbiAgICBpZiAod2FpdGluZ0ZvckJpZ051a2UgJiYgYmVzdENhcmQgJiYgYmVzdENhcmQudHlwZSA9PT0gJ2F0dGFjaycgJiYgYmVzdENhcmQucGlwQ29zdCA8PSAyICYmIGJlc3RTY29yZSA8IDQyKSB7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG5cbiAgICByZXR1cm4gYmVzdENhcmQ7XG4gIH1cblxuICBwcml2YXRlIHJlc29sdmVFbmVteVNwZWxsKFxuICAgIGVuZW15SWR4OiBudW1iZXIsXG4gICAgY2FzdGVyOiBCYXR0bGVDb21iYXRhbnQsXG4gICAgY2FyZDogU3BlbGxDYXJkRGVmLFxuICAgIHByb2c6IFBsYXllclByb2dyZXNzaW9uXG4gICk6IHZvaWQge1xuICAgIGNvbnN0IHN0ID0gdGhpcy5zdGF0ZTtcbiAgICBpZiAoIXN0KSByZXR1cm47XG5cbiAgICBjb25zdCB0YXJnZXQgPSBzdC5wbGF5ZXI7XG4gICAgY29uc3Qgcm9sbCA9IE1hdGgucmFuZG9tKCkgKiAxMDA7XG4gICAgY29uc3QgbWlzc2VkID0gcm9sbCA+IGNhcmQuYWNjdXJhY3k7XG5cbiAgICBsZXQgZmluYWxBbW91bnQgPSAwO1xuXG4gICAgaWYgKG1pc3NlZCkge1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9J3MgJHtjYXJkLm5hbWV9IGZpenpsZWQhYDtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdlbmVteScsIGNhcmQsIDAsIHRydWUsIGVuZW15SWR4KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2F0dGFjaycpIHtcbiAgICAgIGNvbnN0IGlzQ3JpdCA9IE1hdGgucmFuZG9tKCkgKiAxMDAgPCBjYXN0ZXIuY3JpdENoYW5jZVBjdDtcbiAgICAgIGxldCBkbWcgPSBjYXJkLnBvd2VyICogKDEgKyBjYXN0ZXIuc3BlbGxQb3dlclBjdCAvIDEwMCk7XG4gICAgICBpZiAoY2FzdGVyLmJsYWRlcy5sZW5ndGggPiAwKSB7XG4gICAgICAgIGNvbnN0IGJsYWRlID0gY2FzdGVyLmJsYWRlcy5zaGlmdCgpITtcbiAgICAgICAgZG1nICo9IDEgKyBibGFkZSAvIDEwMDtcbiAgICAgIH1cbiAgICAgIGlmICh0YXJnZXQudHJhcHMubGVuZ3RoID4gMCkge1xuICAgICAgICBjb25zdCB0cmFwID0gdGFyZ2V0LnRyYXBzLnNoaWZ0KCkhO1xuICAgICAgICBkbWcgKj0gMSArIHRyYXAgLyAxMDA7XG4gICAgICB9XG4gICAgICBpZiAodGFyZ2V0LndhcmRzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgY29uc3Qgd2FyZCA9IHRhcmdldC53YXJkcy5zaGlmdCgpITtcbiAgICAgICAgZG1nICo9IDEgLSB3YXJkIC8gMTAwO1xuICAgICAgfVxuICAgICAgZG1nICo9IDEgLSB0YXJnZXQuZGVmZW5zZVBjdCAvIDEwMDtcbiAgICAgIGlmIChpc0NyaXQpIGRtZyAqPSAxLjQ7XG4gICAgICBmaW5hbEFtb3VudCA9IE1hdGgubWF4KDYsIE1hdGgucm91bmQoZG1nKSk7XG4gICAgICB0YXJnZXQuaHAgPSBNYXRoLm1heCgwLCB0YXJnZXQuaHAgLSBmaW5hbEFtb3VudCk7XG4gICAgICBpZiAoY2FyZC5ib251c0hlYWwpIHtcbiAgICAgICAgY29uc3QgaCA9IE1hdGgucm91bmQoY2FyZC5ib251c0hlYWwgKiAoMSArIGNhc3Rlci5zcGVsbFBvd2VyUGN0IC8gMjIwKSk7XG4gICAgICAgIGNhc3Rlci5ocCA9IE1hdGgubWluKGNhc3Rlci5tYXhIcCwgY2FzdGVyLmhwICsgaCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5ib251c1dhcmQpIHtcbiAgICAgICAgY2FzdGVyLndhcmRzLnB1c2goY2FyZC5ib251c1dhcmQpO1xuICAgICAgfVxuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IGNhc3RzICR7Y2FyZC5uYW1lfSBmb3IgJHtmaW5hbEFtb3VudH0gJHtTQ0hPT0xfSU5GT1tjYXJkLnNjaG9vbF0ubmFtZX0gZGFtYWdlISR7aXNDcml0ID8gJyBDUklUSUNBTCEnIDogJyd9YDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KGBzcGVsbF8ke2NhcmQuc2Nob29sID09PSAnYXN0cmFsJyA/ICd0ZW1wZXN0JyA6IGNhcmQuc2Nob29sfWApO1xuICAgICAgdGhpcy5jYi5vbkNhc3RWZngoJ2VuZW15JywgY2FyZCwgZmluYWxBbW91bnQsIGZhbHNlLCBlbmVteUlkeCwgaXNDcml0KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2hlYWwnKSB7XG4gICAgICBjb25zdCBpc0NyaXQgPSBNYXRoLnJhbmRvbSgpICogMTAwIDwgY2FzdGVyLmNyaXRDaGFuY2VQY3Q7XG4gICAgICBmaW5hbEFtb3VudCA9IE1hdGgucm91bmQoY2FyZC5wb3dlciAqICgxICsgY2FzdGVyLnNwZWxsUG93ZXJQY3QgLyAyMDApICogKGlzQ3JpdCA/IDEuMyA6IDEpKTtcbiAgICAgIGNhc3Rlci5ocCA9IE1hdGgubWluKGNhc3Rlci5tYXhIcCwgY2FzdGVyLmhwICsgZmluYWxBbW91bnQpO1xuICAgICAgaWYgKGNhcmQuYm9udXNXYXJkKSBjYXN0ZXIud2FyZHMucHVzaChjYXJkLmJvbnVzV2FyZCk7XG4gICAgICBzdC5sb2cgPSBgJHtjYXN0ZXIubmFtZX0gY2FzdHMgJHtjYXJkLm5hbWV9LCByZXN0b3JpbmcgKyR7ZmluYWxBbW91bnR9IEhQISR7aXNDcml0ID8gJyBDUklUSUNBTCEnIDogJyd9YDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzcGVsbF92ZXJkYW50Jyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgnZW5lbXknLCBjYXJkLCBmaW5hbEFtb3VudCwgZmFsc2UsIGVuZW15SWR4LCBpc0NyaXQpO1xuICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAnd2FyZCcpIHtcbiAgICAgIGNhc3Rlci53YXJkcy5wdXNoKGNhcmQucG93ZXIpO1xuICAgICAgaWYgKGNhcmQuYm9udXNIZWFsKSB7XG4gICAgICAgIGNhc3Rlci5ocCA9IE1hdGgubWluKGNhc3Rlci5tYXhIcCwgY2FzdGVyLmhwICsgY2FyZC5ib251c0hlYWwpO1xuICAgICAgfVxuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IHJhaXNlcyAke2NhcmQubmFtZX0gKC0ke2NhcmQucG93ZXJ9JSBuZXh0IGluY29taW5nIGhpdCkhYDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzaGllbGRfd2FyZCcpO1xuICAgICAgdGhpcy5jYi5vbkNhc3RWZngoJ2VuZW15JywgY2FyZCwgY2FyZC5wb3dlciwgZmFsc2UsIGVuZW15SWR4KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2JsYWRlJykge1xuICAgICAgY2FzdGVyLmJsYWRlcy5wdXNoKGNhcmQucG93ZXIpO1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IHdlYXZlcyAke2NhcmQubmFtZX0gKCske2NhcmQucG93ZXJ9JSBuZXh0IGF0dGFjaykhYDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzaGllbGRfd2FyZCcpO1xuICAgICAgdGhpcy5jYi5vbkNhc3RWZngoJ2VuZW15JywgY2FyZCwgY2FyZC5wb3dlciwgZmFsc2UsIGVuZW15SWR4KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ3RyYXAnKSB7XG4gICAgICB0YXJnZXQudHJhcHMucHVzaChjYXJkLnBvd2VyKTtcbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSBwbGFjZXMgJHtjYXJkLm5hbWV9ICgrJHtjYXJkLnBvd2VyfSUgbmV4dCBoaXQgb24geW91KSFgO1xuICAgICAgdGhpcy5jYi5vblBsYXlTZngoJ2NhcmRfcGxheScpO1xuICAgICAgdGhpcy5jYi5vbkNhc3RWZngoJ2VuZW15JywgY2FyZCwgY2FyZC5wb3dlciwgZmFsc2UsIGVuZW15SWR4KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ3V0aWxpdHknKSB7XG4gICAgICBpZiAoY2FyZC5ib251c0hlYWwpIHtcbiAgICAgICAgY29uc3QgaCA9IE1hdGgucm91bmQoY2FyZC5ib251c0hlYWwgKiAoMSArIGNhc3Rlci5zcGVsbFBvd2VyUGN0IC8gMjAwKSk7XG4gICAgICAgIGNhc3Rlci5ocCA9IE1hdGgubWluKGNhc3Rlci5tYXhIcCwgY2FzdGVyLmhwICsgaCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5ib251c1dhcmQpIHtcbiAgICAgICAgY2FzdGVyLndhcmRzLnB1c2goY2FyZC5ib251c1dhcmQpO1xuICAgICAgfVxuICAgICAgaWYgKGNhcmQuZ3JhbnRQaXBzKSB7XG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgY2FyZC5ncmFudFBpcHMgJiYgY2FzdGVyLnBpcHMubGVuZ3RoIDwgNzsgaSsrKSB7XG4gICAgICAgICAgY2FzdGVyLnBpcHMucHVzaCh0aGlzLnJvbGxQaXAoTWF0aC5taW4oOTUsIGNhc3Rlci5wb3dlclBpcENoYW5jZSArIDE1KSkpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICBzdC5sb2cgPSBgJHtjYXN0ZXIubmFtZX0gY2hhbm5lbHMgJHtjYXJkLm5hbWV9IWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdlbmVteScsIGNhcmQsIGNhcmQuYm9udXNIZWFsIHx8IGNhcmQuYm9udXNXYXJkIHx8IDEsIGZhbHNlLCBlbmVteUlkeCk7XG4gICAgfVxuXG4gICAgLy8gQXV0b21hdGljIEVtZXJnZW5jeSBXYXJkIFNoaWVsZCB3aGVuIHBsYXllciBoZWFsdGggZHJvcHMgPD0gMjUlIG9uY2UgcGVyIGJhdHRsZVxuICAgIGlmICghc3QuZW1lcmdlbmN5V2FyZFVzZWQgJiYgdGFyZ2V0LmhwID4gMCAmJiB0YXJnZXQuaHAgLyB0YXJnZXQubWF4SHAgPD0gMC4yNSkge1xuICAgICAgc3QuZW1lcmdlbmN5V2FyZFVzZWQgPSB0cnVlO1xuICAgICAgdGFyZ2V0LndhcmRzLnB1c2goNTApO1xuICAgICAgc3QubG9nICs9ICcgXHUyNjA1IEVtZXJnZW5jeSBBZWdpcyBXYXJkICgtNTAlKSBhY3RpdmF0ZWQhJztcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzaGllbGRfd2FyZCcpO1xuICAgIH1cblxuICAgIHByb2cuaHAgPSBzdC5wbGF5ZXIuaHA7XG4gICAgdGhpcy5jYi5vblN0YXRlQ2hhbmdlKCk7XG5cbiAgICBpZiAoc3QucGxheWVyLmhwIDw9IDApIHtcbiAgICAgIHN0LnR1cm4gPSAnZGVmZWF0JztcbiAgICAgIHRoaXMuc2NoZWR1bGUoMC45NSwgKCkgPT4gdGhpcy5maW5pc2hEZWZlYXQocHJvZykpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIHRoaXMuc2NoZWR1bGUoMC45NSwgKCkgPT4gdGhpcy5ydW5OZXh0RW5lbXlJblF1ZXVlKHByb2cpKTtcbiAgfVxuXG4gIHByaXZhdGUgc3RhcnROZXh0UGxheWVyUm91bmQoKTogdm9pZCB7XG4gICAgY29uc3Qgc3QgPSB0aGlzLnN0YXRlO1xuICAgIGlmICghc3QgfHwgIXN0LmFjdGl2ZSkgcmV0dXJuO1xuICAgIHN0LnJvdW5kICs9IDE7XG4gICAgc3QudHVybiA9ICdwbGF5ZXInO1xuXG4gICAgaWYgKHN0LnBsYXllci5waXBzLmxlbmd0aCA8IDcpIHtcbiAgICAgIHN0LnBsYXllci5waXBzLnB1c2godGhpcy5yb2xsUGlwKHN0LnBsYXllci5wb3dlclBpcENoYW5jZSkpO1xuICAgIH1cbiAgICB0aGlzLmRyYXdUb0hhbmQoNSk7XG4gICAgdGhpcy5lbnN1cmVWYWxpZFRhcmdldCgpO1xuICAgIHN0LmxvZyA9IGBSb3VuZCAke3N0LnJvdW5kfSBcdTIwMTQgU2VsZWN0IGEgU3BlbGwgQ2FyZCBmcm9tIHlvdXIgR3JpbW9pcmUhYDtcbiAgICB0aGlzLmNiLm9uUGxheVNmeCgnY2FyZF9kcmF3Jyk7XG4gICAgdGhpcy5jYi5vblN0YXRlQ2hhbmdlKCk7XG4gIH1cblxuICBwcml2YXRlIGZpbmlzaFZpY3RvcnkocHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIGNvbnN0IHRlbXBsYXRlID0gRU5FTVlfVEVNUExBVEVTW3N0LmVuZW15VGVtcGxhdGVJZF0gfHwgRU5FTVlfVEVNUExBVEVTLmNvdXJ0eWFyZF9nb2xlbTtcbiAgICBjb25zdCBzY2FsZU11bHQgPSB0ZW1wbGF0ZS5pc1NjYWxpbmdCb3NzID8gMSArICgoc3Quc2NhbGluZ1RpZXIgfHwgMSkgLSAxKSAqIDAuMjIgOiAxO1xuXG4gICAgY29uc3QgeHBHYWluID0gTWF0aC5yb3VuZCh0ZW1wbGF0ZS54cFJld2FyZCAqIHNjYWxlTXVsdCk7XG4gICAgY29uc3QgZ29sZEdhaW4gPSBNYXRoLnJvdW5kKHRlbXBsYXRlLmdvbGRSZXdhcmQgKiBzY2FsZU11bHQpO1xuICAgIGNvbnN0IGVzc0dhaW4gPSBNYXRoLnJvdW5kKHRlbXBsYXRlLmVzc2VuY2VSZXdhcmQgKiBzY2FsZU11bHQpO1xuICAgIGNvbnN0IHBldFhwR2FpbiA9IE1hdGgucm91bmQodGVtcGxhdGUucGV0WHBSZXdhcmQgKiBzY2FsZU11bHQpO1xuXG4gICAgY29uc3QgbGluZXM6IHN0cmluZ1tdID0gW107XG4gICAgcHJvZy5iYXR0bGVzV29uICs9IDE7XG4gICAgcHJvZy54cCArPSB4cEdhaW47XG4gICAgcHJvZy5nb2xkICs9IGdvbGRHYWluO1xuICAgIHByb2cuZXNzZW5jZSArPSBlc3NHYWluO1xuICAgIHByb2cuc2NvcmUgKz0geHBHYWluICogMTAgKyBnb2xkR2FpbiAqIDU7XG5cbiAgICBjb25zdCB0aXRsZU5hbWUgPSBzdC5pc011bHRpRW5lbXkgPyBgJHt0ZW1wbGF0ZS5uYW1lfSAmIE1pbmlvbnNgIDogc3QuZW5lbWllc1swXS5uYW1lO1xuICAgIGxpbmVzLnB1c2goYFZpY3Rvcnkgb3ZlciAke3RpdGxlTmFtZX0hYCk7XG4gICAgbGluZXMucHVzaChgKyR7eHBHYWlufSBYUCBcdTAwQjcgKyR7Z29sZEdhaW59IEdvbGQgXHUwMEI3ICske2Vzc0dhaW59IEFzdHJhbCBFc3NlbmNlYCk7XG5cbiAgICAvLyBQZXQgU25hY2sgZHJvcFxuICAgIGlmICh0ZW1wbGF0ZS5zbmFja0Ryb3BJZCkge1xuICAgICAgY29uc3QgZHJvcENoYW5jZSA9IHRlbXBsYXRlLmlzQm9zcyA/IDAuNzUgOiAwLjM1O1xuICAgICAgaWYgKE1hdGgucmFuZG9tKCkgPCBkcm9wQ2hhbmNlKSB7XG4gICAgICAgIGNvbnN0IHNuYWNrQ291bnQgPSB0ZW1wbGF0ZS5pc0ZpbmFsQm9zcyA/IDIgOiAxO1xuICAgICAgICBwcm9nLnBldFNuYWNrc1t0ZW1wbGF0ZS5zbmFja0Ryb3BJZF0gPSAocHJvZy5wZXRTbmFja3NbdGVtcGxhdGUuc25hY2tEcm9wSWRdIHx8IDApICsgc25hY2tDb3VudDtcbiAgICAgICAgY29uc3Qgc0RlZiA9IFBFVF9TTkFDS19NQVBbdGVtcGxhdGUuc25hY2tEcm9wSWRdO1xuICAgICAgICBsaW5lcy5wdXNoKGBcdTI3MjYgUGV0IFNuYWNrIExvb3Q6ICske3NuYWNrQ291bnR9eCAke3NEZWYubmFtZX0hYCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gUGV0IFhQICYgTGV2ZWwgVXBcbiAgICBwcm9nLnBldC54cCArPSBwZXRYcEdhaW47XG4gICAgbGluZXMucHVzaChgQ29tcGFuaW9uICR7cHJvZy5wZXQubmFtZX0gZ2FpbmVkICske3BldFhwR2Fpbn0gUGV0IFhQIWApO1xuICAgIHdoaWxlIChwcm9nLnBldC54cCA+PSBwcm9nLnBldC54cFRvTmV4dCkge1xuICAgICAgcHJvZy5wZXQueHAgLT0gcHJvZy5wZXQueHBUb05leHQ7XG4gICAgICBwcm9nLnBldC5sZXZlbCArPSAxO1xuICAgICAgcHJvZy5wZXQueHBUb05leHQgPSBNYXRoLnJvdW5kKHByb2cucGV0LnhwVG9OZXh0ICogMS42NSk7XG4gICAgICBsaW5lcy5wdXNoKGBcdTI2MDUgJHtwcm9nLnBldC5uYW1lfSByZWFjaGVkIFBldCBMZXZlbCAke3Byb2cucGV0LmxldmVsfSEgKCtIUCwgK1NwZWxsIFBvd2VyLCArUG93ZXIgUGlwJSlgKTtcbiAgICB9XG5cbiAgICAvLyBVbmlxdWUgQm9zcyBTcGVsbCBDYXJkIFJld2FyZHNcbiAgICBpZiAodGVtcGxhdGUuaXNTY2FsaW5nQm9zcykge1xuICAgICAgcHJvZy5zY2FsaW5nQm9zc2VzRGVmZWF0ZWQgPSAocHJvZy5zY2FsaW5nQm9zc2VzRGVmZWF0ZWQgfHwgMCkgKyAxO1xuICAgICAgY29uc3QgdW5sb2NrT3JkZXIgPSBbJ3JpdmFsX2VjbGlwc2UnLCAnYXN0cmFsX3N1cGVybm92YSddO1xuICAgICAgY29uc3QgdG9VbmxvY2sgPSB1bmxvY2tPcmRlcltNYXRoLm1pbihwcm9nLnNjYWxpbmdCb3NzZXNEZWZlYXRlZCAtIDEsIHVubG9ja09yZGVyLmxlbmd0aCAtIDEpXTtcbiAgICAgIGlmICh0b1VubG9jayAmJiAhcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXModG9VbmxvY2spKSB7XG4gICAgICAgIHByb2cudW5sb2NrZWRDYXJkSWRzLnB1c2godG9VbmxvY2spO1xuICAgICAgICBwcm9nLmRlY2tDYXJkSWRzLnB1c2godG9VbmxvY2spO1xuICAgICAgICBjb25zdCBjRGVmID0gQ0FSRF9NQVBbdG9VbmxvY2tdO1xuICAgICAgICBpZiAoY0RlZikgbGluZXMucHVzaChgXHUyNjA1IFVOSVFVRSBCT1NTIFNQRUxMIFVOTE9DS0VEOiAke2NEZWYubmFtZX0hYCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKHRlbXBsYXRlLmlzRmluYWxCb3NzKSB7XG4gICAgICBwcm9nLmZpbmFsQm9zc0RlZmVhdGVkID0gdHJ1ZTtcbiAgICAgIGZvciAoY29uc3QgY2lkIG9mIHRlbXBsYXRlLnJld2FyZENhcmRJZHMgfHwgW10pIHtcbiAgICAgICAgaWYgKCFwcm9nLnVubG9ja2VkQ2FyZElkcy5pbmNsdWRlcyhjaWQpKSB7XG4gICAgICAgICAgcHJvZy51bmxvY2tlZENhcmRJZHMucHVzaChjaWQpO1xuICAgICAgICAgIHByb2cuZGVja0NhcmRJZHMucHVzaChjaWQpO1xuICAgICAgICAgIGNvbnN0IGNEZWYgPSBDQVJEX01BUFtjaWRdO1xuICAgICAgICAgIGlmIChjRGVmKSBsaW5lcy5wdXNoKGBcdTI2MDUgTEVHRU5EQVJZIFNPVkVSRUlHTiBTUEVMTCBVTkxPQ0tFRDogJHtjRGVmLm5hbWV9IWApO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gR2VhciBsb290IGRyb3AgKHJhcmVyIHNvIHBsYXllcnMgZ3JpbmQgJiBjcmFmdCB1cGdyYWRlcylcbiAgICBjb25zdCB1bm93bmVkRHJvcHMgPSB0ZW1wbGF0ZS5kcm9wR2Vhcklkcy5maWx0ZXIoKGlkKSA9PiAhcHJvZy5vd25lZEdlYXJJZHMuaW5jbHVkZXMoaWQpKTtcbiAgICBjb25zdCBnZWFyRHJvcENoYW5jZSA9IHRlbXBsYXRlLmlzRmluYWxCb3NzID8gMC42NSA6IHRlbXBsYXRlLmlzQm9zcyA/IDAuNDUgOiAwLjI7XG4gICAgaWYgKHVub3duZWREcm9wcy5sZW5ndGggPiAwICYmIE1hdGgucmFuZG9tKCkgPCBnZWFyRHJvcENoYW5jZSkge1xuICAgICAgY29uc3QgZHJvcElkID0gdW5vd25lZERyb3BzW01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIHVub3duZWREcm9wcy5sZW5ndGgpXTtcbiAgICAgIHByb2cub3duZWRHZWFySWRzLnB1c2goZHJvcElkKTtcbiAgICAgIGNvbnN0IGdlYXIgPSBHRUFSX01BUFtkcm9wSWRdO1xuICAgICAgaWYgKGdlYXIpIHtcbiAgICAgICAgbGluZXMucHVzaChgXHUyNzI2IExvb3QgRHJvcDogJHtnZWFyLm5hbWV9ICgke2dlYXIucmFyaXR5fSAke2dlYXIuc2xvdH0pIWApO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFBsYXllciBMZXZlbCBVcCAmIEF1dG9tYXRpYyBMZXZlbC1Mb2NrZWQgU3BlbGwgQ2FyZCBVbmxvY2tzXG4gICAgbGV0IGxldmVsZWRVcCA9IGZhbHNlO1xuICAgIHdoaWxlIChwcm9nLnhwID49IHByb2cueHBUb05leHQpIHtcbiAgICAgIHByb2cueHAgLT0gcHJvZy54cFRvTmV4dDtcbiAgICAgIHByb2cubGV2ZWwgKz0gMTtcbiAgICAgIHByb2cueHBUb05leHQgPSBNYXRoLnJvdW5kKHByb2cueHBUb05leHQgKiAxLjY1KTtcbiAgICAgIGxldmVsZWRVcCA9IHRydWU7XG5cbiAgICAgIGZvciAoY29uc3QgYyBvZiBTUEVMTF9DQVJEUykge1xuICAgICAgICBpZiAoIWMudW5sb2NrU291cmNlICYmIGMudW5sb2NrTGV2ZWwgPD0gcHJvZy5sZXZlbCAmJiAhcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoYy5pZCkpIHtcbiAgICAgICAgICBwcm9nLnVubG9ja2VkQ2FyZElkcy5wdXNoKGMuaWQpO1xuICAgICAgICAgIGxpbmVzLnB1c2goYFx1MjcyNiBMZXZlbCAke3Byb2cubGV2ZWx9IFNwZWxsIFVubG9ja2VkOiAke2MubmFtZX0gKCR7U0NIT09MX0lORk9bYy5zY2hvb2xdLm5hbWV9KSFgKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGNvbnN0IHVwZGF0ZWRTdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyhwcm9nKTtcbiAgICBpZiAobGV2ZWxlZFVwKSB7XG4gICAgICBwcm9nLmhwID0gdXBkYXRlZFN0YXRzLm1heEhwO1xuICAgICAgbGluZXMucHVzaChgXHUyNjA1IExFVkVMIFVQISBZb3UgYXJlIG5vdyBMZXZlbCAke3Byb2cubGV2ZWx9IChNYXggSFAgJHt1cGRhdGVkU3RhdHMubWF4SHB9KSFgKTtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdsZXZlbF91cCcpO1xuICAgIH0gZWxzZSB7XG4gICAgICBwcm9nLmhwID0gTWF0aC5taW4odXBkYXRlZFN0YXRzLm1heEhwLCBwcm9nLmhwICsgTWF0aC5yb3VuZCh1cGRhdGVkU3RhdHMubWF4SHAgKiAwLjEpKTtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdxdWVzdF9jb21wbGV0ZScpO1xuICAgIH1cblxuICAgIC8vIFF1ZXN0IHByb2dyZXNzXG4gICAgZm9yIChjb25zdCBxIG9mIFFVRVNUX0RFRlMpIHtcbiAgICAgIGNvbnN0IHFwID0gcHJvZy5xdWVzdHNbcS5pZF07XG4gICAgICBpZiAocXAgJiYgcXAuc3RhdHVzID09PSAnYWN0aXZlJykge1xuICAgICAgICBpZiAoXG4gICAgICAgICAgKHEub2JqZWN0aXZlVHlwZSA9PT0gJ2RlZmVhdF9lbmVteScgfHwgcS5vYmplY3RpdmVUeXBlID09PSAnZGVmZWF0X2Jvc3MnKSAmJlxuICAgICAgICAgIHEudGFyZ2V0SWQgPT09IHRlbXBsYXRlLmlkXG4gICAgICAgICkge1xuICAgICAgICAgIHFwLmNvdW50ID0gTWF0aC5taW4ocS50YXJnZXRDb3VudCwgcXAuY291bnQgKyAxKTtcbiAgICAgICAgICBpZiAocXAuY291bnQgPj0gcS50YXJnZXRDb3VudCkge1xuICAgICAgICAgICAgcXAuc3RhdHVzID0gJ2NvbXBsZXRlZCc7XG4gICAgICAgICAgICBsaW5lcy5wdXNoKGBcdTI3MTMgUXVlc3QgUmVhZHkgdG8gVHVybiBJbjogJHtxLnRpdGxlfSFgKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBzdC5hY3RpdmUgPSBmYWxzZTtcbiAgICB0aGlzLnN0YXRlID0gbnVsbDtcbiAgICB0aGlzLmNiLm9uQmF0dGxlRmluaXNoZWQodHJ1ZSwgbGluZXMpO1xuICB9XG5cbiAgcHJpdmF0ZSBmaW5pc2hEZWZlYXQocHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIGNvbnN0IHN0YXRzID0gY29tcHV0ZVBsYXllclN0YXRzKHByb2cpO1xuICAgIHByb2cuaHAgPSBzdGF0cy5tYXhIcDtcbiAgICBjb25zdCBsaW5lcyA9IFtcbiAgICAgIGBZb3Ugd2VyZSBvdmVyd2hlbG1lZCBieSAke3N0LmVuZW1pZXNbMF0ubmFtZX0hYCxcbiAgICAgICdUaGUgQXN0cmFsIFNwaXJlIHJldHVybnMgeW91IHNhZmVseSB0byB0aGUgQ291cnR5YXJkIHdpdGggcmVzdG9yZWQgSGVhbHRoLicsXG4gICAgICAnVHJhaW4geW91ciBjb21wYW5pb24gYXQgdGhlIFBldCBQYXZpbGlvbiwgZXF1aXAgc3Ryb25nZXIgZ2Vhciwgb3IgcmVmaW5lIHlvdXIgU3BlbGwgRGVjayBiZWZvcmUgdHJ5aW5nIGFnYWluLicsXG4gICAgXTtcbiAgICBzdC5hY3RpdmUgPSBmYWxzZTtcbiAgICB0aGlzLnN0YXRlID0gbnVsbDtcbiAgICB0aGlzLmNiLm9uQmF0dGxlRmluaXNoZWQoZmFsc2UsIGxpbmVzKTtcbiAgfVxuXG4gIHByaXZhdGUgZHJhd1RvSGFuZCh0YXJnZXRTaXplOiBudW1iZXIpOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIHdoaWxlIChzdC5oYW5kLmxlbmd0aCA8IHRhcmdldFNpemUpIHtcbiAgICAgIGlmIChzdC5kcmF3UGlsZS5sZW5ndGggPT09IDApIHtcbiAgICAgICAgaWYgKHN0LmRpc2NhcmRQaWxlLmxlbmd0aCA9PT0gMCkgYnJlYWs7XG4gICAgICAgIHN0LmRyYXdQaWxlID0gWy4uLnN0LmRpc2NhcmRQaWxlXTtcbiAgICAgICAgc3QuZGlzY2FyZFBpbGUgPSBbXTtcbiAgICAgICAgdGhpcy5zaHVmZmxlKHN0LmRyYXdQaWxlKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IG5leHQgPSBzdC5kcmF3UGlsZS5wb3AoKTtcbiAgICAgIGlmIChuZXh0KSBzdC5oYW5kLnB1c2gobmV4dCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByb2xsUGlwKHBvd2VyQ2hhbmNlOiBudW1iZXIpOiB7IHBvd2VyOiBib29sZWFuIH0ge1xuICAgIHJldHVybiB7IHBvd2VyOiBNYXRoLnJhbmRvbSgpICogMTAwIDwgcG93ZXJDaGFuY2UgfTtcbiAgfVxuXG4gIHByaXZhdGUgc2h1ZmZsZShhcnI6IHN0cmluZ1tdKTogdm9pZCB7XG4gICAgZm9yIChsZXQgaSA9IGFyci5sZW5ndGggLSAxOyBpID4gMDsgaS0tKSB7XG4gICAgICBjb25zdCBqID0gTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogKGkgKyAxKSk7XG4gICAgICBbYXJyW2ldLCBhcnJbal1dID0gW2FycltqXSwgYXJyW2ldXTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHNjaGVkdWxlKGRlbGF5OiBudW1iZXIsIGZuOiAoKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgdGhpcy5hY3Rpb25UaW1lciA9IGRlbGF5O1xuICAgIHRoaXMucGVuZGluZ0FjdGlvbiA9IGZuO1xuICB9XG59XG4iLCAiaW1wb3J0IHsgTWluaWdhbWVJZCwgTWluaWdhbWVSYW5rIH0gZnJvbSAnLi90eXBlcyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgTWluaWdhbWVSZXN1bHQge1xuICBtaW5pZ2FtZUlkOiBNaW5pZ2FtZUlkO1xuICBzY29yZTogbnVtYmVyO1xuICByYW5rOiBNaW5pZ2FtZVJhbms7XG4gIG11bHRpcGxpZXI6IG51bWJlcjtcbiAgc3RhdEZvY3VzOiAncG93ZXInIHwgJ2d1YXJkJyB8ICdjcml0JyB8ICdwaXAnO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIE1pbmlnYW1lTWV0YSB7XG4gIGlkOiBNaW5pZ2FtZUlkO1xuICB0aXRsZTogc3RyaW5nO1xuICBzdWJ0aXRsZTogc3RyaW5nO1xuICBzdGF0Rm9jdXM6ICdwb3dlcicgfCAnZ3VhcmQnIHwgJ2NyaXQnIHwgJ3BpcCc7XG4gIHN0YXRMYWJlbDogc3RyaW5nO1xuICBjb250cm9sc0hpbnQ6IHN0cmluZztcbiAgYWNjZW50OiBzdHJpbmc7XG59XG5cbmV4cG9ydCBjb25zdCBQRVRfTUlOSUdBTUVTOiBNaW5pZ2FtZU1ldGFbXSA9IFtcbiAge1xuICAgIGlkOiAncnVuZV9jYXRjaCcsXG4gICAgdGl0bGU6ICdSdW5lIENhdGNoJyxcbiAgICBzdWJ0aXRsZTogJ0d1aWRlIHlvdXIgZmFtaWxpYXIgdG8gY2F0Y2ggZmFsbGluZyBlbGVtZW50YWwgcnVuZXMgd2hpbGUgZG9kZ2luZyBkYXJrIHZvaWQgc3BhcmtzIScsXG4gICAgc3RhdEZvY3VzOiAncG93ZXInLFxuICAgIHN0YXRMYWJlbDogJytCb251cyBQb3dlciAmIEd1YXJkJyxcbiAgICBjb250cm9sc0hpbnQ6ICdEcmFnIC8gTW91c2Ugb3IgQS9EIC8gQXJyb3dzJyxcbiAgICBhY2NlbnQ6ICcjZmY2YjM1JyxcbiAgfSxcbiAge1xuICAgIGlkOiAnYXN0cmFsX2RhbmNlJyxcbiAgICB0aXRsZTogJ0FzdHJhbCBEYW5jZScsXG4gICAgc3VidGl0bGU6ICdXYXRjaCB0aGUgNCBlbGVtZW50YWwgY3J5c3RhbHMgY2hpbWUsIHRoZW4gbWlycm9yIHRoZSBkYW5jZSBzZXF1ZW5jZSB3aXRoIHlvdXIgZmFtaWxpYXIhJyxcbiAgICBzdGF0Rm9jdXM6ICdwaXAnLFxuICAgIHN0YXRMYWJlbDogJytCb251cyBQaXAgTWFzdGVyeSAmIFBvd2VyJyxcbiAgICBjb250cm9sc0hpbnQ6ICdUYXAgLyBDbGljayBPcmJzIG9yIEtleXMgMVx1MjAxMzQnLFxuICAgIGFjY2VudDogJyNiMzY2ZmYnLFxuICB9LFxuICB7XG4gICAgaWQ6ICd0YXJnZXRfZGFzaCcsXG4gICAgdGl0bGU6ICdUYXJnZXQgRGFzaCcsXG4gICAgc3VidGl0bGU6ICdUYXAgZ2xvd2luZyBhcmNhbmUgcmluZ3MgdG8gZGFzaCB5b3VyIGZhbWlsaWFyIHRocm91Z2ggdGFyZ2V0cyBiZWZvcmUgdGhleSBmYWRlLiBBdm9pZCBtaW5lcyEnLFxuICAgIHN0YXRGb2N1czogJ2NyaXQnLFxuICAgIHN0YXRMYWJlbDogJytCb251cyBDcml0ICYgR3VhcmQnLFxuICAgIGNvbnRyb2xzSGludDogJ0NsaWNrIC8gVGFwIEdsb3dpbmcgVGFyZ2V0cycsXG4gICAgYWNjZW50OiAnIzRjYzlmMCcsXG4gIH0sXG5dO1xuXG5pbnRlcmZhY2UgUGFydGljbGUge1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgdng6IG51bWJlcjtcbiAgdnk6IG51bWJlcjtcbiAgbGlmZTogbnVtYmVyO1xuICBtYXhMaWZlOiBudW1iZXI7XG4gIGNvbG9yOiBzdHJpbmc7XG4gIHNpemU6IG51bWJlcjtcbn1cblxuZXhwb3J0IGNsYXNzIFBldE1pbmlnYW1lUnVubmVyIHtcbiAgcHJpdmF0ZSBjYW52YXM6IEhUTUxDYW52YXNFbGVtZW50O1xuICBwcml2YXRlIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJEO1xuICBwcml2YXRlIG1pbmlnYW1lSWQ6IE1pbmlnYW1lSWQ7XG4gIHByaXZhdGUgcGV0TmFtZTogc3RyaW5nO1xuICBwcml2YXRlIG9uU2Z4OiAoa2V5OiBzdHJpbmcpID0+IHZvaWQ7XG4gIHByaXZhdGUgb25GaW5pc2g6IChyZXN1bHQ6IE1pbmlnYW1lUmVzdWx0KSA9PiB2b2lkO1xuXG4gIHByaXZhdGUgcmFmSWQ6IG51bWJlciB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIGxhc3RUaW1lID0gMDtcbiAgcHJpdmF0ZSBkaXNwb3NlZCA9IGZhbHNlO1xuICBwcml2YXRlIGZpbmlzaGVkID0gZmFsc2U7XG5cbiAgcHJpdmF0ZSB3aWR0aCA9IDU2MDtcbiAgcHJpdmF0ZSBoZWlnaHQgPSAzMjA7XG4gIHByaXZhdGUgc2NvcmUgPSAwO1xuICBwcml2YXRlIHRpbWVMZWZ0ID0gMjA7XG4gIHByaXZhdGUgYW5pbVRpbWUgPSAwO1xuICBwcml2YXRlIHBhcnRpY2xlczogUGFydGljbGVbXSA9IFtdO1xuXG4gIC8vIFNoYXJlZCBmYW1pbGlhciBwb3NpdGlvblxuICBwcml2YXRlIHBldFggPSAyODA7XG4gIHByaXZhdGUgcGV0WSA9IDI1MDtcbiAgcHJpdmF0ZSBwZXRUYXJnZXRYID0gMjgwO1xuICBwcml2YXRlIHBldFRhcmdldFkgPSAyNTA7XG4gIHByaXZhdGUga2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuXG4gIC8vIFJ1bmUgQ2F0Y2ggc3RhdGVcbiAgcHJpdmF0ZSBmYWxsaW5nSXRlbXM6IEFycmF5PHtcbiAgICB4OiBudW1iZXI7XG4gICAgeTogbnVtYmVyO1xuICAgIHZ5OiBudW1iZXI7XG4gICAgcjogbnVtYmVyO1xuICAgIGtpbmQ6ICdydW5lJyB8ICdnb2xkJyB8ICdoYXphcmQnO1xuICAgIGNvbG9yOiBzdHJpbmc7XG4gICAgcm90OiBudW1iZXI7XG4gIH0+ID0gW107XG4gIHByaXZhdGUgc3Bhd25UaW1lciA9IDA7XG4gIHByaXZhdGUgc3RyZWFrID0gMDtcblxuICAvLyBBc3RyYWwgRGFuY2Ugc3RhdGVcbiAgcHJpdmF0ZSBkYW5jZU9yYnMgPSBbXG4gICAgeyB4OiAxNDAsIHk6IDExNSwgY29sb3I6ICcjZmY2YjM1JywgbGFiZWw6ICcxJywgZmxhc2g6IDAgfSxcbiAgICB7IHg6IDQyMCwgeTogMTE1LCBjb2xvcjogJyM0Y2M5ZjAnLCBsYWJlbDogJzInLCBmbGFzaDogMCB9LFxuICAgIHsgeDogMTQwLCB5OiAyMzUsIGNvbG9yOiAnI2IzNjZmZicsIGxhYmVsOiAnMycsIGZsYXNoOiAwIH0sXG4gICAgeyB4OiA0MjAsIHk6IDIzNSwgY29sb3I6ICcjNGFkZTgwJywgbGFiZWw6ICc0JywgZmxhc2g6IDAgfSxcbiAgXTtcbiAgcHJpdmF0ZSBkYW5jZVJvdW5kID0gMTtcbiAgcHJpdmF0ZSBkYW5jZVNlcXVlbmNlOiBudW1iZXJbXSA9IFtdO1xuICBwcml2YXRlIGRhbmNlU2hvd0lkeCA9IDA7XG4gIHByaXZhdGUgZGFuY2VTaG93VGltZXIgPSAwLjc7XG4gIHByaXZhdGUgZGFuY2VQaGFzZTogJ3Nob3dpbmcnIHwgJ2lucHV0JyB8ICdzdWNjZXNzJyA9ICdzaG93aW5nJztcbiAgcHJpdmF0ZSBkYW5jZUlucHV0SWR4ID0gMDtcbiAgcHJpdmF0ZSBkYW5jZU1pc3Rha2VzID0gMDtcbiAgcHJpdmF0ZSBkYW5jZUJhbm5lciA9ICdXYXRjaCB0aGUgcnVuZXMuLi4nO1xuXG4gIC8vIFRhcmdldCBEYXNoIHN0YXRlXG4gIHByaXZhdGUgZGFzaFRhcmdldHM6IEFycmF5PHtcbiAgICB4OiBudW1iZXI7XG4gICAgeTogbnVtYmVyO1xuICAgIHI6IG51bWJlcjtcbiAgICBsaWZlOiBudW1iZXI7XG4gICAgbWF4TGlmZTogbnVtYmVyO1xuICAgIGlzTWluZTogYm9vbGVhbjtcbiAgICBjb2xvcjogc3RyaW5nO1xuICB9PiA9IFtdO1xuICBwcml2YXRlIGRhc2hTcGF3blRpbWVyID0gMDtcbiAgcHJpdmF0ZSBkYXNoVHJhaWw6IEFycmF5PHsgeDogbnVtYmVyOyB5OiBudW1iZXI7IGFscGhhOiBudW1iZXIgfT4gPSBbXTtcblxuICAvLyBCb3VuZCBldmVudCBsaXN0ZW5lcnMgZm9yIGNsZWFuIHRlYXJkb3duXG4gIHByaXZhdGUgYm91bmRLZXlEb3duOiAoZTogS2V5Ym9hcmRFdmVudCkgPT4gdm9pZDtcbiAgcHJpdmF0ZSBib3VuZEtleVVwOiAoZTogS2V5Ym9hcmRFdmVudCkgPT4gdm9pZDtcbiAgcHJpdmF0ZSBib3VuZFBvaW50ZXJNb3ZlOiAoZTogUG9pbnRlckV2ZW50KSA9PiB2b2lkO1xuICBwcml2YXRlIGJvdW5kUG9pbnRlckRvd246IChlOiBQb2ludGVyRXZlbnQpID0+IHZvaWQ7XG5cbiAgY29uc3RydWN0b3IoXG4gICAgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCxcbiAgICBtaW5pZ2FtZUlkOiBNaW5pZ2FtZUlkLFxuICAgIHBldE5hbWU6IHN0cmluZyxcbiAgICBvblNmeDogKGtleTogc3RyaW5nKSA9PiB2b2lkLFxuICAgIG9uRmluaXNoOiAocmVzdWx0OiBNaW5pZ2FtZVJlc3VsdCkgPT4gdm9pZFxuICApIHtcbiAgICB0aGlzLmNhbnZhcyA9IGNhbnZhcztcbiAgICB0aGlzLmN0eCA9IGNhbnZhcy5nZXRDb250ZXh0KCcyZCcpITtcbiAgICB0aGlzLm1pbmlnYW1lSWQgPSBtaW5pZ2FtZUlkO1xuICAgIHRoaXMucGV0TmFtZSA9IHBldE5hbWU7XG4gICAgdGhpcy5vblNmeCA9IG9uU2Z4O1xuICAgIHRoaXMub25GaW5pc2ggPSBvbkZpbmlzaDtcblxuICAgIHRoaXMuY2FudmFzLndpZHRoID0gdGhpcy53aWR0aDtcbiAgICB0aGlzLmNhbnZhcy5oZWlnaHQgPSB0aGlzLmhlaWdodDtcblxuICAgIHRoaXMuYm91bmRLZXlEb3duID0gKGUpID0+IHRoaXMuaGFuZGxlS2V5RG93bihlKTtcbiAgICB0aGlzLmJvdW5kS2V5VXAgPSAoZSkgPT4gdGhpcy5rZXlzLmRlbGV0ZShlLmNvZGUpO1xuICAgIHRoaXMuYm91bmRQb2ludGVyTW92ZSA9IChlKSA9PiB0aGlzLmhhbmRsZVBvaW50ZXJNb3ZlKGUpO1xuICAgIHRoaXMuYm91bmRQb2ludGVyRG93biA9IChlKSA9PiB0aGlzLmhhbmRsZVBvaW50ZXJEb3duKGUpO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCB0aGlzLmJvdW5kS2V5RG93bik7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleXVwJywgdGhpcy5ib3VuZEtleVVwKTtcbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIHRoaXMuYm91bmRQb2ludGVyTW92ZSk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLmJvdW5kUG9pbnRlckRvd24pO1xuXG4gICAgdGhpcy5pbml0R2FtZSgpO1xuICAgIHRoaXMubGFzdFRpbWUgPSBwZXJmb3JtYW5jZS5ub3coKTtcbiAgICB0aGlzLnJhZklkID0gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCh0KSA9PiB0aGlzLmxvb3AodCkpO1xuICB9XG5cbiAgcHVibGljIGRpc3Bvc2UoKTogdm9pZCB7XG4gICAgdGhpcy5kaXNwb3NlZCA9IHRydWU7XG4gICAgaWYgKHRoaXMucmFmSWQgIT09IG51bGwpIGNhbmNlbEFuaW1hdGlvbkZyYW1lKHRoaXMucmFmSWQpO1xuICAgIHdpbmRvdy5yZW1vdmVFdmVudExpc3RlbmVyKCdrZXlkb3duJywgdGhpcy5ib3VuZEtleURvd24pO1xuICAgIHdpbmRvdy5yZW1vdmVFdmVudExpc3RlbmVyKCdrZXl1cCcsIHRoaXMuYm91bmRLZXlVcCk7XG4gICAgdGhpcy5jYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcm1vdmUnLCB0aGlzLmJvdW5kUG9pbnRlck1vdmUpO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgdGhpcy5ib3VuZFBvaW50ZXJEb3duKTtcbiAgfVxuXG4gIHByaXZhdGUgaW5pdEdhbWUoKTogdm9pZCB7XG4gICAgdGhpcy5zY29yZSA9IDA7XG4gICAgdGhpcy5wYXJ0aWNsZXMgPSBbXTtcbiAgICBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAncnVuZV9jYXRjaCcpIHtcbiAgICAgIHRoaXMudGltZUxlZnQgPSAyMDtcbiAgICAgIHRoaXMucGV0WCA9IHRoaXMud2lkdGggLyAyO1xuICAgICAgdGhpcy5wZXRZID0gdGhpcy5oZWlnaHQgLSA0NjtcbiAgICAgIHRoaXMucGV0VGFyZ2V0WCA9IHRoaXMucGV0WDtcbiAgICAgIHRoaXMuZmFsbGluZ0l0ZW1zID0gW107XG4gICAgICB0aGlzLnNwYXduVGltZXIgPSAwLjI1O1xuICAgICAgdGhpcy5zdHJlYWsgPSAwO1xuICAgIH0gZWxzZSBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAnYXN0cmFsX2RhbmNlJykge1xuICAgICAgdGhpcy50aW1lTGVmdCA9IDM1O1xuICAgICAgdGhpcy5wZXRYID0gdGhpcy53aWR0aCAvIDI7XG4gICAgICB0aGlzLnBldFkgPSB0aGlzLmhlaWdodCAvIDIgKyAxMjtcbiAgICAgIHRoaXMucGV0VGFyZ2V0WCA9IHRoaXMucGV0WDtcbiAgICAgIHRoaXMucGV0VGFyZ2V0WSA9IHRoaXMucGV0WTtcbiAgICAgIHRoaXMuZGFuY2VSb3VuZCA9IDE7XG4gICAgICB0aGlzLmRhbmNlTWlzdGFrZXMgPSAwO1xuICAgICAgdGhpcy5zdGFydERhbmNlUm91bmQoMSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMudGltZUxlZnQgPSAxODtcbiAgICAgIHRoaXMucGV0WCA9IHRoaXMud2lkdGggLyAyO1xuICAgICAgdGhpcy5wZXRZID0gdGhpcy5oZWlnaHQgLyAyO1xuICAgICAgdGhpcy5wZXRUYXJnZXRYID0gdGhpcy5wZXRYO1xuICAgICAgdGhpcy5wZXRUYXJnZXRZID0gdGhpcy5wZXRZO1xuICAgICAgdGhpcy5kYXNoVGFyZ2V0cyA9IFtdO1xuICAgICAgdGhpcy5kYXNoVHJhaWwgPSBbXTtcbiAgICAgIHRoaXMuZGFzaFNwYXduVGltZXIgPSAwLjI7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGFydERhbmNlUm91bmQocm91bmQ6IG51bWJlcik6IHZvaWQge1xuICAgIHRoaXMuZGFuY2VSb3VuZCA9IHJvdW5kO1xuICAgIGNvbnN0IGxlbiA9IDIgKyByb3VuZDsgLy8gUm91bmQgMTogMywgUm91bmQgMjogNCwgUm91bmQgMzogNVxuICAgIHRoaXMuZGFuY2VTZXF1ZW5jZSA9IFtdO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGVuOyBpKyspIHtcbiAgICAgIHRoaXMuZGFuY2VTZXF1ZW5jZS5wdXNoKE1hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIDQpKTtcbiAgICB9XG4gICAgdGhpcy5kYW5jZVBoYXNlID0gJ3Nob3dpbmcnO1xuICAgIHRoaXMuZGFuY2VTaG93SWR4ID0gMDtcbiAgICB0aGlzLmRhbmNlU2hvd1RpbWVyID0gMC41NTtcbiAgICB0aGlzLmRhbmNlSW5wdXRJZHggPSAwO1xuICAgIHRoaXMuZGFuY2VCYW5uZXIgPSBgUm91bmQgJHtyb3VuZH0vMyBcdTIwMTQgV2F0Y2ggdGhlIHNlcXVlbmNlIWA7XG4gICAgdGhpcy5wZXRUYXJnZXRYID0gdGhpcy53aWR0aCAvIDI7XG4gICAgdGhpcy5wZXRUYXJnZXRZID0gdGhpcy5oZWlnaHQgLyAyICsgMTI7XG4gIH1cblxuICBwcml2YXRlIGdldENhbnZhc0Nvb3JkcyhlOiBQb2ludGVyRXZlbnQpOiB7IHg6IG51bWJlcjsgeTogbnVtYmVyIH0ge1xuICAgIGNvbnN0IHJlY3QgPSB0aGlzLmNhbnZhcy5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICByZXR1cm4ge1xuICAgICAgeDogKChlLmNsaWVudFggLSByZWN0LmxlZnQpIC8gTWF0aC5tYXgoMSwgcmVjdC53aWR0aCkpICogdGhpcy53aWR0aCxcbiAgICAgIHk6ICgoZS5jbGllbnRZIC0gcmVjdC50b3ApIC8gTWF0aC5tYXgoMSwgcmVjdC5oZWlnaHQpKSAqIHRoaXMuaGVpZ2h0LFxuICAgIH07XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZUtleURvd24oZTogS2V5Ym9hcmRFdmVudCk6IHZvaWQge1xuICAgIHRoaXMua2V5cy5hZGQoZS5jb2RlKTtcbiAgICBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAnYXN0cmFsX2RhbmNlJyAmJiB0aGlzLmRhbmNlUGhhc2UgPT09ICdpbnB1dCcpIHtcbiAgICAgIGlmIChlLmNvZGUgPT09ICdEaWdpdDEnKSB0aGlzLnRyaWdnZXJEYW5jZU9yYigwKTtcbiAgICAgIGVsc2UgaWYgKGUuY29kZSA9PT0gJ0RpZ2l0MicpIHRoaXMudHJpZ2dlckRhbmNlT3JiKDEpO1xuICAgICAgZWxzZSBpZiAoZS5jb2RlID09PSAnRGlnaXQzJykgdGhpcy50cmlnZ2VyRGFuY2VPcmIoMik7XG4gICAgICBlbHNlIGlmIChlLmNvZGUgPT09ICdEaWdpdDQnKSB0aGlzLnRyaWdnZXJEYW5jZU9yYigzKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZVBvaW50ZXJNb3ZlKGU6IFBvaW50ZXJFdmVudCk6IHZvaWQge1xuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgY29uc3QgcG9zID0gdGhpcy5nZXRDYW52YXNDb29yZHMoZSk7XG4gICAgICB0aGlzLnBldFRhcmdldFggPSBNYXRoLm1heCgzMiwgTWF0aC5taW4odGhpcy53aWR0aCAtIDMyLCBwb3MueCkpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgaGFuZGxlUG9pbnRlckRvd24oZTogUG9pbnRlckV2ZW50KTogdm9pZCB7XG4gICAgaWYgKHRoaXMuZmluaXNoZWQpIHJldHVybjtcbiAgICBjb25zdCBwb3MgPSB0aGlzLmdldENhbnZhc0Nvb3JkcyhlKTtcblxuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgdGhpcy5wZXRUYXJnZXRYID0gTWF0aC5tYXgoMzIsIE1hdGgubWluKHRoaXMud2lkdGggLSAzMiwgcG9zLngpKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ2FzdHJhbF9kYW5jZScgJiYgdGhpcy5kYW5jZVBoYXNlID09PSAnaW5wdXQnKSB7XG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRoaXMuZGFuY2VPcmJzLmxlbmd0aDsgaSsrKSB7XG4gICAgICAgIGNvbnN0IG9yYiA9IHRoaXMuZGFuY2VPcmJzW2ldO1xuICAgICAgICBpZiAoTWF0aC5oeXBvdChwb3MueCAtIG9yYi54LCBwb3MueSAtIG9yYi55KSA8PSA0NCkge1xuICAgICAgICAgIHRoaXMudHJpZ2dlckRhbmNlT3JiKGkpO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfSBlbHNlIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICd0YXJnZXRfZGFzaCcpIHtcbiAgICAgIHRoaXMuaGFuZGxlRGFzaFRhcChwb3MueCwgcG9zLnkpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgdHJpZ2dlckRhbmNlT3JiKG9yYklkeDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3Qgb3JiID0gdGhpcy5kYW5jZU9yYnNbb3JiSWR4XTtcbiAgICBvcmIuZmxhc2ggPSAwLjQ1O1xuICAgIHRoaXMucGV0VGFyZ2V0WCA9IG9yYi54O1xuICAgIHRoaXMucGV0VGFyZ2V0WSA9IG9yYi55O1xuXG4gICAgaWYgKHRoaXMuZGFuY2VTZXF1ZW5jZVt0aGlzLmRhbmNlSW5wdXRJZHhdID09PSBvcmJJZHgpIHtcbiAgICAgIHRoaXMuc2NvcmUgKz0gMjI7XG4gICAgICB0aGlzLnNwYXduUGFydGljbGVzKG9yYi54LCBvcmIueSwgb3JiLmNvbG9yLCAxNCk7XG4gICAgICB0aGlzLm9uU2Z4KCdzaGFyZF9waWNrdXAnKTtcbiAgICAgIHRoaXMuZGFuY2VJbnB1dElkeCsrO1xuICAgICAgaWYgKHRoaXMuZGFuY2VJbnB1dElkeCA+PSB0aGlzLmRhbmNlU2VxdWVuY2UubGVuZ3RoKSB7XG4gICAgICAgIHRoaXMuc2NvcmUgKz0gMzUgKiB0aGlzLmRhbmNlUm91bmQ7XG4gICAgICAgIHRoaXMub25TZngoJ2xldmVsX3VwJyk7XG4gICAgICAgIGlmICh0aGlzLmRhbmNlUm91bmQgPj0gMykge1xuICAgICAgICAgIHRoaXMuc2NvcmUgKz0gTWF0aC5yb3VuZCh0aGlzLnRpbWVMZWZ0ICogMik7XG4gICAgICAgICAgdGhpcy5maW5pc2hHYW1lKCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5kYW5jZVBoYXNlID0gJ3N1Y2Nlc3MnO1xuICAgICAgICAgIHRoaXMuZGFuY2VCYW5uZXIgPSAnTWFnbmlmaWNlbnQhIE5leHQgcm91bmQuLi4nO1xuICAgICAgICAgIHRoaXMuZGFuY2VTaG93VGltZXIgPSAwLjg1O1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuZGFuY2VNaXN0YWtlcysrO1xuICAgICAgdGhpcy5zY29yZSA9IE1hdGgubWF4KDAsIHRoaXMuc2NvcmUgLSAxNSk7XG4gICAgICB0aGlzLnNwYXduUGFydGljbGVzKG9yYi54LCBvcmIueSwgJyNlZjQ0NDQnLCAxNCk7XG4gICAgICB0aGlzLm9uU2Z4KCdoaXRfaW1wYWN0Jyk7XG4gICAgICB0aGlzLmRhbmNlQmFubmVyID0gJ09vcHMhIFdhdGNoIGNsb3NlbHkgYWdhaW4uLi4nO1xuICAgICAgdGhpcy5kYW5jZVBoYXNlID0gJ3Nob3dpbmcnO1xuICAgICAgdGhpcy5kYW5jZVNob3dJZHggPSAwO1xuICAgICAgdGhpcy5kYW5jZVNob3dUaW1lciA9IDAuNzU7XG4gICAgICB0aGlzLmRhbmNlSW5wdXRJZHggPSAwO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgaGFuZGxlRGFzaFRhcCh4OiBudW1iZXIsIHk6IG51bWJlcik6IHZvaWQge1xuICAgIGxldCBoaXRJbmRleCA9IC0xO1xuICAgIGZvciAobGV0IGkgPSB0aGlzLmRhc2hUYXJnZXRzLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICBjb25zdCB0ID0gdGhpcy5kYXNoVGFyZ2V0c1tpXTtcbiAgICAgIGlmIChNYXRoLmh5cG90KHggLSB0LngsIHkgLSB0LnkpIDw9IHQuciArIDE0KSB7XG4gICAgICAgIGhpdEluZGV4ID0gaTtcbiAgICAgICAgYnJlYWs7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGhpdEluZGV4ID49IDApIHtcbiAgICAgIGNvbnN0IHQgPSB0aGlzLmRhc2hUYXJnZXRzLnNwbGljZShoaXRJbmRleCwgMSlbMF07XG4gICAgICAvLyBBZGQgZGFzaCB0cmFpbCBmcm9tIGN1cnJlbnQgcGV0IHBvcyB0byB0YXJnZXRcbiAgICAgIGZvciAobGV0IHMgPSAwOyBzIDwgNjsgcysrKSB7XG4gICAgICAgIGNvbnN0IGYgPSBzIC8gNjtcbiAgICAgICAgdGhpcy5kYXNoVHJhaWwucHVzaCh7XG4gICAgICAgICAgeDogdGhpcy5wZXRYICsgKHQueCAtIHRoaXMucGV0WCkgKiBmLFxuICAgICAgICAgIHk6IHRoaXMucGV0WSArICh0LnkgLSB0aGlzLnBldFkpICogZixcbiAgICAgICAgICBhbHBoYTogMC45IC0gZiAqIDAuNCxcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgICB0aGlzLnBldFggPSB0Lng7XG4gICAgICB0aGlzLnBldFkgPSB0Lnk7XG4gICAgICB0aGlzLnBldFRhcmdldFggPSB0Lng7XG4gICAgICB0aGlzLnBldFRhcmdldFkgPSB0Lnk7XG5cbiAgICAgIGlmICh0LmlzTWluZSkge1xuICAgICAgICB0aGlzLnNjb3JlID0gTWF0aC5tYXgoMCwgdGhpcy5zY29yZSAtIDIwKTtcbiAgICAgICAgdGhpcy5zcGF3blBhcnRpY2xlcyh0LngsIHQueSwgJyNlZjQ0NDQnLCAxOCk7XG4gICAgICAgIHRoaXMub25TZngoJ2hpdF9pbXBhY3QnKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGNvbnN0IHNwZWVkQm9udXMgPSBNYXRoLnJvdW5kKCh0LmxpZmUgLyB0Lm1heExpZmUpICogMTIpO1xuICAgICAgICB0aGlzLnNjb3JlICs9IDE4ICsgc3BlZWRCb251cztcbiAgICAgICAgdGhpcy5zcGF3blBhcnRpY2xlcyh0LngsIHQueSwgdC5jb2xvciwgMTgpO1xuICAgICAgICB0aGlzLm9uU2Z4KCdzaGFyZF9waWNrdXAnKTtcbiAgICAgIH1cbiAgICB9IGVsc2Uge1xuICAgICAgLy8gR2VudGxlIGZseSB0b3dhcmQgdGFwXG4gICAgICB0aGlzLnBldFRhcmdldFggPSBNYXRoLm1heCgyOCwgTWF0aC5taW4odGhpcy53aWR0aCAtIDI4LCB4KSk7XG4gICAgICB0aGlzLnBldFRhcmdldFkgPSBNYXRoLm1heCg1NCwgTWF0aC5taW4odGhpcy5oZWlnaHQgLSAyOCwgeSkpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25QYXJ0aWNsZXMoeDogbnVtYmVyLCB5OiBudW1iZXIsIGNvbG9yOiBzdHJpbmcsIGNvdW50OiBudW1iZXIpOiB2b2lkIHtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGNvdW50OyBpKyspIHtcbiAgICAgIGNvbnN0IGFuZyA9IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMjtcbiAgICAgIGNvbnN0IHNwZCA9IDQ1ICsgTWF0aC5yYW5kb20oKSAqIDEyMDtcbiAgICAgIHRoaXMucGFydGljbGVzLnB1c2goe1xuICAgICAgICB4LFxuICAgICAgICB5LFxuICAgICAgICB2eDogTWF0aC5jb3MoYW5nKSAqIHNwZCxcbiAgICAgICAgdnk6IE1hdGguc2luKGFuZykgKiBzcGQsXG4gICAgICAgIGxpZmU6IDAuNDUgKyBNYXRoLnJhbmRvbSgpICogMC4zLFxuICAgICAgICBtYXhMaWZlOiAwLjc1LFxuICAgICAgICBjb2xvcixcbiAgICAgICAgc2l6ZTogMi41ICsgTWF0aC5yYW5kb20oKSAqIDMuNSxcbiAgICAgIH0pO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgbG9vcChub3c6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICh0aGlzLmRpc3Bvc2VkKSByZXR1cm47XG4gICAgY29uc3QgZHQgPSBNYXRoLm1pbigwLjA1LCAobm93IC0gdGhpcy5sYXN0VGltZSkgLyAxMDAwKTtcbiAgICB0aGlzLmxhc3RUaW1lID0gbm93O1xuICAgIHRoaXMuYW5pbVRpbWUgKz0gZHQ7XG5cbiAgICBpZiAoIXRoaXMuZmluaXNoZWQpIHtcbiAgICAgIHRoaXMudXBkYXRlKGR0KTtcbiAgICB9XG4gICAgdGhpcy5yZW5kZXIoKTtcblxuICAgIGlmICghdGhpcy5kaXNwb3NlZCAmJiAhdGhpcy5maW5pc2hlZCkge1xuICAgICAgdGhpcy5yYWZJZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSgodCkgPT4gdGhpcy5sb29wKHQpKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZShkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgdGhpcy50aW1lTGVmdCA9IE1hdGgubWF4KDAsIHRoaXMudGltZUxlZnQgLSBkdCk7XG4gICAgaWYgKHRoaXMudGltZUxlZnQgPD0gMCkge1xuICAgICAgdGhpcy5maW5pc2hHYW1lKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gVXBkYXRlIHBhcnRpY2xlc1xuICAgIGZvciAobGV0IGkgPSB0aGlzLnBhcnRpY2xlcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgcCA9IHRoaXMucGFydGljbGVzW2ldO1xuICAgICAgcC5saWZlIC09IGR0O1xuICAgICAgaWYgKHAubGlmZSA8PSAwKSB7XG4gICAgICAgIHRoaXMucGFydGljbGVzLnNwbGljZShpLCAxKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHAueCArPSBwLnZ4ICogZHQ7XG4gICAgICAgIHAueSArPSBwLnZ5ICogZHQ7XG4gICAgICAgIHAudnggKj0gMC45NjtcbiAgICAgICAgcC52eSAqPSAwLjk2O1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgdGhpcy51cGRhdGVSdW5lQ2F0Y2goZHQpO1xuICAgIH0gZWxzZSBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAnYXN0cmFsX2RhbmNlJykge1xuICAgICAgdGhpcy51cGRhdGVBc3RyYWxEYW5jZShkdCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMudXBkYXRlVGFyZ2V0RGFzaChkdCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB1cGRhdGVSdW5lQ2F0Y2goZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IG1vdmVTcGQgPSAzNDA7XG4gICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleUEnKSB8fCB0aGlzLmtleXMuaGFzKCdBcnJvd0xlZnQnKSkge1xuICAgICAgdGhpcy5wZXRUYXJnZXRYID0gTWF0aC5tYXgoMzIsIHRoaXMucGV0VGFyZ2V0WCAtIG1vdmVTcGQgKiBkdCk7XG4gICAgfVxuICAgIGlmICh0aGlzLmtleXMuaGFzKCdLZXlEJykgfHwgdGhpcy5rZXlzLmhhcygnQXJyb3dSaWdodCcpKSB7XG4gICAgICB0aGlzLnBldFRhcmdldFggPSBNYXRoLm1pbih0aGlzLndpZHRoIC0gMzIsIHRoaXMucGV0VGFyZ2V0WCArIG1vdmVTcGQgKiBkdCk7XG4gICAgfVxuICAgIHRoaXMucGV0WCArPSAodGhpcy5wZXRUYXJnZXRYIC0gdGhpcy5wZXRYKSAqIE1hdGgubWluKDEsIGR0ICogMTUpO1xuXG4gICAgdGhpcy5zcGF3blRpbWVyIC09IGR0O1xuICAgIGlmICh0aGlzLnNwYXduVGltZXIgPD0gMCkge1xuICAgICAgdGhpcy5zcGF3blRpbWVyID0gMC40MiArIE1hdGgucmFuZG9tKCkgKiAwLjI4O1xuICAgICAgY29uc3Qgcm9sbCA9IE1hdGgucmFuZG9tKCk7XG4gICAgICBjb25zdCBraW5kID0gcm9sbCA8IDAuMjQgPyAnaGF6YXJkJyA6IHJvbGwgPCAwLjQyID8gJ2dvbGQnIDogJ3J1bmUnO1xuICAgICAgY29uc3QgY29sb3JzID0gWycjNGNjOWYwJywgJyM0YWRlODAnLCAnI2IzNjZmZicsICcjZmY2YjM1J107XG4gICAgICB0aGlzLmZhbGxpbmdJdGVtcy5wdXNoKHtcbiAgICAgICAgeDogMzQgKyBNYXRoLnJhbmRvbSgpICogKHRoaXMud2lkdGggLSA2OCksXG4gICAgICAgIHk6IC0xOCxcbiAgICAgICAgdnk6IGtpbmQgPT09ICdnb2xkJyA/IDE3NSA6IGtpbmQgPT09ICdoYXphcmQnID8gMTU1IDogMTM1ICsgTWF0aC5yYW5kb20oKSAqIDQwLFxuICAgICAgICByOiBraW5kID09PSAnZ29sZCcgPyAxNCA6IDE2LFxuICAgICAgICBraW5kLFxuICAgICAgICBjb2xvcjoga2luZCA9PT0gJ2hhemFyZCcgPyAnI2VmNDQ0NCcgOiBraW5kID09PSAnZ29sZCcgPyAnI2Y0Y2M2YycgOiBjb2xvcnNbTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogY29sb3JzLmxlbmd0aCldLFxuICAgICAgICByb3Q6IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMixcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIGZvciAobGV0IGkgPSB0aGlzLmZhbGxpbmdJdGVtcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgaXQgPSB0aGlzLmZhbGxpbmdJdGVtc1tpXTtcbiAgICAgIGl0LnkgKz0gaXQudnkgKiBkdDtcbiAgICAgIGl0LnJvdCArPSBkdCAqIDIuNTtcblxuICAgICAgY29uc3QgZGlzdCA9IE1hdGguaHlwb3QoaXQueCAtIHRoaXMucGV0WCwgaXQueSAtIHRoaXMucGV0WSk7XG4gICAgICBpZiAoZGlzdCA8IGl0LnIgKyAyNCkge1xuICAgICAgICBpZiAoaXQua2luZCA9PT0gJ2hhemFyZCcpIHtcbiAgICAgICAgICB0aGlzLnN0cmVhayA9IDA7XG4gICAgICAgICAgdGhpcy5zY29yZSA9IE1hdGgubWF4KDAsIHRoaXMuc2NvcmUgLSAxNSk7XG4gICAgICAgICAgdGhpcy5zcGF3blBhcnRpY2xlcyhpdC54LCBpdC55LCAnI2VmNDQ0NCcsIDE2KTtcbiAgICAgICAgICB0aGlzLm9uU2Z4KCdoaXRfaW1wYWN0Jyk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5zdHJlYWsrKztcbiAgICAgICAgICBjb25zdCBiYXNlID0gaXQua2luZCA9PT0gJ2dvbGQnID8gMjQgOiAxMjtcbiAgICAgICAgICBjb25zdCBib251cyA9IE1hdGgubWluKDE4LCBNYXRoLmZsb29yKHRoaXMuc3RyZWFrIC8gMikgKiAzKTtcbiAgICAgICAgICB0aGlzLnNjb3JlICs9IGJhc2UgKyBib251cztcbiAgICAgICAgICB0aGlzLnNwYXduUGFydGljbGVzKGl0LngsIGl0LnksIGl0LmNvbG9yLCAxNCk7XG4gICAgICAgICAgdGhpcy5vblNmeCgnc2hhcmRfcGlja3VwJyk7XG4gICAgICAgIH1cbiAgICAgICAgdGhpcy5mYWxsaW5nSXRlbXMuc3BsaWNlKGksIDEpO1xuICAgICAgfSBlbHNlIGlmIChpdC55ID4gdGhpcy5oZWlnaHQgKyAyNCkge1xuICAgICAgICB0aGlzLmZhbGxpbmdJdGVtcy5zcGxpY2UoaSwgMSk7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB1cGRhdGVBc3RyYWxEYW5jZShkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgdGhpcy5wZXRYICs9ICh0aGlzLnBldFRhcmdldFggLSB0aGlzLnBldFgpICogTWF0aC5taW4oMSwgZHQgKiAxMCk7XG4gICAgdGhpcy5wZXRZICs9ICh0aGlzLnBldFRhcmdldFkgLSB0aGlzLnBldFkpICogTWF0aC5taW4oMSwgZHQgKiAxMCk7XG5cbiAgICBmb3IgKGNvbnN0IG9yYiBvZiB0aGlzLmRhbmNlT3Jicykge1xuICAgICAgaWYgKG9yYi5mbGFzaCA+IDApIG9yYi5mbGFzaCA9IE1hdGgubWF4KDAsIG9yYi5mbGFzaCAtIGR0KTtcbiAgICB9XG5cbiAgICBpZiAodGhpcy5kYW5jZVBoYXNlID09PSAnc2hvd2luZycpIHtcbiAgICAgIHRoaXMuZGFuY2VTaG93VGltZXIgLT0gZHQ7XG4gICAgICBpZiAodGhpcy5kYW5jZVNob3dUaW1lciA8PSAwKSB7XG4gICAgICAgIGlmICh0aGlzLmRhbmNlU2hvd0lkeCA8IHRoaXMuZGFuY2VTZXF1ZW5jZS5sZW5ndGgpIHtcbiAgICAgICAgICBjb25zdCBvcmJJZHggPSB0aGlzLmRhbmNlU2VxdWVuY2VbdGhpcy5kYW5jZVNob3dJZHhdO1xuICAgICAgICAgIGNvbnN0IG9yYiA9IHRoaXMuZGFuY2VPcmJzW29yYklkeF07XG4gICAgICAgICAgb3JiLmZsYXNoID0gMC41O1xuICAgICAgICAgIHRoaXMucGV0VGFyZ2V0WCA9IG9yYi54O1xuICAgICAgICAgIHRoaXMucGV0VGFyZ2V0WSA9IG9yYi55O1xuICAgICAgICAgIHRoaXMuc3Bhd25QYXJ0aWNsZXMob3JiLngsIG9yYi55LCBvcmIuY29sb3IsIDEwKTtcbiAgICAgICAgICB0aGlzLm9uU2Z4KCdjYXJkX2RyYXcnKTtcbiAgICAgICAgICB0aGlzLmRhbmNlU2hvd0lkeCsrO1xuICAgICAgICAgIHRoaXMuZGFuY2VTaG93VGltZXIgPSAwLjYyO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHRoaXMuZGFuY2VQaGFzZSA9ICdpbnB1dCc7XG4gICAgICAgICAgdGhpcy5kYW5jZUJhbm5lciA9IGBSb3VuZCAke3RoaXMuZGFuY2VSb3VuZH0vMyBcdTIwMTQgWW91ciB0dXJuISBNaXJyb3IgdGhlIHJ1bmVzIWA7XG4gICAgICAgICAgdGhpcy5wZXRUYXJnZXRYID0gdGhpcy53aWR0aCAvIDI7XG4gICAgICAgICAgdGhpcy5wZXRUYXJnZXRZID0gdGhpcy5oZWlnaHQgLyAyICsgMTI7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHRoaXMuZGFuY2VQaGFzZSA9PT0gJ3N1Y2Nlc3MnKSB7XG4gICAgICB0aGlzLmRhbmNlU2hvd1RpbWVyIC09IGR0O1xuICAgICAgaWYgKHRoaXMuZGFuY2VTaG93VGltZXIgPD0gMCkge1xuICAgICAgICB0aGlzLnN0YXJ0RGFuY2VSb3VuZCh0aGlzLmRhbmNlUm91bmQgKyAxKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZVRhcmdldERhc2goZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIHRoaXMucGV0WCArPSAodGhpcy5wZXRUYXJnZXRYIC0gdGhpcy5wZXRYKSAqIE1hdGgubWluKDEsIGR0ICogMTIpO1xuICAgIHRoaXMucGV0WSArPSAodGhpcy5wZXRUYXJnZXRZIC0gdGhpcy5wZXRZKSAqIE1hdGgubWluKDEsIGR0ICogMTIpO1xuXG4gICAgZm9yIChsZXQgaSA9IHRoaXMuZGFzaFRyYWlsLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICB0aGlzLmRhc2hUcmFpbFtpXS5hbHBoYSAtPSBkdCAqIDIuNTtcbiAgICAgIGlmICh0aGlzLmRhc2hUcmFpbFtpXS5hbHBoYSA8PSAwKSB0aGlzLmRhc2hUcmFpbC5zcGxpY2UoaSwgMSk7XG4gICAgfVxuXG4gICAgdGhpcy5kYXNoU3Bhd25UaW1lciAtPSBkdDtcbiAgICBpZiAodGhpcy5kYXNoU3Bhd25UaW1lciA8PSAwICYmIHRoaXMuZGFzaFRhcmdldHMubGVuZ3RoIDwgNSkge1xuICAgICAgdGhpcy5kYXNoU3Bhd25UaW1lciA9IDAuNTUgKyBNYXRoLnJhbmRvbSgpICogMC4zNTtcbiAgICAgIGNvbnN0IGlzTWluZSA9IE1hdGgucmFuZG9tKCkgPCAwLjIyO1xuICAgICAgY29uc3QgY29sb3JzID0gWycjNGNjOWYwJywgJyNmNGNjNmMnLCAnIzRhZGU4MCcsICcjYjM2NmZmJ107XG4gICAgICB0aGlzLmRhc2hUYXJnZXRzLnB1c2goe1xuICAgICAgICB4OiA0OCArIE1hdGgucmFuZG9tKCkgKiAodGhpcy53aWR0aCAtIDk2KSxcbiAgICAgICAgeTogNjYgKyBNYXRoLnJhbmRvbSgpICogKHRoaXMuaGVpZ2h0IC0gMTA4KSxcbiAgICAgICAgcjogaXNNaW5lID8gMjAgOiAyNCxcbiAgICAgICAgbGlmZTogaXNNaW5lID8gMi40IDogMi42LFxuICAgICAgICBtYXhMaWZlOiBpc01pbmUgPyAyLjQgOiAyLjYsXG4gICAgICAgIGlzTWluZSxcbiAgICAgICAgY29sb3I6IGlzTWluZSA/ICcjZWY0NDQ0JyA6IGNvbG9yc1tNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiBjb2xvcnMubGVuZ3RoKV0sXG4gICAgICB9KTtcbiAgICB9XG5cbiAgICBmb3IgKGxldCBpID0gdGhpcy5kYXNoVGFyZ2V0cy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgdGhpcy5kYXNoVGFyZ2V0c1tpXS5saWZlIC09IGR0O1xuICAgICAgaWYgKHRoaXMuZGFzaFRhcmdldHNbaV0ubGlmZSA8PSAwKSB7XG4gICAgICAgIHRoaXMuZGFzaFRhcmdldHMuc3BsaWNlKGksIDEpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgZmluaXNoR2FtZSgpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5maW5pc2hlZCkgcmV0dXJuO1xuICAgIHRoaXMuZmluaXNoZWQgPSB0cnVlO1xuICAgIGNvbnN0IG1ldGEgPSBQRVRfTUlOSUdBTUVTLmZpbmQoKG0pID0+IG0uaWQgPT09IHRoaXMubWluaWdhbWVJZCkhO1xuXG4gICAgbGV0IHJhbms6IE1pbmlnYW1lUmFuayA9ICdCcm9uemUnO1xuICAgIGxldCBtdWx0aXBsaWVyID0gMS4wO1xuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgaWYgKHRoaXMuc2NvcmUgPj0gMjEwKSB7IHJhbmsgPSAnR29sZCc7IG11bHRpcGxpZXIgPSAxLjg1OyB9XG4gICAgICBlbHNlIGlmICh0aGlzLnNjb3JlID49IDExNSkgeyByYW5rID0gJ1NpbHZlcic7IG11bHRpcGxpZXIgPSAxLjQ7IH1cbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ2FzdHJhbF9kYW5jZScpIHtcbiAgICAgIGlmICh0aGlzLnNjb3JlID49IDM0MCkgeyByYW5rID0gJ0dvbGQnOyBtdWx0aXBsaWVyID0gMS44NTsgfVxuICAgICAgZWxzZSBpZiAodGhpcy5zY29yZSA+PSAxODApIHsgcmFuayA9ICdTaWx2ZXInOyBtdWx0aXBsaWVyID0gMS40OyB9XG4gICAgfSBlbHNlIHtcbiAgICAgIGlmICh0aGlzLnNjb3JlID49IDE5NSkgeyByYW5rID0gJ0dvbGQnOyBtdWx0aXBsaWVyID0gMS44NTsgfVxuICAgICAgZWxzZSBpZiAodGhpcy5zY29yZSA+PSAxMDUpIHsgcmFuayA9ICdTaWx2ZXInOyBtdWx0aXBsaWVyID0gMS40OyB9XG4gICAgfVxuXG4gICAgdGhpcy5vblNmeCgncXVlc3RfY29tcGxldGUnKTtcbiAgICB0aGlzLm9uRmluaXNoKHtcbiAgICAgIG1pbmlnYW1lSWQ6IHRoaXMubWluaWdhbWVJZCxcbiAgICAgIHNjb3JlOiB0aGlzLnNjb3JlLFxuICAgICAgcmFuayxcbiAgICAgIG11bHRpcGxpZXIsXG4gICAgICBzdGF0Rm9jdXM6IG1ldGEuc3RhdEZvY3VzLFxuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXIoKTogdm9pZCB7XG4gICAgY29uc3QgY3R4ID0gdGhpcy5jdHg7XG4gICAgY3R4LmNsZWFyUmVjdCgwLCAwLCB0aGlzLndpZHRoLCB0aGlzLmhlaWdodCk7XG5cbiAgICAvLyBOaWdodC1za3kgc2FuY3R1YXJ5IGJhY2tkcm9wXG4gICAgY29uc3QgZ3JhZCA9IGN0eC5jcmVhdGVMaW5lYXJHcmFkaWVudCgwLCAwLCAwLCB0aGlzLmhlaWdodCk7XG4gICAgZ3JhZC5hZGRDb2xvclN0b3AoMCwgJyMxNzExMzAnKTtcbiAgICBncmFkLmFkZENvbG9yU3RvcCgxLCAnIzI1MWM0OCcpO1xuICAgIGN0eC5maWxsU3R5bGUgPSBncmFkO1xuICAgIGN0eC5maWxsUmVjdCgwLCAwLCB0aGlzLndpZHRoLCB0aGlzLmhlaWdodCk7XG5cbiAgICAvLyBEZWNvcmF0aXZlIGFyY2FuZSByaW5nIGluIGJhY2tncm91bmRcbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDI0NCwgMjA0LCAxMDgsIDAuMTQpJztcbiAgICBjdHgubGluZVdpZHRoID0gMjtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYyh0aGlzLndpZHRoIC8gMiwgdGhpcy5oZWlnaHQgLyAyICsgMTIsIDExOCwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5zdHJva2UoKTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYyh0aGlzLndpZHRoIC8gMiwgdGhpcy5oZWlnaHQgLyAyICsgMTIsIDc0LCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LnN0cm9rZSgpO1xuICAgIGN0eC5yZXN0b3JlKCk7XG5cbiAgICBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAncnVuZV9jYXRjaCcpIHtcbiAgICAgIGZvciAoY29uc3QgaXQgb2YgdGhpcy5mYWxsaW5nSXRlbXMpIHtcbiAgICAgICAgY3R4LnNhdmUoKTtcbiAgICAgICAgY3R4LnRyYW5zbGF0ZShpdC54LCBpdC55KTtcbiAgICAgICAgY3R4LnJvdGF0ZShpdC5yb3QpO1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gaXQuY29sb3I7XG4gICAgICAgIGN0eC5zaGFkb3dDb2xvciA9IGl0LmNvbG9yO1xuICAgICAgICBjdHguc2hhZG93Qmx1ciA9IDEyO1xuICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgIGlmIChpdC5raW5kID09PSAnaGF6YXJkJykge1xuICAgICAgICAgIGZvciAobGV0IGsgPSAwOyBrIDwgODsgaysrKSB7XG4gICAgICAgICAgICBjb25zdCByYWQgPSBrICUgMiA9PT0gMCA/IGl0LnIgOiBpdC5yICogMC40ODtcbiAgICAgICAgICAgIGNvbnN0IGEgPSAoayAvIDgpICogTWF0aC5QSSAqIDI7XG4gICAgICAgICAgICBpZiAoayA9PT0gMCkgY3R4Lm1vdmVUbyhNYXRoLmNvcyhhKSAqIHJhZCwgTWF0aC5zaW4oYSkgKiByYWQpO1xuICAgICAgICAgICAgZWxzZSBjdHgubGluZVRvKE1hdGguY29zKGEpICogcmFkLCBNYXRoLnNpbihhKSAqIHJhZCk7XG4gICAgICAgICAgfVxuICAgICAgICAgIGN0eC5jbG9zZVBhdGgoKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBjdHgubW92ZVRvKDAsIC1pdC5yKTtcbiAgICAgICAgICBjdHgubGluZVRvKGl0LnIgKiAwLjc4LCAwKTtcbiAgICAgICAgICBjdHgubGluZVRvKDAsIGl0LnIpO1xuICAgICAgICAgIGN0eC5saW5lVG8oLWl0LnIgKiAwLjc4LCAwKTtcbiAgICAgICAgICBjdHguY2xvc2VQYXRoKCk7XG4gICAgICAgIH1cbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ2FzdHJhbF9kYW5jZScpIHtcbiAgICAgIGZvciAoY29uc3Qgb3JiIG9mIHRoaXMuZGFuY2VPcmJzKSB7XG4gICAgICAgIGN0eC5zYXZlKCk7XG4gICAgICAgIGNvbnN0IGxpdCA9IG9yYi5mbGFzaCA+IDA7XG4gICAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgICAgY3R4LmFyYyhvcmIueCwgb3JiLnksIGxpdCA/IDM4IDogMzIsIDAsIE1hdGguUEkgKiAyKTtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGxpdCA/IG9yYi5jb2xvciA6ICdyZ2JhKDIwLCAxNiwgNDAsIDAuODUpJztcbiAgICAgICAgY3R4LnNoYWRvd0NvbG9yID0gb3JiLmNvbG9yO1xuICAgICAgICBjdHguc2hhZG93Qmx1ciA9IGxpdCA/IDI0IDogODtcbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgY3R4LmxpbmVXaWR0aCA9IDM7XG4gICAgICAgIGN0eC5zdHJva2VTdHlsZSA9IG9yYi5jb2xvcjtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBsaXQgPyAnIzEwMGQxZCcgOiAnI2Y4ZjRlOCc7XG4gICAgICAgIGN0eC5mb250ID0gJ2JvbGQgMjBweCBTcGVjdHJhbCwgR2VvcmdpYSwgc2VyaWYnO1xuICAgICAgICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gICAgICAgIGN0eC50ZXh0QmFzZWxpbmUgPSAnbWlkZGxlJztcbiAgICAgICAgY3R4LmZpbGxUZXh0KG9yYi5sYWJlbCwgb3JiLngsIG9yYi55KTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH1cblxuICAgICAgLy8gRGFuY2UgcGhhc2UgYmFubmVyXG4gICAgICBjdHguZmlsbFN0eWxlID0gJyNmNGNjNmMnO1xuICAgICAgY3R4LmZvbnQgPSAnYm9sZCAxNnB4IFNwZWN0cmFsLCBHZW9yZ2lhLCBzZXJpZic7XG4gICAgICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gICAgICBjdHguZmlsbFRleHQodGhpcy5kYW5jZUJhbm5lciwgdGhpcy53aWR0aCAvIDIsIDU2KTtcbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ3RhcmdldF9kYXNoJykge1xuICAgICAgLy8gRGFzaCB0cmFpbFxuICAgICAgZm9yIChjb25zdCB0ciBvZiB0aGlzLmRhc2hUcmFpbCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gYHJnYmEoNzYsIDIwMSwgMjQwLCAke01hdGgubWF4KDAsIHRyLmFscGhhKX0pYDtcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHguYXJjKHRyLngsIHRyLnksIDgsIDAsIE1hdGguUEkgKiAyKTtcbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgIH1cblxuICAgICAgZm9yIChjb25zdCB0IG9mIHRoaXMuZGFzaFRhcmdldHMpIHtcbiAgICAgICAgY29uc3QgcmF0aW8gPSBNYXRoLm1heCgwLCB0LmxpZmUgLyB0Lm1heExpZmUpO1xuICAgICAgICBjdHguc2F2ZSgpO1xuICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgIGN0eC5hcmModC54LCB0LnksIHQuciwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gdC5pc01pbmUgPyAncmdiYSgxODUsIDI4LCAyOCwgMC43OCknIDogJ3JnYmEoMjQsIDIwLCA0OCwgMC44NSknO1xuICAgICAgICBjdHguZmlsbCgpO1xuICAgICAgICBjdHgubGluZVdpZHRoID0gMztcbiAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gdC5jb2xvcjtcbiAgICAgICAgY3R4LnNoYWRvd0NvbG9yID0gdC5jb2xvcjtcbiAgICAgICAgY3R4LnNoYWRvd0JsdXIgPSAxNDtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAgIC8vIFNocmlua2luZyB0aW1lciByaW5nXG4gICAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgICAgY3R4LmFyYyh0LngsIHQueSwgdC5yICsgNiwgLU1hdGguUEkgLyAyLCAtTWF0aC5QSSAvIDIgKyBNYXRoLlBJICogMiAqIHJhdGlvKTtcbiAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gdC5pc01pbmUgPyAnI2ZjYTVhNScgOiAnI2ZmZjNjNCc7XG4gICAgICAgIGN0eC5saW5lV2lkdGggPSAyLjU7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNmZmYnO1xuICAgICAgICBjdHguZm9udCA9ICdib2xkIDE1cHggU3BlY3RyYWwsIEdlb3JnaWEsIHNlcmlmJztcbiAgICAgICAgY3R4LnRleHRBbGlnbiA9ICdjZW50ZXInO1xuICAgICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG4gICAgICAgIGN0eC5maWxsVGV4dCh0LmlzTWluZSA/ICdcdTI3MTUnIDogJ1x1MjcyNicsIHQueCwgdC55KTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBEcmF3IEZhbWlsaWFyIChMdW1pKVxuICAgIHRoaXMuZHJhd0ZhbWlsaWFyKGN0eCwgdGhpcy5wZXRYLCB0aGlzLnBldFkpO1xuXG4gICAgLy8gRHJhdyBQYXJ0aWNsZXNcbiAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5wYXJ0aWNsZXMpIHtcbiAgICAgIGN0eC5nbG9iYWxBbHBoYSA9IE1hdGgubWF4KDAsIHAubGlmZSAvIHAubWF4TGlmZSk7XG4gICAgICBjdHguZmlsbFN0eWxlID0gcC5jb2xvcjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5hcmMocC54LCBwLnksIHAuc2l6ZSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgY3R4LmZpbGwoKTtcbiAgICB9XG4gICAgY3R4Lmdsb2JhbEFscGhhID0gMTtcblxuICAgIC8vIFRvcCBIVUQgYmFyIGluc2lkZSBjYW52YXNcbiAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTAsIDgsIDIyLCAwLjcyKSc7XG4gICAgY3R4LmZpbGxSZWN0KDAsIDAsIHRoaXMud2lkdGgsIDM2KTtcbiAgICBjdHguZmlsbFN0eWxlID0gJyNmNGNjNmMnO1xuICAgIGN0eC5mb250ID0gJ2JvbGQgMTZweCBTcGVjdHJhbCwgR2VvcmdpYSwgc2VyaWYnO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnbGVmdCc7XG4gICAgY3R4LmZpbGxUZXh0KGAke3RoaXMucGV0TmFtZX0gXHUwMEI3IFNjb3JlOiAke3RoaXMuc2NvcmV9YCwgMTQsIDIzKTtcblxuICAgIGN0eC50ZXh0QWxpZ24gPSAncmlnaHQnO1xuICAgIGN0eC5maWxsU3R5bGUgPSB0aGlzLnRpbWVMZWZ0IDw9IDUgPyAnI2Y4NzE3MScgOiAnI2UyZThmMCc7XG4gICAgY3R4LmZpbGxUZXh0KGBUaW1lOiAke01hdGguY2VpbCh0aGlzLnRpbWVMZWZ0KX1zYCwgdGhpcy53aWR0aCAtIDE0LCAyMyk7XG4gIH1cblxuICBwcml2YXRlIGRyYXdGYW1pbGlhcihjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCwgeDogbnVtYmVyLCB5OiBudW1iZXIpOiB2b2lkIHtcbiAgICBjb25zdCBib2IgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogOCkgKiAzO1xuICAgIGNvbnN0IGZsYXAgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogMTYpICogMC40NTtcblxuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LnRyYW5zbGF0ZSh4LCB5ICsgYm9iKTtcblxuICAgIC8vIFdpbmdzXG4gICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDEyNSwgMjExLCAyNTIsIDAuODUpJztcbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5yb3RhdGUoLTAuNCArIGZsYXApO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguZWxsaXBzZSgtMTgsIC0yLCAxNCwgNywgLTAuMywgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5maWxsKCk7XG4gICAgY3R4LnJlc3RvcmUoKTtcblxuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LnJvdGF0ZSgwLjQgLSBmbGFwKTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmVsbGlwc2UoMTgsIC0yLCAxNCwgNywgMC4zLCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LmZpbGwoKTtcbiAgICBjdHgucmVzdG9yZSgpO1xuXG4gICAgLy8gR2xvd2luZyBib2R5XG4gICAgY3R4LnNoYWRvd0NvbG9yID0gJyMzOGJkZjgnO1xuICAgIGN0eC5zaGFkb3dCbHVyID0gMTY7XG4gICAgY29uc3QgYm9keUdyYWQgPSBjdHguY3JlYXRlUmFkaWFsR3JhZGllbnQoLTQsIC00LCAzLCAwLCAwLCAxNyk7XG4gICAgYm9keUdyYWQuYWRkQ29sb3JTdG9wKDAsICcjZTBmMmZlJyk7XG4gICAgYm9keUdyYWQuYWRkQ29sb3JTdG9wKDAuNTUsICcjMzhiZGY4Jyk7XG4gICAgYm9keUdyYWQuYWRkQ29sb3JTdG9wKDEsICcjMWQ0ZWQ4Jyk7XG4gICAgY3R4LmZpbGxTdHlsZSA9IGJvZHlHcmFkO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguYXJjKDAsIDAsIDE2LCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LmZpbGwoKTtcblxuICAgIC8vIEV5ZXNcbiAgICBjdHguc2hhZG93Qmx1ciA9IDA7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjMGYxNzJhJztcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYygtNSwgLTIsIDIuNSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5hcmMoNSwgLTIsIDIuNSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5maWxsKCk7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjZmZmJztcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYygtNC4yLCAtMywgMSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5hcmMoNS44LCAtMywgMSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5maWxsKCk7XG5cbiAgICAvLyBHb2xkZW4gY3Jvd24gZ2VtXG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjZjRjYzZjJztcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbygwLCAtMjIpO1xuICAgIGN0eC5saW5lVG8oNCwgLTE0KTtcbiAgICBjdHgubGluZVRvKC00LCAtMTQpO1xuICAgIGN0eC5jbG9zZVBhdGgoKTtcbiAgICBjdHguZmlsbCgpO1xuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxufVxuIiwgImltcG9ydCB7XG4gIEJhdHRsZVN0YXRlLFxuICBHZWFyU2xvdCxcbiAgSGF0U3R5bGUsXG4gIE1pbmlnYW1lSWQsXG4gIE1vdW50SWQsXG4gIFBldFNuYWNrSWQsXG4gIFBsYXllclByb2dyZXNzaW9uLFxuICBSZWFsbUlkLFxuICBTY2hvb2xJZCxcbiAgV2VhcG9uU3R5bGUsXG4gIFdpemFyZEN1c3RvbWl6YXRpb24sXG59IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHtcbiAgQ0FSRF9NQVAsXG4gIGNvbXB1dGVQbGF5ZXJTdGF0cyxcbiAgR0VBUl9JVEVNUyxcbiAgR0VBUl9NQVAsXG4gIGdldENhcmRVbmxvY2tMYWJlbCxcbiAgSEFJUl9DT0xPUlMsXG4gIE1PVU5UX0RFRlMsXG4gIE1PVU5UX01BUCxcbiAgUEVUX1NOQUNLX01BUCxcbiAgUEVUX1NOQUNLUyxcbiAgUVVFU1RfREVGUyxcbiAgUkVBTE1fQ09ORklHUyxcbiAgUmVhbG1OcGNEZWYsXG4gIFJPQkVfUEFMRVRURVMsXG4gIFNDSE9PTF9JTkZPLFxuICBTS0lOX1RPTkVTLFxuICBTUEVMTF9DQVJEUyxcbn0gZnJvbSAnLi9kYXRhJztcbmltcG9ydCB7IE1pbmlnYW1lUmVzdWx0LCBQRVRfTUlOSUdBTUVTLCBQZXRNaW5pZ2FtZVJ1bm5lciB9IGZyb20gJy4vcGV0TWluaWdhbWVzJztcblxuZXhwb3J0IHR5cGUgR3JpbW9pcmVUYWIgPSAnZ2VhcicgfCAnZGVjaycgfCAnbW91bnRzJyB8ICdwZXQnIHwgJ3F1ZXN0cyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgVUlDYWxsYmFja3Mge1xuICBvbkN1c3RvbWl6ZUNoYW5nZTogKGN1c3RvbTogV2l6YXJkQ3VzdG9taXphdGlvbikgPT4gdm9pZDtcbiAgb25TdGFydE5ld0dhbWU6IChjdXN0b206IFdpemFyZEN1c3RvbWl6YXRpb24pID0+IHZvaWQ7XG4gIG9uQ29udGludWVTYXZlOiAoKSA9PiB2b2lkO1xuICBvblBsYXlDYXJkOiAoaGFuZEluZGV4OiBudW1iZXIpID0+IHZvaWQ7XG4gIG9uU2VsZWN0QmF0dGxlVGFyZ2V0OiAoZW5lbXlJbmRleDogbnVtYmVyKSA9PiB2b2lkO1xuICBvblBhc3NUdXJuOiAoKSA9PiB2b2lkO1xuICBvblJldHJlYXRCYXR0bGU6ICgpID0+IHZvaWQ7XG4gIG9uRXF1aXBHZWFyOiAoZ2VhcklkOiBzdHJpbmcpID0+IHZvaWQ7XG4gIG9uQ3JhZnRHZWFyOiAoZ2VhcklkOiBzdHJpbmcpID0+IHZvaWQ7XG4gIG9uVG9nZ2xlRGVja0NhcmQ6IChjYXJkSWQ6IHN0cmluZykgPT4gdm9pZDtcbiAgb25BY2NlcHRRdWVzdDogKHF1ZXN0SWQ6IHN0cmluZykgPT4gdm9pZDtcbiAgb25UdXJuSW5RdWVzdDogKHF1ZXN0SWQ6IHN0cmluZykgPT4gdm9pZDtcbiAgb25UcmFja1F1ZXN0OiAocXVlc3RJZDogc3RyaW5nKSA9PiB2b2lkO1xuICBvblRvZ2dsZU1vdW50OiAoKSA9PiB2b2lkO1xuICBvblNlbGVjdE1vdW50OiAobW91bnRJZDogTW91bnRJZCkgPT4gdm9pZDtcbiAgb25VbmxvY2tNb3VudDogKG1vdW50SWQ6IE1vdW50SWQpID0+IHZvaWQ7XG4gIG9uQnV5UGV0U25hY2s6IChzbmFja0lkOiBQZXRTbmFja0lkKSA9PiB2b2lkO1xuICBvbkZlZWRQZXRTbmFjazogKHNuYWNrSWQ6IFBldFNuYWNrSWQsIHJlc3VsdD86IE1pbmlnYW1lUmVzdWx0KSA9PiB2b2lkO1xuICBvbk9wZW5QZXRQYXZpbGlvbjogKCkgPT4gdm9pZDtcbiAgb25QbGF5U2Z4OiAoa2V5OiBzdHJpbmcpID0+IHZvaWQ7XG4gIG9uVG9nZ2xlTXV0ZTogKCkgPT4gdm9pZDtcbiAgb25JbnRlcmFjdENsaWNrOiAoKSA9PiB2b2lkO1xuICBvbk1vZGFsVG9nZ2xlOiAob3BlbjogYm9vbGVhbiwgdGFiPzogR3JpbW9pcmVUYWIpID0+IHZvaWQ7XG4gIG9uQ2hhbmdlU2Nob29sOiAoc2Nob29sOiBTY2hvb2xJZCkgPT4gdm9pZDtcbn1cblxuY29uc3QgUkVBTE1fQkFER0VfQ09MT1JTOiBSZWNvcmQ8UmVhbG1JZCwgc3RyaW5nPiA9IHtcbiAgc3VubGl0X2NvdXJ0eWFyZDogJyNmNGNjNmMnLFxuICB3aGlzcGVyaW5nX3dpbGRzOiAnIzRhZGU4MCcsXG4gIHRlbXBlc3RfY3JhZ3M6ICcjMzhiZGY4JyxcbiAgb2JzaWRpYW5fc3BpcmU6ICcjYzA4NGZjJyxcbn07XG5cbmV4cG9ydCBjbGFzcyBHYW1lVUkge1xuICBwcml2YXRlIGNiOiBVSUNhbGxiYWNrcztcbiAgcHJpdmF0ZSBjdXN0b206IFdpemFyZEN1c3RvbWl6YXRpb247XG4gIHByaXZhdGUgdG9hc3RUaW1lb3V0OiBudW1iZXIgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBjdXJyZW50TW9kYWxUYWI6IEdyaW1vaXJlVGFiID0gJ2dlYXInO1xuICBwcml2YXRlIHF1ZXN0RmlsdGVyOiAnYWN0aXZlJyB8ICdhdmFpbGFibGUnIHwgJ2NvbXBsZXRlZCcgfCAnYWxsJyA9ICdhY3RpdmUnO1xuICBwcml2YXRlIGRlY2tTY2hvb2xGaWx0ZXI6ICdhbGwnIHwgU2Nob29sSWQgPSAnYWxsJztcbiAgcHJpdmF0ZSBkZWNrTG9ja0ZpbHRlcjogJ2FsbCcgfCAndW5sb2NrZWQnIHwgJ2xvY2tlZCcgPSAnYWxsJztcbiAgcHJpdmF0ZSBhY3RpdmVNaW5pZ2FtZTogUGV0TWluaWdhbWVSdW5uZXIgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBsYXN0SW50ZXJhY3RMYWJlbDogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIHB1YmxpYyBtb2RhbE9wZW4gPSBmYWxzZTtcblxuICAvLyBET00gcmVmZXJlbmNlc1xuICBwcml2YXRlIGxvYWRpbmdHYXRlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2xvYWRpbmctZ2F0ZScpITtcbiAgcHJpdmF0ZSB0aXRsZVNjcmVlbiA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd0aXRsZS1zY3JlZW4nKSE7XG4gIHByaXZhdGUgZXhwbG9yZUh1ZCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdleHBsb3JlLWh1ZCcpITtcbiAgcHJpdmF0ZSBiYXR0bGVIdWQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0dGxlLWh1ZCcpITtcbiAgcHJpdmF0ZSBsb3dIcFZpZ25ldHRlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2xvdy1oZWFsdGgtdmlnbmV0dGUnKSE7XG4gIHByaXZhdGUgdG9hc3RCYW5uZXIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgndG9hc3QtYmFubmVyJykhO1xuICBwcml2YXRlIHNjYWxpbmdCb3NzQmFubmVyID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3NjYWxpbmctYm9zcy1iYW5uZXInKSE7XG4gIHByaXZhdGUgaW50ZXJhY3RQcm9tcHQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaW50ZXJhY3QtcHJvbXB0JykhO1xuICBwcml2YXRlIGludGVyYWN0TGFiZWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaW50ZXJhY3QtbGFiZWwnKSE7XG4gIHByaXZhdGUgZmxvYXRpbmdOdW1iZXJzID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2Zsb2F0aW5nLW51bWJlcnMnKSE7XG5cbiAgcHJpdmF0ZSBtb2RhbEJhY2tkcm9wID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ21vZGFsLWJhY2tkcm9wJykhO1xuICBwcml2YXRlIG1vZGFsVGl0bGUgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnbW9kYWwtdGl0bGUnKSE7XG4gIHByaXZhdGUgbW9kYWxUYWJzID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ21vZGFsLXRhYnMnKSE7XG4gIHByaXZhdGUgbW9kYWxCb2R5ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ21vZGFsLWJvZHknKSE7XG5cbiAgY29uc3RydWN0b3IoaW5pdGlhbEN1c3RvbTogV2l6YXJkQ3VzdG9taXphdGlvbiwgY2I6IFVJQ2FsbGJhY2tzKSB7XG4gICAgdGhpcy5jdXN0b20gPSB7IC4uLmluaXRpYWxDdXN0b20gfTtcbiAgICB0aGlzLmNiID0gY2I7XG4gICAgdGhpcy5pbml0Q3JlYXRvclVJKCk7XG4gICAgdGhpcy5pbml0QnV0dG9ucygpO1xuICAgIHRoaXMudXBkYXRlUG9pbnRlckNvcHkoKTtcbiAgfVxuXG4gIHByaXZhdGUgdXBkYXRlUG9pbnRlckNvcHkoKTogdm9pZCB7XG4gICAgY29uc3QgY29hcnNlID0gd2luZG93Lm1hdGNoTWVkaWEoJyhwb2ludGVyOiBjb2Fyc2UpJykubWF0Y2hlcztcbiAgICBjb25zdCBoaW50ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2NvbnRyb2xzLWhpbnQnKTtcbiAgICBpZiAoaGludCAmJiBjb2Fyc2UpIHtcbiAgICAgIGhpbnQudGV4dENvbnRlbnQgPSAnUGFkIE1vdmUgXHUwMEI3IERyYWcgT3JiaXQgXHUwMEI3IFRhcCBNb3VudCAvIFF1ZXN0cyBcdTAwQjcgVGFwIFNwZWxsIENhcmRzJztcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGluaXRCdXR0b25zKCk6IHZvaWQge1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tc3RhcnQtbmV3JykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgY29uc3QgbmFtZUlucHV0ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3dpemFyZC1uYW1lLWlucHV0JykgYXMgSFRNTElucHV0RWxlbWVudDtcbiAgICAgIGNvbnN0IGNsZWFuTmFtZSA9IChuYW1lSW5wdXQudmFsdWUgfHwgJ0FldGhlck5vdmljZScpLnRyaW0oKS5zbGljZSgwLCAxNikgfHwgJ0FldGhlck5vdmljZSc7XG4gICAgICB0aGlzLmN1c3RvbS5uYW1lID0gY2xlYW5OYW1lO1xuICAgICAgdGhpcy5jYi5vblN0YXJ0TmV3R2FtZSh7IC4uLnRoaXMuY3VzdG9tIH0pO1xuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1jb250aW51ZS1zYXZlJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5jYi5vbkNvbnRpbnVlU2F2ZSgpO1xuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi10b2dnbGUtbW91bnQnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmNiLm9uVG9nZ2xlTW91bnQoKTtcbiAgICB9KTtcblxuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tb3Blbi1xdWVzdHMnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmN1cnJlbnRNb2RhbFRhYiA9ICdxdWVzdHMnO1xuICAgICAgdGhpcy5jYi5vbk1vZGFsVG9nZ2xlKHRydWUsICdxdWVzdHMnKTtcbiAgICB9KTtcblxuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtcXVlc3QtdHJhY2tlcicpIS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuY3VycmVudE1vZGFsVGFiID0gJ3F1ZXN0cyc7XG4gICAgICB0aGlzLmNiLm9uTW9kYWxUb2dnbGUodHJ1ZSwgJ3F1ZXN0cycpO1xuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1vcGVuLWdyaW1vaXJlJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5jdXJyZW50TW9kYWxUYWIgPSAnZ2Vhcic7XG4gICAgICB0aGlzLmNiLm9uTW9kYWxUb2dnbGUodHJ1ZSwgJ2dlYXInKTtcbiAgICB9KTtcblxuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tb3Blbi1kZWNrJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5jdXJyZW50TW9kYWxUYWIgPSAnZGVjayc7XG4gICAgICB0aGlzLmNiLm9uTW9kYWxUb2dnbGUodHJ1ZSwgJ2RlY2snKTtcbiAgICB9KTtcblxuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tdG9nZ2xlLW11dGUnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNiLm9uVG9nZ2xlTXV0ZSgpKTtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLWJhdHRsZS1tdXRlJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy5jYi5vblRvZ2dsZU11dGUoKSk7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1iYXR0bGUtcGFzcycpIS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMuY2Iub25QYXNzVHVybigpKTtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLWJhdHRsZS1mbGVlJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy5jYi5vblJldHJlYXRCYXR0bGUoKSk7XG4gICAgdGhpcy5pbnRlcmFjdFByb21wdC5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMuY2Iub25JbnRlcmFjdENsaWNrKCkpO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tbW9kYWwtY2xvc2UnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNsb3NlTW9kYWwoKSk7XG4gIH1cblxuICBwcml2YXRlIGluaXRDcmVhdG9yVUkoKTogdm9pZCB7XG4gICAgY29uc3QgbmFtZUlucHV0ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3dpemFyZC1uYW1lLWlucHV0JykgYXMgSFRNTElucHV0RWxlbWVudDtcbiAgICBuYW1lSW5wdXQudmFsdWUgPSB0aGlzLmN1c3RvbS5uYW1lO1xuICAgIG5hbWVJbnB1dC5hZGRFdmVudExpc3RlbmVyKCdpbnB1dCcsICgpID0+IHtcbiAgICAgIHRoaXMuY3VzdG9tLm5hbWUgPSBuYW1lSW5wdXQudmFsdWUudHJpbSgpIHx8ICdBZXRoZXJOb3ZpY2UnO1xuICAgIH0pO1xuXG4gICAgY29uc3Qgc2Nob29sV3JhcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdzY2hvb2wtb3B0aW9ucycpITtcbiAgICBjb25zdCBzY2hvb2xzOiBTY2hvb2xJZFtdID0gWydlbWJlcicsICdmcm9zdCcsICd0ZW1wZXN0JywgJ3ZlcmRhbnQnLCAnYXN0cmFsJ107XG4gICAgY29uc3QgcmVuZGVyU2Nob29scyA9ICgpID0+IHtcbiAgICAgIHNjaG9vbFdyYXAuaW5uZXJIVE1MID0gJyc7XG4gICAgICBmb3IgKGNvbnN0IHMgb2Ygc2Nob29scykge1xuICAgICAgICBjb25zdCBpbmZvID0gU0NIT09MX0lORk9bc107XG4gICAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5jdXN0b20uc2Nob29sID09PSBzID8gJ3NlbGVjdGVkJyA6ICcnfWA7XG4gICAgICAgIGJ0bi5zdHlsZS5ib3JkZXJDb2xvciA9IHRoaXMuY3VzdG9tLnNjaG9vbCA9PT0gcyA/IGluZm8uY29sb3IgOiAnJztcbiAgICAgICAgYnRuLnRpdGxlID0gaW5mby5tb3R0bztcbiAgICAgICAgYnRuLnRleHRDb250ZW50ID0gaW5mby5uYW1lO1xuICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICB0aGlzLmN1c3RvbS5zY2hvb2wgPSBzO1xuICAgICAgICAgIHJlbmRlclNjaG9vbHMoKTtcbiAgICAgICAgICB0aGlzLmNiLm9uQ3VzdG9taXplQ2hhbmdlKHsgLi4udGhpcy5jdXN0b20gfSk7XG4gICAgICAgIH07XG4gICAgICAgIHNjaG9vbFdyYXAuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICAgIH1cbiAgICB9O1xuICAgIHJlbmRlclNjaG9vbHMoKTtcblxuICAgIGNvbnN0IHJvYmVXcmFwID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3JvYmUtb3B0aW9ucycpITtcbiAgICBjb25zdCByZW5kZXJSb2JlcyA9ICgpID0+IHtcbiAgICAgIHJvYmVXcmFwLmlubmVySFRNTCA9ICcnO1xuICAgICAgZm9yIChjb25zdCBwIG9mIFJPQkVfUEFMRVRURVMpIHtcbiAgICAgICAgY29uc3QgZWwgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgZWwuY2xhc3NOYW1lID0gYHN3YXRjaCAke3RoaXMuY3VzdG9tLnJvYmVDb2xvciA9PT0gcC5jb2xvciA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgICBlbC5zdHlsZS5iYWNrZ3JvdW5kID0gcC5jb2xvcjtcbiAgICAgICAgZWwudGl0bGUgPSBwLm5hbWU7XG4gICAgICAgIGVsLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5jdXN0b20ucm9iZUNvbG9yID0gcC5jb2xvcjtcbiAgICAgICAgICByZW5kZXJSb2JlcygpO1xuICAgICAgICAgIHRoaXMuY2Iub25DdXN0b21pemVDaGFuZ2UoeyAuLi50aGlzLmN1c3RvbSB9KTtcbiAgICAgICAgfTtcbiAgICAgICAgcm9iZVdyYXAuYXBwZW5kQ2hpbGQoZWwpO1xuICAgICAgfVxuICAgIH07XG4gICAgcmVuZGVyUm9iZXMoKTtcblxuICAgIGNvbnN0IGhhdFdyYXAgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaGF0LW9wdGlvbnMnKSE7XG4gICAgY29uc3QgaGF0czogQXJyYXk8eyBpZDogSGF0U3R5bGU7IGxhYmVsOiBzdHJpbmcgfT4gPSBbXG4gICAgICB7IGlkOiAncG9pbnRlZCcsIGxhYmVsOiAnUG9pbnRlZCBIYXQnIH0sXG4gICAgICB7IGlkOiAnaG9vZCcsIGxhYmVsOiAnTXlzdGljIEhvb2QnIH0sXG4gICAgICB7IGlkOiAnY3Jvd24nLCBsYWJlbDogJ0FzdHJhbCBDcm93bicgfSxcbiAgICBdO1xuICAgIGNvbnN0IHJlbmRlckhhdHMgPSAoKSA9PiB7XG4gICAgICBoYXRXcmFwLmlubmVySFRNTCA9ICcnO1xuICAgICAgZm9yIChjb25zdCBoIG9mIGhhdHMpIHtcbiAgICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIGJ0bi5jbGFzc05hbWUgPSBgY2hpcC1idG4gJHt0aGlzLmN1c3RvbS5oYXRTdHlsZSA9PT0gaC5pZCA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgICBidG4udGV4dENvbnRlbnQgPSBoLmxhYmVsO1xuICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICB0aGlzLmN1c3RvbS5oYXRTdHlsZSA9IGguaWQ7XG4gICAgICAgICAgcmVuZGVySGF0cygpO1xuICAgICAgICAgIHRoaXMuY2Iub25DdXN0b21pemVDaGFuZ2UoeyAuLi50aGlzLmN1c3RvbSB9KTtcbiAgICAgICAgfTtcbiAgICAgICAgaGF0V3JhcC5hcHBlbmRDaGlsZChidG4pO1xuICAgICAgfVxuICAgIH07XG4gICAgcmVuZGVySGF0cygpO1xuXG4gICAgY29uc3Qgd2VhcG9uV3JhcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd3ZWFwb24tb3B0aW9ucycpITtcbiAgICBjb25zdCB3ZWFwb25zOiBBcnJheTx7IGlkOiBXZWFwb25TdHlsZTsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdzdGFmZicsIGxhYmVsOiAnU3RhZmYnIH0sXG4gICAgICB7IGlkOiAndG9tZScsIGxhYmVsOiAnVG9tZScgfSxcbiAgICAgIHsgaWQ6ICd0d2luJywgbGFiZWw6ICdTdGFmZiAmIFRvbWUnIH0sXG4gICAgXTtcbiAgICBjb25zdCByZW5kZXJXZWFwb25zID0gKCkgPT4ge1xuICAgICAgd2VhcG9uV3JhcC5pbm5lckhUTUwgPSAnJztcbiAgICAgIGZvciAoY29uc3QgdyBvZiB3ZWFwb25zKSB7XG4gICAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5jdXN0b20ud2VhcG9uU3R5bGUgPT09IHcuaWQgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgICAgYnRuLnRleHRDb250ZW50ID0gdy5sYWJlbDtcbiAgICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5jdXN0b20ud2VhcG9uU3R5bGUgPSB3LmlkO1xuICAgICAgICAgIHJlbmRlcldlYXBvbnMoKTtcbiAgICAgICAgICB0aGlzLmNiLm9uQ3VzdG9taXplQ2hhbmdlKHsgLi4udGhpcy5jdXN0b20gfSk7XG4gICAgICAgIH07XG4gICAgICAgIHdlYXBvbldyYXAuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICAgIH1cbiAgICB9O1xuICAgIHJlbmRlcldlYXBvbnMoKTtcblxuICAgIGNvbnN0IHNraW5XcmFwID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3NraW4tb3B0aW9ucycpITtcbiAgICBjb25zdCByZW5kZXJTa2lucyA9ICgpID0+IHtcbiAgICAgIHNraW5XcmFwLmlubmVySFRNTCA9ICcnO1xuICAgICAgZm9yIChjb25zdCBjIG9mIFNLSU5fVE9ORVMpIHtcbiAgICAgICAgY29uc3QgZWwgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgZWwuY2xhc3NOYW1lID0gYHN3YXRjaCAke3RoaXMuY3VzdG9tLnNraW5Db2xvciA9PT0gYyA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgICBlbC5zdHlsZS5iYWNrZ3JvdW5kID0gYztcbiAgICAgICAgZWwub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICB0aGlzLmN1c3RvbS5za2luQ29sb3IgPSBjO1xuICAgICAgICAgIHJlbmRlclNraW5zKCk7XG4gICAgICAgICAgdGhpcy5jYi5vbkN1c3RvbWl6ZUNoYW5nZSh7IC4uLnRoaXMuY3VzdG9tIH0pO1xuICAgICAgICB9O1xuICAgICAgICBza2luV3JhcC5hcHBlbmRDaGlsZChlbCk7XG4gICAgICB9XG4gICAgfTtcbiAgICByZW5kZXJTa2lucygpO1xuXG4gICAgY29uc3QgaGFpcldyYXAgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaGFpci1vcHRpb25zJykhO1xuICAgIGNvbnN0IHJlbmRlckhhaXIgPSAoKSA9PiB7XG4gICAgICBoYWlyV3JhcC5pbm5lckhUTUwgPSAnJztcbiAgICAgIGZvciAoY29uc3QgYyBvZiBIQUlSX0NPTE9SUykge1xuICAgICAgICBjb25zdCBlbCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBlbC5jbGFzc05hbWUgPSBgc3dhdGNoICR7dGhpcy5jdXN0b20uaGFpckNvbG9yID09PSBjID8gJ3NlbGVjdGVkJyA6ICcnfWA7XG4gICAgICAgIGVsLnN0eWxlLmJhY2tncm91bmQgPSBjO1xuICAgICAgICBlbC5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICAgIHRoaXMuY3VzdG9tLmhhaXJDb2xvciA9IGM7XG4gICAgICAgICAgcmVuZGVySGFpcigpO1xuICAgICAgICAgIHRoaXMuY2Iub25DdXN0b21pemVDaGFuZ2UoeyAuLi50aGlzLmN1c3RvbSB9KTtcbiAgICAgICAgfTtcbiAgICAgICAgaGFpcldyYXAuYXBwZW5kQ2hpbGQoZWwpO1xuICAgICAgfVxuICAgIH07XG4gICAgcmVuZGVySGFpcigpO1xuICB9XG5cbiAgcHVibGljIHN5bmNTZWxlY3RlZFNjaG9vbChzY2hvb2w6IFNjaG9vbElkKTogdm9pZCB7XG4gICAgdGhpcy5jdXN0b20uc2Nob29sID0gc2Nob29sO1xuICAgIGNvbnN0IHNjaG9vbFdyYXAgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnc2Nob29sLW9wdGlvbnMnKTtcbiAgICBpZiAoc2Nob29sV3JhcCkge1xuICAgICAgY29uc3QgYnV0dG9ucyA9IHNjaG9vbFdyYXAucXVlcnlTZWxlY3RvckFsbCgnYnV0dG9uJyk7XG4gICAgICBjb25zdCBzY2hvb2xzOiBTY2hvb2xJZFtdID0gWydlbWJlcicsICdmcm9zdCcsICd0ZW1wZXN0JywgJ3ZlcmRhbnQnLCAnYXN0cmFsJ107XG4gICAgICBidXR0b25zLmZvckVhY2goKGJ0biwgaWR4KSA9PiB7XG4gICAgICAgIGNvbnN0IHMgPSBzY2hvb2xzW2lkeF07XG4gICAgICAgIGNvbnN0IHNlbGVjdGVkID0gcyA9PT0gc2Nob29sO1xuICAgICAgICBidG4uY2xhc3NMaXN0LnRvZ2dsZSgnc2VsZWN0ZWQnLCBzZWxlY3RlZCk7XG4gICAgICAgIGJ0bi5zdHlsZS5ib3JkZXJDb2xvciA9IHNlbGVjdGVkID8gU0NIT09MX0lORk9bc10uY29sb3IgOiAnJztcbiAgICAgIH0pO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBzZXRSZWFkeShoYXNTYXZlOiBib29sZWFuKTogdm9pZCB7XG4gICAgdGhpcy5sb2FkaW5nR2F0ZS5zZXRBdHRyaWJ1dGUoJ2RhdGEtZ2F0ZScsICdyZWFkeScpO1xuICAgIHRoaXMubG9hZGluZ0dhdGUuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgdGhpcy50aXRsZVNjcmVlbi5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLWNvbnRpbnVlLXNhdmUnKSEuY2xhc3NMaXN0LnRvZ2dsZSgnaGlkZGVuJywgIWhhc1NhdmUpO1xuICB9XG5cbiAgcHVibGljIHNldFNjcmVlbihzY3JlZW46ICd0aXRsZScgfCAncGxheWluZycgfCAnYmF0dGxlJyB8ICdnYW1lb3ZlcicpOiB2b2lkIHtcbiAgICB0aGlzLnRpdGxlU2NyZWVuLmNsYXNzTGlzdC50b2dnbGUoJ2hpZGRlbicsIHNjcmVlbiAhPT0gJ3RpdGxlJyk7XG4gICAgdGhpcy5leHBsb3JlSHVkLmNsYXNzTGlzdC50b2dnbGUoJ2hpZGRlbicsIHNjcmVlbiAhPT0gJ3BsYXlpbmcnKTtcbiAgICB0aGlzLmJhdHRsZUh1ZC5jbGFzc0xpc3QudG9nZ2xlKCdoaWRkZW4nLCBzY3JlZW4gIT09ICdiYXR0bGUnKTtcbiAgICBpZiAoc2NyZWVuICE9PSAncGxheWluZycpIHtcbiAgICAgIHRoaXMubGFzdEludGVyYWN0TGFiZWwgPSBudWxsO1xuICAgICAgdGhpcy5pbnRlcmFjdFByb21wdC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIHRoaXMudG9hc3RCYW5uZXIuY2xhc3NMaXN0LnJlbW92ZSgnc2hvdycpO1xuICAgICAgdGhpcy50b2FzdEJhbm5lci50ZXh0Q29udGVudCA9ICcnO1xuICAgICAgaWYgKHRoaXMudG9hc3RUaW1lb3V0ICE9PSBudWxsKSB7XG4gICAgICAgIHdpbmRvdy5jbGVhclRpbWVvdXQodGhpcy50b2FzdFRpbWVvdXQpO1xuICAgICAgICB0aGlzLnRvYXN0VGltZW91dCA9IG51bGw7XG4gICAgICB9XG4gICAgICB0aGlzLnNjYWxpbmdCb3NzQmFubmVyLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBzZXRNdXRlTGFiZWwobXV0ZWQ6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBjb25zdCB0eHQgPSBtdXRlZCA/ICdBdWRpbzogT2ZmJyA6ICdBdWRpbzogT24nO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tdG9nZ2xlLW11dGUnKSEudGV4dENvbnRlbnQgPSB0eHQ7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1iYXR0bGUtbXV0ZScpIS50ZXh0Q29udGVudCA9IHR4dDtcbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGVMb3dIZWFsdGhQdWxzZShocDogbnVtYmVyLCBtYXhIcDogbnVtYmVyLCBhY3RpdmU6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBjb25zdCBsb3cgPSBhY3RpdmUgJiYgbWF4SHAgPiAwICYmIGhwIC8gbWF4SHAgPD0gMC4zO1xuICAgIHRoaXMubG93SHBWaWduZXR0ZS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBsb3cpO1xuICB9XG5cbiAgcHVibGljIHNob3dUb2FzdChtc2c6IHN0cmluZywgZHVyYXRpb25NcyA9IDI4MDApOiB2b2lkIHtcbiAgICB0aGlzLnRvYXN0QmFubmVyLnRleHRDb250ZW50ID0gbXNnO1xuICAgIHRoaXMudG9hc3RCYW5uZXIuY2xhc3NMaXN0LmFkZCgnc2hvdycpO1xuICAgIGlmICh0aGlzLnRvYXN0VGltZW91dCAhPT0gbnVsbCkgd2luZG93LmNsZWFyVGltZW91dCh0aGlzLnRvYXN0VGltZW91dCk7XG4gICAgdGhpcy50b2FzdFRpbWVvdXQgPSB3aW5kb3cuc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICB0aGlzLnRvYXN0QmFubmVyLmNsYXNzTGlzdC5yZW1vdmUoJ3Nob3cnKTtcbiAgICB9LCBkdXJhdGlvbk1zKTtcbiAgfVxuXG4gIHB1YmxpYyBzZXRTY2FsaW5nQm9zc0Jhbm5lcih0ZXh0OiBzdHJpbmcgfCBudWxsKTogdm9pZCB7XG4gICAgaWYgKCF0ZXh0KSB7XG4gICAgICB0aGlzLnNjYWxpbmdCb3NzQmFubmVyLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnNjYWxpbmdCb3NzQmFubmVyLnRleHRDb250ZW50ID0gdGV4dDtcbiAgICAgIHRoaXMuc2NhbGluZ0Jvc3NCYW5uZXIuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHNldEludGVyYWN0UHJvbXB0KGxhYmVsOiBzdHJpbmcgfCBudWxsKTogdm9pZCB7XG4gICAgaWYgKGxhYmVsID09PSB0aGlzLmxhc3RJbnRlcmFjdExhYmVsKSByZXR1cm47XG4gICAgdGhpcy5sYXN0SW50ZXJhY3RMYWJlbCA9IGxhYmVsO1xuICAgIGlmICghbGFiZWwpIHtcbiAgICAgIHRoaXMuaW50ZXJhY3RQcm9tcHQuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuaW50ZXJhY3RMYWJlbC50ZXh0Q29udGVudCA9IGxhYmVsO1xuICAgICAgdGhpcy5pbnRlcmFjdFByb21wdC5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgc3Bhd25GbG9hdGluZ051bWJlcih4OiBudW1iZXIsIHk6IG51bWJlciwgdGV4dDogc3RyaW5nLCBjb2xvcjogc3RyaW5nKTogdm9pZCB7XG4gICAgd2hpbGUgKHRoaXMuZmxvYXRpbmdOdW1iZXJzLmNoaWxkcmVuLmxlbmd0aCA+PSAxNikge1xuICAgICAgdGhpcy5mbG9hdGluZ051bWJlcnMuZmlyc3RFbGVtZW50Q2hpbGQ/LnJlbW92ZSgpO1xuICAgIH1cbiAgICBjb25zdCBlbCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIGVsLmNsYXNzTmFtZSA9ICdmbG9hdC1udW0nO1xuICAgIGVsLnRleHRDb250ZW50ID0gdGV4dDtcbiAgICBlbC5zdHlsZS5sZWZ0ID0gYCR7eH1weGA7XG4gICAgZWwuc3R5bGUudG9wID0gYCR7eX1weGA7XG4gICAgZWwuc3R5bGUuY29sb3IgPSBjb2xvcjtcbiAgICB0aGlzLmZsb2F0aW5nTnVtYmVycy5hcHBlbmRDaGlsZChlbCk7XG4gICAgd2luZG93LnNldFRpbWVvdXQoKCkgPT4gZWwucmVtb3ZlKCksIDExNTApO1xuICB9XG5cbiAgcHVibGljIHVwZGF0ZUV4cGxvcmVIdWQoXG4gICAgY3VzdG9tOiBXaXphcmRDdXN0b21pemF0aW9uLFxuICAgIHByb2c6IFBsYXllclByb2dyZXNzaW9uLFxuICAgIHJlYWxtSWQ6IFJlYWxtSWQsXG4gICAgYWN0aXZlTW91bnRJZDogTW91bnRJZCB8IG51bGxcbiAgKTogdm9pZCB7XG4gICAgdGhpcy5jdXN0b20uc2Nob29sID0gY3VzdG9tLnNjaG9vbDtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyhwcm9nKTtcbiAgICBjb25zdCByZWFsbSA9IFJFQUxNX0NPTkZJR1NbcmVhbG1JZF07XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLW5hbWUnKSEudGV4dENvbnRlbnQgPSBjdXN0b20ubmFtZTtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLWxldmVsJykhLnRleHRDb250ZW50ID0gYEx2LiAke3Byb2cubGV2ZWx9YDtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLWhwLXRleHQnKSEudGV4dENvbnRlbnQgPSBgJHtwcm9nLmhwfSAvICR7c3RhdHMubWF4SHB9YDtcbiAgICAoZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1ocC1iYXInKSBhcyBIVE1MRWxlbWVudCkuc3R5bGUud2lkdGggPSBgJHtNYXRoLm1heCgwLCBNYXRoLm1pbigxMDAsIChwcm9nLmhwIC8gc3RhdHMubWF4SHApICogMTAwKSl9JWA7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXhwLXRleHQnKSEudGV4dENvbnRlbnQgPSBgJHtwcm9nLnhwfSAvICR7cHJvZy54cFRvTmV4dH1gO1xuICAgIChkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXhwLWJhcicpIGFzIEhUTUxFbGVtZW50KS5zdHlsZS53aWR0aCA9IGAke01hdGgubWF4KDAsIE1hdGgubWluKDEwMCwgKHByb2cueHAgLyBwcm9nLnhwVG9OZXh0KSAqIDEwMCkpfSVgO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1nb2xkJykhLnRleHRDb250ZW50ID0gYEdvbGQ6ICR7cHJvZy5nb2xkfWA7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1lc3NlbmNlJykhLnRleHRDb250ZW50ID0gYEVzc2VuY2U6ICR7cHJvZy5lc3NlbmNlfWA7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1wZXQnKSEudGV4dENvbnRlbnQgPSBgJHtwcm9nLnBldC5uYW1lfSBMdi4ke3Byb2cucGV0LmxldmVsfWA7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXJlYWxtLW5hbWUnKSEudGV4dENvbnRlbnQgPSByZWFsbS5uYW1lO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtcmVhbG0tc3ViJykhLnRleHRDb250ZW50ID0gcmVhbG0uc3VidGl0bGU7XG5cbiAgICBjb25zdCBtb3VudEJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tdG9nZ2xlLW1vdW50JykhO1xuICAgIGlmIChhY3RpdmVNb3VudElkKSB7XG4gICAgICBtb3VudEJ0bi50ZXh0Q29udGVudCA9ICdEaXNtb3VudCBbTV0nO1xuICAgICAgbW91bnRCdG4uY2xhc3NMaXN0LmFkZCgnYnRuLW1vdW50LWFjdGl2ZScpO1xuICAgIH0gZWxzZSB7XG4gICAgICBtb3VudEJ0bi50ZXh0Q29udGVudCA9ICdNb3VudCBbTV0nO1xuICAgICAgbW91bnRCdG4uY2xhc3NMaXN0LnJlbW92ZSgnYnRuLW1vdW50LWFjdGl2ZScpO1xuICAgIH1cblxuICAgIGNvbnN0IHFMaXN0ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1xdWVzdC1saXN0JykhO1xuICAgIGNvbnN0IGFjdGl2ZVF1ZXN0cyA9IFFVRVNUX0RFRlMuZmlsdGVyKChxKSA9PiB7XG4gICAgICBjb25zdCBzdCA9IHByb2cucXVlc3RzW3EuaWRdPy5zdGF0dXM7XG4gICAgICByZXR1cm4gc3QgPT09ICdhY3RpdmUnIHx8IHN0ID09PSAnY29tcGxldGVkJztcbiAgICB9KTtcblxuICAgIGlmIChhY3RpdmVRdWVzdHMubGVuZ3RoID09PSAwKSB7XG4gICAgICBjb25zdCBhdmFpbCA9IFFVRVNUX0RFRlMuZmluZCgocSkgPT4gcHJvZy5xdWVzdHNbcS5pZF0/LnN0YXR1cyA9PT0gJ2F2YWlsYWJsZScpO1xuICAgICAgaWYgKGF2YWlsKSB7XG4gICAgICAgIGNvbnN0IHJOYW1lID0gUkVBTE1fQ09ORklHU1thdmFpbC5yZWFsbV0ubmFtZTtcbiAgICAgICAgcUxpc3QuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJxdWVzdC1pdGVtXCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LXRpdGxlXCI+TmV4dDogJHthdmFpbC50aXRsZX08L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtcmVhbG0taGludFwiPlNwZWFrIHRvICR7YXZhaWwuZ2l2ZXJOYW1lfSBpbiAke3JOYW1lfTwvZGl2PlxuICAgICAgICA8L2Rpdj5gO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgcUxpc3QuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJxdWVzdC1pdGVtXCI+PHNwYW4gY2xhc3M9XCJxdWVzdC1wcm9nXCI+QWxsIFJlYWxtIFF1ZXN0cyBDb21wbGV0ZWQhPC9zcGFuPjwvZGl2PmA7XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgdHJhY2tlZCA9XG4gICAgICBhY3RpdmVRdWVzdHMuZmluZCgocSkgPT4gcS5pZCA9PT0gcHJvZy50cmFja2VkUXVlc3RJZCkgfHxcbiAgICAgIGFjdGl2ZVF1ZXN0cy5maW5kKChxKSA9PiBxLnJlYWxtID09PSByZWFsbUlkKSB8fFxuICAgICAgYWN0aXZlUXVlc3RzWzBdO1xuXG4gICAgY29uc3QgcXAgPSBwcm9nLnF1ZXN0c1t0cmFja2VkLmlkXTtcbiAgICBjb25zdCBkb25lID0gcXAuc3RhdHVzID09PSAnY29tcGxldGVkJztcbiAgICBjb25zdCBwY3QgPSBNYXRoLm1pbigxMDAsIE1hdGgucm91bmQoKHFwLmNvdW50IC8gdHJhY2tlZC50YXJnZXRDb3VudCkgKiAxMDApKTtcbiAgICBjb25zdCBxUmVhbG1OYW1lID0gUkVBTE1fQ09ORklHU1t0cmFja2VkLnJlYWxtXS5uYW1lO1xuICAgIGNvbnN0IHJlYWxtSGludCA9IGRvbmVcbiAgICAgID8gYFJldHVybiB0byAke3RyYWNrZWQuZ2l2ZXJOYW1lfSAoJHtxUmVhbG1OYW1lfSlgXG4gICAgICA6IHRyYWNrZWQucmVhbG0gIT09IHJlYWxtSWRcbiAgICAgICAgPyBgVHJhdmVsIHRvICR7cVJlYWxtTmFtZX1gXG4gICAgICAgIDogYEluICR7cVJlYWxtTmFtZX1gO1xuICAgIGNvbnN0IG90aGVyc0NvdW50ID0gYWN0aXZlUXVlc3RzLmxlbmd0aCAtIDE7XG5cbiAgICBxTGlzdC5pbm5lckhUTUwgPSBgXG4gICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtaXRlbVwiPlxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtdGl0bGVcIj4ke2RvbmUgPyAnXHUyNzEzICcgOiAnXHUyNjA1ICd9JHt0cmFja2VkLnRpdGxlfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtcmVhbG0taGludFwiPiR7cmVhbG1IaW50fTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiYmFyLXRyYWNrXCIgc3R5bGU9XCJoZWlnaHQ6N3B4OyBtYXJnaW46MnB4IDA7XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImJhci1maWxsICR7ZG9uZSA/ICdwZXQtZmlsbCcgOiAneHAtZmlsbCd9XCIgc3R5bGU9XCJ3aWR0aDoke3BjdH0lXCI+PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtcHJvZ1wiPiR7ZG9uZSA/ICdSZWFkeSB0byBUdXJuIEluIScgOiBgT2JqZWN0aXZlOiAke3FwLmNvdW50fSAvICR7dHJhY2tlZC50YXJnZXRDb3VudH1gfSR7b3RoZXJzQ291bnQgPiAwID8gYCBcdTAwQjcgKyR7b3RoZXJzQ291bnR9IG1vcmVgIDogJyd9PC9kaXY+XG4gICAgICA8L2Rpdj5cbiAgICBgO1xuICB9XG5cbiAgcHVibGljIHVwZGF0ZUJhdHRsZUh1ZChcbiAgICBiYXR0bGU6IEJhdHRsZVN0YXRlLFxuICAgIGNhbkFmZm9yZDogKGNhcmRJZDogc3RyaW5nKSA9PiBib29sZWFuXG4gICk6IHZvaWQge1xuICAgIC8vIFBsYXllciBwYW5lbFxuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdiYXQtcGxheWVyLW5hbWUnKSEudGV4dENvbnRlbnQgPSBiYXR0bGUucGxheWVyLm5hbWU7XG4gICAgY29uc3QgcFNjaG9vbCA9IFNDSE9PTF9JTkZPW2JhdHRsZS5wbGF5ZXIuc2Nob29sXTtcbiAgICBjb25zdCBwU2Nob29sRWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LXBsYXllci1zY2hvb2wnKSE7XG4gICAgcFNjaG9vbEVsLnRleHRDb250ZW50ID0gcFNjaG9vbC5uYW1lO1xuICAgIHBTY2hvb2xFbC5zdHlsZS5jb2xvciA9IHBTY2hvb2wuY29sb3I7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LXBsYXllci1ocC10ZXh0JykhLnRleHRDb250ZW50ID0gYCR7YmF0dGxlLnBsYXllci5ocH0gLyAke2JhdHRsZS5wbGF5ZXIubWF4SHB9YDtcbiAgICAoZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2JhdC1wbGF5ZXItaHAtYmFyJykgYXMgSFRNTEVsZW1lbnQpLnN0eWxlLndpZHRoID0gYCR7TWF0aC5tYXgoMCwgKGJhdHRsZS5wbGF5ZXIuaHAgLyBiYXR0bGUucGxheWVyLm1heEhwKSAqIDEwMCl9JWA7XG4gICAgdGhpcy5yZW5kZXJQaXBzKGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdiYXQtcGxheWVyLXBpcHMnKSEsIGJhdHRsZS5wbGF5ZXIucGlwcyk7XG4gICAgdGhpcy5yZW5kZXJUYWdzKGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdiYXQtcGxheWVyLXRhZ3MnKSEsIGJhdHRsZS5wbGF5ZXIuYmxhZGVzLCBiYXR0bGUucGxheWVyLndhcmRzLCBiYXR0bGUucGxheWVyLnRyYXBzKTtcblxuICAgIC8vIE11bHRpLUVuZW15IFBhbmVsc1xuICAgIGNvbnN0IGVuZW1pZXNXcmFwID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2JhdC1lbmVtaWVzLXdyYXAnKSE7XG4gICAgZW5lbWllc1dyYXAuaW5uZXJIVE1MID0gJyc7XG4gICAgYmF0dGxlLmVuZW1pZXMuZm9yRWFjaCgoZW5lbXksIGlkeCkgPT4ge1xuICAgICAgY29uc3QgZVNjaG9vbCA9IFNDSE9PTF9JTkZPW2VuZW15LnNjaG9vbF07XG4gICAgICBjb25zdCBhbGl2ZSA9IGVuZW15LmhwID4gMDtcbiAgICAgIGNvbnN0IGlzVGFyZ2V0ZWQgPSBiYXR0bGUuc2VsZWN0ZWRUYXJnZXRJbmRleCA9PT0gaWR4ICYmIGFsaXZlO1xuICAgICAgY29uc3QgYm94ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBib3guY2xhc3NOYW1lID0gYGdyaW1vaXJlLXBhbmVsIGNvbWJhdGFudC1ib3ggJHtiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxID8gJ2VuZW15LXRhcmdldGFibGUnIDogJyd9ICR7aXNUYXJnZXRlZCA/ICd0YXJnZXRlZCcgOiAnJ30gJHshYWxpdmUgPyAnZGVmZWF0ZWQnIDogJyd9YDtcbiAgICAgIGlmIChhbGl2ZSAmJiBiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxKSB7XG4gICAgICAgIGJveC50aXRsZSA9ICdDbGljayB0byB0YXJnZXQgdGhpcyBmb2UnO1xuICAgICAgICBib3gub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25TZWxlY3RCYXR0bGVUYXJnZXQoaWR4KTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgaHBQY3QgPSBNYXRoLm1heCgwLCAoZW5lbXkuaHAgLyBlbmVteS5tYXhIcCkgKiAxMDApO1xuICAgICAgYm94LmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInN0YXR1cy1oZWFkZXJcIj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cIndpemFyZC1uYW1lXCIgc3R5bGU9XCJmb250LXNpemU6JHtiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxID8gJzE1cHgnIDogJzE4cHgnfVwiPiR7ZW5lbXkubmFtZX08L3NwYW4+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJsZXZlbC1waWxsXCIgc3R5bGU9XCJjb2xvcjoke2VTY2hvb2wuY29sb3J9XCI+JHtlU2Nob29sLm5hbWV9PC9zcGFuPlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgJHtiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxID8gYDxkaXYgc3R5bGU9XCJkaXNwbGF5OmZsZXg7IGp1c3RpZnktY29udGVudDpzcGFjZS1iZXR3ZWVuOyBhbGlnbi1pdGVtczpjZW50ZXI7XCI+XG4gICAgICAgICAgPHNwYW4gc3R5bGU9XCJmb250LXNpemU6MTFweDsgY29sb3I6dmFyKC0tdGV4dC1tdXRlZCk7XCI+JHtlbmVteS5pc01pbmlvbiA/ICdNaW5pb24nIDogJ0Jvc3MnfTwvc3Bhbj5cbiAgICAgICAgICAke2lzVGFyZ2V0ZWQgPyAnPHNwYW4gY2xhc3M9XCJ0YXJnZXQtYmFkZ2VcIj5UYXJnZXQ8L3NwYW4+JyA6ICFhbGl2ZSA/ICc8c3BhbiBjbGFzcz1cInRhcmdldC1iYWRnZVwiIHN0eWxlPVwiYm9yZGVyLWNvbG9yOiM5NGEzYjg7Y29sb3I6Izk0YTNiODtcIj5EZWZlYXRlZDwvc3Bhbj4nIDogJzxzcGFuIHN0eWxlPVwiZm9udC1zaXplOjExcHg7Y29sb3I6dmFyKC0tdGV4dC1tdXRlZCk7XCI+VGFwIHRvIHRhcmdldDwvc3Bhbj4nfVxuICAgICAgICA8L2Rpdj5gIDogJyd9XG4gICAgICAgIDxkaXYgY2xhc3M9XCJiYXItd3JhcFwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJiYXItbGFiZWxcIj48c3Bhbj5IUDwvc3Bhbj48c3Bhbj4ke2VuZW15LmhwfSAvICR7ZW5lbXkubWF4SHB9PC9zcGFuPjwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJiYXItdHJhY2tcIj48ZGl2IGNsYXNzPVwiYmFyLWZpbGwgaHAtZmlsbFwiIHN0eWxlPVwid2lkdGg6JHtocFBjdH0lXCI+PC9kaXY+PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicGlwLXJvd1wiIGRhdGEtcGlwcz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInN0YXR1cy10YWdzXCIgZGF0YS10YWdzPjwvZGl2PlxuICAgICAgYDtcbiAgICAgIHRoaXMucmVuZGVyUGlwcyhib3gucXVlcnlTZWxlY3RvcignW2RhdGEtcGlwc10nKSBhcyBIVE1MRWxlbWVudCwgZW5lbXkucGlwcyk7XG4gICAgICB0aGlzLnJlbmRlclRhZ3MoYm94LnF1ZXJ5U2VsZWN0b3IoJ1tkYXRhLXRhZ3NdJykgYXMgSFRNTEVsZW1lbnQsIGVuZW15LmJsYWRlcywgZW5lbXkud2FyZHMsIGVuZW15LnRyYXBzKTtcbiAgICAgIGVuZW1pZXNXcmFwLmFwcGVuZENoaWxkKGJveCk7XG4gICAgfSk7XG5cbiAgICAvLyBMb2dcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LWxvZycpIS50ZXh0Q29udGVudCA9IGJhdHRsZS5sb2c7XG5cbiAgICAvLyBQYXNzIGJ1dHRvblxuICAgIGNvbnN0IHBhc3NCdG4gPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLWJhdHRsZS1wYXNzJykgYXMgSFRNTEJ1dHRvbkVsZW1lbnQ7XG4gICAgcGFzc0J0bi5kaXNhYmxlZCA9IGJhdHRsZS50dXJuICE9PSAncGxheWVyJztcblxuICAgIC8vIEhhbmQgY2FyZHNcbiAgICBjb25zdCBoYW5kRWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LWNhcmQtaGFuZCcpITtcbiAgICBoYW5kRWwuaW5uZXJIVE1MID0gJyc7XG4gICAgYmF0dGxlLmhhbmQuZm9yRWFjaCgoY2FyZElkLCBpZHgpID0+IHtcbiAgICAgIGNvbnN0IGNhcmQgPSBDQVJEX01BUFtjYXJkSWRdO1xuICAgICAgaWYgKCFjYXJkKSByZXR1cm47XG4gICAgICBjb25zdCBhZmZvcmRhYmxlID0gYmF0dGxlLnR1cm4gPT09ICdwbGF5ZXInICYmIGNhbkFmZm9yZChjYXJkSWQpO1xuICAgICAgY29uc3Qgc0luZm8gPSBTQ0hPT0xfSU5GT1tjYXJkLnNjaG9vbF07XG5cbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9IGBzcGVsbC1jYXJkICR7YWZmb3JkYWJsZSA/ICcnIDogJ2Rpc2FibGVkJ31gO1xuICAgICAgYnRuLnN0eWxlLmJvcmRlckNvbG9yID0gYWZmb3JkYWJsZSA/IHNJbmZvLmNvbG9yIDogJ3JnYmEoMjU1LDI1NSwyNTUsMC4yMiknO1xuICAgICAgYnRuLmRpc2FibGVkID0gIWFmZm9yZGFibGU7XG4gICAgICBidG4uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC10b3BcIj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtY29zdFwiPiR7Y2FyZC5waXBDb3N0fTwvc3Bhbj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtc2Nob29sXCIgc3R5bGU9XCJjb2xvcjoke3NJbmZvLmNvbG9yfVwiPiR7c0luZm8ubmFtZX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC10aXRsZVwiPiR7Y2FyZC5uYW1lfSAke2NhcmQuYW9lID8gJzxzcGFuIGNsYXNzPVwiYW9lLWJhZGdlXCI+QUxMPC9zcGFuPicgOiAnJ308L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtZGVzY1wiPiR7Y2FyZC5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtbWV0YVwiPlxuICAgICAgICAgIDxzcGFuPiR7Y2FyZC50eXBlLnRvVXBwZXJDYXNlKCl9PC9zcGFuPlxuICAgICAgICAgIDxzcGFuPiR7Y2FyZC5hY2N1cmFjeX0lIEFjYzwvc3Bhbj5cbiAgICAgICAgPC9kaXY+XG4gICAgICBgO1xuICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB0aGlzLmNiLm9uUGxheUNhcmQoaWR4KTtcbiAgICAgIGhhbmRFbC5hcHBlbmRDaGlsZChidG4pO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJQaXBzKGNvbnRhaW5lcjogSFRNTEVsZW1lbnQsIHBpcHM6IEFycmF5PHsgcG93ZXI6IGJvb2xlYW4gfT4pOiB2b2lkIHtcbiAgICBjb250YWluZXIuaW5uZXJIVE1MID0gJyc7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCA3OyBpKyspIHtcbiAgICAgIGNvbnN0IG9yYiA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICAgIGlmIChpIDwgcGlwcy5sZW5ndGgpIHtcbiAgICAgICAgb3JiLmNsYXNzTmFtZSA9IGBwaXAtb3JiICR7cGlwc1tpXS5wb3dlciA/ICdwb3dlcicgOiAnJ31gO1xuICAgICAgICBvcmIudGl0bGUgPSBwaXBzW2ldLnBvd2VyID8gJ1Bvd2VyIFBpcCAoMnggZm9yIG1hdGNoaW5nIHNjaG9vbCknIDogJ0FyY2FuZSBQaXAnO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgb3JiLmNsYXNzTmFtZSA9ICdwaXAtb3JiIGVtcHR5JztcbiAgICAgIH1cbiAgICAgIGNvbnRhaW5lci5hcHBlbmRDaGlsZChvcmIpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyVGFncyhjb250YWluZXI6IEhUTUxFbGVtZW50LCBibGFkZXM6IG51bWJlcltdLCB3YXJkczogbnVtYmVyW10sIHRyYXBzOiBudW1iZXJbXSk6IHZvaWQge1xuICAgIGNvbnRhaW5lci5pbm5lckhUTUwgPSAnJztcbiAgICBibGFkZXMuZm9yRWFjaCgoYikgPT4ge1xuICAgICAgY29uc3QgcyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICAgIHMuY2xhc3NOYW1lID0gJ3N0YXR1cy10YWcgYmxhZGUnO1xuICAgICAgcy50ZXh0Q29udGVudCA9IGArJHtifSUgQmxhZGVgO1xuICAgICAgY29udGFpbmVyLmFwcGVuZENoaWxkKHMpO1xuICAgIH0pO1xuICAgIHdhcmRzLmZvckVhY2goKHcpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgICBzLmNsYXNzTmFtZSA9ICdzdGF0dXMtdGFnJztcbiAgICAgIHMudGV4dENvbnRlbnQgPSBgLSR7d30lIFdhcmRgO1xuICAgICAgY29udGFpbmVyLmFwcGVuZENoaWxkKHMpO1xuICAgIH0pO1xuICAgIHRyYXBzLmZvckVhY2goKHQpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgICBzLmNsYXNzTmFtZSA9ICdzdGF0dXMtdGFnIHRyYXAnO1xuICAgICAgcy50ZXh0Q29udGVudCA9IGArJHt0fSUgVHJhcGA7XG4gICAgICBjb250YWluZXIuYXBwZW5kQ2hpbGQocyk7XG4gICAgfSk7XG4gIH1cblxuICBwdWJsaWMgb3BlbkdyaW1vaXJlTW9kYWwoXG4gICAgcHJvZzogUGxheWVyUHJvZ3Jlc3Npb24sXG4gICAgdGFiPzogR3JpbW9pcmVUYWIsXG4gICAgYWN0aXZlTW91bnRJZDogTW91bnRJZCB8IG51bGwgPSBudWxsLFxuICAgIGN1cnJlbnRSZWFsbTogUmVhbG1JZCA9ICdzdW5saXRfY291cnR5YXJkJ1xuICApOiB2b2lkIHtcbiAgICB0aGlzLnN0b3BBY3RpdmVNaW5pZ2FtZSgpO1xuICAgIGlmICh0YWIpIHRoaXMuY3VycmVudE1vZGFsVGFiID0gdGFiO1xuICAgIHRoaXMubW9kYWxPcGVuID0gdHJ1ZTtcbiAgICB0aGlzLm1vZGFsVGl0bGUudGV4dENvbnRlbnQgPVxuICAgICAgdGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdxdWVzdHMnXG4gICAgICAgID8gJ1dpemFyZCBRdWVzdCBMb2cnXG4gICAgICAgIDogdGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdtb3VudHMnXG4gICAgICAgICAgPyAnTWFnaWNhbCBNb3VudHMnXG4gICAgICAgICAgOiB0aGlzLmN1cnJlbnRNb2RhbFRhYiA9PT0gJ2RlY2snXG4gICAgICAgICAgICA/ICdTcGVsbCBHcmltb2lyZSAmIERlY2tidWlsZGVyJ1xuICAgICAgICAgICAgOiAnU3BlbGx3ZWF2ZXIgR3JpbW9pcmUnO1xuICAgIHRoaXMubW9kYWxCYWNrZHJvcC5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsVGFicy5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcblxuICAgIGNvbnN0IGFjdGl2ZUNvdW50ID0gUVVFU1RfREVGUy5maWx0ZXIoKHEpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBwcm9nLnF1ZXN0c1txLmlkXT8uc3RhdHVzO1xuICAgICAgcmV0dXJuIHMgPT09ICdhY3RpdmUnIHx8IHMgPT09ICdjb21wbGV0ZWQnO1xuICAgIH0pLmxlbmd0aDtcblxuICAgIGNvbnN0IHRhYnM6IEFycmF5PHsgaWQ6IEdyaW1vaXJlVGFiOyBsYWJlbDogc3RyaW5nIH0+ID0gW1xuICAgICAgeyBpZDogJ3F1ZXN0cycsIGxhYmVsOiBgUXVlc3QgTG9nICgke2FjdGl2ZUNvdW50fSlgIH0sXG4gICAgICB7IGlkOiAnbW91bnRzJywgbGFiZWw6IGBNb3VudHMgKCR7cHJvZy5vd25lZE1vdW50SWRzLmxlbmd0aH0vJHtNT1VOVF9ERUZTLmxlbmd0aH0pYCB9LFxuICAgICAgeyBpZDogJ2dlYXInLCBsYWJlbDogJ0VxdWlwbWVudCAmIENyYWZ0JyB9LFxuICAgICAgeyBpZDogJ2RlY2snLCBsYWJlbDogYFNwZWxsIERlY2sgKCR7cHJvZy5kZWNrQ2FyZElkcy5sZW5ndGh9KWAgfSxcbiAgICAgIHsgaWQ6ICdwZXQnLCBsYWJlbDogJ0NvbXBhbmlvbiBQZXQnIH0sXG4gICAgXTtcbiAgICB0aGlzLm1vZGFsVGFicy5pbm5lckhUTUwgPSAnJztcbiAgICBmb3IgKGNvbnN0IHQgb2YgdGFicykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5jdXJyZW50TW9kYWxUYWIgPT09IHQuaWQgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgIGJ0bi50ZXh0Q29udGVudCA9IHQubGFiZWw7XG4gICAgICBidG4ub25jbGljayA9ICgpID0+IHRoaXMub3BlbkdyaW1vaXJlTW9kYWwocHJvZywgdC5pZCwgYWN0aXZlTW91bnRJZCwgY3VycmVudFJlYWxtKTtcbiAgICAgIHRoaXMubW9kYWxUYWJzLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuXG4gICAgdGhpcy5tb2RhbEJvZHkuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBpZiAodGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdnZWFyJykge1xuICAgICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHMocHJvZyk7XG4gICAgICBjb25zdCBzdW1tYXJ5ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBzdW1tYXJ5LmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgc3VtbWFyeS5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+V2l6YXJkIEF0dHJpYnV0ZXMgKEx2LiAke3Byb2cubGV2ZWx9KTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPlxuICAgICAgICAgIE1heCBIUDogPHN0cm9uZz4ke3N0YXRzLm1heEhwfTwvc3Ryb25nPiBcdTAwQjcgU3BlbGwgUG93ZXI6IDxzdHJvbmc+KyR7c3RhdHMuc3BlbGxQb3dlclBjdH0lPC9zdHJvbmc+IFx1MDBCNyBQb3dlciBQaXA6IDxzdHJvbmc+JHtzdGF0cy5wb3dlclBpcENoYW5jZX0lPC9zdHJvbmc+IFx1MDBCNyBEZWZlbnNlOiA8c3Ryb25nPiR7c3RhdHMuZGVmZW5zZVBjdH0lPC9zdHJvbmc+IFx1MDBCNyBDcml0OiA8c3Ryb25nPiR7c3RhdHMuY3JpdENoYW5jZVBjdH0lPC9zdHJvbmc+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPkdvbGQ6IDxzdHJvbmc+JHtwcm9nLmdvbGR9PC9zdHJvbmc+IFx1MDBCNyBBc3RyYWwgRXNzZW5jZTogPHN0cm9uZz4ke3Byb2cuZXNzZW5jZX08L3N0cm9uZz48L2Rpdj5cbiAgICAgIGA7XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChzdW1tYXJ5KTtcblxuICAgICAgY29uc3Qgc2Nob29sQ2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgc2Nob29sQ2FyZC5jbGFzc05hbWUgPSAnaXRlbS1jYXJkJztcbiAgICAgIGNvbnN0IGN1ckluZm8gPSBTQ0hPT0xfSU5GT1t0aGlzLmN1c3RvbS5zY2hvb2xdO1xuICAgICAgc2Nob29sQ2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+QWN0aXZlIEVsZW1lbnRhbCBTY2hvb2wgPHNwYW4gc3R5bGU9XCJjb2xvcjoke2N1ckluZm8uY29sb3J9OyBmb250LXNpemU6MTNweDsgbWFyZ2luLWxlZnQ6NnB4O1wiPiR7Y3VySW5mby5uYW1lfSBBdXJhPC9zcGFuPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiIHN0eWxlPVwibWFyZ2luLWJvdHRvbTo4cHg7XCI+JHtjdXJJbmZvLm1vdHRvfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2hpcC1yb3dcIiBkYXRhLXNjaG9vbC1hdHR1bmU+PC9kaXY+XG4gICAgICBgO1xuICAgICAgY29uc3QgYXR0dW5lUm93ID0gc2Nob29sQ2FyZC5xdWVyeVNlbGVjdG9yKCdbZGF0YS1zY2hvb2wtYXR0dW5lXScpIGFzIEhUTUxFbGVtZW50O1xuICAgICAgY29uc3QgYWxsU2Nob29sczogU2Nob29sSWRbXSA9IFsnZW1iZXInLCAnZnJvc3QnLCAndGVtcGVzdCcsICd2ZXJkYW50JywgJ2FzdHJhbCddO1xuICAgICAgZm9yIChjb25zdCBzIG9mIGFsbFNjaG9vbHMpIHtcbiAgICAgICAgY29uc3QgaW5mbyA9IFNDSE9PTF9JTkZPW3NdO1xuICAgICAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgYnRuLmNsYXNzTmFtZSA9IGBjaGlwLWJ0biAke3RoaXMuY3VzdG9tLnNjaG9vbCA9PT0gcyA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgICBidG4uc3R5bGUuYm9yZGVyQ29sb3IgPSB0aGlzLmN1c3RvbS5zY2hvb2wgPT09IHMgPyBpbmZvLmNvbG9yIDogJyc7XG4gICAgICAgIGJ0bi50ZXh0Q29udGVudCA9IGluZm8ubmFtZTtcbiAgICAgICAgYnRuLnRpdGxlID0gaW5mby5tb3R0bztcbiAgICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5jdXN0b20uc2Nob29sID0gcztcbiAgICAgICAgICB0aGlzLmNiLm9uQ2hhbmdlU2Nob29sKHMpO1xuICAgICAgICB9O1xuICAgICAgICBhdHR1bmVSb3cuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICAgIH1cbiAgICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKHNjaG9vbENhcmQpO1xuXG4gICAgICBjb25zdCBncmlkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBncmlkLmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIEdFQVJfSVRFTVMpIHtcbiAgICAgICAgY29uc3Qgb3duZWQgPSBwcm9nLm93bmVkR2Vhcklkcy5pbmNsdWRlcyhpdGVtLmlkKTtcbiAgICAgICAgY29uc3QgZXF1aXBwZWQgPSBwcm9nLmVxdWlwcGVkW2l0ZW0uc2xvdCBhcyBHZWFyU2xvdF0gPT09IGl0ZW0uaWQ7XG4gICAgICAgIGNvbnN0IGNhcmQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgICAgY2FyZC5jbGFzc05hbWUgPSBgaXRlbS1jYXJkICR7ZXF1aXBwZWQgPyAnZXF1aXBwZWQnIDogJyd9YDtcbiAgICAgICAgY2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tdGl0bGVcIj4ke2l0ZW0ubmFtZX08L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7aXRlbS5yYXJpdHl9ICR7aXRlbS5zbG90LnRvVXBwZXJDYXNlKCl9PC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj4rJHtpdGVtLmJvbnVzSHB9IEhQIFx1MDBCNyArJHtpdGVtLmJvbnVzU3BlbGxQb3dlcn0lIFB3ciBcdTAwQjcgKyR7aXRlbS5ib251c1Bvd2VyUGlwfSUgUFAgXHUwMEI3ICske2l0ZW0uYm9udXNEZWZlbnNlfSUgRGVmPC9kaXY+XG4gICAgICAgIGA7XG4gICAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBidG4uY2xhc3NOYW1lID0gJ2J0biBidG4tc20nO1xuICAgICAgICBpZiAoZXF1aXBwZWQpIHtcbiAgICAgICAgICBidG4udGV4dENvbnRlbnQgPSAnRXF1aXBwZWQnO1xuICAgICAgICAgIGJ0bi5kaXNhYmxlZCA9IHRydWU7XG4gICAgICAgIH0gZWxzZSBpZiAob3duZWQpIHtcbiAgICAgICAgICBidG4udGV4dENvbnRlbnQgPSAnRXF1aXAnO1xuICAgICAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5jYi5vbkVxdWlwR2VhcihpdGVtLmlkKTtcbiAgICAgICAgfSBlbHNlIGlmIChpdGVtLmNyYWZ0R29sZCAhPT0gdW5kZWZpbmVkICYmIGl0ZW0uY3JhZnRFc3NlbmNlICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgICBjb25zdCBjYW5DcmFmdCA9IHByb2cuZ29sZCA+PSBpdGVtLmNyYWZ0R29sZCAmJiBwcm9nLmVzc2VuY2UgPj0gaXRlbS5jcmFmdEVzc2VuY2U7XG4gICAgICAgICAgYnRuLnRleHRDb250ZW50ID0gYENyYWZ0ICgke2l0ZW0uY3JhZnRHb2xkfWcsICR7aXRlbS5jcmFmdEVzc2VuY2V9IEVzcylgO1xuICAgICAgICAgIGJ0bi5kaXNhYmxlZCA9ICFjYW5DcmFmdDtcbiAgICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25DcmFmdEdlYXIoaXRlbS5pZCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgYnRuLnRleHRDb250ZW50ID0gJ0xvY2tlZCc7XG4gICAgICAgICAgYnRuLmRpc2FibGVkID0gdHJ1ZTtcbiAgICAgICAgfVxuICAgICAgICBjYXJkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgICAgIGdyaWQuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgICB9XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuY3VycmVudE1vZGFsVGFiID09PSAnZGVjaycpIHtcbiAgICAgIHRoaXMucmVuZGVyRGVja1RhYihwcm9nLCBhY3RpdmVNb3VudElkLCBjdXJyZW50UmVhbG0pO1xuICAgIH0gZWxzZSBpZiAodGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdtb3VudHMnKSB7XG4gICAgICB0aGlzLnJlbmRlck1vdW50c1RhYihwcm9nLCBhY3RpdmVNb3VudElkKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuY3VycmVudE1vZGFsVGFiID09PSAncGV0Jykge1xuICAgICAgdGhpcy5yZW5kZXJQZXRUYWIocHJvZywgY3VycmVudFJlYWxtKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuY3VycmVudE1vZGFsVGFiID09PSAncXVlc3RzJykge1xuICAgICAgdGhpcy5yZW5kZXJRdWVzdExvZ1RhYihwcm9nLCBhY3RpdmVNb3VudElkLCBjdXJyZW50UmVhbG0pO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyRGVja1RhYihcbiAgICBwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbixcbiAgICBhY3RpdmVNb3VudElkOiBNb3VudElkIHwgbnVsbCxcbiAgICBjdXJyZW50UmVhbG06IFJlYWxtSWRcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgdW5sb2NrZWRDb3VudCA9IHByb2cudW5sb2NrZWRDYXJkSWRzLmxlbmd0aDtcbiAgICBjb25zdCB0b3RhbENvdW50ID0gU1BFTExfQ0FSRFMubGVuZ3RoO1xuICAgIGNvbnN0IHVubG9ja1BjdCA9IE1hdGgucm91bmQoKHVubG9ja2VkQ291bnQgLyB0b3RhbENvdW50KSAqIDEwMCk7XG5cbiAgICBjb25zdCBoZWFkZXJDYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgaGVhZGVyQ2FyZC5jbGFzc05hbWUgPSAnaXRlbS1jYXJkJztcbiAgICBoZWFkZXJDYXJkLmlubmVySFRNTCA9IGBcbiAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS10aXRsZVwiPlNwZWxsIENvbGxlY3Rpb246ICR7dW5sb2NrZWRDb3VudH0gLyAke3RvdGFsQ291bnR9IFVubG9ja2VkPC9kaXY+XG4gICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGxcIj5BY3RpdmUgRGVjazogJHtwcm9nLmRlY2tDYXJkSWRzLmxlbmd0aH0gQ2FyZHM8L3NwYW4+XG4gICAgICA8L2Rpdj5cbiAgICAgIDxkaXYgY2xhc3M9XCJiYXItdHJhY2tcIiBzdHlsZT1cImhlaWdodDo4cHg7IG1hcmdpbjoycHggMDtcIj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImJhci1maWxsIHhwLWZpbGxcIiBzdHlsZT1cIndpZHRoOiR7dW5sb2NrUGN0fSVcIj48L2Rpdj5cbiAgICAgIDwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5MZXZlbCB1cCB5b3VyIFdpemFyZCBvciBkZWZlYXQgU2NhbGluZyAmYW1wOyBTb3ZlcmVpZ24gQm9zc2VzIHRvIHVubG9jayBwb3dlcmZ1bCBuZXcgc3BlbGxzISBDbGljayB1bmxvY2tlZCBjYXJkcyB0byBhZGQvcmVtb3ZlIGNvcGllcyAobWluIDggY2FyZHMsIG1heCAyIGNvcGllcyBlYWNoKS48L2Rpdj5cbiAgICBgO1xuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGhlYWRlckNhcmQpO1xuXG4gICAgLy8gU2Nob29sIGZpbHRlciByb3dcbiAgICBjb25zdCBzY2hvb2xSb3cgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBzY2hvb2xSb3cuY2xhc3NOYW1lID0gJ3F1ZXN0LWxvZy1maWx0ZXJzJztcbiAgICBjb25zdCBzY2hvb2xDaG9pY2VzOiBBcnJheTx7IGlkOiAnYWxsJyB8IFNjaG9vbElkOyBsYWJlbDogc3RyaW5nIH0+ID0gW1xuICAgICAgeyBpZDogJ2FsbCcsIGxhYmVsOiAnQWxsIFNjaG9vbHMnIH0sXG4gICAgICB7IGlkOiAnZW1iZXInLCBsYWJlbDogJ0VtYmVyJyB9LFxuICAgICAgeyBpZDogJ2Zyb3N0JywgbGFiZWw6ICdGcm9zdCcgfSxcbiAgICAgIHsgaWQ6ICd0ZW1wZXN0JywgbGFiZWw6ICdUZW1wZXN0JyB9LFxuICAgICAgeyBpZDogJ3ZlcmRhbnQnLCBsYWJlbDogJ1ZlcmRhbnQnIH0sXG4gICAgICB7IGlkOiAnYXN0cmFsJywgbGFiZWw6ICdBc3RyYWwnIH0sXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IHNjIG9mIHNjaG9vbENob2ljZXMpIHtcbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9IGBjaGlwLWJ0biAke3RoaXMuZGVja1NjaG9vbEZpbHRlciA9PT0gc2MuaWQgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgIGlmIChzYy5pZCAhPT0gJ2FsbCcpIGJ0bi5zdHlsZS5ib3JkZXJDb2xvciA9IHRoaXMuZGVja1NjaG9vbEZpbHRlciA9PT0gc2MuaWQgPyBTQ0hPT0xfSU5GT1tzYy5pZF0uY29sb3IgOiAnJztcbiAgICAgIGJ0bi50ZXh0Q29udGVudCA9IHNjLmxhYmVsO1xuICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgIHRoaXMuZGVja1NjaG9vbEZpbHRlciA9IHNjLmlkO1xuICAgICAgICB0aGlzLm9wZW5Hcmltb2lyZU1vZGFsKHByb2csICdkZWNrJywgYWN0aXZlTW91bnRJZCwgY3VycmVudFJlYWxtKTtcbiAgICAgIH07XG4gICAgICBzY2hvb2xSb3cuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoc2Nob29sUm93KTtcblxuICAgIC8vIExvY2sgc3RhdHVzIGZpbHRlciByb3dcbiAgICBjb25zdCBsb2NrUm93ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgbG9ja1Jvdy5jbGFzc05hbWUgPSAncXVlc3QtbG9nLWZpbHRlcnMnO1xuICAgIGNvbnN0IGxvY2tDaG9pY2VzOiBBcnJheTx7IGlkOiAnYWxsJyB8ICd1bmxvY2tlZCcgfCAnbG9ja2VkJzsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdhbGwnLCBsYWJlbDogJ0FsbCBTcGVsbHMnIH0sXG4gICAgICB7IGlkOiAndW5sb2NrZWQnLCBsYWJlbDogYFVubG9ja2VkICgke3VubG9ja2VkQ291bnR9KWAgfSxcbiAgICAgIHsgaWQ6ICdsb2NrZWQnLCBsYWJlbDogYExvY2tlZCAoJHt0b3RhbENvdW50IC0gdW5sb2NrZWRDb3VudH0pYCB9LFxuICAgIF07XG4gICAgZm9yIChjb25zdCBsayBvZiBsb2NrQ2hvaWNlcykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5kZWNrTG9ja0ZpbHRlciA9PT0gbGsuaWQgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgIGJ0bi50ZXh0Q29udGVudCA9IGxrLmxhYmVsO1xuICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgIHRoaXMuZGVja0xvY2tGaWx0ZXIgPSBsay5pZDtcbiAgICAgICAgdGhpcy5vcGVuR3JpbW9pcmVNb2RhbChwcm9nLCAnZGVjaycsIGFjdGl2ZU1vdW50SWQsIGN1cnJlbnRSZWFsbSk7XG4gICAgICB9O1xuICAgICAgbG9ja1Jvdy5hcHBlbmRDaGlsZChidG4pO1xuICAgIH1cbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChsb2NrUm93KTtcblxuICAgIGNvbnN0IGZpbHRlcmVkQ2FyZHMgPSBTUEVMTF9DQVJEUy5maWx0ZXIoKGMpID0+IHtcbiAgICAgIGlmICh0aGlzLmRlY2tTY2hvb2xGaWx0ZXIgIT09ICdhbGwnICYmIGMuc2Nob29sICE9PSB0aGlzLmRlY2tTY2hvb2xGaWx0ZXIpIHJldHVybiBmYWxzZTtcbiAgICAgIGNvbnN0IHVubG9ja2VkID0gcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoYy5pZCk7XG4gICAgICBpZiAodGhpcy5kZWNrTG9ja0ZpbHRlciA9PT0gJ3VubG9ja2VkJyAmJiAhdW5sb2NrZWQpIHJldHVybiBmYWxzZTtcbiAgICAgIGlmICh0aGlzLmRlY2tMb2NrRmlsdGVyID09PSAnbG9ja2VkJyAmJiB1bmxvY2tlZCkgcmV0dXJuIGZhbHNlO1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfSkuc29ydCgoYSwgYikgPT4ge1xuICAgICAgY29uc3QgYVVubCA9IHByb2cudW5sb2NrZWRDYXJkSWRzLmluY2x1ZGVzKGEuaWQpID8gMCA6IDE7XG4gICAgICBjb25zdCBiVW5sID0gcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoYi5pZCkgPyAwIDogMTtcbiAgICAgIGlmIChhVW5sICE9PSBiVW5sKSByZXR1cm4gYVVubCAtIGJVbmw7XG4gICAgICByZXR1cm4gYS51bmxvY2tMZXZlbCAtIGIudW5sb2NrTGV2ZWwgfHwgYS5waXBDb3N0IC0gYi5waXBDb3N0O1xuICAgIH0pO1xuXG4gICAgY29uc3QgZ3JpZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIGdyaWQuY2xhc3NOYW1lID0gJ2dyaWQtMic7XG4gICAgZm9yIChjb25zdCBjIG9mIGZpbHRlcmVkQ2FyZHMpIHtcbiAgICAgIGNvbnN0IHVubG9ja2VkID0gcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoYy5pZCk7XG4gICAgICBjb25zdCBjb3VudCA9IHByb2cuZGVja0NhcmRJZHMuZmlsdGVyKChpZCkgPT4gaWQgPT09IGMuaWQpLmxlbmd0aDtcbiAgICAgIGNvbnN0IHNJbmZvID0gU0NIT09MX0lORk9bYy5zY2hvb2xdO1xuICAgICAgY29uc3QgaXNCb3NzQ2FyZCA9IGMudW5sb2NrU291cmNlID09PSAnc2NhbGluZ19ib3NzJyB8fCBjLnVubG9ja1NvdXJjZSA9PT0gJ2ZpbmFsX2Jvc3MnO1xuXG4gICAgICBjb25zdCBjYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBjYXJkLmNsYXNzTmFtZSA9IGBpdGVtLWNhcmQgJHshdW5sb2NrZWQgPyAnbG9ja2VkLWNhcmQnIDogY291bnQgPiAwID8gJ2VxdWlwcGVkJyA6ICcnfWA7XG4gICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LWNhcmQtaGVhZGVyXCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tdGl0bGVcIiBzdHlsZT1cImNvbG9yOiR7c0luZm8uY29sb3J9XCI+JHtjLm5hbWV9ICgke2MucGlwQ29zdH0gUGlwKTwvZGl2PlxuICAgICAgICAgICR7Yy5hb2UgPyAnPHNwYW4gY2xhc3M9XCJhb2UtYmFkZ2VcIj5BTEwgRk9FUzwvc3Bhbj4nIDogJyd9XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7c0luZm8ubmFtZX0gXHUwMEI3ICR7Yy50eXBlLnRvVXBwZXJDYXNlKCl9IFx1MDBCNyAke2MuYWNjdXJhY3l9JSBBY2Mke2MudW5sb2NrTGV2ZWwgPCA5MCA/IGAgXHUwMEI3IEx2LiR7Yy51bmxvY2tMZXZlbH1gIDogJyBcdTAwQjcgQm9zcyBSZWxpYyd9PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+JHtjLmRlc2NyaXB0aW9ufTwvZGl2PlxuICAgICAgYDtcblxuICAgICAgaWYgKCF1bmxvY2tlZCkge1xuICAgICAgICBjb25zdCBsb2NrRWwgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgICAgbG9ja0VsLmlubmVySFRNTCA9IGA8c3BhbiBjbGFzcz1cImxvY2stcGlsbCAke2lzQm9zc0NhcmQgPyAnYm9zcycgOiAnJ31cIj5cdUQ4M0RcdUREMTIgJHtnZXRDYXJkVW5sb2NrTGFiZWwoYyl9PC9zcGFuPmA7XG4gICAgICAgIGNhcmQuYXBwZW5kQ2hpbGQobG9ja0VsKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBidG4uY2xhc3NOYW1lID0gJ2J0biBidG4tc20nO1xuICAgICAgICBidG4udGV4dENvbnRlbnQgPSBjb3VudCA9PT0gMCA/ICdBZGQgdG8gRGVjayAoMCknIDogY291bnQgPT09IDEgPyAnSW4gRGVjazogMSAoQWRkIDJuZCknIDogJ0luIERlY2s6IDIgKFJlbW92ZSknO1xuICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25Ub2dnbGVEZWNrQ2FyZChjLmlkKTtcbiAgICAgICAgY2FyZC5hcHBlbmRDaGlsZChidG4pO1xuICAgICAgfVxuICAgICAgZ3JpZC5hcHBlbmRDaGlsZChjYXJkKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoZ3JpZCk7XG4gIH1cblxuICBwcml2YXRlIHJlbmRlck1vdW50c1RhYihwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbiwgYWN0aXZlTW91bnRJZDogTW91bnRJZCB8IG51bGwpOiB2b2lkIHtcbiAgICBjb25zdCBpbnRybyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIGludHJvLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgIGludHJvLmlubmVySFRNTCA9IGBcbiAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+U3VtbW9uYWJsZSBNYWdpY2FsIE1vdW50czwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5QcmVzcyA8c3Ryb25nPk08L3N0cm9uZz4gb3IgY2xpY2sgPHN0cm9uZz5Nb3VudDwvc3Ryb25nPiBvbiB0aGUgSFVEIHRvIHN1bW1vbiB5b3VyIHNlbGVjdGVkIG1vdW50IGFjcm9zcyBhbnkgb3BlbiByZWFsbS4gWW91IHdpbGwgYXV0b21hdGljYWxseSBkaXNtb3VudCB3aGVuIGVudGVyaW5nIGR1ZWxzIG9yIHN0ZXBwaW5nIHRocm91Z2ggQXN0cmFsIFNwaXJlIHBvcnRhbHMuPC9kaXY+XG4gICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPkdvbGQ6IDxzdHJvbmc+JHtwcm9nLmdvbGR9PC9zdHJvbmc+IFx1MDBCNyBBc3RyYWwgRXNzZW5jZTogPHN0cm9uZz4ke3Byb2cuZXNzZW5jZX08L3N0cm9uZz48L2Rpdj5cbiAgICBgO1xuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGludHJvKTtcblxuICAgIGNvbnN0IGdyaWQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBncmlkLmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgIGZvciAoY29uc3QgbSBvZiBNT1VOVF9ERUZTKSB7XG4gICAgICBjb25zdCBvd25lZCA9IHByb2cub3duZWRNb3VudElkcy5pbmNsdWRlcyhtLmlkKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID0gcHJvZy5zZWxlY3RlZE1vdW50SWQgPT09IG0uaWQ7XG4gICAgICBjb25zdCByaWRpbmcgPSBhY3RpdmVNb3VudElkID09PSBtLmlkO1xuICAgICAgY29uc3Qgc3BlZWRQY3QgPSBNYXRoLnJvdW5kKChtLnNwZWVkTXVsdGlwbGllciAtIDEpICogMTAwKTtcblxuICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgY2FyZC5jbGFzc05hbWUgPSBgaXRlbS1jYXJkICR7c2VsZWN0ZWQgPyAnZXF1aXBwZWQnIDogJyd9YDtcbiAgICAgIGNhcmQuaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtY2FyZC1oZWFkZXJcIj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS10aXRsZVwiPiR7bS5uYW1lfTwvZGl2PlxuICAgICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgJHtyaWRpbmcgPyAncmVhZHknIDogJyd9XCI+JHtyaWRpbmcgPyAnUklESU5HJyA6IHNlbGVjdGVkID8gJ1NFTEVDVEVEJyA6IG93bmVkID8gJ09XTkVEJyA6ICdMT0NLRUQnfTwvc3Bhbj5cbiAgICAgICAgPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCIgc3R5bGU9XCJjb2xvcjp2YXIoLS1nb2xkKTsgZm9udC13ZWlnaHQ6NzAwO1wiPiR7bS5jYXRlZ29yeX0gXHUwMEI3ICske3NwZWVkUGN0fSUgTW92ZSBTcGVlZDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7bS5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgIGA7XG5cbiAgICAgIGNvbnN0IGFjdGlvblJvdyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgYWN0aW9uUm93LnN0eWxlLmRpc3BsYXkgPSAnZmxleCc7XG4gICAgICBhY3Rpb25Sb3cuc3R5bGUuZ2FwID0gJzZweCc7XG4gICAgICBhY3Rpb25Sb3cuc3R5bGUubWFyZ2luVG9wID0gJzRweCc7XG5cbiAgICAgIGlmIChvd25lZCkge1xuICAgICAgICBpZiAoIXNlbGVjdGVkKSB7XG4gICAgICAgICAgY29uc3Qgc2VsQnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgICAgc2VsQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICAgICAgICBzZWxCdG4udGV4dENvbnRlbnQgPSAnU2VsZWN0JztcbiAgICAgICAgICBzZWxCdG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25TZWxlY3RNb3VudChtLmlkKTtcbiAgICAgICAgICBhY3Rpb25Sb3cuYXBwZW5kQ2hpbGQoc2VsQnRuKTtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCByaWRlQnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIHJpZGVCdG4uY2xhc3NOYW1lID0gYGJ0biBidG4tc20gJHtyaWRpbmcgPyAnJyA6ICdidG4tcHJpbWFyeSd9YDtcbiAgICAgICAgcmlkZUJ0bi50ZXh0Q29udGVudCA9IHJpZGluZyA/ICdEaXNtb3VudCcgOiAnU3VtbW9uICYgUmlkZSc7XG4gICAgICAgIHJpZGVCdG4ub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICBpZiAoIXNlbGVjdGVkKSB0aGlzLmNiLm9uU2VsZWN0TW91bnQobS5pZCk7XG4gICAgICAgICAgdGhpcy5jYi5vblRvZ2dsZU1vdW50KCk7XG4gICAgICAgICAgdGhpcy5jbG9zZU1vZGFsKCk7XG4gICAgICAgIH07XG4gICAgICAgIGFjdGlvblJvdy5hcHBlbmRDaGlsZChyaWRlQnRuKTtcbiAgICAgIH0gZWxzZSBpZiAobS51bmxvY2tHb2xkICE9PSB1bmRlZmluZWQgJiYgbS51bmxvY2tFc3NlbmNlICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgY29uc3QgY2FuVW5sb2NrID0gcHJvZy5nb2xkID49IG0udW5sb2NrR29sZCAmJiBwcm9nLmVzc2VuY2UgPj0gbS51bmxvY2tFc3NlbmNlO1xuICAgICAgICBjb25zdCB1bmxvY2tCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgdW5sb2NrQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtIGJ0bi1wcmltYXJ5JztcbiAgICAgICAgdW5sb2NrQnRuLmRpc2FibGVkID0gIWNhblVubG9jaztcbiAgICAgICAgdW5sb2NrQnRuLnRleHRDb250ZW50ID0gYFVubG9jayAoJHttLnVubG9ja0dvbGR9ZywgJHttLnVubG9ja0Vzc2VuY2V9IEVzcylgO1xuICAgICAgICB1bmxvY2tCdG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25VbmxvY2tNb3VudChtLmlkKTtcbiAgICAgICAgYWN0aW9uUm93LmFwcGVuZENoaWxkKHVubG9ja0J0bik7XG5cbiAgICAgICAgaWYgKG0udW5sb2NrUXVlc3RJZCkge1xuICAgICAgICAgIGNvbnN0IHFIaW50ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICAgICAgcUhpbnQuY2xhc3NOYW1lID0gJ3F1ZXN0LXJlYWxtLWhpbnQnO1xuICAgICAgICAgIHFIaW50LnRleHRDb250ZW50ID0gJ09yIGNvbXBsZXRlIFwiSGVhcnQgb2YgdGhlIFN0b3JtbG9yZFwiIGluIFRlbXBlc3QgQ3JhZ3MuJztcbiAgICAgICAgICBjYXJkLmFwcGVuZENoaWxkKHFIaW50KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgY2FyZC5hcHBlbmRDaGlsZChhY3Rpb25Sb3cpO1xuICAgICAgZ3JpZC5hcHBlbmRDaGlsZChjYXJkKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoZ3JpZCk7XG4gIH1cblxuICBwcml2YXRlIHJlbmRlclBldFRhYihwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbiwgY3VycmVudFJlYWxtOiBSZWFsbUlkKTogdm9pZCB7XG4gICAgY29uc3QgcFN0YXRzID0gcHJvZy5wZXQuc3RhdHMgfHwgeyBwb3dlcjogMCwgZ3VhcmQ6IDAsIGNyaXQ6IDAsIHBpcDogMCB9O1xuICAgIGNvbnN0IHRvdGFsU25hY2tzID1cbiAgICAgIChwcm9nLnBldFNuYWNrcz8uc3Rhcl9iZXJyeSB8fCAwKSArXG4gICAgICAocHJvZy5wZXRTbmFja3M/LmVtYmVyX2Jpc2N1aXQgfHwgMCkgK1xuICAgICAgKHByb2cucGV0U25hY2tzPy5hZXRoZXJfdGFydCB8fCAwKTtcblxuICAgIGNvbnN0IHBldENhcmQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBwZXRDYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQgZXF1aXBwZWQnO1xuICAgIHBldENhcmQuaW5uZXJIVE1MID0gYFxuICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LWNhcmQtaGVhZGVyXCI+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHtwcm9nLnBldC5uYW1lfSBcdTIwMTQgQXN0cmFsIEZhbWlsaWFyIChMdi4gJHtwcm9nLnBldC5sZXZlbH0pPC9kaXY+XG4gICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgcmVhZHlcIj5TbmFja3M6ICR7dG90YWxTbmFja3N9PC9zcGFuPlxuICAgICAgPC9kaXY+XG4gICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPlBldCBYUDogJHtwcm9nLnBldC54cH0gLyAke3Byb2cucGV0LnhwVG9OZXh0fTwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cImJhci10cmFja1wiIHN0eWxlPVwibWFyZ2luOjRweCAwO1wiPjxkaXYgY2xhc3M9XCJiYXItZmlsbCBwZXQtZmlsbFwiIHN0eWxlPVwid2lkdGg6JHtNYXRoLm1pbigxMDAsIChwcm9nLnBldC54cCAvIHByb2cucGV0LnhwVG9OZXh0KSAqIDEwMCl9JVwiPjwvZGl2PjwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cInBldC1zdGF0LWdyaWRcIj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInBldC1zdGF0LXBpbGxcIj48ZGl2IGNsYXNzPVwidmFsXCI+JHtwU3RhdHMucG93ZXJ9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPlBvd2VyICgrJHtwU3RhdHMucG93ZXJ9JSBEbWcpPC9kaXY+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmd1YXJkfTwvZGl2PjxkaXYgY2xhc3M9XCJsYmxcIj5HdWFyZCAoKyR7cFN0YXRzLmd1YXJkICogNH0gSFApPC9kaXY+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmNyaXR9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPkNyaXQgKCske01hdGgucm91bmQocFN0YXRzLmNyaXQgKiAxLjUpfSUpPC9kaXY+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLnBpcH08L2Rpdj48ZGl2IGNsYXNzPVwibGJsXCI+UGlwICgrJHtwU3RhdHMucGlwfSUgUFApPC9kaXY+PC9kaXY+XG4gICAgICA8L2Rpdj5cbiAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+Q29tYmluZWQgQmF0dGxlIEJvbnVzZXM6IDxzdHJvbmc+KyR7cHJvZy5wZXQubGV2ZWwgKiAxMiArIHBTdGF0cy5ndWFyZCAqIDR9IEhQPC9zdHJvbmc+IFx1MDBCNyA8c3Ryb25nPiske3Byb2cucGV0LmxldmVsICogMyArIHBTdGF0cy5wb3dlcn0lIFNwZWxsIFBvd2VyPC9zdHJvbmc+IFx1MDBCNyA8c3Ryb25nPiske3Byb2cucGV0LmxldmVsICogMyArIHBTdGF0cy5waXB9JSBQb3dlciBQaXA8L3N0cm9uZz4gXHUwMEI3IDxzdHJvbmc+KyR7TWF0aC5yb3VuZChwU3RhdHMuY3JpdCAqIDEuNSl9JSBDcml0PC9zdHJvbmc+PC9kaXY+XG4gICAgYDtcblxuICAgIGNvbnN0IGFjdGlvbkJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgIGFjdGlvbkJ0bi5jbGFzc05hbWUgPSAnYnRuIGJ0bi1wcmltYXJ5JztcbiAgICBhY3Rpb25CdG4uc3R5bGUubWFyZ2luVG9wID0gJzhweCc7XG4gICAgaWYgKGN1cnJlbnRSZWFsbSA9PT0gJ3N1bmxpdF9jb3VydHlhcmQnKSB7XG4gICAgICBhY3Rpb25CdG4udGV4dENvbnRlbnQgPSAnRW50ZXIgUGV0IFRyYWluaW5nIFBhdmlsaW9uJztcbiAgICAgIGFjdGlvbkJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5jYi5vbk9wZW5QZXRQYXZpbGlvbigpO1xuICAgIH0gZWxzZSB7XG4gICAgICBhY3Rpb25CdG4udGV4dENvbnRlbnQgPSAnVmlzaXQgUGV0IE1hc3RlciBSb3dhbiBpbiBTdW5saXQgQ291cnR5YXJkIHRvIFRyYWluJztcbiAgICAgIGFjdGlvbkJ0bi5kaXNhYmxlZCA9IHRydWU7XG4gICAgfVxuICAgIHBldENhcmQuYXBwZW5kQ2hpbGQoYWN0aW9uQnRuKTtcbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChwZXRDYXJkKTtcblxuICAgIC8vIFNuYWNrIFBhbnRyeSBzdW1tYXJ5XG4gICAgY29uc3QgcGFudHJ5ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgcGFudHJ5LmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgIGZvciAoY29uc3QgcyBvZiBQRVRfU05BQ0tTKSB7XG4gICAgICBjb25zdCBxdHkgPSBwcm9nLnBldFNuYWNrcz8uW3MuaWRdIHx8IDA7XG4gICAgICBjb25zdCBzYyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgc2MuY2xhc3NOYW1lID0gJ2l0ZW0tY2FyZCc7XG4gICAgICBzYy5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke3MuY29sb3J9XCI+JHtzLm5hbWV9PC9kaXY+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJzdGF0dXMtcGlsbFwiPk93bmVkOiAke3F0eX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiske3MueHBCb251c30gQmFzZSBQZXQgWFAgXHUwMEI3ICske3MucG93ZXJHYWlufSBQd3IgXHUwMEI3ICske3MuZ3VhcmRHYWlufSBHcmQgXHUwMEI3ICske3MuY3JpdEdhaW59IENyaXQgXHUwMEI3ICske3MucGlwR2Fpbn0gUGlwPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+JHtzLmRlc2NyaXB0aW9ufTwvZGl2PlxuICAgICAgYDtcbiAgICAgIHBhbnRyeS5hcHBlbmRDaGlsZChzYyk7XG4gICAgfVxuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKHBhbnRyeSk7XG4gIH1cblxuICBwdWJsaWMgb3BlblBldFBhdmlsaW9uKHByb2c6IFBsYXllclByb2dyZXNzaW9uLCB2aWV3OiAnaHViJyB8ICdzaG9wJyA9ICdodWInKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICB0aGlzLm1vZGFsT3BlbiA9IHRydWU7XG4gICAgdGhpcy5tb2RhbFRpdGxlLnRleHRDb250ZW50ID0gJ1NhbmN0dWFyeSBQZXQgVHJhaW5pbmcgUGF2aWxpb24nO1xuICAgIHRoaXMubW9kYWxCYWNrZHJvcC5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsVGFicy5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcblxuICAgIGNvbnN0IHRvdGFsU25hY2tzID1cbiAgICAgIChwcm9nLnBldFNuYWNrcz8uc3Rhcl9iZXJyeSB8fCAwKSArXG4gICAgICAocHJvZy5wZXRTbmFja3M/LmVtYmVyX2Jpc2N1aXQgfHwgMCkgK1xuICAgICAgKHByb2cucGV0U25hY2tzPy5hZXRoZXJfdGFydCB8fCAwKTtcblxuICAgIHRoaXMubW9kYWxUYWJzLmlubmVySFRNTCA9ICcnO1xuICAgIGNvbnN0IHRhYkRlZnM6IEFycmF5PHsgaWQ6ICdodWInIHwgJ3Nob3AnOyBsYWJlbDogc3RyaW5nIH0+ID0gW1xuICAgICAgeyBpZDogJ2h1YicsIGxhYmVsOiBgVHJhaW5pbmcgR2FtZXMgKCR7cHJvZy5wZXQubmFtZX0gTHYuJHtwcm9nLnBldC5sZXZlbH0pYCB9LFxuICAgICAgeyBpZDogJ3Nob3AnLCBsYWJlbDogYFBldCBTbmFjayBTaG9wICgke3Byb2cuZ29sZH1nIFx1MDBCNyAke3RvdGFsU25hY2tzfSBPd25lZClgIH0sXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IHQgb2YgdGFiRGVmcykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dmlldyA9PT0gdC5pZCA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgYnRuLnRleHRDb250ZW50ID0gdC5sYWJlbDtcbiAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgdC5pZCk7XG4gICAgICB0aGlzLm1vZGFsVGFicy5hcHBlbmRDaGlsZChidG4pO1xuICAgIH1cblxuICAgIHRoaXMubW9kYWxCb2R5LmlubmVySFRNTCA9ICcnO1xuXG4gICAgaWYgKHZpZXcgPT09ICdodWInKSB7XG4gICAgICBjb25zdCBwU3RhdHMgPSBwcm9nLnBldC5zdGF0cyB8fCB7IHBvd2VyOiAwLCBndWFyZDogMCwgY3JpdDogMCwgcGlwOiAwIH07XG4gICAgICBjb25zdCBiYW5uZXIgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgIGJhbm5lci5jbGFzc05hbWUgPSAnaXRlbS1jYXJkIGVxdWlwcGVkJztcbiAgICAgIGJhbm5lci5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHtwcm9nLnBldC5uYW1lfSBcdTIwMTQgTHYuICR7cHJvZy5wZXQubGV2ZWx9ICgke3Byb2cucGV0LnhwfS8ke3Byb2cucGV0LnhwVG9OZXh0fSBYUCk8L2Rpdj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cInN0YXR1cy1waWxsIHJlYWR5XCI+U25hY2tzIFJlYWR5OiAke3RvdGFsU25hY2tzfTwvc3Bhbj5cbiAgICAgICAgPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+Q29tcGxldGUgYSBxdWljayB0cmFpbmluZyBtaW5pZ2FtZSB0byBlYXJuIGEgUmFuayBNdWx0aXBsaWVyICh1cCB0byAxLjg1eCksIHRoZW4gZmVlZCAke3Byb2cucGV0Lm5hbWV9IGEgUGV0IFNuYWNrIGZvciBtYXNzaXZlIFhQIGFuZCBwZXJtYW5lbnQgYmF0dGxlIHN0YXRzITwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicGV0LXN0YXQtZ3JpZFwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLnBvd2VyfTwvZGl2PjxkaXYgY2xhc3M9XCJsYmxcIj5Qb3dlcjwvZGl2PjwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmd1YXJkfTwvZGl2PjxkaXYgY2xhc3M9XCJsYmxcIj5HdWFyZDwvZGl2PjwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmNyaXR9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPkNyaXQ8L2Rpdj48L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicGV0LXN0YXQtcGlsbFwiPjxkaXYgY2xhc3M9XCJ2YWxcIj4ke3BTdGF0cy5waXB9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPlBpcCBNYXN0ZXJ5PC9kaXY+PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgYDtcbiAgICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGJhbm5lcik7XG5cbiAgICAgIGNvbnN0IGdyaWQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgIGdyaWQuY2xhc3NOYW1lID0gJ2dyaWQtMic7XG4gICAgICBmb3IgKGNvbnN0IG1nIG9mIFBFVF9NSU5JR0FNRVMpIHtcbiAgICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgICBjYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgICBjYXJkLnN0eWxlLmJvcmRlckNvbG9yID0gbWcuYWNjZW50O1xuICAgICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtY2FyZC1oZWFkZXJcIj5cbiAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke21nLmFjY2VudH1cIj4ke21nLnRpdGxlfTwvZGl2PlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJzdGF0dXMtcGlsbFwiPiR7bWcuc3RhdExhYmVsfTwvc3Bhbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7bWcuc3VidGl0bGV9PC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIiBzdHlsZT1cImNvbG9yOnZhcigtLWdvbGQpO1wiPkNvbnRyb2xzOiAke21nLmNvbnRyb2xzSGludH08L2Rpdj5cbiAgICAgICAgYDtcbiAgICAgICAgY29uc3QgcGxheUJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBwbGF5QnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtIGJ0bi1wcmltYXJ5JztcbiAgICAgICAgcGxheUJ0bi50ZXh0Q29udGVudCA9IGBQbGF5ICR7bWcudGl0bGV9YDtcbiAgICAgICAgcGxheUJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5sYXVuY2hNaW5pZ2FtZShtZy5pZCwgcHJvZyk7XG4gICAgICAgIGNhcmQuYXBwZW5kQ2hpbGQocGxheUJ0bik7XG4gICAgICAgIGdyaWQuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgICB9XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3Qgc2hvcEludHJvID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBzaG9wSW50cm8uY2xhc3NOYW1lID0gJ2l0ZW0tY2FyZCc7XG4gICAgICBzaG9wSW50cm8uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS10aXRsZVwiPlBldCBNYXN0ZXIgUm93YW4ncyBTbmFjayBQYW50cnk8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5TcGVuZCBHb2xkIHRvIHN0b2NrIHVwIG9uIFBldCBTbmFja3MsIG9yIGVhcm4gdGhlbSBhcyBkcm9wcyBmcm9tIGJhdHRsZXMgYW5kIHF1ZXN0cyEgQ3VycmVudCBHb2xkOiA8c3Ryb25nPiR7cHJvZy5nb2xkfWc8L3N0cm9uZz48L2Rpdj5cbiAgICAgIGA7XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChzaG9wSW50cm8pO1xuXG4gICAgICBjb25zdCBncmlkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBncmlkLmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgICAgZm9yIChjb25zdCBzIG9mIFBFVF9TTkFDS1MpIHtcbiAgICAgICAgY29uc3QgcXR5ID0gcHJvZy5wZXRTbmFja3M/LltzLmlkXSB8fCAwO1xuICAgICAgICBjb25zdCBjYW5CdXkgPSBwcm9nLmdvbGQgPj0gcy5jb3N0R29sZDtcbiAgICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgICBjYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtY2FyZC1oZWFkZXJcIj5cbiAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke3MuY29sb3J9XCI+JHtzLm5hbWV9PC9kaXY+XG4gICAgICAgICAgICA8c3BhbiBjbGFzcz1cInN0YXR1cy1waWxsXCI+T3duZWQ6ICR7cXR5fTwvc3Bhbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7cy5yYXJpdHl9IFNuYWNrIFx1MDBCNyArJHtzLnhwQm9udXN9IEJhc2UgUGV0IFhQPC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5TdGF0czogKyR7cy5wb3dlckdhaW59IFB3ciBcdTAwQjcgKyR7cy5ndWFyZEdhaW59IEdyZCBcdTAwQjcgKyR7cy5jcml0R2Fpbn0gQ3JpdCBcdTAwQjcgKyR7cy5waXBHYWlufSBQaXA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7cy5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgICAgYDtcbiAgICAgICAgY29uc3QgYnV5QnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIGJ1eUJ0bi5jbGFzc05hbWUgPSAnYnRuIGJ0bi1zbSBidG4tcHJpbWFyeSc7XG4gICAgICAgIGJ1eUJ0bi5kaXNhYmxlZCA9ICFjYW5CdXk7XG4gICAgICAgIGJ1eUJ0bi50ZXh0Q29udGVudCA9IGBCdXkgZm9yICR7cy5jb3N0R29sZH0gR29sZGA7XG4gICAgICAgIGJ1eUJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5jYi5vbkJ1eVBldFNuYWNrKHMuaWQpO1xuICAgICAgICBjYXJkLmFwcGVuZENoaWxkKGJ1eUJ0bik7XG4gICAgICAgIGdyaWQuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgICB9XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGxhdW5jaE1pbmlnYW1lKG1pbmlnYW1lSWQ6IE1pbmlnYW1lSWQsIHByb2c6IFBsYXllclByb2dyZXNzaW9uKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICBjb25zdCBtZXRhID0gUEVUX01JTklHQU1FUy5maW5kKChtKSA9PiBtLmlkID09PSBtaW5pZ2FtZUlkKSE7XG4gICAgdGhpcy5tb2RhbFRpdGxlLnRleHRDb250ZW50ID0gYFBldCBUcmFpbmluZzogJHttZXRhLnRpdGxlfWA7XG4gICAgdGhpcy5tb2RhbFRhYnMuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgdGhpcy5tb2RhbEJvZHkuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBjb25zdCBzdGFnZSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIHN0YWdlLmNsYXNzTmFtZSA9ICdtaW5pZ2FtZS1zdGFnZSc7XG5cbiAgICBjb25zdCBoaW50ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgaGludC5jbGFzc05hbWUgPSAnaXRlbS1zdGF0cyc7XG4gICAgaGludC5zdHlsZS50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBoaW50LnRleHRDb250ZW50ID0gYCR7bWV0YS5zdWJ0aXRsZX0gKCR7bWV0YS5jb250cm9sc0hpbnR9KWA7XG4gICAgc3RhZ2UuYXBwZW5kQ2hpbGQoaGludCk7XG5cbiAgICBjb25zdCBjYW52YXMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdjYW52YXMnKTtcbiAgICBjYW52YXMuY2xhc3NOYW1lID0gJ21pbmlnYW1lLWNhbnZhcyc7XG4gICAgc3RhZ2UuYXBwZW5kQ2hpbGQoY2FudmFzKTtcblxuICAgIGNvbnN0IGJhY2tCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBiYWNrQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICBiYWNrQnRuLnRleHRDb250ZW50ID0gJ0NhbmNlbCBUcmFpbmluZyc7XG4gICAgYmFja0J0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgJ2h1YicpO1xuICAgIHN0YWdlLmFwcGVuZENoaWxkKGJhY2tCdG4pO1xuXG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoc3RhZ2UpO1xuXG4gICAgdGhpcy5hY3RpdmVNaW5pZ2FtZSA9IG5ldyBQZXRNaW5pZ2FtZVJ1bm5lcihcbiAgICAgIGNhbnZhcyxcbiAgICAgIG1pbmlnYW1lSWQsXG4gICAgICBwcm9nLnBldC5uYW1lLFxuICAgICAgKHNmeCkgPT4gdGhpcy5jYi5vblBsYXlTZngoc2Z4KSxcbiAgICAgIChyZXN1bHQpID0+IHRoaXMuc2hvd01pbmlnYW1lRmVlZFNjcmVlbihyZXN1bHQsIHByb2cpXG4gICAgKTtcbiAgfVxuXG4gIHByaXZhdGUgc2hvd01pbmlnYW1lRmVlZFNjcmVlbihyZXN1bHQ6IE1pbmlnYW1lUmVzdWx0LCBwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbik6IHZvaWQge1xuICAgIHRoaXMuc3RvcEFjdGl2ZU1pbmlnYW1lKCk7XG4gICAgY29uc3QgbWV0YSA9IFBFVF9NSU5JR0FNRVMuZmluZCgobSkgPT4gbS5pZCA9PT0gcmVzdWx0Lm1pbmlnYW1lSWQpITtcbiAgICB0aGlzLm1vZGFsVGl0bGUudGV4dENvbnRlbnQgPSBgVHJhaW5pbmcgQ29tcGxldGUgXHUyMDE0ICR7cmVzdWx0LnJhbmt9IFJhbmshYDtcbiAgICB0aGlzLm1vZGFsVGFicy5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsQm9keS5pbm5lckhUTUwgPSAnJztcblxuICAgIGNvbnN0IHN1bW1hcnkgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBzdW1tYXJ5LmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQgZXF1aXBwZWQnO1xuICAgIHN1bW1hcnkuaW5uZXJIVE1MID0gYFxuICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LWNhcmQtaGVhZGVyXCI+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHttZXRhLnRpdGxlfSBTY29yZTogJHtyZXN1bHQuc2NvcmV9PC9kaXY+XG4gICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgcmVhZHlcIj4ke3Jlc3VsdC5yYW5rfSBSYW5rICgke3Jlc3VsdC5tdWx0aXBsaWVyfXggQm9vc3QpPC9zcGFuPlxuICAgICAgPC9kaXY+XG4gICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPkZlZWQgPHN0cm9uZz4ke3Byb2cucGV0Lm5hbWV9PC9zdHJvbmc+IGEgUGV0IFNuYWNrIGJlbG93IHRvIGFwcGx5IHlvdXIgPHN0cm9uZz4ke3Jlc3VsdC5tdWx0aXBsaWVyfXg8L3N0cm9uZz4gdHJhaW5pbmcgbXVsdGlwbGllciBhbmQgZ2FpbiBwZXJtYW5lbnQgYmF0dGxlIHN0YXRzITwvZGl2PlxuICAgIGA7XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoc3VtbWFyeSk7XG5cbiAgICBjb25zdCBncmlkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgZ3JpZC5jbGFzc05hbWUgPSAnZ3JpZC0yJztcbiAgICBmb3IgKGNvbnN0IHMgb2YgUEVUX1NOQUNLUykge1xuICAgICAgY29uc3QgcXR5ID0gcHJvZy5wZXRTbmFja3M/LltzLmlkXSB8fCAwO1xuICAgICAgY29uc3QgYm9vc3RlZFhwID0gTWF0aC5yb3VuZChzLnhwQm9udXMgKiByZXN1bHQubXVsdGlwbGllcik7XG4gICAgICBjb25zdCBjYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBjYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgY2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke3MuY29sb3J9XCI+JHtzLm5hbWV9PC9kaXY+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJzdGF0dXMtcGlsbFwiPk93bmVkOiAke3F0eX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiIHN0eWxlPVwiY29sb3I6dmFyKC0tZ29sZCk7IGZvbnQtd2VpZ2h0OjcwMDtcIj4rJHtib29zdGVkWHB9IFBldCBYUCAoJHtyZXN1bHQubXVsdGlwbGllcn14KTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiske3MucG93ZXJHYWlufSBQd3IgXHUwMEI3ICske3MuZ3VhcmRHYWlufSBHcmQgXHUwMEI3ICske3MuY3JpdEdhaW59IENyaXQgXHUwMEI3ICske3MucGlwR2Fpbn0gUGlwICgrRm9jdXMgQm9udXMhKTwvZGl2PlxuICAgICAgYDtcbiAgICAgIGNvbnN0IGZlZWRCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgIGZlZWRCdG4uY2xhc3NOYW1lID0gJ2J0biBidG4tc20gYnRuLXByaW1hcnknO1xuICAgICAgZmVlZEJ0bi5kaXNhYmxlZCA9IHF0eSA8PSAwO1xuICAgICAgZmVlZEJ0bi50ZXh0Q29udGVudCA9IHF0eSA+IDAgPyBgRmVlZCAke3MubmFtZX1gIDogJ091dCBvZiBTdG9jayc7XG4gICAgICBmZWVkQnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgIHRoaXMuY2Iub25GZWVkUGV0U25hY2socy5pZCwgcmVzdWx0KTtcbiAgICAgICAgdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgJ2h1YicpO1xuICAgICAgfTtcbiAgICAgIGNhcmQuYXBwZW5kQ2hpbGQoZmVlZEJ0bik7XG4gICAgICBncmlkLmFwcGVuZENoaWxkKGNhcmQpO1xuICAgIH1cbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcblxuICAgIGNvbnN0IHJvdyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIHJvdy5zdHlsZS5kaXNwbGF5ID0gJ2ZsZXgnO1xuICAgIHJvdy5zdHlsZS5nYXAgPSAnOHB4JztcbiAgICByb3cuc3R5bGUuanVzdGlmeUNvbnRlbnQgPSAnY2VudGVyJztcblxuICAgIGNvbnN0IHNob3BCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBzaG9wQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICBzaG9wQnRuLnRleHRDb250ZW50ID0gJ0J1eSBNb3JlIFNuYWNrcyc7XG4gICAgc2hvcEJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgJ3Nob3AnKTtcbiAgICByb3cuYXBwZW5kQ2hpbGQoc2hvcEJ0bik7XG5cbiAgICBjb25zdCBza2lwQnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgc2tpcEJ0bi5jbGFzc05hbWUgPSAnYnRuIGJ0bi1zbSc7XG4gICAgc2tpcEJ0bi50ZXh0Q29udGVudCA9ICdSZXR1cm4gdG8gUGF2aWxpb24nO1xuICAgIHNraXBCdG4ub25jbGljayA9ICgpID0+IHRoaXMub3BlblBldFBhdmlsaW9uKHByb2csICdodWInKTtcbiAgICByb3cuYXBwZW5kQ2hpbGQoc2tpcEJ0bik7XG5cbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChyb3cpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJRdWVzdExvZ1RhYihcbiAgICBwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbixcbiAgICBhY3RpdmVNb3VudElkOiBNb3VudElkIHwgbnVsbCxcbiAgICBjdXJyZW50UmVhbG06IFJlYWxtSWRcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgY291bnRzID0ge1xuICAgICAgYWN0aXZlOiBRVUVTVF9ERUZTLmZpbHRlcigocSkgPT4ge1xuICAgICAgICBjb25zdCBzID0gcHJvZy5xdWVzdHNbcS5pZF0/LnN0YXR1cztcbiAgICAgICAgcmV0dXJuIHMgPT09ICdhY3RpdmUnIHx8IHMgPT09ICdjb21wbGV0ZWQnO1xuICAgICAgfSkubGVuZ3RoLFxuICAgICAgYXZhaWxhYmxlOiBRVUVTVF9ERUZTLmZpbHRlcigocSkgPT4gcHJvZy5xdWVzdHNbcS5pZF0/LnN0YXR1cyA9PT0gJ2F2YWlsYWJsZScpLmxlbmd0aCxcbiAgICAgIGNvbXBsZXRlZDogUVVFU1RfREVGUy5maWx0ZXIoKHEpID0+IHByb2cucXVlc3RzW3EuaWRdPy5zdGF0dXMgPT09ICd0dXJuZWRfaW4nKS5sZW5ndGgsXG4gICAgICBhbGw6IFFVRVNUX0RFRlMubGVuZ3RoLFxuICAgIH07XG5cbiAgICBjb25zdCBmaWx0ZXJSb3cgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBmaWx0ZXJSb3cuY2xhc3NOYW1lID0gJ3F1ZXN0LWxvZy1maWx0ZXJzJztcbiAgICBjb25zdCBmaWx0ZXJzOiBBcnJheTx7IGlkOiAnYWN0aXZlJyB8ICdhdmFpbGFibGUnIHwgJ2NvbXBsZXRlZCcgfCAnYWxsJzsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdhY3RpdmUnLCBsYWJlbDogYEFjdGl2ZSAoJHtjb3VudHMuYWN0aXZlfSlgIH0sXG4gICAgICB7IGlkOiAnYXZhaWxhYmxlJywgbGFiZWw6IGBBdmFpbGFibGUgKCR7Y291bnRzLmF2YWlsYWJsZX0pYCB9LFxuICAgICAgeyBpZDogJ2NvbXBsZXRlZCcsIGxhYmVsOiBgQ29tcGxldGVkICgke2NvdW50cy5jb21wbGV0ZWR9KWAgfSxcbiAgICAgIHsgaWQ6ICdhbGwnLCBsYWJlbDogYEFsbCAoJHtjb3VudHMuYWxsfSlgIH0sXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IGYgb2YgZmlsdGVycykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5xdWVzdEZpbHRlciA9PT0gZi5pZCA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgYnRuLnRleHRDb250ZW50ID0gZi5sYWJlbDtcbiAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICB0aGlzLnF1ZXN0RmlsdGVyID0gZi5pZDtcbiAgICAgICAgdGhpcy5vcGVuR3JpbW9pcmVNb2RhbChwcm9nLCAncXVlc3RzJywgYWN0aXZlTW91bnRJZCwgY3VycmVudFJlYWxtKTtcbiAgICAgIH07XG4gICAgICBmaWx0ZXJSb3cuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoZmlsdGVyUm93KTtcblxuICAgIGNvbnN0IGZpbHRlcmVkID0gUVVFU1RfREVGUy5maWx0ZXIoKHEpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBwcm9nLnF1ZXN0c1txLmlkXT8uc3RhdHVzIHx8ICdhdmFpbGFibGUnO1xuICAgICAgaWYgKHRoaXMucXVlc3RGaWx0ZXIgPT09ICdhY3RpdmUnKSByZXR1cm4gcyA9PT0gJ2FjdGl2ZScgfHwgcyA9PT0gJ2NvbXBsZXRlZCc7XG4gICAgICBpZiAodGhpcy5xdWVzdEZpbHRlciA9PT0gJ2F2YWlsYWJsZScpIHJldHVybiBzID09PSAnYXZhaWxhYmxlJztcbiAgICAgIGlmICh0aGlzLnF1ZXN0RmlsdGVyID09PSAnY29tcGxldGVkJykgcmV0dXJuIHMgPT09ICd0dXJuZWRfaW4nO1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfSk7XG5cbiAgICBpZiAoZmlsdGVyZWQubGVuZ3RoID09PSAwKSB7XG4gICAgICBjb25zdCBlbXB0eSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgZW1wdHkuY2xhc3NOYW1lID0gJ2l0ZW0tY2FyZCc7XG4gICAgICBlbXB0eS5pbm5lckhUTUwgPSBgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5ObyBxdWVzdHMgaW4gdGhpcyBjYXRlZ29yeSB5ZXQuIEV4cGxvcmUgdGhlIHJlYWxtcyBhbmQgc3BlYWsgdG8gTlBDcyBtYXJrZWQgd2l0aCBmbG9hdGluZyBnb2xkZW4gY3J5c3RhbHMhPC9kaXY+YDtcbiAgICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGVtcHR5KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBmb3IgKGNvbnN0IHEgb2YgZmlsdGVyZWQpIHtcbiAgICAgIGNvbnN0IHFwID0gcHJvZy5xdWVzdHNbcS5pZF0gfHwgeyBxdWVzdElkOiBxLmlkLCBzdGF0dXM6ICdhdmFpbGFibGUnLCBjb3VudDogMCB9O1xuICAgICAgY29uc3QgaXNUcmFja2VkID0gcHJvZy50cmFja2VkUXVlc3RJZCA9PT0gcS5pZCAmJiAocXAuc3RhdHVzID09PSAnYWN0aXZlJyB8fCBxcC5zdGF0dXMgPT09ICdjb21wbGV0ZWQnKTtcbiAgICAgIGNvbnN0IGlzUmVhZHkgPSBxcC5zdGF0dXMgPT09ICdjb21wbGV0ZWQnO1xuICAgICAgY29uc3QgaXNUdXJuZWRJbiA9IHFwLnN0YXR1cyA9PT0gJ3R1cm5lZF9pbic7XG4gICAgICBjb25zdCByZWFsbUNmZyA9IFJFQUxNX0NPTkZJR1NbcS5yZWFsbV07XG4gICAgICBjb25zdCByZWFsbUNvbG9yID0gUkVBTE1fQkFER0VfQ09MT1JTW3EucmVhbG1dO1xuICAgICAgY29uc3QgcGN0ID0gaXNUdXJuZWRJbiA/IDEwMCA6IE1hdGgubWluKDEwMCwgTWF0aC5yb3VuZCgocXAuY291bnQgLyBxLnRhcmdldENvdW50KSAqIDEwMCkpO1xuXG4gICAgICBjb25zdCBzdGF0dXNUZXh0ID0gaXNUcmFja2VkXG4gICAgICAgID8gaXNSZWFkeVxuICAgICAgICAgID8gJ1x1MjYwNSBUUkFDS0VEIFx1MDBCNyBSRUFEWSdcbiAgICAgICAgICA6ICdcdTI2MDUgVFJBQ0tFRCdcbiAgICAgICAgOiBpc1JlYWR5XG4gICAgICAgICAgPyAnUkVBRFkgVE8gVFVSTiBJTidcbiAgICAgICAgICA6IGlzVHVybmVkSW5cbiAgICAgICAgICAgID8gJ0NPTVBMRVRFRCdcbiAgICAgICAgICAgIDogcXAuc3RhdHVzID09PSAnYWN0aXZlJ1xuICAgICAgICAgICAgICA/ICdBQ1RJVkUnXG4gICAgICAgICAgICAgIDogJ0FWQUlMQUJMRSc7XG5cbiAgICAgIGNvbnN0IHN0YXR1c0NsYXNzID0gaXNSZWFkeSA/ICdyZWFkeScgOiBpc1R1cm5lZEluID8gJ2RvbmUnIDogJyc7XG5cbiAgICAgIGNvbnN0IHJld2FyZENoaXBzOiBzdHJpbmdbXSA9IFtcbiAgICAgICAgYDxzcGFuIGNsYXNzPVwicmV3YXJkLWNoaXBcIj4rJHtxLnJld2FyZFhwfSBYUDwvc3Bhbj5gLFxuICAgICAgICBgPHNwYW4gY2xhc3M9XCJyZXdhcmQtY2hpcFwiPiske3EucmV3YXJkR29sZH0gR29sZDwvc3Bhbj5gLFxuICAgICAgICBgPHNwYW4gY2xhc3M9XCJyZXdhcmQtY2hpcFwiPiske3EucmV3YXJkRXNzZW5jZX0gRXNzZW5jZTwvc3Bhbj5gLFxuICAgICAgXTtcbiAgICAgIGlmIChxLnJld2FyZEdlYXJJZCAmJiBHRUFSX01BUFtxLnJld2FyZEdlYXJJZF0pIHtcbiAgICAgICAgY29uc3QgZyA9IEdFQVJfTUFQW3EucmV3YXJkR2VhcklkXTtcbiAgICAgICAgcmV3YXJkQ2hpcHMucHVzaChgPHNwYW4gY2xhc3M9XCJyZXdhcmQtY2hpcCBzcGVjaWFsXCI+R2VhcjogJHtnLm5hbWV9PC9zcGFuPmApO1xuICAgICAgfVxuICAgICAgaWYgKHEucmV3YXJkQ2FyZElkICYmIENBUkRfTUFQW3EucmV3YXJkQ2FyZElkXSkge1xuICAgICAgICBjb25zdCBjID0gQ0FSRF9NQVBbcS5yZXdhcmRDYXJkSWRdO1xuICAgICAgICByZXdhcmRDaGlwcy5wdXNoKGA8c3BhbiBjbGFzcz1cInJld2FyZC1jaGlwIHNwZWNpYWxcIj5TcGVsbDogJHtjLm5hbWV9PC9zcGFuPmApO1xuICAgICAgfVxuICAgICAgaWYgKHEucmV3YXJkTW91bnRJZCAmJiBNT1VOVF9NQVBbcS5yZXdhcmRNb3VudElkXSkge1xuICAgICAgICBjb25zdCBtID0gTU9VTlRfTUFQW3EucmV3YXJkTW91bnRJZF07XG4gICAgICAgIHJld2FyZENoaXBzLnB1c2goYDxzcGFuIGNsYXNzPVwicmV3YXJkLWNoaXAgc3BlY2lhbFwiPk1vdW50OiAke20ubmFtZX08L3NwYW4+YCk7XG4gICAgICB9XG4gICAgICBpZiAocS5yZXdhcmRTbmFja0lkICYmIFBFVF9TTkFDS19NQVBbcS5yZXdhcmRTbmFja0lkXSkge1xuICAgICAgICBjb25zdCBzID0gUEVUX1NOQUNLX01BUFtxLnJld2FyZFNuYWNrSWRdO1xuICAgICAgICByZXdhcmRDaGlwcy5wdXNoKGA8c3BhbiBjbGFzcz1cInJld2FyZC1jaGlwIHNwZWNpYWxcIj4ke3EucmV3YXJkU25hY2tDb3VudCB8fCAxfXggJHtzLm5hbWV9PC9zcGFuPmApO1xuICAgICAgfVxuXG4gICAgICBjb25zdCBjYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBjYXJkLmNsYXNzTmFtZSA9IGBpdGVtLWNhcmQgJHtpc1RyYWNrZWQgfHwgaXNSZWFkeSA/ICdlcXVpcHBlZCcgOiAnJ31gO1xuICAgICAgY2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHtxLnRpdGxlfTwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1iYWRnZXNcIj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwicmVhbG0tcGlsbFwiIHN0eWxlPVwiYm9yZGVyLWNvbG9yOiR7cmVhbG1Db2xvcn07IGNvbG9yOiR7cmVhbG1Db2xvcn07XCI+JHtyZWFsbUNmZy5uYW1lfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgJHtzdGF0dXNDbGFzc31cIj4ke3N0YXR1c1RleHR9PC9zcGFuPlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5RdWVzdCBHaXZlcjogPHN0cm9uZz4ke3EuZ2l2ZXJOYW1lfTwvc3Ryb25nPiBcdTAwQjcgUmVhbG06IDxzdHJvbmc+JHtyZWFsbUNmZy5uYW1lfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7cS5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImJhci13cmFwXCIgc3R5bGU9XCJtYXJnaW46MnB4IDA7XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImJhci1sYWJlbFwiPlxuICAgICAgICAgICAgPHNwYW4+JHtpc1JlYWR5ID8gYFJldHVybiB0byAke3EuZ2l2ZXJOYW1lfSBpbiAke3JlYWxtQ2ZnLm5hbWV9YCA6IGlzVHVybmVkSW4gPyAnT2JqZWN0aXZlIENvbXBsZXRlJyA6ICdPYmplY3RpdmUgUHJvZ3Jlc3MnfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuPiR7aXNUdXJuZWRJbiA/IHEudGFyZ2V0Q291bnQgOiBxcC5jb3VudH0gLyAke3EudGFyZ2V0Q291bnR9PC9zcGFuPlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJiYXItdHJhY2tcIiBzdHlsZT1cImhlaWdodDo4cHg7XCI+XG4gICAgICAgICAgICA8ZGl2IGNsYXNzPVwiYmFyLWZpbGwgJHtpc1JlYWR5IHx8IGlzVHVybmVkSW4gPyAncGV0LWZpbGwnIDogJ3hwLWZpbGwnfVwiIHN0eWxlPVwid2lkdGg6JHtwY3R9JVwiPjwvZGl2PlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInJld2FyZC1yb3dcIj4ke3Jld2FyZENoaXBzLmpvaW4oJycpfTwvZGl2PlxuICAgICAgYDtcblxuICAgICAgaWYgKHFwLnN0YXR1cyA9PT0gJ2FjdGl2ZScgfHwgcXAuc3RhdHVzID09PSAnY29tcGxldGVkJykge1xuICAgICAgICBjb25zdCB0cmFja0J0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICB0cmFja0J0bi5jbGFzc05hbWUgPSBgYnRuIGJ0bi1zbSAke2lzVHJhY2tlZCA/ICcnIDogJ2J0bi1wcmltYXJ5J31gO1xuICAgICAgICB0cmFja0J0bi5zdHlsZS5hbGlnblNlbGYgPSAnZmxleC1zdGFydCc7XG4gICAgICAgIHRyYWNrQnRuLnN0eWxlLm1hcmdpblRvcCA9ICc0cHgnO1xuICAgICAgICB0cmFja0J0bi50ZXh0Q29udGVudCA9IGlzVHJhY2tlZCA/ICdUcmFja2luZyBvbiBIVUQgXHUyNjA1JyA6ICdUcmFjayBRdWVzdCc7XG4gICAgICAgIHRyYWNrQnRuLmRpc2FibGVkID0gaXNUcmFja2VkO1xuICAgICAgICB0cmFja0J0bi5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICAgIHRoaXMuY2Iub25UcmFja1F1ZXN0KHEuaWQpO1xuICAgICAgICAgIHRoaXMub3BlbkdyaW1vaXJlTW9kYWwocHJvZywgJ3F1ZXN0cycsIGFjdGl2ZU1vdW50SWQsIGN1cnJlbnRSZWFsbSk7XG4gICAgICAgIH07XG4gICAgICAgIGNhcmQuYXBwZW5kQ2hpbGQodHJhY2tCdG4pO1xuICAgICAgfVxuXG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChjYXJkKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgb3Blbk5wY0RpYWxvZ3VlKG5wYzogUmVhbG1OcGNEZWYsIHByb2c6IFBsYXllclByb2dyZXNzaW9uKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICBpZiAobnBjLmlzUGV0TWFzdGVyKSB7XG4gICAgICB0aGlzLm9wZW5QZXRQYXZpbGlvbihwcm9nLCAnaHViJyk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgdGhpcy5tb2RhbE9wZW4gPSB0cnVlO1xuICAgIHRoaXMubW9kYWxUaXRsZS50ZXh0Q29udGVudCA9IGAke25wYy5uYW1lfSBcdTIwMTQgJHtucGMudGl0bGV9YDtcbiAgICB0aGlzLm1vZGFsQmFja2Ryb3AuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgdGhpcy5tb2RhbFRhYnMuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgdGhpcy5tb2RhbEJvZHkuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBjb25zdCBncmVldCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ3AnKTtcbiAgICBncmVldC5zdHlsZS5tYXJnaW4gPSAnMCAwIDhweCAwJztcbiAgICBncmVldC5zdHlsZS5mb250U2l6ZSA9ICcxNnB4JztcbiAgICBncmVldC50ZXh0Q29udGVudCA9IGBcIiR7bnBjLmdyZWV0aW5nfVwiYDtcbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmVldCk7XG5cbiAgICBmb3IgKGNvbnN0IHFJZCBvZiBucGMucXVlc3RJZHMpIHtcbiAgICAgIGNvbnN0IHEgPSBRVUVTVF9ERUZTLmZpbmQoKGQpID0+IGQuaWQgPT09IHFJZCk7XG4gICAgICBjb25zdCBxcCA9IHByb2cucXVlc3RzW3FJZF07XG4gICAgICBpZiAoIXEgfHwgIXFwKSBjb250aW51ZTtcblxuICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgY2FyZC5jbGFzc05hbWUgPSAnaXRlbS1jYXJkJztcbiAgICAgIGNvbnN0IGV4dHJhczogc3RyaW5nW10gPSBbXTtcbiAgICAgIGlmIChxLnJld2FyZEdlYXJJZCAmJiBHRUFSX01BUFtxLnJld2FyZEdlYXJJZF0pIGV4dHJhcy5wdXNoKEdFQVJfTUFQW3EucmV3YXJkR2VhcklkXS5uYW1lKTtcbiAgICAgIGlmIChxLnJld2FyZENhcmRJZCAmJiBDQVJEX01BUFtxLnJld2FyZENhcmRJZF0pIGV4dHJhcy5wdXNoKGBTcGVsbDogJHtDQVJEX01BUFtxLnJld2FyZENhcmRJZF0ubmFtZX1gKTtcbiAgICAgIGlmIChxLnJld2FyZE1vdW50SWQgJiYgTU9VTlRfTUFQW3EucmV3YXJkTW91bnRJZF0pIGV4dHJhcy5wdXNoKGBNb3VudDogJHtNT1VOVF9NQVBbcS5yZXdhcmRNb3VudElkXS5uYW1lfWApO1xuICAgICAgaWYgKHEucmV3YXJkU25hY2tJZCAmJiBQRVRfU05BQ0tfTUFQW3EucmV3YXJkU25hY2tJZF0pIHtcbiAgICAgICAgZXh0cmFzLnB1c2goYCR7cS5yZXdhcmRTbmFja0NvdW50IHx8IDF9eCAke1BFVF9TTkFDS19NQVBbcS5yZXdhcmRTbmFja0lkXS5uYW1lfWApO1xuICAgICAgfVxuICAgICAgY29uc3QgZXh0cmFUZXh0ID0gZXh0cmFzLmxlbmd0aCA+IDAgPyBgICsgJHtleHRyYXMuam9pbignICsgJyl9YCA6ICcnO1xuXG4gICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tdGl0bGVcIj4ke3EudGl0bGV9PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+JHtxLmRlc2NyaXB0aW9ufTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiIHN0eWxlPVwiY29sb3I6dmFyKC0tZ29sZClcIj5SZXdhcmRzOiAke3EucmV3YXJkWHB9IFhQLCAke3EucmV3YXJkR29sZH0gR29sZCwgJHtxLnJld2FyZEVzc2VuY2V9IEVzc2VuY2Uke2V4dHJhVGV4dH08L2Rpdj5cbiAgICAgIGA7XG5cbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICAgIGlmIChxcC5zdGF0dXMgPT09ICdhdmFpbGFibGUnKSB7XG4gICAgICAgIGJ0bi5jbGFzc0xpc3QuYWRkKCdidG4tcHJpbWFyeScpO1xuICAgICAgICBidG4udGV4dENvbnRlbnQgPSAnQWNjZXB0IFF1ZXN0JztcbiAgICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5jYi5vbkFjY2VwdFF1ZXN0KHEuaWQpO1xuICAgICAgICAgIHRoaXMub3Blbk5wY0RpYWxvZ3VlKG5wYywgcHJvZyk7XG4gICAgICAgIH07XG4gICAgICB9IGVsc2UgaWYgKHFwLnN0YXR1cyA9PT0gJ2FjdGl2ZScpIHtcbiAgICAgICAgYnRuLnRleHRDb250ZW50ID0gYEluIFByb2dyZXNzICgke3FwLmNvdW50fSAvICR7cS50YXJnZXRDb3VudH0pYDtcbiAgICAgICAgYnRuLmRpc2FibGVkID0gdHJ1ZTtcbiAgICAgIH0gZWxzZSBpZiAocXAuc3RhdHVzID09PSAnY29tcGxldGVkJykge1xuICAgICAgICBidG4uY2xhc3NMaXN0LmFkZCgnYnRuLXByaW1hcnknKTtcbiAgICAgICAgYnRuLnRleHRDb250ZW50ID0gJ0NsYWltIFJld2FyZCEnO1xuICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICB0aGlzLmNiLm9uVHVybkluUXVlc3QocS5pZCk7XG4gICAgICAgICAgdGhpcy5vcGVuTnBjRGlhbG9ndWUobnBjLCBwcm9nKTtcbiAgICAgICAgfTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGJ0bi50ZXh0Q29udGVudCA9ICdDb21wbGV0ZWQnO1xuICAgICAgICBidG4uZGlzYWJsZWQgPSB0cnVlO1xuICAgICAgfVxuICAgICAgY2FyZC5hcHBlbmRDaGlsZChidG4pO1xuICAgICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIG9wZW5CYXR0bGVSZXN1bHQodmljdG9yeTogYm9vbGVhbiwgbGluZXM6IHN0cmluZ1tdLCBvbkNvbnRpbnVlOiAoKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICB0aGlzLm1vZGFsT3BlbiA9IHRydWU7XG4gICAgdGhpcy5tb2RhbFRpdGxlLnRleHRDb250ZW50ID0gdmljdG9yeSA/ICdTcGVsbCBEdWVsIFZpY3RvcnkhJyA6ICdSZXR1cm5lZCB0byBBZXRoZXIgQWNhZGVteSc7XG4gICAgdGhpcy5tb2RhbEJhY2tkcm9wLmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIHRoaXMubW9kYWxUYWJzLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMubW9kYWxCb2R5LmlubmVySFRNTCA9ICcnO1xuXG4gICAgZm9yIChjb25zdCBsaW5lIG9mIGxpbmVzKSB7XG4gICAgICBjb25zdCBwID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBwLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgcC50ZXh0Q29udGVudCA9IGxpbmU7XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChwKTtcbiAgICB9XG5cbiAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBidG4uY2xhc3NOYW1lID0gJ2J0biBidG4tcHJpbWFyeSc7XG4gICAgYnRuLnRleHRDb250ZW50ID0gJ0NvbnRpbnVlIEFkdmVudHVyZSc7XG4gICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICB0aGlzLmNsb3NlTW9kYWwoKTtcbiAgICAgIG9uQ29udGludWUoKTtcbiAgICB9O1xuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGJ0bik7XG4gIH1cblxuICBwcml2YXRlIHN0b3BBY3RpdmVNaW5pZ2FtZSgpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5hY3RpdmVNaW5pZ2FtZSkge1xuICAgICAgdGhpcy5hY3RpdmVNaW5pZ2FtZS5kaXNwb3NlKCk7XG4gICAgICB0aGlzLmFjdGl2ZU1pbmlnYW1lID0gbnVsbDtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgY2xvc2VNb2RhbCgpOiB2b2lkIHtcbiAgICB0aGlzLnN0b3BBY3RpdmVNaW5pZ2FtZSgpO1xuICAgIHRoaXMubW9kYWxPcGVuID0gZmFsc2U7XG4gICAgdGhpcy5tb2RhbEJhY2tkcm9wLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMuY2Iub25Nb2RhbFRvZ2dsZShmYWxzZSk7XG4gIH1cbn1cbiJdLAogICJtYXBwaW5ncyI6ICI7QUFBQSxZQUFZQSxZQUFXOzs7QUM0RHZCLElBQU0sMEJBQTBCO0FBR2hDLElBQU0sbUJBQW1CLG9CQUFJLFFBQTJCO0FBRXhELFNBQVMsZ0JBQThDO0FBQ3JELFNBQVEsV0FBK0M7QUFDekQ7QUFFQSxTQUFTLGdCQUNQLFNBQ0EsSUFDWTtBQUNaLE1BQUksaUJBQWlCLElBQUksT0FBTyxHQUFHO0FBQ2pDLFdBQU8sUUFBUSxPQUFPLElBQUksTUFBTSx3QkFBd0IsQ0FBQztBQUFBLEVBQzNEO0FBQ0EsU0FBTyxJQUFJLFFBQVcsQ0FBQyxTQUFTLFdBQVc7QUFDekMsUUFBSSxVQUFVO0FBQ2QsVUFBTSxRQUFRLFdBQVcsTUFBTTtBQUM3QixVQUFJLFFBQVM7QUFDYixnQkFBVTtBQUNWLHVCQUFpQixJQUFJLE9BQU87QUFDNUIsY0FBUTtBQUFBLFFBQ047QUFBQSxNQUNGO0FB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LE1BQU0sVUFBVSxFQUFFLENBQUM7QUFDbEQsaUJBQVMsSUFBSSxHQUFHLElBQUksT0FBTyxLQUFLO0FBQzlCLGVBQUssZUFBZSxJQUFJLEVBQUU7QUFBQSxRQUM1QjtBQUFBLE1BQ0Y7QUFBQSxNQUNBLE9BQU8sTUFBTTtBQUNYLGFBQUssU0FBUztBQUFBLE1BQ2hCO0FBQUEsTUFDQSxRQUFRLE1BQU07QUFDWixhQUFLLFNBQVM7QUFDZCxhQUFLLE1BQU0sTUFBTTtBQUFBLE1BQ25CO0FBQUEsTUFDQSxVQUFVLENBQUMsVUFBbUI7QUFDNUIsWUFBSSxjQUFjLEtBQUssRUFBRyxNQUFLLGNBQWMsS0FBSztBQUFBLE1BQ3BEO0FBQUEsTUFDQSxXQUFXLENBQUMsV0FBcUI7QUFDL0IsWUFBSSxZQUFZLE1BQU0sR0FBRztBQUN2QixjQUFJLEtBQUssV0FBVyxTQUFTO0FBQzNCLGlCQUFLLGNBQWMsU0FBUztBQUM1QixpQkFBSyxHQUFHLG1CQUFtQixNQUFNO0FBQ2pDLGlCQUFLLE1BQU0seUJBQXlCLEtBQUssZUFBZSxRQUFXLElBQUk7QUFDdkUsaUJBQUssZ0JBQWdCO0FBQUEsVUFDdkIsT0FBTztBQUNMLGlCQUFLLG1CQUFtQixNQUFNO0FBQUEsVUFDaEM7QUFBQSxRQUNGO0FBQUEsTUFDRjtBQUFBLE1BQ0Esa0JBQWtCLE1BQU07QUFDdEIsY0FBTSxhQUFhLEtBQUssTUFBTSxRQUFRLEtBQUssQ0FBQyxNQUFNLENBQUMsRUFBRSxRQUFRO0FBQzdELFlBQUksV0FBWSxNQUFLLFlBQVksV0FBVyxZQUFZLFdBQVcsRUFBRTtBQUFBLFlBQ2hFLE1BQUssWUFBWSxtQkFBbUIsWUFBWTtBQUFBLE1BQ3ZEO0FBQUEsTUFDQSxhQUFhLE1BQU07QUFDakIsYUFBSyxZQUFZO0FBQUEsTUFDbkI7QUFBQSxNQUNBLGNBQWMsTUFBTTtBQUNsQixhQUFLLGFBQWEsUUFBUTtBQUFBLE1BQzVCO0FBQUEsTUFDQSxpQkFBaUIsTUFBTTtBQUNyQixhQUFLLGdCQUFnQjtBQUFBLE1BQ3ZCO0FBQUEsTUFDQSxpQkFBaUIsTUFBTTtBQUNyQixhQUFLLGFBQWEsTUFBTTtBQUFBLE1BQzFCO0FBQUEsTUFDQSxrQkFBa0IsTUFBTTtBQUN0QixhQUFLLHdCQUF3QjtBQUFBLE1BQy9CO0FBQUEsTUFDQSxzQkFBc0IsTUFBTTtBQUMxQixhQUFLLFlBQVksdUJBQXVCLHNCQUFzQjtBQUFBLE1BQ2hFO0FBQUEsSUFDRjtBQUFBLEVBQ0Y7QUFDRjtBQUVBLElBQUksZ0JBQWdCOyIsCiAgIm5hbWVzIjogWyJUSFJFRSIsICJUSFJFRSIsICJUSFJFRSJdCn0K
