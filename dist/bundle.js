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
    costGold: 25,
    xpBonus: 35,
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
    costGold: 55,
    xpBonus: 72,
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
    costGold: 110,
    xpBonus: 135,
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
    unlockGold: 80,
    unlockEssence: 2,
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
    unlockLevel: 2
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
    unlockLevel: 3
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
    unlockLevel: 3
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
    unlockLevel: 4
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
    unlockLevel: 5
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
    unlockLevel: 6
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
    unlockLevel: 7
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
    unlockLevel: 2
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
    unlockLevel: 3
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
    unlockLevel: 4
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
    unlockLevel: 5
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
    unlockLevel: 6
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
    unlockLevel: 7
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
    unlockLevel: 2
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
    unlockLevel: 3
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
    unlockLevel: 3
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
    unlockLevel: 4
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
    unlockLevel: 5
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
    unlockLevel: 6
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
    unlockLevel: 8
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
    unlockLevel: 2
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
    unlockLevel: 3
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
    unlockLevel: 3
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
    unlockLevel: 4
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
    unlockLevel: 5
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
    unlockLevel: 6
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
    unlockLevel: 7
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
    unlockLevel: 2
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
    unlockLevel: 3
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
    unlockLevel: 3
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
    unlockLevel: 4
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
    unlockLevel: 5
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
  { id: "hat_wilds", name: "Whispering Crown", slot: "hat", rarity: "Arcane", bonusHp: 28, bonusSpellPower: 8, bonusPowerPip: 6, bonusDefense: 5, craftGold: 60, craftEssence: 3 },
  { id: "robe_wilds", name: "Sylvan Weaver Mantle", slot: "robe", rarity: "Arcane", bonusHp: 48, bonusSpellPower: 10, bonusPowerPip: 6, bonusDefense: 7, craftGold: 80, craftEssence: 4, robeTint: "#1f7a4c" },
  { id: "boots_wilds", name: "Gale-Step Boots", slot: "boots", rarity: "Arcane", bonusHp: 24, bonusSpellPower: 5, bonusPowerPip: 8, bonusDefense: 4, craftGold: 55, craftEssence: 3 },
  { id: "staff_astral", name: "Starlight Spire Staff", slot: "staff", rarity: "Arcane", bonusHp: 15, bonusSpellPower: 16, bonusPowerPip: 10, bonusDefense: 2, craftGold: 90, craftEssence: 4 },
  { id: "tome_runes", name: "Codex of the Shattered Spire", slot: "tome", rarity: "Arcane", bonusHp: 18, bonusSpellPower: 14, bonusPowerPip: 12, bonusDefense: 3, craftGold: 85, craftEssence: 4 },
  // Tempest Crags Tier (Arcane / Mythic Storm Relics)
  { id: "hat_tempest", name: "Stormcaller Diadem", slot: "hat", rarity: "Arcane", bonusHp: 40, bonusSpellPower: 13, bonusPowerPip: 9, bonusDefense: 7, craftGold: 110, craftEssence: 5 },
  { id: "robe_tempest", name: "Tempest Sovereign Mantle", slot: "robe", rarity: "Mythic", bonusHp: 70, bonusSpellPower: 18, bonusPowerPip: 10, bonusDefense: 10, craftGold: 155, craftEssence: 7, robeTint: "#2b3e7a" },
  { id: "boots_tempest", name: "Cloudstrider Greaves", slot: "boots", rarity: "Arcane", bonusHp: 32, bonusSpellPower: 8, bonusPowerPip: 11, bonusDefense: 6, craftGold: 100, craftEssence: 5 },
  { id: "staff_tempest", name: "Fulmination Conduit", slot: "staff", rarity: "Mythic", bonusHp: 24, bonusSpellPower: 23, bonusPowerPip: 14, bonusDefense: 3, craftGold: 165, craftEssence: 7 },
  // Mythic Tier (Obsidian Spire & Boss)
  { id: "hat_archon", name: "Diadem of the Archon", slot: "hat", rarity: "Mythic", bonusHp: 55, bonusSpellPower: 16, bonusPowerPip: 12, bonusDefense: 9, craftGold: 150, craftEssence: 7 },
  { id: "robe_archon", name: "Obsidian Sovereign Vestments", slot: "robe", rarity: "Mythic", bonusHp: 85, bonusSpellPower: 20, bonusPowerPip: 12, bonusDefense: 12, craftGold: 180, craftEssence: 8, robeTint: "#482475" },
  { id: "boots_archon", name: "Riftwalker Greaves", slot: "boots", rarity: "Mythic", bonusHp: 42, bonusSpellPower: 10, bonusPowerPip: 14, bonusDefense: 8, craftGold: 130, craftEssence: 6 },
  { id: "staff_archon", name: "Scepter of Cosmic Fire", slot: "staff", rarity: "Mythic", bonusHp: 30, bonusSpellPower: 28, bonusPowerPip: 16, bonusDefense: 4, craftGold: 200, craftEssence: 9 },
  { id: "tome_archon", name: "Grimoire of Endless Stars", slot: "tome", rarity: "Mythic", bonusHp: 35, bonusSpellPower: 25, bonusPowerPip: 18, bonusDefense: 5, craftGold: 190, craftEssence: 9 }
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
    maxHp: 115,
    level: 1,
    xpReward: 48,
    goldReward: 28,
    essenceReward: 1,
    petXpReward: 32,
    dropGearIds: ["boots_wilds", "hat_wilds"],
    deckIds: ["briar_bolt", "briar_bolt", "aegis_ward", "verdant_mend"],
    snackDropId: "star_berry"
  },
  wilds_wisp: {
    id: "wilds_wisp",
    name: "Rift Phantom",
    modelName: "EnemyWisp",
    school: "tempest",
    maxHp: 155,
    level: 2,
    xpReward: 75,
    goldReward: 44,
    essenceReward: 2,
    petXpReward: 48,
    dropGearIds: ["staff_astral", "tome_runes", "robe_wilds"],
    deckIds: ["volt_jolt", "gale_strike", "arcane_blade", "aegis_ward"],
    snackDropId: "star_berry"
  },
  wilds_golem: {
    id: "wilds_golem",
    name: "Bramble Sentinel",
    modelName: "EnemyGolem",
    school: "frost",
    maxHp: 175,
    level: 3,
    xpReward: 92,
    goldReward: 54,
    essenceReward: 2,
    petXpReward: 55,
    dropGearIds: ["robe_wilds", "hat_wilds", "boots_wilds"],
    deckIds: ["frost_shard", "glacier_lance", "frost_barrier", "shatter_hex"],
    snackDropId: "ember_biscuit"
  },
  obsidian_acolyte: {
    id: "obsidian_acolyte",
    name: "Obsidian Acolyte",
    modelName: "EnemyRival",
    school: "ember",
    maxHp: 215,
    level: 4,
    xpReward: 120,
    goldReward: 72,
    essenceReward: 3,
    petXpReward: 70,
    dropGearIds: ["boots_archon", "hat_archon", "tome_archon"],
    deckIds: ["ember_spark", "cinder_lance", "arcane_blade", "solar_flare"],
    snackDropId: "ember_biscuit"
  },
  archon_boss: {
    id: "archon_boss",
    name: "Archon Malakor",
    modelName: "EnemyRival",
    school: "ember",
    maxHp: 320,
    level: 5,
    isBoss: true,
    xpReward: 240,
    goldReward: 150,
    essenceReward: 6,
    petXpReward: 120,
    dropGearIds: ["staff_archon", "robe_archon"],
    deckIds: ["cinder_lance", "solar_flare", "arcane_blade", "frost_barrier", "astral_meteor"],
    snackDropId: "aether_tart"
  },
  tempest_elemental: {
    id: "tempest_elemental",
    name: "Galebound Elemental",
    modelName: "EnemyStormElemental",
    school: "tempest",
    maxHp: 185,
    level: 3,
    xpReward: 105,
    goldReward: 64,
    essenceReward: 3,
    petXpReward: 62,
    dropGearIds: ["hat_tempest", "boots_tempest"],
    deckIds: ["volt_jolt", "gale_strike", "chain_lightning", "arcane_blade"],
    snackDropId: "ember_biscuit"
  },
  frost_drifter: {
    id: "frost_drifter",
    name: "Glacier Wraith",
    modelName: "EnemyWisp",
    school: "frost",
    maxHp: 170,
    level: 3,
    xpReward: 95,
    goldReward: 58,
    essenceReward: 2,
    petXpReward: 56,
    dropGearIds: ["boots_tempest", "tome_runes"],
    deckIds: ["frost_shard", "glacier_lance", "frost_barrier", "blizzard_spire"],
    snackDropId: "star_berry"
  },
  stormlord_boss: {
    id: "stormlord_boss",
    name: "Stormlord Vaelis",
    modelName: "EnemyStormElemental",
    school: "tempest",
    maxHp: 295,
    level: 5,
    isBoss: true,
    xpReward: 225,
    goldReward: 145,
    essenceReward: 6,
    petXpReward: 115,
    dropGearIds: ["staff_tempest", "robe_tempest"],
    deckIds: ["gale_strike", "chain_lightning", "thunder_crest", "aether_surge", "aegis_ward"],
    snackDropId: "aether_tart"
  },
  // --- SCALING ROAMING WIZARD BOSS ---
  scaling_rival_boss: {
    id: "scaling_rival_boss",
    name: "Rival Magister Vex",
    modelName: "EnemyRival",
    school: "tempest",
    maxHp: 210,
    // dynamically scaled at battle start
    level: 2,
    // dynamically scaled at battle start
    isBoss: true,
    isScalingBoss: true,
    xpReward: 175,
    goldReward: 120,
    essenceReward: 5,
    petXpReward: 95,
    dropGearIds: ["tome_runes", "hat_tempest", "boots_archon", "tome_archon"],
    deckIds: ["cinder_lance", "gale_strike", "arcane_blade", "frost_barrier", "astral_meteor"],
    rewardCardIds: ["rival_eclipse", "astral_supernova"],
    snackDropId: "ember_biscuit"
  },
  // --- FINAL 4-REALM ENDGAME BOSS + 2 MINIONS ---
  cataclysm_sovereign: {
    id: "cataclysm_sovereign",
    name: "Grand Archmage Zephyros",
    modelName: "EnemyRival",
    school: "tempest",
    maxHp: 560,
    level: 8,
    isBoss: true,
    isFinalBoss: true,
    minions: ["sovereign_minion_ember", "sovereign_minion_frost"],
    xpReward: 520,
    goldReward: 380,
    essenceReward: 15,
    petXpReward: 260,
    dropGearIds: ["staff_archon", "robe_archon", "tome_archon", "hat_archon"],
    deckIds: ["thunder_crest", "storm_cataclysm", "aether_surge", "astral_meteor", "starfall_barrage", "frost_barrier"],
    rewardCardIds: ["cataclysm_singularity", "sovereign_aegis"],
    snackDropId: "aether_tart"
  },
  sovereign_minion_ember: {
    id: "sovereign_minion_ember",
    name: "Cinder Weaver",
    modelName: "EnemyWisp",
    school: "ember",
    maxHp: 210,
    level: 6,
    xpReward: 0,
    goldReward: 0,
    essenceReward: 0,
    petXpReward: 0,
    dropGearIds: [],
    deckIds: ["ember_spark", "cinder_lance", "flame_blade", "searing_hex"]
  },
  sovereign_minion_frost: {
    id: "sovereign_minion_frost",
    name: "Glacier Warden",
    modelName: "EnemyStormElemental",
    school: "frost",
    maxHp: 230,
    level: 6,
    xpReward: 0,
    goldReward: 0,
    essenceReward: 0,
    petXpReward: 0,
    dropGearIds: [],
    deckIds: ["frost_shard", "glacier_lance", "frost_barrier", "verdant_mend"]
  }
};
var QUEST_DEFS = [
  {
    id: "q_academy_trial",
    title: "Academy Initiation",
    giverName: "Archmage Lyra",
    realm: "sunlit_courtyard",
    description: "Prove your spellcraft by defeating 2 Mossbound Golems patrolling the outer Courtyard.",
    objectiveType: "defeat_enemy",
    targetId: "courtyard_golem",
    targetCount: 2,
    rewardXp: 75,
    rewardGold: 55,
    rewardEssence: 2,
    rewardGearId: "hat_wilds",
    rewardSnackId: "star_berry",
    rewardSnackCount: 2
  },
  {
    id: "q_astral_shards",
    title: "Shards of the Spire",
    giverName: "Artificer Orin",
    realm: "sunlit_courtyard",
    description: "Gather 3 glowing Astral Shards scattered across the Sunlit Courtyard, Whispering Wilds, or Tempest Crags.",
    objectiveType: "collect_shard",
    targetId: "any_shard",
    targetCount: 3,
    rewardXp: 85,
    rewardGold: 65,
    rewardEssence: 4,
    rewardGearId: "staff_astral",
    rewardSnackId: "star_berry",
    rewardSnackCount: 2
  },
  {
    id: "q_wilds_phantoms",
    title: "Calming the Whispering Wilds",
    giverName: "Ranger Sylva",
    realm: "whispering_wilds",
    description: "Banish 2 Rift Phantoms destabilizing the enchanted forest grove.",
    objectiveType: "defeat_enemy",
    targetId: "wilds_wisp",
    targetCount: 2,
    rewardXp: 130,
    rewardGold: 95,
    rewardEssence: 4,
    rewardGearId: "robe_wilds",
    rewardCardId: "aether_surge",
    rewardSnackId: "ember_biscuit",
    rewardSnackCount: 2
  },
  {
    id: "q_tempest_surge",
    title: "Taming the Tempest Surge",
    giverName: "Tempest Seer Kaelen",
    realm: "tempest_crags",
    description: "Defeat 2 Galebound Elementals surging across the lightning-scarred plateaus of Tempest Crags.",
    objectiveType: "defeat_enemy",
    targetId: "tempest_elemental",
    targetCount: 2,
    rewardXp: 155,
    rewardGold: 115,
    rewardEssence: 5,
    rewardGearId: "hat_tempest",
    rewardCardId: "chain_lightning",
    rewardSnackId: "ember_biscuit",
    rewardSnackCount: 2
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
    rewardXp: 240,
    rewardGold: 165,
    rewardEssence: 7,
    rewardGearId: "robe_tempest",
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
    rewardXp: 260,
    rewardGold: 180,
    rewardEssence: 8,
    rewardGearId: "staff_archon",
    rewardSnackId: "aether_tart",
    rewardSnackCount: 2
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
    rewardXp: 450,
    rewardGold: 300,
    rewardEssence: 12,
    rewardCardId: "cataclysm_singularity",
    rewardSnackId: "aether_tart",
    rewardSnackCount: 3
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
    xpToNext: 100,
    hp: 150,
    gold: 60,
    essence: 2,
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
      xpToNext: 60,
      stats: {
        power: 0,
        guard: 0,
        crit: 0,
        pip: 0
      }
    },
    petSnacks: {
      star_berry: 3,
      ember_biscuit: 1,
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
  const levelRatio = Math.min(1, (prog.level - 1) / 6);
  const ratio = Math.min(1, questRatio * 0.45 + levelRatio * 0.25 + realmRatio * 0.15 + shardRatio * 0.15);
  const tier = Math.max(1, Math.min(6, 1 + Math.floor(ratio * 5.2)));
  const realmMainQuests = ["q_academy_trial", "q_wilds_phantoms", "q_stormlord_vanguard", "q_obsidian_crown"];
  const realmsConquered = realmMainQuests.filter((id) => {
    const s = prog.quests[id]?.status;
    return s === "completed" || s === "turned_in";
  }).length;
  const scaledBossLevel = Math.max(2, Math.min(9, prog.level + Math.floor(tier / 2)));
  const scaledBossHp = Math.round(180 + tier * 58 + prog.level * 22);
  const scaledBossSpellPower = Math.round((tier - 1) * 9 + prog.level * 3);
  const scaledBossDefense = Math.min(24, 4 + tier * 3);
  const scaledBossDeck = tier <= 2 ? ["ember_spark", "cinder_lance", "gale_strike", "arcane_blade", "aegis_ward"] : tier <= 4 ? ["cinder_lance", "solar_flare", "chain_lightning", "aether_surge", "frost_barrier", "astral_meteor"] : ["solar_flare", "thunder_crest", "phoenix_nova", "aether_surge", "glacial_fortress", "starfall_barrage"];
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
            float mainRing = exp(-pow((r - (0.64 + wave)) * 13.0, 2.0));
            float innerRing = exp(-pow((r - (0.42 - wave * 0.6)) * 16.0, 2.0)) * 0.6;
            float tongues = smoothstep(0.35, 0.95, sin(ang * 6.0 + uTime * 3.4) * 0.5 + 0.5) * smoothstep(0.95, 0.45, r) * 0.38;
            ringPattern = mainRing + innerRing + tongues;
            accentMix = clamp(mainRing * 0.65 + 0.15, 0.0, 1.0);
          } else if (uSchool < 1.5) {
            // 1: FROST \u2014 6-pointed hexagonal snowflake crystal ring
            float rot = ang + uTime * 0.45;
            float hex = abs(cos(rot * 3.0));
            float crystalR = 0.62 + 0.09 * pow(hex, 2.5);
            float mainRing = exp(-pow((r - crystalR) * 18.0, 2.0));
            float innerHex = exp(-pow((r - (0.38 + 0.04 * hex)) * 20.0, 2.0)) * 0.65;
            float spokes = pow(abs(cos(rot * 3.0)), 18.0) * smoothstep(0.18, 0.36, r) * smoothstep(0.78, 0.58, r) * 0.85;
            ringPattern = mainRing + innerHex + spokes;
            accentMix = clamp(spokes + mainRing * 0.45, 0.0, 1.0);
          } else if (uSchool < 2.5) {
            // 2: TEMPEST \u2014 Jagged high-frequency crackling storm arcs
            float jitter = sin(ang * 14.0 + floor(uTime * 16.0) * 1.7) * 0.055 + cos(ang * 23.0 - uTime * 14.0) * 0.03;
            float mainRing = exp(-pow((r - (0.64 + jitter)) * 18.0, 2.0));
            float arc2 = exp(-pow((r - (0.48 - jitter * 1.15)) * 22.0, 2.0)) * (0.45 + 0.55 * step(0.15, sin(uTime * 22.0 + ang * 3.0)));
            float flash = 0.82 + 0.25 * sin(uTime * 24.0);
            ringPattern = (mainRing + arc2) * flash;
            accentMix = clamp(arc2 * 0.9 + 0.15, 0.0, 1.0);
          } else if (uSchool < 3.5) {
            // 3: VERDANT \u2014 Flowing 5-petal botanical swirl & emerald dew halo
            float rot = ang - uTime * 0.65;
            float petal = 0.08 * sin(rot * 5.0);
            float mainRing = exp(-pow((r - (0.62 + petal)) * 14.0, 2.0));
            float vine = exp(-pow((r - (0.44 - petal * 0.7)) * 16.0, 2.0)) * 0.68;
            float dew = pow(0.5 + 0.5 * sin(rot * 5.0 + 1.57), 8.0) * exp(-pow((r - 0.72) * 14.0, 2.0)) * 0.85;
            ringPattern = mainRing + vine + dew;
            accentMix = clamp(dew + vine * 0.4, 0.0, 1.0);
          } else {
            // 4: ASTRAL \u2014 Counter-rotating celestial compass & 8-pointed starlight rays
            float rotA = ang + uTime * 0.7;
            float rotB = ang - uTime * 0.95;
            float outerRing = exp(-pow((r - 0.68) * 19.0, 2.0));
            float innerRing = exp(-pow((r - 0.46) * 20.0, 2.0)) * 0.75;
            float starRays = pow(abs(cos(rotA * 4.0)), 14.0) * smoothstep(0.15, 0.42, r) * smoothstep(0.84, 0.56, r) * 0.9;
            float runes = smoothstep(0.3, 0.8, sin(rotB * 12.0)) * exp(-pow((r - 0.57) * 16.0, 2.0)) * 0.7;
            ringPattern = outerRing + innerRing + starRays + runes;
            accentMix = clamp(runes * 0.85 + outerRing * 0.25, 0.0, 1.0);
          }

          // Expanding shockwave ring during spell cast boost
          float castWave = uCastBoost * exp(-pow((r - (1.0 - uCastBoost * 0.85)) * 12.0, 2.0)) * 0.95;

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
            float bolt = pow(1.0 - s1, 5.0);
            float strobe = 0.65 + 0.35 * sin(uTime * 20.0 + ang * 2.0);
            ribbon = bolt * strobe * 1.35;
          } else if (uSchool < 3.5) {
            // Verdant: graceful intertwining upward vines/wisps
            float s1 = sin(ang * 2.0 - y * 6.0 - uTime * 2.4);
            float s2 = sin(ang * 3.0 + y * 5.0 - uTime * 1.9);
            ribbon = smoothstep(0.3, 0.95, (s1 * 0.55 + s2 * 0.45) * 0.5 + 0.5);
          } else {
            // Astral: dual counter-spiraling starlight ribbons
            float s1 = pow(0.5 + 0.5 * sin(ang * 2.0 - y * 7.0 - uTime * 2.8), 3.0);
            float s2 = pow(0.5 + 0.5 * sin(ang * 3.0 + y * 6.0 + uTime * 2.2), 3.0);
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
  // Realm dynamic group
  realmGroup = new THREE3.Group();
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
  // VFX pools
  sparkPool = [];
  activeProjectiles = [];
  contactShadowMat;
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
    this.renderer = new THREE3.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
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
    this.sunLight.shadow.mapSize.set(1024, 1024);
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
    const bloom = new UnrealBloomPass(
      new THREE3.Vector2(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2)),
      0.28,
      0.42,
      0.9
    );
    this.composer.addPass(bloom);
    this.composer.addPass(new OutputPass());
    const sparkGeo = new THREE3.OctahedronGeometry(0.14, 0);
    for (let i = 0; i < 90; i++) {
      const mat = new THREE3.MeshStandardMaterial({
        color: 16777215,
        emissive: 16755268,
        emissiveIntensity: 2,
        roughness: 0.2
      });
      const mesh = new THREE3.Mesh(sparkGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.sparkPool.push({ mesh, vel: new THREE3.Vector3(), life: 0, maxLife: 1 });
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
    this.clearScalingBoss();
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
    gMat.map = this.groundTextures[realmId] || null;
    gMat.needsUpdate = true;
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
    for (const npcDef of cfg.npcs) {
      const root = new THREE3.Group();
      if (this.wizardTemplate) {
        const npcModel = this.wizardTemplate.clone(true);
        npcModel.rotation.y = Math.PI;
        npcModel.traverse((obj) => {
          if (obj instanceof THREE3.Mesh) {
            obj.castShadow = true;
            const m = obj.material.clone();
            if (m.name === "WizardRobeMat") m.color.set(npcDef.robeColor);
            if (m.name === "StaffOrbMat") {
              m.color.set(npcDef.isPetMaster ? "#38bdf8" : "#f4cc6c");
              m.emissive.set(npcDef.isPetMaster ? "#38bdf8" : "#f4cc6c");
            }
            obj.material = m;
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
      const markerMesh = new THREE3.Mesh(new THREE3.OctahedronGeometry(0.28, 0), markerMat);
      markerMesh.position.set(0, 2.9, 0);
      root.add(markerMesh);
      root.position.set(npcDef.x, 0, npcDef.z);
      root.lookAt(0, 0, 12);
      this.realmGroup.add(root);
      this.npcs.push({ def: npcDef, root, markerMesh, markerMat });
      this.colliders.push({ x: npcDef.x, z: npcDef.z, r: 0.8 });
    }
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
      const ringGeo = new THREE3.RingGeometry(1.7, 1.95, 28);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE3.MeshStandardMaterial({
        color: tplData ? SCHOOL_INFO[tplData.school].hex : 16733525,
        emissive: tplData ? SCHOOL_INFO[tplData.school].hex : 16733525,
        emissiveIntensity: 1.1,
        transparent: true,
        opacity: 0.5,
        side: THREE3.DoubleSide
      });
      const aggroRing = new THREE3.Mesh(ringGeo, ringMat);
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
    root.position.set(spot.x, 0, spot.z);
    this.realmGroup.add(root);
    this.spawnSparks(new THREE3.Vector3(spot.x, 1.5, spot.z), 15680580, 32);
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
    const from = (caster === "player" ? this.battlePlayerPos : enemyPos).clone().add(new THREE3.Vector3(0, 1.4, 0));
    const to = (caster === "player" ? enemyPos : this.battlePlayerPos).clone().add(new THREE3.Vector3(0, 1.4, 0));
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
    const projGeo = new THREE3.SphereGeometry(0.32, 12, 10);
    const projMat = new THREE3.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 2.2,
      roughness: 0.1
    });
    const mesh = new THREE3.Mesh(projGeo, projMat);
    mesh.position.copy(from);
    this.scene.add(mesh);
    this.activeProjectiles.push({
      mesh,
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
        const mat = p.mesh.material;
        mat.color.setHex(colorHex);
        mat.emissive.setHex(colorHex);
        spawned++;
        if (spawned >= count) break;
      }
    }
  }
  projectToScreen(worldPos) {
    const v = worldPos.clone().project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight
    };
  }
  getBattleTargetScreenPos(target, enemyIndex = 0) {
    const base = target === "player" ? this.battlePlayerPos : this.battleEnemyPositions[enemyIndex] || this.battleEnemyPos;
    return this.projectToScreen(base.clone().add(new THREE3.Vector3(0, 2.2, 0)));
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
          const backOffset = new THREE3.Vector3(
            -Math.sin(this.playerYaw) * 0.9,
            this.activeMountId === "flying_carpet" ? 0.55 : 0.35,
            -Math.cos(this.playerYaw) * 0.9
          );
          this.spawnSparks(this.playerPos.clone().add(backOffset), def.trailColor, 1);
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
      const targetPet = new THREE3.Vector3(
        this.playerPos.x + Math.cos(this.playerYaw) * 1.45,
        this.playerPos.y + petHeight + Math.sin(this.animTime * 3.2) * 0.18,
        this.playerPos.z - Math.sin(this.playerYaw) * 1.45
      );
      this.petRoot.position.lerp(targetPet, Math.min(1, dt * 6.5));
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
      this.camera.position.lerp(new THREE3.Vector3(camX, camY, camZ), Math.min(1, dt * 10));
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
      this.camera.position.lerp(new THREE3.Vector3(6.4 + sway + sx, 4.3 + multiOffset * 0.35 + sy, 7.8 + multiOffset), Math.min(1, dt * 6));
      this.camera.lookAt(0, 1.25, -0.8);
    }
    for (let i = this.activeProjectiles.length - 1; i >= 0; i--) {
      const pr = this.activeProjectiles[i];
      pr.t += dt / pr.duration;
      if (pr.t >= 1) {
        this.scene.remove(pr.mesh);
        pr.mesh.geometry.dispose();
        pr.mesh.material.dispose();
        this.activeProjectiles.splice(i, 1);
        pr.onImpact();
      } else {
        pr.mesh.position.lerpVectors(pr.start, pr.end, pr.t);
        pr.mesh.position.y += Math.sin(pr.t * Math.PI) * 1.1;
        if (Math.random() < 0.65) {
          this.spawnSparks(pr.mesh.position, pr.color, 1);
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
  render() {
    this.composer.render();
  }
  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  }
  createContactShadow(size) {
    const geo = new THREE3.PlaneGeometry(size, size);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE3.Mesh(geo, this.contactShadowMat);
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
    const startHp = Math.max(Math.min(prog.hp, stats.maxHp), Math.round(stats.maxHp * 0.45));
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
      enemies.push({
        id: "enemy_0",
        templateId: template.id,
        name: `${template.name} (Lv.${comp.scaledBossLevel})`,
        school: template.school,
        hp: comp.scaledBossHp,
        maxHp: comp.scaledBossHp,
        pips: [this.rollPip(35), this.rollPip(35)],
        blades: [],
        wards: [],
        traps: [],
        spellPowerPct: comp.scaledBossSpellPower,
        powerPipChance: 28 + comp.tier * 6,
        defensePct: comp.scaledBossDefense,
        critChancePct: 8 + comp.tier * 2,
        deckIds: comp.scaledBossDeck
      });
    } else {
      enemies.push({
        id: "enemy_0",
        templateId: template.id,
        name: template.name,
        school: template.school,
        hp: template.maxHp,
        maxHp: template.maxHp,
        pips: template.isFinalBoss ? [this.rollPip(50), this.rollPip(50)] : [this.rollPip(25)],
        blades: [],
        wards: [],
        traps: [],
        spellPowerPct: (template.level - 1) * 6,
        powerPipChance: 20 + template.level * 6,
        defensePct: template.isFinalBoss ? 14 : template.isBoss ? 8 : 0,
        critChancePct: template.isFinalBoss ? 14 : template.isBoss ? 8 : 4,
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
            pips: [this.rollPip(30)],
            blades: [],
            wards: [],
            traps: [],
            spellPowerPct: (mTpl.level - 1) * 5,
            powerPipChance: 20 + mTpl.level * 5,
            defensePct: 4,
            critChancePct: 6,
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
    const playable = deckIds.map((id) => CARD_MAP[id]).filter((c) => Boolean(c) && this.canAffordCard(enemy, c));
    if (playable.length === 0) {
      st.log = `${enemy.name} gathers arcane energy...`;
      this.cb.onStateChange();
      this.schedule(0.65, () => this.runNextEnemyInQueue(prog));
      return;
    }
    playable.sort((a, b) => b.pipCost - a.pipCost);
    let chosen = playable[0];
    if (enemy.hp < enemy.maxHp * 0.45) {
      const healOrWard = playable.find((c) => c.type === "heal" || c.type === "ward");
      if (healOrWard && Math.random() < 0.58) chosen = healOrWard;
    } else if (Math.random() < 0.38 && playable.length > 1) {
      chosen = playable[Math.floor(Math.random() * playable.length)];
    }
    this.spendPips(enemy, chosen.pipCost, chosen.school);
    this.resolveEnemySpell(enemyIdx, enemy, chosen, prog);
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
      finalAmount = Math.max(5, Math.round(dmg));
      target.hp = Math.max(0, target.hp - finalAmount);
      st.log = `${caster.name} casts ${card.name} for ${finalAmount} ${SCHOOL_INFO[card.school].name} damage!`;
      this.cb.onPlaySfx(`spell_${card.school === "astral" ? "tempest" : card.school}`);
      this.cb.onCastVfx("enemy", card, finalAmount, false, enemyIdx);
    } else if (card.type === "heal") {
      finalAmount = Math.round(card.power * (1 + caster.spellPowerPct / 200));
      caster.hp = Math.min(caster.maxHp, caster.hp + finalAmount);
      st.log = `${caster.name} casts ${card.name}, restoring +${finalAmount} HP!`;
      this.cb.onPlaySfx("spell_verdant");
      this.cb.onCastVfx("enemy", card, finalAmount, false, enemyIdx);
    } else if (card.type === "ward") {
      caster.wards.push(card.power);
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
    }
    if (!st.emergencyWardUsed && target.hp > 0 && target.hp / target.maxHp <= 0.25) {
      st.emergencyWardUsed = true;
      target.wards.push(65);
      st.log += " \u2605 Emergency Aegis Ward (-65%) activated!";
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
    const scaleMult = template.isScalingBoss ? 1 + ((st.scalingTier || 1) - 1) * 0.28 : 1;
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
      const dropChance = template.isBoss ? 1 : 0.72;
      if (Math.random() < dropChance) {
        const snackCount = template.isFinalBoss ? 3 : template.isScalingBoss ? 2 : 1;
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
      prog.pet.xpToNext = Math.round(prog.pet.xpToNext * 1.45);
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
    if (unownedDrops.length > 0 && (template.isBoss || Math.random() < 0.72)) {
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
      prog.xpToNext = Math.round(prog.xpToNext * 1.45);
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
      prog.hp = Math.min(updatedStats.maxHp, prog.hp + Math.round(updatedStats.maxHp * 0.25));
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
    if (!label) {
      this.interactPrompt.classList.add("hidden");
    } else {
      this.interactLabel.textContent = label;
      this.interactPrompt.classList.remove("hidden");
    }
  }
  spawnFloatingNumber(x, y, text, color) {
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
  audioUnlocked = false;
  currentBgm = null;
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
      requestAnimationFrame((t) => this.loop(t));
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
      this.paused = true;
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.paused = true;
        this.audio.context?.suspend?.().catch(() => {
        });
      } else {
        this.paused = false;
        this.timer.reset();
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
      this.progression.pet.xpToNext = Math.round(this.progression.pet.xpToNext * 1.45);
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
      this.progression.xpToNext = Math.round(this.progression.xpToNext * 1.45);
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
    this.progression.gold += 15;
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
          this.ui.showToast(`Collected Astral Shard (+1 Essence, +15 Gold)! (${qp.count}/${q.targetCount})`);
        }
      }
    } else {
      this.ui.showToast("Collected Astral Shard (+1 Essence, +15 Gold)!");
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
            label: "Challenge Grand Archmage Zephyros & Minions (Lv. 8 Boss)",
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
    const markerStates = {};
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
    requestAnimationFrame((t) => this.loop(t));
    if (this.paused) return;
    this.timer.update(time);
    const dt = Math.min(this.timer.getDelta(), 0.05);
    this.stepSimulation(dt);
    this.world.render();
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
    const activeQuests = Object.values(this.progression.quests).filter(
      (q) => q.status === "active" || q.status === "completed"
    ).length;
    const totalSnacks = (this.progression.petSnacks.star_berry || 0) + (this.progression.petSnacks.ember_biscuit || 0) + (this.progression.petSnacks.aether_tart || 0);
    window.game.state = {
      screen: this.screen,
      score: this.progression.score,
      lives: Math.max(1, this.progression.level),
      realm: this.world.currentRealm,
      school: this.customization.school,
      level: this.progression.level,
      hp: this.battle.state ? this.battle.state.player.hp : this.progression.hp,
      maxHp: stats.maxHp,
      inBattle: this.screen === "battle",
      player: {
        x: Math.round(this.world.playerPos.x * 100) / 100,
        y: Math.round(this.world.playerPos.y * 100) / 100,
        z: Math.round(this.world.playerPos.z * 100) / 100
      },
      questsActive: activeQuests,
      trackedQuestId: this.progression.trackedQuestId,
      mounted: this.world.activeMountId !== null,
      mountId: this.world.activeMountId,
      unlockedCards: this.progression.unlockedCardIds.length,
      totalCards: SPELL_CARDS.length,
      petLevel: this.progression.pet.level,
      petSnacksTotal: totalSnacks,
      scalingBossActive: Boolean(this.world.scalingBoss),
      finalBossDefeated: this.progression.finalBossDefeated
    };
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
        petSnacksTotal: 4,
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL21haW4udHMiLCAiLi4vLi4vb3B0L3BpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybS50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L2F1ZGlvLnRzIiwgIi4uL3NyYy9kYXRhLnRzIiwgIi4uL3NyYy93b3JsZC50cyIsICIuLi9zcmMvc2hhZGVyV2FybXVwLnRzIiwgIi4uL3NyYy9lbGVtZW50YWxBdXJhLnRzIiwgIi4uL3NyYy9iYXR0bGUudHMiLCAiLi4vc3JjL3BldE1pbmlnYW1lcy50cyIsICIuLi9zcmMvdWkudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB7IGNyZWF0ZUF1ZGlvIH0gZnJvbSAnQHBpbGxvd2ZvcnQvd2ViLWtpdC9hdWRpbyc7XG5pbXBvcnQge1xuICBkZWxldGVTdGF0ZSxcbiAgbG9hZFN0YXRlLFxuICByZWdpc3RlckF1dG9TYXZlLFxuICBzYXZlU3RhdGUsXG4gIHNldFRvdWNoQ29udHJvbHMsXG59IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuaW1wb3J0IHtcbiAgTW91bnRJZCxcbiAgUGV0U25hY2tJZCxcbiAgUGxheWVyUHJvZ3Jlc3Npb24sXG4gIFJlYWxtSWQsXG4gIFNhdmVEYXRhLFxuICBTY2hvb2xJZCxcbiAgU2NyZWVuU3RhdGUsXG4gIFdpemFyZEN1c3RvbWl6YXRpb24sXG59IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHtcbiAgQ0FSRF9NQVAsXG4gIGNvbXB1dGVQbGF5ZXJTdGF0cyxcbiAgY29tcHV0ZVdvcmxkQ29tcGxldGlvbixcbiAgY3JlYXRlSW5pdGlhbFByb2dyZXNzaW9uLFxuICBERUZBVUxUX0NVU1RPTUlaQVRJT04sXG4gIEVORU1ZX1RFTVBMQVRFUyxcbiAgR0VBUl9NQVAsXG4gIE1PVU5UX01BUCxcbiAgUEVUX1NOQUNLX01BUCxcbiAgUVVFU1RfREVGUyxcbiAgUkVBTE1fQ09ORklHUyxcbiAgU0NIT09MX0lORk8sXG4gIFNQRUxMX0NBUkRTLFxufSBmcm9tICcuL2RhdGEnO1xuaW1wb3J0IHsgR2FtZVdvcmxkIH0gZnJvbSAnLi93b3JsZCc7XG5pbXBvcnQgeyBCYXR0bGVFbmdpbmUgfSBmcm9tICcuL2JhdHRsZSc7XG5pbXBvcnQgeyBHYW1lVUksIEdyaW1vaXJlVGFiIH0gZnJvbSAnLi91aSc7XG5pbXBvcnQgeyBNaW5pZ2FtZVJlc3VsdCB9IGZyb20gJy4vcGV0TWluaWdhbWVzJztcblxuY29uc3QgU0FWRV9LRVkgPSAnc3BlbGx3ZWF2ZXJfc2F2ZV92MSc7XG5cbmludGVyZmFjZSBOZWFyZXN0SW50ZXJhY3RhYmxlIHtcbiAgdHlwZTogJ3BvcnRhbCcgfCAnbnBjJyB8ICdlbmVteScgfCAnc2hhcmQnIHwgJ3NjYWxpbmdfYm9zcycgfCAnZmluYWxfYm9zcyc7XG4gIGlkOiBzdHJpbmc7XG4gIGxhYmVsOiBzdHJpbmc7XG4gIGRpc3Q6IG51bWJlcjtcbn1cblxuY2xhc3MgU3BlbGx3ZWF2ZXJHYW1lIHtcbiAgcHJpdmF0ZSBjYW52YXM6IEhUTUxDYW52YXNFbGVtZW50O1xuICBwcml2YXRlIHdvcmxkOiBHYW1lV29ybGQ7XG4gIHByaXZhdGUgdWk6IEdhbWVVSTtcbiAgcHJpdmF0ZSBiYXR0bGU6IEJhdHRsZUVuZ2luZTtcbiAgcHJpdmF0ZSBhdWRpbyA9IGNyZWF0ZUF1ZGlvKHsgYmdtVm9sdW1lOiAwLjQyLCBzZnhWb2x1bWU6IDAuNjUsIG11dGVTdG9yYWdlS2V5OiAnc3BlbGx3ZWF2ZXJfbXV0ZScgfSk7XG4gIHByaXZhdGUgdGltZXIgPSBuZXcgVEhSRUUuVGltZXIoKTtcblxuICBwcml2YXRlIHNjcmVlbjogU2NyZWVuU3RhdGUgPSAndGl0bGUnO1xuICBwcml2YXRlIHBhdXNlZCA9IGZhbHNlO1xuICBwcml2YXRlIGF1ZGlvVW5sb2NrZWQgPSBmYWxzZTtcbiAgcHJpdmF0ZSBjdXJyZW50QmdtOiAnZXhwbG9yZScgfCAnYmF0dGxlJyB8IG51bGwgPSBudWxsO1xuXG4gIHByaXZhdGUgY3VzdG9taXphdGlvbjogV2l6YXJkQ3VzdG9taXphdGlvbiA9IHsgLi4uREVGQVVMVF9DVVNUT01JWkFUSU9OIH07XG4gIHByaXZhdGUgcHJvZ3Jlc3Npb246IFBsYXllclByb2dyZXNzaW9uID0gY3JlYXRlSW5pdGlhbFByb2dyZXNzaW9uKERFRkFVTFRfQ1VTVE9NSVpBVElPTi5zY2hvb2wpO1xuICBwcml2YXRlIHNhdmVkRGF0YTogU2F2ZURhdGEgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBhY3RpdmVCYXR0bGVFbmVteUlkOiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwb3N0QmF0dGxlSW1tdW5pdHkgPSAwO1xuICBwcml2YXRlIHNjYWxpbmdCb3NzU3Bhd25UaW1lciA9IDM4O1xuXG4gIC8vIElucHV0IHN0YXRlXG4gIHByaXZhdGUga2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBwcml2YXRlIGRyYWdnaW5nT3JiaXQgPSBmYWxzZTtcbiAgcHJpdmF0ZSBsYXN0UG9pbnRlclggPSAwO1xuICBwcml2YXRlIGxhc3RQb2ludGVyWSA9IDA7XG4gIHByaXZhdGUgbmVhcmVzdEludGVyYWN0OiBOZWFyZXN0SW50ZXJhY3RhYmxlIHwgbnVsbCA9IG51bGw7XG5cbiAgY29uc3RydWN0b3IoKSB7XG4gICAgdGhpcy5jYW52YXMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnZ2FtZS1jYW52YXMnKSBhcyBIVE1MQ2FudmFzRWxlbWVudDtcbiAgICB0aGlzLndvcmxkID0gbmV3IEdhbWVXb3JsZCh0aGlzLmNhbnZhcyk7XG5cbiAgICB0aGlzLmJhdHRsZSA9IG5ldyBCYXR0bGVFbmdpbmUoe1xuICAgICAgb25QbGF5U2Z4OiAoa2V5KSA9PiB0aGlzLnBsYXlTZngoa2V5KSxcbiAgICAgIG9uQ2FzdFZmeDogKGNhc3RlciwgY2FyZCwgaGl0QW1vdW50LCBtaXNzZWQsIHRhcmdldEluZGV4ID0gMCwgaXNDcml0ID0gZmFsc2UpID0+IHtcbiAgICAgICAgY29uc3QgdGFyZ2V0Um9sZSA9XG4gICAgICAgICAgY2FyZC50eXBlID09PSAnYXR0YWNrJyB8fCBjYXJkLnR5cGUgPT09ICd0cmFwJ1xuICAgICAgICAgICAgPyBjYXN0ZXIgPT09ICdwbGF5ZXInXG4gICAgICAgICAgICAgID8gJ2VuZW15J1xuICAgICAgICAgICAgICA6ICdwbGF5ZXInXG4gICAgICAgICAgICA6IGNhc3RlcjtcblxuICAgICAgICB0aGlzLndvcmxkLnRyaWdnZXJTcGVsbFZmeChcbiAgICAgICAgICBjYXN0ZXIsXG4gICAgICAgICAgY2FyZCxcbiAgICAgICAgICBtaXNzZWQsXG4gICAgICAgICAgKCkgPT4ge1xuICAgICAgICAgICAgY29uc3QgcG9zID0gdGhpcy53b3JsZC5nZXRCYXR0bGVUYXJnZXRTY3JlZW5Qb3ModGFyZ2V0Um9sZSwgdGFyZ2V0SW5kZXgpO1xuICAgICAgICAgICAgaWYgKG1pc3NlZCkge1xuICAgICAgICAgICAgICB0aGlzLnVpLnNwYXduRmxvYXRpbmdOdW1iZXIocG9zLngsIHBvcy55LCAnRml6emxlIScsICcjY2JkNWUxJyk7XG4gICAgICAgICAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2F0dGFjaycpIHtcbiAgICAgICAgICAgICAgdGhpcy5wbGF5U2Z4KCdoaXRfaW1wYWN0Jyk7XG4gICAgICAgICAgICAgIGNvbnN0IHR4dCA9IGlzQ3JpdCA/IGAtJHtoaXRBbW91bnR9IENSSVQhYCA6IGAtJHtoaXRBbW91bnR9YDtcbiAgICAgICAgICAgICAgdGhpcy51aS5zcGF3bkZsb2F0aW5nTnVtYmVyKHBvcy54LCBwb3MueSwgdHh0LCBpc0NyaXQgPyAnI2Y0Y2M2YycgOiBTQ0hPT0xfSU5GT1tjYXJkLnNjaG9vbF0uY29sb3IpO1xuICAgICAgICAgICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICdoZWFsJykge1xuICAgICAgICAgICAgICB0aGlzLnVpLnNwYXduRmxvYXRpbmdOdW1iZXIocG9zLngsIHBvcy55LCBgKyR7aGl0QW1vdW50fSBIUGAsICcjNGFkZTgwJyk7XG4gICAgICAgICAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ3dhcmQnKSB7XG4gICAgICAgICAgICAgIHRoaXMudWkuc3Bhd25GbG9hdGluZ051bWJlcihwb3MueCwgcG9zLnksIGAtJHtoaXRBbW91bnR9JSBXYXJkYCwgJyM0Y2M5ZjAnKTtcbiAgICAgICAgICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAnYmxhZGUnKSB7XG4gICAgICAgICAgICAgIHRoaXMudWkuc3Bhd25GbG9hdGluZ051bWJlcihwb3MueCwgcG9zLnksIGArJHtoaXRBbW91bnR9JSBCbGFkZWAsICcjZmJiZjI0Jyk7XG4gICAgICAgICAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ3RyYXAnKSB7XG4gICAgICAgICAgICAgIHRoaXMudWkuc3Bhd25GbG9hdGluZ051bWJlcihwb3MueCwgcG9zLnksIGArJHtoaXRBbW91bnR9JSBUcmFwYCwgJyNjMDg0ZmMnKTtcbiAgICAgICAgICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAndXRpbGl0eScpIHtcbiAgICAgICAgICAgICAgdGhpcy51aS5zcGF3bkZsb2F0aW5nTnVtYmVyKHBvcy54LCBwb3MueSwgY2FyZC5uYW1lLCAnI2Y0Y2M2YycpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH0sXG4gICAgICAgICAgdGFyZ2V0SW5kZXhcbiAgICAgICAgKTtcbiAgICAgIH0sXG4gICAgICBvblN0YXRlQ2hhbmdlOiAoKSA9PiB0aGlzLnN5bmNCYXR0bGVVSSgpLFxuICAgICAgb25CYXR0bGVGaW5pc2hlZDogKHZpY3RvcnksIHN1bW1hcnlMaW5lcykgPT4gdGhpcy5oYW5kbGVCYXR0bGVGaW5pc2hlZCh2aWN0b3J5LCBzdW1tYXJ5TGluZXMpLFxuICAgIH0pO1xuXG4gICAgdGhpcy51aSA9IG5ldyBHYW1lVUkodGhpcy5jdXN0b21pemF0aW9uLCB7XG4gICAgICBvbkN1c3RvbWl6ZUNoYW5nZTogKGN1c3RvbSkgPT4ge1xuICAgICAgICBjb25zdCBzY2hvb2xDaGFuZ2VkID0gY3VzdG9tLnNjaG9vbCAhPT0gdGhpcy5jdXN0b21pemF0aW9uLnNjaG9vbDtcbiAgICAgICAgdGhpcy5jdXN0b21pemF0aW9uID0gY3VzdG9tO1xuICAgICAgICB0aGlzLndvcmxkLmFwcGx5V2l6YXJkQ3VzdG9taXphdGlvbihjdXN0b20sIHVuZGVmaW5lZCwgc2Nob29sQ2hhbmdlZCk7XG4gICAgICAgIHRoaXMucGxheVNmeCgndWlfY2xpY2snKTtcbiAgICAgIH0sXG4gICAgICBvblN0YXJ0TmV3R2FtZTogKGN1c3RvbSkgPT4gdGhpcy5zdGFydE5ld0dhbWUoY3VzdG9tKSxcbiAgICAgIG9uQ29udGludWVTYXZlOiAoKSA9PiB0aGlzLmNvbnRpbnVlU2F2ZWRHYW1lKCksXG4gICAgICBvblBsYXlDYXJkOiAoaWR4KSA9PiB0aGlzLmJhdHRsZS5wbGF5UGxheWVyQ2FyZChpZHgsIHRoaXMucHJvZ3Jlc3Npb24pLFxuICAgICAgb25TZWxlY3RCYXR0bGVUYXJnZXQ6IChlbmVteUlkeCkgPT4gdGhpcy5iYXR0bGUuc2VsZWN0VGFyZ2V0KGVuZW15SWR4KSxcbiAgICAgIG9uUGFzc1R1cm46ICgpID0+IHRoaXMuYmF0dGxlLnBhc3NUdXJuKHRoaXMucHJvZ3Jlc3Npb24pLFxuICAgICAgb25SZXRyZWF0QmF0dGxlOiAoKSA9PiB0aGlzLnJldHJlYXRGcm9tQmF0dGxlKCksXG4gICAgICBvbkVxdWlwR2VhcjogKGdlYXJJZCkgPT4gdGhpcy5lcXVpcEdlYXIoZ2VhcklkKSxcbiAgICAgIG9uQ3JhZnRHZWFyOiAoZ2VhcklkKSA9PiB0aGlzLmNyYWZ0R2VhcihnZWFySWQpLFxuICAgICAgb25Ub2dnbGVEZWNrQ2FyZDogKGNhcmRJZCkgPT4gdGhpcy50b2dnbGVEZWNrQ2FyZChjYXJkSWQpLFxuICAgICAgb25BY2NlcHRRdWVzdDogKHFJZCkgPT4gdGhpcy5hY2NlcHRRdWVzdChxSWQpLFxuICAgICAgb25UdXJuSW5RdWVzdDogKHFJZCkgPT4gdGhpcy50dXJuSW5RdWVzdChxSWQpLFxuICAgICAgb25UcmFja1F1ZXN0OiAocUlkKSA9PiB0aGlzLnRyYWNrUXVlc3QocUlkKSxcbiAgICAgIG9uVG9nZ2xlTW91bnQ6ICgpID0+IHRoaXMudG9nZ2xlTW91bnQoKSxcbiAgICAgIG9uU2VsZWN0TW91bnQ6IChtb3VudElkKSA9PiB0aGlzLnNlbGVjdE1vdW50KG1vdW50SWQpLFxuICAgICAgb25VbmxvY2tNb3VudDogKG1vdW50SWQpID0+IHRoaXMudW5sb2NrTW91bnQobW91bnRJZCksXG4gICAgICBvbkJ1eVBldFNuYWNrOiAoc25hY2tJZCkgPT4gdGhpcy5idXlQZXRTbmFjayhzbmFja0lkKSxcbiAgICAgIG9uRmVlZFBldFNuYWNrOiAoc25hY2tJZCwgcmVzdWx0KSA9PiB0aGlzLmZlZWRQZXRTbmFjayhzbmFja0lkLCByZXN1bHQpLFxuICAgICAgb25PcGVuUGV0UGF2aWxpb246ICgpID0+IHRoaXMub3BlblBldFBhdmlsaW9uKCksXG4gICAgICBvblBsYXlTZng6IChrZXkpID0+IHRoaXMucGxheVNmeChrZXkpLFxuICAgICAgb25Ub2dnbGVNdXRlOiAoKSA9PiB7XG4gICAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgICAgY29uc3QgbXV0ZWQgPSB0aGlzLmF1ZGlvLnRvZ2dsZU11dGUoKTtcbiAgICAgICAgdGhpcy51aS5zZXRNdXRlTGFiZWwobXV0ZWQpO1xuICAgICAgfSxcbiAgICAgIG9uSW50ZXJhY3RDbGljazogKCkgPT4gdGhpcy50cmlnZ2VySW50ZXJhY3QoKSxcbiAgICAgIG9uTW9kYWxUb2dnbGU6IChvcGVuLCB0YWIpID0+IHtcbiAgICAgICAgaWYgKG9wZW4gJiYgdGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJykge1xuICAgICAgICAgIHRoaXMudWkub3BlbkdyaW1vaXJlTW9kYWwodGhpcy5wcm9ncmVzc2lvbiwgdGFiLCB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQsIHRoaXMud29ybGQuY3VycmVudFJlYWxtKTtcbiAgICAgICAgICBzZXRUb3VjaENvbnRyb2xzKG51bGwpO1xuICAgICAgICB9IGVsc2UgaWYgKCFvcGVuICYmIHRoaXMuc2NyZWVuID09PSAncGxheWluZycpIHtcbiAgICAgICAgICB0aGlzLmVuYWJsZUV4cGxvcmVUb3VjaENvbnRyb2xzKCk7XG4gICAgICAgIH1cbiAgICAgIH0sXG4gICAgICBvbkNoYW5nZVNjaG9vbDogKHNjaG9vbCkgPT4gdGhpcy5jaGFuZ2VBY3RpdmVTY2hvb2woc2Nob29sKSxcbiAgICB9KTtcblxuICAgIHRoaXMuYmluZEV2ZW50cygpO1xuICAgIHRoaXMucmVnaXN0ZXJXaW5kb3dIYW5kbGUoKTtcbiAgICB0aGlzLmJvb3QoKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgYm9vdCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgUHJvbWlzZS5hbGwoW1xuICAgICAgICB0aGlzLndvcmxkLmxvYWRBc3NldHMoKSxcbiAgICAgICAgdGhpcy5hdWRpby5sb2FkKHtcbiAgICAgICAgICBiZ21fZXhwbG9yZTogJ2Fzc2V0cy9hdWRpby9iZ21fZXhwbG9yZS5tcDMnLFxuICAgICAgICAgIGJnbV9iYXR0bGU6ICdhc3NldHMvYXVkaW8vYmdtX2JhdHRsZS5tcDMnLFxuICAgICAgICAgIHVpX2NsaWNrOiAnYXNzZXRzL2F1ZGlvL3VpX2NsaWNrLndhdicsXG4gICAgICAgICAganVtcDogJ2Fzc2V0cy9hdWRpby9qdW1wLndhdicsXG4gICAgICAgICAgY2FyZF9kcmF3OiAnYXNzZXRzL2F1ZGlvL2NhcmRfZHJhdy53YXYnLFxuICAgICAgICAgIGNhcmRfcGxheTogJ2Fzc2V0cy9hdWRpby9jYXJkX3BsYXkud2F2JyxcbiAgICAgICAgICBzcGVsbF9lbWJlcjogJ2Fzc2V0cy9hdWRpby9zcGVsbF9lbWJlci53YXYnLFxuICAgICAgICAgIHNwZWxsX2Zyb3N0OiAnYXNzZXRzL2F1ZGlvL3NwZWxsX2Zyb3N0LndhdicsXG4gICAgICAgICAgc3BlbGxfdGVtcGVzdDogJ2Fzc2V0cy9hdWRpby9zcGVsbF90ZW1wZXN0LndhdicsXG4gICAgICAgICAgc3BlbGxfdmVyZGFudDogJ2Fzc2V0cy9hdWRpby9zcGVsbF92ZXJkYW50LndhdicsXG4gICAgICAgICAgc2hpZWxkX3dhcmQ6ICdhc3NldHMvYXVkaW8vc2hpZWxkX3dhcmQud2F2JyxcbiAgICAgICAgICBoaXRfaW1wYWN0OiAnYXNzZXRzL2F1ZGlvL2hpdF9pbXBhY3Qud2F2JyxcbiAgICAgICAgICBwb3J0YWw6ICdhc3NldHMvYXVkaW8vcG9ydGFsLndhdicsXG4gICAgICAgICAgc2hhcmRfcGlja3VwOiAnYXNzZXRzL2F1ZGlvL3NoYXJkX3BpY2t1cC53YXYnLFxuICAgICAgICAgIGxldmVsX3VwOiAnYXNzZXRzL2F1ZGlvL2xldmVsX3VwLndhdicsXG4gICAgICAgICAgcXVlc3RfY29tcGxldGU6ICdhc3NldHMvYXVkaW8vcXVlc3RfY29tcGxldGUud2F2JyxcbiAgICAgICAgfSksXG4gICAgICAgIGRvY3VtZW50LmZvbnRzPy5yZWFkeSA/PyBQcm9taXNlLnJlc29sdmUoKSxcbiAgICAgIF0pO1xuXG4gICAgICBjb25zdCByYXdTYXZlID0gYXdhaXQgbG9hZFN0YXRlPFNhdmVEYXRhIHwgbnVsbD4oU0FWRV9LRVksIG51bGwpO1xuICAgICAgaWYgKHJhd1NhdmUgJiYgcmF3U2F2ZS5zY2hlbWFWZXJzaW9uID09PSAxICYmIHJhd1NhdmUuY3VzdG9taXphdGlvbiAmJiByYXdTYXZlLnByb2dyZXNzaW9uKSB7XG4gICAgICAgIHRoaXMuc2F2ZWREYXRhID0gcmF3U2F2ZTtcbiAgICAgIH1cblxuICAgICAgdGhpcy53b3JsZC5hcHBseVdpemFyZEN1c3RvbWl6YXRpb24odGhpcy5jdXN0b21pemF0aW9uKTtcbiAgICAgIHRoaXMudWkuc2V0TXV0ZUxhYmVsKHRoaXMuYXVkaW8uaXNNdXRlZCgpKTtcbiAgICAgIHRoaXMudWkuc2V0UmVhZHkoQm9vbGVhbih0aGlzLnNhdmVkRGF0YSkpO1xuXG4gICAgICByZWdpc3RlckF1dG9TYXZlKCgpID0+IHtcbiAgICAgICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycgfHwgdGhpcy5zY3JlZW4gPT09ICdiYXR0bGUnKSB7XG4gICAgICAgICAgcmV0dXJuIHsgW1NBVkVfS0VZXTogdGhpcy5idWlsZFNhdmVTbmFwc2hvdCgpIH07XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICAgIH0sIHsgaW50ZXJ2YWxNczogMTIwMDAgfSk7XG5cbiAgICAgIHRoaXMudGltZXIucmVzZXQoKTtcbiAgICAgIHJlcXVlc3RBbmltYXRpb25GcmFtZSgodCkgPT4gdGhpcy5sb29wKHQpKTtcbiAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgIGNvbnNvbGUuZXJyb3IoJ0Jvb3QgZXJyb3I6JywgZXJyKTtcbiAgICAgIGNvbnN0IHN0YXR1cyA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdsb2FkaW5nLXN0YXR1cycpO1xuICAgICAgaWYgKHN0YXR1cykgc3RhdHVzLnRleHRDb250ZW50ID0gJ0ZhaWxlZCB0byBsb2FkIHJlYWxtIGFzc2V0cy4gUGxlYXNlIHJlbG9hZC4nO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgYmluZEV2ZW50cygpOiB2b2lkIHtcbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigncmVzaXplJywgKCkgPT4gdGhpcy53b3JsZC5yZXNpemUoKSk7XG5cbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCd3ZWJnbGNvbnRleHRsb3N0JywgKGUpID0+IHtcbiAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgIHRoaXMucGF1c2VkID0gdHJ1ZTtcbiAgICB9KTtcblxuICAgIGRvY3VtZW50LmFkZEV2ZW50TGlzdGVuZXIoJ3Zpc2liaWxpdHljaGFuZ2UnLCAoKSA9PiB7XG4gICAgICBpZiAoZG9jdW1lbnQuaGlkZGVuKSB7XG4gICAgICAgIHRoaXMucGF1c2VkID0gdHJ1ZTtcbiAgICAgICAgdGhpcy5hdWRpby5jb250ZXh0Py5zdXNwZW5kPy4oKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0aGlzLnBhdXNlZCA9IGZhbHNlO1xuICAgICAgICB0aGlzLnRpbWVyLnJlc2V0KCk7XG4gICAgICAgIGlmICh0aGlzLmF1ZGlvVW5sb2NrZWQgJiYgIXRoaXMuYXVkaW8uaXNNdXRlZCgpKSB7XG4gICAgICAgICAgdGhpcy5hdWRpby5jb250ZXh0Py5yZXN1bWU/LigpLmNhdGNoKCgpID0+IHt9KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0pO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCAoZSkgPT4ge1xuICAgICAgaWYgKGRvY3VtZW50LmFjdGl2ZUVsZW1lbnQ/LnRhZ05hbWUgPT09ICdJTlBVVCcpIHJldHVybjtcbiAgICAgIHRoaXMua2V5cy5hZGQoZS5jb2RlKTtcblxuICAgICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMudWkubW9kYWxPcGVuKSB7XG4gICAgICAgIGlmIChlLmNvZGUgPT09ICdTcGFjZScgJiYgdGhpcy53b3JsZC5pc0dyb3VuZGVkKSB7XG4gICAgICAgICAgY29uc3QgYm9vc3QgPSB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgPyBNT1VOVF9NQVBbdGhpcy53b3JsZC5hY3RpdmVNb3VudElkXS5qdW1wQm9vc3QgOiAwO1xuICAgICAgICAgIHRoaXMud29ybGQucGxheWVyVmVsWSA9IDcuOCArIGJvb3N0O1xuICAgICAgICAgIHRoaXMud29ybGQuaXNHcm91bmRlZCA9IGZhbHNlO1xuICAgICAgICAgIHRoaXMucGxheVNmeCgnanVtcCcpO1xuICAgICAgICB9IGVsc2UgaWYgKGUuY29kZSA9PT0gJ0tleUUnKSB7XG4gICAgICAgICAgdGhpcy50cmlnZ2VySW50ZXJhY3QoKTtcbiAgICAgICAgfSBlbHNlIGlmIChlLmNvZGUgPT09ICdLZXlNJykge1xuICAgICAgICAgIHRoaXMudG9nZ2xlTW91bnQoKTtcbiAgICAgICAgfSBlbHNlIGlmIChlLmNvZGUgPT09ICdLZXlKJykge1xuICAgICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgICB0aGlzLm9wZW5Hcmltb2lyZSgncXVlc3RzJyk7XG4gICAgICAgIH0gZWxzZSBpZiAoZS5jb2RlID09PSAnVGFiJykge1xuICAgICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgICB0aGlzLm9wZW5Hcmltb2lyZSgnZ2VhcicpO1xuICAgICAgICB9XG4gICAgICB9IGVsc2UgaWYgKHRoaXMudWkubW9kYWxPcGVuICYmIChlLmNvZGUgPT09ICdFc2NhcGUnIHx8IGUuY29kZSA9PT0gJ1RhYicpKSB7XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgdGhpcy51aS5jbG9zZU1vZGFsKCk7XG4gICAgICB9XG4gICAgfSk7XG5cbiAgICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcigna2V5dXAnLCAoZSkgPT4ge1xuICAgICAgdGhpcy5rZXlzLmRlbGV0ZShlLmNvZGUpO1xuICAgIH0pO1xuXG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCAoZSkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMudWkubW9kYWxPcGVuKSB7XG4gICAgICAgIHRoaXMuZHJhZ2dpbmdPcmJpdCA9IHRydWU7XG4gICAgICAgIHRoaXMubGFzdFBvaW50ZXJYID0gZS5jbGllbnRYO1xuICAgICAgICB0aGlzLmxhc3RQb2ludGVyWSA9IGUuY2xpZW50WTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIChlKSA9PiB7XG4gICAgICBpZiAoIXRoaXMuZHJhZ2dpbmdPcmJpdCB8fCB0aGlzLnNjcmVlbiAhPT0gJ3BsYXlpbmcnKSByZXR1cm47XG4gICAgICBjb25zdCBkeCA9IGUuY2xpZW50WCAtIHRoaXMubGFzdFBvaW50ZXJYO1xuICAgICAgY29uc3QgZHkgPSBlLmNsaWVudFkgLSB0aGlzLmxhc3RQb2ludGVyWTtcbiAgICAgIHRoaXMubGFzdFBvaW50ZXJYID0gZS5jbGllbnRYO1xuICAgICAgdGhpcy5sYXN0UG9pbnRlclkgPSBlLmNsaWVudFk7XG4gICAgICB0aGlzLndvcmxkLmNhbVlhdyAtPSBkeCAqIDAuMDA2NTtcbiAgICAgIHRoaXMud29ybGQuY2FtUGl0Y2ggPSBNYXRoLm1heCgwLjE0LCBNYXRoLm1pbigwLjgyLCB0aGlzLndvcmxkLmNhbVBpdGNoICsgZHkgKiAwLjAwNSkpO1xuICAgIH0pO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsICgpID0+IHtcbiAgICAgIHRoaXMuZHJhZ2dpbmdPcmJpdCA9IGZhbHNlO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSB1bmxvY2tBdWRpbygpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5hdWRpb1VubG9ja2VkKSByZXR1cm47XG4gICAgdGhpcy5hdWRpb1VubG9ja2VkID0gdHJ1ZTtcbiAgICB0aGlzLmF1ZGlvLnVubG9jaygpO1xuICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ2JhdHRsZScpIHRoaXMuc3dpdGNoQmdtKCdiYXR0bGUnKTtcbiAgICBlbHNlIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnKSB0aGlzLnN3aXRjaEJnbSgnZXhwbG9yZScpO1xuICB9XG5cbiAgcHJpdmF0ZSBzd2l0Y2hCZ20obW9kZTogJ2V4cGxvcmUnIHwgJ2JhdHRsZScpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMuYXVkaW9VbmxvY2tlZCB8fCB0aGlzLmN1cnJlbnRCZ20gPT09IG1vZGUpIHJldHVybjtcbiAgICB0aGlzLmN1cnJlbnRCZ20gPSBtb2RlO1xuICAgIHRoaXMuYXVkaW8ucGxheUJnbShtb2RlID09PSAnYmF0dGxlJyA/ICdiZ21fYmF0dGxlJyA6ICdiZ21fZXhwbG9yZScsIHsgbG9vcDogdHJ1ZSwgZmFkZU1zOiAzNTAgfSk7XG4gIH1cblxuICBwcml2YXRlIHBsYXlTZngoa2V5OiBzdHJpbmcpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMuYXVkaW9VbmxvY2tlZCkgcmV0dXJuO1xuICAgIHRoaXMuYXVkaW8ucGxheVNmeChrZXkpO1xuICB9XG5cbiAgcHJpdmF0ZSBlbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpOiB2b2lkIHtcbiAgICBzZXRUb3VjaENvbnRyb2xzKHtcbiAgICAgIGRwYWQ6ICd3YXNkJyxcbiAgICAgIGE6IHsgbGFiZWw6ICdKdW1wJywga2V5OiAnU3BhY2UnIH0sXG4gICAgICBiOiB7IGxhYmVsOiAnQWN0Jywga2V5OiAnS2V5RScgfSxcbiAgICAgIHg6IHsgbGFiZWw6ICdNb3VudCcsIGtleTogJ0tleU0nIH0sXG4gICAgICBsb29rOiAoZHgsIGR5KSA9PiB7XG4gICAgICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnICYmICF0aGlzLnVpLm1vZGFsT3Blbikge1xuICAgICAgICAgIHRoaXMud29ybGQuY2FtWWF3IC09IGR4ICogMC4wMDg7XG4gICAgICAgICAgdGhpcy53b3JsZC5jYW1QaXRjaCA9IE1hdGgubWF4KDAuMTQsIE1hdGgubWluKDAuODIsIHRoaXMud29ybGQuY2FtUGl0Y2ggKyBkeSAqIDAuMDA2KSk7XG4gICAgICAgIH1cbiAgICAgIH0sXG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5Hcmltb2lyZSh0YWI6IEdyaW1vaXJlVGFiKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycpIHJldHVybjtcbiAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCB0YWIsIHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCwgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0pO1xuICAgIHNldFRvdWNoQ29udHJvbHMobnVsbCk7XG4gIH1cblxuICBwcml2YXRlIG9wZW5QZXRQYXZpbGlvbigpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5zY3JlZW4gIT09ICdwbGF5aW5nJykgcmV0dXJuO1xuICAgIHRoaXMucGxheVNmeCgndWlfY2xpY2snKTtcbiAgICB0aGlzLnVpLm9wZW5QZXRQYXZpbGlvbih0aGlzLnByb2dyZXNzaW9uLCAnaHViJyk7XG4gICAgc2V0VG91Y2hDb250cm9scyhudWxsKTtcbiAgfVxuXG4gIHByaXZhdGUgYnV5UGV0U25hY2soc25hY2tJZDogUGV0U25hY2tJZCk6IHZvaWQge1xuICAgIGNvbnN0IGRlZiA9IFBFVF9TTkFDS19NQVBbc25hY2tJZF07XG4gICAgaWYgKCFkZWYgfHwgdGhpcy5wcm9ncmVzc2lvbi5nb2xkIDwgZGVmLmNvc3RHb2xkKSByZXR1cm47XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5nb2xkIC09IGRlZi5jb3N0R29sZDtcbiAgICB0aGlzLnByb2dyZXNzaW9uLnBldFNuYWNrc1tzbmFja0lkXSA9ICh0aGlzLnByb2dyZXNzaW9uLnBldFNuYWNrc1tzbmFja0lkXSB8fCAwKSArIDE7XG4gICAgdGhpcy5wbGF5U2Z4KCdzaGFyZF9waWNrdXAnKTtcbiAgICB0aGlzLnVpLnNob3dUb2FzdChgUHVyY2hhc2VkICR7ZGVmLm5hbWV9IWApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnVpLm9wZW5QZXRQYXZpbGlvbih0aGlzLnByb2dyZXNzaW9uLCAnc2hvcCcpO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIGZlZWRQZXRTbmFjayhzbmFja0lkOiBQZXRTbmFja0lkLCByZXN1bHQ/OiBNaW5pZ2FtZVJlc3VsdCk6IHZvaWQge1xuICAgIGNvbnN0IGRlZiA9IFBFVF9TTkFDS19NQVBbc25hY2tJZF07XG4gICAgY29uc3QgcXR5ID0gdGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3Nbc25hY2tJZF0gfHwgMDtcbiAgICBpZiAoIWRlZiB8fCBxdHkgPD0gMCkgcmV0dXJuO1xuXG4gICAgdGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3Nbc25hY2tJZF0gPSBxdHkgLSAxO1xuICAgIGNvbnN0IG11bHQgPSByZXN1bHQgPyByZXN1bHQubXVsdGlwbGllciA6IDEuMDtcbiAgICBjb25zdCB4cEdhaW4gPSBNYXRoLnJvdW5kKGRlZi54cEJvbnVzICogbXVsdCk7XG4gICAgY29uc3QgYm9udXNGb2N1cyA9IHJlc3VsdCAmJiAocmVzdWx0LnJhbmsgPT09ICdHb2xkJyB8fCByZXN1bHQucmFuayA9PT0gJ1NpbHZlcicpID8gKHJlc3VsdC5yYW5rID09PSAnR29sZCcgPyAyIDogMSkgOiAwO1xuXG4gICAgY29uc3Qgc3RhdHMgPSB0aGlzLnByb2dyZXNzaW9uLnBldC5zdGF0cztcbiAgICBzdGF0cy5wb3dlciArPSBkZWYucG93ZXJHYWluICsgKHJlc3VsdD8uc3RhdEZvY3VzID09PSAncG93ZXInID8gYm9udXNGb2N1cyA6IDApO1xuICAgIHN0YXRzLmd1YXJkICs9IGRlZi5ndWFyZEdhaW4gKyAocmVzdWx0Py5zdGF0Rm9jdXMgPT09ICdndWFyZCcgPyBib251c0ZvY3VzIDogMCk7XG4gICAgc3RhdHMuY3JpdCArPSBkZWYuY3JpdEdhaW4gKyAocmVzdWx0Py5zdGF0Rm9jdXMgPT09ICdjcml0JyA/IGJvbnVzRm9jdXMgOiAwKTtcbiAgICBzdGF0cy5waXAgKz0gZGVmLnBpcEdhaW4gKyAocmVzdWx0Py5zdGF0Rm9jdXMgPT09ICdwaXAnID8gYm9udXNGb2N1cyA6IDApO1xuXG4gICAgdGhpcy5wcm9ncmVzc2lvbi5wZXQueHAgKz0geHBHYWluO1xuICAgIGxldCBwZXRMZXZlbGVkID0gZmFsc2U7XG4gICAgd2hpbGUgKHRoaXMucHJvZ3Jlc3Npb24ucGV0LnhwID49IHRoaXMucHJvZ3Jlc3Npb24ucGV0LnhwVG9OZXh0KSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnBldC54cCAtPSB0aGlzLnByb2dyZXNzaW9uLnBldC54cFRvTmV4dDtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24ucGV0LmxldmVsICs9IDE7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnBldC54cFRvTmV4dCA9IE1hdGgucm91bmQodGhpcy5wcm9ncmVzc2lvbi5wZXQueHBUb05leHQgKiAxLjQ1KTtcbiAgICAgIHBldExldmVsZWQgPSB0cnVlO1xuICAgIH1cblxuICAgIGNvbnN0IHVwZGF0ZWQgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5ocCA9IE1hdGgubWluKHVwZGF0ZWQubWF4SHAsIHRoaXMucHJvZ3Jlc3Npb24uaHAgKyAxNSk7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5zY29yZSArPSB4cEdhaW4gKiA2O1xuXG4gICAgdGhpcy5wbGF5U2Z4KHBldExldmVsZWQgPyAnbGV2ZWxfdXAnIDogJ3F1ZXN0X2NvbXBsZXRlJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoXG4gICAgICBwZXRMZXZlbGVkXG4gICAgICAgID8gYFx1MjYwNSAke3RoaXMucHJvZ3Jlc3Npb24ucGV0Lm5hbWV9IHJlYWNoZWQgTHYuICR7dGhpcy5wcm9ncmVzc2lvbi5wZXQubGV2ZWx9ICgrJHt4cEdhaW59IFhQICYgcGVybWFuZW50IHN0YXRzKSFgXG4gICAgICAgIDogYCR7dGhpcy5wcm9ncmVzc2lvbi5wZXQubmFtZX0gbG92ZWQgdGhlICR7ZGVmLm5hbWV9ISAoKyR7eHBHYWlufSBQZXQgWFAgJiBzdGF0cyEpYCxcbiAgICAgIDM0MDBcbiAgICApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnNhdmVQcm9ncmVzcygpO1xuICB9XG5cbiAgcHJpdmF0ZSByZWZyZXNoRXhwbG9yZUh1ZCgpOiB2b2lkIHtcbiAgICB0aGlzLnVpLnVwZGF0ZUV4cGxvcmVIdWQoXG4gICAgICB0aGlzLmN1c3RvbWl6YXRpb24sXG4gICAgICB0aGlzLnByb2dyZXNzaW9uLFxuICAgICAgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0sXG4gICAgICB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWRcbiAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSBzdGFydE5ld0dhbWUoY3VzdG9tOiBXaXphcmRDdXN0b21pemF0aW9uKTogdm9pZCB7XG4gICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgIHRoaXMuY3VzdG9taXphdGlvbiA9IHsgLi4uY3VzdG9tIH07XG4gICAgdGhpcy5wcm9ncmVzc2lvbiA9IGNyZWF0ZUluaXRpYWxQcm9ncmVzc2lvbihjdXN0b20uc2Nob29sKTtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyh0aGlzLnByb2dyZXNzaW9uKTtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmhwID0gc3RhdHMubWF4SHA7XG4gICAgdGhpcy5zY2FsaW5nQm9zc1NwYXduVGltZXIgPSAzNDtcblxuICAgIGRlbGV0ZVN0YXRlKFNBVkVfS0VZKS5jYXRjaCgoKSA9PiB7fSk7XG4gICAgdGhpcy53b3JsZC5zZXRNb3VudFZpc3VhbChudWxsLCB0cnVlKTtcbiAgICB0aGlzLndvcmxkLmFwcGx5V2l6YXJkQ3VzdG9taXphdGlvbih0aGlzLmN1c3RvbWl6YXRpb24sIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWQucm9iZSk7XG4gICAgdGhpcy53b3JsZC5sb2FkUmVhbG0oJ3N1bmxpdF9jb3VydHlhcmQnLCB0aGlzLnByb2dyZXNzaW9uLmNvbGxlY3RlZFNoYXJkcyk7XG5cbiAgICB0aGlzLnNjcmVlbiA9ICdwbGF5aW5nJztcbiAgICB0aGlzLnVpLnNldFNjcmVlbigncGxheWluZycpO1xuICAgIHRoaXMudWkuc2V0U2NhbGluZ0Jvc3NCYW5uZXIobnVsbCk7XG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMudWkudXBkYXRlTG93SGVhbHRoUHVsc2UodGhpcy5wcm9ncmVzc2lvbi5ocCwgc3RhdHMubWF4SHAsIHRydWUpO1xuICAgIHRoaXMuZW5hYmxlRXhwbG9yZVRvdWNoQ29udHJvbHMoKTtcbiAgICB0aGlzLnN3aXRjaEJnbSgnZXhwbG9yZScpO1xuICAgIHRoaXMucGxheVNmeCgncG9ydGFsJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoYFdlbGNvbWUgdG8gQWV0aGVyIEFjYWRlbXksICR7Y3VzdG9tLm5hbWV9IWApO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIGNvbnRpbnVlU2F2ZWRHYW1lKCk6IHZvaWQge1xuICAgIGlmICghdGhpcy5zYXZlZERhdGEpIHJldHVybjtcbiAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgdGhpcy5jdXN0b21pemF0aW9uID0geyAuLi5ERUZBVUxUX0NVU1RPTUlaQVRJT04sIC4uLnRoaXMuc2F2ZWREYXRhLmN1c3RvbWl6YXRpb24gfTtcbiAgICBjb25zdCBkZWZhdWx0cyA9IGNyZWF0ZUluaXRpYWxQcm9ncmVzc2lvbih0aGlzLmN1c3RvbWl6YXRpb24uc2Nob29sKTtcbiAgICBjb25zdCBzYXZlZFByb2cgPSB0aGlzLnNhdmVkRGF0YS5wcm9ncmVzc2lvbjtcblxuICAgIGNvbnN0IG1lcmdlZFF1ZXN0cyA9IHsgLi4uZGVmYXVsdHMucXVlc3RzLCAuLi4oc2F2ZWRQcm9nLnF1ZXN0cyB8fCB7fSkgfTtcbiAgICBjb25zdCBvd25lZE1vdW50SWRzOiBNb3VudElkW10gPVxuICAgICAgQXJyYXkuaXNBcnJheShzYXZlZFByb2cub3duZWRNb3VudElkcykgJiYgc2F2ZWRQcm9nLm93bmVkTW91bnRJZHMubGVuZ3RoID4gMFxuICAgICAgICA/IHNhdmVkUHJvZy5vd25lZE1vdW50SWRzXG4gICAgICAgIDogWydmbHlpbmdfY2FycGV0J107XG4gICAgY29uc3Qgc2VsZWN0ZWRNb3VudElkOiBNb3VudElkID1cbiAgICAgIHNhdmVkUHJvZy5zZWxlY3RlZE1vdW50SWQgJiYgb3duZWRNb3VudElkcy5pbmNsdWRlcyhzYXZlZFByb2cuc2VsZWN0ZWRNb3VudElkKVxuICAgICAgICA/IHNhdmVkUHJvZy5zZWxlY3RlZE1vdW50SWRcbiAgICAgICAgOiBvd25lZE1vdW50SWRzWzBdO1xuXG4gICAgY29uc3QgbWVyZ2VkUGV0ID0ge1xuICAgICAgLi4uZGVmYXVsdHMucGV0LFxuICAgICAgLi4uKHNhdmVkUHJvZy5wZXQgfHwge30pLFxuICAgICAgc3RhdHM6IHtcbiAgICAgICAgLi4uZGVmYXVsdHMucGV0LnN0YXRzLFxuICAgICAgICAuLi4oc2F2ZWRQcm9nLnBldD8uc3RhdHMgfHwge30pLFxuICAgICAgfSxcbiAgICB9O1xuICAgIGNvbnN0IG1lcmdlZFNuYWNrcyA9IHtcbiAgICAgIC4uLmRlZmF1bHRzLnBldFNuYWNrcyxcbiAgICAgIC4uLihzYXZlZFByb2cucGV0U25hY2tzIHx8IHt9KSxcbiAgICB9O1xuXG4gICAgLy8gRW5zdXJlIGFsbCBsZXZlbC1sb2NrZWQgY2FyZHMgdXAgdG8gY3VycmVudCBsZXZlbCBhcmUgdW5sb2NrZWRcbiAgICBjb25zdCB1bmxvY2tlZFNldCA9IG5ldyBTZXQ8c3RyaW5nPihzYXZlZFByb2cudW5sb2NrZWRDYXJkSWRzIHx8IGRlZmF1bHRzLnVubG9ja2VkQ2FyZElkcyk7XG4gICAgY29uc3QgY3VycmVudEx2ID0gc2F2ZWRQcm9nLmxldmVsIHx8IDE7XG4gICAgZm9yIChjb25zdCBjIG9mIFNQRUxMX0NBUkRTKSB7XG4gICAgICBpZiAoIWMudW5sb2NrU291cmNlICYmIGMudW5sb2NrTGV2ZWwgPD0gY3VycmVudEx2KSB7XG4gICAgICAgIHVubG9ja2VkU2V0LmFkZChjLmlkKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICB0aGlzLnByb2dyZXNzaW9uID0ge1xuICAgICAgLi4uZGVmYXVsdHMsXG4gICAgICAuLi5zYXZlZFByb2csXG4gICAgICBwZXQ6IG1lcmdlZFBldCxcbiAgICAgIHBldFNuYWNrczogbWVyZ2VkU25hY2tzLFxuICAgICAgdW5sb2NrZWRDYXJkSWRzOiBBcnJheS5mcm9tKHVubG9ja2VkU2V0KSxcbiAgICAgIHF1ZXN0czogbWVyZ2VkUXVlc3RzLFxuICAgICAgdHJhY2tlZFF1ZXN0SWQ6IHNhdmVkUHJvZy50cmFja2VkUXVlc3RJZCA/PyBkZWZhdWx0cy50cmFja2VkUXVlc3RJZCxcbiAgICAgIG93bmVkTW91bnRJZHMsXG4gICAgICBzZWxlY3RlZE1vdW50SWQsXG4gICAgICBzY2FsaW5nQm9zc2VzRGVmZWF0ZWQ6IHNhdmVkUHJvZy5zY2FsaW5nQm9zc2VzRGVmZWF0ZWQgfHwgMCxcbiAgICAgIGZpbmFsQm9zc0RlZmVhdGVkOiBCb29sZWFuKHNhdmVkUHJvZy5maW5hbEJvc3NEZWZlYXRlZCksXG4gICAgICB2aXNpdGVkUmVhbG1zOiBBcnJheS5pc0FycmF5KHNhdmVkUHJvZy52aXNpdGVkUmVhbG1zKSA/IHNhdmVkUHJvZy52aXNpdGVkUmVhbG1zIDogWydzdW5saXRfY291cnR5YXJkJ10sXG4gICAgfTtcblxuICAgIGNvbnN0IHJlYWxtOiBSZWFsbUlkID0gUkVBTE1fQ09ORklHU1t0aGlzLnNhdmVkRGF0YS5yZWFsbV0gPyB0aGlzLnNhdmVkRGF0YS5yZWFsbSA6ICdzdW5saXRfY291cnR5YXJkJztcbiAgICB0aGlzLndvcmxkLnNldE1vdW50VmlzdWFsKG51bGwsIHRydWUpO1xuICAgIHRoaXMud29ybGQuYXBwbHlXaXphcmRDdXN0b21pemF0aW9uKHRoaXMuY3VzdG9taXphdGlvbiwgdGhpcy5wcm9ncmVzc2lvbi5lcXVpcHBlZC5yb2JlKTtcbiAgICB0aGlzLndvcmxkLmxvYWRSZWFsbShyZWFsbSwgdGhpcy5wcm9ncmVzc2lvbi5jb2xsZWN0ZWRTaGFyZHMpO1xuICAgIGlmICh0aGlzLnNhdmVkRGF0YS5wbGF5ZXJQb3MgJiYgTnVtYmVyLmlzRmluaXRlKHRoaXMuc2F2ZWREYXRhLnBsYXllclBvcy54KSkge1xuICAgICAgdGhpcy53b3JsZC5wbGF5ZXJQb3Muc2V0KFxuICAgICAgICBNYXRoLm1heCgtMzAsIE1hdGgubWluKDMwLCB0aGlzLnNhdmVkRGF0YS5wbGF5ZXJQb3MueCkpLFxuICAgICAgICAwLFxuICAgICAgICBNYXRoLm1heCgtMzAsIE1hdGgubWluKDMwLCB0aGlzLnNhdmVkRGF0YS5wbGF5ZXJQb3MueikpXG4gICAgICApO1xuICAgIH1cblxuICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIHRoaXMudWkuc2V0U2NyZWVuKCdwbGF5aW5nJyk7XG4gICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihudWxsKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy51aS51cGRhdGVMb3dIZWFsdGhQdWxzZSh0aGlzLnByb2dyZXNzaW9uLmhwLCBzdGF0cy5tYXhIcCwgdHJ1ZSk7XG4gICAgdGhpcy5lbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpO1xuICAgIHRoaXMuc3dpdGNoQmdtKCdleHBsb3JlJyk7XG4gICAgdGhpcy5wbGF5U2Z4KCdwb3J0YWwnKTtcbiAgICB0aGlzLnVpLnNob3dUb2FzdChgV2VsY29tZSBiYWNrLCAke3RoaXMuY3VzdG9taXphdGlvbi5uYW1lfSFgKTtcbiAgfVxuXG4gIHByaXZhdGUgdG9nZ2xlTW91bnQoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycpIHJldHVybjtcbiAgICBpZiAodGhpcy53b3JsZC5hY3RpdmVNb3VudElkKSB7XG4gICAgICB0aGlzLmRpc21vdW50KGZhbHNlKTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3QgbW91bnRJZCA9IHRoaXMucHJvZ3Jlc3Npb24uc2VsZWN0ZWRNb3VudElkIHx8ICdmbHlpbmdfY2FycGV0JztcbiAgICAgIGlmICghdGhpcy5wcm9ncmVzc2lvbi5vd25lZE1vdW50SWRzLmluY2x1ZGVzKG1vdW50SWQpKSByZXR1cm47XG4gICAgICB0aGlzLndvcmxkLnNldE1vdW50VmlzdWFsKG1vdW50SWQsIGZhbHNlKTtcbiAgICAgIHRoaXMucGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMudWkuc2hvd1RvYXN0KGBTdW1tb25lZCAke01PVU5UX01BUFttb3VudElkXS5uYW1lfSFgKTtcbiAgICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGRpc21vdW50KHNpbGVudCA9IGZhbHNlKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQpIHJldHVybjtcbiAgICB0aGlzLndvcmxkLnNldE1vdW50VmlzdWFsKG51bGwsIHNpbGVudCk7XG4gICAgaWYgKCFzaWxlbnQpIHtcbiAgICAgIHRoaXMucGxheVNmeCgndWlfY2xpY2snKTtcbiAgICAgIHRoaXMudWkuc2hvd1RvYXN0KCdEaXNtb3VudGVkLicpO1xuICAgIH1cbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gIH1cblxuICBwcml2YXRlIHNlbGVjdE1vdW50KG1vdW50SWQ6IE1vdW50SWQpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHJvZ3Jlc3Npb24ub3duZWRNb3VudElkcy5pbmNsdWRlcyhtb3VudElkKSkgcmV0dXJuO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uc2VsZWN0ZWRNb3VudElkID0gbW91bnRJZDtcbiAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgaWYgKHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCAmJiB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgIT09IG1vdW50SWQpIHtcbiAgICAgIHRoaXMud29ybGQuc2V0TW91bnRWaXN1YWwobW91bnRJZCwgZmFsc2UpO1xuICAgICAgdGhpcy51aS5zaG93VG9hc3QoYFN3aXRjaGVkIG1vdW50IHRvICR7TU9VTlRfTUFQW21vdW50SWRdLm5hbWV9IWApO1xuICAgIH1cbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnbW91bnRzJywgdGhpcy53b3JsZC5hY3RpdmVNb3VudElkLCB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdW5sb2NrTW91bnQobW91bnRJZDogTW91bnRJZCk6IHZvaWQge1xuICAgIGNvbnN0IGRlZiA9IE1PVU5UX01BUFttb3VudElkXTtcbiAgICBpZiAoIWRlZiB8fCB0aGlzLnByb2dyZXNzaW9uLm93bmVkTW91bnRJZHMuaW5jbHVkZXMobW91bnRJZCkpIHJldHVybjtcbiAgICBpZiAoZGVmLnVubG9ja0dvbGQgPT09IHVuZGVmaW5lZCB8fCBkZWYudW5sb2NrRXNzZW5jZSA9PT0gdW5kZWZpbmVkKSByZXR1cm47XG4gICAgaWYgKHRoaXMucHJvZ3Jlc3Npb24uZ29sZCA8IGRlZi51bmxvY2tHb2xkIHx8IHRoaXMucHJvZ3Jlc3Npb24uZXNzZW5jZSA8IGRlZi51bmxvY2tFc3NlbmNlKSByZXR1cm47XG5cbiAgICB0aGlzLnByb2dyZXNzaW9uLmdvbGQgLT0gZGVmLnVubG9ja0dvbGQ7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5lc3NlbmNlIC09IGRlZi51bmxvY2tFc3NlbmNlO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24ub3duZWRNb3VudElkcy5wdXNoKG1vdW50SWQpO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uc2VsZWN0ZWRNb3VudElkID0gbW91bnRJZDtcbiAgICB0aGlzLnBsYXlTZngoJ2xldmVsX3VwJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoYFVubG9ja2VkICR7ZGVmLm5hbWV9ISBQcmVzcyBNIHRvIHN1bW1vbi5gKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnbW91bnRzJywgdGhpcy53b3JsZC5hY3RpdmVNb3VudElkLCB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdHJhdmVsVG9SZWFsbSh0YXJnZXRSZWFsbTogUmVhbG1JZCk6IHZvaWQge1xuICAgIHRoaXMuZGlzbW91bnQodHJ1ZSk7XG4gICAgaWYgKCF0aGlzLnByb2dyZXNzaW9uLnZpc2l0ZWRSZWFsbXMuaW5jbHVkZXModGFyZ2V0UmVhbG0pKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnZpc2l0ZWRSZWFsbXMucHVzaCh0YXJnZXRSZWFsbSk7XG4gICAgfVxuICAgIHRoaXMud29ybGQubG9hZFJlYWxtKHRhcmdldFJlYWxtLCB0aGlzLnByb2dyZXNzaW9uLmNvbGxlY3RlZFNoYXJkcyk7XG4gICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihudWxsKTtcbiAgICB0aGlzLnBsYXlTZngoJ3BvcnRhbCcpO1xuICAgIHRoaXMud29ybGQuc3Bhd25TcGFya3ModGhpcy53b3JsZC5wbGF5ZXJQb3MuY2xvbmUoKS5hZGQobmV3IFRIUkVFLlZlY3RvcjMoMCwgMS4yLCAwKSksIDB4NGNjOWYwLCAyOCk7XG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMudWkuc2hvd1RvYXN0KGBBcnJpdmVkIGF0ICR7UkVBTE1fQ09ORklHU1t0YXJnZXRSZWFsbV0ubmFtZX0hYCk7XG5cbiAgICAvLyBDaGFuY2UgZm9yIGEgU2NhbGluZyBSaXZhbCBCb3NzIHRvIGFtYnVzaCBzaG9ydGx5IGFmdGVyIHJlYWxtIHRyYXZlbFxuICAgIHRoaXMuc2NhbGluZ0Jvc3NTcGF3blRpbWVyID0gMTggKyBNYXRoLnJhbmRvbSgpICogMjQ7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25TY2FsaW5nQm9zc0luUmVhbG0oKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycgfHwgdGhpcy53b3JsZC5zY2FsaW5nQm9zcykgcmV0dXJuO1xuICAgIGNvbnN0IGNvbXAgPSBjb21wdXRlV29ybGRDb21wbGV0aW9uKHRoaXMucHJvZ3Jlc3Npb24pO1xuICAgIHRoaXMud29ybGQuc3Bhd25TY2FsaW5nQm9zcyhjb21wLnNjYWxlZEJvc3NMZXZlbCwgY29tcC50aWVyKTtcbiAgICB0aGlzLnBsYXlTZngoJ3BvcnRhbCcpO1xuICAgIGNvbnN0IG1zZyA9IGBcdTI2QTEgUml2YWwgTWFnaXN0ZXIgVmV4IChMdi4ke2NvbXAuc2NhbGVkQm9zc0xldmVsfSkgYXBwZWFyZWQhIEZvbGxvdyB0aGUgQ3JpbXNvbiBCZWFjb24hYDtcbiAgICB0aGlzLnVpLnNob3dUb2FzdChtc2csIDQyMDApO1xuICAgIHRoaXMudWkuc2V0U2NhbGluZ0Jvc3NCYW5uZXIoYFx1MjZBMSBTY2FsaW5nIEJvc3MgQWN0aXZlOiBSaXZhbCBNYWdpc3RlciBWZXggKEx2LiR7Y29tcC5zY2FsZWRCb3NzTGV2ZWx9IFx1MDBCNyBUaWVyICR7Y29tcC50aWVyfSlgKTtcbiAgfVxuXG4gIHByaXZhdGUgc3RhcnRCYXR0bGUoZW5lbXlUZW1wbGF0ZUlkOiBzdHJpbmcsIGVuZW15SW5zdGFuY2VJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAnYmF0dGxlJykgcmV0dXJuO1xuICAgIHRoaXMuZGlzbW91bnQodHJ1ZSk7XG4gICAgdGhpcy5hY3RpdmVCYXR0bGVFbmVteUlkID0gZW5lbXlJbnN0YW5jZUlkO1xuICAgIHRoaXMuc2NyZWVuID0gJ2JhdHRsZSc7XG4gICAgc2V0VG91Y2hDb250cm9scyhudWxsKTtcbiAgICB0aGlzLnVpLmNsb3NlTW9kYWwoKTtcbiAgICB0aGlzLnVpLnNldFNjcmVlbignYmF0dGxlJyk7XG4gICAgY29uc3QgdHBsID0gRU5FTVlfVEVNUExBVEVTW2VuZW15VGVtcGxhdGVJZF0gfHwgRU5FTVlfVEVNUExBVEVTLmNvdXJ0eWFyZF9nb2xlbTtcbiAgICB0aGlzLndvcmxkLmVudGVyQmF0dGxlU3RhZ2UoZW5lbXlUZW1wbGF0ZUlkLCB0cGwubWluaW9ucyB8fCBbXSk7XG4gICAgdGhpcy5iYXR0bGUuc3RhcnRCYXR0bGUodGhpcy5jdXN0b21pemF0aW9uLCB0aGlzLnByb2dyZXNzaW9uLCBlbmVteVRlbXBsYXRlSWQsIGVuZW15SW5zdGFuY2VJZCk7XG4gICAgdGhpcy5zd2l0Y2hCZ20oJ2JhdHRsZScpO1xuICAgIHRoaXMuc3luY0JhdHRsZVVJKCk7XG4gIH1cblxuICBwcml2YXRlIHN5bmNCYXR0bGVVSSgpOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuYmF0dGxlLnN0YXRlO1xuICAgIGlmICghc3QpIHJldHVybjtcbiAgICB0aGlzLndvcmxkLnNldFdhcmRWaXN1YWwoc3QucGxheWVyLndhcmRzLmxlbmd0aCA+IDApO1xuICAgIHN0LmVuZW1pZXMuZm9yRWFjaCgoZW4sIGlkeCkgPT4ge1xuICAgICAgdGhpcy53b3JsZC5zZXRCYXR0bGVFbmVteUFsaXZlKGlkeCwgZW4uaHAgPiAwKTtcbiAgICB9KTtcbiAgICB0aGlzLnVpLnVwZGF0ZUxvd0hlYWx0aFB1bHNlKHN0LnBsYXllci5ocCwgc3QucGxheWVyLm1heEhwLCB0cnVlKTtcbiAgICB0aGlzLnVpLnVwZGF0ZUJhdHRsZUh1ZChzdCwgKGNhcmRJZCkgPT4ge1xuICAgICAgY29uc3QgY2FyZCA9IENBUkRfTUFQW2NhcmRJZF07XG4gICAgICByZXR1cm4gY2FyZCA/IHRoaXMuYmF0dGxlLmNhbkFmZm9yZENhcmQoc3QucGxheWVyLCBjYXJkKSA6IGZhbHNlO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBoYW5kbGVCYXR0bGVGaW5pc2hlZCh2aWN0b3J5OiBib29sZWFuLCBzdW1tYXJ5TGluZXM6IHN0cmluZ1tdKTogdm9pZCB7XG4gICAgdGhpcy53b3JsZC5zZXRXYXJkVmlzdWFsKGZhbHNlKTtcbiAgICBjb25zdCBkZWZlYXRlZElkID0gdmljdG9yeSA/IHRoaXMuYWN0aXZlQmF0dGxlRW5lbXlJZCA/PyB1bmRlZmluZWQgOiB1bmRlZmluZWQ7XG4gICAgdGhpcy5hY3RpdmVCYXR0bGVFbmVteUlkID0gbnVsbDtcblxuICAgIGlmICghdmljdG9yeSkge1xuICAgICAgdGhpcy53b3JsZC5sb2FkUmVhbG0oJ3N1bmxpdF9jb3VydHlhcmQnLCB0aGlzLnByb2dyZXNzaW9uLmNvbGxlY3RlZFNoYXJkcyk7XG4gICAgfVxuXG4gICAgdGhpcy53b3JsZC5leGl0QmF0dGxlU3RhZ2UoZGVmZWF0ZWRJZCk7XG4gICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihcbiAgICAgIHRoaXMud29ybGQuc2NhbGluZ0Jvc3NcbiAgICAgICAgPyBgXHUyNkExIFNjYWxpbmcgQm9zcyBBY3RpdmU6IFJpdmFsIE1hZ2lzdGVyIFZleCAoTHYuJHt0aGlzLndvcmxkLnNjYWxpbmdCb3NzLmxldmVsfSBcdTAwQjcgVGllciAke3RoaXMud29ybGQuc2NhbGluZ0Jvc3MudGllcn0pYFxuICAgICAgICA6IG51bGxcbiAgICApO1xuICAgIHRoaXMucG9zdEJhdHRsZUltbXVuaXR5ID0gMy4yO1xuICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIHRoaXMudWkuc2V0U2NyZWVuKCdwbGF5aW5nJyk7XG4gICAgdGhpcy5zd2l0Y2hCZ20oJ2V4cGxvcmUnKTtcblxuICAgIGNvbnN0IHN0YXRzID0gY29tcHV0ZVBsYXllclN0YXRzKHRoaXMucHJvZ3Jlc3Npb24pO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnVpLnVwZGF0ZUxvd0hlYWx0aFB1bHNlKHRoaXMucHJvZ3Jlc3Npb24uaHAsIHN0YXRzLm1heEhwLCB0cnVlKTtcbiAgICB0aGlzLnNhdmVQcm9ncmVzcygpO1xuXG4gICAgdGhpcy51aS5vcGVuQmF0dGxlUmVzdWx0KHZpY3RvcnksIHN1bW1hcnlMaW5lcywgKCkgPT4ge1xuICAgICAgdGhpcy5lbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSByZXRyZWF0RnJvbUJhdHRsZSgpOiB2b2lkIHtcbiAgICB0aGlzLmJhdHRsZS5yZXRyZWF0KCk7XG4gICAgdGhpcy53b3JsZC5leGl0QmF0dGxlU3RhZ2UoKTtcbiAgICB0aGlzLnBvc3RCYXR0bGVJbW11bml0eSA9IDMuNTtcbiAgICB0aGlzLmFjdGl2ZUJhdHRsZUVuZW15SWQgPSBudWxsO1xuICAgIHRoaXMuc2NyZWVuID0gJ3BsYXlpbmcnO1xuICAgIHRoaXMudWkuc2V0U2NyZWVuKCdwbGF5aW5nJyk7XG4gICAgdGhpcy5lbmFibGVFeHBsb3JlVG91Y2hDb250cm9scygpO1xuICAgIHRoaXMuc3dpdGNoQmdtKCdleHBsb3JlJyk7XG4gICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMudWkudXBkYXRlTG93SGVhbHRoUHVsc2UodGhpcy5wcm9ncmVzc2lvbi5ocCwgc3RhdHMubWF4SHAsIHRydWUpO1xuICAgIHRoaXMudWkuc2hvd1RvYXN0KCdSZXRyZWF0ZWQgZnJvbSB0aGUgZHVlbCBjaXJjbGUuJyk7XG4gIH1cblxuICBwcml2YXRlIGVxdWlwR2VhcihnZWFySWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IGl0ZW0gPSBHRUFSX01BUFtnZWFySWRdO1xuICAgIGlmICghaXRlbSB8fCAhdGhpcy5wcm9ncmVzc2lvbi5vd25lZEdlYXJJZHMuaW5jbHVkZXMoZ2VhcklkKSkgcmV0dXJuO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWRbaXRlbS5zbG90XSA9IGdlYXJJZDtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyh0aGlzLnByb2dyZXNzaW9uKTtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmhwID0gTWF0aC5taW4oc3RhdHMubWF4SHAsIHRoaXMucHJvZ3Jlc3Npb24uaHAgKyAxNSk7XG4gICAgdGhpcy53b3JsZC5hcHBseVdpemFyZEN1c3RvbWl6YXRpb24odGhpcy5jdXN0b21pemF0aW9uLCB0aGlzLnByb2dyZXNzaW9uLmVxdWlwcGVkLnJvYmUpO1xuICAgIHRoaXMucGxheVNmeCgndWlfY2xpY2snKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnZ2VhcicsIHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCwgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0pO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIGNyYWZ0R2VhcihnZWFySWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IGl0ZW0gPSBHRUFSX01BUFtnZWFySWRdO1xuICAgIGlmICghaXRlbSB8fCBpdGVtLmNyYWZ0R29sZCA9PT0gdW5kZWZpbmVkIHx8IGl0ZW0uY3JhZnRFc3NlbmNlID09PSB1bmRlZmluZWQpIHJldHVybjtcbiAgICBpZiAodGhpcy5wcm9ncmVzc2lvbi5nb2xkIDwgaXRlbS5jcmFmdEdvbGQgfHwgdGhpcy5wcm9ncmVzc2lvbi5lc3NlbmNlIDwgaXRlbS5jcmFmdEVzc2VuY2UpIHJldHVybjtcblxuICAgIHRoaXMucHJvZ3Jlc3Npb24uZ29sZCAtPSBpdGVtLmNyYWZ0R29sZDtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmVzc2VuY2UgLT0gaXRlbS5jcmFmdEVzc2VuY2U7XG4gICAgaWYgKCF0aGlzLnByb2dyZXNzaW9uLm93bmVkR2Vhcklkcy5pbmNsdWRlcyhnZWFySWQpKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLm93bmVkR2Vhcklkcy5wdXNoKGdlYXJJZCk7XG4gICAgfVxuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWRbaXRlbS5zbG90XSA9IGdlYXJJZDtcbiAgICB0aGlzLndvcmxkLmFwcGx5V2l6YXJkQ3VzdG9taXphdGlvbih0aGlzLmN1c3RvbWl6YXRpb24sIHRoaXMucHJvZ3Jlc3Npb24uZXF1aXBwZWQucm9iZSk7XG4gICAgdGhpcy5wbGF5U2Z4KCdsZXZlbF91cCcpO1xuICAgIHRoaXMudWkuc2hvd1RvYXN0KGBDcmFmdGVkICYgZXF1aXBwZWQgJHtpdGVtLm5hbWV9IWApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnVpLm9wZW5Hcmltb2lyZU1vZGFsKHRoaXMucHJvZ3Jlc3Npb24sICdnZWFyJywgdGhpcy53b3JsZC5hY3RpdmVNb3VudElkLCB0aGlzLndvcmxkLmN1cnJlbnRSZWFsbSk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgY2hhbmdlQWN0aXZlU2Nob29sKHNjaG9vbDogU2Nob29sSWQpOiB2b2lkIHtcbiAgICBpZiAoIVNDSE9PTF9JTkZPW3NjaG9vbF0pIHJldHVybjtcbiAgICB0aGlzLmN1c3RvbWl6YXRpb24uc2Nob29sID0gc2Nob29sO1xuICAgIHRoaXMud29ybGQuYXBwbHlXaXphcmRDdXN0b21pemF0aW9uKHRoaXMuY3VzdG9taXphdGlvbiwgdGhpcy5wcm9ncmVzc2lvbi5lcXVpcHBlZC5yb2JlLCB0cnVlKTtcbiAgICBpZiAodGhpcy5iYXR0bGUuc3RhdGUpIHtcbiAgICAgIHRoaXMuYmF0dGxlLnN0YXRlLnBsYXllci5zY2hvb2wgPSBzY2hvb2w7XG4gICAgICB0aGlzLnN5bmNCYXR0bGVVSSgpO1xuICAgIH1cbiAgICB0aGlzLnBsYXlTZngoJ3NoaWVsZF93YXJkJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoYEF0dHVuZWQgdG8gJHtTQ0hPT0xfSU5GT1tzY2hvb2xdLm5hbWV9IFNjaG9vbCBBdXJhIWApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICBpZiAodGhpcy51aS5tb2RhbE9wZW4pIHtcbiAgICAgIHRoaXMudWkub3BlbkdyaW1vaXJlTW9kYWwodGhpcy5wcm9ncmVzc2lvbiwgJ2dlYXInLCB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQsIHRoaXMud29ybGQuY3VycmVudFJlYWxtKTtcbiAgICB9XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdG9nZ2xlRGVja0NhcmQoY2FyZElkOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBpZiAoIXRoaXMucHJvZ3Jlc3Npb24udW5sb2NrZWRDYXJkSWRzLmluY2x1ZGVzKGNhcmRJZCkpIHJldHVybjtcbiAgICBjb25zdCBkZWNrID0gdGhpcy5wcm9ncmVzc2lvbi5kZWNrQ2FyZElkcztcbiAgICBjb25zdCBjb3VudCA9IGRlY2suZmlsdGVyKChpZCkgPT4gaWQgPT09IGNhcmRJZCkubGVuZ3RoO1xuICAgIGlmIChjb3VudCA9PT0gMCB8fCBjb3VudCA9PT0gMSkge1xuICAgICAgZGVjay5wdXNoKGNhcmRJZCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIGlmIChkZWNrLmxlbmd0aCAtIGNvdW50IDwgOCkge1xuICAgICAgICB0aGlzLnVpLnNob3dUb2FzdCgnRGVjayBtdXN0IGhhdmUgYXQgbGVhc3QgOCBzcGVsbCBjYXJkcyEnKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgdGhpcy5wcm9ncmVzc2lvbi5kZWNrQ2FyZElkcyA9IGRlY2suZmlsdGVyKChpZCkgPT4gaWQgIT09IGNhcmRJZCk7XG4gICAgfVxuICAgIHRoaXMucGxheVNmeCgnY2FyZF9kcmF3Jyk7XG4gICAgdGhpcy51aS5vcGVuR3JpbW9pcmVNb2RhbCh0aGlzLnByb2dyZXNzaW9uLCAnZGVjaycsIHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCwgdGhpcy53b3JsZC5jdXJyZW50UmVhbG0pO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIHRyYWNrUXVlc3QocXVlc3RJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txdWVzdElkXTtcbiAgICBpZiAoIXFwIHx8IChxcC5zdGF0dXMgIT09ICdhY3RpdmUnICYmIHFwLnN0YXR1cyAhPT0gJ2NvbXBsZXRlZCcpKSByZXR1cm47XG4gICAgdGhpcy5wcm9ncmVzc2lvbi50cmFja2VkUXVlc3RJZCA9IHF1ZXN0SWQ7XG4gICAgY29uc3QgcSA9IFFVRVNUX0RFRlMuZmluZCgoZCkgPT4gZC5pZCA9PT0gcXVlc3RJZCk7XG4gICAgdGhpcy5wbGF5U2Z4KCd1aV9jbGljaycpO1xuICAgIGlmIChxKSB0aGlzLnVpLnNob3dUb2FzdChgVHJhY2tpbmcgUXVlc3Q6ICR7cS50aXRsZX1gKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgYWNjZXB0UXVlc3QocXVlc3RJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txdWVzdElkXTtcbiAgICBpZiAoIXFwIHx8IHFwLnN0YXR1cyAhPT0gJ2F2YWlsYWJsZScpIHJldHVybjtcbiAgICBxcC5zdGF0dXMgPSAnYWN0aXZlJztcbiAgICB0aGlzLnByb2dyZXNzaW9uLnRyYWNrZWRRdWVzdElkID0gcXVlc3RJZDtcbiAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoJ1F1ZXN0IEFjY2VwdGVkICYgVHJhY2tlZCEnKTtcbiAgICB0aGlzLnJlZnJlc2hFeHBsb3JlSHVkKCk7XG4gICAgdGhpcy5zYXZlUHJvZ3Jlc3MoKTtcbiAgfVxuXG4gIHByaXZhdGUgdHVybkluUXVlc3QocXVlc3RJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcSA9IFFVRVNUX0RFRlMuZmluZCgoZCkgPT4gZC5pZCA9PT0gcXVlc3RJZCk7XG4gICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txdWVzdElkXTtcbiAgICBpZiAoIXEgfHwgIXFwIHx8IHFwLnN0YXR1cyAhPT0gJ2NvbXBsZXRlZCcpIHJldHVybjtcblxuICAgIHFwLnN0YXR1cyA9ICd0dXJuZWRfaW4nO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24ueHAgKz0gcS5yZXdhcmRYcDtcbiAgICB0aGlzLnByb2dyZXNzaW9uLmdvbGQgKz0gcS5yZXdhcmRHb2xkO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXNzZW5jZSArPSBxLnJld2FyZEVzc2VuY2U7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5zY29yZSArPSBxLnJld2FyZFhwICogMTU7XG5cbiAgICBpZiAocS5yZXdhcmRHZWFySWQgJiYgIXRoaXMucHJvZ3Jlc3Npb24ub3duZWRHZWFySWRzLmluY2x1ZGVzKHEucmV3YXJkR2VhcklkKSkge1xuICAgICAgdGhpcy5wcm9ncmVzc2lvbi5vd25lZEdlYXJJZHMucHVzaChxLnJld2FyZEdlYXJJZCk7XG4gICAgfVxuICAgIGlmIChxLnJld2FyZENhcmRJZCAmJiAhdGhpcy5wcm9ncmVzc2lvbi51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMocS5yZXdhcmRDYXJkSWQpKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnVubG9ja2VkQ2FyZElkcy5wdXNoKHEucmV3YXJkQ2FyZElkKTtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24uZGVja0NhcmRJZHMucHVzaChxLnJld2FyZENhcmRJZCk7XG4gICAgfVxuICAgIGlmIChxLnJld2FyZE1vdW50SWQgJiYgIXRoaXMucHJvZ3Jlc3Npb24ub3duZWRNb3VudElkcy5pbmNsdWRlcyhxLnJld2FyZE1vdW50SWQpKSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLm93bmVkTW91bnRJZHMucHVzaChxLnJld2FyZE1vdW50SWQpO1xuICAgICAgdGhpcy5wcm9ncmVzc2lvbi5zZWxlY3RlZE1vdW50SWQgPSBxLnJld2FyZE1vdW50SWQ7XG4gICAgfVxuICAgIGlmIChxLnJld2FyZFNuYWNrSWQpIHtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24ucGV0U25hY2tzW3EucmV3YXJkU25hY2tJZF0gPVxuICAgICAgICAodGhpcy5wcm9ncmVzc2lvbi5wZXRTbmFja3NbcS5yZXdhcmRTbmFja0lkXSB8fCAwKSArIChxLnJld2FyZFNuYWNrQ291bnQgfHwgMSk7XG4gICAgfVxuXG4gICAgY29uc3QgbmV3bHlVbmxvY2tlZDogc3RyaW5nW10gPSBbXTtcbiAgICB3aGlsZSAodGhpcy5wcm9ncmVzc2lvbi54cCA+PSB0aGlzLnByb2dyZXNzaW9uLnhwVG9OZXh0KSB7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnhwIC09IHRoaXMucHJvZ3Jlc3Npb24ueHBUb05leHQ7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLmxldmVsICs9IDE7XG4gICAgICB0aGlzLnByb2dyZXNzaW9uLnhwVG9OZXh0ID0gTWF0aC5yb3VuZCh0aGlzLnByb2dyZXNzaW9uLnhwVG9OZXh0ICogMS40NSk7XG4gICAgICBmb3IgKGNvbnN0IGMgb2YgU1BFTExfQ0FSRFMpIHtcbiAgICAgICAgaWYgKCFjLnVubG9ja1NvdXJjZSAmJiBjLnVubG9ja0xldmVsIDw9IHRoaXMucHJvZ3Jlc3Npb24ubGV2ZWwgJiYgIXRoaXMucHJvZ3Jlc3Npb24udW5sb2NrZWRDYXJkSWRzLmluY2x1ZGVzKGMuaWQpKSB7XG4gICAgICAgICAgdGhpcy5wcm9ncmVzc2lvbi51bmxvY2tlZENhcmRJZHMucHVzaChjLmlkKTtcbiAgICAgICAgICBuZXdseVVubG9ja2VkLnB1c2goYy5uYW1lKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh0aGlzLnByb2dyZXNzaW9uLnRyYWNrZWRRdWVzdElkID09PSBxdWVzdElkKSB7XG4gICAgICBjb25zdCBuZXh0QWN0aXZlID0gUVVFU1RfREVGUy5maW5kKChkKSA9PiB7XG4gICAgICAgIGNvbnN0IHMgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1tkLmlkXT8uc3RhdHVzO1xuICAgICAgICByZXR1cm4gcyA9PT0gJ2FjdGl2ZScgfHwgcyA9PT0gJ2NvbXBsZXRlZCc7XG4gICAgICB9KTtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24udHJhY2tlZFF1ZXN0SWQgPSBuZXh0QWN0aXZlID8gbmV4dEFjdGl2ZS5pZCA6IG51bGw7XG4gICAgfVxuXG4gICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHModGhpcy5wcm9ncmVzc2lvbik7XG4gICAgdGhpcy5wcm9ncmVzc2lvbi5ocCA9IHN0YXRzLm1heEhwO1xuICAgIHRoaXMucGxheVNmeChuZXdseVVubG9ja2VkLmxlbmd0aCA+IDAgPyAnbGV2ZWxfdXAnIDogJ3F1ZXN0X2NvbXBsZXRlJyk7XG4gICAgdGhpcy51aS5zaG93VG9hc3QoXG4gICAgICBuZXdseVVubG9ja2VkLmxlbmd0aCA+IDBcbiAgICAgICAgPyBgUXVlc3QgQ29tcGxldGUhIEx2LiR7dGhpcy5wcm9ncmVzc2lvbi5sZXZlbH0gXHUyMDE0IFVubG9ja2VkICR7bmV3bHlVbmxvY2tlZC5sZW5ndGh9IG5ldyBzcGVsbHMhYFxuICAgICAgICA6IGBRdWVzdCBDb21wbGV0ZWQ6ICR7cS50aXRsZX0hYCxcbiAgICAgIDM2MDBcbiAgICApO1xuICAgIHRoaXMucmVmcmVzaEV4cGxvcmVIdWQoKTtcbiAgICB0aGlzLnNhdmVQcm9ncmVzcygpO1xuICB9XG5cbiAgcHJpdmF0ZSB0cmlnZ2VySW50ZXJhY3QoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuICE9PSAncGxheWluZycgfHwgdGhpcy51aS5tb2RhbE9wZW4gfHwgIXRoaXMubmVhcmVzdEludGVyYWN0KSByZXR1cm47XG4gICAgY29uc3QgaXRlbSA9IHRoaXMubmVhcmVzdEludGVyYWN0O1xuICAgIGlmIChpdGVtLnR5cGUgPT09ICdwb3J0YWwnKSB7XG4gICAgICBjb25zdCBwID0gdGhpcy53b3JsZC5wb3J0YWxzLmZpbmQoKHB0KSA9PiBwdC5kZWYuaWQgPT09IGl0ZW0uaWQpO1xuICAgICAgaWYgKHApIHRoaXMudHJhdmVsVG9SZWFsbShwLmRlZi50YXJnZXRSZWFsbSk7XG4gICAgfSBlbHNlIGlmIChpdGVtLnR5cGUgPT09ICducGMnKSB7XG4gICAgICBjb25zdCBucGMgPSB0aGlzLndvcmxkLm5wY3MuZmluZCgobikgPT4gbi5kZWYuaWQgPT09IGl0ZW0uaWQpO1xuICAgICAgaWYgKG5wYykge1xuICAgICAgICB0aGlzLnBsYXlTZngoJ3VpX2NsaWNrJyk7XG4gICAgICAgIHNldFRvdWNoQ29udHJvbHMobnVsbCk7XG4gICAgICAgIHRoaXMudWkub3Blbk5wY0RpYWxvZ3VlKG5wYy5kZWYsIHRoaXMucHJvZ3Jlc3Npb24pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAoaXRlbS50eXBlID09PSAnZW5lbXknKSB7XG4gICAgICBjb25zdCBlbiA9IHRoaXMud29ybGQuZW5lbWllcy5maW5kKChlKSA9PiBlLmlkID09PSBpdGVtLmlkICYmICFlLmRlZmVhdGVkKTtcbiAgICAgIGlmIChlbikgdGhpcy5zdGFydEJhdHRsZShlbi50ZW1wbGF0ZUlkLCBlbi5pZCk7XG4gICAgfSBlbHNlIGlmIChpdGVtLnR5cGUgPT09ICdzY2FsaW5nX2Jvc3MnKSB7XG4gICAgICBpZiAodGhpcy53b3JsZC5zY2FsaW5nQm9zcykge1xuICAgICAgICB0aGlzLnN0YXJ0QmF0dGxlKCdzY2FsaW5nX3JpdmFsX2Jvc3MnLCB0aGlzLndvcmxkLnNjYWxpbmdCb3NzLmlkKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKGl0ZW0udHlwZSA9PT0gJ2ZpbmFsX2Jvc3MnKSB7XG4gICAgICB0aGlzLnN0YXJ0QmF0dGxlKCdjYXRhY2x5c21fc292ZXJlaWduJywgJ2ZpbmFsX3NvdmVyZWlnbl9ib3NzJyk7XG4gICAgfSBlbHNlIGlmIChpdGVtLnR5cGUgPT09ICdzaGFyZCcpIHtcbiAgICAgIHRoaXMuY29sbGVjdFNoYXJkKGl0ZW0uaWQpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgY29sbGVjdFNoYXJkKHNoYXJkSWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IHNoID0gdGhpcy53b3JsZC5zaGFyZHMuZmluZCgocykgPT4gcy5pZCA9PT0gc2hhcmRJZCk7XG4gICAgaWYgKCFzaCB8fCBzaC5jb2xsZWN0ZWQpIHJldHVybjtcbiAgICBzaC5jb2xsZWN0ZWQgPSB0cnVlO1xuICAgIHNoLnJvb3QudmlzaWJsZSA9IGZhbHNlO1xuICAgIGlmICghdGhpcy5wcm9ncmVzc2lvbi5jb2xsZWN0ZWRTaGFyZHMuaW5jbHVkZXMoc2hhcmRJZCkpIHtcbiAgICAgIHRoaXMucHJvZ3Jlc3Npb24uY29sbGVjdGVkU2hhcmRzLnB1c2goc2hhcmRJZCk7XG4gICAgfVxuICAgIHRoaXMucHJvZ3Jlc3Npb24uZXNzZW5jZSArPSAxO1xuICAgIHRoaXMucHJvZ3Jlc3Npb24uZ29sZCArPSAxNTtcbiAgICB0aGlzLnByb2dyZXNzaW9uLnNjb3JlICs9IDEyMDtcbiAgICB0aGlzLnBsYXlTZngoJ3NoYXJkX3BpY2t1cCcpO1xuICAgIHRoaXMud29ybGQuc3Bhd25TcGFya3Moc2gucm9vdC5wb3NpdGlvbi5jbG9uZSgpLmFkZChuZXcgVEhSRUUuVmVjdG9yMygwLCAwLjgsIDApKSwgMHg0Y2M5ZjAsIDIyKTtcblxuICAgIGNvbnN0IHEgPSBRVUVTVF9ERUZTLmZpbmQoKGQpID0+IGQub2JqZWN0aXZlVHlwZSA9PT0gJ2NvbGxlY3Rfc2hhcmQnKTtcbiAgICBpZiAocSkge1xuICAgICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txLmlkXTtcbiAgICAgIGlmIChxcCAmJiAocXAuc3RhdHVzID09PSAnYWN0aXZlJyB8fCBxcC5zdGF0dXMgPT09ICdhdmFpbGFibGUnKSkge1xuICAgICAgICBxcC5zdGF0dXMgPSAnYWN0aXZlJztcbiAgICAgICAgcXAuY291bnQgPSBNYXRoLm1pbihxLnRhcmdldENvdW50LCBxcC5jb3VudCArIDEpO1xuICAgICAgICBpZiAocXAuY291bnQgPj0gcS50YXJnZXRDb3VudCkge1xuICAgICAgICAgIHFwLnN0YXR1cyA9ICdjb21wbGV0ZWQnO1xuICAgICAgICAgIHRoaXMudWkuc2hvd1RvYXN0KGBDb2xsZWN0ZWQgQXN0cmFsIFNoYXJkISBRdWVzdCBcIiR7cS50aXRsZX1cIiByZWFkeSB0byB0dXJuIGluIWApO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHRoaXMudWkuc2hvd1RvYXN0KGBDb2xsZWN0ZWQgQXN0cmFsIFNoYXJkICgrMSBFc3NlbmNlLCArMTUgR29sZCkhICgke3FwLmNvdW50fS8ke3EudGFyZ2V0Q291bnR9KWApO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMudWkuc2hvd1RvYXN0KCdDb2xsZWN0ZWQgQXN0cmFsIFNoYXJkICgrMSBFc3NlbmNlLCArMTUgR29sZCkhJyk7XG4gICAgfVxuXG4gICAgdGhpcy5yZWZyZXNoRXhwbG9yZUh1ZCgpO1xuICAgIHRoaXMuc2F2ZVByb2dyZXNzKCk7XG4gIH1cblxuICBwcml2YXRlIHN0ZXBTaW11bGF0aW9uKGR0OiBudW1iZXIpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5wb3N0QmF0dGxlSW1tdW5pdHkgPiAwKSB7XG4gICAgICB0aGlzLnBvc3RCYXR0bGVJbW11bml0eSA9IE1hdGgubWF4KDAsIHRoaXMucG9zdEJhdHRsZUltbXVuaXR5IC0gZHQpO1xuICAgIH1cblxuICAgIGxldCBtb3ZlU3BlZWQgPSAwO1xuXG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycgJiYgIXRoaXMudWkubW9kYWxPcGVuKSB7XG4gICAgICAvLyBEeW5hbWljIFNjYWxpbmcgUml2YWwgQm9zcyByYW5kb20gc3Bhd24gdGltZXIgYWNyb3NzIGFsbCA0IHJlYWxtc1xuICAgICAgaWYgKCF0aGlzLndvcmxkLnNjYWxpbmdCb3NzKSB7XG4gICAgICAgIHRoaXMuc2NhbGluZ0Jvc3NTcGF3blRpbWVyIC09IGR0O1xuICAgICAgICBpZiAodGhpcy5zY2FsaW5nQm9zc1NwYXduVGltZXIgPD0gMCkge1xuICAgICAgICAgIHRoaXMuc2NhbGluZ0Jvc3NTcGF3blRpbWVyID0gNTAgKyBNYXRoLnJhbmRvbSgpICogMjU7XG4gICAgICAgICAgdGhpcy5zcGF3blNjYWxpbmdCb3NzSW5SZWFsbSgpO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGxldCBpeCA9IDA7XG4gICAgICBsZXQgaXogPSAwO1xuICAgICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleVcnKSB8fCB0aGlzLmtleXMuaGFzKCdBcnJvd1VwJykpIGl6IC09IDE7XG4gICAgICBpZiAodGhpcy5rZXlzLmhhcygnS2V5UycpIHx8IHRoaXMua2V5cy5oYXMoJ0Fycm93RG93bicpKSBpeiArPSAxO1xuICAgICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleUEnKSB8fCB0aGlzLmtleXMuaGFzKCdBcnJvd0xlZnQnKSkgaXggLT0gMTtcbiAgICAgIGlmICh0aGlzLmtleXMuaGFzKCdLZXlEJykgfHwgdGhpcy5rZXlzLmhhcygnQXJyb3dSaWdodCcpKSBpeCArPSAxO1xuICAgICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleVEnKSkgdGhpcy53b3JsZC5jYW1ZYXcgKz0gMS45ICogZHQ7XG5cbiAgICAgIGNvbnN0IHBhZHMgPSBuYXZpZ2F0b3IuZ2V0R2FtZXBhZHM/LigpIHx8IFtdO1xuICAgICAgZm9yIChjb25zdCBwYWQgb2YgcGFkcykge1xuICAgICAgICBpZiAoIXBhZCkgY29udGludWU7XG4gICAgICAgIGlmIChNYXRoLmFicyhwYWQuYXhlc1swXSB8fCAwKSA+IDAuMTgpIGl4ICs9IHBhZC5heGVzWzBdO1xuICAgICAgICBpZiAoTWF0aC5hYnMocGFkLmF4ZXNbMV0gfHwgMCkgPiAwLjE4KSBpeiArPSBwYWQuYXhlc1sxXTtcbiAgICAgICAgaWYgKE1hdGguYWJzKHBhZC5heGVzWzJdIHx8IDApID4gMC4yKSB0aGlzLndvcmxkLmNhbVlhdyAtPSBwYWQuYXhlc1syXSAqIDIuMiAqIGR0O1xuICAgICAgICBpZiAocGFkLmJ1dHRvbnNbMF0/LnByZXNzZWQgJiYgdGhpcy53b3JsZC5pc0dyb3VuZGVkKSB7XG4gICAgICAgICAgY29uc3QgYm9vc3QgPSB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgPyBNT1VOVF9NQVBbdGhpcy53b3JsZC5hY3RpdmVNb3VudElkXS5qdW1wQm9vc3QgOiAwO1xuICAgICAgICAgIHRoaXMud29ybGQucGxheWVyVmVsWSA9IDcuOCArIGJvb3N0O1xuICAgICAgICAgIHRoaXMud29ybGQuaXNHcm91bmRlZCA9IGZhbHNlO1xuICAgICAgICAgIHRoaXMucGxheVNmeCgnanVtcCcpO1xuICAgICAgICB9XG4gICAgICAgIGlmIChwYWQuYnV0dG9uc1syXT8ucHJlc3NlZCkgdGhpcy50cmlnZ2VySW50ZXJhY3QoKTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgbGVuID0gTWF0aC5oeXBvdChpeCwgaXopO1xuICAgICAgaWYgKGxlbiA+IDAuMDUpIHtcbiAgICAgICAgY29uc3QgbnggPSBpeCAvIE1hdGgubWF4KDEsIGxlbik7XG4gICAgICAgIGNvbnN0IG56ID0gaXogLyBNYXRoLm1heCgxLCBsZW4pO1xuICAgICAgICBjb25zdCBtb3VudE11bHQgPSB0aGlzLndvcmxkLmFjdGl2ZU1vdW50SWQgPyBNT1VOVF9NQVBbdGhpcy53b3JsZC5hY3RpdmVNb3VudElkXS5zcGVlZE11bHRpcGxpZXIgOiAxLjA7XG4gICAgICAgIGNvbnN0IHNwZWVkID0gNy42ICogbW91bnRNdWx0O1xuICAgICAgICBjb25zdCBzaW5ZID0gTWF0aC5zaW4odGhpcy53b3JsZC5jYW1ZYXcpO1xuICAgICAgICBjb25zdCBjb3NZID0gTWF0aC5jb3ModGhpcy53b3JsZC5jYW1ZYXcpO1xuICAgICAgICBjb25zdCB3eCA9IG54ICogY29zWSArIG56ICogc2luWTtcbiAgICAgICAgY29uc3Qgd3ogPSAtbnggKiBzaW5ZICsgbnogKiBjb3NZO1xuXG4gICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnggKz0gd3ggKiBzcGVlZCAqIGR0O1xuICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy56ICs9IHd6ICogc3BlZWQgKiBkdDtcbiAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJZYXcgPSBNYXRoLmF0YW4yKHd4LCB3eik7XG4gICAgICAgIG1vdmVTcGVlZCA9IHNwZWVkO1xuICAgICAgfVxuXG4gICAgICBpZiAoIXRoaXMud29ybGQuaXNHcm91bmRlZCB8fCB0aGlzLndvcmxkLnBsYXllclZlbFkgIT09IDApIHtcbiAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJWZWxZIC09IDIwICogZHQ7XG4gICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnkgKz0gdGhpcy53b3JsZC5wbGF5ZXJWZWxZICogZHQ7XG4gICAgICAgIGlmICh0aGlzLndvcmxkLnBsYXllclBvcy55IDw9IDApIHtcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy55ID0gMDtcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclZlbFkgPSAwO1xuICAgICAgICAgIHRoaXMud29ybGQuaXNHcm91bmRlZCA9IHRydWU7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgY29uc3QgckRpc3QgPSBNYXRoLmh5cG90KHRoaXMud29ybGQucGxheWVyUG9zLngsIHRoaXMud29ybGQucGxheWVyUG9zLnopO1xuICAgICAgaWYgKHJEaXN0ID4gMzMpIHtcbiAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJQb3MueCA9ICh0aGlzLndvcmxkLnBsYXllclBvcy54IC8gckRpc3QpICogMzM7XG4gICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnogPSAodGhpcy53b3JsZC5wbGF5ZXJQb3MueiAvIHJEaXN0KSAqIDMzO1xuICAgICAgfVxuXG4gICAgICBmb3IgKGNvbnN0IGNvbCBvZiB0aGlzLndvcmxkLmNvbGxpZGVycykge1xuICAgICAgICBjb25zdCBkeCA9IHRoaXMud29ybGQucGxheWVyUG9zLnggLSBjb2wueDtcbiAgICAgICAgY29uc3QgZHogPSB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gY29sLno7XG4gICAgICAgIGNvbnN0IGQgPSBNYXRoLmh5cG90KGR4LCBkeik7XG4gICAgICAgIGNvbnN0IG1pbkQgPSBjb2wuciArIDAuNTU7XG4gICAgICAgIGlmIChkIDwgbWluRCAmJiBkID4gMWUtNCkge1xuICAgICAgICAgIHRoaXMud29ybGQucGxheWVyUG9zLnggPSBjb2wueCArIChkeCAvIGQpICogbWluRDtcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy56ID0gY29sLnogKyAoZHogLyBkKSAqIG1pbkQ7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgdGhpcy53b3JsZC5wbGF5ZXJSb290LnBvc2l0aW9uLmNvcHkodGhpcy53b3JsZC5wbGF5ZXJQb3MpO1xuICAgICAgdGhpcy53b3JsZC5wbGF5ZXJSb290LnJvdGF0aW9uLnkgPSB0aGlzLndvcmxkLnBsYXllcllhdztcblxuICAgICAgbGV0IGJlc3Q6IE5lYXJlc3RJbnRlcmFjdGFibGUgfCBudWxsID0gbnVsbDtcbiAgICAgIGNvbnN0IGNvbnNpZGVyID0gKGNhbmQ6IE5lYXJlc3RJbnRlcmFjdGFibGUpID0+IHtcbiAgICAgICAgaWYgKCFiZXN0IHx8IGNhbmQuZGlzdCA8IGJlc3QuZGlzdCkgYmVzdCA9IGNhbmQ7XG4gICAgICB9O1xuXG4gICAgICBmb3IgKGNvbnN0IHNoIG9mIHRoaXMud29ybGQuc2hhcmRzKSB7XG4gICAgICAgIGlmIChzaC5jb2xsZWN0ZWQpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBkID0gTWF0aC5oeXBvdCh0aGlzLndvcmxkLnBsYXllclBvcy54IC0gc2gucm9vdC5wb3NpdGlvbi54LCB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gc2gucm9vdC5wb3NpdGlvbi56KTtcbiAgICAgICAgaWYgKGQgPCAxLjgpIHtcbiAgICAgICAgICB0aGlzLmNvbGxlY3RTaGFyZChzaC5pZCk7XG4gICAgICAgIH0gZWxzZSBpZiAoZCA8IDMuNikge1xuICAgICAgICAgIGNvbnNpZGVyKHsgdHlwZTogJ3NoYXJkJywgaWQ6IHNoLmlkLCBsYWJlbDogJ0NvbGxlY3QgQXN0cmFsIFNoYXJkJywgZGlzdDogZCB9KTtcbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy53b3JsZC5wb3J0YWxzKSB7XG4gICAgICAgIGNvbnN0IGQgPSBNYXRoLmh5cG90KHRoaXMud29ybGQucGxheWVyUG9zLnggLSBwLmRlZi54LCB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gcC5kZWYueik7XG4gICAgICAgIGlmIChkIDwgMy44KSB7XG4gICAgICAgICAgY29uc2lkZXIoeyB0eXBlOiAncG9ydGFsJywgaWQ6IHAuZGVmLmlkLCBsYWJlbDogcC5kZWYubGFiZWwsIGRpc3Q6IGQgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgZm9yIChjb25zdCBucGMgb2YgdGhpcy53b3JsZC5ucGNzKSB7XG4gICAgICAgIGNvbnN0IGQgPSBNYXRoLmh5cG90KHRoaXMud29ybGQucGxheWVyUG9zLnggLSBucGMuZGVmLngsIHRoaXMud29ybGQucGxheWVyUG9zLnogLSBucGMuZGVmLnopO1xuICAgICAgICBpZiAoZCA8IDMuOCkge1xuICAgICAgICAgIGNvbnN0IGxibCA9IG5wYy5kZWYuaXNQZXRNYXN0ZXJcbiAgICAgICAgICAgID8gJ0VudGVyIFBldCBUcmFpbmluZyBQYXZpbGlvbidcbiAgICAgICAgICAgIDogYFNwZWFrIHRvICR7bnBjLmRlZi5uYW1lfWA7XG4gICAgICAgICAgY29uc2lkZXIoeyB0eXBlOiAnbnBjJywgaWQ6IG5wYy5kZWYuaWQsIGxhYmVsOiBsYmwsIGRpc3Q6IGQgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gQ2hlY2sgRmluYWwgNC1SZWFsbSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24gQm9zcyBBbHRhciBpbiBPYnNpZGlhbiBTcGlyZVxuICAgICAgaWYgKHRoaXMud29ybGQuZmluYWxCb3NzQWx0YXJQb3MpIHtcbiAgICAgICAgY29uc3QgZCA9IE1hdGguaHlwb3QoXG4gICAgICAgICAgdGhpcy53b3JsZC5wbGF5ZXJQb3MueCAtIHRoaXMud29ybGQuZmluYWxCb3NzQWx0YXJQb3MueCxcbiAgICAgICAgICB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gdGhpcy53b3JsZC5maW5hbEJvc3NBbHRhclBvcy56XG4gICAgICAgICk7XG4gICAgICAgIGlmIChkIDwgNS4yKSB7XG4gICAgICAgICAgY29uc2lkZXIoe1xuICAgICAgICAgICAgdHlwZTogJ2ZpbmFsX2Jvc3MnLFxuICAgICAgICAgICAgaWQ6ICdmaW5hbF9zb3ZlcmVpZ25fYm9zcycsXG4gICAgICAgICAgICBsYWJlbDogJ0NoYWxsZW5nZSBHcmFuZCBBcmNobWFnZSBaZXBoeXJvcyAmIE1pbmlvbnMgKEx2LiA4IEJvc3MpJyxcbiAgICAgICAgICAgIGRpc3Q6IGQsXG4gICAgICAgICAgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gQ2hlY2sgU2NhbGluZyBSaXZhbCBCb3NzXG4gICAgICBpZiAodGhpcy53b3JsZC5zY2FsaW5nQm9zcykge1xuICAgICAgICBjb25zdCBzYiA9IHRoaXMud29ybGQuc2NhbGluZ0Jvc3M7XG4gICAgICAgIGNvbnN0IGQgPSBNYXRoLmh5cG90KHRoaXMud29ybGQucGxheWVyUG9zLnggLSBzYi5yb290LnBvc2l0aW9uLngsIHRoaXMud29ybGQucGxheWVyUG9zLnogLSBzYi5yb290LnBvc2l0aW9uLnopO1xuICAgICAgICBpZiAoZCA8IDIuMiAmJiB0aGlzLnBvc3RCYXR0bGVJbW11bml0eSA8PSAwKSB7XG4gICAgICAgICAgdGhpcy5zdGFydEJhdHRsZSgnc2NhbGluZ19yaXZhbF9ib3NzJywgc2IuaWQpO1xuICAgICAgICB9IGVsc2UgaWYgKGQgPCA1LjIpIHtcbiAgICAgICAgICBjb25zaWRlcih7XG4gICAgICAgICAgICB0eXBlOiAnc2NhbGluZ19ib3NzJyxcbiAgICAgICAgICAgIGlkOiBzYi5pZCxcbiAgICAgICAgICAgIGxhYmVsOiBgRHVlbCBSaXZhbCBNYWdpc3RlciBWZXggKEx2LiR7c2IubGV2ZWx9IFNjYWxpbmcgQm9zcylgLFxuICAgICAgICAgICAgZGlzdDogZCxcbiAgICAgICAgICB9KTtcbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICAvLyBSb2FtaW5nIGVuZW1pZXM6IGFtYnVzaCBvbiBjb250YWN0IGluc2lkZSBhZ2dybyByaW5nXG4gICAgICBmb3IgKGNvbnN0IGVuIG9mIHRoaXMud29ybGQuZW5lbWllcykge1xuICAgICAgICBpZiAoZW4uZGVmZWF0ZWQpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBkID0gTWF0aC5oeXBvdCh0aGlzLndvcmxkLnBsYXllclBvcy54IC0gZW4ucm9vdC5wb3NpdGlvbi54LCB0aGlzLndvcmxkLnBsYXllclBvcy56IC0gZW4ucm9vdC5wb3NpdGlvbi56KTtcbiAgICAgICAgaWYgKGQgPCAyLjA1ICYmIHRoaXMucG9zdEJhdHRsZUltbXVuaXR5IDw9IDApIHtcbiAgICAgICAgICB0aGlzLnN0YXJ0QmF0dGxlKGVuLnRlbXBsYXRlSWQsIGVuLmlkKTtcbiAgICAgICAgICBicmVhaztcbiAgICAgICAgfSBlbHNlIGlmIChkIDwgNC41KSB7XG4gICAgICAgICAgY29uc3QgdHBsID0gRU5FTVlfVEVNUExBVEVTW2VuLnRlbXBsYXRlSWRdO1xuICAgICAgICAgIGNvbnNpZGVyKHsgdHlwZTogJ2VuZW15JywgaWQ6IGVuLmlkLCBsYWJlbDogYER1ZWwgJHt0cGw/Lm5hbWUgfHwgJ01vbnN0ZXInfWAsIGRpc3Q6IGQgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgdGhpcy5uZWFyZXN0SW50ZXJhY3QgPSBiZXN0O1xuICAgICAgdGhpcy51aS5zZXRJbnRlcmFjdFByb21wdChiZXN0ID8gKGJlc3QgYXMgTmVhcmVzdEludGVyYWN0YWJsZSkubGFiZWwgOiBudWxsKTtcbiAgICB9XG5cbiAgICBpZiAodGhpcy5zY3JlZW4gPT09ICdiYXR0bGUnKSB7XG4gICAgICB0aGlzLmJhdHRsZS51cGRhdGUoZHQpO1xuICAgIH1cblxuICAgIGNvbnN0IG1hcmtlclN0YXRlczogUmVjb3JkPHN0cmluZywgJ2F2YWlsYWJsZScgfCAnY29tcGxldGVkJyB8ICdub25lJz4gPSB7fTtcbiAgICBmb3IgKGNvbnN0IG5wYyBvZiB0aGlzLndvcmxkLm5wY3MpIHtcbiAgICAgIGxldCBzdGF0ZTogJ2F2YWlsYWJsZScgfCAnY29tcGxldGVkJyB8ICdub25lJyA9ICdub25lJztcbiAgICAgIGZvciAoY29uc3QgcUlkIG9mIG5wYy5kZWYucXVlc3RJZHMpIHtcbiAgICAgICAgY29uc3QgcXAgPSB0aGlzLnByb2dyZXNzaW9uLnF1ZXN0c1txSWRdO1xuICAgICAgICBpZiAocXA/LnN0YXR1cyA9PT0gJ2NvbXBsZXRlZCcpIHtcbiAgICAgICAgICBzdGF0ZSA9ICdjb21wbGV0ZWQnO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICAgIGlmIChxcD8uc3RhdHVzID09PSAnYXZhaWxhYmxlJykge1xuICAgICAgICAgIHN0YXRlID0gJ2F2YWlsYWJsZSc7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIG1hcmtlclN0YXRlc1tucGMuZGVmLmlkXSA9IHN0YXRlO1xuICAgIH1cblxuICAgIGNvbnN0IGhhZFNjYWxpbmdCb3NzID0gQm9vbGVhbih0aGlzLndvcmxkLnNjYWxpbmdCb3NzKTtcbiAgICB0aGlzLndvcmxkLnVwZGF0ZShkdCwgdGhpcy5zY3JlZW4sIG1vdmVTcGVlZCwgbWFya2VyU3RhdGVzKTtcbiAgICBpZiAoaGFkU2NhbGluZ0Jvc3MgJiYgIXRoaXMud29ybGQuc2NhbGluZ0Jvc3MgJiYgdGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJykge1xuICAgICAgdGhpcy51aS5zZXRTY2FsaW5nQm9zc0Jhbm5lcihudWxsKTtcbiAgICB9XG4gICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgfVxuXG4gIHByaXZhdGUgbG9vcCh0aW1lOiBudW1iZXIpOiB2b2lkIHtcbiAgICByZXF1ZXN0QW5pbWF0aW9uRnJhbWUoKHQpID0+IHRoaXMubG9vcCh0KSk7XG4gICAgaWYgKHRoaXMucGF1c2VkKSByZXR1cm47XG4gICAgdGhpcy50aW1lci51cGRhdGUodGltZSk7XG4gICAgY29uc3QgZHQgPSBNYXRoLm1pbih0aGlzLnRpbWVyLmdldERlbHRhKCksIDAuMDUpO1xuICAgIHRoaXMuc3RlcFNpbXVsYXRpb24oZHQpO1xuICAgIHRoaXMud29ybGQucmVuZGVyKCk7XG4gIH1cblxuICBwcml2YXRlIGJ1aWxkU2F2ZVNuYXBzaG90KCk6IFNhdmVEYXRhIHtcbiAgICByZXR1cm4ge1xuICAgICAgc2NoZW1hVmVyc2lvbjogMSxcbiAgICAgIGN1c3RvbWl6YXRpb246IHsgLi4udGhpcy5jdXN0b21pemF0aW9uIH0sXG4gICAgICBwcm9ncmVzc2lvbjogc3RydWN0dXJlZENsb25lKHRoaXMucHJvZ3Jlc3Npb24pLFxuICAgICAgcmVhbG06IHRoaXMud29ybGQuY3VycmVudFJlYWxtLFxuICAgICAgcGxheWVyUG9zOiB7XG4gICAgICAgIHg6IE1hdGgucm91bmQodGhpcy53b3JsZC5wbGF5ZXJQb3MueCAqIDEwMCkgLyAxMDAsXG4gICAgICAgIHk6IDAsXG4gICAgICAgIHo6IE1hdGgucm91bmQodGhpcy53b3JsZC5wbGF5ZXJQb3MueiAqIDEwMCkgLyAxMDAsXG4gICAgICB9LFxuICAgIH07XG4gIH1cblxuICBwcml2YXRlIHNhdmVQcm9ncmVzcygpOiB2b2lkIHtcbiAgICBzYXZlU3RhdGUoU0FWRV9LRVksIHRoaXMuYnVpbGRTYXZlU25hcHNob3QoKSkuY2F0Y2goKCkgPT4ge30pO1xuICB9XG5cbiAgcHJpdmF0ZSBzeW5jV2luZG93U3RhdGUoKTogdm9pZCB7XG4gICAgaWYgKCF3aW5kb3cuZ2FtZSkgcmV0dXJuO1xuICAgIGNvbnN0IHN0YXRzID0gY29tcHV0ZVBsYXllclN0YXRzKHRoaXMucHJvZ3Jlc3Npb24pO1xuICAgIGNvbnN0IGFjdGl2ZVF1ZXN0cyA9IE9iamVjdC52YWx1ZXModGhpcy5wcm9ncmVzc2lvbi5xdWVzdHMpLmZpbHRlcihcbiAgICAgIChxKSA9PiBxLnN0YXR1cyA9PT0gJ2FjdGl2ZScgfHwgcS5zdGF0dXMgPT09ICdjb21wbGV0ZWQnXG4gICAgKS5sZW5ndGg7XG4gICAgY29uc3QgdG90YWxTbmFja3MgPVxuICAgICAgKHRoaXMucHJvZ3Jlc3Npb24ucGV0U25hY2tzLnN0YXJfYmVycnkgfHwgMCkgK1xuICAgICAgKHRoaXMucHJvZ3Jlc3Npb24ucGV0U25hY2tzLmVtYmVyX2Jpc2N1aXQgfHwgMCkgK1xuICAgICAgKHRoaXMucHJvZ3Jlc3Npb24ucGV0U25hY2tzLmFldGhlcl90YXJ0IHx8IDApO1xuXG4gICAgd2luZG93LmdhbWUuc3RhdGUgPSB7XG4gICAgICBzY3JlZW46IHRoaXMuc2NyZWVuLFxuICAgICAgc2NvcmU6IHRoaXMucHJvZ3Jlc3Npb24uc2NvcmUsXG4gICAgICBsaXZlczogTWF0aC5tYXgoMSwgdGhpcy5wcm9ncmVzc2lvbi5sZXZlbCksXG4gICAgICByZWFsbTogdGhpcy53b3JsZC5jdXJyZW50UmVhbG0sXG4gICAgICBzY2hvb2w6IHRoaXMuY3VzdG9taXphdGlvbi5zY2hvb2wsXG4gICAgICBsZXZlbDogdGhpcy5wcm9ncmVzc2lvbi5sZXZlbCxcbiAgICAgIGhwOiB0aGlzLmJhdHRsZS5zdGF0ZSA/IHRoaXMuYmF0dGxlLnN0YXRlLnBsYXllci5ocCA6IHRoaXMucHJvZ3Jlc3Npb24uaHAsXG4gICAgICBtYXhIcDogc3RhdHMubWF4SHAsXG4gICAgICBpbkJhdHRsZTogdGhpcy5zY3JlZW4gPT09ICdiYXR0bGUnLFxuICAgICAgcGxheWVyOiB7XG4gICAgICAgIHg6IE1hdGgucm91bmQodGhpcy53b3JsZC5wbGF5ZXJQb3MueCAqIDEwMCkgLyAxMDAsXG4gICAgICAgIHk6IE1hdGgucm91bmQodGhpcy53b3JsZC5wbGF5ZXJQb3MueSAqIDEwMCkgLyAxMDAsXG4gICAgICAgIHo6IE1hdGgucm91bmQodGhpcy53b3JsZC5wbGF5ZXJQb3MueiAqIDEwMCkgLyAxMDAsXG4gICAgICB9LFxuICAgICAgcXVlc3RzQWN0aXZlOiBhY3RpdmVRdWVzdHMsXG4gICAgICB0cmFja2VkUXVlc3RJZDogdGhpcy5wcm9ncmVzc2lvbi50cmFja2VkUXVlc3RJZCxcbiAgICAgIG1vdW50ZWQ6IHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCAhPT0gbnVsbCxcbiAgICAgIG1vdW50SWQ6IHRoaXMud29ybGQuYWN0aXZlTW91bnRJZCxcbiAgICAgIHVubG9ja2VkQ2FyZHM6IHRoaXMucHJvZ3Jlc3Npb24udW5sb2NrZWRDYXJkSWRzLmxlbmd0aCxcbiAgICAgIHRvdGFsQ2FyZHM6IFNQRUxMX0NBUkRTLmxlbmd0aCxcbiAgICAgIHBldExldmVsOiB0aGlzLnByb2dyZXNzaW9uLnBldC5sZXZlbCxcbiAgICAgIHBldFNuYWNrc1RvdGFsOiB0b3RhbFNuYWNrcyxcbiAgICAgIHNjYWxpbmdCb3NzQWN0aXZlOiBCb29sZWFuKHRoaXMud29ybGQuc2NhbGluZ0Jvc3MpLFxuICAgICAgZmluYWxCb3NzRGVmZWF0ZWQ6IHRoaXMucHJvZ3Jlc3Npb24uZmluYWxCb3NzRGVmZWF0ZWQsXG4gICAgfTtcbiAgfVxuXG4gIHByaXZhdGUgcmVnaXN0ZXJXaW5kb3dIYW5kbGUoKTogdm9pZCB7XG4gICAgd2luZG93LmdhbWUgPSB7XG4gICAgICBzdGF0ZToge1xuICAgICAgICBzY3JlZW46ICd0aXRsZScsXG4gICAgICAgIHNjb3JlOiAwLFxuICAgICAgICBsaXZlczogMSxcbiAgICAgICAgcmVhbG06ICdzdW5saXRfY291cnR5YXJkJyxcbiAgICAgICAgc2Nob29sOiB0aGlzLmN1c3RvbWl6YXRpb24uc2Nob29sLFxuICAgICAgICBsZXZlbDogMSxcbiAgICAgICAgaHA6IDE1MCxcbiAgICAgICAgbWF4SHA6IDE1MCxcbiAgICAgICAgaW5CYXR0bGU6IGZhbHNlLFxuICAgICAgICBwbGF5ZXI6IHsgeDogMCwgeTogMCwgejogMTIgfSxcbiAgICAgICAgcXVlc3RzQWN0aXZlOiAxLFxuICAgICAgICB0cmFja2VkUXVlc3RJZDogJ3FfYWNhZGVteV90cmlhbCcsXG4gICAgICAgIG1vdW50ZWQ6IGZhbHNlLFxuICAgICAgICBtb3VudElkOiBudWxsLFxuICAgICAgICB1bmxvY2tlZENhcmRzOiAxMixcbiAgICAgICAgdG90YWxDYXJkczogU1BFTExfQ0FSRFMubGVuZ3RoLFxuICAgICAgICBwZXRMZXZlbDogMSxcbiAgICAgICAgcGV0U25hY2tzVG90YWw6IDQsXG4gICAgICAgIHNjYWxpbmdCb3NzQWN0aXZlOiBmYWxzZSxcbiAgICAgICAgZmluYWxCb3NzRGVmZWF0ZWQ6IGZhbHNlLFxuICAgICAgfSxcbiAgICAgIHNpbTogKHNlY29uZHM6IG51bWJlcikgPT4ge1xuICAgICAgICBjb25zdCBzdGVwcyA9IE1hdGgubWF4KDEsIE1hdGgucm91bmQoc2Vjb25kcyAqIDYwKSk7XG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgc3RlcHM7IGkrKykge1xuICAgICAgICAgIHRoaXMuc3RlcFNpbXVsYXRpb24oMSAvIDYwKTtcbiAgICAgICAgfVxuICAgICAgfSxcbiAgICAgIHBhdXNlOiAoKSA9PiB7XG4gICAgICAgIHRoaXMucGF1c2VkID0gdHJ1ZTtcbiAgICAgIH0sXG4gICAgICByZXN1bWU6ICgpID0+IHtcbiAgICAgICAgdGhpcy5wYXVzZWQgPSBmYWxzZTtcbiAgICAgICAgdGhpcy50aW1lci5yZXNldCgpO1xuICAgICAgfSxcbiAgICAgIHRyYXZlbFRvOiAocmVhbG06IFJlYWxtSWQpID0+IHtcbiAgICAgICAgaWYgKFJFQUxNX0NPTkZJR1NbcmVhbG1dKSB0aGlzLnRyYXZlbFRvUmVhbG0ocmVhbG0pO1xuICAgICAgfSxcbiAgICAgIHNldFNjaG9vbDogKHNjaG9vbDogU2Nob29sSWQpID0+IHtcbiAgICAgICAgaWYgKFNDSE9PTF9JTkZPW3NjaG9vbF0pIHtcbiAgICAgICAgICBpZiAodGhpcy5zY3JlZW4gPT09ICd0aXRsZScpIHtcbiAgICAgICAgICAgIHRoaXMuY3VzdG9taXphdGlvbi5zY2hvb2wgPSBzY2hvb2w7XG4gICAgICAgICAgICB0aGlzLnVpLnN5bmNTZWxlY3RlZFNjaG9vbChzY2hvb2wpO1xuICAgICAgICAgICAgdGhpcy53b3JsZC5hcHBseVdpemFyZEN1c3RvbWl6YXRpb24odGhpcy5jdXN0b21pemF0aW9uLCB1bmRlZmluZWQsIHRydWUpO1xuICAgICAgICAgICAgdGhpcy5zeW5jV2luZG93U3RhdGUoKTtcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgdGhpcy5jaGFuZ2VBY3RpdmVTY2hvb2woc2Nob29sKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH0sXG4gICAgICBzdGFydFF1aWNrQmF0dGxlOiAoKSA9PiB7XG4gICAgICAgIGNvbnN0IGZpcnN0RW5lbXkgPSB0aGlzLndvcmxkLmVuZW1pZXMuZmluZCgoZSkgPT4gIWUuZGVmZWF0ZWQpO1xuICAgICAgICBpZiAoZmlyc3RFbmVteSkgdGhpcy5zdGFydEJhdHRsZShmaXJzdEVuZW15LnRlbXBsYXRlSWQsIGZpcnN0RW5lbXkuaWQpO1xuICAgICAgICBlbHNlIHRoaXMuc3RhcnRCYXR0bGUoJ2NvdXJ0eWFyZF9nb2xlbScsICdxdWlja19kdWVsJyk7XG4gICAgICB9LFxuICAgICAgdG9nZ2xlTW91bnQ6ICgpID0+IHtcbiAgICAgICAgdGhpcy50b2dnbGVNb3VudCgpO1xuICAgICAgfSxcbiAgICAgIG9wZW5RdWVzdExvZzogKCkgPT4ge1xuICAgICAgICB0aGlzLm9wZW5Hcmltb2lyZSgncXVlc3RzJyk7XG4gICAgICB9LFxuICAgICAgb3BlblBldFBhdmlsaW9uOiAoKSA9PiB7XG4gICAgICAgIHRoaXMub3BlblBldFBhdmlsaW9uKCk7XG4gICAgICB9LFxuICAgICAgb3BlbkRlY2tCdWlsZGVyOiAoKSA9PiB7XG4gICAgICAgIHRoaXMub3BlbkdyaW1vaXJlKCdkZWNrJyk7XG4gICAgICB9LFxuICAgICAgc3Bhd25TY2FsaW5nQm9zczogKCkgPT4ge1xuICAgICAgICB0aGlzLnNwYXduU2NhbGluZ0Jvc3NJblJlYWxtKCk7XG4gICAgICB9LFxuICAgICAgc3RhcnRGaW5hbEJvc3NCYXR0bGU6ICgpID0+IHtcbiAgICAgICAgdGhpcy5zdGFydEJhdHRsZSgnY2F0YWNseXNtX3NvdmVyZWlnbicsICdmaW5hbF9zb3ZlcmVpZ25fYm9zcycpO1xuICAgICAgfSxcbiAgICB9O1xuICB9XG59XG5cbm5ldyBTcGVsbHdlYXZlckdhbWUoKTtcbiIsICIvKipcbiAqIEBmaWxlb3ZlcnZpZXcgUGxhdGZvcm0gc3RvcmFnZSwgYXV0by1zYXZlLCBhbmQgdG91Y2gtZ2FtZXBhZCBoZWxwZXJzIGZvclxuICogUGlsbG93Zm9ydCBXZWIgZ2FtZXMuXG4gKlxuICogV3JhcHMgYHdpbmRvdy5waWxsb3dmb3J0Py5zdG9yYWdlYCAod2l0aCBhIHNhZmUgYGxvY2FsU3RvcmFnZWAgZmFsbGJhY2sgZm9yXG4gKiBsb2NhbCBwbGF5dGVzdHMgYW5kIHN0YW5kYWxvbmUgcHJldmlld3MpIGFuZCBgd2luZG93LnBpbGxvd2ZvcnQ/LmdhbWVwYWRgXG4gKiBzbyBnYW1lcyBkbyBub3QgbmVlZCB0byByZS1pbXBsZW1lbnQgcGVyc2lzdGVuY2UgcGx1bWJpbmcgb3IgcmVhZCBTREsgYC5kLnRzYFxuICogZmlsZXMgb24gZXZlcnkgYnVpbGQuXG4gKi9cblxuLyoqIEEgdG91Y2gtZ2FtZXBhZCBidXR0b24gc3BlYyBtYXRjaGluZyBgcGlsbG93Zm9ydC9nYW1lcGFkLmQudHNgLiAqL1xuZXhwb3J0IHR5cGUgR2FtZXBhZEJ1dHRvbiA9IHRydWUgfCBzdHJpbmcgfCB7bGFiZWw6IHN0cmluZzsga2V5OiBzdHJpbmd9O1xuXG4vKiogVG91Y2gtZ2FtZXBhZCBjb250cm9sIGxheW91dCBtYXRjaGluZyBgcGlsbG93Zm9ydC9nYW1lcGFkLmQudHNgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBHYW1lcGFkQ29udHJvbHMge1xuICBkcGFkPzogdHJ1ZSB8ICdhcnJvd3MnIHwgJ3dhc2QnO1xuICBhPzogR2FtZXBhZEJ1dHRvbjtcbiAgYj86IEdhbWVwYWRCdXR0b247XG4gIHg/OiBHYW1lcGFkQnV0dG9uO1xuICB5PzogR2FtZXBhZEJ1dHRvbjtcbiAgbG9vaz86IChkeDogbnVtYmVyLCBkeTogbnVtYmVyKSA9PiB2b2lkO1xuICB6b29tPzogdHJ1ZTtcbn1cblxuLyoqIE9wdGlvbnMgZm9yIHJlZ2lzdGVyQXV0b1NhdmUoKSwgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvc3RvcmFnZS5kLnRzYC4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXV0b1NhdmVPcHRpb25zIHtcbiAgLyoqIFBlcmlvZGljIHNhdmUgaW50ZXJ2YWwgaW4gbXMgKGRlZmF1bHQgMTAwMDAsIG1pbiAxMDAwOyAwIGRpc2FibGVzKS4gKi9cbiAgaW50ZXJ2YWxNcz86IG51bWJlcjtcbiAgLyoqIFdoZW4gc2V0LCBwZXJzaXN0cyB0aGUgY2FsbGJhY2sncyByZXR1cm4gdmFsdWUgdW5kZXIgdGhpcyBzaW5nbGUga2V5LiAqL1xuICBrZXk/OiBzdHJpbmc7XG59XG5cbi8qKiBDYWxsYmFjayBwYXNzZWQgdG8gcmVnaXN0ZXJBdXRvU2F2ZSgpLiAqL1xuZXhwb3J0IHR5cGUgQXV0b1NhdmVDYWxsYmFjayA9IChcbiAgcmVhc29uOiBzdHJpbmcsXG4pID0+XG4gIHwgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgfCB1bmtub3duXG4gIHwgdm9pZFxuICB8IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCB1bmtub3duIHwgdm9pZD47XG5cbmludGVyZmFjZSBQaWxsb3dmb3J0U3RvcmFnZSB7XG4gIGdldDxUID0gdW5rbm93bj4oa2V5OiBzdHJpbmcsIGRlZmF1bHRWYWx1ZT86IFQpOiBQcm9taXNlPFQgfCBudWxsPjtcbiAgc2V0PFQ+KGtleTogc3RyaW5nLCB2YWx1ZTogVCk6IFByb21pc2U8VD47XG4gIGRlbGV0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8dm9pZD47XG4gIG9uQXV0b1NhdmUoY2FsbGJhY2s6IEF1dG9TYXZlQ2FsbGJhY2ssIG9wdGlvbnM/OiBBdXRvU2F2ZU9wdGlvbnMpOiAoKSA9PiB2b2lkO1xufVxuXG5pbnRlcmZhY2UgUGlsbG93Zm9ydEdsb2JhbCB7XG4gIHN0b3JhZ2U/OiBQaWxsb3dmb3J0U3RvcmFnZTtcbiAgZ2FtZXBhZD86IHtcbiAgICBzZXRDb250cm9scyhjb250cm9sczogR2FtZXBhZENvbnRyb2xzIHwgbnVsbCk6IHZvaWQ7XG4gIH07XG59XG5cbi8qKlxuICogTWF4IHRpbWUgKG1zKSB0byB3YWl0IGZvciB0aGUgcGFyZW50LWZyYW1lIHN0b3JhZ2UgYnJpZGdlIGJlZm9yZSBmYWxsaW5nIGJhY2tcbiAqIHRvIGBsb2NhbFN0b3JhZ2VgLiBQcmV2ZW50cyAxNXMgZnJlZXplcyB3aGVuIGEgZ2FtZSBpcyBlbWJlZGRlZCBpbiBhbiBpZnJhbWVcbiAqIHdpdGhvdXQgUGlsbG93Zm9ydCdzIHN0b3JhZ2UgaG9zdCAoZS5nLiBaaXBsaW5lIFN4UyBvciBDcm93ZFBpeCkuXG4gKi9cbmNvbnN0IEhPU1RfU1RPUkFHRV9USU1FT1VUX01TID0gMjAwMDtcblxuLyoqIFN0b3JhZ2UgaW5zdGFuY2VzIHRoYXQgdGltZWQgb3V0IHdpdGggbm8gaG9zdCByZXNwb25kZXIgKGNpcmN1aXQgYnJlYWtlcikuICovXG5jb25zdCB0aW1lZE91dFN0b3JhZ2VzID0gbmV3IFdlYWtTZXQ8UGlsbG93Zm9ydFN0b3JhZ2U+KCk7XG5cbmZ1bmN0aW9uIGdldFBpbGxvd2ZvcnQoKTogUGlsbG93Zm9ydEdsb2JhbCB8IHVuZGVmaW5lZCB7XG4gIHJldHVybiAoZ2xvYmFsVGhpcyBhcyB7cGlsbG93Zm9ydD86IFBpbGxvd2ZvcnRHbG9iYWx9KS5waWxsb3dmb3J0O1xufVxuXG5mdW5jdGlvbiBjYWxsSG9zdFN0b3JhZ2U8VD4oXG4gIHN0b3JhZ2U6IFBpbGxvd2ZvcnRTdG9yYWdlLFxuICBmbjogKCkgPT4gUHJvbWlzZTxUPixcbik6IFByb21pc2U8VD4ge1xuICBpZiAodGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICByZXR1cm4gUHJvbWlzZS5yZWplY3QobmV3IEVycm9yKCdIb3N0IHN0b3JhZ2UgdGltZWQgb3V0JykpO1xuICB9XG4gIHJldHVybiBuZXcgUHJvbWlzZTxUPigocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgbGV0IHNldHRsZWQgPSBmYWxzZTtcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgaWYgKHNldHRsZWQpIHJldHVybjtcbiAgICAgIHNldHRsZWQgPSB0cnVlO1xuICAgICAgdGltZWRPdXRTdG9yYWdlcy5hZGQoc3RvcmFnZSk7XG4gICAgICBjb25zb2xlLndhcm4oXG4gICAgICAgICdbd2ViLWtpdF0gaG9zdCBzdG9yYWdlIHRpbWVkIG91dDsgZmFsbGluZyBiYWNrIHRvIGxvY2FsU3RvcmFnZSBmb3IgdGhpcyBzZXNzaW9uLicsXG4gICAgICApO1xuICAgICAgcmVqZWN0KG5ldyBFcnJvcignSG9zdCBzdG9yYWdlIHRpbWVkIG91dCcpKTtcbiAgICB9LCBIT1NUX1NUT1JBR0VfVElNRU9VVF9NUyk7XG5cbiAgICBQcm9taXNlLnJlc29sdmUoKVxuICAgICAgLnRoZW4oZm4pXG4gICAgICAudGhlbihcbiAgICAgICAgKHZhbHVlKSA9PiB7XG4gICAgICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgICAgICAgICBpZiAoIXNldHRsZWQpIHtcbiAgICAgICAgICAgIHNldHRsZWQgPSB0cnVlO1xuICAgICAgICAgICAgcmVzb2x2ZSh2YWx1ZSk7XG4gICAgICAgICAgfVxuICAgICAgICB9LFxuICAgICAgICAoZXJyKSA9PiB7XG4gICAgICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgICAgICAgICBpZiAoIXNldHRsZWQpIHtcbiAgICAgICAgICAgIHNldHRsZWQgPSB0cnVlO1xuICAgICAgICAgICAgcmVqZWN0KGVycik7XG4gICAgICAgICAgfVxuICAgICAgICB9LFxuICAgICAgKTtcbiAgfSk7XG59XG5cbmZ1bmN0aW9uIHJlYWRMb2NhbFN0b3JhZ2U8VD4oa2V5OiBzdHJpbmcsIGRlZmF1bHRWYWx1ZTogVCk6IFQge1xuICB0cnkge1xuICAgIGNvbnN0IHJhdyA9IGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5nZXRJdGVtKGtleSk7XG4gICAgaWYgKHJhdyA9PT0gbnVsbCB8fCByYXcgPT09IHVuZGVmaW5lZCkgcmV0dXJuIGRlZmF1bHRWYWx1ZTtcbiAgICByZXR1cm4gSlNPTi5wYXJzZShyYXcpIGFzIFQ7XG4gIH0gY2F0Y2gge1xuICAgIHJldHVybiBkZWZhdWx0VmFsdWU7XG4gIH1cbn1cblxuZnVuY3Rpb24gd3JpdGVMb2NhbFN0b3JhZ2Uoa2V5OiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XG4gIHRyeSB7XG4gICAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHtcbiAgICAgIGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5yZW1vdmVJdGVtKGtleSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IHNlcmlhbGl6ZWQgPSBKU09OLnN0cmluZ2lmeSh2YWx1ZSk7XG4gICAgaWYgKHNlcmlhbGl6ZWQgIT09IHVuZGVmaW5lZCkge1xuICAgICAgZ2xvYmFsVGhpcy5sb2NhbFN0b3JhZ2U/LnNldEl0ZW0oa2V5LCBzZXJpYWxpemVkKTtcbiAgICB9XG4gIH0gY2F0Y2gge1xuICAgIC8vIE9wYXF1ZSBibG9iOiBpZnJhbWVzIGFuZCBxdW90YSBlcnJvcnMgdGhyb3c7IGlnbm9yZSBzYWZlbHkuXG4gIH1cbn1cblxuLyoqXG4gKiBSZWFkcyBwZXJzaXN0ZWQgSlNPTiBmb3IgYGtleWAsIGZhbGxpbmcgYmFjayB0byBgbG9jYWxTdG9yYWdlYCBhbmQgdGhlblxuICogYGRlZmF1bHRWYWx1ZWAgd2hlbiBtaXNzaW5nIG9yIHVucmVhZGFibGUuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBsb2FkU3RhdGU8VD4oa2V5OiBzdHJpbmcsIGRlZmF1bHRWYWx1ZTogVCk6IFByb21pc2U8VD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uZ2V0KSB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHZhbHVlID0gYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+XG4gICAgICAgIHN0b3JhZ2UuZ2V0PFQ+KGtleSwgZGVmYXVsdFZhbHVlKSxcbiAgICAgICk7XG4gICAgICByZXR1cm4gdmFsdWUgPT09IG51bGwgfHwgdmFsdWUgPT09IHVuZGVmaW5lZCA/IGRlZmF1bHRWYWx1ZSA6IHZhbHVlO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gRmFsbCB0aHJvdWdoIHRvIGxvY2FsU3RvcmFnZSBmYWxsYmFjay5cbiAgICB9XG4gIH1cbiAgcmV0dXJuIHJlYWRMb2NhbFN0b3JhZ2Uoa2V5LCBkZWZhdWx0VmFsdWUpO1xufVxuXG4vKipcbiAqIFBlcnNpc3RzIEpTT04tc2VyaWFsaXphYmxlIGB2YWx1ZWAgdW5kZXIgYGtleWAgdmlhIHBsYXRmb3JtIHN0b3JhZ2UsIGZhbGxpbmdcbiAqIGJhY2sgdG8gYGxvY2FsU3RvcmFnZWAuIE5ldmVyIHRocm93cyBvbiBzdG9yYWdlIHVuYXZhaWxhYmlsaXR5LlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2F2ZVN0YXRlPFQ+KGtleTogc3RyaW5nLCB2YWx1ZTogVCk6IFByb21pc2U8VD4ge1xuICBjb25zdCBzdG9yYWdlID0gZ2V0UGlsbG93Zm9ydCgpPy5zdG9yYWdlO1xuICBpZiAoc3RvcmFnZT8uc2V0KSB7XG4gICAgdHJ5IHtcbiAgICAgIHJldHVybiBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT4gc3RvcmFnZS5zZXQoa2V5LCB2YWx1ZSkpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gRmFsbCB0aHJvdWdoIHRvIGxvY2FsU3RvcmFnZSBmYWxsYmFjay5cbiAgICB9XG4gIH1cbiAgd3JpdGVMb2NhbFN0b3JhZ2Uoa2V5LCB2YWx1ZSk7XG4gIHJldHVybiB2YWx1ZTtcbn1cblxuLyoqIERlbGV0ZXMgYGtleWAgZnJvbSBwbGF0Zm9ybSBzdG9yYWdlIChvciBgbG9jYWxTdG9yYWdlYCBmYWxsYmFjaykuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZGVsZXRlU3RhdGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LmRlbGV0ZSkge1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCBjYWxsSG9zdFN0b3JhZ2Uoc3RvcmFnZSwgKCkgPT4gc3RvcmFnZS5kZWxldGUoa2V5KSk7XG4gICAgICByZXR1cm47XG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBGYWxsIHRocm91Z2ggdG8gbG9jYWxTdG9yYWdlIGZhbGxiYWNrLlxuICAgIH1cbiAgfVxuICB0cnkge1xuICAgIGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5yZW1vdmVJdGVtKGtleSk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBpbiBvcGFxdWUgaWZyYW1lcy5cbiAgfVxufVxuXG5mdW5jdGlvbiBtaXJyb3JBdXRvU2F2ZVRvTG9jYWxTdG9yYWdlKFxuICBkYXRhOiB1bmtub3duLFxuICBvcHRpb25zOiBBdXRvU2F2ZU9wdGlvbnMsXG4pOiB2b2lkIHtcbiAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCB8fCBkYXRhID09PSBudWxsKSByZXR1cm47XG4gIGlmIChvcHRpb25zLmtleSkge1xuICAgIHdyaXRlTG9jYWxTdG9yYWdlKG9wdGlvbnMua2V5LCBkYXRhKTtcbiAgfSBlbHNlIGlmICh0eXBlb2YgZGF0YSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoZGF0YSkpIHtcbiAgICBmb3IgKGNvbnN0IFtrLCB2XSBvZiBPYmplY3QuZW50cmllcyhkYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSkge1xuICAgICAgaWYgKHYgIT09IHVuZGVmaW5lZCkgd3JpdGVMb2NhbFN0b3JhZ2Uoaywgdik7XG4gICAgfVxuICB9XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChcbiAgZGF0YTogdW5rbm93bixcbiAgb3B0aW9uczogQXV0b1NhdmVPcHRpb25zLFxuKTogUHJvbWlzZTx2b2lkPiB7XG4gIGlmIChkYXRhID09PSB1bmRlZmluZWQgfHwgZGF0YSA9PT0gbnVsbCkgcmV0dXJuO1xuICBpZiAob3B0aW9ucy5rZXkpIHtcbiAgICBhd2FpdCBzYXZlU3RhdGUob3B0aW9ucy5rZXksIGRhdGEpO1xuICB9IGVsc2UgaWYgKHR5cGVvZiBkYXRhID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShkYXRhKSkge1xuICAgIGF3YWl0IFByb21pc2UuYWxsKFxuICAgICAgT2JqZWN0LmVudHJpZXMoZGF0YSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilcbiAgICAgICAgLmZpbHRlcigoWywgdl0pID0+IHYgIT09IHVuZGVmaW5lZClcbiAgICAgICAgLm1hcCgoW2ssIHZdKSA9PiBzYXZlU3RhdGUoaywgdikpLFxuICAgICk7XG4gIH1cbn1cblxuLyoqXG4gKiBSZWdpc3RlcnMgYW4gYXV0by1zYXZlIGNhbGxiYWNrIHVzaW5nIGBwaWxsb3dmb3J0LnN0b3JhZ2Uub25BdXRvU2F2ZWAgd2hlblxuICogYXZhaWxhYmxlLCBvciBmYWxscyBiYWNrIHRvIGB2aXNpYmlsaXR5Y2hhbmdlYCwgYHBhZ2VoaWRlYCwgYW5kIGEgcGVyaW9kaWNcbiAqIHRpbWVyIHdyaXRpbmcgdGhyb3VnaCBgc2F2ZVN0YXRlYC4gUmV0dXJucyBgdW5zdWJzY3JpYmUoKWAuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlckF1dG9TYXZlKFxuICBjYWxsYmFjazogQXV0b1NhdmVDYWxsYmFjayxcbiAgb3B0aW9uczogQXV0b1NhdmVPcHRpb25zID0ge30sXG4pOiAoKSA9PiB2b2lkIHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/Lm9uQXV0b1NhdmUgJiYgIXRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgcmV0dXJuIHN0b3JhZ2Uub25BdXRvU2F2ZShhc3luYyAocmVhc29uKSA9PiB7XG4gICAgICBjb25zdCBkYXRhID0gYXdhaXQgY2FsbGJhY2socmVhc29uKTtcbiAgICAgIGlmICh0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgICAgICBhd2FpdCBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoZGF0YSwgb3B0aW9ucyk7XG4gICAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgICB9XG4gICAgICAvLyBNaXJyb3IgdG8gbG9jYWxTdG9yYWdlIChjYXVnaHQgbm8tb3AgaW4gcmVhbCBQaWxsb3dmb3J0IGdhbWUgaWZyYW1lcylcbiAgICAgIC8vIHNvIGhvc3RsZXNzIGlmcmFtZXMgc3RpbGwgcGVyc2lzdCBpZiBubyBlYXJsaWVyIHJlYWQgdGltZWQgb3V0LCB3aGlsZVxuICAgICAgLy8gcmV0dXJuaW5nIGBkYXRhYCBwcmVzZXJ2ZXMgc3RvcmFnZS5qcydzIHNldEJhdGNoICsgZmx1c2hJbW1lZGlhdGUuXG4gICAgICBtaXJyb3JBdXRvU2F2ZVRvTG9jYWxTdG9yYWdlKGRhdGEsIG9wdGlvbnMpO1xuICAgICAgcmV0dXJuIGRhdGE7XG4gICAgfSwgb3B0aW9ucyk7XG4gIH1cblxuICBsZXQgZGlzcG9zZWQgPSBmYWxzZTtcbiAgY29uc3QgcnVuID0gYXN5bmMgKHJlYXNvbjogc3RyaW5nKSA9PiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm47XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBjYWxsYmFjayhyZWFzb24pO1xuICAgICAgYXdhaXQgcGVyc2lzdEF1dG9TYXZlUmVzdWx0KGRhdGEsIG9wdGlvbnMpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBjb25zb2xlLmVycm9yKCdbd2ViLWtpdF0gYXV0by1zYXZlOicsIGVycm9yKTtcbiAgICB9XG4gIH07XG5cbiAgY29uc3QgYWJvcnQgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IGxpc3RlbmVyT3B0cyA9IHtzaWduYWw6IGFib3J0LnNpZ25hbH07XG4gIGNvbnN0IGRvYyA9IChnbG9iYWxUaGlzIGFzIHtkb2N1bWVudD86IERvY3VtZW50fSkuZG9jdW1lbnQ7XG4gIGNvbnN0IHdpbiA9IChnbG9iYWxUaGlzIGFzIHt3aW5kb3c/OiBXaW5kb3d9KS53aW5kb3c7XG4gIGRvYz8uYWRkRXZlbnRMaXN0ZW5lcihcbiAgICAndmlzaWJpbGl0eWNoYW5nZScsXG4gICAgKCkgPT4ge1xuICAgICAgaWYgKGRvYz8udmlzaWJpbGl0eVN0YXRlID09PSAnaGlkZGVuJykgdm9pZCBydW4oJ3Zpc2liaWxpdHljaGFuZ2UnKTtcbiAgICB9LFxuICAgIGxpc3RlbmVyT3B0cyxcbiAgKTtcbiAgd2luPy5hZGRFdmVudExpc3RlbmVyKCdwYWdlaGlkZScsICgpID0+IHZvaWQgcnVuKCdwYWdlaGlkZScpLCBsaXN0ZW5lck9wdHMpO1xuXG4gIGNvbnN0IHJhd0ludGVydmFsID0gb3B0aW9ucy5pbnRlcnZhbE1zID8/IDEwMDAwO1xuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldEludGVydmFsPiB8IG51bGwgPSBudWxsO1xuICBpZiAoTnVtYmVyLmlzRmluaXRlKHJhd0ludGVydmFsKSAmJiByYXdJbnRlcnZhbCA+IDApIHtcbiAgICBjb25zdCBjbGFtcGVkTXMgPSBNYXRoLm1heCgxMDAwLCByYXdJbnRlcnZhbCk7XG4gICAgdGltZXIgPSBzZXRJbnRlcnZhbCgoKSA9PiB2b2lkIHJ1bignaW50ZXJ2YWwnKSwgY2xhbXBlZE1zKTtcbiAgfVxuXG4gIHJldHVybiAoKSA9PiB7XG4gICAgZGlzcG9zZWQgPSB0cnVlO1xuICAgIGFib3J0LmFib3J0KCk7XG4gICAgaWYgKHRpbWVyICE9PSBudWxsKSBjbGVhckludGVydmFsKHRpbWVyKTtcbiAgfTtcbn1cblxuLyoqXG4gKiBTaG93cyBvciB1cGRhdGVzIHRvdWNoIGNvbnRyb2xzIG9uIHBob25lcywgb3IgaGlkZXMgdGhlbSB3aGVuIGBudWxsYC5cbiAqIFNhZmUgbm8tb3Agd2hlbiB0aGUgdG91Y2gtZ2FtZXBhZCBzY3JpcHQgaXMgbm90IGxvYWRlZC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHNldFRvdWNoQ29udHJvbHMoY29udHJvbHM6IEdhbWVwYWRDb250cm9scyB8IG51bGwpOiB2b2lkIHtcbiAgdHJ5IHtcbiAgICAoXG4gICAgICBnbG9iYWxUaGlzIGFzIHtwaWxsb3dmb3J0PzogUGlsbG93Zm9ydEdsb2JhbH1cbiAgICApLnBpbGxvd2ZvcnQ/LmdhbWVwYWQ/LnNldENvbnRyb2xzKGNvbnRyb2xzKTtcbiAgfSBjYXRjaCB7XG4gICAgLy8gSWdub3JlIGlmIHRvdWNoLWdhbWVwYWQgaG9zdCBzY3JpcHQgaXMgdW5hdmFpbGFibGUuXG4gIH1cbn1cbiIsICIvKipcbiAqIEBmaWxlb3ZlcnZpZXcgRW5naW5lLWFnbm9zdGljIFdlYiBBdWRpbyBwbHVtYmluZyBmb3IgUGlsbG93Zm9ydCBXZWIgZ2FtZXMuXG4gKlxuICogSGFuZGxlcyBmaXJzdC1nZXN0dXJlIEF1ZGlvQ29udGV4dCB1bmxvY2ssIGlmcmFtZS1zYWZlIGBmZXRjaChzdHJpbmcpYCBhdWRpb1xuICogbG9hZGluZywgbG9vcGluZyBCR00gd2l0aCBjcm9zc2ZhZGUvc3RvcCwgcmF0ZS1saW1pdGVkIG9uZS1zaG90IFNGWCwgdm9sdW1lXG4gKiBidXNlcywgYW5kIG9wdGlvbmFsIG11dGUgcGVyc2lzdGVuY2UuIENvbnRhaW5zIG5vIHByZXNldCBzb3VuZHM7IGV4cG9zZXNcbiAqIGBjb250ZXh0YCBhbmQgYHNmeEdhaW5gL2BiZ21HYWluYCBzbyBnYW1lcyB3aXRoIGN1c3RvbSBXZWIgQXVkaW8gc3ludGhzIGNhblxuICogY29ubmVjdCBpbnRvIHRoZSBzYW1lIHVubG9ja2VkLCBtdXRlLWF3YXJlIGJ1cy5cbiAqL1xuXG5pbXBvcnQge2xvYWRTdGF0ZSwgc2F2ZVN0YXRlfSBmcm9tICdAcGlsbG93Zm9ydC93ZWIta2l0L3BsYXRmb3JtJztcblxuLyoqIE9wdGlvbnMgZm9yIGNyZWF0ZUF1ZGlvKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGlvT3B0aW9ucyB7XG4gIC8qKiBJbml0aWFsIEJHTSBidXMgZ2FpbiBpbiBbMCwgMV0uIERlZmF1bHQgMC41LiAqL1xuICBiZ21Wb2x1bWU/OiBudW1iZXI7XG4gIC8qKiBJbml0aWFsIFNGWCBidXMgZ2FpbiBpbiBbMCwgMV0uIERlZmF1bHQgMC44LiAqL1xuICBzZnhWb2x1bWU/OiBudW1iZXI7XG4gIC8qKiBJbml0aWFsIG11dGUgc3RhdGUgKG92ZXJyaWRkZW4gaWYgYG11dGVTdG9yYWdlS2V5YCBoYXMgYSBzYXZlZCB2YWx1ZSkuICovXG4gIG11dGVkPzogYm9vbGVhbjtcbiAgLyoqIFdoZW4gc2V0LCBsb2FkcyBhbmQgcGVyc2lzdHMgdGhlIG11dGUgYm9vbGVhbiB1bmRlciB0aGlzIHN0b3JhZ2Uga2V5LiAqL1xuICBtdXRlU3RvcmFnZUtleT86IHN0cmluZztcbiAgLyoqIERlZmF1bHQgbWluaW11bSBtcyBiZXR3ZWVuIGlkZW50aWNhbCBTRlggcGxheXMuIERlZmF1bHQgNDAuICovXG4gIGRlZmF1bHRTZnhNaW5HYXBNcz86IG51bWJlcjtcbiAgLyoqIFRlc3QgaG9vayBmb3Igc3VwcGx5aW5nIGEgZmFrZSBBdWRpb0NvbnRleHQuICovXG4gIGNyZWF0ZUNvbnRleHQ/OiAoKSA9PiBBdWRpb0NvbnRleHQ7XG4gIC8qKiBUZXN0IGhvb2sgZm9yIHRoZSBtb25vdG9uaWMgY2xvY2sgKG1zKS4gRGVmYXVsdHMgdG8gYHBlcmZvcm1hbmNlLm5vd2AuICovXG4gIG5vdz86ICgpID0+IG51bWJlcjtcbn1cblxuLyoqIE9wdGlvbnMgZm9yIHBsYXlCZ20oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQmdtUGxheU9wdGlvbnMge1xuICBsb29wPzogYm9vbGVhbjtcbiAgLyoqIFBlci10cmFjayBnYWluIG11bHRpcGxpZXIgaW4gWzAsIDFdLiBEZWZhdWx0IDEuICovXG4gIHZvbHVtZT86IG51bWJlcjtcbiAgLyoqIE9wdGlvbmFsIGZhZGUtaW4vb3V0IGR1cmF0aW9uIGluIG1zLiBEZWZhdWx0IDAuICovXG4gIGZhZGVNcz86IG51bWJlcjtcbn1cblxuLyoqIE9wdGlvbnMgZm9yIHBsYXlTZngoKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgU2Z4UGxheU9wdGlvbnMge1xuICAvKiogUGVyLXBsYXkgZ2FpbiBtdWx0aXBsaWVyIGluIFswLCAxXS4gRGVmYXVsdCAxLiAqL1xuICB2b2x1bWU/OiBudW1iZXI7XG4gIC8qKiBCYXNlIHBsYXliYWNrIHJhdGUuIERlZmF1bHQgMS4gKi9cbiAgcmF0ZT86IG51bWJlcjtcbiAgLyoqIFJhbmRvbSBcdTAwQjEgcGxheWJhY2sgcmF0ZSBzcHJlYWQgKGUuZy4gMC4wOCBcdTIxOTIgW3JhdGUtMC4wOCwgcmF0ZSswLjA4XSkuICovXG4gIGppdHRlcj86IG51bWJlcjtcbiAgLyoqIE1pbmltdW0gbXMgYmV0d2VlbiBwbGF5cyBvZiB0aGUgc2FtZSBrZXkuIERlZmF1bHRzIHRvIGBkZWZhdWx0U2Z4TWluR2FwTXNgLiAqL1xuICBtaW5HYXBNcz86IG51bWJlcjtcbn1cblxuLyoqIEhhbmRsZSByZXR1cm5lZCBieSBjcmVhdGVBdWRpbygpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpb01hbmFnZXIge1xuICAvKiogVW5sb2NrZWQgQXVkaW9Db250ZXh0IChudWxsIGJlZm9yZSBmaXJzdCB1bmxvY2sgb3Igd2hlbiB1bnN1cHBvcnRlZCkuICovXG4gIHJlYWRvbmx5IGNvbnRleHQ6IEF1ZGlvQ29udGV4dCB8IG51bGw7XG4gIC8qKiBCR00gZ2FpbiBidXMgZm9yIGN1c3RvbSByb3V0aW5nLiAqL1xuICByZWFkb25seSBiZ21HYWluOiBHYWluTm9kZSB8IG51bGw7XG4gIC8qKiBTRlggZ2FpbiBidXMgZm9yIGN1c3RvbSBXZWIgQXVkaW8gc3ludGhzLiAqL1xuICByZWFkb25seSBzZnhHYWluOiBHYWluTm9kZSB8IG51bGw7XG4gIC8qKiBMYXppbHkgY3JlYXRlcyBhbmQgcmVzdW1lcyB0aGUgQXVkaW9Db250ZXh0OyBzYWZlIHRvIGNhbGwgcmVwZWF0ZWRseS4gKi9cbiAgdW5sb2NrKCk6IFByb21pc2U8dm9pZD47XG4gIC8qKiBQcmVsb2FkcyBuYW1lZCBhdWRpbyBVUkxzIGluIHBhcmFsbGVsOyBuZXZlciByZWplY3RzIG9uIG1pc3NpbmcgZmlsZXMuICovXG4gIGxvYWQoXG4gICAgdHJhY2tzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmcgfCBVUkw+LFxuICApOiBQcm9taXNlPHtsb2FkZWQ6IHN0cmluZ1tdOyBmYWlsZWQ6IHN0cmluZ1tdfT47XG4gIC8qKiBQbGF5cyBhIHByZWxvYWRlZCBrZXkgb3IgVVJMIGFzIGxvb3BpbmcgQkdNLiAqL1xuICBwbGF5QmdtKGtleU9yVXJsOiBzdHJpbmcsIG9wdGlvbnM/OiBCZ21QbGF5T3B0aW9ucyk6IHZvaWQ7XG4gIC8qKiBTdG9wcyBhY3RpdmUgQkdNICh3aXRoIG9wdGlvbmFsIGZhZGUtb3V0IGluIG1zKS4gKi9cbiAgc3RvcEJnbShmYWRlTXM/OiBudW1iZXIpOiB2b2lkO1xuICAvKiogUGxheXMgYSBwcmVsb2FkZWQga2V5IG9yIFVSTCBhcyBhIG9uZS1zaG90IFNGWC4gKi9cbiAgcGxheVNmeChrZXlPclVybDogc3RyaW5nLCBvcHRpb25zPzogU2Z4UGxheU9wdGlvbnMpOiB2b2lkO1xuICBzZXRNdXRlZChtdXRlZDogYm9vbGVhbik6IHZvaWQ7XG4gIHRvZ2dsZU11dGUoKTogYm9vbGVhbjtcbiAgaXNNdXRlZCgpOiBib29sZWFuO1xuICBzZXRCZ21Wb2x1bWUodm9sdW1lOiBudW1iZXIpOiB2b2lkO1xuICBzZXRTZnhWb2x1bWUodm9sdW1lOiBudW1iZXIpOiB2b2lkO1xuICAvKiogU3RvcHMgYXVkaW8sIHJlbW92ZXMgZ2VzdHVyZSBsaXN0ZW5lcnMsIGFuZCBjbG9zZXMgdGhlIEF1ZGlvQ29udGV4dC4gKi9cbiAgZGlzcG9zZSgpOiB2b2lkO1xufVxuXG5mdW5jdGlvbiBjbGFtcDAxKHY6IG51bWJlcik6IG51bWJlciB7XG4gIHJldHVybiBOdW1iZXIuaXNGaW5pdGUodikgPyBNYXRoLm1pbigxLCBNYXRoLm1heCgwLCB2KSkgOiAwO1xufVxuXG5hc3luYyBmdW5jdGlvbiByZWFkU2F2ZWRNdXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuIHwgbnVsbD4ge1xuICBjb25zdCB2YWwgPSBhd2FpdCBsb2FkU3RhdGU8Ym9vbGVhbiB8IG51bGw+KGtleSwgbnVsbCk7XG4gIHJldHVybiB0eXBlb2YgdmFsID09PSAnYm9vbGVhbicgPyB2YWwgOiBudWxsO1xufVxuXG5mdW5jdGlvbiB3cml0ZVNhdmVkTXV0ZShrZXk6IHN0cmluZywgbXV0ZWQ6IGJvb2xlYW4pOiB2b2lkIHtcbiAgdm9pZCBzYXZlU3RhdGUoa2V5LCBtdXRlZCk7XG59XG5cbi8qKiBDcmVhdGVzIGFuIGVuZ2luZS1hZ25vc3RpYyBXZWIgQXVkaW8gbWFuYWdlciB3aXRoIGF1dG9tYXRpYyBnZXN0dXJlIHVubG9jay4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVBdWRpbyhvcHRpb25zOiBBdWRpb09wdGlvbnMgPSB7fSk6IEF1ZGlvTWFuYWdlciB7XG4gIGxldCBiZ21Wb2x1bWUgPSBjbGFtcDAxKG9wdGlvbnMuYmdtVm9sdW1lID8/IDAuNSk7XG4gIGxldCBzZnhWb2x1bWUgPSBjbGFtcDAxKG9wdGlvbnMuc2Z4Vm9sdW1lID8/IDAuOCk7XG4gIGxldCBtdXRlZCA9IEJvb2xlYW4ob3B0aW9ucy5tdXRlZCA/PyBmYWxzZSk7XG4gIGNvbnN0IG11dGVTdG9yYWdlS2V5ID0gb3B0aW9ucy5tdXRlU3RvcmFnZUtleTtcbiAgY29uc3QgZGVmYXVsdFNmeE1pbkdhcE1zID0gTWF0aC5tYXgoMCwgb3B0aW9ucy5kZWZhdWx0U2Z4TWluR2FwTXMgPz8gNDApO1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyAoKCkgPT4gcGVyZm9ybWFuY2Uubm93KCkpO1xuXG4gIGxldCBjdHg6IEF1ZGlvQ29udGV4dCB8IG51bGwgPSBudWxsO1xuICBsZXQgbWFzdGVyR2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IGJnbUdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBzZnhHYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgZGlzcG9zZWQgPSBmYWxzZTtcbiAgbGV0IG11dGVFeHBsaWNpdGx5U2V0ID0gZmFsc2U7XG5cbiAgY29uc3QgcmF3Qnl0ZXMgPSBuZXcgTWFwPHN0cmluZywgQXJyYXlCdWZmZXI+KCk7XG4gIGNvbnN0IGRlY29kZWQgPSBuZXcgTWFwPHN0cmluZywgQXVkaW9CdWZmZXI+KCk7XG4gIGNvbnN0IHBlbmRpbmdMb2FkcyA9IG5ldyBNYXA8c3RyaW5nLCBQcm9taXNlPHZvaWQ+PigpO1xuICBjb25zdCByZWdpc3RlcmVkS2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCBwZW5kaW5nRGVjb2RlcyA9IG5ldyBNYXA8c3RyaW5nLCBQcm9taXNlPEF1ZGlvQnVmZmVyIHwgbnVsbD4+KCk7XG4gIGNvbnN0IGxhc3RTZnhBdCA9IG5ldyBNYXA8c3RyaW5nLCBudW1iZXI+KCk7XG5cbiAgbGV0IGN1cnJlbnRCZ206IHtcbiAgICBrZXk6IHN0cmluZztcbiAgICBzb3VyY2U6IEF1ZGlvQnVmZmVyU291cmNlTm9kZTtcbiAgICBnYWluOiBHYWluTm9kZTtcbiAgfSB8IG51bGwgPSBudWxsO1xuICBsZXQgcGVuZGluZ0JnbToge2tleTogc3RyaW5nOyBvcHRzOiBCZ21QbGF5T3B0aW9uc30gfCBudWxsID0gbnVsbDtcbiAgbGV0IGxvYWRpbmdCZ21LZXk6IHN0cmluZyB8IG51bGwgPSBudWxsO1xuICBsZXQgYmdtR2VuZXJhdGlvbiA9IDA7XG5cbiAgaWYgKG11dGVTdG9yYWdlS2V5KSB7XG4gICAgdm9pZCByZWFkU2F2ZWRNdXRlKG11dGVTdG9yYWdlS2V5KS50aGVuKChzYXZlZCkgPT4ge1xuICAgICAgaWYgKCFkaXNwb3NlZCAmJiAhbXV0ZUV4cGxpY2l0bHlTZXQgJiYgc2F2ZWQgIT09IG51bGwpIHtcbiAgICAgICAgbXV0ZWQgPSBzYXZlZDtcbiAgICAgICAgc3luY0dhaW5zKCk7XG4gICAgICB9XG4gICAgfSk7XG4gIH1cblxuICBmdW5jdGlvbiBzeW5jR2FpbnMoKTogdm9pZCB7XG4gICAgaWYgKG1hc3RlckdhaW4pIG1hc3RlckdhaW4uZ2Fpbi52YWx1ZSA9IG11dGVkID8gMCA6IDE7XG4gICAgaWYgKGJnbUdhaW4pIGJnbUdhaW4uZ2Fpbi52YWx1ZSA9IGJnbVZvbHVtZTtcbiAgICBpZiAoc2Z4R2Fpbikgc2Z4R2Fpbi5nYWluLnZhbHVlID0gc2Z4Vm9sdW1lO1xuICB9XG5cbiAgZnVuY3Rpb24gZW5zdXJlQ29udGV4dCgpOiBBdWRpb0NvbnRleHQgfCBudWxsIHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgIGlmIChjdHgpIHJldHVybiBjdHg7XG4gICAgY29uc3QgY3RvciA9XG4gICAgICBvcHRpb25zLmNyZWF0ZUNvbnRleHQgPz9cbiAgICAgICgoKSA9PiB7XG4gICAgICAgIGNvbnN0IEF1ZGlvQ3R4ID1cbiAgICAgICAgICBnbG9iYWxUaGlzLkF1ZGlvQ29udGV4dCA/P1xuICAgICAgICAgIChnbG9iYWxUaGlzIGFzIHt3ZWJraXRBdWRpb0NvbnRleHQ/OiB0eXBlb2YgQXVkaW9Db250ZXh0fSlcbiAgICAgICAgICAgIC53ZWJraXRBdWRpb0NvbnRleHQ7XG4gICAgICAgIGlmICghQXVkaW9DdHgpIHRocm93IG5ldyBFcnJvcignQXVkaW9Db250ZXh0IHVuYXZhaWxhYmxlJyk7XG4gICAgICAgIHJldHVybiBuZXcgQXVkaW9DdHgoKTtcbiAgICAgIH0pO1xuICAgIHRyeSB7XG4gICAgICBjdHggPSBjdG9yKCk7XG4gICAgICBtYXN0ZXJHYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIGJnbUdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgc2Z4R2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBiZ21HYWluLmNvbm5lY3QobWFzdGVyR2Fpbik7XG4gICAgICBzZnhHYWluLmNvbm5lY3QobWFzdGVyR2Fpbik7XG4gICAgICBtYXN0ZXJHYWluLmNvbm5lY3QoY3R4LmRlc3RpbmF0aW9uKTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgcmV0dXJuIGN0eDtcbiAgICB9IGNhdGNoIHtcbiAgICAgIGN0eCA9IG51bGw7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiBmZXRjaEJ5dGVzKHVybDogc3RyaW5nIHwgVVJMKTogUHJvbWlzZTxBcnJheUJ1ZmZlciB8IG51bGw+IHtcbiAgICB0cnkge1xuICAgICAgLy8gUGxhaW4gc3RyaW5nIGZldGNoKCkgd29ya3MgaW5zaWRlIHRoZSBibG9iOiBwcmV2aWV3IGlmcmFtZSBicmlkZ2UuXG4gICAgICBjb25zdCByZXMgPSBhd2FpdCBmZXRjaChTdHJpbmcodXJsKSk7XG4gICAgICBpZiAoIXJlcy5vaykgcmV0dXJuIG51bGw7XG4gICAgICByZXR1cm4gYXdhaXQgcmVzLmFycmF5QnVmZmVyKCk7XG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiByZXNvbHZlQnVmZmVyKGtleU9yVXJsOiBzdHJpbmcpOiBQcm9taXNlPEF1ZGlvQnVmZmVyIHwgbnVsbD4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgY29uc3QgY2FjaGVkID0gZGVjb2RlZC5nZXQoa2V5T3JVcmwpO1xuICAgIGlmIChjYWNoZWQpIHJldHVybiBjYWNoZWQ7XG4gICAgY29uc3QgaW5mbGlnaHQgPSBwZW5kaW5nRGVjb2Rlcy5nZXQoa2V5T3JVcmwpO1xuICAgIGlmIChpbmZsaWdodCkgcmV0dXJuIGluZmxpZ2h0O1xuXG4gICAgY29uc3QgdGFzayA9IChhc3luYyAoKSA9PiB7XG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBwZW5kaW5nTG9hZCA9IHBlbmRpbmdMb2Fkcy5nZXQoa2V5T3JVcmwpO1xuICAgICAgICBpZiAocGVuZGluZ0xvYWQpIHtcbiAgICAgICAgICBhd2FpdCBwZW5kaW5nTG9hZDtcbiAgICAgICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICAgIGNvbnN0IGFmdGVyTG9hZCA9IGRlY29kZWQuZ2V0KGtleU9yVXJsKTtcbiAgICAgICAgICBpZiAoYWZ0ZXJMb2FkKSByZXR1cm4gYWZ0ZXJMb2FkO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgICAgICBpZiAoIWF1ZGlvQ3R4KSByZXR1cm4gbnVsbDtcbiAgICAgICAgbGV0IGJ5dGVzID0gcmF3Qnl0ZXMuZ2V0KGtleU9yVXJsKTtcbiAgICAgICAgaWYgKCFieXRlcykge1xuICAgICAgICAgIGlmIChyZWdpc3RlcmVkS2V5cy5oYXMoa2V5T3JVcmwpKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICBjb25zdCBmZXRjaGVkID0gYXdhaXQgZmV0Y2hCeXRlcyhrZXlPclVybCk7XG4gICAgICAgICAgaWYgKCFmZXRjaGVkIHx8IGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICBieXRlcyA9IGZldGNoZWQ7XG4gICAgICAgIH1cbiAgICAgICAgLy8gU2xpY2Ugc28gZGVjb2RlQXVkaW9EYXRhIGRldGFjaGluZyB0aGUgYnVmZmVyIGRvZXMgbm90IGNvcnJ1cHQgY2FjaGUuXG4gICAgICAgIGNvbnN0IGJ1ZiA9IGF3YWl0IGF1ZGlvQ3R4LmRlY29kZUF1ZGlvRGF0YShieXRlcy5zbGljZSgwKSk7XG4gICAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgIHJhd0J5dGVzLmRlbGV0ZShrZXlPclVybCk7XG4gICAgICAgIGRlY29kZWQuc2V0KGtleU9yVXJsLCBidWYpO1xuICAgICAgICByZXR1cm4gYnVmO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJhd0J5dGVzLmRlbGV0ZShrZXlPclVybCk7XG4gICAgICAgIHJldHVybiBudWxsO1xuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcGVuZGluZ0RlY29kZXMuZGVsZXRlKGtleU9yVXJsKTtcbiAgICAgIH1cbiAgICB9KSgpO1xuICAgIHBlbmRpbmdEZWNvZGVzLnNldChrZXlPclVybCwgdGFzayk7XG4gICAgcmV0dXJuIHRhc2s7XG4gIH1cblxuICBmdW5jdGlvbiBzdG9wQmdtKGZhZGVNcyA9IDApOiB2b2lkIHtcbiAgICBiZ21HZW5lcmF0aW9uKys7XG4gICAgcGVuZGluZ0JnbSA9IG51bGw7XG4gICAgbG9hZGluZ0JnbUtleSA9IG51bGw7XG4gICAgaWYgKCFjdXJyZW50QmdtKSByZXR1cm47XG4gICAgY29uc3QgYWN0aXZlID0gY3VycmVudEJnbTtcbiAgICBjdXJyZW50QmdtID0gbnVsbDtcbiAgICB0cnkge1xuICAgICAgaWYgKGZhZGVNcyA+IDAgJiYgY3R4ICYmIGFjdGl2ZS5nYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUpIHtcbiAgICAgICAgY29uc3QgdCA9IGN0eC5jdXJyZW50VGltZTtcbiAgICAgICAgYWN0aXZlLmdhaW4uZ2Fpbi5jYW5jZWxTY2hlZHVsZWRWYWx1ZXM/Lih0KTtcbiAgICAgICAgYWN0aXZlLmdhaW4uZ2Fpbi5zZXRWYWx1ZUF0VGltZT8uKGFjdGl2ZS5nYWluLmdhaW4udmFsdWUsIHQpO1xuICAgICAgICBhY3RpdmUuZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKDAsIHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgICAgYWN0aXZlLnNvdXJjZS5zdG9wKHQgKyBmYWRlTXMgLyAxMDAwKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGFjdGl2ZS5zb3VyY2Uuc3RvcCgpO1xuICAgICAgfVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gU291cmNlIG1heSBhbHJlYWR5IGhhdmUgZW5kZWQuXG4gICAgfVxuICB9XG5cbiAgZnVuY3Rpb24gc3RhcnRCZ21Ob3coa2V5OiBzdHJpbmcsIG9wdHM6IEJnbVBsYXlPcHRpb25zLCBnZW46IG51bWJlcik6IHZvaWQge1xuICAgIGxvYWRpbmdCZ21LZXkgPSBrZXk7XG4gICAgdm9pZCByZXNvbHZlQnVmZmVyKGtleSkudGhlbigoYnVmZmVyKSA9PiB7XG4gICAgICBpZiAoZ2VuID09PSBiZ21HZW5lcmF0aW9uICYmIGxvYWRpbmdCZ21LZXkgPT09IGtleSkge1xuICAgICAgICBsb2FkaW5nQmdtS2V5ID0gbnVsbDtcbiAgICAgIH1cbiAgICAgIGlmIChkaXNwb3NlZCB8fCBnZW4gIT09IGJnbUdlbmVyYXRpb24gfHwgIWJ1ZmZlciB8fCAhY3R4IHx8ICFiZ21HYWluKSB7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGlmIChjdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICAgIHBlbmRpbmdCZ20gPSB7a2V5LCBvcHRzfTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgY29uc3Qgc291cmNlID0gY3R4LmNyZWF0ZUJ1ZmZlclNvdXJjZSgpO1xuICAgICAgY29uc3QgZ2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBjb25zdCB0YXJnZXRWb2wgPSBjbGFtcDAxKG9wdHMudm9sdW1lID8/IDEpO1xuICAgICAgc291cmNlLmJ1ZmZlciA9IGJ1ZmZlcjtcbiAgICAgIHNvdXJjZS5sb29wID0gb3B0cy5sb29wID8/IHRydWU7XG4gICAgICBzb3VyY2UuY29ubmVjdChnYWluKTtcbiAgICAgIGdhaW4uY29ubmVjdChiZ21HYWluKTtcbiAgICAgIGNvbnN0IGZhZGVNcyA9IE1hdGgubWF4KDAsIG9wdHMuZmFkZU1zID8/IDApO1xuICAgICAgaWYgKGZhZGVNcyA+IDAgJiYgZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKSB7XG4gICAgICAgIGNvbnN0IHQgPSBjdHguY3VycmVudFRpbWU7XG4gICAgICAgIGdhaW4uZ2Fpbi5zZXRWYWx1ZUF0VGltZT8uKDAsIHQpO1xuICAgICAgICBnYWluLmdhaW4ubGluZWFyUmFtcFRvVmFsdWVBdFRpbWUodGFyZ2V0Vm9sLCB0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBnYWluLmdhaW4udmFsdWUgPSB0YXJnZXRWb2w7XG4gICAgICB9XG4gICAgICBzb3VyY2Uub25lbmRlZCA9ICgpID0+IHtcbiAgICAgICAgaWYgKGN1cnJlbnRCZ20/LnNvdXJjZSA9PT0gc291cmNlKSB7XG4gICAgICAgICAgY3VycmVudEJnbSA9IG51bGw7XG4gICAgICAgIH1cbiAgICAgIH07XG4gICAgICBzb3VyY2Uuc3RhcnQoKTtcbiAgICAgIGN1cnJlbnRCZ20gPSB7a2V5LCBzb3VyY2UsIGdhaW59O1xuICAgIH0pO1xuICB9XG5cbiAgZnVuY3Rpb24gcGxheUJnbShrZXlPclVybDogc3RyaW5nLCBvcHRzOiBCZ21QbGF5T3B0aW9ucyA9IHt9KTogdm9pZCB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm47XG4gICAgaWYgKGN1cnJlbnRCZ20/LmtleSA9PT0ga2V5T3JVcmwgfHwgbG9hZGluZ0JnbUtleSA9PT0ga2V5T3JVcmwpIHJldHVybjtcbiAgICBzdG9wQmdtKG9wdHMuZmFkZU1zID8/IDApO1xuICAgIGNvbnN0IGdlbiA9ICsrYmdtR2VuZXJhdGlvbjtcbiAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICBpZiAoIWF1ZGlvQ3R4IHx8IGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgcGVuZGluZ0JnbSA9IHtrZXk6IGtleU9yVXJsLCBvcHRzfTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgc3RhcnRCZ21Ob3coa2V5T3JVcmwsIG9wdHMsIGdlbik7XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiB1bmxvY2soKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm47XG4gICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgaWYgKCFhdWRpb0N0eCkgcmV0dXJuO1xuICAgIGlmIChhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IGF1ZGlvQ3R4LnJlc3VtZSgpO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKGF1ZGlvQ3R4LnN0YXRlID09PSAncnVubmluZycpIHtcbiAgICAgIGFib3J0LmFib3J0KCk7XG4gICAgICBpZiAocGVuZGluZ0JnbSAmJiAhZGlzcG9zZWQpIHtcbiAgICAgICAgY29uc3Qge2tleSwgb3B0c30gPSBwZW5kaW5nQmdtO1xuICAgICAgICBwZW5kaW5nQmdtID0gbnVsbDtcbiAgICAgICAgc3RhcnRCZ21Ob3coa2V5LCBvcHRzLCBiZ21HZW5lcmF0aW9uKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBjb25zdCBhYm9ydCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3Qgd2luID0gKGdsb2JhbFRoaXMgYXMge3dpbmRvdz86IFdpbmRvd30pLndpbmRvdztcbiAgaWYgKHdpbj8uYWRkRXZlbnRMaXN0ZW5lcikge1xuICAgIGNvbnN0IG9uR2VzdHVyZSA9ICgpID0+IHtcbiAgICAgIHZvaWQgdW5sb2NrKCk7XG4gICAgfTtcbiAgICB3aW4uYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCBvbkdlc3R1cmUsIHtzaWduYWw6IGFib3J0LnNpZ25hbH0pO1xuICAgIHdpbi5hZGRFdmVudExpc3RlbmVyKCdrZXlkb3duJywgb25HZXN0dXJlLCB7c2lnbmFsOiBhYm9ydC5zaWduYWx9KTtcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgZ2V0IGNvbnRleHQoKSB7XG4gICAgICByZXR1cm4gY3R4O1xuICAgIH0sXG4gICAgZ2V0IGJnbUdhaW4oKSB7XG4gICAgICByZXR1cm4gYmdtR2FpbjtcbiAgICB9LFxuICAgIGdldCBzZnhHYWluKCkge1xuICAgICAgcmV0dXJuIHNmeEdhaW47XG4gICAgfSxcbiAgICB1bmxvY2ssXG4gICAgYXN5bmMgbG9hZCh0cmFja3MpIHtcbiAgICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuIHtsb2FkZWQ6IFtdLCBmYWlsZWQ6IE9iamVjdC5rZXlzKHRyYWNrcyl9O1xuICAgICAgY29uc3QgbG9hZGVkOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgY29uc3QgZmFpbGVkOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgICAgIE9iamVjdC5lbnRyaWVzKHRyYWNrcykubWFwKChba2V5LCB1cmxdKSA9PiB7XG4gICAgICAgICAgcmVnaXN0ZXJlZEtleXMuYWRkKGtleSk7XG4gICAgICAgICAgY29uc3QgdGFzayA9IChhc3luYyAoKSA9PiB7XG4gICAgICAgICAgICBjb25zdCBieXRlcyA9IGF3YWl0IGZldGNoQnl0ZXModXJsKTtcbiAgICAgICAgICAgIGlmICghYnl0ZXMgfHwgZGlzcG9zZWQpIHtcbiAgICAgICAgICAgICAgZmFpbGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgaWYgKGN0eCkge1xuICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIGNvbnN0IGJ1ZiA9IGF3YWl0IGN0eC5kZWNvZGVBdWRpb0RhdGEoYnl0ZXMuc2xpY2UoMCkpO1xuICAgICAgICAgICAgICAgIGlmIChkaXNwb3NlZCkge1xuICAgICAgICAgICAgICAgICAgZmFpbGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgZGVjb2RlZC5zZXQoa2V5LCBidWYpO1xuICAgICAgICAgICAgICAgIGxvYWRlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICB9IGNhdGNoIHtcbiAgICAgICAgICAgICAgICBmYWlsZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgcmF3Qnl0ZXMuc2V0KGtleSwgYnl0ZXMpO1xuICAgICAgICAgICAgbG9hZGVkLnB1c2goa2V5KTtcbiAgICAgICAgICB9KSgpO1xuICAgICAgICAgIGNvbnN0IHRyYWNrZWQgPSB0YXNrLmZpbmFsbHkoKCkgPT4ge1xuICAgICAgICAgICAgaWYgKHBlbmRpbmdMb2Fkcy5nZXQoa2V5KSA9PT0gdHJhY2tlZCkge1xuICAgICAgICAgICAgICBwZW5kaW5nTG9hZHMuZGVsZXRlKGtleSk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfSk7XG4gICAgICAgICAgcGVuZGluZ0xvYWRzLnNldChrZXksIHRyYWNrZWQpO1xuICAgICAgICAgIHJldHVybiB0cmFja2VkO1xuICAgICAgICB9KSxcbiAgICAgICk7XG4gICAgICByZXR1cm4ge2xvYWRlZCwgZmFpbGVkfTtcbiAgICB9LFxuICAgIHBsYXlCZ20sXG4gICAgc3RvcEJnbSxcbiAgICBwbGF5U2Z4KGtleU9yVXJsLCBvcHRzID0ge30pIHtcbiAgICAgIGlmIChkaXNwb3NlZCB8fCBtdXRlZCkgcmV0dXJuO1xuICAgICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgICBpZiAoIWF1ZGlvQ3R4IHx8IGF1ZGlvQ3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJyB8fCAhc2Z4R2FpbikgcmV0dXJuO1xuICAgICAgY29uc3QgbWluR2FwID0gb3B0cy5taW5HYXBNcyA/PyBkZWZhdWx0U2Z4TWluR2FwTXM7XG4gICAgICBjb25zdCB0ID0gbm93KCk7XG4gICAgICBjb25zdCBwcmV2ID0gbGFzdFNmeEF0LmdldChrZXlPclVybCk7XG4gICAgICBpZiAobWluR2FwID4gMCAmJiBwcmV2ICE9PSB1bmRlZmluZWQgJiYgdCAtIHByZXYgPCBtaW5HYXApIHJldHVybjtcbiAgICAgIGxhc3RTZnhBdC5zZXQoa2V5T3JVcmwsIHQpO1xuXG4gICAgICB2b2lkIHJlc29sdmVCdWZmZXIoa2V5T3JVcmwpLnRoZW4oKGJ1ZmZlcikgPT4ge1xuICAgICAgICBpZiAoZGlzcG9zZWQgfHwgbXV0ZWQgfHwgIWJ1ZmZlciB8fCAhY3R4IHx8ICFzZnhHYWluKSByZXR1cm47XG4gICAgICAgIGNvbnN0IHNvdXJjZSA9IGN0eC5jcmVhdGVCdWZmZXJTb3VyY2UoKTtcbiAgICAgICAgY29uc3QgZ2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICAgIHNvdXJjZS5idWZmZXIgPSBidWZmZXI7XG4gICAgICAgIGNvbnN0IGJhc2VSYXRlID0gb3B0cy5yYXRlID8/IDE7XG4gICAgICAgIGNvbnN0IGppdHRlciA9IG9wdHMuaml0dGVyID8/IDA7XG4gICAgICAgIGlmIChzb3VyY2UucGxheWJhY2tSYXRlKSB7XG4gICAgICAgICAgc291cmNlLnBsYXliYWNrUmF0ZS52YWx1ZSA9XG4gICAgICAgICAgICBqaXR0ZXIgPiAwXG4gICAgICAgICAgICAgID8gTWF0aC5tYXgoMC4yNSwgYmFzZVJhdGUgKyAoTWF0aC5yYW5kb20oKSAqIDIgLSAxKSAqIGppdHRlcilcbiAgICAgICAgICAgICAgOiBiYXNlUmF0ZTtcbiAgICAgICAgfVxuICAgICAgICBnYWluLmdhaW4udmFsdWUgPSBjbGFtcDAxKG9wdHMudm9sdW1lID8/IDEpO1xuICAgICAgICBzb3VyY2UuY29ubmVjdChnYWluKTtcbiAgICAgICAgZ2Fpbi5jb25uZWN0KHNmeEdhaW4pO1xuICAgICAgICBzb3VyY2Uuc3RhcnQoKTtcbiAgICAgIH0pO1xuICAgIH0sXG4gICAgc2V0TXV0ZWQobmV4dCkge1xuICAgICAgbXV0ZUV4cGxpY2l0bHlTZXQgPSB0cnVlO1xuICAgICAgbXV0ZWQgPSBCb29sZWFuKG5leHQpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHdyaXRlU2F2ZWRNdXRlKG11dGVTdG9yYWdlS2V5LCBtdXRlZCk7XG4gICAgfSxcbiAgICB0b2dnbGVNdXRlKCkge1xuICAgICAgbXV0ZUV4cGxpY2l0bHlTZXQgPSB0cnVlO1xuICAgICAgbXV0ZWQgPSAhbXV0ZWQ7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIGlmIChtdXRlU3RvcmFnZUtleSkgd3JpdGVTYXZlZE11dGUobXV0ZVN0b3JhZ2VLZXksIG11dGVkKTtcbiAgICAgIHJldHVybiBtdXRlZDtcbiAgICB9LFxuICAgIGlzTXV0ZWQ6ICgpID0+IG11dGVkLFxuICAgIHNldEJnbVZvbHVtZSh2b2x1bWUpIHtcbiAgICAgIGJnbVZvbHVtZSA9IGNsYW1wMDEodm9sdW1lKTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgIH0sXG4gICAgc2V0U2Z4Vm9sdW1lKHZvbHVtZSkge1xuICAgICAgc2Z4Vm9sdW1lID0gY2xhbXAwMSh2b2x1bWUpO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgfSxcbiAgICBkaXNwb3NlKCkge1xuICAgICAgZGlzcG9zZWQgPSB0cnVlO1xuICAgICAgc3RvcEJnbSgpO1xuICAgICAgYWJvcnQuYWJvcnQoKTtcbiAgICAgIGNvbnN0IHRvQ2xvc2UgPSBjdHg7XG4gICAgICBjdHggPSBudWxsO1xuICAgICAgbWFzdGVyR2FpbiA9IG51bGw7XG4gICAgICBiZ21HYWluID0gbnVsbDtcbiAgICAgIHNmeEdhaW4gPSBudWxsO1xuICAgICAgdm9pZCB0b0Nsb3NlPy5jbG9zZT8uKCkuY2F0Y2goKCkgPT4ge30pO1xuICAgIH0sXG4gIH07XG59XG4iLCAiaW1wb3J0IHtcbiAgRW5lbXlUZW1wbGF0ZSxcbiAgR2Vhckl0ZW1EZWYsXG4gIEdlYXJTbG90LFxuICBNb3VudERlZixcbiAgTW91bnRJZCxcbiAgUGV0U25hY2tEZWYsXG4gIFBldFNuYWNrSWQsXG4gIFBsYXllclByb2dyZXNzaW9uLFxuICBRdWVzdERlZixcbiAgUXVlc3RQcm9ncmVzcyxcbiAgUmVhbG1JZCxcbiAgU2Nob29sSWQsXG4gIFNwZWxsQ2FyZERlZixcbiAgV2l6YXJkQ3VzdG9taXphdGlvbixcbn0gZnJvbSAnLi90eXBlcyc7XG5cbmV4cG9ydCBjb25zdCBTQ0hPT0xfSU5GTzogUmVjb3JkPFxuICBTY2hvb2xJZCxcbiAgeyBuYW1lOiBzdHJpbmc7IGNvbG9yOiBzdHJpbmc7IGhleDogbnVtYmVyOyBtb3R0bzogc3RyaW5nOyBiYWRnZTogc3RyaW5nIH1cbj4gPSB7XG4gIGVtYmVyOiB7XG4gICAgbmFtZTogJ0VtYmVyJyxcbiAgICBjb2xvcjogJyNmZjZiMzUnLFxuICAgIGhleDogMHhmZjZiMzUsXG4gICAgbW90dG86ICdCbGF6aW5nIGJ1cnN0cyAmIHNlYXJpbmcgZmxhbWUnLFxuICAgIGJhZGdlOiAnRW1iZXInLFxuICB9LFxuICBmcm9zdDoge1xuICAgIG5hbWU6ICdGcm9zdCcsXG4gICAgY29sb3I6ICcjNGNjOWYwJyxcbiAgICBoZXg6IDB4NGNjOWYwLFxuICAgIG1vdHRvOiAnR2xhY2lhbCB3YXJkcyAmIHBpZXJjaW5nIGljZScsXG4gICAgYmFkZ2U6ICdGcm9zdCcsXG4gIH0sXG4gIHRlbXBlc3Q6IHtcbiAgICBuYW1lOiAnVGVtcGVzdCcsXG4gICAgY29sb3I6ICcjYjM2NmZmJyxcbiAgICBoZXg6IDB4YjM2NmZmLFxuICAgIG1vdHRvOiAnSGlnaC12b2x0YWdlIHN0b3JtIHN1cmdlcycsXG4gICAgYmFkZ2U6ICdUZW1wZXN0JyxcbiAgfSxcbiAgdmVyZGFudDoge1xuICAgIG5hbWU6ICdWZXJkYW50JyxcbiAgICBjb2xvcjogJyM0YWRlODAnLFxuICAgIGhleDogMHg0YWRlODAsXG4gICAgbW90dG86ICdMaXZpbmcgdGhvcm5zICYgc29vdGhpbmcgYmxvb21zJyxcbiAgICBiYWRnZTogJ1ZlcmRhbnQnLFxuICB9LFxuICBhc3RyYWw6IHtcbiAgICBuYW1lOiAnQXN0cmFsJyxcbiAgICBjb2xvcjogJyNmNGNjNmMnLFxuICAgIGhleDogMHhmNGNjNmMsXG4gICAgbW90dG86ICdVbml2ZXJzYWwgc3BpcmUgc29yY2VyeScsXG4gICAgYmFkZ2U6ICdBc3RyYWwnLFxuICB9LFxufTtcblxuZXhwb3J0IGNvbnN0IFJPQkVfUEFMRVRURVMgPSBbXG4gIHsgbmFtZTogJ0NvYmFsdCcsIGNvbG9yOiAnIzJiNDdhOCcgfSxcbiAgeyBuYW1lOiAnQ3JpbXNvbicsIGNvbG9yOiAnIzllMjYzNCcgfSxcbiAgeyBuYW1lOiAnRW1lcmFsZCcsIGNvbG9yOiAnIzFmN2E0YycgfSxcbiAgeyBuYW1lOiAnQW1ldGh5c3QnLCBjb2xvcjogJyM2NDMyOTknIH0sXG4gIHsgbmFtZTogJ09ic2lkaWFuJywgY29sb3I6ICcjMmMyOTNkJyB9LFxuICB7IG5hbWU6ICdTb2xhcicsIGNvbG9yOiAnI2I1NmUxZCcgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBTS0lOX1RPTkVTID0gWycjZjJjOWE2JywgJyNlMGFiODInLCAnI2M0OGE2MicsICcjOGY1ZDNlJywgJyM1OTM3MjQnXTtcbmV4cG9ydCBjb25zdCBIQUlSX0NPTE9SUyA9IFsnIzNiMjQxNicsICcjMWMxODI0JywgJyNjOTkzM2MnLCAnIzljMzYyMScsICcjZDhkZWU5J107XG5cbmV4cG9ydCBjb25zdCBERUZBVUxUX0NVU1RPTUlaQVRJT046IFdpemFyZEN1c3RvbWl6YXRpb24gPSB7XG4gIG5hbWU6ICdBZXRoZXJOb3ZpY2UnLFxuICBzY2hvb2w6ICdlbWJlcicsXG4gIHJvYmVDb2xvcjogJyMyYjQ3YTgnLFxuICBoYXRTdHlsZTogJ3BvaW50ZWQnLFxuICB3ZWFwb25TdHlsZTogJ3N0YWZmJyxcbiAgc2tpbkNvbG9yOiAnI2YyYzlhNicsXG4gIGhhaXJDb2xvcjogJyMzYjI0MTYnLFxufTtcblxuZXhwb3J0IGNvbnN0IFBFVF9TTkFDS1M6IFBldFNuYWNrRGVmW10gPSBbXG4gIHtcbiAgICBpZDogJ3N0YXJfYmVycnknLFxuICAgIG5hbWU6ICdTdGFybGlnaHQgQmVycnknLFxuICAgIHJhcml0eTogJ0NvbW1vbicsXG4gICAgY29zdEdvbGQ6IDI1LFxuICAgIHhwQm9udXM6IDM1LFxuICAgIHBvd2VyR2FpbjogMSxcbiAgICBndWFyZEdhaW46IDEsXG4gICAgY3JpdEdhaW46IDEsXG4gICAgcGlwR2FpbjogMCxcbiAgICBkZXNjcmlwdGlvbjogJ1N3ZWV0IGx1bWlub3VzIGJlcnJpZXMgdGhhdCBncmFudCBzdGVhZHkgUGV0IFhQIGFuZCBiYWxhbmNlZCBQb3dlciwgR3VhcmQsIGFuZCBDcml0LicsXG4gICAgY29sb3I6ICcjMzhiZGY4JyxcbiAgfSxcbiAge1xuICAgIGlkOiAnZW1iZXJfYmlzY3VpdCcsXG4gICAgbmFtZTogJ0VtYmVyIEJpc2N1aXQnLFxuICAgIHJhcml0eTogJ0FyY2FuZScsXG4gICAgY29zdEdvbGQ6IDU1LFxuICAgIHhwQm9udXM6IDcyLFxuICAgIHBvd2VyR2FpbjogMixcbiAgICBndWFyZEdhaW46IDEsXG4gICAgY3JpdEdhaW46IDIsXG4gICAgcGlwR2FpbjogMSxcbiAgICBkZXNjcmlwdGlvbjogJ1NwaWNlZCBoZWFydGgtYmFrZWQgdHJlYXRzIHRoYXQgc3VwZXJjaGFyZ2Ugb2ZmZW5zaXZlIFBvd2VyLCBDcml0LCBhbmQgUGlwIE1hc3RlcnkuJyxcbiAgICBjb2xvcjogJyNmZjZiMzUnLFxuICB9LFxuICB7XG4gICAgaWQ6ICdhZXRoZXJfdGFydCcsXG4gICAgbmFtZTogJ0FldGhlciBUYXJ0JyxcbiAgICByYXJpdHk6ICdNeXRoaWMnLFxuICAgIGNvc3RHb2xkOiAxMTAsXG4gICAgeHBCb251czogMTM1LFxuICAgIHBvd2VyR2FpbjogMyxcbiAgICBndWFyZEdhaW46IDMsXG4gICAgY3JpdEdhaW46IDIsXG4gICAgcGlwR2FpbjogMixcbiAgICBkZXNjcmlwdGlvbjogJ0V4cXVpc2l0ZSBzcGlyZS1pbmZ1c2VkIGRlbGljYWN5IGdyYW50aW5nIG1hc3NpdmUgUGV0IFhQIGFuZCBtYWpvciBwZXJtYW5lbnQgc3RhdCBib29zdHMuJyxcbiAgICBjb2xvcjogJyNmNGNjNmMnLFxuICB9LFxuXTtcblxuZXhwb3J0IGNvbnN0IFBFVF9TTkFDS19NQVA6IFJlY29yZDxQZXRTbmFja0lkLCBQZXRTbmFja0RlZj4gPSBPYmplY3QuZnJvbUVudHJpZXMoXG4gIFBFVF9TTkFDS1MubWFwKChzKSA9PiBbcy5pZCwgc10pXG4pIGFzIFJlY29yZDxQZXRTbmFja0lkLCBQZXRTbmFja0RlZj47XG5cbmV4cG9ydCBjb25zdCBNT1VOVF9ERUZTOiBNb3VudERlZltdID0gW1xuICB7XG4gICAgaWQ6ICdmbHlpbmdfY2FycGV0JyxcbiAgICBuYW1lOiAnQXN0cmFsIEZseWluZyBDYXJwZXQnLFxuICAgIG1vZGVsTmFtZTogJ01vdW50Q2FycGV0JyxcbiAgICBjYXRlZ29yeTogJ0hvdmVyaW5nIEFydGlmYWN0JyxcbiAgICBzcGVlZE11bHRpcGxpZXI6IDEuNTUsXG4gICAganVtcEJvb3N0OiAwLjQsXG4gICAgcmlkZXJIZWlnaHQ6IDAuNjgsXG4gICAgdHJhaWxDb2xvcjogMHhmNGNjNmMsXG4gICAgZGVzY3JpcHRpb246ICdBbiBvcm5hdGUgZW5jaGFudGVkIHJ1ZyB3b3ZlbiB3aXRoIHNreS1ydW5lcy4gSG92ZXJzIHNtb290aGx5IGFib3ZlIHRoZSBncm91bmQgYXQgKzU1JSBzcGVlZC4nLFxuICB9LFxuICB7XG4gICAgaWQ6ICdhc3RyYWxfc3RhZycsXG4gICAgbmFtZTogJ1N0YXJsaWdodCBTdGFnJyxcbiAgICBtb2RlbE5hbWU6ICdNb3VudFN0YWcnLFxuICAgIGNhdGVnb3J5OiAnRW5jaGFudGVkIEJlYXN0JyxcbiAgICBzcGVlZE11bHRpcGxpZXI6IDEuNzIsXG4gICAganVtcEJvb3N0OiAxLjMsXG4gICAgcmlkZXJIZWlnaHQ6IDEuMDgsXG4gICAgdHJhaWxDb2xvcjogMHg0Y2M5ZjAsXG4gICAgZGVzY3JpcHRpb246ICdBIGx1bWlub3VzIGNlbGVzdGlhbCBzdGFnIHdpdGggY3J5c3RhbGxpbmUgYW50bGVycy4gR2FsbG9wcyBhY3Jvc3MgcmVhbG1zIGF0ICs3MiUgc3BlZWQgd2l0aCBoaWdoZXIgbGVhcHMuJyxcbiAgICB1bmxvY2tHb2xkOiA4MCxcbiAgICB1bmxvY2tFc3NlbmNlOiAyLFxuICAgIHVubG9ja1F1ZXN0SWQ6ICdxX3N0b3JtbG9yZF92YW5ndWFyZCcsXG4gIH0sXG5dO1xuXG5leHBvcnQgY29uc3QgTU9VTlRfTUFQOiBSZWNvcmQ8TW91bnRJZCwgTW91bnREZWY+ID0gT2JqZWN0LmZyb21FbnRyaWVzKFxuICBNT1VOVF9ERUZTLm1hcCgobSkgPT4gW20uaWQsIG1dKVxuKSBhcyBSZWNvcmQ8TW91bnRJZCwgTW91bnREZWY+O1xuXG5leHBvcnQgY29uc3QgU1BFTExfQ0FSRFM6IFNwZWxsQ2FyZERlZltdID0gW1xuICAvLyA9PT09PT09PT09PT09PT09PT09PT0gRU1CRVIgU0NIT09MICgxMCBjYXJkcykgPT09PT09PT09PT09PT09PT09PT09XG4gIHtcbiAgICBpZDogJ2VtYmVyX3NwYXJrJyxcbiAgICBuYW1lOiAnRW1iZXIgU3BhcmsnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAxLFxuICAgIGFjY3VyYWN5OiA5MixcbiAgICBwb3dlcjogMzQsXG4gICAgZGVzY3JpcHRpb246ICdIdXJsIGEgc2VhcmluZyBzcGFyayBkZWFsaW5nIDM0IEVtYmVyIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdjaW5kZXJfbGFuY2UnLFxuICAgIG5hbWU6ICdDaW5kZXIgTGFuY2UnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAyLFxuICAgIGFjY3VyYWN5OiA4OCxcbiAgICBwb3dlcjogNjIsXG4gICAgZGVzY3JpcHRpb246ICdDb25qdXJlIGEgYmxhemluZyBzcGVhciBkZWFsaW5nIDYyIEVtYmVyIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdmbGFtZV9ibGFkZScsXG4gICAgbmFtZTogJ0ZsYW1lIEJsYWRlJyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDQwLFxuICAgIGRlc2NyaXB0aW9uOiAnSWduaXRlIHlvdXIgZm9jdXM6ICs0MCUgZGFtYWdlIG9uIHlvdXIgbmV4dCBhdHRhY2sgc3BlbGwuJyxcbiAgICB1bmxvY2tMZXZlbDogMixcbiAgfSxcbiAge1xuICAgIGlkOiAnc29sYXJfZmxhcmUnLFxuICAgIG5hbWU6ICdTb2xhciBGbGFyZScsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDQsXG4gICAgYWNjdXJhY3k6IDg1LFxuICAgIHBvd2VyOiAxMjgsXG4gICAgZGVzY3JpcHRpb246ICdVbmxlYXNoIGEgcmFkaWFudCBkZXRvbmF0aW9uIGRlYWxpbmcgMTI4IEVtYmVyIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdjaW5kZXJfc3dlZXAnLFxuICAgIG5hbWU6ICdDaW5kZXIgU3dlZXAnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAzLFxuICAgIGFjY3VyYWN5OiA4NixcbiAgICBwb3dlcjogNzYsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnU3dlZXAgQUxMIGVuZW1pZXMgaW4gcm9hcmluZyBlbWJlcnMgZm9yIDc2IEVtYmVyIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAzLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzZWFyaW5nX2hleCcsXG4gICAgbmFtZTogJ1NlYXJpbmcgSGV4JyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgdHlwZTogJ3RyYXAnLFxuICAgIHBpcENvc3Q6IDAsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNDUsXG4gICAgZGVzY3JpcHRpb246ICdCcmFuZCB0aGUgdGFyZ2V0IHdpdGggZmlyZTogKzQ1JSBkYW1hZ2Ugb24gdGhlIG5leHQgaGl0LicsXG4gICAgdW5sb2NrTGV2ZWw6IDMsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3Bob2VuaXhfbm92YScsXG4gICAgbmFtZTogJ1Bob2VuaXggTm92YScsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDUsXG4gICAgYWNjdXJhY3k6IDg2LFxuICAgIHBvd2VyOiAxNzUsXG4gICAgZGVzY3JpcHRpb246ICdTdW1tb24gZmllcnkgd2luZ3MgZGVhbGluZyAxNzUgRW1iZXIgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDQsXG4gIH0sXG4gIHtcbiAgICBpZDogJ21hZ21hX2J1bHdhcmsnLFxuICAgIG5hbWU6ICdNYWdtYSBCdWx3YXJrJyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgdHlwZTogJ3dhcmQnLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNjAsXG4gICAgZGVzY3JpcHRpb246ICdIYXJkZW4gbW9sdGVuIGNydXN0IGFyb3VuZCB5b3UsIHJlZHVjaW5nIHRoZSBuZXh0IGF0dGFjayBieSA2MCUuJyxcbiAgICB1bmxvY2tMZXZlbDogNSxcbiAgfSxcbiAge1xuICAgIGlkOiAnaW5mZXJub19jYXNjYWRlJyxcbiAgICBuYW1lOiAnSW5mZXJubyBDYXNjYWRlJyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNixcbiAgICBhY2N1cmFjeTogODUsXG4gICAgcG93ZXI6IDE2NSxcbiAgICBhb2U6IHRydWUsXG4gICAgZGVzY3JpcHRpb246ICdSYWluIHZvbGNhbmljIG1ldGVvcnMgdXBvbiBBTEwgZm9lcyBmb3IgMTY1IEVtYmVyIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA2LFxuICB9LFxuICB7XG4gICAgaWQ6ICdzdW5maXJlX3plbml0aCcsXG4gICAgbmFtZTogJ1N1bmZpcmUgWmVuaXRoJyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNyxcbiAgICBhY2N1cmFjeTogODgsXG4gICAgcG93ZXI6IDI2NSxcbiAgICBkZXNjcmlwdGlvbjogJ0NhbGwgZG93biBhIG1pbmlhdHVyZSBzdW4gZGVhbGluZyAyNjUgY2F0YXN0cm9waGljIEVtYmVyIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA3LFxuICB9LFxuXG4gIC8vID09PT09PT09PT09PT09PT09PT09PSBGUk9TVCBTQ0hPT0wgKDEwIGNhcmRzKSA9PT09PT09PT09PT09PT09PT09PT1cbiAge1xuICAgIGlkOiAnZnJvc3Rfc2hhcmQnLFxuICAgIG5hbWU6ICdGcm9zdCBTaGFyZCcsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDk1LFxuICAgIHBvd2VyOiAzMCxcbiAgICBkZXNjcmlwdGlvbjogJ0xhdW5jaCBhbiBpY3kgc3BsaW50ZXIgZGVhbGluZyAzMCBGcm9zdCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAnZ2xhY2llcl9sYW5jZScsXG4gICAgbmFtZTogJ0dsYWNpZXIgTGFuY2UnLFxuICAgIHNjaG9vbDogJ2Zyb3N0JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAyLFxuICAgIGFjY3VyYWN5OiA5MCxcbiAgICBwb3dlcjogNTYsXG4gICAgZGVzY3JpcHRpb246ICdJbXBhbGUgdGhlIGZvZSB3aXRoIDU2IEZyb3N0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdmcm9zdF9iYXJyaWVyJyxcbiAgICBuYW1lOiAnRnJvc3QgQmFycmllcicsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICd3YXJkJyxcbiAgICBwaXBDb3N0OiAxLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDU1LFxuICAgIGRlc2NyaXB0aW9uOiAnV2VhdmUgYSBjcnlzdGFsbGluZSB3YXJkIGFic29yYmluZyA1NSUgb2YgdGhlIG5leHQgYXR0YWNrLicsXG4gICAgdW5sb2NrTGV2ZWw6IDEsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2JsaXp6YXJkX3NwaXJlJyxcbiAgICBuYW1lOiAnQmxpenphcmQgU3BpcmUnLFxuICAgIHNjaG9vbDogJ2Zyb3N0JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA0LFxuICAgIGFjY3VyYWN5OiA4OCxcbiAgICBwb3dlcjogMTE4LFxuICAgIGRlc2NyaXB0aW9uOiAnRHJvcCBhIGZyZWV6aW5nIHNwaXJlIGRlYWxpbmcgMTE4IEZyb3N0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdyaW1lX2JsYWRlJyxcbiAgICBuYW1lOiAnUmltZSBCbGFkZScsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICdibGFkZScsXG4gICAgcGlwQ29zdDogMCxcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA0MCxcbiAgICBkZXNjcmlwdGlvbjogJ0NvYXQgeW91ciBzdGFmZiBpbiBnbGFjaWFsIHJ1bmVzOiArNDAlIG5leHQgYXR0YWNrIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdmcm9zdGJpdGVfZ2FsZScsXG4gICAgbmFtZTogJ0Zyb3N0Yml0ZSBHYWxlJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogMyxcbiAgICBhY2N1cmFjeTogOTAsXG4gICAgcG93ZXI6IDY4LFxuICAgIGFvZTogdHJ1ZSxcbiAgICBkZXNjcmlwdGlvbjogJ0JsYXN0IEFMTCBlbmVtaWVzIHdpdGggc2xpY2luZyBoYWlsIGZvciA2OCBGcm9zdCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMyxcbiAgfSxcbiAge1xuICAgIGlkOiAncGVybWFmcm9zdF90cmFwJyxcbiAgICBuYW1lOiAnUGVybWFmcm9zdCBUcmFwJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgdHlwZTogJ3RyYXAnLFxuICAgIHBpcENvc3Q6IDAsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNDUsXG4gICAgZGVzY3JpcHRpb246ICdDaGlsbCB0aGUgZm9lIGJyaXR0bGU6ICs0NSUgZGFtYWdlIHRha2VuIG9uIHRoZSBuZXh0IGhpdC4nLFxuICAgIHVubG9ja0xldmVsOiA0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdnbGFjaWFsX2ZvcnRyZXNzJyxcbiAgICBuYW1lOiAnR2xhY2lhbCBGb3J0cmVzcycsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICd3YXJkJyxcbiAgICBwaXBDb3N0OiAyLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDc1LFxuICAgIGJvbnVzSGVhbDogMzUsXG4gICAgZGVzY3JpcHRpb246ICdSYWlzZSBhIC03NSUgSWNlIFdhcmQgYW5kIHJlc3RvcmUgMzUgSGVhbHRoLicsXG4gICAgdW5sb2NrTGV2ZWw6IDUsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2F2YWxhbmNoZV9zdXJnZScsXG4gICAgbmFtZTogJ0F2YWxhbmNoZSBTdXJnZScsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDYsXG4gICAgYWNjdXJhY3k6IDg4LFxuICAgIHBvd2VyOiAxNTIsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnQnVyeSBBTEwgZW5lbWllcyBiZW5lYXRoIGEgZ2xhY2llciBmb3IgMTUyIEZyb3N0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA2LFxuICB9LFxuICB7XG4gICAgaWQ6ICdhYnNvbHV0ZV96ZXJvJyxcbiAgICBuYW1lOiAnQWJzb2x1dGUgWmVybycsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDcsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiAyNDAsXG4gICAgYm9udXNXYXJkOiA0NSxcbiAgICBkZXNjcmlwdGlvbjogJ0RlYWwgMjQwIEZyb3N0IGRhbWFnZSBhbmQgZm9ybSBhIC00NSUgRnJvc3QgV2FyZC4nLFxuICAgIHVubG9ja0xldmVsOiA3LFxuICB9LFxuXG4gIC8vID09PT09PT09PT09PT09PT09PT09PSBURU1QRVNUIFNDSE9PTCAoMTAgY2FyZHMpID09PT09PT09PT09PT09PT09PT09PVxuICB7XG4gICAgaWQ6ICd2b2x0X2pvbHQnLFxuICAgIG5hbWU6ICdWb2x0IEpvbHQnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDg0LFxuICAgIHBvd2VyOiA0MCxcbiAgICBkZXNjcmlwdGlvbjogJ0NyYWNrbGluZyBib2x0IGRlYWxpbmcgNDAgVGVtcGVzdCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAnZ2FsZV9zdHJpa2UnLFxuICAgIG5hbWU6ICdHYWxlIFN0cmlrZScsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogMixcbiAgICBhY2N1cmFjeTogODIsXG4gICAgcG93ZXI6IDcyLFxuICAgIGRlc2NyaXB0aW9uOiAnRmllcmNlIHN0b3JtIGJsYXN0IGRlYWxpbmcgNzIgVGVtcGVzdCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAndGh1bmRlcl9jcmVzdCcsXG4gICAgbmFtZTogJ1RodW5kZXIgQ3Jlc3QnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDQsXG4gICAgYWNjdXJhY3k6IDgwLFxuICAgIHBvd2VyOiAxNDUsXG4gICAgZGVzY3JpcHRpb246ICdDYWxsIGRvd24gcm9hcmluZyBsaWdodG5pbmcgZm9yIDE0NSBUZW1wZXN0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzdG9ybV9jaGFyZ2UnLFxuICAgIG5hbWU6ICdTdG9ybSBDaGFyZ2UnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICdibGFkZScsXG4gICAgcGlwQ29zdDogMCxcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA0NSxcbiAgICBkZXNjcmlwdGlvbjogJ092ZXJjaGFyZ2UgeW91ciBuZXh0IHNwZWxsIGZvciArNDUlIGF0dGFjayBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMixcbiAgfSxcbiAge1xuICAgIGlkOiAnY2hhaW5fbGlnaHRuaW5nJyxcbiAgICBuYW1lOiAnQ2hhaW4gTGlnaHRuaW5nJyxcbiAgICBzY2hvb2w6ICd0ZW1wZXN0JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAzLFxuICAgIGFjY3VyYWN5OiA4NSxcbiAgICBwb3dlcjogODYsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnQXJjaW5nIGNyYWctYm9sdHMgaGl0IEFMTCBlbmVtaWVzIGZvciA4NiBUZW1wZXN0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAzLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzdGF0aWNfc25hcmUnLFxuICAgIG5hbWU6ICdTdGF0aWMgU25hcmUnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICd0cmFwJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDQ1LFxuICAgIGRlc2NyaXB0aW9uOiAnTWFnbmV0aXplIHRoZSB0YXJnZXQ6ICs0NSUgZGFtYWdlIG9uIHRoZSBuZXh0IGhpdC4nLFxuICAgIHVubG9ja0xldmVsOiAzLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzdG9ybV9jYXRhY2x5c20nLFxuICAgIG5hbWU6ICdTdG9ybSBDYXRhY2x5c20nLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDUsXG4gICAgYWNjdXJhY3k6IDgwLFxuICAgIHBvd2VyOiAxOTUsXG4gICAgZGVzY3JpcHRpb246ICdTaGF0dGVyIHRoZSBhcmVuYSB3aXRoIDE5NSBUZW1wZXN0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdjeWNsb25lX3ZlaWwnLFxuICAgIG5hbWU6ICdDeWNsb25lIFZlaWwnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIHR5cGU6ICd3YXJkJyxcbiAgICBwaXBDb3N0OiAxLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDU1LFxuICAgIGRyYXdDYXJkczogMSxcbiAgICBkZXNjcmlwdGlvbjogJ1NwaW4gdXAgYSAtNTUlIHdpbmQgd2FyZCBhbmQgZHJhdyAxIGV4dHJhIGNhcmQuJyxcbiAgICB1bmxvY2tMZXZlbDogNSxcbiAgfSxcbiAge1xuICAgIGlkOiAndGVtcGVzdF9tYWVsc3Ryb20nLFxuICAgIG5hbWU6ICdUZW1wZXN0IE1hZWxzdHJvbScsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNixcbiAgICBhY2N1cmFjeTogODIsXG4gICAgcG93ZXI6IDE4MCxcbiAgICBhb2U6IHRydWUsXG4gICAgZGVzY3JpcHRpb246ICdFbmd1bGYgQUxMIGZvZXMgaW4gYSB0aHVuZGVyb3VzIHZvcnRleCBmb3IgMTgwIFRlbXBlc3QgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDYsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3NreWJyZWFrZXJfd3JhdGgnLFxuICAgIG5hbWU6ICdTa3licmVha2VyIFdyYXRoJyxcbiAgICBzY2hvb2w6ICd0ZW1wZXN0JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA3LFxuICAgIGFjY3VyYWN5OiA4NCxcbiAgICBwb3dlcjogMjkwLFxuICAgIGRlc2NyaXB0aW9uOiAnU3BsaXQgdGhlIGhlYXZlbnMgd2l0aCAyOTAgZGV2YXN0YXRpbmcgVGVtcGVzdCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogOCxcbiAgfSxcblxuICAvLyA9PT09PT09PT09PT09PT09PT09PT0gVkVSREFOVCBTQ0hPT0wgKDEwIGNhcmRzKSA9PT09PT09PT09PT09PT09PT09PT1cbiAge1xuICAgIGlkOiAnYnJpYXJfYm9sdCcsXG4gICAgbmFtZTogJ0JyaWFyIEJvbHQnLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDk1LFxuICAgIHBvd2VyOiAzMCxcbiAgICBkZXNjcmlwdGlvbjogJ0xhc2ggd2l0aCBsaXZpbmcgdGhvcm5zIGRlYWxpbmcgMzAgVmVyZGFudCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAndmVyZGFudF9tZW5kJyxcbiAgICBuYW1lOiAnVmVyZGFudCBNZW5kJyxcbiAgICBzY2hvb2w6ICd2ZXJkYW50JyxcbiAgICB0eXBlOiAnaGVhbCcsXG4gICAgcGlwQ29zdDogMixcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA2OCxcbiAgICBkZXNjcmlwdGlvbjogJ0NoYW5uZWwgZW1lcmFsZCBibG9vbSB0byByZXN0b3JlIDY4IEhlYWx0aC4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzeWx2YW5fd3JhdGgnLFxuICAgIG5hbWU6ICdTeWx2YW4gV3JhdGgnLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiA4OCxcbiAgICBkZXNjcmlwdGlvbjogJ1N1bW1vbiBhbmNpZW50IHJvb3RzIGRlYWxpbmcgODggVmVyZGFudCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogMixcbiAgfSxcbiAge1xuICAgIGlkOiAndGhvcm5fYmxlc3NpbmcnLFxuICAgIG5hbWU6ICdUaG9ybiBCbGVzc2luZycsXG4gICAgc2Nob29sOiAndmVyZGFudCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDQwLFxuICAgIGRlc2NyaXB0aW9uOiAnSW5mdXNlIHlvdXIgbWFnaWMgd2l0aCB3aWxkIHZpZ29yOiArNDAlIG5leHQgYXR0YWNrIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAyLFxuICB9LFxuICB7XG4gICAgaWQ6ICdyZW5ld2FsX2Jsb29tJyxcbiAgICBuYW1lOiAnUmVuZXdhbCBCbG9vbScsXG4gICAgc2Nob29sOiAndmVyZGFudCcsXG4gICAgdHlwZTogJ2hlYWwnLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogMTE1LFxuICAgIGRlc2NyaXB0aW9uOiAnUmFkaWFudCBmb3Jlc3QgbGlnaHQgcmVzdG9yaW5nIDExNSBIZWFsdGguJyxcbiAgICB1bmxvY2tMZXZlbDogMyxcbiAgfSxcbiAge1xuICAgIGlkOiAnYnJhbWJsZV93YXZlJyxcbiAgICBuYW1lOiAnQnJhbWJsZSBXYXZlJyxcbiAgICBzY2hvb2w6ICd2ZXJkYW50JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiAzLFxuICAgIGFjY3VyYWN5OiA5MixcbiAgICBwb3dlcjogNzAsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnRXJ1cHQgcmF6b3IgdmluZXMgdW5kZXIgQUxMIGVuZW1pZXMgZm9yIDcwIFZlcmRhbnQgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDMsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3Nwb3JlX2hleCcsXG4gICAgbmFtZTogJ1Nwb3JlIEhleCcsXG4gICAgc2Nob29sOiAndmVyZGFudCcsXG4gICAgdHlwZTogJ3RyYXAnLFxuICAgIHBpcENvc3Q6IDAsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogNDAsXG4gICAgZGVzY3JpcHRpb246ICdXZWFrZW4gdGhlIGZvZSB3aXRoIGdsb3dpbmcgc3BvcmVzOiArNDAlIG5leHQgaGl0IGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiA0LFxuICB9LFxuICB7XG4gICAgaWQ6ICdpcm9uYmFya19zYW5jdHVhcnknLFxuICAgIG5hbWU6ICdJcm9uYmFyayBTYW5jdHVhcnknLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdoZWFsJyxcbiAgICBwaXBDb3N0OiA0LFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDE0NSxcbiAgICBib251c1dhcmQ6IDQ1LFxuICAgIGRlc2NyaXB0aW9uOiAnUmVzdG9yZSAxNDUgSGVhbHRoIGFuZCB3ZWF2ZSBhIC00NSUgcHJvdGVjdGl2ZSBiYXJrIHdhcmQuJyxcbiAgICB1bmxvY2tMZXZlbDogNSxcbiAgfSxcbiAge1xuICAgIGlkOiAnZWxkZXJ3b29kX3N0YW1wZWRlJyxcbiAgICBuYW1lOiAnRWxkZXJ3b29kIFN0YW1wZWRlJyxcbiAgICBzY2hvb2w6ICd2ZXJkYW50JyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA2LFxuICAgIGFjY3VyYWN5OiA5MixcbiAgICBwb3dlcjogMTU1LFxuICAgIGFvZTogdHJ1ZSxcbiAgICBkZXNjcmlwdGlvbjogJ1N1bW1vbiBmb3Jlc3Qgc3Bpcml0cyBjcnVzaGluZyBBTEwgZm9lcyBmb3IgMTU1IFZlcmRhbnQgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDYsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3dvcmxkdHJlZV9yZWJpcnRoJyxcbiAgICBuYW1lOiAnV29ybGR0cmVlIFJlYmlydGgnLFxuICAgIHNjaG9vbDogJ3ZlcmRhbnQnLFxuICAgIHR5cGU6ICdoZWFsJyxcbiAgICBwaXBDb3N0OiA1LFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDI0MCxcbiAgICBib251c1dhcmQ6IDU1LFxuICAgIGRlc2NyaXB0aW9uOiAnQ2hhbm5lbCBwcmltYWwgbGlmZSB0byByZXN0b3JlIDI0MCBIZWFsdGggYW5kIHJhaXNlIGEgLTU1JSB3YXJkLicsXG4gICAgdW5sb2NrTGV2ZWw6IDcsXG4gIH0sXG5cbiAgLy8gPT09PT09PT09PT09PT09PT09PT09IEFTVFJBTCAmIFVOSVFVRSBCT1NTIFNQRUxMUyAoMTIgY2FyZHMpID09PT09PT09PT09PT09PT09PT09PVxuICB7XG4gICAgaWQ6ICdhcmNhbmVfYmxhZGUnLFxuICAgIG5hbWU6ICdBcmNhbmUgQmxhZGUnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDM1LFxuICAgIGRlc2NyaXB0aW9uOiAnRW5jaGFudCB5b3Vyc2VsZjogKzM1JSBkYW1hZ2Ugb24geW91ciBuZXh0IGF0dGFjayBzcGVsbC4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzaGF0dGVyX2hleCcsXG4gICAgbmFtZTogJ1NoYXR0ZXIgSGV4JyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICd0cmFwJyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDM1LFxuICAgIGRlc2NyaXB0aW9uOiAnUGxhY2UgYSB0cmFwIG9uIHRoZSBmb2U6ICszNSUgZGFtYWdlIG9uIHRoZSBuZXh0IGhpdC4nLFxuICAgIHVubG9ja0xldmVsOiAxLFxuICB9LFxuICB7XG4gICAgaWQ6ICdhZWdpc193YXJkJyxcbiAgICBuYW1lOiAnQWVnaXMgV2FyZCcsXG4gICAgc2Nob29sOiAnYXN0cmFsJyxcbiAgICB0eXBlOiAnd2FyZCcsXG4gICAgcGlwQ29zdDogMCxcbiAgICBhY2N1cmFjeTogMTAwLFxuICAgIHBvd2VyOiA0NSxcbiAgICBkZXNjcmlwdGlvbjogJ1JhaXNlIGEgc2hpbW1lcmluZyB3YXJkIHJlZHVjaW5nIHRoZSBuZXh0IGF0dGFjayBieSA0NSUuJyxcbiAgICB1bmxvY2tMZXZlbDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAnbWFuYV9jb25kdWl0JyxcbiAgICBuYW1lOiAnTWFuYSBDb25kdWl0JyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICd1dGlsaXR5JyxcbiAgICBwaXBDb3N0OiAwLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDAsXG4gICAgZ3JhbnRQaXBzOiAyLFxuICAgIGRyYXdDYXJkczogMSxcbiAgICBkZXNjcmlwdGlvbjogJ0NoYW5uZWwgc3BpcmUgbGV5LWxpbmVzOiBnYWluIDIgQXJjYW5lIFBpcHMgYW5kIGRyYXcgMSBjYXJkLicsXG4gICAgdW5sb2NrTGV2ZWw6IDIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2FzdHJhbF9tZXRlb3InLFxuICAgIG5hbWU6ICdBc3RyYWwgTWV0ZW9yJyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDMsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiA5NixcbiAgICBkZXNjcmlwdGlvbjogJ0Ryb3AgYSBzdGFybGl0IGNvbWV0IGRlYWxpbmcgOTYgQXN0cmFsIGRhbWFnZS4nLFxuICAgIHVubG9ja0xldmVsOiAzLFxuICB9LFxuICB7XG4gICAgaWQ6ICdhZXRoZXJfc3VyZ2UnLFxuICAgIG5hbWU6ICdBZXRoZXIgU3VyZ2UnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2JsYWRlJyxcbiAgICBwaXBDb3N0OiAxLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDU1LFxuICAgIGRlc2NyaXB0aW9uOiAnU3VwZXJjaGFyZ2UgeW91ciBmb2N1czogKzU1JSBkYW1hZ2Ugb24geW91ciBuZXh0IGF0dGFjayBzcGVsbC4nLFxuICAgIHVubG9ja0xldmVsOiAzLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzdGFyZmFsbF9iYXJyYWdlJyxcbiAgICBuYW1lOiAnU3RhcmZhbGwgQmFycmFnZScsXG4gICAgc2Nob29sOiAnYXN0cmFsJyxcbiAgICB0eXBlOiAnYXR0YWNrJyxcbiAgICBwaXBDb3N0OiA0LFxuICAgIGFjY3VyYWN5OiA5MixcbiAgICBwb3dlcjogMTA1LFxuICAgIGFvZTogdHJ1ZSxcbiAgICBkZXNjcmlwdGlvbjogJ1Nob3dlciBBTEwgZW5lbWllcyB3aXRoIGZhbGxpbmcgc3RhcnMgZm9yIDEwNSBBc3RyYWwgZGFtYWdlLicsXG4gICAgdW5sb2NrTGV2ZWw6IDQsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2NlbGVzdGlhbF9pbnNpZ2h0JyxcbiAgICBuYW1lOiAnQ2VsZXN0aWFsIEluc2lnaHQnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ3V0aWxpdHknLFxuICAgIHBpcENvc3Q6IDEsXG4gICAgYWNjdXJhY3k6IDEwMCxcbiAgICBwb3dlcjogMCxcbiAgICBncmFudFBpcHM6IDIsXG4gICAgZHJhd0NhcmRzOiAyLFxuICAgIGJvbnVzV2FyZDogMzUsXG4gICAgZGVzY3JpcHRpb246ICdHYWluIDIgUGlwcywgZHJhdyAyIGNhcmRzLCBhbmQgd2VhdmUgYSAtMzUlIEFzdHJhbCBXYXJkLicsXG4gICAgdW5sb2NrTGV2ZWw6IDUsXG4gIH0sXG5cbiAgLy8gLS0tIFVOSVFVRSBTQ0FMSU5HIFJJVkFMIEJPU1MgUkVXQVJEIFNQRUxMUyAtLS1cbiAge1xuICAgIGlkOiAncml2YWxfZWNsaXBzZScsXG4gICAgbmFtZTogJ0VjbGlwc2UgR3Jhc3AnLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNCxcbiAgICBhY2N1cmFjeTogOTQsXG4gICAgcG93ZXI6IDE1MCxcbiAgICBib251c0hlYWw6IDU1LFxuICAgIGRlc2NyaXB0aW9uOiAnRGVhbCAxNTAgQXN0cmFsIGRhbWFnZSBhbmQgc2lwaG9uIDU1IEhlYWx0aCBmcm9tIHRoZSBmb2UuJyxcbiAgICB1bmxvY2tMZXZlbDogOTksXG4gICAgdW5sb2NrU291cmNlOiAnc2NhbGluZ19ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IGEgU2NhbGluZyBSaXZhbCBXaXphcmQgQm9zcycsXG4gIH0sXG4gIHtcbiAgICBpZDogJ2FzdHJhbF9zdXBlcm5vdmEnLFxuICAgIG5hbWU6ICdBc3RyYWwgU3VwZXJub3ZhJyxcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICdhdHRhY2snLFxuICAgIHBpcENvc3Q6IDUsXG4gICAgYWNjdXJhY3k6IDkyLFxuICAgIHBvd2VyOiAxNjUsXG4gICAgYW9lOiB0cnVlLFxuICAgIGRlc2NyaXB0aW9uOiAnRGV0b25hdGUgYSBzdGFyIGNvcmUgaGl0dGluZyBBTEwgZW5lbWllcyBmb3IgMTY1IEFzdHJhbCBkYW1hZ2UuJyxcbiAgICB1bmxvY2tMZXZlbDogOTksXG4gICAgdW5sb2NrU291cmNlOiAnc2NhbGluZ19ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IDIgU2NhbGluZyBSaXZhbCBXaXphcmQgQm9zc2VzJyxcbiAgfSxcblxuICAvLyAtLS0gVU5JUVVFIEZJTkFMIDQtUkVBTE0gQk9TUyBSRVdBUkQgU1BFTExTIC0tLVxuICB7XG4gICAgaWQ6ICdjYXRhY2x5c21fc2luZ3VsYXJpdHknLFxuICAgIG5hbWU6ICdDYXRhY2x5c20gU2luZ3VsYXJpdHknLFxuICAgIHNjaG9vbDogJ2FzdHJhbCcsXG4gICAgdHlwZTogJ2F0dGFjaycsXG4gICAgcGlwQ29zdDogNixcbiAgICBhY2N1cmFjeTogOTUsXG4gICAgcG93ZXI6IDI0NSxcbiAgICBhb2U6IHRydWUsXG4gICAgZGVzY3JpcHRpb246ICdDb2xsYXBzZSBhIGNvc21pYyByaWZ0IG9uIEFMTCBlbmVtaWVzIGZvciAyNDUgQXN0cmFsIGRhbWFnZSEnLFxuICAgIHVubG9ja0xldmVsOiA5OSxcbiAgICB1bmxvY2tTb3VyY2U6ICdmaW5hbF9ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IHRoZSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24nLFxuICB9LFxuICB7XG4gICAgaWQ6ICdzb3ZlcmVpZ25fYWVnaXMnLFxuICAgIG5hbWU6IFwiU292ZXJlaWduJ3MgQWVnaXNcIixcbiAgICBzY2hvb2w6ICdhc3RyYWwnLFxuICAgIHR5cGU6ICd1dGlsaXR5JyxcbiAgICBwaXBDb3N0OiAyLFxuICAgIGFjY3VyYWN5OiAxMDAsXG4gICAgcG93ZXI6IDY1LFxuICAgIGJvbnVzSGVhbDogMTQwLFxuICAgIGJvbnVzV2FyZDogNzAsXG4gICAgZ3JhbnRQaXBzOiAxLFxuICAgIGRlc2NyaXB0aW9uOiAnUmVzdG9yZSAxNDAgSFAsIHJhaXNlIGEgLTcwJSBXYXJkLCBhbmQgZ2FpbiAxIFBvd2VyIFBpcC4nLFxuICAgIHVubG9ja0xldmVsOiA5OSxcbiAgICB1bmxvY2tTb3VyY2U6ICdmaW5hbF9ib3NzJyxcbiAgICB1bmxvY2tIaW50OiAnRGVmZWF0IHRoZSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24nLFxuICB9LFxuXTtcblxuZXhwb3J0IGNvbnN0IENBUkRfTUFQOiBSZWNvcmQ8c3RyaW5nLCBTcGVsbENhcmREZWY+ID0gT2JqZWN0LmZyb21FbnRyaWVzKFxuICBTUEVMTF9DQVJEUy5tYXAoKGMpID0+IFtjLmlkLCBjXSlcbik7XG5cbmV4cG9ydCBjb25zdCBHRUFSX0lURU1TOiBHZWFySXRlbURlZltdID0gW1xuICAvLyBTdGFydGVyIEdlYXJcbiAgeyBpZDogJ2hhdF9ub3ZpY2UnLCBuYW1lOiAnTm92aWNlIEFldGhlciBDYXAnLCBzbG90OiAnaGF0JywgcmFyaXR5OiAnQ29tbW9uJywgYm9udXNIcDogMTAsIGJvbnVzU3BlbGxQb3dlcjogMiwgYm9udXNQb3dlclBpcDogMiwgYm9udXNEZWZlbnNlOiAyIH0sXG4gIHsgaWQ6ICdyb2JlX25vdmljZScsIG5hbWU6ICdJbml0aWF0ZSBBY2FkZW15IFJvYmUnLCBzbG90OiAncm9iZScsIHJhcml0eTogJ0NvbW1vbicsIGJvbnVzSHA6IDIwLCBib251c1NwZWxsUG93ZXI6IDMsIGJvbnVzUG93ZXJQaXA6IDIsIGJvbnVzRGVmZW5zZTogMyB9LFxuICB7IGlkOiAnYm9vdHNfbm92aWNlJywgbmFtZTogJ0NvdXJ0eWFyZCBTdHJpZGVycycsIHNsb3Q6ICdib290cycsIHJhcml0eTogJ0NvbW1vbicsIGJvbnVzSHA6IDEwLCBib251c1NwZWxsUG93ZXI6IDAsIGJvbnVzUG93ZXJQaXA6IDMsIGJvbnVzRGVmZW5zZTogMiB9LFxuICB7IGlkOiAnc3RhZmZfbm92aWNlJywgbmFtZTogJ09ha3dvb2QgRm9jdXMgU3RhZmYnLCBzbG90OiAnc3RhZmYnLCByYXJpdHk6ICdDb21tb24nLCBib251c0hwOiA1LCBib251c1NwZWxsUG93ZXI6IDUsIGJvbnVzUG93ZXJQaXA6IDQsIGJvbnVzRGVmZW5zZTogMCB9LFxuICB7IGlkOiAndG9tZV9ub3ZpY2UnLCBuYW1lOiAnUHJpbWVyIG9mIFNwYXJrcycsIHNsb3Q6ICd0b21lJywgcmFyaXR5OiAnQ29tbW9uJywgYm9udXNIcDogNSwgYm9udXNTcGVsbFBvd2VyOiA0LCBib251c1Bvd2VyUGlwOiA0LCBib251c0RlZmVuc2U6IDAgfSxcblxuICAvLyBBcmNhbmUgVGllciAoRHJvcHMgJiBDcmFmdGFibGUpXG4gIHsgaWQ6ICdoYXRfd2lsZHMnLCBuYW1lOiAnV2hpc3BlcmluZyBDcm93bicsIHNsb3Q6ICdoYXQnLCByYXJpdHk6ICdBcmNhbmUnLCBib251c0hwOiAyOCwgYm9udXNTcGVsbFBvd2VyOiA4LCBib251c1Bvd2VyUGlwOiA2LCBib251c0RlZmVuc2U6IDUsIGNyYWZ0R29sZDogNjAsIGNyYWZ0RXNzZW5jZTogMyB9LFxuICB7IGlkOiAncm9iZV93aWxkcycsIG5hbWU6ICdTeWx2YW4gV2VhdmVyIE1hbnRsZScsIHNsb3Q6ICdyb2JlJywgcmFyaXR5OiAnQXJjYW5lJywgYm9udXNIcDogNDgsIGJvbnVzU3BlbGxQb3dlcjogMTAsIGJvbnVzUG93ZXJQaXA6IDYsIGJvbnVzRGVmZW5zZTogNywgY3JhZnRHb2xkOiA4MCwgY3JhZnRFc3NlbmNlOiA0LCByb2JlVGludDogJyMxZjdhNGMnIH0sXG4gIHsgaWQ6ICdib290c193aWxkcycsIG5hbWU6ICdHYWxlLVN0ZXAgQm9vdHMnLCBzbG90OiAnYm9vdHMnLCByYXJpdHk6ICdBcmNhbmUnLCBib251c0hwOiAyNCwgYm9udXNTcGVsbFBvd2VyOiA1LCBib251c1Bvd2VyUGlwOiA4LCBib251c0RlZmVuc2U6IDQsIGNyYWZ0R29sZDogNTUsIGNyYWZ0RXNzZW5jZTogMyB9LFxuICB7IGlkOiAnc3RhZmZfYXN0cmFsJywgbmFtZTogJ1N0YXJsaWdodCBTcGlyZSBTdGFmZicsIHNsb3Q6ICdzdGFmZicsIHJhcml0eTogJ0FyY2FuZScsIGJvbnVzSHA6IDE1LCBib251c1NwZWxsUG93ZXI6IDE2LCBib251c1Bvd2VyUGlwOiAxMCwgYm9udXNEZWZlbnNlOiAyLCBjcmFmdEdvbGQ6IDkwLCBjcmFmdEVzc2VuY2U6IDQgfSxcbiAgeyBpZDogJ3RvbWVfcnVuZXMnLCBuYW1lOiAnQ29kZXggb2YgdGhlIFNoYXR0ZXJlZCBTcGlyZScsIHNsb3Q6ICd0b21lJywgcmFyaXR5OiAnQXJjYW5lJywgYm9udXNIcDogMTgsIGJvbnVzU3BlbGxQb3dlcjogMTQsIGJvbnVzUG93ZXJQaXA6IDEyLCBib251c0RlZmVuc2U6IDMsIGNyYWZ0R29sZDogODUsIGNyYWZ0RXNzZW5jZTogNCB9LFxuXG4gIC8vIFRlbXBlc3QgQ3JhZ3MgVGllciAoQXJjYW5lIC8gTXl0aGljIFN0b3JtIFJlbGljcylcbiAgeyBpZDogJ2hhdF90ZW1wZXN0JywgbmFtZTogJ1N0b3JtY2FsbGVyIERpYWRlbScsIHNsb3Q6ICdoYXQnLCByYXJpdHk6ICdBcmNhbmUnLCBib251c0hwOiA0MCwgYm9udXNTcGVsbFBvd2VyOiAxMywgYm9udXNQb3dlclBpcDogOSwgYm9udXNEZWZlbnNlOiA3LCBjcmFmdEdvbGQ6IDExMCwgY3JhZnRFc3NlbmNlOiA1IH0sXG4gIHsgaWQ6ICdyb2JlX3RlbXBlc3QnLCBuYW1lOiAnVGVtcGVzdCBTb3ZlcmVpZ24gTWFudGxlJywgc2xvdDogJ3JvYmUnLCByYXJpdHk6ICdNeXRoaWMnLCBib251c0hwOiA3MCwgYm9udXNTcGVsbFBvd2VyOiAxOCwgYm9udXNQb3dlclBpcDogMTAsIGJvbnVzRGVmZW5zZTogMTAsIGNyYWZ0R29sZDogMTU1LCBjcmFmdEVzc2VuY2U6IDcsIHJvYmVUaW50OiAnIzJiM2U3YScgfSxcbiAgeyBpZDogJ2Jvb3RzX3RlbXBlc3QnLCBuYW1lOiAnQ2xvdWRzdHJpZGVyIEdyZWF2ZXMnLCBzbG90OiAnYm9vdHMnLCByYXJpdHk6ICdBcmNhbmUnLCBib251c0hwOiAzMiwgYm9udXNTcGVsbFBvd2VyOiA4LCBib251c1Bvd2VyUGlwOiAxMSwgYm9udXNEZWZlbnNlOiA2LCBjcmFmdEdvbGQ6IDEwMCwgY3JhZnRFc3NlbmNlOiA1IH0sXG4gIHsgaWQ6ICdzdGFmZl90ZW1wZXN0JywgbmFtZTogJ0Z1bG1pbmF0aW9uIENvbmR1aXQnLCBzbG90OiAnc3RhZmYnLCByYXJpdHk6ICdNeXRoaWMnLCBib251c0hwOiAyNCwgYm9udXNTcGVsbFBvd2VyOiAyMywgYm9udXNQb3dlclBpcDogMTQsIGJvbnVzRGVmZW5zZTogMywgY3JhZnRHb2xkOiAxNjUsIGNyYWZ0RXNzZW5jZTogNyB9LFxuXG4gIC8vIE15dGhpYyBUaWVyIChPYnNpZGlhbiBTcGlyZSAmIEJvc3MpXG4gIHsgaWQ6ICdoYXRfYXJjaG9uJywgbmFtZTogJ0RpYWRlbSBvZiB0aGUgQXJjaG9uJywgc2xvdDogJ2hhdCcsIHJhcml0eTogJ015dGhpYycsIGJvbnVzSHA6IDU1LCBib251c1NwZWxsUG93ZXI6IDE2LCBib251c1Bvd2VyUGlwOiAxMiwgYm9udXNEZWZlbnNlOiA5LCBjcmFmdEdvbGQ6IDE1MCwgY3JhZnRFc3NlbmNlOiA3IH0sXG4gIHsgaWQ6ICdyb2JlX2FyY2hvbicsIG5hbWU6ICdPYnNpZGlhbiBTb3ZlcmVpZ24gVmVzdG1lbnRzJywgc2xvdDogJ3JvYmUnLCByYXJpdHk6ICdNeXRoaWMnLCBib251c0hwOiA4NSwgYm9udXNTcGVsbFBvd2VyOiAyMCwgYm9udXNQb3dlclBpcDogMTIsIGJvbnVzRGVmZW5zZTogMTIsIGNyYWZ0R29sZDogMTgwLCBjcmFmdEVzc2VuY2U6IDgsIHJvYmVUaW50OiAnIzQ4MjQ3NScgfSxcbiAgeyBpZDogJ2Jvb3RzX2FyY2hvbicsIG5hbWU6ICdSaWZ0d2Fsa2VyIEdyZWF2ZXMnLCBzbG90OiAnYm9vdHMnLCByYXJpdHk6ICdNeXRoaWMnLCBib251c0hwOiA0MiwgYm9udXNTcGVsbFBvd2VyOiAxMCwgYm9udXNQb3dlclBpcDogMTQsIGJvbnVzRGVmZW5zZTogOCwgY3JhZnRHb2xkOiAxMzAsIGNyYWZ0RXNzZW5jZTogNiB9LFxuICB7IGlkOiAnc3RhZmZfYXJjaG9uJywgbmFtZTogJ1NjZXB0ZXIgb2YgQ29zbWljIEZpcmUnLCBzbG90OiAnc3RhZmYnLCByYXJpdHk6ICdNeXRoaWMnLCBib251c0hwOiAzMCwgYm9udXNTcGVsbFBvd2VyOiAyOCwgYm9udXNQb3dlclBpcDogMTYsIGJvbnVzRGVmZW5zZTogNCwgY3JhZnRHb2xkOiAyMDAsIGNyYWZ0RXNzZW5jZTogOSB9LFxuICB7IGlkOiAndG9tZV9hcmNob24nLCBuYW1lOiAnR3JpbW9pcmUgb2YgRW5kbGVzcyBTdGFycycsIHNsb3Q6ICd0b21lJywgcmFyaXR5OiAnTXl0aGljJywgYm9udXNIcDogMzUsIGJvbnVzU3BlbGxQb3dlcjogMjUsIGJvbnVzUG93ZXJQaXA6IDE4LCBib251c0RlZmVuc2U6IDUsIGNyYWZ0R29sZDogMTkwLCBjcmFmdEVzc2VuY2U6IDkgfSxcbl07XG5cbmV4cG9ydCBjb25zdCBHRUFSX01BUDogUmVjb3JkPHN0cmluZywgR2Vhckl0ZW1EZWY+ID0gT2JqZWN0LmZyb21FbnRyaWVzKFxuICBHRUFSX0lURU1TLm1hcCgoZykgPT4gW2cuaWQsIGddKVxuKTtcblxuZXhwb3J0IGNvbnN0IEVORU1ZX1RFTVBMQVRFUzogUmVjb3JkPHN0cmluZywgRW5lbXlUZW1wbGF0ZT4gPSB7XG4gIGNvdXJ0eWFyZF9nb2xlbToge1xuICAgIGlkOiAnY291cnR5YXJkX2dvbGVtJyxcbiAgICBuYW1lOiAnTW9zc2JvdW5kIEdvbGVtJyxcbiAgICBtb2RlbE5hbWU6ICdFbmVteUdvbGVtJyxcbiAgICBzY2hvb2w6ICd2ZXJkYW50JyxcbiAgICBtYXhIcDogMTE1LFxuICAgIGxldmVsOiAxLFxuICAgIHhwUmV3YXJkOiA0OCxcbiAgICBnb2xkUmV3YXJkOiAyOCxcbiAgICBlc3NlbmNlUmV3YXJkOiAxLFxuICAgIHBldFhwUmV3YXJkOiAzMixcbiAgICBkcm9wR2VhcklkczogWydib290c193aWxkcycsICdoYXRfd2lsZHMnXSxcbiAgICBkZWNrSWRzOiBbJ2JyaWFyX2JvbHQnLCAnYnJpYXJfYm9sdCcsICdhZWdpc193YXJkJywgJ3ZlcmRhbnRfbWVuZCddLFxuICAgIHNuYWNrRHJvcElkOiAnc3Rhcl9iZXJyeScsXG4gIH0sXG4gIHdpbGRzX3dpc3A6IHtcbiAgICBpZDogJ3dpbGRzX3dpc3AnLFxuICAgIG5hbWU6ICdSaWZ0IFBoYW50b20nLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15V2lzcCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgbWF4SHA6IDE1NSxcbiAgICBsZXZlbDogMixcbiAgICB4cFJld2FyZDogNzUsXG4gICAgZ29sZFJld2FyZDogNDQsXG4gICAgZXNzZW5jZVJld2FyZDogMixcbiAgICBwZXRYcFJld2FyZDogNDgsXG4gICAgZHJvcEdlYXJJZHM6IFsnc3RhZmZfYXN0cmFsJywgJ3RvbWVfcnVuZXMnLCAncm9iZV93aWxkcyddLFxuICAgIGRlY2tJZHM6IFsndm9sdF9qb2x0JywgJ2dhbGVfc3RyaWtlJywgJ2FyY2FuZV9ibGFkZScsICdhZWdpc193YXJkJ10sXG4gICAgc25hY2tEcm9wSWQ6ICdzdGFyX2JlcnJ5JyxcbiAgfSxcbiAgd2lsZHNfZ29sZW06IHtcbiAgICBpZDogJ3dpbGRzX2dvbGVtJyxcbiAgICBuYW1lOiAnQnJhbWJsZSBTZW50aW5lbCcsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlHb2xlbScsXG4gICAgc2Nob29sOiAnZnJvc3QnLFxuICAgIG1heEhwOiAxNzUsXG4gICAgbGV2ZWw6IDMsXG4gICAgeHBSZXdhcmQ6IDkyLFxuICAgIGdvbGRSZXdhcmQ6IDU0LFxuICAgIGVzc2VuY2VSZXdhcmQ6IDIsXG4gICAgcGV0WHBSZXdhcmQ6IDU1LFxuICAgIGRyb3BHZWFySWRzOiBbJ3JvYmVfd2lsZHMnLCAnaGF0X3dpbGRzJywgJ2Jvb3RzX3dpbGRzJ10sXG4gICAgZGVja0lkczogWydmcm9zdF9zaGFyZCcsICdnbGFjaWVyX2xhbmNlJywgJ2Zyb3N0X2JhcnJpZXInLCAnc2hhdHRlcl9oZXgnXSxcbiAgICBzbmFja0Ryb3BJZDogJ2VtYmVyX2Jpc2N1aXQnLFxuICB9LFxuICBvYnNpZGlhbl9hY29seXRlOiB7XG4gICAgaWQ6ICdvYnNpZGlhbl9hY29seXRlJyxcbiAgICBuYW1lOiAnT2JzaWRpYW4gQWNvbHl0ZScsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlSaXZhbCcsXG4gICAgc2Nob29sOiAnZW1iZXInLFxuICAgIG1heEhwOiAyMTUsXG4gICAgbGV2ZWw6IDQsXG4gICAgeHBSZXdhcmQ6IDEyMCxcbiAgICBnb2xkUmV3YXJkOiA3MixcbiAgICBlc3NlbmNlUmV3YXJkOiAzLFxuICAgIHBldFhwUmV3YXJkOiA3MCxcbiAgICBkcm9wR2VhcklkczogWydib290c19hcmNob24nLCAnaGF0X2FyY2hvbicsICd0b21lX2FyY2hvbiddLFxuICAgIGRlY2tJZHM6IFsnZW1iZXJfc3BhcmsnLCAnY2luZGVyX2xhbmNlJywgJ2FyY2FuZV9ibGFkZScsICdzb2xhcl9mbGFyZSddLFxuICAgIHNuYWNrRHJvcElkOiAnZW1iZXJfYmlzY3VpdCcsXG4gIH0sXG4gIGFyY2hvbl9ib3NzOiB7XG4gICAgaWQ6ICdhcmNob25fYm9zcycsXG4gICAgbmFtZTogJ0FyY2hvbiBNYWxha29yJyxcbiAgICBtb2RlbE5hbWU6ICdFbmVteVJpdmFsJyxcbiAgICBzY2hvb2w6ICdlbWJlcicsXG4gICAgbWF4SHA6IDMyMCxcbiAgICBsZXZlbDogNSxcbiAgICBpc0Jvc3M6IHRydWUsXG4gICAgeHBSZXdhcmQ6IDI0MCxcbiAgICBnb2xkUmV3YXJkOiAxNTAsXG4gICAgZXNzZW5jZVJld2FyZDogNixcbiAgICBwZXRYcFJld2FyZDogMTIwLFxuICAgIGRyb3BHZWFySWRzOiBbJ3N0YWZmX2FyY2hvbicsICdyb2JlX2FyY2hvbiddLFxuICAgIGRlY2tJZHM6IFsnY2luZGVyX2xhbmNlJywgJ3NvbGFyX2ZsYXJlJywgJ2FyY2FuZV9ibGFkZScsICdmcm9zdF9iYXJyaWVyJywgJ2FzdHJhbF9tZXRlb3InXSxcbiAgICBzbmFja0Ryb3BJZDogJ2FldGhlcl90YXJ0JyxcbiAgfSxcbiAgdGVtcGVzdF9lbGVtZW50YWw6IHtcbiAgICBpZDogJ3RlbXBlc3RfZWxlbWVudGFsJyxcbiAgICBuYW1lOiAnR2FsZWJvdW5kIEVsZW1lbnRhbCcsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlTdG9ybUVsZW1lbnRhbCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgbWF4SHA6IDE4NSxcbiAgICBsZXZlbDogMyxcbiAgICB4cFJld2FyZDogMTA1LFxuICAgIGdvbGRSZXdhcmQ6IDY0LFxuICAgIGVzc2VuY2VSZXdhcmQ6IDMsXG4gICAgcGV0WHBSZXdhcmQ6IDYyLFxuICAgIGRyb3BHZWFySWRzOiBbJ2hhdF90ZW1wZXN0JywgJ2Jvb3RzX3RlbXBlc3QnXSxcbiAgICBkZWNrSWRzOiBbJ3ZvbHRfam9sdCcsICdnYWxlX3N0cmlrZScsICdjaGFpbl9saWdodG5pbmcnLCAnYXJjYW5lX2JsYWRlJ10sXG4gICAgc25hY2tEcm9wSWQ6ICdlbWJlcl9iaXNjdWl0JyxcbiAgfSxcbiAgZnJvc3RfZHJpZnRlcjoge1xuICAgIGlkOiAnZnJvc3RfZHJpZnRlcicsXG4gICAgbmFtZTogJ0dsYWNpZXIgV3JhaXRoJyxcbiAgICBtb2RlbE5hbWU6ICdFbmVteVdpc3AnLFxuICAgIHNjaG9vbDogJ2Zyb3N0JyxcbiAgICBtYXhIcDogMTcwLFxuICAgIGxldmVsOiAzLFxuICAgIHhwUmV3YXJkOiA5NSxcbiAgICBnb2xkUmV3YXJkOiA1OCxcbiAgICBlc3NlbmNlUmV3YXJkOiAyLFxuICAgIHBldFhwUmV3YXJkOiA1NixcbiAgICBkcm9wR2VhcklkczogWydib290c190ZW1wZXN0JywgJ3RvbWVfcnVuZXMnXSxcbiAgICBkZWNrSWRzOiBbJ2Zyb3N0X3NoYXJkJywgJ2dsYWNpZXJfbGFuY2UnLCAnZnJvc3RfYmFycmllcicsICdibGl6emFyZF9zcGlyZSddLFxuICAgIHNuYWNrRHJvcElkOiAnc3Rhcl9iZXJyeScsXG4gIH0sXG4gIHN0b3JtbG9yZF9ib3NzOiB7XG4gICAgaWQ6ICdzdG9ybWxvcmRfYm9zcycsXG4gICAgbmFtZTogJ1N0b3JtbG9yZCBWYWVsaXMnLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15U3Rvcm1FbGVtZW50YWwnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIG1heEhwOiAyOTUsXG4gICAgbGV2ZWw6IDUsXG4gICAgaXNCb3NzOiB0cnVlLFxuICAgIHhwUmV3YXJkOiAyMjUsXG4gICAgZ29sZFJld2FyZDogMTQ1LFxuICAgIGVzc2VuY2VSZXdhcmQ6IDYsXG4gICAgcGV0WHBSZXdhcmQ6IDExNSxcbiAgICBkcm9wR2VhcklkczogWydzdGFmZl90ZW1wZXN0JywgJ3JvYmVfdGVtcGVzdCddLFxuICAgIGRlY2tJZHM6IFsnZ2FsZV9zdHJpa2UnLCAnY2hhaW5fbGlnaHRuaW5nJywgJ3RodW5kZXJfY3Jlc3QnLCAnYWV0aGVyX3N1cmdlJywgJ2FlZ2lzX3dhcmQnXSxcbiAgICBzbmFja0Ryb3BJZDogJ2FldGhlcl90YXJ0JyxcbiAgfSxcblxuICAvLyAtLS0gU0NBTElORyBST0FNSU5HIFdJWkFSRCBCT1NTIC0tLVxuICBzY2FsaW5nX3JpdmFsX2Jvc3M6IHtcbiAgICBpZDogJ3NjYWxpbmdfcml2YWxfYm9zcycsXG4gICAgbmFtZTogJ1JpdmFsIE1hZ2lzdGVyIFZleCcsXG4gICAgbW9kZWxOYW1lOiAnRW5lbXlSaXZhbCcsXG4gICAgc2Nob29sOiAndGVtcGVzdCcsXG4gICAgbWF4SHA6IDIxMCwgLy8gZHluYW1pY2FsbHkgc2NhbGVkIGF0IGJhdHRsZSBzdGFydFxuICAgIGxldmVsOiAyLCAgIC8vIGR5bmFtaWNhbGx5IHNjYWxlZCBhdCBiYXR0bGUgc3RhcnRcbiAgICBpc0Jvc3M6IHRydWUsXG4gICAgaXNTY2FsaW5nQm9zczogdHJ1ZSxcbiAgICB4cFJld2FyZDogMTc1LFxuICAgIGdvbGRSZXdhcmQ6IDEyMCxcbiAgICBlc3NlbmNlUmV3YXJkOiA1LFxuICAgIHBldFhwUmV3YXJkOiA5NSxcbiAgICBkcm9wR2VhcklkczogWyd0b21lX3J1bmVzJywgJ2hhdF90ZW1wZXN0JywgJ2Jvb3RzX2FyY2hvbicsICd0b21lX2FyY2hvbiddLFxuICAgIGRlY2tJZHM6IFsnY2luZGVyX2xhbmNlJywgJ2dhbGVfc3RyaWtlJywgJ2FyY2FuZV9ibGFkZScsICdmcm9zdF9iYXJyaWVyJywgJ2FzdHJhbF9tZXRlb3InXSxcbiAgICByZXdhcmRDYXJkSWRzOiBbJ3JpdmFsX2VjbGlwc2UnLCAnYXN0cmFsX3N1cGVybm92YSddLFxuICAgIHNuYWNrRHJvcElkOiAnZW1iZXJfYmlzY3VpdCcsXG4gIH0sXG5cbiAgLy8gLS0tIEZJTkFMIDQtUkVBTE0gRU5ER0FNRSBCT1NTICsgMiBNSU5JT05TIC0tLVxuICBjYXRhY2x5c21fc292ZXJlaWduOiB7XG4gICAgaWQ6ICdjYXRhY2x5c21fc292ZXJlaWduJyxcbiAgICBuYW1lOiAnR3JhbmQgQXJjaG1hZ2UgWmVwaHlyb3MnLFxuICAgIG1vZGVsTmFtZTogJ0VuZW15Uml2YWwnLFxuICAgIHNjaG9vbDogJ3RlbXBlc3QnLFxuICAgIG1heEhwOiA1NjAsXG4gICAgbGV2ZWw6IDgsXG4gICAgaXNCb3NzOiB0cnVlLFxuICAgIGlzRmluYWxCb3NzOiB0cnVlLFxuICAgIG1pbmlvbnM6IFsnc292ZXJlaWduX21pbmlvbl9lbWJlcicsICdzb3ZlcmVpZ25fbWluaW9uX2Zyb3N0J10sXG4gICAgeHBSZXdhcmQ6IDUyMCxcbiAgICBnb2xkUmV3YXJkOiAzODAsXG4gICAgZXNzZW5jZVJld2FyZDogMTUsXG4gICAgcGV0WHBSZXdhcmQ6IDI2MCxcbiAgICBkcm9wR2VhcklkczogWydzdGFmZl9hcmNob24nLCAncm9iZV9hcmNob24nLCAndG9tZV9hcmNob24nLCAnaGF0X2FyY2hvbiddLFxuICAgIGRlY2tJZHM6IFsndGh1bmRlcl9jcmVzdCcsICdzdG9ybV9jYXRhY2x5c20nLCAnYWV0aGVyX3N1cmdlJywgJ2FzdHJhbF9tZXRlb3InLCAnc3RhcmZhbGxfYmFycmFnZScsICdmcm9zdF9iYXJyaWVyJ10sXG4gICAgcmV3YXJkQ2FyZElkczogWydjYXRhY2x5c21fc2luZ3VsYXJpdHknLCAnc292ZXJlaWduX2FlZ2lzJ10sXG4gICAgc25hY2tEcm9wSWQ6ICdhZXRoZXJfdGFydCcsXG4gIH0sXG4gIHNvdmVyZWlnbl9taW5pb25fZW1iZXI6IHtcbiAgICBpZDogJ3NvdmVyZWlnbl9taW5pb25fZW1iZXInLFxuICAgIG5hbWU6ICdDaW5kZXIgV2VhdmVyJyxcbiAgICBtb2RlbE5hbWU6ICdFbmVteVdpc3AnLFxuICAgIHNjaG9vbDogJ2VtYmVyJyxcbiAgICBtYXhIcDogMjEwLFxuICAgIGxldmVsOiA2LFxuICAgIHhwUmV3YXJkOiAwLFxuICAgIGdvbGRSZXdhcmQ6IDAsXG4gICAgZXNzZW5jZVJld2FyZDogMCxcbiAgICBwZXRYcFJld2FyZDogMCxcbiAgICBkcm9wR2VhcklkczogW10sXG4gICAgZGVja0lkczogWydlbWJlcl9zcGFyaycsICdjaW5kZXJfbGFuY2UnLCAnZmxhbWVfYmxhZGUnLCAnc2VhcmluZ19oZXgnXSxcbiAgfSxcbiAgc292ZXJlaWduX21pbmlvbl9mcm9zdDoge1xuICAgIGlkOiAnc292ZXJlaWduX21pbmlvbl9mcm9zdCcsXG4gICAgbmFtZTogJ0dsYWNpZXIgV2FyZGVuJyxcbiAgICBtb2RlbE5hbWU6ICdFbmVteVN0b3JtRWxlbWVudGFsJyxcbiAgICBzY2hvb2w6ICdmcm9zdCcsXG4gICAgbWF4SHA6IDIzMCxcbiAgICBsZXZlbDogNixcbiAgICB4cFJld2FyZDogMCxcbiAgICBnb2xkUmV3YXJkOiAwLFxuICAgIGVzc2VuY2VSZXdhcmQ6IDAsXG4gICAgcGV0WHBSZXdhcmQ6IDAsXG4gICAgZHJvcEdlYXJJZHM6IFtdLFxuICAgIGRlY2tJZHM6IFsnZnJvc3Rfc2hhcmQnLCAnZ2xhY2llcl9sYW5jZScsICdmcm9zdF9iYXJyaWVyJywgJ3ZlcmRhbnRfbWVuZCddLFxuICB9LFxufTtcblxuZXhwb3J0IGNvbnN0IFFVRVNUX0RFRlM6IFF1ZXN0RGVmW10gPSBbXG4gIHtcbiAgICBpZDogJ3FfYWNhZGVteV90cmlhbCcsXG4gICAgdGl0bGU6ICdBY2FkZW15IEluaXRpYXRpb24nLFxuICAgIGdpdmVyTmFtZTogJ0FyY2htYWdlIEx5cmEnLFxuICAgIHJlYWxtOiAnc3VubGl0X2NvdXJ0eWFyZCcsXG4gICAgZGVzY3JpcHRpb246ICdQcm92ZSB5b3VyIHNwZWxsY3JhZnQgYnkgZGVmZWF0aW5nIDIgTW9zc2JvdW5kIEdvbGVtcyBwYXRyb2xsaW5nIHRoZSBvdXRlciBDb3VydHlhcmQuJyxcbiAgICBvYmplY3RpdmVUeXBlOiAnZGVmZWF0X2VuZW15JyxcbiAgICB0YXJnZXRJZDogJ2NvdXJ0eWFyZF9nb2xlbScsXG4gICAgdGFyZ2V0Q291bnQ6IDIsXG4gICAgcmV3YXJkWHA6IDc1LFxuICAgIHJld2FyZEdvbGQ6IDU1LFxuICAgIHJld2FyZEVzc2VuY2U6IDIsXG4gICAgcmV3YXJkR2VhcklkOiAnaGF0X3dpbGRzJyxcbiAgICByZXdhcmRTbmFja0lkOiAnc3Rhcl9iZXJyeScsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMixcbiAgfSxcbiAge1xuICAgIGlkOiAncV9hc3RyYWxfc2hhcmRzJyxcbiAgICB0aXRsZTogJ1NoYXJkcyBvZiB0aGUgU3BpcmUnLFxuICAgIGdpdmVyTmFtZTogJ0FydGlmaWNlciBPcmluJyxcbiAgICByZWFsbTogJ3N1bmxpdF9jb3VydHlhcmQnLFxuICAgIGRlc2NyaXB0aW9uOiAnR2F0aGVyIDMgZ2xvd2luZyBBc3RyYWwgU2hhcmRzIHNjYXR0ZXJlZCBhY3Jvc3MgdGhlIFN1bmxpdCBDb3VydHlhcmQsIFdoaXNwZXJpbmcgV2lsZHMsIG9yIFRlbXBlc3QgQ3JhZ3MuJyxcbiAgICBvYmplY3RpdmVUeXBlOiAnY29sbGVjdF9zaGFyZCcsXG4gICAgdGFyZ2V0SWQ6ICdhbnlfc2hhcmQnLFxuICAgIHRhcmdldENvdW50OiAzLFxuICAgIHJld2FyZFhwOiA4NSxcbiAgICByZXdhcmRHb2xkOiA2NSxcbiAgICByZXdhcmRFc3NlbmNlOiA0LFxuICAgIHJld2FyZEdlYXJJZDogJ3N0YWZmX2FzdHJhbCcsXG4gICAgcmV3YXJkU25hY2tJZDogJ3N0YXJfYmVycnknLFxuICAgIHJld2FyZFNuYWNrQ291bnQ6IDIsXG4gIH0sXG4gIHtcbiAgICBpZDogJ3Ffd2lsZHNfcGhhbnRvbXMnLFxuICAgIHRpdGxlOiAnQ2FsbWluZyB0aGUgV2hpc3BlcmluZyBXaWxkcycsXG4gICAgZ2l2ZXJOYW1lOiAnUmFuZ2VyIFN5bHZhJyxcbiAgICByZWFsbTogJ3doaXNwZXJpbmdfd2lsZHMnLFxuICAgIGRlc2NyaXB0aW9uOiAnQmFuaXNoIDIgUmlmdCBQaGFudG9tcyBkZXN0YWJpbGl6aW5nIHRoZSBlbmNoYW50ZWQgZm9yZXN0IGdyb3ZlLicsXG4gICAgb2JqZWN0aXZlVHlwZTogJ2RlZmVhdF9lbmVteScsXG4gICAgdGFyZ2V0SWQ6ICd3aWxkc193aXNwJyxcbiAgICB0YXJnZXRDb3VudDogMixcbiAgICByZXdhcmRYcDogMTMwLFxuICAgIHJld2FyZEdvbGQ6IDk1LFxuICAgIHJld2FyZEVzc2VuY2U6IDQsXG4gICAgcmV3YXJkR2VhcklkOiAncm9iZV93aWxkcycsXG4gICAgcmV3YXJkQ2FyZElkOiAnYWV0aGVyX3N1cmdlJyxcbiAgICByZXdhcmRTbmFja0lkOiAnZW1iZXJfYmlzY3VpdCcsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMixcbiAgfSxcbiAge1xuICAgIGlkOiAncV90ZW1wZXN0X3N1cmdlJyxcbiAgICB0aXRsZTogJ1RhbWluZyB0aGUgVGVtcGVzdCBTdXJnZScsXG4gICAgZ2l2ZXJOYW1lOiAnVGVtcGVzdCBTZWVyIEthZWxlbicsXG4gICAgcmVhbG06ICd0ZW1wZXN0X2NyYWdzJyxcbiAgICBkZXNjcmlwdGlvbjogJ0RlZmVhdCAyIEdhbGVib3VuZCBFbGVtZW50YWxzIHN1cmdpbmcgYWNyb3NzIHRoZSBsaWdodG5pbmctc2NhcnJlZCBwbGF0ZWF1cyBvZiBUZW1wZXN0IENyYWdzLicsXG4gICAgb2JqZWN0aXZlVHlwZTogJ2RlZmVhdF9lbmVteScsXG4gICAgdGFyZ2V0SWQ6ICd0ZW1wZXN0X2VsZW1lbnRhbCcsXG4gICAgdGFyZ2V0Q291bnQ6IDIsXG4gICAgcmV3YXJkWHA6IDE1NSxcbiAgICByZXdhcmRHb2xkOiAxMTUsXG4gICAgcmV3YXJkRXNzZW5jZTogNSxcbiAgICByZXdhcmRHZWFySWQ6ICdoYXRfdGVtcGVzdCcsXG4gICAgcmV3YXJkQ2FyZElkOiAnY2hhaW5fbGlnaHRuaW5nJyxcbiAgICByZXdhcmRTbmFja0lkOiAnZW1iZXJfYmlzY3VpdCcsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMixcbiAgfSxcbiAge1xuICAgIGlkOiAncV9zdG9ybWxvcmRfdmFuZ3VhcmQnLFxuICAgIHRpdGxlOiAnSGVhcnQgb2YgdGhlIFN0b3JtbG9yZCcsXG4gICAgZ2l2ZXJOYW1lOiAnVGVtcGVzdCBTZWVyIEthZWxlbicsXG4gICAgcmVhbG06ICd0ZW1wZXN0X2NyYWdzJyxcbiAgICBkZXNjcmlwdGlvbjogJ0FzY2VuZCB0byB0aGUgbm9ydGhlcm4gY3JhZ3Mgb2YgVGVtcGVzdCBDcmFncyBhbmQgZGVmZWF0IFN0b3JtbG9yZCBWYWVsaXMgdG8gZWFybiB0aGUgU3RhcmxpZ2h0IFN0YWcgbW91bnQhJyxcbiAgICBvYmplY3RpdmVUeXBlOiAnZGVmZWF0X2Jvc3MnLFxuICAgIHRhcmdldElkOiAnc3Rvcm1sb3JkX2Jvc3MnLFxuICAgIHRhcmdldENvdW50OiAxLFxuICAgIHJld2FyZFhwOiAyNDAsXG4gICAgcmV3YXJkR29sZDogMTY1LFxuICAgIHJld2FyZEVzc2VuY2U6IDcsXG4gICAgcmV3YXJkR2VhcklkOiAncm9iZV90ZW1wZXN0JyxcbiAgICByZXdhcmRNb3VudElkOiAnYXN0cmFsX3N0YWcnLFxuICAgIHJld2FyZFNuYWNrSWQ6ICdhZXRoZXJfdGFydCcsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMSxcbiAgfSxcbiAge1xuICAgIGlkOiAncV9vYnNpZGlhbl9jcm93bicsXG4gICAgdGl0bGU6ICdDcm93biBvZiB0aGUgT2JzaWRpYW4gU3BpcmUnLFxuICAgIGdpdmVyTmFtZTogJ0FyY2htYWdlIEx5cmEnLFxuICAgIHJlYWxtOiAnb2JzaWRpYW5fc3BpcmUnLFxuICAgIGRlc2NyaXB0aW9uOiAnVHJhdmVsIHRocm91Z2ggdGhlIEFzdHJhbCBTcGlyZSBwb3J0YWwgdG8gT2JzaWRpYW4gU3BpcmUgYW5kIGRlZmVhdCBBcmNob24gTWFsYWtvciEnLFxuICAgIG9iamVjdGl2ZVR5cGU6ICdkZWZlYXRfYm9zcycsXG4gICAgdGFyZ2V0SWQ6ICdhcmNob25fYm9zcycsXG4gICAgdGFyZ2V0Q291bnQ6IDEsXG4gICAgcmV3YXJkWHA6IDI2MCxcbiAgICByZXdhcmRHb2xkOiAxODAsXG4gICAgcmV3YXJkRXNzZW5jZTogOCxcbiAgICByZXdhcmRHZWFySWQ6ICdzdGFmZl9hcmNob24nLFxuICAgIHJld2FyZFNuYWNrSWQ6ICdhZXRoZXJfdGFydCcsXG4gICAgcmV3YXJkU25hY2tDb3VudDogMixcbiAgfSxcbiAge1xuICAgIGlkOiAncV9jYXRhY2x5c21fc292ZXJlaWduJyxcbiAgICB0aXRsZTogJ1RoZSBDYXRhY2x5c21pYyBTb3ZlcmVpZ24nLFxuICAgIGdpdmVyTmFtZTogJ0FyY2htYWdlIEx5cmEnLFxuICAgIHJlYWxtOiAnb2JzaWRpYW5fc3BpcmUnLFxuICAgIGRlc2NyaXB0aW9uOiAnQ29uZnJvbnQgR3JhbmQgQXJjaG1hZ2UgWmVwaHlyb3MgYW5kIGhpcyB0d28gZWxlbWVudGFsIG1pbmlvbnMgYXQgdGhlIG5vcnRoZXJuIFNwaXJlIEFsdGFyIGluIE9ic2lkaWFuIFNwaXJlIScsXG4gICAgb2JqZWN0aXZlVHlwZTogJ2RlZmVhdF9ib3NzJyxcbiAgICB0YXJnZXRJZDogJ2NhdGFjbHlzbV9zb3ZlcmVpZ24nLFxuICAgIHRhcmdldENvdW50OiAxLFxuICAgIHJld2FyZFhwOiA0NTAsXG4gICAgcmV3YXJkR29sZDogMzAwLFxuICAgIHJld2FyZEVzc2VuY2U6IDEyLFxuICAgIHJld2FyZENhcmRJZDogJ2NhdGFjbHlzbV9zaW5ndWxhcml0eScsXG4gICAgcmV3YXJkU25hY2tJZDogJ2FldGhlcl90YXJ0JyxcbiAgICByZXdhcmRTbmFja0NvdW50OiAzLFxuICB9LFxuXTtcblxuZXhwb3J0IGludGVyZmFjZSBSZWFsbVBvcnRhbERlZiB7XG4gIGlkOiBzdHJpbmc7XG4gIGxhYmVsOiBzdHJpbmc7XG4gIHRhcmdldFJlYWxtOiBSZWFsbUlkO1xuICB4OiBudW1iZXI7XG4gIHo6IG51bWJlcjtcbiAgcm90WTogbnVtYmVyO1xuICBjb2xvcjogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFJlYWxtTnBjRGVmIHtcbiAgaWQ6IHN0cmluZztcbiAgbmFtZTogc3RyaW5nO1xuICB0aXRsZTogc3RyaW5nO1xuICB4OiBudW1iZXI7XG4gIHo6IG51bWJlcjtcbiAgcm9iZUNvbG9yOiBzdHJpbmc7XG4gIHF1ZXN0SWRzOiBzdHJpbmdbXTtcbiAgZ3JlZXRpbmc6IHN0cmluZztcbiAgaXNQZXRNYXN0ZXI/OiBib29sZWFuO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFJlYWxtRW5lbXlTcGF3biB7XG4gIGlkOiBzdHJpbmc7XG4gIHRlbXBsYXRlSWQ6IHN0cmluZztcbiAgeDogbnVtYmVyO1xuICB6OiBudW1iZXI7XG4gIHBhdHJvbFJhZGl1czogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFJlYWxtU2hhcmRTcGF3biB7XG4gIGlkOiBzdHJpbmc7XG4gIHg6IG51bWJlcjtcbiAgejogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFJlYWxtQ29uZmlnIHtcbiAgaWQ6IFJlYWxtSWQ7XG4gIG5hbWU6IHN0cmluZztcbiAgc3VidGl0bGU6IHN0cmluZztcbiAgdGV4dHVyZVBhdGg6IHN0cmluZztcbiAgc2t5WmVuaXRoOiBzdHJpbmc7XG4gIHNreUhvcml6b246IHN0cmluZztcbiAgc2t5R3JvdW5kOiBzdHJpbmc7XG4gIGZvZ0NvbG9yOiBudW1iZXI7XG4gIGZvZ05lYXI6IG51bWJlcjtcbiAgZm9nRmFyOiBudW1iZXI7XG4gIGhlbWlTa3k6IG51bWJlcjtcbiAgaGVtaUdyb3VuZDogbnVtYmVyO1xuICBoZW1pSW50ZW5zaXR5OiBudW1iZXI7XG4gIHN1bkNvbG9yOiBudW1iZXI7XG4gIHN1bkludGVuc2l0eTogbnVtYmVyO1xuICBzcGF3blBvczogeyB4OiBudW1iZXI7IHo6IG51bWJlciB9O1xuICBwb3J0YWxzOiBSZWFsbVBvcnRhbERlZltdO1xuICBucGNzOiBSZWFsbU5wY0RlZltdO1xuICBlbmVtaWVzOiBSZWFsbUVuZW15U3Bhd25bXTtcbiAgc2hhcmRzOiBSZWFsbVNoYXJkU3Bhd25bXTtcbiAgdHJlZXM6IEFycmF5PHsgeDogbnVtYmVyOyB6OiBudW1iZXI7IHNjYWxlOiBudW1iZXIgfT47XG4gIHRvd2VyczogQXJyYXk8eyB4OiBudW1iZXI7IHo6IG51bWJlcjsgc2NhbGU6IG51bWJlcjsgbW9ub2xpdGg/OiBib29sZWFuIH0+O1xuICBzdG9ybVNwaXJlcz86IEFycmF5PHsgeDogbnVtYmVyOyB6OiBudW1iZXI7IHNjYWxlOiBudW1iZXIgfT47XG4gIGNyYWdSb2Nrcz86IEFycmF5PHsgeDogbnVtYmVyOyB6OiBudW1iZXI7IHNjYWxlOiBudW1iZXIgfT47XG4gIGhhc0ZvdW50YWluPzogYm9vbGVhbjtcbiAgcGV0UGF2aWxpb25Qb3M/OiB7IHg6IG51bWJlcjsgejogbnVtYmVyIH07XG4gIGZpbmFsQm9zc1Bvcz86IHsgeDogbnVtYmVyOyB6OiBudW1iZXIgfTtcbn1cblxuZXhwb3J0IGNvbnN0IFJFQUxNX0NPTkZJR1M6IFJlY29yZDxSZWFsbUlkLCBSZWFsbUNvbmZpZz4gPSB7XG4gIHN1bmxpdF9jb3VydHlhcmQ6IHtcbiAgICBpZDogJ3N1bmxpdF9jb3VydHlhcmQnLFxuICAgIG5hbWU6ICdTdW5saXQgQ291cnR5YXJkJyxcbiAgICBzdWJ0aXRsZTogJ0FldGhlciBBY2FkZW15IFNhbmN0dWFyeScsXG4gICAgdGV4dHVyZVBhdGg6ICdhc3NldHMvdGV4dHVyZXMvY291cnR5YXJkX3N0b25lLnBuZycsXG4gICAgc2t5WmVuaXRoOiAnIzJhNWRiMCcsXG4gICAgc2t5SG9yaXpvbjogJyNmNGM1ODcnLFxuICAgIHNreUdyb3VuZDogJyMzZDRmMzgnLFxuICAgIGZvZ0NvbG9yOiAweGQ5YzJhMyxcbiAgICBmb2dOZWFyOiAzNixcbiAgICBmb2dGYXI6IDk1LFxuICAgIGhlbWlTa3k6IDB4ZmZmM2Q2LFxuICAgIGhlbWlHcm91bmQ6IDB4NGI1ZTRhLFxuICAgIGhlbWlJbnRlbnNpdHk6IDEuNDUsXG4gICAgc3VuQ29sb3I6IDB4ZmZmMGNjLFxuICAgIHN1bkludGVuc2l0eTogMi41LFxuICAgIHNwYXduUG9zOiB7IHg6IDAsIHo6IDEyIH0sXG4gICAgaGFzRm91bnRhaW46IHRydWUsXG4gICAgcGV0UGF2aWxpb25Qb3M6IHsgeDogMTAuNSwgejogMi41IH0sXG4gICAgcG9ydGFsczogW1xuICAgICAge1xuICAgICAgICBpZDogJ3BvcnRhbF90b193aWxkcycsXG4gICAgICAgIGxhYmVsOiAnUG9ydGFsOiBXaGlzcGVyaW5nIFdpbGRzJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICd3aGlzcGVyaW5nX3dpbGRzJyxcbiAgICAgICAgeDogLTE1LFxuICAgICAgICB6OiAtMTAsXG4gICAgICAgIHJvdFk6IDAuNjUsXG4gICAgICAgIGNvbG9yOiAweDRhZGU4MCxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3RvX3RlbXBlc3QnLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogVGVtcGVzdCBDcmFncycsXG4gICAgICAgIHRhcmdldFJlYWxtOiAndGVtcGVzdF9jcmFncycsXG4gICAgICAgIHg6IDAsXG4gICAgICAgIHo6IC0xNCxcbiAgICAgICAgcm90WTogMCxcbiAgICAgICAgY29sb3I6IDB4MzhiZGY4LFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfdG9fb2JzaWRpYW4nLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogT2JzaWRpYW4gU3BpcmUnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ29ic2lkaWFuX3NwaXJlJyxcbiAgICAgICAgeDogMTUsXG4gICAgICAgIHo6IC0xMCxcbiAgICAgICAgcm90WTogLTAuNjUsXG4gICAgICAgIGNvbG9yOiAweGIzNjZmZixcbiAgICAgIH0sXG4gICAgXSxcbiAgICBucGNzOiBbXG4gICAgICB7XG4gICAgICAgIGlkOiAnbnBjX2x5cmEnLFxuICAgICAgICBuYW1lOiAnQXJjaG1hZ2UgTHlyYScsXG4gICAgICAgIHRpdGxlOiAnSGVhZG1pc3RyZXNzIG9mIEFldGhlciBBY2FkZW15JyxcbiAgICAgICAgeDogLTQuMixcbiAgICAgICAgejogNS41LFxuICAgICAgICByb2JlQ29sb3I6ICcjM2E0ZWI4JyxcbiAgICAgICAgcXVlc3RJZHM6IFsncV9hY2FkZW15X3RyaWFsJywgJ3Ffb2JzaWRpYW5fY3Jvd24nLCAncV9jYXRhY2x5c21fc292ZXJlaWduJ10sXG4gICAgICAgIGdyZWV0aW5nOiAnV2VsY29tZSB0byBBZXRoZXIgQWNhZGVteSwgeW91bmcgU3BlbGx3ZWF2ZXIhIE1hc3RlciB0aGUgZm91ciByZWFsbXMsIHRyYWluIHlvdXIgY29tcGFuaW9uIGF0IHRoZSBQZXQgUGF2aWxpb24sIGFuZCBwcmVwYXJlIHRvIGZhY2UgdGhlIENhdGFjbHlzbWljIFNvdmVyZWlnbi4nLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgaWQ6ICducGNfb3JpbicsXG4gICAgICAgIG5hbWU6ICdBcnRpZmljZXIgT3JpbicsXG4gICAgICAgIHRpdGxlOiAnUmVsaWMgQ3JhZnRlcicsXG4gICAgICAgIHg6IDQuNSxcbiAgICAgICAgejogNS4yLFxuICAgICAgICByb2JlQ29sb3I6ICcjOWM1MjIxJyxcbiAgICAgICAgcXVlc3RJZHM6IFsncV9hc3RyYWxfc2hhcmRzJ10sXG4gICAgICAgIGdyZWV0aW5nOiAnQnJpbmcgbWUgZ2xvd2luZyBBc3RyYWwgU2hhcmRzIGFuZCBJIHNoYWxsIGZvcmdlIHlvdSByZWxpY3Mgd29ydGh5IG9mIHRoZSBTaGF0dGVyZWQgUmVhbG1zIScsXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBpZDogJ25wY19yb3dhbicsXG4gICAgICAgIG5hbWU6ICdQZXQgTWFzdGVyIFJvd2FuJyxcbiAgICAgICAgdGl0bGU6ICdTYW5jdHVhcnkgUGV0IFBhdmlsaW9uIEtlZXBlcicsXG4gICAgICAgIHg6IDEwLjUsXG4gICAgICAgIHo6IDIuNSxcbiAgICAgICAgcm9iZUNvbG9yOiAnIzBlNzQ5MCcsXG4gICAgICAgIHF1ZXN0SWRzOiBbXSxcbiAgICAgICAgZ3JlZXRpbmc6ICdXZWxjb21lIHRvIHRoZSBQZXQgVHJhaW5pbmcgUGF2aWxpb24hIFBsYXkgdHJhaW5pbmcgbWluaWdhbWVzIHdpdGggeW91ciBmYW1pbGlhciBhbmQgZmVlZCB0aGVtIFBldCBTbmFja3MgdG8gdW5sb2NrIHBlcm1hbmVudCBiYXR0bGUgc3RhdHMuJyxcbiAgICAgICAgaXNQZXRNYXN0ZXI6IHRydWUsXG4gICAgICB9LFxuICAgIF0sXG4gICAgZW5lbWllczogW1xuICAgICAgeyBpZDogJ3NjX2dvbGVtXzEnLCB0ZW1wbGF0ZUlkOiAnY291cnR5YXJkX2dvbGVtJywgeDogLTE2LCB6OiA2LCBwYXRyb2xSYWRpdXM6IDQuNSB9LFxuICAgICAgeyBpZDogJ3NjX2dvbGVtXzInLCB0ZW1wbGF0ZUlkOiAnY291cnR5YXJkX2dvbGVtJywgeDogMTgsIHo6IDEwLCBwYXRyb2xSYWRpdXM6IDQuMCB9LFxuICAgICAgeyBpZDogJ3NjX2dvbGVtXzMnLCB0ZW1wbGF0ZUlkOiAnY291cnR5YXJkX2dvbGVtJywgeDogLTE0LCB6OiAtMTksIHBhdHJvbFJhZGl1czogNC41IH0sXG4gICAgXSxcbiAgICBzaGFyZHM6IFtcbiAgICAgIHsgaWQ6ICdzaGFyZF9zY18xJywgeDogLTExLCB6OiAxNCB9LFxuICAgICAgeyBpZDogJ3NoYXJkX3NjXzInLCB4OiAxMiwgejogMTMgfSxcbiAgICBdLFxuICAgIHRyZWVzOiBbXG4gICAgICB7IHg6IC0yMiwgejogMTQsIHNjYWxlOiAxLjE1IH0sXG4gICAgICB7IHg6IDIyLCB6OiAxNCwgc2NhbGU6IDEuMiB9LFxuICAgICAgeyB4OiAtMjQsIHo6IC00LCBzY2FsZTogMS4wIH0sXG4gICAgICB7IHg6IDI0LCB6OiAtNCwgc2NhbGU6IDEuMSB9LFxuICAgICAgeyB4OiAtMTIsIHo6IC0yNCwgc2NhbGU6IDEuMjUgfSxcbiAgICAgIHsgeDogMTIsIHo6IC0yNCwgc2NhbGU6IDEuMTUgfSxcbiAgICBdLFxuICAgIHRvd2VyczogW1xuICAgICAgeyB4OiAtMjQsIHo6IC0yMiwgc2NhbGU6IDEuMSB9LFxuICAgICAgeyB4OiAyNCwgejogLTIyLCBzY2FsZTogMS4xIH0sXG4gICAgICB7IHg6IDAsIHo6IC0yOCwgc2NhbGU6IDEuMjUgfSxcbiAgICBdLFxuICB9LFxuXG4gIHdoaXNwZXJpbmdfd2lsZHM6IHtcbiAgICBpZDogJ3doaXNwZXJpbmdfd2lsZHMnLFxuICAgIG5hbWU6ICdXaGlzcGVyaW5nIFdpbGRzJyxcbiAgICBzdWJ0aXRsZTogJ0VuY2hhbnRlZCBFbWVyYWxkIEdyb3ZlJyxcbiAgICB0ZXh0dXJlUGF0aDogJ2Fzc2V0cy90ZXh0dXJlcy93aWxkc19ncmFzcy5wbmcnLFxuICAgIHNreVplbml0aDogJyMxNDQyNGQnLFxuICAgIHNreUhvcml6b246ICcjNmVkNGI4JyxcbiAgICBza3lHcm91bmQ6ICcjMWEzODJiJyxcbiAgICBmb2dDb2xvcjogMHg1ZWI4YTQsXG4gICAgZm9nTmVhcjogMzAsXG4gICAgZm9nRmFyOiA4NSxcbiAgICBoZW1pU2t5OiAweGMyZmZlYyxcbiAgICBoZW1pR3JvdW5kOiAweDI2NGQzNixcbiAgICBoZW1pSW50ZW5zaXR5OiAxLjQ1LFxuICAgIHN1bkNvbG9yOiAweGQ5ZmZlOCxcbiAgICBzdW5JbnRlbnNpdHk6IDIuMixcbiAgICBzcGF3blBvczogeyB4OiAwLCB6OiAxNCB9LFxuICAgIHBvcnRhbHM6IFtcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfd2lsZHNfY291cnR5YXJkJyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IFN1bmxpdCBDb3VydHlhcmQnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ3N1bmxpdF9jb3VydHlhcmQnLFxuICAgICAgICB4OiAwLFxuICAgICAgICB6OiAyMSxcbiAgICAgICAgcm90WTogTWF0aC5QSSxcbiAgICAgICAgY29sb3I6IDB4ZjRjYzZjLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfd2lsZHNfdGVtcGVzdCcsXG4gICAgICAgIGxhYmVsOiAnUG9ydGFsOiBUZW1wZXN0IENyYWdzJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICd0ZW1wZXN0X2NyYWdzJyxcbiAgICAgICAgeDogMTUsXG4gICAgICAgIHo6IC0xNCxcbiAgICAgICAgcm90WTogLTAuNixcbiAgICAgICAgY29sb3I6IDB4MzhiZGY4LFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfd2lsZHNfb2JzaWRpYW4nLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogT2JzaWRpYW4gU3BpcmUnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ29ic2lkaWFuX3NwaXJlJyxcbiAgICAgICAgeDogLTE0LFxuICAgICAgICB6OiAtMTYsXG4gICAgICAgIHJvdFk6IDAuNTUsXG4gICAgICAgIGNvbG9yOiAweGIzNjZmZixcbiAgICAgIH0sXG4gICAgXSxcbiAgICBucGNzOiBbXG4gICAgICB7XG4gICAgICAgIGlkOiAnbnBjX3N5bHZhJyxcbiAgICAgICAgbmFtZTogJ1JhbmdlciBTeWx2YScsXG4gICAgICAgIHRpdGxlOiAnS2VlcGVyIG9mIHRoZSBHcm92ZScsXG4gICAgICAgIHg6IC00LjUsXG4gICAgICAgIHo6IDEwLFxuICAgICAgICByb2JlQ29sb3I6ICcjMWY3YTRjJyxcbiAgICAgICAgcXVlc3RJZHM6IFsncV93aWxkc19waGFudG9tcyddLFxuICAgICAgICBncmVldGluZzogJ1RoZSBhbmNpZW50IHRyZWVzIHdoaXNwZXIgb2YgUmlmdCBQaGFudG9tcyBkcmlmdGluZyBvdXQgZnJvbSB0aGUgU3BpcmUgdGVhcnMuIFRyZWFkIGNhcmVmdWxseSEnLFxuICAgICAgfSxcbiAgICBdLFxuICAgIGVuZW1pZXM6IFtcbiAgICAgIHsgaWQ6ICd3d193aXNwXzEnLCB0ZW1wbGF0ZUlkOiAnd2lsZHNfd2lzcCcsIHg6IC0xMywgejogLTIsIHBhdHJvbFJhZGl1czogNSB9LFxuICAgICAgeyBpZDogJ3d3X3dpc3BfMicsIHRlbXBsYXRlSWQ6ICd3aWxkc193aXNwJywgeDogMTMsIHo6IC00LCBwYXRyb2xSYWRpdXM6IDUgfSxcbiAgICAgIHsgaWQ6ICd3d19nb2xlbV8xJywgdGVtcGxhdGVJZDogJ3dpbGRzX2dvbGVtJywgeDogMCwgejogLTEwLCBwYXRyb2xSYWRpdXM6IDQuNSB9LFxuICAgIF0sXG4gICAgc2hhcmRzOiBbXG4gICAgICB7IGlkOiAnc2hhcmRfd3dfMScsIHg6IC0xNiwgejogMTAgfSxcbiAgICAgIHsgaWQ6ICdzaGFyZF93d18yJywgeDogMTYsIHo6IDggfSxcbiAgICAgIHsgaWQ6ICdzaGFyZF93d18zJywgeDogOSwgejogLTE0IH0sXG4gICAgXSxcbiAgICB0cmVlczogW1xuICAgICAgeyB4OiAtMTQsIHo6IDE2LCBzY2FsZTogMS4zIH0sXG4gICAgICB7IHg6IDE0LCB6OiAxNiwgc2NhbGU6IDEuMjUgfSxcbiAgICAgIHsgeDogLTIyLCB6OiA0LCBzY2FsZTogMS40IH0sXG4gICAgICB7IHg6IDIyLCB6OiA0LCBzY2FsZTogMS4zNSB9LFxuICAgICAgeyB4OiAtMTgsIHo6IC0xNCwgc2NhbGU6IDEuMyB9LFxuICAgICAgeyB4OiAxOCwgejogLTE0LCBzY2FsZTogMS40IH0sXG4gICAgICB7IHg6IC04LCB6OiAtMjIsIHNjYWxlOiAxLjIgfSxcbiAgICAgIHsgeDogOCwgejogLTIyLCBzY2FsZTogMS4yNSB9LFxuICAgIF0sXG4gICAgdG93ZXJzOiBbXG4gICAgICB7IHg6IC0yNCwgejogLTIwLCBzY2FsZTogMS4wLCBtb25vbGl0aDogdHJ1ZSB9LFxuICAgICAgeyB4OiAyNCwgejogLTIwLCBzY2FsZTogMS4wLCBtb25vbGl0aDogdHJ1ZSB9LFxuICAgIF0sXG4gIH0sXG5cbiAgdGVtcGVzdF9jcmFnczoge1xuICAgIGlkOiAndGVtcGVzdF9jcmFncycsXG4gICAgbmFtZTogJ1RlbXBlc3QgQ3JhZ3MnLFxuICAgIHN1YnRpdGxlOiAnU2hhdHRlcmVkIFN0b3JtIEhpZ2hsYW5kcycsXG4gICAgdGV4dHVyZVBhdGg6ICdhc3NldHMvdGV4dHVyZXMvdGVtcGVzdF9jcmFncy5wbmcnLFxuICAgIHNreVplbml0aDogJyMxMzFkNDcnLFxuICAgIHNreUhvcml6b246ICcjNTY5OGQ0JyxcbiAgICBza3lHcm91bmQ6ICcjMWEyMDM4JyxcbiAgICBmb2dDb2xvcjogMHgzYjU4ODIsXG4gICAgZm9nTmVhcjogMzIsXG4gICAgZm9nRmFyOiA5MixcbiAgICBoZW1pU2t5OiAweGNjZWVmZixcbiAgICBoZW1pR3JvdW5kOiAweDJjMzY1YyxcbiAgICBoZW1pSW50ZW5zaXR5OiAxLjQsXG4gICAgc3VuQ29sb3I6IDB4ZDZlZmZmLFxuICAgIHN1bkludGVuc2l0eTogMi4zNSxcbiAgICBzcGF3blBvczogeyB4OiAwLCB6OiAxNSB9LFxuICAgIHBvcnRhbHM6IFtcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfdGVtcGVzdF9jb3VydHlhcmQnLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogU3VubGl0IENvdXJ0eWFyZCcsXG4gICAgICAgIHRhcmdldFJlYWxtOiAnc3VubGl0X2NvdXJ0eWFyZCcsXG4gICAgICAgIHg6IC0xMSxcbiAgICAgICAgejogMjEsXG4gICAgICAgIHJvdFk6IE1hdGguUEkgLSAwLjMsXG4gICAgICAgIGNvbG9yOiAweGY0Y2M2YyxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX3RlbXBlc3Rfd2lsZHMnLFxuICAgICAgICBsYWJlbDogJ1BvcnRhbDogV2hpc3BlcmluZyBXaWxkcycsXG4gICAgICAgIHRhcmdldFJlYWxtOiAnd2hpc3BlcmluZ193aWxkcycsXG4gICAgICAgIHg6IDExLFxuICAgICAgICB6OiAyMSxcbiAgICAgICAgcm90WTogTWF0aC5QSSArIDAuMyxcbiAgICAgICAgY29sb3I6IDB4NGFkZTgwLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfdGVtcGVzdF9vYnNpZGlhbicsXG4gICAgICAgIGxhYmVsOiAnUG9ydGFsOiBPYnNpZGlhbiBTcGlyZScsXG4gICAgICAgIHRhcmdldFJlYWxtOiAnb2JzaWRpYW5fc3BpcmUnLFxuICAgICAgICB4OiAwLFxuICAgICAgICB6OiAtMjIsXG4gICAgICAgIHJvdFk6IDAsXG4gICAgICAgIGNvbG9yOiAweGIzNjZmZixcbiAgICAgIH0sXG4gICAgXSxcbiAgICBucGNzOiBbXG4gICAgICB7XG4gICAgICAgIGlkOiAnbnBjX2thZWxlbicsXG4gICAgICAgIG5hbWU6ICdUZW1wZXN0IFNlZXIgS2FlbGVuJyxcbiAgICAgICAgdGl0bGU6ICdLZWVwZXIgb2YgdGhlIExpZ2h0bmluZyBWZWlucycsXG4gICAgICAgIHg6IC00LjgsXG4gICAgICAgIHo6IDEwLjUsXG4gICAgICAgIHJvYmVDb2xvcjogJyM0YjMwODgnLFxuICAgICAgICBxdWVzdElkczogWydxX3RlbXBlc3Rfc3VyZ2UnLCAncV9zdG9ybWxvcmRfdmFuZ3VhcmQnXSxcbiAgICAgICAgZ3JlZXRpbmc6ICdMaWdodG5pbmcgc3BsaXRzIHRoZSBza3kgYWJvdmUgVGVtcGVzdCBDcmFncyEgU3VtbW9uIGEgbW91bnQgdG8gcmlkZSB0aGUgc3Rvcm0gd2luZHMgYW5kIGhlbHAgcXVlbGwgdGhlIGVsZW1lbnRhbCBzdXJnZS4nLFxuICAgICAgfSxcbiAgICBdLFxuICAgIGVuZW1pZXM6IFtcbiAgICAgIHsgaWQ6ICd0Y19lbGVtXzEnLCB0ZW1wbGF0ZUlkOiAndGVtcGVzdF9lbGVtZW50YWwnLCB4OiAtMTMsIHo6IDAsIHBhdHJvbFJhZGl1czogNC44IH0sXG4gICAgICB7IGlkOiAndGNfZWxlbV8yJywgdGVtcGxhdGVJZDogJ3RlbXBlc3RfZWxlbWVudGFsJywgeDogMTMsIHo6IDEsIHBhdHJvbFJhZGl1czogNC44IH0sXG4gICAgICB7IGlkOiAndGNfd3JhaXRoXzEnLCB0ZW1wbGF0ZUlkOiAnZnJvc3RfZHJpZnRlcicsIHg6IDEwLCB6OiAtMTEsIHBhdHJvbFJhZGl1czogNC4yIH0sXG4gICAgICB7IGlkOiAndGNfYm9zc192YWVsaXMnLCB0ZW1wbGF0ZUlkOiAnc3Rvcm1sb3JkX2Jvc3MnLCB4OiAwLCB6OiAtMTMsIHBhdHJvbFJhZGl1czogMy4yIH0sXG4gICAgXSxcbiAgICBzaGFyZHM6IFtcbiAgICAgIHsgaWQ6ICdzaGFyZF90Y18xJywgeDogLTE3LCB6OiAxMSB9LFxuICAgICAgeyBpZDogJ3NoYXJkX3RjXzInLCB4OiAxNywgejogMTAgfSxcbiAgICAgIHsgaWQ6ICdzaGFyZF90Y18zJywgeDogLTEyLCB6OiAtMTQgfSxcbiAgICBdLFxuICAgIHRyZWVzOiBbXSxcbiAgICB0b3dlcnM6IFtdLFxuICAgIHN0b3JtU3BpcmVzOiBbXG4gICAgICB7IHg6IC0xOSwgejogLTE0LCBzY2FsZTogMS4yIH0sXG4gICAgICB7IHg6IDE5LCB6OiAtMTQsIHNjYWxlOiAxLjIgfSxcbiAgICAgIHsgeDogLTIzLCB6OiA2LCBzY2FsZTogMS4wNSB9LFxuICAgICAgeyB4OiAyMywgejogNiwgc2NhbGU6IDEuMDUgfSxcbiAgICAgIHsgeDogMCwgejogLTI4LCBzY2FsZTogMS4zNSB9LFxuICAgIF0sXG4gICAgY3JhZ1JvY2tzOiBbXG4gICAgICB7IHg6IC0xNSwgejogMTYsIHNjYWxlOiAxLjEgfSxcbiAgICAgIHsgeDogMTUsIHo6IDE2LCBzY2FsZTogMS4xNSB9LFxuICAgICAgeyB4OiAtMjQsIHo6IC00LCBzY2FsZTogMS4yNSB9LFxuICAgICAgeyB4OiAyNCwgejogLTQsIHNjYWxlOiAxLjIgfSxcbiAgICAgIHsgeDogLTEwLCB6OiAtMjEsIHNjYWxlOiAxLjEgfSxcbiAgICAgIHsgeDogMTAsIHo6IC0yMSwgc2NhbGU6IDEuMSB9LFxuICAgIF0sXG4gIH0sXG5cbiAgb2JzaWRpYW5fc3BpcmU6IHtcbiAgICBpZDogJ29ic2lkaWFuX3NwaXJlJyxcbiAgICBuYW1lOiAnT2JzaWRpYW4gU3BpcmUnLFxuICAgIHN1YnRpdGxlOiAnVm9sY2FuaWMgQXJjYW5lIENpdGFkZWwnLFxuICAgIHRleHR1cmVQYXRoOiAnYXNzZXRzL3RleHR1cmVzL29ic2lkaWFuX2Zsb29yLnBuZycsXG4gICAgc2t5WmVuaXRoOiAnIzFjMTIzOCcsXG4gICAgc2t5SG9yaXpvbjogJyNiMDQ4NWMnLFxuICAgIHNreUdyb3VuZDogJyMyNDE0MmInLFxuICAgIGZvZ0NvbG9yOiAweDVjMzA0OCxcbiAgICBmb2dOZWFyOiAzMixcbiAgICBmb2dGYXI6IDkwLFxuICAgIGhlbWlTa3k6IDB4ZmZkMWUwLFxuICAgIGhlbWlHcm91bmQ6IDB4NDUyYjU0LFxuICAgIGhlbWlJbnRlbnNpdHk6IDEuMzUsXG4gICAgc3VuQ29sb3I6IDB4ZmZiMzhhLFxuICAgIHN1bkludGVuc2l0eTogMi4zNSxcbiAgICBzcGF3blBvczogeyB4OiAwLCB6OiAxNSB9LFxuICAgIGZpbmFsQm9zc1BvczogeyB4OiAwLCB6OiAtMTguNSB9LFxuICAgIHBvcnRhbHM6IFtcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfb2JzX2NvdXJ0eWFyZCcsXG4gICAgICAgIGxhYmVsOiAnUG9ydGFsOiBTdW5saXQgQ291cnR5YXJkJyxcbiAgICAgICAgdGFyZ2V0UmVhbG06ICdzdW5saXRfY291cnR5YXJkJyxcbiAgICAgICAgeDogLTEyLFxuICAgICAgICB6OiAyMCxcbiAgICAgICAgcm90WTogTWF0aC5QSSAtIDAuMzUsXG4gICAgICAgIGNvbG9yOiAweGY0Y2M2YyxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGlkOiAncG9ydGFsX29ic190ZW1wZXN0JyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IFRlbXBlc3QgQ3JhZ3MnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ3RlbXBlc3RfY3JhZ3MnLFxuICAgICAgICB4OiAwLFxuICAgICAgICB6OiAyMixcbiAgICAgICAgcm90WTogTWF0aC5QSSxcbiAgICAgICAgY29sb3I6IDB4MzhiZGY4LFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgaWQ6ICdwb3J0YWxfb2JzX3dpbGRzJyxcbiAgICAgICAgbGFiZWw6ICdQb3J0YWw6IFdoaXNwZXJpbmcgV2lsZHMnLFxuICAgICAgICB0YXJnZXRSZWFsbTogJ3doaXNwZXJpbmdfd2lsZHMnLFxuICAgICAgICB4OiAxMixcbiAgICAgICAgejogMjAsXG4gICAgICAgIHJvdFk6IE1hdGguUEkgKyAwLjM1LFxuICAgICAgICBjb2xvcjogMHg0YWRlODAsXG4gICAgICB9LFxuICAgIF0sXG4gICAgbnBjczogW10sXG4gICAgZW5lbWllczogW1xuICAgICAgeyBpZDogJ29zX2Fjb2x5dGVfMScsIHRlbXBsYXRlSWQ6ICdvYnNpZGlhbl9hY29seXRlJywgeDogLTEyLCB6OiAyLCBwYXRyb2xSYWRpdXM6IDQuNSB9LFxuICAgICAgeyBpZDogJ29zX2Fjb2x5dGVfMicsIHRlbXBsYXRlSWQ6ICdvYnNpZGlhbl9hY29seXRlJywgeDogMTIsIHo6IDIsIHBhdHJvbFJhZGl1czogNC41IH0sXG4gICAgICB7IGlkOiAnb3NfYm9zc19tYWxha29yJywgdGVtcGxhdGVJZDogJ2FyY2hvbl9ib3NzJywgeDogMCwgejogLTksIHBhdHJvbFJhZGl1czogMi44IH0sXG4gICAgXSxcbiAgICBzaGFyZHM6IFtcbiAgICAgIHsgaWQ6ICdzaGFyZF9vc18xJywgeDogLTE1LCB6OiAtOCB9LFxuICAgICAgeyBpZDogJ3NoYXJkX29zXzInLCB4OiAxNSwgejogLTggfSxcbiAgICBdLFxuICAgIHRyZWVzOiBbXSxcbiAgICB0b3dlcnM6IFtcbiAgICAgIHsgeDogLTE4LCB6OiAxMCwgc2NhbGU6IDEuMiwgbW9ub2xpdGg6IHRydWUgfSxcbiAgICAgIHsgeDogMTgsIHo6IDEwLCBzY2FsZTogMS4yLCBtb25vbGl0aDogdHJ1ZSB9LFxuICAgICAgeyB4OiAtMTgsIHo6IC0xMiwgc2NhbGU6IDEuMzUsIG1vbm9saXRoOiB0cnVlIH0sXG4gICAgICB7IHg6IDE4LCB6OiAtMTIsIHNjYWxlOiAxLjM1LCBtb25vbGl0aDogdHJ1ZSB9LFxuICAgICAgeyB4OiAwLCB6OiAtMjYsIHNjYWxlOiAxLjUsIG1vbm9saXRoOiB0cnVlIH0sXG4gICAgXSxcbiAgfSxcbn07XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVJbml0aWFsUHJvZ3Jlc3Npb24oc2Nob29sOiBTY2hvb2xJZCk6IFBsYXllclByb2dyZXNzaW9uIHtcbiAgY29uc3Qgc3RhcnRlclNjaG9vbENhcmRzOiBSZWNvcmQ8U2Nob29sSWQsIHN0cmluZ1tdPiA9IHtcbiAgICBlbWJlcjogWydlbWJlcl9zcGFyaycsICdlbWJlcl9zcGFyaycsICdjaW5kZXJfbGFuY2UnLCAnY2luZGVyX2xhbmNlJ10sXG4gICAgZnJvc3Q6IFsnZnJvc3Rfc2hhcmQnLCAnZnJvc3Rfc2hhcmQnLCAnZ2xhY2llcl9sYW5jZScsICdmcm9zdF9iYXJyaWVyJ10sXG4gICAgdGVtcGVzdDogWyd2b2x0X2pvbHQnLCAndm9sdF9qb2x0JywgJ2dhbGVfc3RyaWtlJywgJ2dhbGVfc3RyaWtlJ10sXG4gICAgdmVyZGFudDogWydicmlhcl9ib2x0JywgJ2JyaWFyX2JvbHQnLCAndmVyZGFudF9tZW5kJywgJ3ZlcmRhbnRfbWVuZCddLFxuICAgIGFzdHJhbDogWydlbWJlcl9zcGFyaycsICdmcm9zdF9zaGFyZCcsICd2b2x0X2pvbHQnLCAnYnJpYXJfYm9sdCddLFxuICB9O1xuXG4gIGNvbnN0IGJhc2VVbmxvY2tlZCA9IFNQRUxMX0NBUkRTLmZpbHRlcigoYykgPT4gIWMudW5sb2NrU291cmNlICYmIGMudW5sb2NrTGV2ZWwgPD0gMSkubWFwKChjKSA9PiBjLmlkKTtcbiAgY29uc3QgZGVjayA9IFtcbiAgICAuLi5zdGFydGVyU2Nob29sQ2FyZHNbc2Nob29sXSxcbiAgICAnYXJjYW5lX2JsYWRlJyxcbiAgICAnYXJjYW5lX2JsYWRlJyxcbiAgICAnYWVnaXNfd2FyZCcsXG4gICAgJ2FlZ2lzX3dhcmQnLFxuICAgICdzaGF0dGVyX2hleCcsXG4gICAgJ3ZlcmRhbnRfbWVuZCcsXG4gIF07XG5cbiAgY29uc3QgcXVlc3RzOiBSZWNvcmQ8c3RyaW5nLCBRdWVzdFByb2dyZXNzPiA9IHt9O1xuICBmb3IgKGNvbnN0IHEgb2YgUVVFU1RfREVGUykge1xuICAgIHF1ZXN0c1txLmlkXSA9IHtcbiAgICAgIHF1ZXN0SWQ6IHEuaWQsXG4gICAgICBzdGF0dXM6IHEuaWQgPT09ICdxX2FjYWRlbXlfdHJpYWwnID8gJ2FjdGl2ZScgOiAnYXZhaWxhYmxlJyxcbiAgICAgIGNvdW50OiAwLFxuICAgIH07XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGxldmVsOiAxLFxuICAgIHhwOiAwLFxuICAgIHhwVG9OZXh0OiAxMDAsXG4gICAgaHA6IDE1MCxcbiAgICBnb2xkOiA2MCxcbiAgICBlc3NlbmNlOiAyLFxuICAgIHNjb3JlOiAwLFxuICAgIGJhdHRsZXNXb246IDAsXG4gICAgb3duZWRHZWFySWRzOiBbJ2hhdF9ub3ZpY2UnLCAncm9iZV9ub3ZpY2UnLCAnYm9vdHNfbm92aWNlJywgJ3N0YWZmX25vdmljZScsICd0b21lX25vdmljZSddLFxuICAgIGVxdWlwcGVkOiB7XG4gICAgICBoYXQ6ICdoYXRfbm92aWNlJyxcbiAgICAgIHJvYmU6ICdyb2JlX25vdmljZScsXG4gICAgICBib290czogJ2Jvb3RzX25vdmljZScsXG4gICAgICBzdGFmZjogJ3N0YWZmX25vdmljZScsXG4gICAgICB0b21lOiAndG9tZV9ub3ZpY2UnLFxuICAgIH0sXG4gICAgdW5sb2NrZWRDYXJkSWRzOiBiYXNlVW5sb2NrZWQsXG4gICAgZGVja0NhcmRJZHM6IGRlY2ssXG4gICAgcGV0OiB7XG4gICAgICBuYW1lOiAnTHVtaScsXG4gICAgICBsZXZlbDogMSxcbiAgICAgIHhwOiAwLFxuICAgICAgeHBUb05leHQ6IDYwLFxuICAgICAgc3RhdHM6IHtcbiAgICAgICAgcG93ZXI6IDAsXG4gICAgICAgIGd1YXJkOiAwLFxuICAgICAgICBjcml0OiAwLFxuICAgICAgICBwaXA6IDAsXG4gICAgICB9LFxuICAgIH0sXG4gICAgcGV0U25hY2tzOiB7XG4gICAgICBzdGFyX2JlcnJ5OiAzLFxuICAgICAgZW1iZXJfYmlzY3VpdDogMSxcbiAgICAgIGFldGhlcl90YXJ0OiAwLFxuICAgIH0sXG4gICAgcXVlc3RzLFxuICAgIHRyYWNrZWRRdWVzdElkOiAncV9hY2FkZW15X3RyaWFsJyxcbiAgICBjb2xsZWN0ZWRTaGFyZHM6IFtdLFxuICAgIG93bmVkTW91bnRJZHM6IFsnZmx5aW5nX2NhcnBldCddLFxuICAgIHNlbGVjdGVkTW91bnRJZDogJ2ZseWluZ19jYXJwZXQnLFxuICAgIHNjYWxpbmdCb3NzZXNEZWZlYXRlZDogMCxcbiAgICBmaW5hbEJvc3NEZWZlYXRlZDogZmFsc2UsXG4gICAgdmlzaXRlZFJlYWxtczogWydzdW5saXRfY291cnR5YXJkJ10sXG4gIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb21wdXRlV29ybGRDb21wbGV0aW9uKHByb2c6IFBsYXllclByb2dyZXNzaW9uKToge1xuICByYXRpbzogbnVtYmVyOyAvLyAwLjAgdG8gMS4wXG4gIHRpZXI6IG51bWJlcjsgIC8vIDEgdG8gNlxuICByZWFsbXNDb25xdWVyZWQ6IG51bWJlcjtcbiAgc2NhbGVkQm9zc0xldmVsOiBudW1iZXI7XG4gIHNjYWxlZEJvc3NIcDogbnVtYmVyO1xuICBzY2FsZWRCb3NzU3BlbGxQb3dlcjogbnVtYmVyO1xuICBzY2FsZWRCb3NzRGVmZW5zZTogbnVtYmVyO1xuICBzY2FsZWRCb3NzRGVjazogc3RyaW5nW107XG59IHtcbiAgY29uc3QgZG9uZVF1ZXN0cyA9IE9iamVjdC52YWx1ZXMocHJvZy5xdWVzdHMpLmZpbHRlcihcbiAgICAocSkgPT4gcS5zdGF0dXMgPT09ICdjb21wbGV0ZWQnIHx8IHEuc3RhdHVzID09PSAndHVybmVkX2luJ1xuICApLmxlbmd0aDtcbiAgY29uc3QgcXVlc3RSYXRpbyA9IE1hdGgubWluKDEsIGRvbmVRdWVzdHMgLyBNYXRoLm1heCgxLCBRVUVTVF9ERUZTLmxlbmd0aCAtIDEpKTtcbiAgY29uc3Qgc2hhcmRSYXRpbyA9IE1hdGgubWluKDEsIHByb2cuY29sbGVjdGVkU2hhcmRzLmxlbmd0aCAvIDgpO1xuICBjb25zdCByZWFsbVJhdGlvID0gTWF0aC5taW4oMSwgKHByb2cudmlzaXRlZFJlYWxtcz8ubGVuZ3RoIHx8IDEpIC8gNCk7XG4gIGNvbnN0IGxldmVsUmF0aW8gPSBNYXRoLm1pbigxLCAocHJvZy5sZXZlbCAtIDEpIC8gNik7XG5cbiAgY29uc3QgcmF0aW8gPSBNYXRoLm1pbigxLCBxdWVzdFJhdGlvICogMC40NSArIGxldmVsUmF0aW8gKiAwLjI1ICsgcmVhbG1SYXRpbyAqIDAuMTUgKyBzaGFyZFJhdGlvICogMC4xNSk7XG4gIGNvbnN0IHRpZXIgPSBNYXRoLm1heCgxLCBNYXRoLm1pbig2LCAxICsgTWF0aC5mbG9vcihyYXRpbyAqIDUuMikpKTtcblxuICAvLyBDb3VudCBob3cgbWFueSByZWFsbSBzdG9yeWxpbmVzIGFyZSBjb21wbGV0ZWRcbiAgY29uc3QgcmVhbG1NYWluUXVlc3RzID0gWydxX2FjYWRlbXlfdHJpYWwnLCAncV93aWxkc19waGFudG9tcycsICdxX3N0b3JtbG9yZF92YW5ndWFyZCcsICdxX29ic2lkaWFuX2Nyb3duJ107XG4gIGNvbnN0IHJlYWxtc0NvbnF1ZXJlZCA9IHJlYWxtTWFpblF1ZXN0cy5maWx0ZXIoKGlkKSA9PiB7XG4gICAgY29uc3QgcyA9IHByb2cucXVlc3RzW2lkXT8uc3RhdHVzO1xuICAgIHJldHVybiBzID09PSAnY29tcGxldGVkJyB8fCBzID09PSAndHVybmVkX2luJztcbiAgfSkubGVuZ3RoO1xuXG4gIGNvbnN0IHNjYWxlZEJvc3NMZXZlbCA9IE1hdGgubWF4KDIsIE1hdGgubWluKDksIHByb2cubGV2ZWwgKyBNYXRoLmZsb29yKHRpZXIgLyAyKSkpO1xuICBjb25zdCBzY2FsZWRCb3NzSHAgPSBNYXRoLnJvdW5kKDE4MCArIHRpZXIgKiA1OCArIHByb2cubGV2ZWwgKiAyMik7XG4gIGNvbnN0IHNjYWxlZEJvc3NTcGVsbFBvd2VyID0gTWF0aC5yb3VuZCgodGllciAtIDEpICogOSArIHByb2cubGV2ZWwgKiAzKTtcbiAgY29uc3Qgc2NhbGVkQm9zc0RlZmVuc2UgPSBNYXRoLm1pbigyNCwgNCArIHRpZXIgKiAzKTtcblxuICBjb25zdCBzY2FsZWRCb3NzRGVjayA9XG4gICAgdGllciA8PSAyXG4gICAgICA/IFsnZW1iZXJfc3BhcmsnLCAnY2luZGVyX2xhbmNlJywgJ2dhbGVfc3RyaWtlJywgJ2FyY2FuZV9ibGFkZScsICdhZWdpc193YXJkJ11cbiAgICAgIDogdGllciA8PSA0XG4gICAgICAgID8gWydjaW5kZXJfbGFuY2UnLCAnc29sYXJfZmxhcmUnLCAnY2hhaW5fbGlnaHRuaW5nJywgJ2FldGhlcl9zdXJnZScsICdmcm9zdF9iYXJyaWVyJywgJ2FzdHJhbF9tZXRlb3InXVxuICAgICAgICA6IFsnc29sYXJfZmxhcmUnLCAndGh1bmRlcl9jcmVzdCcsICdwaG9lbml4X25vdmEnLCAnYWV0aGVyX3N1cmdlJywgJ2dsYWNpYWxfZm9ydHJlc3MnLCAnc3RhcmZhbGxfYmFycmFnZSddO1xuXG4gIHJldHVybiB7XG4gICAgcmF0aW8sXG4gICAgdGllcixcbiAgICByZWFsbXNDb25xdWVyZWQsXG4gICAgc2NhbGVkQm9zc0xldmVsLFxuICAgIHNjYWxlZEJvc3NIcCxcbiAgICBzY2FsZWRCb3NzU3BlbGxQb3dlcixcbiAgICBzY2FsZWRCb3NzRGVmZW5zZSxcbiAgICBzY2FsZWRCb3NzRGVjayxcbiAgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXB1dGVQbGF5ZXJTdGF0cyhwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbik6IHtcbiAgbWF4SHA6IG51bWJlcjtcbiAgc3BlbGxQb3dlclBjdDogbnVtYmVyO1xuICBwb3dlclBpcENoYW5jZTogbnVtYmVyO1xuICBkZWZlbnNlUGN0OiBudW1iZXI7XG4gIGNyaXRDaGFuY2VQY3Q6IG51bWJlcjtcbn0ge1xuICBsZXQgbWF4SHAgPSAxMDAgKyAocHJvZy5sZXZlbCAtIDEpICogMzU7XG4gIGxldCBzcGVsbFBvd2VyUGN0ID0gKHByb2cubGV2ZWwgLSAxKSAqIDU7XG4gIGxldCBwb3dlclBpcENoYW5jZSA9IDMyICsgKHByb2cubGV2ZWwgLSAxKSAqIDU7XG4gIGxldCBkZWZlbnNlUGN0ID0gMDtcbiAgbGV0IGNyaXRDaGFuY2VQY3QgPSA1O1xuXG4gIGNvbnN0IHNsb3RzOiBHZWFyU2xvdFtdID0gWydoYXQnLCAncm9iZScsICdib290cycsICdzdGFmZicsICd0b21lJ107XG4gIGZvciAoY29uc3Qgc2xvdCBvZiBzbG90cykge1xuICAgIGNvbnN0IGl0ZW0gPSBHRUFSX01BUFtwcm9nLmVxdWlwcGVkW3Nsb3RdXTtcbiAgICBpZiAoaXRlbSkge1xuICAgICAgbWF4SHAgKz0gaXRlbS5ib251c0hwO1xuICAgICAgc3BlbGxQb3dlclBjdCArPSBpdGVtLmJvbnVzU3BlbGxQb3dlcjtcbiAgICAgIHBvd2VyUGlwQ2hhbmNlICs9IGl0ZW0uYm9udXNQb3dlclBpcDtcbiAgICAgIGRlZmVuc2VQY3QgKz0gaXRlbS5ib251c0RlZmVuc2U7XG4gICAgfVxuICB9XG5cbiAgLy8gUGV0IGxldmVsIHBhc3NpdmUgYm9udXNlc1xuICBtYXhIcCArPSBwcm9nLnBldC5sZXZlbCAqIDEyO1xuICBzcGVsbFBvd2VyUGN0ICs9IHByb2cucGV0LmxldmVsICogMztcbiAgcG93ZXJQaXBDaGFuY2UgKz0gcHJvZy5wZXQubGV2ZWwgKiAzO1xuXG4gIC8vIFBldCB0cmFpbmVkIHN0YXRzIGJvbnVzZXNcbiAgY29uc3QgcFN0YXRzID0gcHJvZy5wZXQuc3RhdHMgfHwgeyBwb3dlcjogMCwgZ3VhcmQ6IDAsIGNyaXQ6IDAsIHBpcDogMCB9O1xuICBtYXhIcCArPSBwU3RhdHMuZ3VhcmQgKiA0O1xuICBzcGVsbFBvd2VyUGN0ICs9IHBTdGF0cy5wb3dlciAqIDE7XG4gIGRlZmVuc2VQY3QgKz0gTWF0aC5mbG9vcihwU3RhdHMuZ3VhcmQgKiAwLjUpO1xuICBjcml0Q2hhbmNlUGN0ICs9IE1hdGgucm91bmQocFN0YXRzLmNyaXQgKiAxLjUpO1xuICBwb3dlclBpcENoYW5jZSArPSBwU3RhdHMucGlwICogMTtcblxuICByZXR1cm4ge1xuICAgIG1heEhwLFxuICAgIHNwZWxsUG93ZXJQY3QsXG4gICAgcG93ZXJQaXBDaGFuY2U6IE1hdGgubWluKDk1LCBwb3dlclBpcENoYW5jZSksXG4gICAgZGVmZW5zZVBjdDogTWF0aC5taW4oNTAsIGRlZmVuc2VQY3QpLFxuICAgIGNyaXRDaGFuY2VQY3Q6IE1hdGgubWluKDYwLCBjcml0Q2hhbmNlUGN0KSxcbiAgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGdldENhcmRVbmxvY2tMYWJlbChjYXJkOiBTcGVsbENhcmREZWYpOiBzdHJpbmcge1xuICBpZiAoY2FyZC51bmxvY2tIaW50KSByZXR1cm4gY2FyZC51bmxvY2tIaW50O1xuICByZXR1cm4gYFJlcXVpcmVzIFdpemFyZCBMdi4gJHtjYXJkLnVubG9ja0xldmVsfWA7XG59XG4iLCAiaW1wb3J0ICogYXMgVEhSRUUgZnJvbSAndGhyZWUnO1xuaW1wb3J0IHsgR0xURkxvYWRlciB9IGZyb20gJ3RocmVlL2FkZG9ucy9sb2FkZXJzL0dMVEZMb2FkZXIuanMnO1xuaW1wb3J0IHsgRWZmZWN0Q29tcG9zZXIgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvRWZmZWN0Q29tcG9zZXIuanMnO1xuaW1wb3J0IHsgUmVuZGVyUGFzcyB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9SZW5kZXJQYXNzLmpzJztcbmltcG9ydCB7IFVucmVhbEJsb29tUGFzcyB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9VbnJlYWxCbG9vbVBhc3MuanMnO1xuaW1wb3J0IHsgT3V0cHV0UGFzcyB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9PdXRwdXRQYXNzLmpzJztcbmltcG9ydCB7XG4gIE1vdW50SWQsXG4gIFJlYWxtSWQsXG4gIFNwZWxsQ2FyZERlZixcbiAgV2l6YXJkQ3VzdG9taXphdGlvbixcbn0gZnJvbSAnLi90eXBlcyc7XG5pbXBvcnQge1xuICBFTkVNWV9URU1QTEFURVMsXG4gIEdFQVJfTUFQLFxuICBNT1VOVF9NQVAsXG4gIFJFQUxNX0NPTkZJR1MsXG4gIFJlYWxtTnBjRGVmLFxuICBSZWFsbVBvcnRhbERlZixcbiAgU0NIT09MX0lORk8sXG59IGZyb20gJy4vZGF0YSc7XG5pbXBvcnQgeyB3YXJtdXBTaGFkZXJzIH0gZnJvbSAnLi9zaGFkZXJXYXJtdXAnO1xuaW1wb3J0IHsgRWxlbWVudGFsQXVyYVN5c3RlbSB9IGZyb20gJy4vZWxlbWVudGFsQXVyYSc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgUm9hbWluZ0VuZW15RW50aXR5IHtcbiAgaWQ6IHN0cmluZztcbiAgdGVtcGxhdGVJZDogc3RyaW5nO1xuICByb290OiBUSFJFRS5Hcm91cDtcbiAgaG9tZVg6IG51bWJlcjtcbiAgaG9tZVo6IG51bWJlcjtcbiAgcGF0cm9sUmFkaXVzOiBudW1iZXI7XG4gIGFuZ2xlOiBudW1iZXI7XG4gIHNwZWVkOiBudW1iZXI7XG4gIGRlZmVhdGVkOiBib29sZWFuO1xuICByZXNwYXduVGltZXI6IG51bWJlcjtcbiAgYWdncm9SaW5nOiBUSFJFRS5NZXNoO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFdvcmxkUG9ydGFsRW50aXR5IHtcbiAgZGVmOiBSZWFsbVBvcnRhbERlZjtcbiAgcm9vdDogVEhSRUUuR3JvdXA7XG4gIHZvcnRleE1lc2g6IFRIUkVFLk9iamVjdDNEIHwgbnVsbDtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBXb3JsZE5wY0VudGl0eSB7XG4gIGRlZjogUmVhbG1OcGNEZWY7XG4gIHJvb3Q6IFRIUkVFLkdyb3VwO1xuICBtYXJrZXJNZXNoOiBUSFJFRS5NZXNoO1xuICBtYXJrZXJNYXQ6IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFdvcmxkU2hhcmRFbnRpdHkge1xuICBpZDogc3RyaW5nO1xuICByb290OiBUSFJFRS5Hcm91cDtcbiAgY29sbGVjdGVkOiBib29sZWFuO1xufVxuXG5pbnRlcmZhY2UgU3BhcmtQYXJ0aWNsZSB7XG4gIG1lc2g6IFRIUkVFLk1lc2g7XG4gIHZlbDogVEhSRUUuVmVjdG9yMztcbiAgbGlmZTogbnVtYmVyO1xuICBtYXhMaWZlOiBudW1iZXI7XG59XG5cbmludGVyZmFjZSBTcGVsbFByb2plY3RpbGUge1xuICBtZXNoOiBUSFJFRS5NZXNoO1xuICBzdGFydDogVEhSRUUuVmVjdG9yMztcbiAgZW5kOiBUSFJFRS5WZWN0b3IzO1xuICB0OiBudW1iZXI7XG4gIGR1cmF0aW9uOiBudW1iZXI7XG4gIGNvbG9yOiBudW1iZXI7XG4gIG9uSW1wYWN0OiAoKSA9PiB2b2lkO1xufVxuXG5leHBvcnQgY2xhc3MgR2FtZVdvcmxkIHtcbiAgcHVibGljIHJlbmRlcmVyOiBUSFJFRS5XZWJHTFJlbmRlcmVyO1xuICBwdWJsaWMgc2NlbmU6IFRIUkVFLlNjZW5lO1xuICBwdWJsaWMgY2FtZXJhOiBUSFJFRS5QZXJzcGVjdGl2ZUNhbWVyYTtcbiAgcHVibGljIGNvbXBvc2VyOiBFZmZlY3RDb21wb3NlcjtcblxuICBwcml2YXRlIGhlbWlMaWdodDogVEhSRUUuSGVtaXNwaGVyZUxpZ2h0O1xuICBwcml2YXRlIHN1bkxpZ2h0OiBUSFJFRS5EaXJlY3Rpb25hbExpZ2h0O1xuICBwcml2YXRlIHJpbUxpZ2h0OiBUSFJFRS5EaXJlY3Rpb25hbExpZ2h0O1xuICBwcml2YXRlIHNreU1hdDogVEhSRUUuU2hhZGVyTWF0ZXJpYWw7XG4gIHByaXZhdGUgZ3JvdW5kTWVzaDogVEhSRUUuTWVzaDtcbiAgcHJpdmF0ZSBncm91bmRUZXh0dXJlczogUGFydGlhbDxSZWNvcmQ8UmVhbG1JZCwgVEhSRUUuVGV4dHVyZT4+ID0ge307XG5cbiAgLy8gTG9hZGVkIEdMQiB0ZW1wbGF0ZXNcbiAgcHJpdmF0ZSB3aXphcmRUZW1wbGF0ZTogVEhSRUUuR3JvdXAgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwZXRUZW1wbGF0ZTogVEhSRUUuR3JvdXAgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBlbmVteVRlbXBsYXRlczogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG4gIHByaXZhdGUgcHJvcFRlbXBsYXRlczogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG4gIHByaXZhdGUgbW91bnRUZW1wbGF0ZXM6IFJlY29yZDxzdHJpbmcsIFRIUkVFLk9iamVjdDNEPiA9IHt9O1xuXG4gIC8vIExpdmUgYWN0b3JzXG4gIHB1YmxpYyBwbGF5ZXJSb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gIHByaXZhdGUgcGxheWVyTW9kZWw6IFRIUkVFLkdyb3VwIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgcGxheWVyTWF0ZXJpYWxzOiBSZWNvcmQ8c3RyaW5nLCBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbD4gPSB7fTtcbiAgcHJpdmF0ZSBwbGF5ZXJQYXJ0czogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG4gIHByaXZhdGUgcGxheWVyU2hhZG93OiBUSFJFRS5NZXNoO1xuICBwcml2YXRlIHBsYXllckF1cmEgPSBuZXcgRWxlbWVudGFsQXVyYVN5c3RlbSgnZW1iZXInKTtcblxuICAvLyBNb3VudCBzdGF0ZVxuICBwcml2YXRlIG1vdW50Um9vdCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBwcml2YXRlIG1vdW50TW9kZWw6IFRIUkVFLk9iamVjdDNEIHwgbnVsbCA9IG51bGw7XG4gIHB1YmxpYyBhY3RpdmVNb3VudElkOiBNb3VudElkIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgbW91bnRQb3BUaW1lciA9IDA7XG4gIHByaXZhdGUgbW91bnRUcmFpbEFjY3VtID0gMDtcbiAgcHJpdmF0ZSBzdGFnTGVnczogUmVjb3JkPHN0cmluZywgVEhSRUUuT2JqZWN0M0Q+ID0ge307XG5cbiAgcHVibGljIHBldFJvb3QgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgcHJpdmF0ZSBwZXRNb2RlbDogVEhSRUUuR3JvdXAgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwZXRXaW5nTDogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBwZXRXaW5nUjogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcblxuICAvLyBSZWFsbSBkeW5hbWljIGdyb3VwXG4gIHByaXZhdGUgcmVhbG1Hcm91cCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBwdWJsaWMgcG9ydGFsczogV29ybGRQb3J0YWxFbnRpdHlbXSA9IFtdO1xuICBwdWJsaWMgbnBjczogV29ybGROcGNFbnRpdHlbXSA9IFtdO1xuICBwdWJsaWMgZW5lbWllczogUm9hbWluZ0VuZW15RW50aXR5W10gPSBbXTtcbiAgcHVibGljIHNoYXJkczogV29ybGRTaGFyZEVudGl0eVtdID0gW107XG4gIHB1YmxpYyBjb2xsaWRlcnM6IEFycmF5PHsgeDogbnVtYmVyOyB6OiBudW1iZXI7IHI6IG51bWJlciB9PiA9IFtdO1xuICBwcml2YXRlIHN0b3JtU3BpcmVPcmJzOiBUSFJFRS5PYmplY3QzRFtdID0gW107XG4gIHByaXZhdGUgcGF2aWxpb25SaW5nOiBUSFJFRS5NZXNoIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgcGF2aWxpb25QZXQ6IFRIUkVFLk9iamVjdDNEIHwgbnVsbCA9IG51bGw7XG4gIHB1YmxpYyBmaW5hbEJvc3NBbHRhclBvczogVEhSRUUuVmVjdG9yMyB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIGZpbmFsQm9zc1NlYWxSaW5nOiBUSFJFRS5NZXNoIHwgbnVsbCA9IG51bGw7XG5cbiAgLy8gRHluYW1pYyBTY2FsaW5nIFJpdmFsIEJvc3MgZW50aXR5IGluIHRoZSBjdXJyZW50IHJlYWxtXG4gIHB1YmxpYyBzY2FsaW5nQm9zczoge1xuICAgIGlkOiBzdHJpbmc7XG4gICAgbGV2ZWw6IG51bWJlcjtcbiAgICB0aWVyOiBudW1iZXI7XG4gICAgcm9vdDogVEhSRUUuR3JvdXA7XG4gICAgYmVhY29uOiBUSFJFRS5NZXNoO1xuICAgIGhvbWVYOiBudW1iZXI7XG4gICAgaG9tZVo6IG51bWJlcjtcbiAgICBhbmdsZTogbnVtYmVyO1xuICAgIHRpbWVSZW1haW5pbmc6IG51bWJlcjtcbiAgfSB8IG51bGwgPSBudWxsO1xuXG4gIC8vIEJhdHRsZSBzdGFnZSAoc3VwcG9ydHMgMSBvciAzIGVuZW1pZXMpXG4gIHByaXZhdGUgYmF0dGxlR3JvdXAgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgcHJpdmF0ZSBiYXR0bGVFbmVteU1vZGVsczogVEhSRUUuT2JqZWN0M0RbXSA9IFtdO1xuICBwcml2YXRlIGJhdHRsZUVuZW15UG9zaXRpb25zOiBUSFJFRS5WZWN0b3IzW10gPSBbbmV3IFRIUkVFLlZlY3RvcjMoMCwgMCwgLTQuNSldO1xuICBwcml2YXRlIGJhdHRsZVJpbmdNZXNoOiBUSFJFRS5NZXNoO1xuICBwcml2YXRlIGJhdHRsZVdhcmRNZXNoOiBUSFJFRS5NZXNoO1xuICBwcml2YXRlIGJhdHRsZUVuZW15UG9zID0gbmV3IFRIUkVFLlZlY3RvcjMoMCwgMCwgLTQuNSk7XG4gIHByaXZhdGUgYmF0dGxlUGxheWVyUG9zID0gbmV3IFRIUkVFLlZlY3RvcjMoMCwgMCwgNC41KTtcblxuICAvLyBWRlggcG9vbHNcbiAgcHJpdmF0ZSBzcGFya1Bvb2w6IFNwYXJrUGFydGljbGVbXSA9IFtdO1xuICBwcml2YXRlIGFjdGl2ZVByb2plY3RpbGVzOiBTcGVsbFByb2plY3RpbGVbXSA9IFtdO1xuICBwcml2YXRlIGNvbnRhY3RTaGFkb3dNYXQ6IFRIUkVFLlNoYWRlck1hdGVyaWFsO1xuXG4gIC8vIFBsYXllciBwaHlzaWNzICYgY2FtZXJhIHN0YXRlXG4gIHB1YmxpYyBwbGF5ZXJQb3MgPSBuZXcgVEhSRUUuVmVjdG9yMygwLCAwLCAxMik7XG4gIHB1YmxpYyBwbGF5ZXJWZWxZID0gMDtcbiAgcHVibGljIHBsYXllcllhdyA9IE1hdGguUEk7XG4gIHB1YmxpYyBpc0dyb3VuZGVkID0gdHJ1ZTtcbiAgcHVibGljIGNhbVlhdyA9IDA7XG4gIHB1YmxpYyBjYW1QaXRjaCA9IDAuMzQ7XG4gIHByaXZhdGUgY2FtU2hha2UgPSAwO1xuICBwcml2YXRlIGFuaW1UaW1lID0gMDtcbiAgcHJpdmF0ZSBwbGF5ZXJDYXN0QW5pbSA9IDA7XG4gIHByaXZhdGUgZW5lbXlIaXRGbGFzaCA9IDA7XG4gIHByaXZhdGUgZW5lbXlIaXRJbmRleCA9IDA7XG4gIHByaXZhdGUgcGxheWVySGl0Rmxhc2ggPSAwO1xuXG4gIHB1YmxpYyBjdXJyZW50UmVhbG06IFJlYWxtSWQgPSAnc3VubGl0X2NvdXJ0eWFyZCc7XG5cbiAgY29uc3RydWN0b3IoY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCkge1xuICAgIHRoaXMucmVuZGVyZXIgPSBuZXcgVEhSRUUuV2ViR0xSZW5kZXJlcih7IGNhbnZhcywgYW50aWFsaWFzOiB0cnVlLCBwb3dlclByZWZlcmVuY2U6ICdoaWdoLXBlcmZvcm1hbmNlJyB9KTtcbiAgICB0aGlzLnJlbmRlcmVyLnNldFBpeGVsUmF0aW8oTWF0aC5taW4od2luZG93LmRldmljZVBpeGVsUmF0aW8gfHwgMSwgMS41KSk7XG4gICAgdGhpcy5yZW5kZXJlci5zZXRTaXplKHdpbmRvdy5pbm5lcldpZHRoLCB3aW5kb3cuaW5uZXJIZWlnaHQpO1xuICAgIHRoaXMucmVuZGVyZXIub3V0cHV0Q29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICAgIHRoaXMucmVuZGVyZXIudG9uZU1hcHBpbmcgPSBUSFJFRS5BQ0VTRmlsbWljVG9uZU1hcHBpbmc7XG4gICAgdGhpcy5yZW5kZXJlci50b25lTWFwcGluZ0V4cG9zdXJlID0gMS4wNTtcbiAgICB0aGlzLnJlbmRlcmVyLnNoYWRvd01hcC5lbmFibGVkID0gdHJ1ZTtcbiAgICB0aGlzLnJlbmRlcmVyLnNoYWRvd01hcC50eXBlID0gVEhSRUUuUENGU2hhZG93TWFwO1xuXG4gICAgdGhpcy5zY2VuZSA9IG5ldyBUSFJFRS5TY2VuZSgpO1xuICAgIHRoaXMuc2NlbmUuZm9nID0gbmV3IFRIUkVFLkZvZygweGQ5YzJhMywgMzYsIDk1KTtcblxuICAgIHRoaXMuY2FtZXJhID0gbmV3IFRIUkVFLlBlcnNwZWN0aXZlQ2FtZXJhKDU2LCB3aW5kb3cuaW5uZXJXaWR0aCAvIHdpbmRvdy5pbm5lckhlaWdodCwgMC4yLCAyNDApO1xuXG4gICAgLy8gMy1wb2ludCB3b3JsZCBsaWdodCByaWcgKGtlcHQgY29uc3RhbnQgZm9yIFdlYkdMMiBzaGFkZXIgc3RhYmlsaXR5KVxuICAgIHRoaXMuaGVtaUxpZ2h0ID0gbmV3IFRIUkVFLkhlbWlzcGhlcmVMaWdodCgweGZmZjNkNiwgMHg0YjVlNGEsIDEuNDUpO1xuICAgIHRoaXMuc2NlbmUuYWRkKHRoaXMuaGVtaUxpZ2h0KTtcblxuICAgIHRoaXMuc3VuTGlnaHQgPSBuZXcgVEhSRUUuRGlyZWN0aW9uYWxMaWdodCgweGZmZjBjYywgMi41KTtcbiAgICB0aGlzLnN1bkxpZ2h0LnBvc2l0aW9uLnNldCgxOCwgMzIsIDE2KTtcbiAgICB0aGlzLnN1bkxpZ2h0LmNhc3RTaGFkb3cgPSB0cnVlO1xuICAgIHRoaXMuc3VuTGlnaHQuc2hhZG93Lm1hcFNpemUuc2V0KDEwMjQsIDEwMjQpO1xuICAgIHRoaXMuc3VuTGlnaHQuc2hhZG93LmNhbWVyYS5uZWFyID0gMjtcbiAgICB0aGlzLnN1bkxpZ2h0LnNoYWRvdy5jYW1lcmEuZmFyID0gOTU7XG4gICAgdGhpcy5zdW5MaWdodC5zaGFkb3cuY2FtZXJhLmxlZnQgPSAtMjg7XG4gICAgdGhpcy5zdW5MaWdodC5zaGFkb3cuY2FtZXJhLnJpZ2h0ID0gMjg7XG4gICAgdGhpcy5zdW5MaWdodC5zaGFkb3cuY2FtZXJhLnRvcCA9IDI4O1xuICAgIHRoaXMuc3VuTGlnaHQuc2hhZG93LmNhbWVyYS5ib3R0b20gPSAtMjg7XG4gICAgdGhpcy5zdW5MaWdodC5zaGFkb3cuYmlhcyA9IC0wLjAwMDU7XG4gICAgdGhpcy5zY2VuZS5hZGQodGhpcy5zdW5MaWdodCk7XG4gICAgdGhpcy5zY2VuZS5hZGQodGhpcy5zdW5MaWdodC50YXJnZXQpO1xuXG4gICAgdGhpcy5yaW1MaWdodCA9IG5ldyBUSFJFRS5EaXJlY3Rpb25hbExpZ2h0KDB4OWVjNWZmLCAwLjY1KTtcbiAgICB0aGlzLnJpbUxpZ2h0LnBvc2l0aW9uLnNldCgtMjAsIDE0LCAtMTgpO1xuICAgIHRoaXMuc2NlbmUuYWRkKHRoaXMucmltTGlnaHQpO1xuXG4gICAgLy8gQXRtb3NwaGVyaWMgZ3JhZGllbnQgc2t5IGRvbWVcbiAgICB0aGlzLnNreU1hdCA9IG5ldyBUSFJFRS5TaGFkZXJNYXRlcmlhbCh7XG4gICAgICBzaWRlOiBUSFJFRS5CYWNrU2lkZSxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgICAgdW5pZm9ybXM6IHtcbiAgICAgICAgdVplbml0aDogeyB2YWx1ZTogbmV3IFRIUkVFLkNvbG9yKCcjMmE1ZGIwJykgfSxcbiAgICAgICAgdUhvcml6b246IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignI2Y0YzU4NycpIH0sXG4gICAgICAgIHVHcm91bmQ6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignIzNkNGYzOCcpIH0sXG4gICAgICB9LFxuICAgICAgdmVydGV4U2hhZGVyOiBgXG4gICAgICAgIHZhcnlpbmcgdmVjMyB2V29ybGREaXI7XG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICB2ZWM0IHdwID0gbW9kZWxNYXRyaXggKiB2ZWM0KHBvc2l0aW9uLCAxLjApO1xuICAgICAgICAgIHZXb3JsZERpciA9IG5vcm1hbGl6ZShtYXQzKG1vZGVsTWF0cml4KSAqIHBvc2l0aW9uKTtcbiAgICAgICAgICBnbF9Qb3NpdGlvbiA9IHByb2plY3Rpb25NYXRyaXggKiB2aWV3TWF0cml4ICogd3A7XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgICBmcmFnbWVudFNoYWRlcjogYFxuICAgICAgICB1bmlmb3JtIHZlYzMgdVplbml0aDtcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVIb3Jpem9uO1xuICAgICAgICB1bmlmb3JtIHZlYzMgdUdyb3VuZDtcbiAgICAgICAgdmFyeWluZyB2ZWMzIHZXb3JsZERpcjtcbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIGZsb2F0IGggPSBjbGFtcCh2V29ybGREaXIueSwgLTEuMCwgMS4wKTtcbiAgICAgICAgICB2ZWMzIGNvbCA9IGggPj0gMC4wXG4gICAgICAgICAgICA/IG1peCh1SG9yaXpvbiwgdVplbml0aCwgcG93KG1heChoLCAxZS00KSwgMC41NSkpXG4gICAgICAgICAgICA6IG1peCh1SG9yaXpvbiwgdUdyb3VuZCwgcG93KG1heCgtaCwgMWUtNCksIDAuNDUpKTtcbiAgICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCwgMS4wKTtcbiAgICAgICAgICAjaW5jbHVkZSA8dG9uZW1hcHBpbmdfZnJhZ21lbnQ+XG4gICAgICAgICAgI2luY2x1ZGUgPGNvbG9yc3BhY2VfZnJhZ21lbnQ+XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgfSk7XG4gICAgY29uc3Qgc2t5RG9tZSA9IG5ldyBUSFJFRS5NZXNoKG5ldyBUSFJFRS5TcGhlcmVHZW9tZXRyeSgxNDAsIDI0LCAxNiksIHRoaXMuc2t5TWF0KTtcbiAgICBza3lEb21lLmZydXN0dW1DdWxsZWQgPSBmYWxzZTtcbiAgICB0aGlzLnNjZW5lLmFkZChza3lEb21lKTtcblxuICAgIC8vIENvbnRhY3Qgc2hhZG93IHNoYWRlciBtYXRlcmlhbFxuICAgIHRoaXMuY29udGFjdFNoYWRvd01hdCA9IG5ldyBUSFJFRS5TaGFkZXJNYXRlcmlhbCh7XG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgICAgcG9seWdvbk9mZnNldDogdHJ1ZSxcbiAgICAgIHBvbHlnb25PZmZzZXRGYWN0b3I6IC0xLFxuICAgICAgdW5pZm9ybXM6IHsgdU9wYWNpdHk6IHsgdmFsdWU6IDAuNDUgfSB9LFxuICAgICAgdmVydGV4U2hhZGVyOiBgXG4gICAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICB2VXYgPSB1djtcbiAgICAgICAgICBnbF9Qb3NpdGlvbiA9IHByb2plY3Rpb25NYXRyaXggKiBtb2RlbFZpZXdNYXRyaXggKiB2ZWM0KHBvc2l0aW9uLCAxLjApO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1T3BhY2l0eTtcbiAgICAgICAgdmFyeWluZyB2ZWMyIHZVdjtcbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIGZsb2F0IGQgPSBsZW5ndGgodlV2IC0gMC41KSAqIDIuMDtcbiAgICAgICAgICBmbG9hdCBhbHBoYSA9ICgxLjAgLSBzbW9vdGhzdGVwKDAuMTUsIDEuMCwgZCkpICogdU9wYWNpdHk7XG4gICAgICAgICAgZ2xfRnJhZ0NvbG9yID0gdmVjNCgwLjA0LCAwLjAzLCAwLjA4LCBhbHBoYSk7XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgfSk7XG5cbiAgICAvLyBHcm91bmQgcGxhbmVcbiAgICBjb25zdCBncm91bmRHZW8gPSBuZXcgVEhSRUUuQ2lyY2xlR2VvbWV0cnkoNDIsIDQ4KTtcbiAgICBncm91bmRHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgIGNvbnN0IGdyb3VuZE1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7IGNvbG9yOiAweGZmZmZmZiwgcm91Z2huZXNzOiAwLjg1LCBtZXRhbG5lc3M6IDAuMDUgfSk7XG4gICAgdGhpcy5ncm91bmRNZXNoID0gbmV3IFRIUkVFLk1lc2goZ3JvdW5kR2VvLCBncm91bmRNYXQpO1xuICAgIHRoaXMuZ3JvdW5kTWVzaC5yZWNlaXZlU2hhZG93ID0gdHJ1ZTtcbiAgICB0aGlzLnNjZW5lLmFkZCh0aGlzLmdyb3VuZE1lc2gpO1xuXG4gICAgLy8gUGxheWVyICYgUGV0IGdyb3Vwc1xuICAgIHRoaXMucGxheWVyU2hhZG93ID0gdGhpcy5jcmVhdGVDb250YWN0U2hhZG93KDEuMyk7XG4gICAgdGhpcy5wbGF5ZXJSb290LmFkZCh0aGlzLnBsYXllclNoYWRvdyk7XG4gICAgdGhpcy5wbGF5ZXJSb290LmFkZCh0aGlzLnBsYXllckF1cmEucm9vdCk7XG4gICAgdGhpcy5wbGF5ZXJSb290LmFkZCh0aGlzLm1vdW50Um9vdCk7XG4gICAgdGhpcy5zY2VuZS5hZGQodGhpcy5wbGF5ZXJSb290KTtcbiAgICB0aGlzLnNjZW5lLmFkZCh0aGlzLnBldFJvb3QpO1xuICAgIHRoaXMuc2NlbmUuYWRkKHRoaXMucmVhbG1Hcm91cCk7XG5cbiAgICAvLyBCYXR0bGUgRHVlbCBDaXJjbGUgZ3JvdXBcbiAgICB0aGlzLmJhdHRsZUdyb3VwLnZpc2libGUgPSBmYWxzZTtcbiAgICBjb25zdCByaW5nR2VvID0gbmV3IFRIUkVFLlJpbmdHZW9tZXRyeSg1LjYsIDYuMiwgNDgpO1xuICAgIHJpbmdHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgIGNvbnN0IHJpbmdNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IDB4ZjRjYzZjLFxuICAgICAgZW1pc3NpdmU6IDB4ZjRjYzZjLFxuICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuNSxcbiAgICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gICAgICByb3VnaG5lc3M6IDAuMyxcbiAgICB9KTtcbiAgICB0aGlzLmJhdHRsZVJpbmdNZXNoID0gbmV3IFRIUkVFLk1lc2gocmluZ0dlbywgcmluZ01hdCk7XG4gICAgdGhpcy5iYXR0bGVSaW5nTWVzaC5wb3NpdGlvbi55ID0gMC4wNTtcbiAgICB0aGlzLmJhdHRsZUdyb3VwLmFkZCh0aGlzLmJhdHRsZVJpbmdNZXNoKTtcblxuICAgIC8vIElubmVyIHJ1bmUgc2lnaWxcbiAgICBjb25zdCBpbm5lckdlbyA9IG5ldyBUSFJFRS5SaW5nR2VvbWV0cnkoMi4yLCAyLjQsIDMyKTtcbiAgICBpbm5lckdlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gICAgY29uc3QgaW5uZXJNZXNoID0gbmV3IFRIUkVFLk1lc2goaW5uZXJHZW8sIHJpbmdNYXQpO1xuICAgIGlubmVyTWVzaC5wb3NpdGlvbi55ID0gMC4wNTtcbiAgICB0aGlzLmJhdHRsZUdyb3VwLmFkZChpbm5lck1lc2gpO1xuXG4gICAgLy8gV2FyZCBzaGllbGQgc3BoZXJlIChzaG93biB3aGVuIHBsYXllciBoYXMgYWN0aXZlIHBsYXllci1jYXN0IHdhcmQpXG4gICAgY29uc3Qgd2FyZEdlbyA9IG5ldyBUSFJFRS5TcGhlcmVHZW9tZXRyeSgxLjM1LCAyMCwgMTQpO1xuICAgIGNvbnN0IHdhcmRNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IDB4NGNjOWYwLFxuICAgICAgZW1pc3NpdmU6IDB4NGNjOWYwLFxuICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuMixcbiAgICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgICAgb3BhY2l0eTogMC4yOCxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgICAgcm91Z2huZXNzOiAwLjE1LFxuICAgIH0pO1xuICAgIHRoaXMuYmF0dGxlV2FyZE1lc2ggPSBuZXcgVEhSRUUuTWVzaCh3YXJkR2VvLCB3YXJkTWF0KTtcbiAgICB0aGlzLmJhdHRsZVdhcmRNZXNoLnBvc2l0aW9uLnNldCgwLCAxLjE1LCAwKTtcbiAgICB0aGlzLmJhdHRsZVdhcmRNZXNoLnZpc2libGUgPSBmYWxzZTtcbiAgICB0aGlzLnBsYXllclJvb3QuYWRkKHRoaXMuYmF0dGxlV2FyZE1lc2gpO1xuXG4gICAgdGhpcy5zY2VuZS5hZGQodGhpcy5iYXR0bGVHcm91cCk7XG5cbiAgICAvLyBQb3N0LXByb2Nlc3NpbmcgY29tcG9zZXIgKHNlbGVjdGl2ZSBibG9vbSBmb3IgZ2xvd2luZyBwb3J0YWxzLCBjcnlzdGFscyAmIHNwZWxsIHNwYXJrcylcbiAgICB0aGlzLmNvbXBvc2VyID0gbmV3IEVmZmVjdENvbXBvc2VyKHRoaXMucmVuZGVyZXIpO1xuICAgIHRoaXMuY29tcG9zZXIuYWRkUGFzcyhuZXcgUmVuZGVyUGFzcyh0aGlzLnNjZW5lLCB0aGlzLmNhbWVyYSkpO1xuICAgIGNvbnN0IGJsb29tID0gbmV3IFVucmVhbEJsb29tUGFzcyhcbiAgICAgIG5ldyBUSFJFRS5WZWN0b3IyKE1hdGguZmxvb3Iod2luZG93LmlubmVyV2lkdGggLyAyKSwgTWF0aC5mbG9vcih3aW5kb3cuaW5uZXJIZWlnaHQgLyAyKSksXG4gICAgICAwLjI4LFxuICAgICAgMC40MixcbiAgICAgIDAuOVxuICAgICk7XG4gICAgdGhpcy5jb21wb3Nlci5hZGRQYXNzKGJsb29tKTtcbiAgICB0aGlzLmNvbXBvc2VyLmFkZFBhc3MobmV3IE91dHB1dFBhc3MoKSk7XG5cbiAgICAvLyBQcmUtYWxsb2NhdGUgc3BhcmsgcGFydGljbGUgcG9vbFxuICAgIGNvbnN0IHNwYXJrR2VvID0gbmV3IFRIUkVFLk9jdGFoZWRyb25HZW9tZXRyeSgwLjE0LCAwKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDkwOyBpKyspIHtcbiAgICAgIGNvbnN0IG1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICAgIGNvbG9yOiAweGZmZmZmZixcbiAgICAgICAgZW1pc3NpdmU6IDB4ZmZhYTQ0LFxuICAgICAgICBlbWlzc2l2ZUludGVuc2l0eTogMi4wLFxuICAgICAgICByb3VnaG5lc3M6IDAuMixcbiAgICAgIH0pO1xuICAgICAgY29uc3QgbWVzaCA9IG5ldyBUSFJFRS5NZXNoKHNwYXJrR2VvLCBtYXQpO1xuICAgICAgbWVzaC52aXNpYmxlID0gZmFsc2U7XG4gICAgICB0aGlzLnNjZW5lLmFkZChtZXNoKTtcbiAgICAgIHRoaXMuc3BhcmtQb29sLnB1c2goeyBtZXNoLCB2ZWw6IG5ldyBUSFJFRS5WZWN0b3IzKCksIGxpZmU6IDAsIG1heExpZmU6IDEgfSk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGFzeW5jIGxvYWRBc3NldHMoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgZ2x0ZkxvYWRlciA9IG5ldyBHTFRGTG9hZGVyKCk7XG4gICAgY29uc3QgdGV4TG9hZGVyID0gbmV3IFRIUkVFLlRleHR1cmVMb2FkZXIoKTtcblxuICAgIGNvbnN0IFt3aXpHbHRmLCBwZXRHbHRmLCBlbmVtaWVzR2x0ZiwgcHJvcHNHbHRmLCBtb3VudHNHbHRmLCB0Q291cnQsIHRXaWxkcywgdFRlbXBlc3QsIHRPYnNdID0gYXdhaXQgUHJvbWlzZS5hbGwoW1xuICAgICAgZ2x0ZkxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvd2l6YXJkLmdsYicpLFxuICAgICAgZ2x0ZkxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvcGV0LmdsYicpLFxuICAgICAgZ2x0ZkxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvZW5lbWllcy5nbGInKSxcbiAgICAgIGdsdGZMb2FkZXIubG9hZEFzeW5jKCdhc3NldHMvbW9kZWxzL3Byb3BzLmdsYicpLFxuICAgICAgZ2x0ZkxvYWRlci5sb2FkQXN5bmMoJ2Fzc2V0cy9tb2RlbHMvbW91bnRzLmdsYicpLFxuICAgICAgdGV4TG9hZGVyLmxvYWRBc3luYyhSRUFMTV9DT05GSUdTLnN1bmxpdF9jb3VydHlhcmQudGV4dHVyZVBhdGgpLFxuICAgICAgdGV4TG9hZGVyLmxvYWRBc3luYyhSRUFMTV9DT05GSUdTLndoaXNwZXJpbmdfd2lsZHMudGV4dHVyZVBhdGgpLFxuICAgICAgdGV4TG9hZGVyLmxvYWRBc3luYyhSRUFMTV9DT05GSUdTLnRlbXBlc3RfY3JhZ3MudGV4dHVyZVBhdGgpLFxuICAgICAgdGV4TG9hZGVyLmxvYWRBc3luYyhSRUFMTV9DT05GSUdTLm9ic2lkaWFuX3NwaXJlLnRleHR1cmVQYXRoKSxcbiAgICBdKTtcblxuICAgIGZvciAoY29uc3QgdGV4IG9mIFt0Q291cnQsIHRXaWxkcywgdFRlbXBlc3QsIHRPYnNdKSB7XG4gICAgICB0ZXguY29sb3JTcGFjZSA9IFRIUkVFLlNSR0JDb2xvclNwYWNlO1xuICAgICAgdGV4LndyYXBTID0gVEhSRUUuUmVwZWF0V3JhcHBpbmc7XG4gICAgICB0ZXgud3JhcFQgPSBUSFJFRS5SZXBlYXRXcmFwcGluZztcbiAgICAgIHRleC5yZXBlYXQuc2V0KDE0LCAxNCk7XG4gICAgICB0ZXguYW5pc290cm9weSA9IDQ7XG4gICAgfVxuICAgIHRoaXMuZ3JvdW5kVGV4dHVyZXMuc3VubGl0X2NvdXJ0eWFyZCA9IHRDb3VydDtcbiAgICB0aGlzLmdyb3VuZFRleHR1cmVzLndoaXNwZXJpbmdfd2lsZHMgPSB0V2lsZHM7XG4gICAgdGhpcy5ncm91bmRUZXh0dXJlcy50ZW1wZXN0X2NyYWdzID0gdFRlbXBlc3Q7XG4gICAgdGhpcy5ncm91bmRUZXh0dXJlcy5vYnNpZGlhbl9zcGlyZSA9IHRPYnM7XG5cbiAgICB0aGlzLndpemFyZFRlbXBsYXRlID0gd2l6R2x0Zi5zY2VuZTtcbiAgICB0aGlzLnBldFRlbXBsYXRlID0gcGV0R2x0Zi5zY2VuZTtcblxuICAgIGZvciAoY29uc3QgY2hpbGQgb2YgZW5lbWllc0dsdGYuc2NlbmUuY2hpbGRyZW4pIHtcbiAgICAgIHRoaXMuZW5lbXlUZW1wbGF0ZXNbY2hpbGQubmFtZV0gPSBjaGlsZDtcbiAgICB9XG4gICAgZm9yIChjb25zdCBjaGlsZCBvZiBwcm9wc0dsdGYuc2NlbmUuY2hpbGRyZW4pIHtcbiAgICAgIHRoaXMucHJvcFRlbXBsYXRlc1tjaGlsZC5uYW1lXSA9IGNoaWxkO1xuICAgIH1cbiAgICBmb3IgKGNvbnN0IGNoaWxkIG9mIG1vdW50c0dsdGYuc2NlbmUuY2hpbGRyZW4pIHtcbiAgICAgIHRoaXMubW91bnRUZW1wbGF0ZXNbY2hpbGQubmFtZV0gPSBjaGlsZDtcbiAgICB9XG5cbiAgICB0aGlzLnNldHVwUGxheWVyQW5kUGV0KCk7XG4gICAgdGhpcy5sb2FkUmVhbG0oJ3N1bmxpdF9jb3VydHlhcmQnLCBbXSk7XG5cbiAgICBhd2FpdCB3YXJtdXBTaGFkZXJzKHtcbiAgICAgIHJlbmRlcmVyOiB0aGlzLnJlbmRlcmVyLFxuICAgICAgc2NlbmU6IHRoaXMuc2NlbmUsXG4gICAgICBjYW1lcmE6IHRoaXMuY2FtZXJhLFxuICAgICAgY29tcG9zZXI6IHRoaXMuY29tcG9zZXIsXG4gICAgICBkZWZlcnJlZE9iamVjdHM6IE9iamVjdC52YWx1ZXModGhpcy5tb3VudFRlbXBsYXRlcyksXG4gICAgICB0ZXh0dXJlczogW3RDb3VydCwgdFdpbGRzLCB0VGVtcGVzdCwgdE9ic10sXG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHNldHVwUGxheWVyQW5kUGV0KCk6IHZvaWQge1xuICAgIGlmICh0aGlzLndpemFyZFRlbXBsYXRlKSB7XG4gICAgICB0aGlzLnBsYXllck1vZGVsID0gdGhpcy53aXphcmRUZW1wbGF0ZS5jbG9uZSh0cnVlKTtcbiAgICAgIHRoaXMucGxheWVyTW9kZWwucm90YXRpb24ueSA9IE1hdGguUEk7XG4gICAgICB0aGlzLnBsYXllck1vZGVsLnRyYXZlcnNlKChvYmopID0+IHtcbiAgICAgICAgaWYgKG9iaiBpbnN0YW5jZW9mIFRIUkVFLk1lc2gpIHtcbiAgICAgICAgICBvYmouY2FzdFNoYWRvdyA9IHRydWU7XG4gICAgICAgICAgb2JqLnJlY2VpdmVTaGFkb3cgPSB0cnVlO1xuICAgICAgICAgIGNvbnN0IG9yaWcgPSBvYmoubWF0ZXJpYWwgYXMgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWw7XG4gICAgICAgICAgaWYgKG9yaWcgJiYgb3JpZy5uYW1lKSB7XG4gICAgICAgICAgICBpZiAoIXRoaXMucGxheWVyTWF0ZXJpYWxzW29yaWcubmFtZV0pIHtcbiAgICAgICAgICAgICAgdGhpcy5wbGF5ZXJNYXRlcmlhbHNbb3JpZy5uYW1lXSA9IG9yaWcuY2xvbmUoKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIG9iai5tYXRlcmlhbCA9IHRoaXMucGxheWVyTWF0ZXJpYWxzW29yaWcubmFtZV07XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICAgIGlmIChvYmoubmFtZSkge1xuICAgICAgICAgIHRoaXMucGxheWVyUGFydHNbb2JqLm5hbWVdID0gb2JqO1xuICAgICAgICB9XG4gICAgICB9KTtcbiAgICAgIHRoaXMucGxheWVyUm9vdC5hZGQodGhpcy5wbGF5ZXJNb2RlbCk7XG4gICAgfVxuXG4gICAgaWYgKHRoaXMucGV0VGVtcGxhdGUpIHtcbiAgICAgIHRoaXMucGV0TW9kZWwgPSB0aGlzLnBldFRlbXBsYXRlLmNsb25lKHRydWUpO1xuICAgICAgdGhpcy5wZXRNb2RlbC5yb3RhdGlvbi55ID0gTWF0aC5QSTtcbiAgICAgIHRoaXMucGV0TW9kZWwudHJhdmVyc2UoKG9iaikgPT4ge1xuICAgICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgICAgIG9iai5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICAgICAgfVxuICAgICAgICBpZiAob2JqLm5hbWUgPT09ICdQZXRXaW5nTFBpdm90JykgdGhpcy5wZXRXaW5nTCA9IG9iajtcbiAgICAgICAgaWYgKG9iai5uYW1lID09PSAnUGV0V2luZ1JQaXZvdCcpIHRoaXMucGV0V2luZ1IgPSBvYmo7XG4gICAgICB9KTtcbiAgICAgIHRoaXMucGV0Um9vdC5hZGQodGhpcy5wZXRNb2RlbCk7XG4gICAgICB0aGlzLnBldFJvb3QucG9zaXRpb24uc2V0KDEuMywgMS4zLCAxMi41KTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgc2V0TW91bnRWaXN1YWwobW91bnRJZDogTW91bnRJZCB8IG51bGwsIHNpbGVudCA9IGZhbHNlKTogdm9pZCB7XG4gICAgY29uc3QgcHJldklkID0gdGhpcy5hY3RpdmVNb3VudElkO1xuICAgIHRoaXMuYWN0aXZlTW91bnRJZCA9IG1vdW50SWQ7XG5cbiAgICB3aGlsZSAodGhpcy5tb3VudFJvb3QuY2hpbGRyZW4ubGVuZ3RoID4gMCkge1xuICAgICAgdGhpcy5tb3VudFJvb3QucmVtb3ZlKHRoaXMubW91bnRSb290LmNoaWxkcmVuWzBdKTtcbiAgICB9XG4gICAgdGhpcy5tb3VudE1vZGVsID0gbnVsbDtcbiAgICB0aGlzLnN0YWdMZWdzID0ge307XG5cbiAgICBpZiAobW91bnRJZCkge1xuICAgICAgY29uc3QgZGVmID0gTU9VTlRfTUFQW21vdW50SWRdO1xuICAgICAgY29uc3QgdHBsID0gdGhpcy5tb3VudFRlbXBsYXRlc1tkZWYubW9kZWxOYW1lXTtcbiAgICAgIGlmICh0cGwpIHtcbiAgICAgICAgY29uc3QgY2xvbmUgPSB0cGwuY2xvbmUodHJ1ZSk7XG4gICAgICAgIGNsb25lLnJvdGF0aW9uLnkgPSBNYXRoLlBJO1xuICAgICAgICB0aGlzLmVuYWJsZVNoYWRvd3MoY2xvbmUpO1xuICAgICAgICBjbG9uZS50cmF2ZXJzZSgob2JqKSA9PiB7XG4gICAgICAgICAgaWYgKG9iai5uYW1lID09PSAnU3RhZ0xlZ0ZMJyB8fCBvYmoubmFtZSA9PT0gJ1N0YWdMZWdGUicgfHwgb2JqLm5hbWUgPT09ICdTdGFnTGVnQkwnIHx8IG9iai5uYW1lID09PSAnU3RhZ0xlZ0JSJykge1xuICAgICAgICAgICAgdGhpcy5zdGFnTGVnc1tvYmoubmFtZV0gPSBvYmo7XG4gICAgICAgICAgfVxuICAgICAgICB9KTtcbiAgICAgICAgdGhpcy5tb3VudE1vZGVsID0gY2xvbmU7XG4gICAgICAgIHRoaXMubW91bnRSb290LmFkZChjbG9uZSk7XG4gICAgICB9XG4gICAgICB0aGlzLm1vdW50Um9vdC5wb3NpdGlvbi5zZXQoMCwgbW91bnRJZCA9PT0gJ2ZseWluZ19jYXJwZXQnID8gMC41MiA6IDAsIDApO1xuICAgICAgdGhpcy5tb3VudFJvb3Qucm90YXRpb24uc2V0KDAsIDAsIDApO1xuICAgICAgdGhpcy5tb3VudFBvcFRpbWVyID0gMC4yODtcbiAgICAgIGlmICh0aGlzLnBsYXllck1vZGVsKSB7XG4gICAgICAgIHRoaXMucGxheWVyTW9kZWwucG9zaXRpb24ueSA9IGRlZi5yaWRlckhlaWdodDtcbiAgICAgIH1cbiAgICAgIHRoaXMucGxheWVyU2hhZG93LnNjYWxlLnNldFNjYWxhcihtb3VudElkID09PSAnYXN0cmFsX3N0YWcnID8gMS41NSA6IDEuMzUpO1xuICAgICAgaWYgKCFzaWxlbnQpIHtcbiAgICAgICAgdGhpcy5zcGF3blNwYXJrcyh0aGlzLnBsYXllclBvcy5jbG9uZSgpLmFkZChuZXcgVEhSRUUuVmVjdG9yMygwLCAwLjksIDApKSwgZGVmLnRyYWlsQ29sb3IsIDI2KTtcbiAgICAgIH1cbiAgICB9IGVsc2Uge1xuICAgICAgaWYgKHRoaXMucGxheWVyTW9kZWwpIHtcbiAgICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5wb3NpdGlvbi55ID0gMDtcbiAgICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5yb3RhdGlvbi54ID0gMDtcbiAgICAgIH1cbiAgICAgIHRoaXMucGxheWVyU2hhZG93LnNjYWxlLnNldFNjYWxhcigxLjApO1xuICAgICAgaWYgKCFzaWxlbnQgJiYgcHJldklkKSB7XG4gICAgICAgIGNvbnN0IHByZXZDb2xvciA9IE1PVU5UX01BUFtwcmV2SWRdPy50cmFpbENvbG9yID8/IDB4ZjRjYzZjO1xuICAgICAgICB0aGlzLnNwYXduU3BhcmtzKHRoaXMucGxheWVyUG9zLmNsb25lKCkuYWRkKG5ldyBUSFJFRS5WZWN0b3IzKDAsIDAuOCwgMCkpLCBwcmV2Q29sb3IsIDE4KTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwdWJsaWMgYXBwbHlXaXphcmRDdXN0b21pemF0aW9uKFxuICAgIGN1c3RvbTogV2l6YXJkQ3VzdG9taXphdGlvbixcbiAgICBlcXVpcHBlZFJvYmVJZD86IHN0cmluZyxcbiAgICB0cmlnZ2VyUHVsc2UgPSBmYWxzZVxuICApOiB2b2lkIHtcbiAgICBjb25zdCBzY2hvb2wgPSBTQ0hPT0xfSU5GT1tjdXN0b20uc2Nob29sXTtcbiAgICB0aGlzLnBsYXllckF1cmEuc2V0U2Nob29sKGN1c3RvbS5zY2hvb2wsIHRyaWdnZXJQdWxzZSk7XG4gICAgY29uc3Qgcm9iZUdlYXIgPSBlcXVpcHBlZFJvYmVJZCA/IEdFQVJfTUFQW2VxdWlwcGVkUm9iZUlkXSA6IHVuZGVmaW5lZDtcbiAgICBjb25zdCByb2JlSGV4ID0gcm9iZUdlYXI/LnJvYmVUaW50IHx8IGN1c3RvbS5yb2JlQ29sb3I7XG5cbiAgICBpZiAodGhpcy5wbGF5ZXJNYXRlcmlhbHMuV2l6YXJkUm9iZU1hdCkge1xuICAgICAgdGhpcy5wbGF5ZXJNYXRlcmlhbHMuV2l6YXJkUm9iZU1hdC5jb2xvci5zZXQocm9iZUhleCk7XG4gICAgfVxuICAgIGlmICh0aGlzLnBsYXllck1hdGVyaWFscy5XaXphcmRIb29kSW5uZXJNYXQpIHtcbiAgICAgIHRoaXMucGxheWVyTWF0ZXJpYWxzLldpemFyZEhvb2RJbm5lck1hdC5jb2xvci5zZXQocm9iZUhleCkubXVsdGlwbHlTY2FsYXIoMC4xNik7XG4gICAgfVxuICAgIGlmICh0aGlzLnBsYXllck1hdGVyaWFscy5XaXphcmRTa2luTWF0KSB7XG4gICAgICB0aGlzLnBsYXllck1hdGVyaWFscy5XaXphcmRTa2luTWF0LmNvbG9yLnNldChjdXN0b20uc2tpbkNvbG9yKTtcbiAgICB9XG4gICAgaWYgKHRoaXMucGxheWVyTWF0ZXJpYWxzLldpemFyZEhhaXJNYXQpIHtcbiAgICAgIHRoaXMucGxheWVyTWF0ZXJpYWxzLldpemFyZEhhaXJNYXQuY29sb3Iuc2V0KGN1c3RvbS5oYWlyQ29sb3IpO1xuICAgIH1cbiAgICBpZiAodGhpcy5wbGF5ZXJNYXRlcmlhbHMuU3RhZmZPcmJNYXQpIHtcbiAgICAgIHRoaXMucGxheWVyTWF0ZXJpYWxzLlN0YWZmT3JiTWF0LmNvbG9yLnNldChzY2hvb2wuY29sb3IpO1xuICAgICAgdGhpcy5wbGF5ZXJNYXRlcmlhbHMuU3RhZmZPcmJNYXQuZW1pc3NpdmUuc2V0KHNjaG9vbC5jb2xvcik7XG4gICAgICB0aGlzLnBsYXllck1hdGVyaWFscy5TdGFmZk9yYk1hdC5lbWlzc2l2ZUludGVuc2l0eSA9IDEuODtcbiAgICB9XG5cbiAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5IYXRQb2ludGVkKSB0aGlzLnBsYXllclBhcnRzLkhhdFBvaW50ZWQudmlzaWJsZSA9IGN1c3RvbS5oYXRTdHlsZSA9PT0gJ3BvaW50ZWQnO1xuICAgIGlmICh0aGlzLnBsYXllclBhcnRzLkhhdEhvb2QpIHRoaXMucGxheWVyUGFydHMuSGF0SG9vZC52aXNpYmxlID0gY3VzdG9tLmhhdFN0eWxlID09PSAnaG9vZCc7XG4gICAgaWYgKHRoaXMucGxheWVyUGFydHMuSGF0Q3Jvd24pIHRoaXMucGxheWVyUGFydHMuSGF0Q3Jvd24udmlzaWJsZSA9IGN1c3RvbS5oYXRTdHlsZSA9PT0gJ2Nyb3duJztcblxuICAgIGlmICh0aGlzLnBsYXllclBhcnRzLldlYXBvblN0YWZmKSB7XG4gICAgICB0aGlzLnBsYXllclBhcnRzLldlYXBvblN0YWZmLnZpc2libGUgPSBjdXN0b20ud2VhcG9uU3R5bGUgPT09ICdzdGFmZicgfHwgY3VzdG9tLndlYXBvblN0eWxlID09PSAndHdpbic7XG4gICAgfVxuICAgIGlmICh0aGlzLnBsYXllclBhcnRzLldlYXBvblRvbWUpIHtcbiAgICAgIHRoaXMucGxheWVyUGFydHMuV2VhcG9uVG9tZS52aXNpYmxlID0gY3VzdG9tLndlYXBvblN0eWxlID09PSAndG9tZScgfHwgY3VzdG9tLndlYXBvblN0eWxlID09PSAndHdpbic7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGxvYWRSZWFsbShyZWFsbUlkOiBSZWFsbUlkLCBjb2xsZWN0ZWRTaGFyZHM6IHN0cmluZ1tdKTogdm9pZCB7XG4gICAgdGhpcy5jdXJyZW50UmVhbG0gPSByZWFsbUlkO1xuICAgIGNvbnN0IGNmZyA9IFJFQUxNX0NPTkZJR1NbcmVhbG1JZF07XG5cbiAgICAvLyBDbGVhciBwcmV2aW91cyByZWFsbSBvYmplY3RzXG4gICAgd2hpbGUgKHRoaXMucmVhbG1Hcm91cC5jaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgICB0aGlzLnJlYWxtR3JvdXAucmVtb3ZlKHRoaXMucmVhbG1Hcm91cC5jaGlsZHJlblswXSk7XG4gICAgfVxuICAgIHRoaXMucG9ydGFscyA9IFtdO1xuICAgIHRoaXMubnBjcyA9IFtdO1xuICAgIHRoaXMuZW5lbWllcyA9IFtdO1xuICAgIHRoaXMuc2hhcmRzID0gW107XG4gICAgdGhpcy5jb2xsaWRlcnMgPSBbXTtcbiAgICB0aGlzLnN0b3JtU3BpcmVPcmJzID0gW107XG4gICAgdGhpcy5wYXZpbGlvblJpbmcgPSBudWxsO1xuICAgIHRoaXMucGF2aWxpb25QZXQgPSBudWxsO1xuICAgIHRoaXMuZmluYWxCb3NzQWx0YXJQb3MgPSBudWxsO1xuICAgIHRoaXMuZmluYWxCb3NzU2VhbFJpbmcgPSBudWxsO1xuICAgIHRoaXMuY2xlYXJTY2FsaW5nQm9zcygpO1xuXG4gICAgLy8gQXRtb3NwaGVyZSAmIExpZ2h0aW5nXG4gICAgdGhpcy5za3lNYXQudW5pZm9ybXMudVplbml0aC52YWx1ZS5zZXQoY2ZnLnNreVplbml0aCk7XG4gICAgdGhpcy5za3lNYXQudW5pZm9ybXMudUhvcml6b24udmFsdWUuc2V0KGNmZy5za3lIb3Jpem9uKTtcbiAgICB0aGlzLnNreU1hdC51bmlmb3Jtcy51R3JvdW5kLnZhbHVlLnNldChjZmcuc2t5R3JvdW5kKTtcbiAgICBjb25zdCBmb2cgPSB0aGlzLnNjZW5lLmZvZyBhcyBUSFJFRS5Gb2c7XG4gICAgZm9nLmNvbG9yLnNldEhleChjZmcuZm9nQ29sb3IpO1xuICAgIGZvZy5uZWFyID0gY2ZnLmZvZ05lYXI7XG4gICAgZm9nLmZhciA9IGNmZy5mb2dGYXI7XG5cbiAgICB0aGlzLmhlbWlMaWdodC5jb2xvci5zZXRIZXgoY2ZnLmhlbWlTa3kpO1xuICAgIHRoaXMuaGVtaUxpZ2h0Lmdyb3VuZENvbG9yLnNldEhleChjZmcuaGVtaUdyb3VuZCk7XG4gICAgdGhpcy5oZW1pTGlnaHQuaW50ZW5zaXR5ID0gY2ZnLmhlbWlJbnRlbnNpdHk7XG4gICAgdGhpcy5zdW5MaWdodC5jb2xvci5zZXRIZXgoY2ZnLnN1bkNvbG9yKTtcbiAgICB0aGlzLnN1bkxpZ2h0LmludGVuc2l0eSA9IGNmZy5zdW5JbnRlbnNpdHk7XG5cbiAgICBjb25zdCBnTWF0ID0gdGhpcy5ncm91bmRNZXNoLm1hdGVyaWFsIGFzIFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsO1xuICAgIGdNYXQubWFwID0gdGhpcy5ncm91bmRUZXh0dXJlc1tyZWFsbUlkXSB8fCBudWxsO1xuICAgIGdNYXQubmVlZHNVcGRhdGUgPSB0cnVlO1xuXG4gICAgLy8gQ2VudHJhbCBBcmNhbmUgRm91bnRhaW4gKFN1bmxpdCBDb3VydHlhcmQpXG4gICAgaWYgKGNmZy5oYXNGb3VudGFpbiAmJiB0aGlzLnByb3BUZW1wbGF0ZXMuQXJjYW5lRm91bnRhaW4pIHtcbiAgICAgIGNvbnN0IGYgPSB0aGlzLnByb3BUZW1wbGF0ZXMuQXJjYW5lRm91bnRhaW4uY2xvbmUodHJ1ZSk7XG4gICAgICB0aGlzLmVuYWJsZVNoYWRvd3MoZik7XG4gICAgICBmLnBvc2l0aW9uLnNldCgwLCAwLCAwKTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQoZik7XG4gICAgICB0aGlzLmNvbGxpZGVycy5wdXNoKHsgeDogMCwgejogMCwgcjogMy4xIH0pO1xuICAgIH1cblxuICAgIC8vIFBldCBUcmFpbmluZyBQYXZpbGlvbiBMYW5kbWFyayAoU3VubGl0IENvdXJ0eWFyZClcbiAgICBpZiAoY2ZnLnBldFBhdmlsaW9uUG9zKSB7XG4gICAgICBjb25zdCBweCA9IGNmZy5wZXRQYXZpbGlvblBvcy54O1xuICAgICAgY29uc3QgcHogPSBjZmcucGV0UGF2aWxpb25Qb3MuejtcbiAgICAgIGNvbnN0IHBhdlJpbmdHZW8gPSBuZXcgVEhSRUUuUmluZ0dlb21ldHJ5KDIuOCwgMy4yNSwgMzYpO1xuICAgICAgcGF2UmluZ0dlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gICAgICBjb25zdCBwYXZSaW5nTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgICAgY29sb3I6IDB4MzhiZGY4LFxuICAgICAgICBlbWlzc2l2ZTogMHgzOGJkZjgsXG4gICAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjUsXG4gICAgICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gICAgICAgIHJvdWdobmVzczogMC4yNSxcbiAgICAgIH0pO1xuICAgICAgdGhpcy5wYXZpbGlvblJpbmcgPSBuZXcgVEhSRUUuTWVzaChwYXZSaW5nR2VvLCBwYXZSaW5nTWF0KTtcbiAgICAgIHRoaXMucGF2aWxpb25SaW5nLnBvc2l0aW9uLnNldChweCwgMC4wNSwgcHopO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZCh0aGlzLnBhdmlsaW9uUmluZyk7XG5cbiAgICAgIC8vIEZvdXIgZGVjb3JhdGl2ZSBjcnlzdGFsIHB5bG9ucyBhcm91bmQgdGhlIFBldCBQYXZpbGlvblxuICAgICAgaWYgKHRoaXMucHJvcFRlbXBsYXRlcy5DcnlzdGFsQ2x1c3Rlcikge1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDQ7IGkrKykge1xuICAgICAgICAgIGNvbnN0IGFuZyA9IChpIC8gNCkgKiBNYXRoLlBJICogMiArIE1hdGguUEkgLyA0O1xuICAgICAgICAgIGNvbnN0IGN4ID0gcHggKyBNYXRoLmNvcyhhbmcpICogMy4xO1xuICAgICAgICAgIGNvbnN0IGN6ID0gcHogKyBNYXRoLnNpbihhbmcpICogMy4xO1xuICAgICAgICAgIGNvbnN0IGNPYmogPSB0aGlzLnByb3BUZW1wbGF0ZXMuQ3J5c3RhbENsdXN0ZXIuY2xvbmUodHJ1ZSk7XG4gICAgICAgICAgY09iai5zY2FsZS5zZXRTY2FsYXIoMC42NSk7XG4gICAgICAgICAgY09iai5wb3NpdGlvbi5zZXQoY3gsIDAsIGN6KTtcbiAgICAgICAgICB0aGlzLmVuYWJsZVNoYWRvd3MoY09iaik7XG4gICAgICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChjT2JqKTtcbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICAvLyBIb3ZlcmluZyBkZW1vbnN0cmF0aW9uIGZhbWlsaWFyIG5leHQgdG8gUGV0IE1hc3RlciBSb3dhblxuICAgICAgaWYgKHRoaXMucGV0VGVtcGxhdGUpIHtcbiAgICAgICAgY29uc3QgcERlbW8gPSB0aGlzLnBldFRlbXBsYXRlLmNsb25lKHRydWUpO1xuICAgICAgICBwRGVtby5zY2FsZS5zZXRTY2FsYXIoMC45NSk7XG4gICAgICAgIHBEZW1vLnBvc2l0aW9uLnNldChweCArIDEuMzUsIDEuNCwgcHogKyAwLjYpO1xuICAgICAgICB0aGlzLnJlYWxtR3JvdXAuYWRkKHBEZW1vKTtcbiAgICAgICAgdGhpcy5wYXZpbGlvblBldCA9IHBEZW1vO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIEZpbmFsIDQtUmVhbG0gQ2F0YWNseXNtaWMgU292ZXJlaWduIEJvc3MgQWx0YXIgKE9ic2lkaWFuIFNwaXJlKVxuICAgIGlmIChjZmcuZmluYWxCb3NzUG9zKSB7XG4gICAgICBjb25zdCBieCA9IGNmZy5maW5hbEJvc3NQb3MueDtcbiAgICAgIGNvbnN0IGJ6ID0gY2ZnLmZpbmFsQm9zc1Bvcy56O1xuICAgICAgdGhpcy5maW5hbEJvc3NBbHRhclBvcyA9IG5ldyBUSFJFRS5WZWN0b3IzKGJ4LCAwLCBieik7XG5cbiAgICAgIGNvbnN0IHNlYWxHZW8gPSBuZXcgVEhSRUUuUmluZ0dlb21ldHJ5KDMuNCwgNC4xLCA0NCk7XG4gICAgICBzZWFsR2VvLnJvdGF0ZVgoLU1hdGguUEkgLyAyKTtcbiAgICAgIGNvbnN0IHNlYWxNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgICBjb2xvcjogMHhjMDg0ZmMsXG4gICAgICAgIGVtaXNzaXZlOiAweGMwODRmYyxcbiAgICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuODUsXG4gICAgICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gICAgICAgIHJvdWdobmVzczogMC4yLFxuICAgICAgfSk7XG4gICAgICB0aGlzLmZpbmFsQm9zc1NlYWxSaW5nID0gbmV3IFRIUkVFLk1lc2goc2VhbEdlbywgc2VhbE1hdCk7XG4gICAgICB0aGlzLmZpbmFsQm9zc1NlYWxSaW5nLnBvc2l0aW9uLnNldChieCwgMC4wNiwgYnopO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZCh0aGlzLmZpbmFsQm9zc1NlYWxSaW5nKTtcblxuICAgICAgLy8gU3RhZ2UgR3JhbmQgQXJjaG1hZ2UgWmVwaHlyb3MgKyAyIGZsYW5raW5nIG1pbmlvbnMgb24gdGhlIG5vcnRoZXJuIGFsdGFyXG4gICAgICBjb25zdCBib3NzVHBsID0gdGhpcy5lbmVteVRlbXBsYXRlcy5FbmVteVJpdmFsO1xuICAgICAgaWYgKGJvc3NUcGwpIHtcbiAgICAgICAgY29uc3QgYk9iaiA9IGJvc3NUcGwuY2xvbmUodHJ1ZSk7XG4gICAgICAgIGJPYmouc2NhbGUuc2V0U2NhbGFyKDEuNTUpO1xuICAgICAgICBiT2JqLnBvc2l0aW9uLnNldChieCwgMCwgYnopO1xuICAgICAgICBiT2JqLmxvb2tBdCgwLCAwLCAxNSk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhiT2JqKTtcbiAgICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChiT2JqKTtcbiAgICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZCh0aGlzLmNyZWF0ZUNvbnRhY3RTaGFkb3dBdChieCwgYnosIDIuNCkpO1xuICAgICAgfVxuICAgICAgY29uc3QgbTFUcGwgPSB0aGlzLmVuZW15VGVtcGxhdGVzLkVuZW15V2lzcDtcbiAgICAgIGlmIChtMVRwbCkge1xuICAgICAgICBjb25zdCBtMSA9IG0xVHBsLmNsb25lKHRydWUpO1xuICAgICAgICBtMS5zY2FsZS5zZXRTY2FsYXIoMS4wNSk7XG4gICAgICAgIG0xLnBvc2l0aW9uLnNldChieCAtIDIuNiwgMCwgYnogKyAxLjEpO1xuICAgICAgICBtMS5sb29rQXQoMCwgMCwgMTUpO1xuICAgICAgICB0aGlzLmVuYWJsZVNoYWRvd3MobTEpO1xuICAgICAgICB0aGlzLnJlYWxtR3JvdXAuYWRkKG0xKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IG0yVHBsID0gdGhpcy5lbmVteVRlbXBsYXRlcy5FbmVteVN0b3JtRWxlbWVudGFsO1xuICAgICAgaWYgKG0yVHBsKSB7XG4gICAgICAgIGNvbnN0IG0yID0gbTJUcGwuY2xvbmUodHJ1ZSk7XG4gICAgICAgIG0yLnNjYWxlLnNldFNjYWxhcigxLjA1KTtcbiAgICAgICAgbTIucG9zaXRpb24uc2V0KGJ4ICsgMi42LCAwLCBieiArIDEuMSk7XG4gICAgICAgIG0yLmxvb2tBdCgwLCAwLCAxNSk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhtMik7XG4gICAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQobTIpO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFBlcmltZXRlciBnbG93aW5nIGJvcmRlciBzdG9uZXNcbiAgICBjb25zdCBib3JkZXJNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IHJlYWxtSWQgPT09ICd0ZW1wZXN0X2NyYWdzJyA/IDB4M2I0OTZiIDogMHg1YzU3NmUsXG4gICAgICByb3VnaG5lc3M6IDAuNzgsXG4gICAgfSk7XG4gICAgY29uc3QgcGlsbGFyR2VvID0gbmV3IFRIUkVFLkN5bGluZGVyR2VvbWV0cnkoMC40NSwgMC42LCAyLjIsIDYpO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjQ7IGkrKykge1xuICAgICAgY29uc3QgYW5nID0gKGkgLyAyNCkgKiBNYXRoLlBJICogMjtcbiAgICAgIGNvbnN0IHB4ID0gTWF0aC5jb3MoYW5nKSAqIDM1O1xuICAgICAgY29uc3QgcHogPSBNYXRoLnNpbihhbmcpICogMzU7XG4gICAgICBjb25zdCBwID0gbmV3IFRIUkVFLk1lc2gocGlsbGFyR2VvLCBib3JkZXJNYXQpO1xuICAgICAgcC5wb3NpdGlvbi5zZXQocHgsIDEuMSwgcHopO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChwKTtcbiAgICB9XG5cbiAgICAvLyBUb3dlcnMgLyBNb25vbGl0aHNcbiAgICBmb3IgKGNvbnN0IHQgb2YgY2ZnLnRvd2Vycykge1xuICAgICAgY29uc3QgdHBsID0gdC5tb25vbGl0aCA/IHRoaXMucHJvcFRlbXBsYXRlcy5PYnNpZGlhbk1vbm9saXRoIDogdGhpcy5wcm9wVGVtcGxhdGVzLkFjYWRlbXlUb3dlcjtcbiAgICAgIGlmICghdHBsKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IG9iaiA9IHRwbC5jbG9uZSh0cnVlKTtcbiAgICAgIG9iai5wb3NpdGlvbi5zZXQodC54LCAwLCB0LnopO1xuICAgICAgb2JqLnNjYWxlLnNldFNjYWxhcih0LnNjYWxlKTtcbiAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhvYmopO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChvYmopO1xuICAgICAgdGhpcy5jb2xsaWRlcnMucHVzaCh7IHg6IHQueCwgejogdC56LCByOiAyLjUgKiB0LnNjYWxlIH0pO1xuICAgIH1cblxuICAgIC8vIFRyZWVzXG4gICAgZm9yIChjb25zdCB0ciBvZiBjZmcudHJlZXMpIHtcbiAgICAgIGNvbnN0IHRwbCA9IHRoaXMucHJvcFRlbXBsYXRlcy5GYW50YXN5VHJlZTtcbiAgICAgIGlmICghdHBsKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IG9iaiA9IHRwbC5jbG9uZSh0cnVlKTtcbiAgICAgIG9iai5wb3NpdGlvbi5zZXQodHIueCwgMCwgdHIueik7XG4gICAgICBvYmouc2NhbGUuc2V0U2NhbGFyKHRyLnNjYWxlKTtcbiAgICAgIG9iai5yb3RhdGlvbi55ID0gKHRyLnggKiAwLjcgKyB0ci56ICogMC4zKSAlIChNYXRoLlBJICogMik7XG4gICAgICB0aGlzLmVuYWJsZVNoYWRvd3Mob2JqKTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQob2JqKTtcbiAgICAgIHRoaXMuY29sbGlkZXJzLnB1c2goeyB4OiB0ci54LCB6OiB0ci56LCByOiAxLjEgKiB0ci5zY2FsZSB9KTtcbiAgICB9XG5cbiAgICAvLyBUZW1wZXN0IExpZ2h0bmluZyBTcGlyZXMgKFRlbXBlc3QgQ3JhZ3MpXG4gICAgaWYgKGNmZy5zdG9ybVNwaXJlcyAmJiB0aGlzLnByb3BUZW1wbGF0ZXMuU3Rvcm1TcGlyZSkge1xuICAgICAgZm9yIChjb25zdCBzcCBvZiBjZmcuc3Rvcm1TcGlyZXMpIHtcbiAgICAgICAgY29uc3Qgb2JqID0gdGhpcy5wcm9wVGVtcGxhdGVzLlN0b3JtU3BpcmUuY2xvbmUodHJ1ZSk7XG4gICAgICAgIG9iai5wb3NpdGlvbi5zZXQoc3AueCwgMCwgc3Aueik7XG4gICAgICAgIG9iai5zY2FsZS5zZXRTY2FsYXIoc3Auc2NhbGUpO1xuICAgICAgICBvYmoucm90YXRpb24ueSA9IChzcC54ICogMC40ICsgc3AueiAqIDAuNSkgJSAoTWF0aC5QSSAqIDIpO1xuICAgICAgICBvYmoudHJhdmVyc2UoKGNoaWxkKSA9PiB7XG4gICAgICAgICAgaWYgKGNoaWxkLm5hbWUgPT09ICdTdG9ybVNwaXJlT3JiJykge1xuICAgICAgICAgICAgdGhpcy5zdG9ybVNwaXJlT3Jicy5wdXNoKGNoaWxkKTtcbiAgICAgICAgICB9XG4gICAgICAgIH0pO1xuICAgICAgICB0aGlzLmVuYWJsZVNoYWRvd3Mob2JqKTtcbiAgICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChvYmopO1xuICAgICAgICB0aGlzLmNvbGxpZGVycy5wdXNoKHsgeDogc3AueCwgejogc3AueiwgcjogMS44ICogc3Auc2NhbGUgfSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gVGVtcGVzdCBDcmFnIFJvY2sgRm9ybWF0aW9uc1xuICAgIGlmIChjZmcuY3JhZ1JvY2tzICYmIHRoaXMucHJvcFRlbXBsYXRlcy5UZW1wZXN0Q3JhZ1JvY2spIHtcbiAgICAgIGZvciAoY29uc3Qgcmsgb2YgY2ZnLmNyYWdSb2Nrcykge1xuICAgICAgICBjb25zdCBvYmogPSB0aGlzLnByb3BUZW1wbGF0ZXMuVGVtcGVzdENyYWdSb2NrLmNsb25lKHRydWUpO1xuICAgICAgICBvYmoucG9zaXRpb24uc2V0KHJrLngsIDAsIHJrLnopO1xuICAgICAgICBvYmouc2NhbGUuc2V0U2NhbGFyKHJrLnNjYWxlKTtcbiAgICAgICAgb2JqLnJvdGF0aW9uLnkgPSAocmsueCAqIDAuOSArIHJrLnogKiAwLjYpICUgKE1hdGguUEkgKiAyKTtcbiAgICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKG9iaik7XG4gICAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQob2JqKTtcbiAgICAgICAgdGhpcy5jb2xsaWRlcnMucHVzaCh7IHg6IHJrLngsIHo6IHJrLnosIHI6IDEuNyAqIHJrLnNjYWxlIH0pO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIEFzdHJhbCBTcGlyZSBQb3J0YWxzXG4gICAgZm9yIChjb25zdCBwRGVmIG9mIGNmZy5wb3J0YWxzKSB7XG4gICAgICBjb25zdCB0cGwgPSB0aGlzLnByb3BUZW1wbGF0ZXMuU3BpcmVQb3J0YWw7XG4gICAgICBjb25zdCByb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gICAgICBsZXQgdm9ydGV4TWVzaDogVEhSRUUuT2JqZWN0M0QgfCBudWxsID0gbnVsbDtcbiAgICAgIGlmICh0cGwpIHtcbiAgICAgICAgY29uc3QgY2xvbmUgPSB0cGwuY2xvbmUodHJ1ZSk7XG4gICAgICAgIGNsb25lLnRyYXZlcnNlKChjKSA9PiB7XG4gICAgICAgICAgaWYgKGMgaW5zdGFuY2VvZiBUSFJFRS5NZXNoICYmIGMubmFtZSA9PT0gJ1BvcnRhbFZvcnRleCcpIHtcbiAgICAgICAgICAgIGNvbnN0IG1hdCA9IChjLm1hdGVyaWFsIGFzIFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKS5jbG9uZSgpO1xuICAgICAgICAgICAgbWF0LmNvbG9yLnNldEhleChwRGVmLmNvbG9yKTtcbiAgICAgICAgICAgIG1hdC5lbWlzc2l2ZS5zZXRIZXgocERlZi5jb2xvcik7XG4gICAgICAgICAgICBtYXQuZW1pc3NpdmVJbnRlbnNpdHkgPSAxLjk7XG4gICAgICAgICAgICBtYXQudHJhbnNwYXJlbnQgPSB0cnVlO1xuICAgICAgICAgICAgbWF0Lm9wYWNpdHkgPSAwLjc4O1xuICAgICAgICAgICAgYy5tYXRlcmlhbCA9IG1hdDtcbiAgICAgICAgICAgIHZvcnRleE1lc2ggPSBjO1xuICAgICAgICAgIH1cbiAgICAgICAgfSk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhjbG9uZSk7XG4gICAgICAgIHJvb3QuYWRkKGNsb25lKTtcbiAgICAgIH1cbiAgICAgIHJvb3QucG9zaXRpb24uc2V0KHBEZWYueCwgMCwgcERlZi56KTtcbiAgICAgIHJvb3Qucm90YXRpb24ueSA9IHBEZWYucm90WTtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQocm9vdCk7XG4gICAgICB0aGlzLnBvcnRhbHMucHVzaCh7IGRlZjogcERlZiwgcm9vdCwgdm9ydGV4TWVzaCB9KTtcbiAgICB9XG5cbiAgICAvLyBRdWVzdCBOUENzIChidWlsdCBmcm9tIHdpemFyZCB0ZW1wbGF0ZSB3aXRoIGRpc3RpbmN0IHJvYmUgKyBmbG9hdGluZyBxdWVzdCBtYXJrZXIpXG4gICAgZm9yIChjb25zdCBucGNEZWYgb2YgY2ZnLm5wY3MpIHtcbiAgICAgIGNvbnN0IHJvb3QgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgICAgIGlmICh0aGlzLndpemFyZFRlbXBsYXRlKSB7XG4gICAgICAgIGNvbnN0IG5wY01vZGVsID0gdGhpcy53aXphcmRUZW1wbGF0ZS5jbG9uZSh0cnVlKTtcbiAgICAgICAgbnBjTW9kZWwucm90YXRpb24ueSA9IE1hdGguUEk7XG4gICAgICAgIG5wY01vZGVsLnRyYXZlcnNlKChvYmopID0+IHtcbiAgICAgICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTWVzaCkge1xuICAgICAgICAgICAgb2JqLmNhc3RTaGFkb3cgPSB0cnVlO1xuICAgICAgICAgICAgY29uc3QgbSA9IChvYmoubWF0ZXJpYWwgYXMgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwpLmNsb25lKCk7XG4gICAgICAgICAgICBpZiAobS5uYW1lID09PSAnV2l6YXJkUm9iZU1hdCcpIG0uY29sb3Iuc2V0KG5wY0RlZi5yb2JlQ29sb3IpO1xuICAgICAgICAgICAgaWYgKG0ubmFtZSA9PT0gJ1N0YWZmT3JiTWF0Jykge1xuICAgICAgICAgICAgICBtLmNvbG9yLnNldChucGNEZWYuaXNQZXRNYXN0ZXIgPyAnIzM4YmRmOCcgOiAnI2Y0Y2M2YycpO1xuICAgICAgICAgICAgICBtLmVtaXNzaXZlLnNldChucGNEZWYuaXNQZXRNYXN0ZXIgPyAnIzM4YmRmOCcgOiAnI2Y0Y2M2YycpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgb2JqLm1hdGVyaWFsID0gbTtcbiAgICAgICAgICB9XG4gICAgICAgICAgaWYgKG9iai5uYW1lID09PSAnSGF0SG9vZCcgfHwgb2JqLm5hbWUgPT09ICdIYXRDcm93bicpIG9iai52aXNpYmxlID0gZmFsc2U7XG4gICAgICAgICAgaWYgKG9iai5uYW1lID09PSAnV2VhcG9uVG9tZScpIG9iai52aXNpYmxlID0gZmFsc2U7XG4gICAgICAgIH0pO1xuICAgICAgICByb290LmFkZChucGNNb2RlbCk7XG4gICAgICB9XG4gICAgICByb290LmFkZCh0aGlzLmNyZWF0ZUNvbnRhY3RTaGFkb3coMS4yKSk7XG5cbiAgICAgIC8vIEZsb2F0aW5nIG1hcmtlciBkaWFtb25kXG4gICAgICBjb25zdCBtYXJrZXJDb2xvciA9IG5wY0RlZi5pc1BldE1hc3RlciA/IDB4MzhiZGY4IDogMHhmNGNjNmM7XG4gICAgICBjb25zdCBtYXJrZXJNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgICBjb2xvcjogbWFya2VyQ29sb3IsXG4gICAgICAgIGVtaXNzaXZlOiBtYXJrZXJDb2xvcixcbiAgICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuNyxcbiAgICAgICAgcm91Z2huZXNzOiAwLjIsXG4gICAgICB9KTtcbiAgICAgIGNvbnN0IG1hcmtlck1lc2ggPSBuZXcgVEhSRUUuTWVzaChuZXcgVEhSRUUuT2N0YWhlZHJvbkdlb21ldHJ5KDAuMjgsIDApLCBtYXJrZXJNYXQpO1xuICAgICAgbWFya2VyTWVzaC5wb3NpdGlvbi5zZXQoMCwgMi45LCAwKTtcbiAgICAgIHJvb3QuYWRkKG1hcmtlck1lc2gpO1xuXG4gICAgICByb290LnBvc2l0aW9uLnNldChucGNEZWYueCwgMCwgbnBjRGVmLnopO1xuICAgICAgcm9vdC5sb29rQXQoMCwgMCwgMTIpO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChyb290KTtcbiAgICAgIHRoaXMubnBjcy5wdXNoKHsgZGVmOiBucGNEZWYsIHJvb3QsIG1hcmtlck1lc2gsIG1hcmtlck1hdCB9KTtcbiAgICAgIHRoaXMuY29sbGlkZXJzLnB1c2goeyB4OiBucGNEZWYueCwgejogbnBjRGVmLnosIHI6IDAuOCB9KTtcbiAgICB9XG5cbiAgICAvLyBSb2FtaW5nIEVuZW1pZXNcbiAgICBmb3IgKGNvbnN0IGVTcGF3biBvZiBjZmcuZW5lbWllcykge1xuICAgICAgY29uc3QgdHBsRGF0YSA9IEVORU1ZX1RFTVBMQVRFU1tlU3Bhd24udGVtcGxhdGVJZF07XG4gICAgICBjb25zdCBtb2RlbFRwbCA9IHRwbERhdGEgPyB0aGlzLmVuZW15VGVtcGxhdGVzW3RwbERhdGEubW9kZWxOYW1lXSA6IG51bGw7XG4gICAgICBjb25zdCByb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gICAgICBpZiAobW9kZWxUcGwpIHtcbiAgICAgICAgY29uc3QgY2xvbmUgPSBtb2RlbFRwbC5jbG9uZSh0cnVlKTtcbiAgICAgICAgY2xvbmUucm90YXRpb24ueSA9IE1hdGguUEk7XG4gICAgICAgIGlmICh0cGxEYXRhPy5pc0Jvc3MpIGNsb25lLnNjYWxlLnNldFNjYWxhcigxLjM1KTtcbiAgICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKGNsb25lKTtcbiAgICAgICAgcm9vdC5hZGQoY2xvbmUpO1xuICAgICAgfVxuICAgICAgcm9vdC5hZGQodGhpcy5jcmVhdGVDb250YWN0U2hhZG93KHRwbERhdGE/LmlzQm9zcyA/IDIuMCA6IDEuNCkpO1xuXG4gICAgICAvLyBWaXNpYmxlIGFnZ3JvIHJpbmcgb24gZ3JvdW5kXG4gICAgICBjb25zdCByaW5nR2VvID0gbmV3IFRIUkVFLlJpbmdHZW9tZXRyeSgxLjcsIDEuOTUsIDI4KTtcbiAgICAgIHJpbmdHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgICAgY29uc3QgcmluZ01hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICAgIGNvbG9yOiB0cGxEYXRhID8gU0NIT09MX0lORk9bdHBsRGF0YS5zY2hvb2xdLmhleCA6IDB4ZmY1NTU1LFxuICAgICAgICBlbWlzc2l2ZTogdHBsRGF0YSA/IFNDSE9PTF9JTkZPW3RwbERhdGEuc2Nob29sXS5oZXggOiAweGZmNTU1NSxcbiAgICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuMSxcbiAgICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICAgIG9wYWNpdHk6IDAuNSxcbiAgICAgICAgc2lkZTogVEhSRUUuRG91YmxlU2lkZSxcbiAgICAgIH0pO1xuICAgICAgY29uc3QgYWdncm9SaW5nID0gbmV3IFRIUkVFLk1lc2gocmluZ0dlbywgcmluZ01hdCk7XG4gICAgICBhZ2dyb1JpbmcucG9zaXRpb24ueSA9IDAuMDQ7XG4gICAgICByb290LmFkZChhZ2dyb1JpbmcpO1xuXG4gICAgICByb290LnBvc2l0aW9uLnNldChlU3Bhd24ueCwgMCwgZVNwYXduLnopO1xuICAgICAgdGhpcy5yZWFsbUdyb3VwLmFkZChyb290KTtcbiAgICAgIHRoaXMuZW5lbWllcy5wdXNoKHtcbiAgICAgICAgaWQ6IGVTcGF3bi5pZCxcbiAgICAgICAgdGVtcGxhdGVJZDogZVNwYXduLnRlbXBsYXRlSWQsXG4gICAgICAgIHJvb3QsXG4gICAgICAgIGhvbWVYOiBlU3Bhd24ueCxcbiAgICAgICAgaG9tZVo6IGVTcGF3bi56LFxuICAgICAgICBwYXRyb2xSYWRpdXM6IGVTcGF3bi5wYXRyb2xSYWRpdXMsXG4gICAgICAgIGFuZ2xlOiBNYXRoLnJhbmRvbSgpICogTWF0aC5QSSAqIDIsXG4gICAgICAgIHNwZWVkOiB0cGxEYXRhPy5pc0Jvc3MgPyAwLjU1IDogMC44NSxcbiAgICAgICAgZGVmZWF0ZWQ6IGZhbHNlLFxuICAgICAgICByZXNwYXduVGltZXI6IDAsXG4gICAgICAgIGFnZ3JvUmluZyxcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIC8vIENvbGxlY3RpYmxlIEFzdHJhbCBTaGFyZHNcbiAgICBmb3IgKGNvbnN0IHNoIG9mIGNmZy5zaGFyZHMpIHtcbiAgICAgIGNvbnN0IGNvbGxlY3RlZCA9IGNvbGxlY3RlZFNoYXJkcy5pbmNsdWRlcyhzaC5pZCk7XG4gICAgICBjb25zdCByb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gICAgICBpZiAodGhpcy5wcm9wVGVtcGxhdGVzLkNyeXN0YWxDbHVzdGVyKSB7XG4gICAgICAgIGNvbnN0IGNsb25lID0gdGhpcy5wcm9wVGVtcGxhdGVzLkNyeXN0YWxDbHVzdGVyLmNsb25lKHRydWUpO1xuICAgICAgICBjbG9uZS5zY2FsZS5zZXRTY2FsYXIoMC45NSk7XG4gICAgICAgIHRoaXMuZW5hYmxlU2hhZG93cyhjbG9uZSk7XG4gICAgICAgIHJvb3QuYWRkKGNsb25lKTtcbiAgICAgIH1cbiAgICAgIHJvb3QucG9zaXRpb24uc2V0KHNoLngsIDAsIHNoLnopO1xuICAgICAgcm9vdC52aXNpYmxlID0gIWNvbGxlY3RlZDtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5hZGQocm9vdCk7XG4gICAgICB0aGlzLnNoYXJkcy5wdXNoKHsgaWQ6IHNoLmlkLCByb290LCBjb2xsZWN0ZWQgfSk7XG4gICAgfVxuXG4gICAgLy8gUGxhY2UgcGxheWVyIGF0IHJlYWxtIHNwYXduIHdpdGggY2xlYXIgc2lnaHRsaW5lIHRvd2FyZCBsYW5kbWFya3NcbiAgICB0aGlzLnBsYXllclBvcy5zZXQoY2ZnLnNwYXduUG9zLngsIDAsIGNmZy5zcGF3blBvcy56KTtcbiAgICB0aGlzLnBsYXllclZlbFkgPSAwO1xuICAgIHRoaXMuaXNHcm91bmRlZCA9IHRydWU7XG4gICAgdGhpcy5wbGF5ZXJZYXcgPSBNYXRoLlBJO1xuICAgIHRoaXMuY2FtWWF3ID0gMDtcbiAgICB0aGlzLnBsYXllclJvb3QucG9zaXRpb24uY29weSh0aGlzLnBsYXllclBvcyk7XG4gICAgdGhpcy5wZXRSb290LnBvc2l0aW9uLnNldChjZmcuc3Bhd25Qb3MueCArIDEuMywgMS4zLCBjZmcuc3Bhd25Qb3MueiArIDAuNSk7XG4gIH1cblxuICBwdWJsaWMgc3Bhd25TY2FsaW5nQm9zcyhsZXZlbDogbnVtYmVyLCB0aWVyOiBudW1iZXIpOiB2b2lkIHtcbiAgICB0aGlzLmNsZWFyU2NhbGluZ0Jvc3MoKTtcbiAgICBjb25zdCBzcG90cyA9IFtcbiAgICAgIHsgeDogLTEwLCB6OiAtMiB9LFxuICAgICAgeyB4OiAxMCwgejogLTQgfSxcbiAgICAgIHsgeDogLTgsIHo6IDkgfSxcbiAgICAgIHsgeDogOSwgejogLTEyIH0sXG4gICAgXTtcbiAgICBjb25zdCBzcG90ID0gc3BvdHNbTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogc3BvdHMubGVuZ3RoKV07XG5cbiAgICBjb25zdCByb290ID0gbmV3IFRIUkVFLkdyb3VwKCk7XG4gICAgY29uc3QgcmF3TW9kZWwgPSB0aGlzLmVuZW15VGVtcGxhdGVzLkVuZW15Uml2YWw7XG4gICAgaWYgKHJhd01vZGVsKSB7XG4gICAgICBjb25zdCBjbG9uZSA9IHJhd01vZGVsLmNsb25lKHRydWUpO1xuICAgICAgY2xvbmUucm90YXRpb24ueSA9IE1hdGguUEk7XG4gICAgICBjbG9uZS5zY2FsZS5zZXRTY2FsYXIoMS4zOCk7XG4gICAgICB0aGlzLmVuYWJsZVNoYWRvd3MoY2xvbmUpO1xuICAgICAgcm9vdC5hZGQoY2xvbmUpO1xuICAgIH1cbiAgICByb290LmFkZCh0aGlzLmNyZWF0ZUNvbnRhY3RTaGFkb3coMi4xKSk7XG5cbiAgICAvLyBEcmFtYXRpYyB0YWxsIGNyaW1zb24vZ29sZCBhcmNhbmUgYmVhY29uIGNvbHVtblxuICAgIGNvbnN0IGJlYWNvbkdlbyA9IG5ldyBUSFJFRS5DeWxpbmRlckdlb21ldHJ5KDAuNDUsIDAuOTUsIDE4LCAxNCwgMSwgdHJ1ZSk7XG4gICAgY29uc3QgYmVhY29uTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgIGNvbG9yOiAweGY4NzE3MSxcbiAgICAgIGVtaXNzaXZlOiAweGVmNDQ0NCxcbiAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjgsXG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIG9wYWNpdHk6IDAuMjQsXG4gICAgICBzaWRlOiBUSFJFRS5Eb3VibGVTaWRlLFxuICAgICAgZGVwdGhXcml0ZTogZmFsc2UsXG4gICAgfSk7XG4gICAgY29uc3QgYmVhY29uID0gbmV3IFRIUkVFLk1lc2goYmVhY29uR2VvLCBiZWFjb25NYXQpO1xuICAgIGJlYWNvbi5wb3NpdGlvbi55ID0gOTtcbiAgICByb290LmFkZChiZWFjb24pO1xuXG4gICAgLy8gUHVsc2luZyBjcmltc29uIGJvc3MgcmluZ1xuICAgIGNvbnN0IHJpbmdHZW8gPSBuZXcgVEhSRUUuUmluZ0dlb21ldHJ5KDIuMSwgMi40NSwgMzIpO1xuICAgIHJpbmdHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgIGNvbnN0IHJpbmdNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IDB4ZWY0NDQ0LFxuICAgICAgZW1pc3NpdmU6IDB4Zjg3MTcxLFxuICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuNixcbiAgICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgICAgb3BhY2l0eTogMC43MixcbiAgICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gICAgfSk7XG4gICAgY29uc3QgcmluZyA9IG5ldyBUSFJFRS5NZXNoKHJpbmdHZW8sIHJpbmdNYXQpO1xuICAgIHJpbmcucG9zaXRpb24ueSA9IDAuMDY7XG4gICAgcm9vdC5hZGQocmluZyk7XG5cbiAgICByb290LnBvc2l0aW9uLnNldChzcG90LngsIDAsIHNwb3Queik7XG4gICAgdGhpcy5yZWFsbUdyb3VwLmFkZChyb290KTtcbiAgICB0aGlzLnNwYXduU3BhcmtzKG5ldyBUSFJFRS5WZWN0b3IzKHNwb3QueCwgMS41LCBzcG90LnopLCAweGVmNDQ0NCwgMzIpO1xuXG4gICAgdGhpcy5zY2FsaW5nQm9zcyA9IHtcbiAgICAgIGlkOiBgc2NhbGluZ19ib3NzXyR7RGF0ZS5ub3coKX1gLFxuICAgICAgbGV2ZWwsXG4gICAgICB0aWVyLFxuICAgICAgcm9vdCxcbiAgICAgIGJlYWNvbixcbiAgICAgIGhvbWVYOiBzcG90LngsXG4gICAgICBob21lWjogc3BvdC56LFxuICAgICAgYW5nbGU6IDAsXG4gICAgICB0aW1lUmVtYWluaW5nOiA5NSxcbiAgICB9O1xuICB9XG5cbiAgcHVibGljIGNsZWFyU2NhbGluZ0Jvc3MoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NhbGluZ0Jvc3MpIHtcbiAgICAgIHRoaXMucmVhbG1Hcm91cC5yZW1vdmUodGhpcy5zY2FsaW5nQm9zcy5yb290KTtcbiAgICAgIHRoaXMuc2NhbGluZ0Jvc3MgPSBudWxsO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBlbnRlckJhdHRsZVN0YWdlKGVuZW15VGVtcGxhdGVJZDogc3RyaW5nLCBtaW5pb25UZW1wbGF0ZUlkczogc3RyaW5nW10gPSBbXSk6IHZvaWQge1xuICAgIHRoaXMucmVhbG1Hcm91cC52aXNpYmxlID0gZmFsc2U7XG4gICAgdGhpcy5iYXR0bGVHcm91cC52aXNpYmxlID0gdHJ1ZTtcblxuICAgIGZvciAoY29uc3QgbSBvZiB0aGlzLmJhdHRsZUVuZW15TW9kZWxzKSB7XG4gICAgICB0aGlzLmJhdHRsZUdyb3VwLnJlbW92ZShtKTtcbiAgICB9XG4gICAgdGhpcy5iYXR0bGVFbmVteU1vZGVscyA9IFtdO1xuICAgIHRoaXMuYmF0dGxlRW5lbXlQb3NpdGlvbnMgPSBbXTtcblxuICAgIGNvbnN0IGFsbElkcyA9IFtlbmVteVRlbXBsYXRlSWQsIC4uLm1pbmlvblRlbXBsYXRlSWRzXTtcbiAgICBjb25zdCBwb3NpdGlvbnMgPVxuICAgICAgYWxsSWRzLmxlbmd0aCA+IDFcbiAgICAgICAgPyBbXG4gICAgICAgICAgICBuZXcgVEhSRUUuVmVjdG9yMygwLCAwLCAtNS4wKSxcbiAgICAgICAgICAgIG5ldyBUSFJFRS5WZWN0b3IzKC0zLjEsIDAsIC0zLjUpLFxuICAgICAgICAgICAgbmV3IFRIUkVFLlZlY3RvcjMoMy4xLCAwLCAtMy41KSxcbiAgICAgICAgICBdXG4gICAgICAgIDogW25ldyBUSFJFRS5WZWN0b3IzKDAsIDAsIC00LjUpXTtcblxuICAgIGFsbElkcy5mb3JFYWNoKCh0cGxJZCwgaWR4KSA9PiB7XG4gICAgICBjb25zdCB0cGwgPSBFTkVNWV9URU1QTEFURVNbdHBsSWRdIHx8IEVORU1ZX1RFTVBMQVRFUy5jb3VydHlhcmRfZ29sZW07XG4gICAgICBjb25zdCBwb3MgPSBwb3NpdGlvbnNbaWR4XSB8fCBuZXcgVEhSRUUuVmVjdG9yMygwLCAwLCAtNC41KTtcbiAgICAgIHRoaXMuYmF0dGxlRW5lbXlQb3NpdGlvbnMucHVzaChwb3MpO1xuXG4gICAgICBjb25zdCByYXdNb2RlbCA9IHRoaXMuZW5lbXlUZW1wbGF0ZXNbdHBsLm1vZGVsTmFtZV07XG4gICAgICBjb25zdCBob2xkZXIgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgICAgIGlmIChyYXdNb2RlbCkge1xuICAgICAgICBjb25zdCBjbG9uZSA9IHJhd01vZGVsLmNsb25lKHRydWUpO1xuICAgICAgICBjbG9uZS5yb3RhdGlvbi55ID0gTWF0aC5QSTtcbiAgICAgICAgaWYgKHRwbC5pc0ZpbmFsQm9zcykgY2xvbmUuc2NhbGUuc2V0U2NhbGFyKDEuNSk7XG4gICAgICAgIGVsc2UgaWYgKHRwbC5pc0Jvc3MpIGNsb25lLnNjYWxlLnNldFNjYWxhcigxLjM2KTtcbiAgICAgICAgdGhpcy5lbmFibGVTaGFkb3dzKGNsb25lKTtcbiAgICAgICAgaG9sZGVyLmFkZChjbG9uZSk7XG4gICAgICB9XG4gICAgICBob2xkZXIuYWRkKHRoaXMuY3JlYXRlQ29udGFjdFNoYWRvdyh0cGwuaXNCb3NzID8gMi4xIDogMS41KSk7XG4gICAgICBob2xkZXIucG9zaXRpb24uY29weShwb3MpO1xuICAgICAgaG9sZGVyLmxvb2tBdCh0aGlzLmJhdHRsZVBsYXllclBvcyk7XG4gICAgICB0aGlzLmJhdHRsZUdyb3VwLmFkZChob2xkZXIpO1xuICAgICAgdGhpcy5iYXR0bGVFbmVteU1vZGVscy5wdXNoKGhvbGRlcik7XG4gICAgfSk7XG5cbiAgICB0aGlzLnBsYXllclJvb3QucG9zaXRpb24uY29weSh0aGlzLmJhdHRsZVBsYXllclBvcyk7XG4gICAgdGhpcy5wbGF5ZXJSb290LnJvdGF0aW9uLnkgPSBNYXRoLlBJO1xuICAgIHRoaXMucGV0Um9vdC5wb3NpdGlvbi5zZXQodGhpcy5iYXR0bGVQbGF5ZXJQb3MueCArIDEuNCwgMS40LCB0aGlzLmJhdHRsZVBsYXllclBvcy56ICsgMC40KTtcbiAgICB0aGlzLnBldFJvb3Qucm90YXRpb24ueSA9IE1hdGguUEk7XG4gIH1cblxuICBwdWJsaWMgc2V0QmF0dGxlRW5lbXlBbGl2ZShpbmRleDogbnVtYmVyLCBhbGl2ZTogYm9vbGVhbik6IHZvaWQge1xuICAgIGNvbnN0IG1vZGVsID0gdGhpcy5iYXR0bGVFbmVteU1vZGVsc1tpbmRleF07XG4gICAgaWYgKG1vZGVsKSBtb2RlbC52aXNpYmxlID0gYWxpdmU7XG4gIH1cblxuICBwdWJsaWMgZXhpdEJhdHRsZVN0YWdlKG1hcmtFbmVteUlkPzogc3RyaW5nKTogdm9pZCB7XG4gICAgdGhpcy5iYXR0bGVHcm91cC52aXNpYmxlID0gZmFsc2U7XG4gICAgdGhpcy5yZWFsbUdyb3VwLnZpc2libGUgPSB0cnVlO1xuICAgIHRoaXMuYmF0dGxlV2FyZE1lc2gudmlzaWJsZSA9IGZhbHNlO1xuICAgIGlmIChtYXJrRW5lbXlJZCkge1xuICAgICAgaWYgKHRoaXMuc2NhbGluZ0Jvc3MgJiYgdGhpcy5zY2FsaW5nQm9zcy5pZCA9PT0gbWFya0VuZW15SWQpIHtcbiAgICAgICAgdGhpcy5jbGVhclNjYWxpbmdCb3NzKCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBjb25zdCBlID0gdGhpcy5lbmVtaWVzLmZpbmQoKGVuKSA9PiBlbi5pZCA9PT0gbWFya0VuZW15SWQpO1xuICAgICAgICBpZiAoZSkge1xuICAgICAgICAgIGUuZGVmZWF0ZWQgPSB0cnVlO1xuICAgICAgICAgIGUucmVzcGF3blRpbWVyID0gMjg7XG4gICAgICAgICAgZS5yb290LnZpc2libGUgPSBmYWxzZTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICB0aGlzLnBsYXllclJvb3QucG9zaXRpb24uY29weSh0aGlzLnBsYXllclBvcyk7XG4gICAgdGhpcy5wbGF5ZXJSb290LnJvdGF0aW9uLnkgPSB0aGlzLnBsYXllcllhdztcbiAgfVxuXG4gIHB1YmxpYyBzZXRXYXJkVmlzdWFsKGFjdGl2ZTogYm9vbGVhbik6IHZvaWQge1xuICAgIHRoaXMuYmF0dGxlV2FyZE1lc2gudmlzaWJsZSA9IGFjdGl2ZTtcbiAgfVxuXG4gIHB1YmxpYyB0cmlnZ2VyU3BlbGxWZngoXG4gICAgY2FzdGVyOiAncGxheWVyJyB8ICdlbmVteScsXG4gICAgY2FyZDogU3BlbGxDYXJkRGVmLFxuICAgIG1pc3NlZDogYm9vbGVhbixcbiAgICBvbkltcGFjdDogKCkgPT4gdm9pZCxcbiAgICBlbmVteUluZGV4ID0gMFxuICApOiB2b2lkIHtcbiAgICBjb25zdCBjb2xvciA9IFNDSE9PTF9JTkZPW2NhcmQuc2Nob29sXS5oZXg7XG4gICAgY29uc3QgZW5lbXlQb3MgPSB0aGlzLmJhdHRsZUVuZW15UG9zaXRpb25zW2VuZW15SW5kZXhdIHx8IHRoaXMuYmF0dGxlRW5lbXlQb3M7XG4gICAgY29uc3QgZnJvbSA9IChjYXN0ZXIgPT09ICdwbGF5ZXInID8gdGhpcy5iYXR0bGVQbGF5ZXJQb3MgOiBlbmVteVBvcylcbiAgICAgIC5jbG9uZSgpXG4gICAgICAuYWRkKG5ldyBUSFJFRS5WZWN0b3IzKDAsIDEuNCwgMCkpO1xuICAgIGNvbnN0IHRvID0gKGNhc3RlciA9PT0gJ3BsYXllcicgPyBlbmVteVBvcyA6IHRoaXMuYmF0dGxlUGxheWVyUG9zKVxuICAgICAgLmNsb25lKClcbiAgICAgIC5hZGQobmV3IFRIUkVFLlZlY3RvcjMoMCwgMS40LCAwKSk7XG5cbiAgICBpZiAoY2FzdGVyID09PSAncGxheWVyJykge1xuICAgICAgdGhpcy5wbGF5ZXJDYXN0QW5pbSA9IDAuNTU7XG4gICAgICB0aGlzLnBsYXllckF1cmEudHJpZ2dlckNhc3RTdXJnZShjYXJkLnNjaG9vbCwgbWlzc2VkID8gMC4zNSA6IDEuMSk7XG4gICAgICBpZiAoIW1pc3NlZCkge1xuICAgICAgICB0aGlzLnNwYXduU3BhcmtzKGZyb20sIGNvbG9yLCAxNCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGNhcmQudHlwZSA9PT0gJ2hlYWwnIHx8IGNhcmQudHlwZSA9PT0gJ3dhcmQnIHx8IGNhcmQudHlwZSA9PT0gJ2JsYWRlJyB8fCBjYXJkLnR5cGUgPT09ICd1dGlsaXR5Jykge1xuICAgICAgdGhpcy5zcGF3blNwYXJrcyhmcm9tLCBjb2xvciwgMjYpO1xuICAgICAgb25JbXBhY3QoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBpZiAobWlzc2VkKSB7XG4gICAgICB0aGlzLnNwYXduU3BhcmtzKGZyb20sIDB4YWFhYWFhLCAxMik7XG4gICAgICBvbkltcGFjdCgpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIC8vIExhdW5jaCBnbG93aW5nIGVsZW1lbnRhbCBzcGVsbCBwcm9qZWN0aWxlXG4gICAgY29uc3QgcHJvakdlbyA9IG5ldyBUSFJFRS5TcGhlcmVHZW9tZXRyeSgwLjMyLCAxMiwgMTApO1xuICAgIGNvbnN0IHByb2pNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3IsXG4gICAgICBlbWlzc2l2ZTogY29sb3IsXG4gICAgICBlbWlzc2l2ZUludGVuc2l0eTogMi4yLFxuICAgICAgcm91Z2huZXNzOiAwLjEsXG4gICAgfSk7XG4gICAgY29uc3QgbWVzaCA9IG5ldyBUSFJFRS5NZXNoKHByb2pHZW8sIHByb2pNYXQpO1xuICAgIG1lc2gucG9zaXRpb24uY29weShmcm9tKTtcbiAgICB0aGlzLnNjZW5lLmFkZChtZXNoKTtcblxuICAgIHRoaXMuYWN0aXZlUHJvamVjdGlsZXMucHVzaCh7XG4gICAgICBtZXNoLFxuICAgICAgc3RhcnQ6IGZyb20sXG4gICAgICBlbmQ6IHRvLFxuICAgICAgdDogMCxcbiAgICAgIGR1cmF0aW9uOiAwLjQyLFxuICAgICAgY29sb3IsXG4gICAgICBvbkltcGFjdDogKCkgPT4ge1xuICAgICAgICB0aGlzLnNwYXduU3BhcmtzKHRvLCBjb2xvciwgMzApO1xuICAgICAgICB0aGlzLmNhbVNoYWtlID0gMC4yODtcbiAgICAgICAgaWYgKGNhc3RlciA9PT0gJ3BsYXllcicpIHtcbiAgICAgICAgICB0aGlzLmVuZW15SGl0Rmxhc2ggPSAwLjI1O1xuICAgICAgICAgIHRoaXMuZW5lbXlIaXRJbmRleCA9IGVuZW15SW5kZXg7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5wbGF5ZXJIaXRGbGFzaCA9IDAuMjU7XG4gICAgICAgIH1cbiAgICAgICAgb25JbXBhY3QoKTtcbiAgICAgIH0sXG4gICAgfSk7XG4gIH1cblxuICBwdWJsaWMgc3Bhd25TcGFya3Mob3JpZ2luOiBUSFJFRS5WZWN0b3IzLCBjb2xvckhleDogbnVtYmVyLCBjb3VudDogbnVtYmVyKTogdm9pZCB7XG4gICAgbGV0IHNwYXduZWQgPSAwO1xuICAgIGZvciAoY29uc3QgcCBvZiB0aGlzLnNwYXJrUG9vbCkge1xuICAgICAgaWYgKHAubGlmZSA8PSAwKSB7XG4gICAgICAgIHAubGlmZSA9IDAuNTUgKyBNYXRoLnJhbmRvbSgpICogMC40NTtcbiAgICAgICAgcC5tYXhMaWZlID0gcC5saWZlO1xuICAgICAgICBwLm1lc2gudmlzaWJsZSA9IHRydWU7XG4gICAgICAgIHAubWVzaC5wb3NpdGlvbi5jb3B5KG9yaWdpbik7XG4gICAgICAgIGNvbnN0IHNwZWVkID0gMi40ICsgTWF0aC5yYW5kb20oKSAqIDQuMjtcbiAgICAgICAgY29uc3QgdGhldGEgPSBNYXRoLnJhbmRvbSgpICogTWF0aC5QSSAqIDI7XG4gICAgICAgIGNvbnN0IHBoaSA9IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJIC0gTWF0aC5QSSAqIDAuMzU7XG4gICAgICAgIHAudmVsLnNldChNYXRoLmNvcyh0aGV0YSkgKiBNYXRoLmNvcyhwaGkpICogc3BlZWQsIE1hdGguYWJzKE1hdGguc2luKHBoaSkpICogc3BlZWQgKyAxLjIsIE1hdGguc2luKHRoZXRhKSAqIE1hdGguY29zKHBoaSkgKiBzcGVlZCk7XG4gICAgICAgIGNvbnN0IG1hdCA9IHAubWVzaC5tYXRlcmlhbCBhcyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbDtcbiAgICAgICAgbWF0LmNvbG9yLnNldEhleChjb2xvckhleCk7XG4gICAgICAgIG1hdC5lbWlzc2l2ZS5zZXRIZXgoY29sb3JIZXgpO1xuICAgICAgICBzcGF3bmVkKys7XG4gICAgICAgIGlmIChzcGF3bmVkID49IGNvdW50KSBicmVhaztcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcHJvamVjdFRvU2NyZWVuKHdvcmxkUG9zOiBUSFJFRS5WZWN0b3IzKTogeyB4OiBudW1iZXI7IHk6IG51bWJlciB9IHtcbiAgICBjb25zdCB2ID0gd29ybGRQb3MuY2xvbmUoKS5wcm9qZWN0KHRoaXMuY2FtZXJhKTtcbiAgICByZXR1cm4ge1xuICAgICAgeDogKHYueCAqIDAuNSArIDAuNSkgKiB3aW5kb3cuaW5uZXJXaWR0aCxcbiAgICAgIHk6ICgtdi55ICogMC41ICsgMC41KSAqIHdpbmRvdy5pbm5lckhlaWdodCxcbiAgICB9O1xuICB9XG5cbiAgcHVibGljIGdldEJhdHRsZVRhcmdldFNjcmVlblBvcyh0YXJnZXQ6ICdwbGF5ZXInIHwgJ2VuZW15JywgZW5lbXlJbmRleCA9IDApOiB7IHg6IG51bWJlcjsgeTogbnVtYmVyIH0ge1xuICAgIGNvbnN0IGJhc2UgPSB0YXJnZXQgPT09ICdwbGF5ZXInXG4gICAgICA/IHRoaXMuYmF0dGxlUGxheWVyUG9zXG4gICAgICA6IHRoaXMuYmF0dGxlRW5lbXlQb3NpdGlvbnNbZW5lbXlJbmRleF0gfHwgdGhpcy5iYXR0bGVFbmVteVBvcztcbiAgICByZXR1cm4gdGhpcy5wcm9qZWN0VG9TY3JlZW4oYmFzZS5jbG9uZSgpLmFkZChuZXcgVEhSRUUuVmVjdG9yMygwLCAyLjIsIDApKSk7XG4gIH1cblxuICBwdWJsaWMgdXBkYXRlKFxuICAgIGR0OiBudW1iZXIsXG4gICAgbW9kZTogJ3RpdGxlJyB8ICdwbGF5aW5nJyB8ICdiYXR0bGUnIHwgJ2dhbWVvdmVyJyxcbiAgICBtb3ZlU3BlZWQ6IG51bWJlcixcbiAgICBxdWVzdE1hcmtlclN0YXRlczogUmVjb3JkPHN0cmluZywgJ2F2YWlsYWJsZScgfCAnY29tcGxldGVkJyB8ICdub25lJz5cbiAgKTogdm9pZCB7XG4gICAgdGhpcy5hbmltVGltZSArPSBkdDtcblxuICAgIC8vIFVwZGF0ZSB3aXphcmQgbGltYiBhbmltYXRpb24gJiBtb3VudCBhbmltYXRpb25cbiAgICBjb25zdCBpc01vdW50ZWQgPSBtb2RlID09PSAncGxheWluZycgJiYgdGhpcy5hY3RpdmVNb3VudElkICE9PSBudWxsO1xuICAgIGNvbnN0IHdhbGtBbXAgPSBtb2RlID09PSAncGxheWluZycgJiYgIWlzTW91bnRlZCA/IE1hdGgubWluKDEsIG1vdmVTcGVlZCAvIDUuNSkgOiAwO1xuICAgIGNvbnN0IHN0cmlkZSA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAxMCkgKiAwLjU1ICogd2Fsa0FtcDtcbiAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5MZWZ0TGVnUGl2b3QpIHRoaXMucGxheWVyUGFydHMuTGVmdExlZ1Bpdm90LnJvdGF0aW9uLnggPSBpc01vdW50ZWQgPyAtMC4xOCA6IHN0cmlkZTtcbiAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5SaWdodExlZ1Bpdm90KSB0aGlzLnBsYXllclBhcnRzLlJpZ2h0TGVnUGl2b3Qucm90YXRpb24ueCA9IGlzTW91bnRlZCA/IC0wLjE4IDogLXN0cmlkZTtcblxuICAgIGlmICh0aGlzLnBsYXllckNhc3RBbmltID4gMCkge1xuICAgICAgdGhpcy5wbGF5ZXJDYXN0QW5pbSA9IE1hdGgubWF4KDAsIHRoaXMucGxheWVyQ2FzdEFuaW0gLSBkdCk7XG4gICAgICBjb25zdCBsaWZ0ID0gTWF0aC5zaW4oKHRoaXMucGxheWVyQ2FzdEFuaW0gLyAwLjU1KSAqIE1hdGguUEkpICogMS4zNTtcbiAgICAgIGlmICh0aGlzLnBsYXllclBhcnRzLlJpZ2h0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuUmlnaHRBcm1QaXZvdC5yb3RhdGlvbi54ID0gLWxpZnQ7XG4gICAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5MZWZ0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuTGVmdEFybVBpdm90LnJvdGF0aW9uLnggPSAtbGlmdCAqIDAuNjtcbiAgICB9IGVsc2UgaWYgKGlzTW91bnRlZCkge1xuICAgICAgY29uc3Qgc3dheSA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiA0KSAqIDAuMDg7XG4gICAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5MZWZ0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuTGVmdEFybVBpdm90LnJvdGF0aW9uLnggPSAtMC4zNSArIHN3YXk7XG4gICAgICBpZiAodGhpcy5wbGF5ZXJQYXJ0cy5SaWdodEFybVBpdm90KSB0aGlzLnBsYXllclBhcnRzLlJpZ2h0QXJtUGl2b3Qucm90YXRpb24ueCA9IC0wLjM1IC0gc3dheTtcbiAgICB9IGVsc2Uge1xuICAgICAgaWYgKHRoaXMucGxheWVyUGFydHMuTGVmdEFybVBpdm90KSB0aGlzLnBsYXllclBhcnRzLkxlZnRBcm1QaXZvdC5yb3RhdGlvbi54ID0gLXN0cmlkZSAqIDAuNjtcbiAgICAgIGlmICh0aGlzLnBsYXllclBhcnRzLlJpZ2h0QXJtUGl2b3QpIHRoaXMucGxheWVyUGFydHMuUmlnaHRBcm1QaXZvdC5yb3RhdGlvbi54ID0gc3RyaWRlICogMC42IC0gMC4xMjtcbiAgICB9XG5cbiAgICAvLyBNb3VudCB2aXN1YWwgYW5pbWF0aW9uIChob3ZlcmluZyBjYXJwZXQgb3IgZ2FsbG9waW5nIHN0YWcpXG4gICAgaWYgKGlzTW91bnRlZCAmJiB0aGlzLmFjdGl2ZU1vdW50SWQgJiYgdGhpcy5tb3VudE1vZGVsKSB7XG4gICAgICBjb25zdCBkZWYgPSBNT1VOVF9NQVBbdGhpcy5hY3RpdmVNb3VudElkXTtcbiAgICAgIGlmICh0aGlzLm1vdW50UG9wVGltZXIgPiAwKSB7XG4gICAgICAgIHRoaXMubW91bnRQb3BUaW1lciA9IE1hdGgubWF4KDAsIHRoaXMubW91bnRQb3BUaW1lciAtIGR0KTtcbiAgICAgICAgY29uc3QgcCA9IDEgLSB0aGlzLm1vdW50UG9wVGltZXIgLyAwLjI4O1xuICAgICAgICBjb25zdCBwb3BTY2FsZSA9IDAuMiArIDAuOCAqIE1hdGgubWluKDEsIHAgKiAxLjE1KTtcbiAgICAgICAgdGhpcy5tb3VudFJvb3Quc2NhbGUuc2V0U2NhbGFyKHBvcFNjYWxlKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMubW91bnRSb290LnNjYWxlLnNldFNjYWxhcigxKTtcbiAgICAgIH1cblxuICAgICAgY29uc3Qgc3BlZWRSYXRpbyA9IE1hdGgubWluKDEsIG1vdmVTcGVlZCAvIDkuMCk7XG4gICAgICBpZiAodGhpcy5hY3RpdmVNb3VudElkID09PSAnZmx5aW5nX2NhcnBldCcpIHtcbiAgICAgICAgY29uc3QgaG92ZXIgPSAwLjUyICsgTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDMuNCkgKiAwLjE0O1xuICAgICAgICB0aGlzLm1vdW50Um9vdC5wb3NpdGlvbi55ID0gaG92ZXI7XG4gICAgICAgIHRoaXMubW91bnRSb290LnJvdGF0aW9uLnggPSBzcGVlZFJhdGlvICogMC4xMjtcbiAgICAgICAgdGhpcy5tb3VudFJvb3Qucm90YXRpb24ueiA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAyLjQpICogMC4wNTtcbiAgICAgICAgaWYgKHRoaXMucGxheWVyTW9kZWwpIHtcbiAgICAgICAgICB0aGlzLnBsYXllck1vZGVsLnBvc2l0aW9uLnkgPSBob3ZlciArIDAuMTY7XG4gICAgICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5yb3RhdGlvbi54ID0gc3BlZWRSYXRpbyAqIDAuMDg7XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSBpZiAodGhpcy5hY3RpdmVNb3VudElkID09PSAnYXN0cmFsX3N0YWcnKSB7XG4gICAgICAgIGNvbnN0IGdhbGxvcEZyZXEgPSAxMi41O1xuICAgICAgICBjb25zdCBnYWxsb3BBbXAgPSAwLjY4ICogc3BlZWRSYXRpbztcbiAgICAgICAgY29uc3QgZlN3aW5nID0gTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIGdhbGxvcEZyZXEpICogZ2FsbG9wQW1wO1xuICAgICAgICBjb25zdCBiU3dpbmcgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogZ2FsbG9wRnJlcSArIE1hdGguUEkgKiAwLjg1KSAqIGdhbGxvcEFtcDtcbiAgICAgICAgaWYgKHRoaXMuc3RhZ0xlZ3MuU3RhZ0xlZ0ZMKSB0aGlzLnN0YWdMZWdzLlN0YWdMZWdGTC5yb3RhdGlvbi54ID0gZlN3aW5nO1xuICAgICAgICBpZiAodGhpcy5zdGFnTGVncy5TdGFnTGVnRlIpIHRoaXMuc3RhZ0xlZ3MuU3RhZ0xlZ0ZSLnJvdGF0aW9uLnggPSBmU3dpbmcgKiAwLjg1ICsgMC4wOCAqIHNwZWVkUmF0aW87XG4gICAgICAgIGlmICh0aGlzLnN0YWdMZWdzLlN0YWdMZWdCTCkgdGhpcy5zdGFnTGVncy5TdGFnTGVnQkwucm90YXRpb24ueCA9IGJTd2luZztcbiAgICAgICAgaWYgKHRoaXMuc3RhZ0xlZ3MuU3RhZ0xlZ0JSKSB0aGlzLnN0YWdMZWdzLlN0YWdMZWdCUi5yb3RhdGlvbi54ID0gYlN3aW5nICogMC44NSAtIDAuMDggKiBzcGVlZFJhdGlvO1xuICAgICAgICBjb25zdCBib2IgPSBNYXRoLmFicyhNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogZ2FsbG9wRnJlcSAqIDAuNSkpICogMC4xNiAqIHNwZWVkUmF0aW87XG4gICAgICAgIHRoaXMubW91bnRSb290LnBvc2l0aW9uLnkgPSBib2I7XG4gICAgICAgIHRoaXMubW91bnRSb290LnJvdGF0aW9uLnggPSAtTWF0aC5jb3ModGhpcy5hbmltVGltZSAqIGdhbGxvcEZyZXEpICogMC4wNiAqIHNwZWVkUmF0aW87XG4gICAgICAgIGlmICh0aGlzLnBsYXllck1vZGVsKSB7XG4gICAgICAgICAgdGhpcy5wbGF5ZXJNb2RlbC5wb3NpdGlvbi55ID0gZGVmLnJpZGVySGVpZ2h0ICsgYm9iO1xuICAgICAgICAgIHRoaXMucGxheWVyTW9kZWwucm90YXRpb24ueCA9IHNwZWVkUmF0aW8gKiAwLjEwO1xuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIC8vIE1hZ2ljYWwgdHJhaWwgc3BhcmtzIHdoaWxlIHJpZGluZ1xuICAgICAgaWYgKG1vdmVTcGVlZCA+IDEuNSkge1xuICAgICAgICB0aGlzLm1vdW50VHJhaWxBY2N1bSArPSBkdDtcbiAgICAgICAgaWYgKHRoaXMubW91bnRUcmFpbEFjY3VtID49IDAuMDcpIHtcbiAgICAgICAgICB0aGlzLm1vdW50VHJhaWxBY2N1bSA9IDA7XG4gICAgICAgICAgY29uc3QgYmFja09mZnNldCA9IG5ldyBUSFJFRS5WZWN0b3IzKFxuICAgICAgICAgICAgLU1hdGguc2luKHRoaXMucGxheWVyWWF3KSAqIDAuOSxcbiAgICAgICAgICAgIHRoaXMuYWN0aXZlTW91bnRJZCA9PT0gJ2ZseWluZ19jYXJwZXQnID8gMC41NSA6IDAuMzUsXG4gICAgICAgICAgICAtTWF0aC5jb3ModGhpcy5wbGF5ZXJZYXcpICogMC45XG4gICAgICAgICAgKTtcbiAgICAgICAgICB0aGlzLnNwYXduU3BhcmtzKHRoaXMucGxheWVyUG9zLmNsb25lKCkuYWRkKGJhY2tPZmZzZXQpLCBkZWYudHJhaWxDb2xvciwgMSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBVcGRhdGUgd2l6YXJkIGVsZW1lbnRhbCBzY2hvb2wgYXVyYSAmIHBhcnRpY2xlc1xuICAgIGNvbnN0IHJpZGVySGVpZ2h0T2Zmc2V0ID0gaXNNb3VudGVkICYmIHRoaXMucGxheWVyTW9kZWwgPyB0aGlzLnBsYXllck1vZGVsLnBvc2l0aW9uLnkgOiAwO1xuICAgIHRoaXMucGxheWVyQXVyYS51cGRhdGUoZHQsIG1vZGUsIHJpZGVySGVpZ2h0T2Zmc2V0LCBtb3ZlU3BlZWQpO1xuXG4gICAgLy8gQ29tcGFuaW9uIHBldCBob3ZlciAmIHdpbmcgZmxhcFxuICAgIGlmICh0aGlzLnBldFdpbmdMICYmIHRoaXMucGV0V2luZ1IpIHtcbiAgICAgIGNvbnN0IGZsYXAgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogMTEpICogMC41O1xuICAgICAgdGhpcy5wZXRXaW5nTC5yb3RhdGlvbi56ID0gZmxhcDtcbiAgICAgIHRoaXMucGV0V2luZ1Iucm90YXRpb24ueiA9IC1mbGFwO1xuICAgIH1cblxuICAgIGlmIChtb2RlID09PSAncGxheWluZycpIHtcbiAgICAgIGNvbnN0IHBldEhlaWdodCA9IGlzTW91bnRlZCA/IDIuMTUgOiAxLjI1O1xuICAgICAgY29uc3QgdGFyZ2V0UGV0ID0gbmV3IFRIUkVFLlZlY3RvcjMoXG4gICAgICAgIHRoaXMucGxheWVyUG9zLnggKyBNYXRoLmNvcyh0aGlzLnBsYXllcllhdykgKiAxLjQ1LFxuICAgICAgICB0aGlzLnBsYXllclBvcy55ICsgcGV0SGVpZ2h0ICsgTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDMuMikgKiAwLjE4LFxuICAgICAgICB0aGlzLnBsYXllclBvcy56IC0gTWF0aC5zaW4odGhpcy5wbGF5ZXJZYXcpICogMS40NVxuICAgICAgKTtcbiAgICAgIHRoaXMucGV0Um9vdC5wb3NpdGlvbi5sZXJwKHRhcmdldFBldCwgTWF0aC5taW4oMSwgZHQgKiA2LjUpKTtcbiAgICAgIHRoaXMucGV0Um9vdC5yb3RhdGlvbi55ID0gdGhpcy5wbGF5ZXJZYXc7XG4gICAgfSBlbHNlIGlmIChtb2RlID09PSAndGl0bGUnKSB7XG4gICAgICAvLyBMaXZlIHdpemFyZCB0dXJudGFibGUgc2hvd2Nhc2UgaW4gU3VubGl0IENvdXJ0eWFyZFxuICAgICAgdGhpcy5wbGF5ZXJQb3Muc2V0KDAsIDAsIDEyKTtcbiAgICAgIHRoaXMucGxheWVyUm9vdC5wb3NpdGlvbi5zZXQoLTEuMywgMCwgMTEuMik7XG4gICAgICB0aGlzLnBsYXllclJvb3Qucm90YXRpb24ueSA9IE1hdGguc2luKHRoaXMuYW5pbVRpbWUgKiAwLjU1KSAqIDAuNDUgKyAwLjM1O1xuICAgICAgdGhpcy5wZXRSb290LnBvc2l0aW9uLnNldCgtMi42LCAxLjM1ICsgTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDMpICogMC4xNiwgMTEuNik7XG4gICAgICB0aGlzLnBldFJvb3Qucm90YXRpb24ueSA9IDAuNDU7XG4gICAgICB0aGlzLmNhbWVyYS5wb3NpdGlvbi5zZXQoLTAuMywgMi4wNSwgMTYuMCk7XG4gICAgICB0aGlzLmNhbWVyYS5sb29rQXQoLTAuNSwgMS4yNSwgMTAuNik7XG4gICAgfVxuXG4gICAgLy8gVXBkYXRlIHJlYWxtIHBvcnRhbHMsIE5QQ3MsIHNoYXJkcywgc3Rvcm0gc3BpcmVzLCBhbmQgcm9hbWluZyBlbmVtaWVzXG4gICAgaWYgKG1vZGUgPT09ICdwbGF5aW5nJyB8fCBtb2RlID09PSAndGl0bGUnKSB7XG4gICAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5wb3J0YWxzKSB7XG4gICAgICAgIGlmIChwLnZvcnRleE1lc2gpIHtcbiAgICAgICAgICBwLnZvcnRleE1lc2gucm90YXRpb24ueiA9IHRoaXMuYW5pbVRpbWUgKiAxLjI7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGZvciAoY29uc3Qgb3JiIG9mIHRoaXMuc3Rvcm1TcGlyZU9yYnMpIHtcbiAgICAgICAgb3JiLnJvdGF0aW9uLnkgPSB0aGlzLmFuaW1UaW1lICogMS44O1xuICAgICAgfVxuICAgICAgZm9yIChjb25zdCBzaCBvZiB0aGlzLnNoYXJkcykge1xuICAgICAgICBpZiAoIXNoLmNvbGxlY3RlZCkge1xuICAgICAgICAgIHNoLnJvb3Qucm90YXRpb24ueSA9IHRoaXMuYW5pbVRpbWUgKiAxLjQ7XG4gICAgICAgICAgc2gucm9vdC5wb3NpdGlvbi55ID0gTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDIuNSArIHNoLnJvb3QucG9zaXRpb24ueCkgKiAwLjEyO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICBpZiAodGhpcy5wYXZpbGlvblJpbmcpIHtcbiAgICAgICAgdGhpcy5wYXZpbGlvblJpbmcucm90YXRpb24ueiA9IHRoaXMuYW5pbVRpbWUgKiAwLjQ1O1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMucGF2aWxpb25QZXQpIHtcbiAgICAgICAgdGhpcy5wYXZpbGlvblBldC5wb3NpdGlvbi55ID0gMS40ICsgTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDMuNCkgKiAwLjE4O1xuICAgICAgICB0aGlzLnBhdmlsaW9uUGV0LnJvdGF0aW9uLnkgPSB0aGlzLmFuaW1UaW1lICogMS4xO1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMuZmluYWxCb3NzU2VhbFJpbmcpIHtcbiAgICAgICAgdGhpcy5maW5hbEJvc3NTZWFsUmluZy5yb3RhdGlvbi56ID0gLXRoaXMuYW5pbVRpbWUgKiAwLjU1O1xuICAgICAgfVxuICAgICAgaWYgKHRoaXMuc2NhbGluZ0Jvc3MpIHtcbiAgICAgICAgdGhpcy5zY2FsaW5nQm9zcy5hbmdsZSArPSBkdCAqIDAuNTU7XG4gICAgICAgIGNvbnN0IGJ4ID0gdGhpcy5zY2FsaW5nQm9zcy5ob21lWCArIE1hdGguY29zKHRoaXMuc2NhbGluZ0Jvc3MuYW5nbGUpICogMi44O1xuICAgICAgICBjb25zdCBieiA9IHRoaXMuc2NhbGluZ0Jvc3MuaG9tZVogKyBNYXRoLnNpbih0aGlzLnNjYWxpbmdCb3NzLmFuZ2xlKSAqIDIuODtcbiAgICAgICAgY29uc3QgZHggPSBieCAtIHRoaXMuc2NhbGluZ0Jvc3Mucm9vdC5wb3NpdGlvbi54O1xuICAgICAgICBjb25zdCBkeiA9IGJ6IC0gdGhpcy5zY2FsaW5nQm9zcy5yb290LnBvc2l0aW9uLno7XG4gICAgICAgIHRoaXMuc2NhbGluZ0Jvc3Mucm9vdC5wb3NpdGlvbi54ID0gYng7XG4gICAgICAgIHRoaXMuc2NhbGluZ0Jvc3Mucm9vdC5wb3NpdGlvbi56ID0gYno7XG4gICAgICAgIGlmIChkeCAqIGR4ICsgZHogKiBkeiA+IDFlLTYpIHtcbiAgICAgICAgICB0aGlzLnNjYWxpbmdCb3NzLnJvb3Qucm90YXRpb24ueSA9IE1hdGguYXRhbjIoZHgsIGR6KTtcbiAgICAgICAgfVxuICAgICAgICB0aGlzLnNjYWxpbmdCb3NzLmJlYWNvbi5yb3RhdGlvbi55ID0gdGhpcy5hbmltVGltZSAqIDEuNjtcbiAgICAgICAgaWYgKG1vZGUgPT09ICdwbGF5aW5nJykge1xuICAgICAgICAgIHRoaXMuc2NhbGluZ0Jvc3MudGltZVJlbWFpbmluZyAtPSBkdDtcbiAgICAgICAgICBpZiAodGhpcy5zY2FsaW5nQm9zcy50aW1lUmVtYWluaW5nIDw9IDApIHtcbiAgICAgICAgICAgIHRoaXMuY2xlYXJTY2FsaW5nQm9zcygpO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgZm9yIChjb25zdCBucGMgb2YgdGhpcy5ucGNzKSB7XG4gICAgICAgIGlmIChucGMuZGVmLmlzUGV0TWFzdGVyKSB7XG4gICAgICAgICAgbnBjLm1hcmtlck1lc2gudmlzaWJsZSA9IHRydWU7XG4gICAgICAgICAgbnBjLm1hcmtlck1lc2gucG9zaXRpb24ueSA9IDIuODUgKyBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogMy41KSAqIDAuMTQ7XG4gICAgICAgICAgbnBjLm1hcmtlck1lc2gucm90YXRpb24ueSA9IHRoaXMuYW5pbVRpbWUgKiAyLjI7XG4gICAgICAgICAgbnBjLm1hcmtlck1hdC5jb2xvci5zZXRIZXgoMHgzOGJkZjgpO1xuICAgICAgICAgIG5wYy5tYXJrZXJNYXQuZW1pc3NpdmUuc2V0SGV4KDB4MzhiZGY4KTtcbiAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBzdCA9IHF1ZXN0TWFya2VyU3RhdGVzW25wYy5kZWYuaWRdIHx8ICdub25lJztcbiAgICAgICAgbnBjLm1hcmtlck1lc2gudmlzaWJsZSA9IHN0ICE9PSAnbm9uZSc7XG4gICAgICAgIG5wYy5tYXJrZXJNZXNoLnBvc2l0aW9uLnkgPSAyLjg1ICsgTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDMuNSkgKiAwLjE0O1xuICAgICAgICBucGMubWFya2VyTWVzaC5yb3RhdGlvbi55ID0gdGhpcy5hbmltVGltZSAqIDIuMjtcbiAgICAgICAgaWYgKHN0ID09PSAnY29tcGxldGVkJykge1xuICAgICAgICAgIG5wYy5tYXJrZXJNYXQuY29sb3Iuc2V0SGV4KDB4NGFkZTgwKTtcbiAgICAgICAgICBucGMubWFya2VyTWF0LmVtaXNzaXZlLnNldEhleCgweDRhZGU4MCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgbnBjLm1hcmtlck1hdC5jb2xvci5zZXRIZXgoMHhmNGNjNmMpO1xuICAgICAgICAgIG5wYy5tYXJrZXJNYXQuZW1pc3NpdmUuc2V0SGV4KDB4ZjRjYzZjKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgZm9yIChjb25zdCBlbiBvZiB0aGlzLmVuZW1pZXMpIHtcbiAgICAgICAgaWYgKGVuLmRlZmVhdGVkKSB7XG4gICAgICAgICAgZW4ucmVzcGF3blRpbWVyIC09IGR0O1xuICAgICAgICAgIGlmIChlbi5yZXNwYXduVGltZXIgPD0gMCkge1xuICAgICAgICAgICAgZW4uZGVmZWF0ZWQgPSBmYWxzZTtcbiAgICAgICAgICAgIGVuLnJvb3QudmlzaWJsZSA9IHRydWU7XG4gICAgICAgICAgfVxuICAgICAgICAgIGNvbnRpbnVlO1xuICAgICAgICB9XG4gICAgICAgIGVuLmFuZ2xlICs9IGR0ICogZW4uc3BlZWQgKiAwLjU1O1xuICAgICAgICBjb25zdCBueCA9IGVuLmhvbWVYICsgTWF0aC5jb3MoZW4uYW5nbGUpICogZW4ucGF0cm9sUmFkaXVzO1xuICAgICAgICBjb25zdCBueiA9IGVuLmhvbWVaICsgTWF0aC5zaW4oZW4uYW5nbGUpICogZW4ucGF0cm9sUmFkaXVzO1xuICAgICAgICBjb25zdCBkeCA9IG54IC0gZW4ucm9vdC5wb3NpdGlvbi54O1xuICAgICAgICBjb25zdCBkeiA9IG56IC0gZW4ucm9vdC5wb3NpdGlvbi56O1xuICAgICAgICBlbi5yb290LnBvc2l0aW9uLnggPSBueDtcbiAgICAgICAgZW4ucm9vdC5wb3NpdGlvbi56ID0gbno7XG4gICAgICAgIGlmIChkeCAqIGR4ICsgZHogKiBkeiA+IDFlLTYpIHtcbiAgICAgICAgICBlbi5yb290LnJvdGF0aW9uLnkgPSBNYXRoLmF0YW4yKGR4LCBkeik7XG4gICAgICAgIH1cbiAgICAgICAgZW4uYWdncm9SaW5nLnJvdGF0aW9uLnkgPSB0aGlzLmFuaW1UaW1lICogMC44O1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFVwZGF0ZSBUaGlyZC1QZXJzb24gQ2FtZXJhIGR1cmluZyBleHBsb3JhdGlvblxuICAgIGlmIChtb2RlID09PSAncGxheWluZycpIHtcbiAgICAgIGNvbnN0IGRpc3QgPSA3LjQ7XG4gICAgICBjb25zdCBjYW1YID0gdGhpcy5wbGF5ZXJQb3MueCArIE1hdGguc2luKHRoaXMuY2FtWWF3KSAqIE1hdGguY29zKHRoaXMuY2FtUGl0Y2gpICogZGlzdDtcbiAgICAgIGNvbnN0IGNhbVkgPSB0aGlzLnBsYXllclBvcy55ICsgMi4wICsgTWF0aC5zaW4odGhpcy5jYW1QaXRjaCkgKiBkaXN0O1xuICAgICAgY29uc3QgY2FtWiA9IHRoaXMucGxheWVyUG9zLnogKyBNYXRoLmNvcyh0aGlzLmNhbVlhdykgKiBNYXRoLmNvcyh0aGlzLmNhbVBpdGNoKSAqIGRpc3Q7XG4gICAgICB0aGlzLmNhbWVyYS5wb3NpdGlvbi5sZXJwKG5ldyBUSFJFRS5WZWN0b3IzKGNhbVgsIGNhbVksIGNhbVopLCBNYXRoLm1pbigxLCBkdCAqIDEwKSk7XG4gICAgICB0aGlzLmNhbWVyYS5sb29rQXQodGhpcy5wbGF5ZXJQb3MueCwgdGhpcy5wbGF5ZXJQb3MueSArIDEuNDUsIHRoaXMucGxheWVyUG9zLnopO1xuXG4gICAgICAvLyBLZWVwIHNoYWRvdyBmcnVzdHVtIGNlbnRlcmVkIG9uIHBsYXllclxuICAgICAgdGhpcy5zdW5MaWdodC5wb3NpdGlvbi5zZXQodGhpcy5wbGF5ZXJQb3MueCArIDE2LCAzMCwgdGhpcy5wbGF5ZXJQb3MueiArIDE0KTtcbiAgICAgIHRoaXMuc3VuTGlnaHQudGFyZ2V0LnBvc2l0aW9uLmNvcHkodGhpcy5wbGF5ZXJQb3MpO1xuICAgICAgdGhpcy5zdW5MaWdodC50YXJnZXQudXBkYXRlTWF0cml4V29ybGQoKTtcbiAgICB9XG5cbiAgICAvLyBVcGRhdGUgQmF0dGxlIENhbWVyYSAmIElkbGUgQW5pbWF0aW9uc1xuICAgIGlmIChtb2RlID09PSAnYmF0dGxlJykge1xuICAgICAgdGhpcy5iYXR0bGVSaW5nTWVzaC5yb3RhdGlvbi55ID0gdGhpcy5hbmltVGltZSAqIDAuMzU7XG4gICAgICBpZiAodGhpcy5lbmVteUhpdEZsYXNoID4gMCkge1xuICAgICAgICB0aGlzLmVuZW15SGl0Rmxhc2ggPSBNYXRoLm1heCgwLCB0aGlzLmVuZW15SGl0Rmxhc2ggLSBkdCk7XG4gICAgICB9XG4gICAgICB0aGlzLmJhdHRsZUVuZW15TW9kZWxzLmZvckVhY2goKG1vZGVsLCBpZHgpID0+IHtcbiAgICAgICAgY29uc3QgYmFzZVBvcyA9IHRoaXMuYmF0dGxlRW5lbXlQb3NpdGlvbnNbaWR4XSB8fCB0aGlzLmJhdHRsZUVuZW15UG9zO1xuICAgICAgICBtb2RlbC5wb3NpdGlvbi55ID0gTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDIuNCArIGlkeCAqIDEuNCkgKiAwLjA4O1xuICAgICAgICBpZiAodGhpcy5lbmVteUhpdEZsYXNoID4gMCAmJiB0aGlzLmVuZW15SGl0SW5kZXggPT09IGlkeCkge1xuICAgICAgICAgIG1vZGVsLnBvc2l0aW9uLnogPSBiYXNlUG9zLnogLSBNYXRoLnNpbigodGhpcy5lbmVteUhpdEZsYXNoIC8gMC4yNSkgKiBNYXRoLlBJKSAqIDAuNDU7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgbW9kZWwucG9zaXRpb24ueiA9IGJhc2VQb3MuejtcbiAgICAgICAgfVxuICAgICAgfSk7XG5cbiAgICAgIGlmICh0aGlzLnBsYXllckhpdEZsYXNoID4gMCkge1xuICAgICAgICB0aGlzLnBsYXllckhpdEZsYXNoID0gTWF0aC5tYXgoMCwgdGhpcy5wbGF5ZXJIaXRGbGFzaCAtIGR0KTtcbiAgICAgICAgdGhpcy5wbGF5ZXJSb290LnBvc2l0aW9uLnogPSB0aGlzLmJhdHRsZVBsYXllclBvcy56ICsgTWF0aC5zaW4oKHRoaXMucGxheWVySGl0Rmxhc2ggLyAwLjI1KSAqIE1hdGguUEkpICogMC40O1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5wbGF5ZXJSb290LnBvc2l0aW9uLnogPSB0aGlzLmJhdHRsZVBsYXllclBvcy56O1xuICAgICAgfVxuXG4gICAgICBjb25zdCBzd2F5ID0gTWF0aC5zaW4odGhpcy5hbmltVGltZSAqIDAuNDUpICogMC43O1xuICAgICAgbGV0IHN4ID0gMDtcbiAgICAgIGxldCBzeSA9IDA7XG4gICAgICBpZiAodGhpcy5jYW1TaGFrZSA+IDApIHtcbiAgICAgICAgdGhpcy5jYW1TaGFrZSA9IE1hdGgubWF4KDAsIHRoaXMuY2FtU2hha2UgLSBkdCk7XG4gICAgICAgIHN4ID0gKE1hdGgucmFuZG9tKCkgLSAwLjUpICogdGhpcy5jYW1TaGFrZSAqIDEuMTtcbiAgICAgICAgc3kgPSAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiB0aGlzLmNhbVNoYWtlICogMC45O1xuICAgICAgfVxuICAgICAgY29uc3QgbXVsdGlPZmZzZXQgPSB0aGlzLmJhdHRsZUVuZW15TW9kZWxzLmxlbmd0aCA+IDEgPyAxLjMgOiAwO1xuICAgICAgdGhpcy5jYW1lcmEucG9zaXRpb24ubGVycChuZXcgVEhSRUUuVmVjdG9yMyg2LjQgKyBzd2F5ICsgc3gsIDQuMyArIG11bHRpT2Zmc2V0ICogMC4zNSArIHN5LCA3LjggKyBtdWx0aU9mZnNldCksIE1hdGgubWluKDEsIGR0ICogNikpO1xuICAgICAgdGhpcy5jYW1lcmEubG9va0F0KDAsIDEuMjUsIC0wLjgpO1xuICAgIH1cblxuICAgIC8vIFVwZGF0ZSBwcm9qZWN0aWxlc1xuICAgIGZvciAobGV0IGkgPSB0aGlzLmFjdGl2ZVByb2plY3RpbGVzLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICBjb25zdCBwciA9IHRoaXMuYWN0aXZlUHJvamVjdGlsZXNbaV07XG4gICAgICBwci50ICs9IGR0IC8gcHIuZHVyYXRpb247XG4gICAgICBpZiAocHIudCA+PSAxKSB7XG4gICAgICAgIHRoaXMuc2NlbmUucmVtb3ZlKHByLm1lc2gpO1xuICAgICAgICBwci5tZXNoLmdlb21ldHJ5LmRpc3Bvc2UoKTtcbiAgICAgICAgKHByLm1lc2gubWF0ZXJpYWwgYXMgVEhSRUUuTWF0ZXJpYWwpLmRpc3Bvc2UoKTtcbiAgICAgICAgdGhpcy5hY3RpdmVQcm9qZWN0aWxlcy5zcGxpY2UoaSwgMSk7XG4gICAgICAgIHByLm9uSW1wYWN0KCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBwci5tZXNoLnBvc2l0aW9uLmxlcnBWZWN0b3JzKHByLnN0YXJ0LCBwci5lbmQsIHByLnQpO1xuICAgICAgICBwci5tZXNoLnBvc2l0aW9uLnkgKz0gTWF0aC5zaW4ocHIudCAqIE1hdGguUEkpICogMS4xO1xuICAgICAgICBpZiAoTWF0aC5yYW5kb20oKSA8IDAuNjUpIHtcbiAgICAgICAgICB0aGlzLnNwYXduU3BhcmtzKHByLm1lc2gucG9zaXRpb24sIHByLmNvbG9yLCAxKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFVwZGF0ZSBzcGFyayBwYXJ0aWNsZXNcbiAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5zcGFya1Bvb2wpIHtcbiAgICAgIGlmIChwLmxpZmUgPiAwKSB7XG4gICAgICAgIHAubGlmZSAtPSBkdDtcbiAgICAgICAgaWYgKHAubGlmZSA8PSAwKSB7XG4gICAgICAgICAgcC5tZXNoLnZpc2libGUgPSBmYWxzZTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBwLm1lc2gucG9zaXRpb24uYWRkU2NhbGVkVmVjdG9yKHAudmVsLCBkdCk7XG4gICAgICAgICAgcC52ZWwueSAtPSA1LjIgKiBkdDtcbiAgICAgICAgICBjb25zdCBzID0gTWF0aC5tYXgoMC4wNSwgcC5saWZlIC8gcC5tYXhMaWZlKTtcbiAgICAgICAgICBwLm1lc2guc2NhbGUuc2V0U2NhbGFyKHMpO1xuICAgICAgICAgIHAubWVzaC5yb3RhdGlvbi54ICs9IGR0ICogNztcbiAgICAgICAgICBwLm1lc2gucm90YXRpb24ueSArPSBkdCAqIDY7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcmVuZGVyKCk6IHZvaWQge1xuICAgIHRoaXMuY29tcG9zZXIucmVuZGVyKCk7XG4gIH1cblxuICBwdWJsaWMgcmVzaXplKCk6IHZvaWQge1xuICAgIGNvbnN0IHcgPSB3aW5kb3cuaW5uZXJXaWR0aDtcbiAgICBjb25zdCBoID0gd2luZG93LmlubmVySGVpZ2h0O1xuICAgIHRoaXMuY2FtZXJhLmFzcGVjdCA9IHcgLyBoO1xuICAgIHRoaXMuY2FtZXJhLnVwZGF0ZVByb2plY3Rpb25NYXRyaXgoKTtcbiAgICB0aGlzLnJlbmRlcmVyLnNldFNpemUodywgaCk7XG4gICAgdGhpcy5jb21wb3Nlci5zZXRTaXplKHcsIGgpO1xuICB9XG5cbiAgcHJpdmF0ZSBjcmVhdGVDb250YWN0U2hhZG93KHNpemU6IG51bWJlcik6IFRIUkVFLk1lc2gge1xuICAgIGNvbnN0IGdlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KHNpemUsIHNpemUpO1xuICAgIGdlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gICAgY29uc3QgbWVzaCA9IG5ldyBUSFJFRS5NZXNoKGdlbywgdGhpcy5jb250YWN0U2hhZG93TWF0KTtcbiAgICBtZXNoLnBvc2l0aW9uLnkgPSAwLjAzO1xuICAgIHJldHVybiBtZXNoO1xuICB9XG5cbiAgcHJpdmF0ZSBjcmVhdGVDb250YWN0U2hhZG93QXQoeDogbnVtYmVyLCB6OiBudW1iZXIsIHNpemU6IG51bWJlcik6IFRIUkVFLk1lc2gge1xuICAgIGNvbnN0IG0gPSB0aGlzLmNyZWF0ZUNvbnRhY3RTaGFkb3coc2l6ZSk7XG4gICAgbS5wb3NpdGlvbi5zZXQoeCwgMC4wMywgeik7XG4gICAgcmV0dXJuIG07XG4gIH1cblxuICBwcml2YXRlIGVuYWJsZVNoYWRvd3Mocm9vdDogVEhSRUUuT2JqZWN0M0QpOiB2b2lkIHtcbiAgICByb290LnRyYXZlcnNlKChvYmopID0+IHtcbiAgICAgIGlmIChvYmogaW5zdGFuY2VvZiBUSFJFRS5NZXNoKSB7XG4gICAgICAgIG9iai5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICAgICAgb2JqLnJlY2VpdmVTaGFkb3cgPSB0cnVlO1xuICAgICAgfVxuICAgIH0pO1xuICB9XG59XG4iLCAiaW1wb3J0ICogYXMgVEhSRUUgZnJvbSAndGhyZWUnO1xuaW1wb3J0IHR5cGUgeyBFZmZlY3RDb21wb3NlciB9IGZyb20gJ3RocmVlL2FkZG9ucy9wb3N0cHJvY2Vzc2luZy9FZmZlY3RDb21wb3Nlci5qcyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgV2FybXVwT3B0aW9ucyB7XG4gIHJlbmRlcmVyOiBUSFJFRS5XZWJHTFJlbmRlcmVyO1xuICBzY2VuZTogVEhSRUUuU2NlbmU7XG4gIGNhbWVyYTogVEhSRUUuQ2FtZXJhO1xuICBjb21wb3Nlcj86IEVmZmVjdENvbXBvc2VyO1xuICBkZWZlcnJlZE9iamVjdHM/OiBUSFJFRS5PYmplY3QzRFtdO1xuICB0ZXh0dXJlcz86IFRIUkVFLlRleHR1cmVbXTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHdhcm11cFNoYWRlcnMoe1xuICByZW5kZXJlcixcbiAgc2NlbmUsXG4gIGNhbWVyYSxcbiAgY29tcG9zZXIsXG4gIGRlZmVycmVkT2JqZWN0cyA9IFtdLFxuICB0ZXh0dXJlcyA9IFtdLFxufTogV2FybXVwT3B0aW9ucyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBzYXZlZFN0YXRlOiBBcnJheTx7XG4gICAgb2JqOiBUSFJFRS5PYmplY3QzRDtcbiAgICB2aXNpYmxlOiBib29sZWFuO1xuICAgIGZydXN0dW1DdWxsZWQ6IGJvb2xlYW47XG4gIH0+ID0gW107XG5cbiAgY29uc3QgbGl2ZVZpc2libGVMaWdodHMgPSBuZXcgU2V0PFRIUkVFLkxpZ2h0PigpO1xuICBzY2VuZS50cmF2ZXJzZVZpc2libGUoKG9iaikgPT4ge1xuICAgIGlmIChvYmogaW5zdGFuY2VvZiBUSFJFRS5MaWdodCkgbGl2ZVZpc2libGVMaWdodHMuYWRkKG9iaik7XG4gIH0pO1xuXG4gIGNvbnN0IHN0YWdpbmdHcm91cCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBzdGFnaW5nR3JvdXAubmFtZSA9ICdfU2hhZGVyV2FybXVwU3RhZ2luZyc7XG4gIGZvciAoY29uc3Qgb2JqIG9mIGRlZmVycmVkT2JqZWN0cykge1xuICAgIGlmICghb2JqLnBhcmVudCkgc3RhZ2luZ0dyb3VwLmFkZChvYmopO1xuICB9XG4gIGlmIChzdGFnaW5nR3JvdXAuY2hpbGRyZW4ubGVuZ3RoID4gMCkgc2NlbmUuYWRkKHN0YWdpbmdHcm91cCk7XG5cbiAgY29uc3QgcHJldlRhcmdldCA9IHJlbmRlcmVyLmdldFJlbmRlclRhcmdldCgpO1xuICBjb25zdCB1c2VzT2Zmc2NyZWVuUGFzcyA9XG4gICAgY29tcG9zZXIgIT09IHVuZGVmaW5lZCAmJlxuICAgIGNvbXBvc2VyLnBhc3Nlcy5maWx0ZXIoKHBhc3MpID0+IHBhc3MuZW5hYmxlZCkubGVuZ3RoID4gMTtcblxuICB0cnkge1xuICAgIHNjZW5lLnRyYXZlcnNlKChvYmopID0+IHtcbiAgICAgIGlmIChvYmogaW5zdGFuY2VvZiBUSFJFRS5MaWdodCkge1xuICAgICAgICBpZiAob2JqLnZpc2libGUgJiYgIWxpdmVWaXNpYmxlTGlnaHRzLmhhcyhvYmopKSB7XG4gICAgICAgICAgc2F2ZWRTdGF0ZS5wdXNoKHtcbiAgICAgICAgICAgIG9iaixcbiAgICAgICAgICAgIHZpc2libGU6IG9iai52aXNpYmxlLFxuICAgICAgICAgICAgZnJ1c3R1bUN1bGxlZDogb2JqLmZydXN0dW1DdWxsZWQsXG4gICAgICAgICAgfSk7XG4gICAgICAgICAgb2JqLnZpc2libGUgPSBmYWxzZTtcbiAgICAgICAgfVxuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuQ2FtZXJhKSByZXR1cm47XG4gICAgICBpZiAoIW9iai52aXNpYmxlIHx8IG9iai5mcnVzdHVtQ3VsbGVkKSB7XG4gICAgICAgIHNhdmVkU3RhdGUucHVzaCh7XG4gICAgICAgICAgb2JqLFxuICAgICAgICAgIHZpc2libGU6IG9iai52aXNpYmxlLFxuICAgICAgICAgIGZydXN0dW1DdWxsZWQ6IG9iai5mcnVzdHVtQ3VsbGVkLFxuICAgICAgICB9KTtcbiAgICAgICAgb2JqLnZpc2libGUgPSB0cnVlO1xuICAgICAgICBvYmouZnJ1c3R1bUN1bGxlZCA9IGZhbHNlO1xuICAgICAgfVxuICAgIH0pO1xuXG4gICAgZm9yIChjb25zdCB0ZXggb2YgdGV4dHVyZXMpIHJlbmRlcmVyLmluaXRUZXh0dXJlKHRleCk7XG5cbiAgICBpZiAodXNlc09mZnNjcmVlblBhc3MgJiYgY29tcG9zZXIpIHtcbiAgICAgIHJlbmRlcmVyLnNldFJlbmRlclRhcmdldChjb21wb3Nlci5yZWFkQnVmZmVyKTtcbiAgICB9XG4gICAgYXdhaXQgcmVuZGVyZXIuY29tcGlsZUFzeW5jKHNjZW5lLCBjYW1lcmEpO1xuICAgIGlmICh1c2VzT2Zmc2NyZWVuUGFzcykgcmVuZGVyZXIuc2V0UmVuZGVyVGFyZ2V0KHByZXZUYXJnZXQpO1xuXG4gICAgaWYgKGNvbXBvc2VyKSBjb21wb3Nlci5yZW5kZXIoKTtcbiAgICBlbHNlIHJlbmRlcmVyLnJlbmRlcihzY2VuZSwgY2FtZXJhKTtcblxuICAgIGF3YWl0IG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiByZXF1ZXN0QW5pbWF0aW9uRnJhbWUoKCkgPT4gcmVzb2x2ZSgpKSk7XG4gIH0gZmluYWxseSB7XG4gICAgaWYgKHVzZXNPZmZzY3JlZW5QYXNzKSByZW5kZXJlci5zZXRSZW5kZXJUYXJnZXQocHJldlRhcmdldCk7XG4gICAgZm9yIChjb25zdCBlbnRyeSBvZiBzYXZlZFN0YXRlKSB7XG4gICAgICBlbnRyeS5vYmoudmlzaWJsZSA9IGVudHJ5LnZpc2libGU7XG4gICAgICBlbnRyeS5vYmouZnJ1c3R1bUN1bGxlZCA9IGVudHJ5LmZydXN0dW1DdWxsZWQ7XG4gICAgfVxuICAgIGlmIChzdGFnaW5nR3JvdXAucGFyZW50KSB7XG4gICAgICBmb3IgKGNvbnN0IGNoaWxkIG9mIFsuLi5zdGFnaW5nR3JvdXAuY2hpbGRyZW5dKSBzdGFnaW5nR3JvdXAucmVtb3ZlKGNoaWxkKTtcbiAgICAgIHNjZW5lLnJlbW92ZShzdGFnaW5nR3JvdXApO1xuICAgIH1cbiAgfVxufVxuIiwgImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB7IFNjaG9vbElkIH0gZnJvbSAnLi90eXBlcyc7XG5cbmludGVyZmFjZSBBdXJhUGFsZXR0ZSB7XG4gIGluZGV4OiBudW1iZXI7XG4gIHByaW1hcnk6IFRIUkVFLkNvbG9yO1xuICBzZWNvbmRhcnk6IFRIUkVFLkNvbG9yO1xuICBsaWdodDogVEhSRUUuQ29sb3I7XG59XG5cbmNvbnN0IEFVUkFfUEFMRVRURVM6IFJlY29yZDxTY2hvb2xJZCwgQXVyYVBhbGV0dGU+ID0ge1xuICBlbWJlcjoge1xuICAgIGluZGV4OiAwLFxuICAgIHByaW1hcnk6IG5ldyBUSFJFRS5Db2xvcignI2ZmNDgxNCcpLFxuICAgIHNlY29uZGFyeTogbmV3IFRIUkVFLkNvbG9yKCcjZmZiZTJlJyksXG4gICAgbGlnaHQ6IG5ldyBUSFJFRS5Db2xvcignI2ZmNmIyNCcpLFxuICB9LFxuICBmcm9zdDoge1xuICAgIGluZGV4OiAxLFxuICAgIHByaW1hcnk6IG5ldyBUSFJFRS5Db2xvcignIzAwYThmMycpLFxuICAgIHNlY29uZGFyeTogbmV3IFRIUkVFLkNvbG9yKCcjYTVmM2ZjJyksXG4gICAgbGlnaHQ6IG5ldyBUSFJFRS5Db2xvcignIzM4YmRmOCcpLFxuICB9LFxuICB0ZW1wZXN0OiB7XG4gICAgaW5kZXg6IDIsXG4gICAgcHJpbWFyeTogbmV3IFRIUkVFLkNvbG9yKCcjOTMzM2VhJyksXG4gICAgc2Vjb25kYXJ5OiBuZXcgVEhSRUUuQ29sb3IoJyMzOGJkZjgnKSxcbiAgICBsaWdodDogbmV3IFRIUkVFLkNvbG9yKCcjYTg1NWY3JyksXG4gIH0sXG4gIHZlcmRhbnQ6IHtcbiAgICBpbmRleDogMyxcbiAgICBwcmltYXJ5OiBuZXcgVEhSRUUuQ29sb3IoJyMxNmEzNGEnKSxcbiAgICBzZWNvbmRhcnk6IG5ldyBUSFJFRS5Db2xvcignI2EzZTYzNScpLFxuICAgIGxpZ2h0OiBuZXcgVEhSRUUuQ29sb3IoJyMyMmM1NWUnKSxcbiAgfSxcbiAgYXN0cmFsOiB7XG4gICAgaW5kZXg6IDQsXG4gICAgcHJpbWFyeTogbmV3IFRIUkVFLkNvbG9yKCcjZWFiMzA4JyksXG4gICAgc2Vjb25kYXJ5OiBuZXcgVEhSRUUuQ29sb3IoJyNhODU1ZjcnKSxcbiAgICBsaWdodDogbmV3IFRIUkVFLkNvbG9yKCcjZjRjYzZjJyksXG4gIH0sXG59O1xuXG5pbnRlcmZhY2UgQXVyYVBhcnRpY2xlIHtcbiAgYW5nbGU6IG51bWJlcjtcbiAgcmFkaXVzOiBudW1iZXI7XG4gIGhlaWdodDogbnVtYmVyO1xuICBzcGVlZDogbnVtYmVyO1xuICBvcmJpdFNwZWVkOiBudW1iZXI7XG4gIHBoYXNlOiBudW1iZXI7XG4gIGxpZmU6IG51bWJlcjtcbiAgbWF4TGlmZTogbnVtYmVyO1xuICBzaXplOiBudW1iZXI7XG4gIG1peDogbnVtYmVyO1xuICBzZWVkOiBudW1iZXI7XG59XG5cbmNvbnN0IFBBUlRJQ0xFX0NPVU5UID0gNTY7XG5cbmV4cG9ydCBjbGFzcyBFbGVtZW50YWxBdXJhU3lzdGVtIHtcbiAgcHVibGljIHJlYWRvbmx5IHJvb3QgPSBuZXcgVEhSRUUuR3JvdXAoKTtcblxuICBwcml2YXRlIGFjdGl2ZVNjaG9vbDogU2Nob29sSWQgPSAnZW1iZXInO1xuICBwcml2YXRlIHN1cmdlU2Nob29sOiBTY2hvb2xJZCA9ICdlbWJlcic7XG4gIHByaXZhdGUgY2FzdEJvb3N0ID0gMDtcbiAgcHJpdmF0ZSB0cmFuc2l0aW9uUHVsc2UgPSAwO1xuICBwcml2YXRlIHRpbWUgPSAwO1xuXG4gIC8vIFBlcm1hbmVudCBzb2Z0IHBvaW50IGxpZ2h0IChrZXB0IHZpc2libGU9dHJ1ZSBzbyBXZWJHTDIgYWN0aXZlIGxpZ2h0IGNvdW50IG5ldmVyIGNoYW5nZXMpXG4gIHByaXZhdGUgYXVyYUxpZ2h0OiBUSFJFRS5Qb2ludExpZ2h0O1xuXG4gIC8vIEdyb3VuZCBnbG93aW5nIGVsZW1lbnRhbCBzaWdpbCByaW5nXG4gIHByaXZhdGUgZ3JvdW5kU2lnaWw6IFRIUkVFLk1lc2g7XG4gIHByaXZhdGUgZ3JvdW5kTWF0OiBUSFJFRS5TaGFkZXJNYXRlcmlhbDtcblxuICAvLyBTd2lybGluZyB0cmFuc2x1Y2VudCBlbGVtZW50YWwgZW5lcmd5IHZlaWwgYXJvdW5kIHRvcnNvXG4gIHByaXZhdGUgdmVpbE1lc2g6IFRIUkVFLk1lc2g7XG4gIHByaXZhdGUgdmVpbE1hdDogVEhSRUUuU2hhZGVyTWF0ZXJpYWw7XG5cbiAgLy8gUHJlLWFsbG9jYXRlZCBHUFUgcG9pbnQgcGFydGljbGUgY2xvdWQgKHplcm8gcGVyLWZyYW1lIGFsbG9jYXRpb25zKVxuICBwcml2YXRlIHBvaW50czogVEhSRUUuUG9pbnRzO1xuICBwcml2YXRlIHBvaW50c0dlbzogVEhSRUUuQnVmZmVyR2VvbWV0cnk7XG4gIHByaXZhdGUgcG9pbnRzTWF0OiBUSFJFRS5TaGFkZXJNYXRlcmlhbDtcbiAgcHJpdmF0ZSBwb3NpdGlvbnM6IEZsb2F0MzJBcnJheTtcbiAgcHJpdmF0ZSBzaXplczogRmxvYXQzMkFycmF5O1xuICBwcml2YXRlIGFscGhhczogRmxvYXQzMkFycmF5O1xuICBwcml2YXRlIG1peGVzOiBGbG9hdDMyQXJyYXk7XG4gIHByaXZhdGUgcGFydGljbGVzOiBBdXJhUGFydGljbGVbXSA9IFtdO1xuXG4gIC8vIFJldXNhYmxlIHNjcmF0Y2ggY29sb3JzIHRvIGF2b2lkIEdDIHByZXNzdXJlXG4gIHByaXZhdGUgY3VyUHJpbWFyeSA9IG5ldyBUSFJFRS5Db2xvcignI2ZmNDgxNCcpO1xuICBwcml2YXRlIGN1clNlY29uZGFyeSA9IG5ldyBUSFJFRS5Db2xvcignI2ZmYmUyZScpO1xuICBwcml2YXRlIGN1ckxpZ2h0ID0gbmV3IFRIUkVFLkNvbG9yKCcjZmY2YjI0Jyk7XG4gIHByaXZhdGUgdGFyZ2V0UHJpbWFyeSA9IG5ldyBUSFJFRS5Db2xvcignI2ZmNDgxNCcpO1xuICBwcml2YXRlIHRhcmdldFNlY29uZGFyeSA9IG5ldyBUSFJFRS5Db2xvcignI2ZmYmUyZScpO1xuICBwcml2YXRlIHRhcmdldExpZ2h0ID0gbmV3IFRIUkVFLkNvbG9yKCcjZmY2YjI0Jyk7XG5cbiAgY29uc3RydWN0b3IoaW5pdGlhbFNjaG9vbDogU2Nob29sSWQgPSAnZW1iZXInKSB7XG4gICAgdGhpcy5yb290Lm5hbWUgPSAnV2l6YXJkRWxlbWVudGFsQXVyYSc7XG5cbiAgICAvLyAxLiBTb2Z0IGVsZW1lbnRhbCBQb2ludExpZ2h0IGlsbHVtaW5hdGluZyB0aGUgd2l6YXJkJ3Mgcm9iZXMgJiBuZWFyYnkgZ3JvdW5kXG4gICAgdGhpcy5hdXJhTGlnaHQgPSBuZXcgVEhSRUUuUG9pbnRMaWdodCgweGZmNmIyNCwgMS41LCA2LjgsIDIpO1xuICAgIHRoaXMuYXVyYUxpZ2h0LnBvc2l0aW9uLnNldCgwLCAxLjE1LCAwKTtcbiAgICB0aGlzLmF1cmFMaWdodC5jYXN0U2hhZG93ID0gZmFsc2U7XG4gICAgdGhpcy5yb290LmFkZCh0aGlzLmF1cmFMaWdodCk7XG5cbiAgICAvLyAyLiBHcm91bmQgZ2xvd2luZyBhcmNhbmUgc2lnaWwgcmluZyAoY3VzdG9tIHNoYWRlciB0YWlsb3JlZCBwZXIgc2Nob29sKVxuICAgIGNvbnN0IGdyb3VuZEdlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDIuODUsIDIuODUpO1xuICAgIGdyb3VuZEdlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG4gICAgdGhpcy5ncm91bmRNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICAgIGJsZW5kaW5nOiBUSFJFRS5Ob3JtYWxCbGVuZGluZyxcbiAgICAgIHBvbHlnb25PZmZzZXQ6IHRydWUsXG4gICAgICBwb2x5Z29uT2Zmc2V0RmFjdG9yOiAtMixcbiAgICAgIHVuaWZvcm1zOiB7XG4gICAgICAgIHVUaW1lOiB7IHZhbHVlOiAwIH0sXG4gICAgICAgIHVQcmltYXJ5OiB7IHZhbHVlOiB0aGlzLmN1clByaW1hcnkuY2xvbmUoKSB9LFxuICAgICAgICB1U2Vjb25kYXJ5OiB7IHZhbHVlOiB0aGlzLmN1clNlY29uZGFyeS5jbG9uZSgpIH0sXG4gICAgICAgIHVTY2hvb2w6IHsgdmFsdWU6IDAgfSxcbiAgICAgICAgdUludGVuc2l0eTogeyB2YWx1ZTogMS4wIH0sXG4gICAgICAgIHVDYXN0Qm9vc3Q6IHsgdmFsdWU6IDAuMCB9LFxuICAgICAgfSxcbiAgICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgICB2YXJ5aW5nIHZlYzIgdlV2O1xuICAgICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgICAgdlV2ID0gdXY7XG4gICAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogbW9kZWxWaWV3TWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgfVxuICAgICAgYCxcbiAgICAgIGZyYWdtZW50U2hhZGVyOiBgXG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdVRpbWU7XG4gICAgICAgIHVuaWZvcm0gdmVjMyB1UHJpbWFyeTtcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVTZWNvbmRhcnk7XG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdVNjaG9vbDtcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1SW50ZW5zaXR5O1xuICAgICAgICB1bmlmb3JtIGZsb2F0IHVDYXN0Qm9vc3Q7XG4gICAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG5cbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIHZlYzIgcCA9ICh2VXYgLSAwLjUpICogMi4wO1xuICAgICAgICAgIGZsb2F0IHIgPSBsZW5ndGgocCk7XG4gICAgICAgICAgaWYgKHIgPiAxLjApIGRpc2NhcmQ7XG5cbiAgICAgICAgICBmbG9hdCBhbmcgPSBhdGFuKHAueSwgcC54KTtcbiAgICAgICAgICBmbG9hdCBwdWxzZSA9IDAuODggKyAwLjEyICogc2luKHVUaW1lICogMy4yKTtcbiAgICAgICAgICBmbG9hdCBib29zdCA9IDEuMCArIHVDYXN0Qm9vc3QgKiAwLjk7XG5cbiAgICAgICAgICAvLyBCYXNlIHNvZnQgaW5uZXIgZmxvb3IgZ2xvd1xuICAgICAgICAgIGZsb2F0IHNvZnREaXNjID0gZXhwKC1yICogciAqIDMuNikgKiAwLjMyO1xuICAgICAgICAgIGZsb2F0IHJpbmdQYXR0ZXJuID0gMC4wO1xuICAgICAgICAgIGZsb2F0IGFjY2VudE1peCA9IDAuMjU7XG5cbiAgICAgICAgICBpZiAodVNjaG9vbCA8IDAuNSkge1xuICAgICAgICAgICAgLy8gMDogRU1CRVIgXHUyMDE0IEZsaWNrZXJpbmcgZmxhbWUgY29yb25hICYgcmlzaW5nIGhlYXQgdG9uZ3Vlc1xuICAgICAgICAgICAgZmxvYXQgd2F2ZSA9IDAuMDQ1ICogc2luKGFuZyAqIDcuMCAtIHVUaW1lICogNS4yKSArIDAuMDI4ICogY29zKGFuZyAqIDExLjAgKyB1VGltZSAqIDYuOCk7XG4gICAgICAgICAgICBmbG9hdCBtYWluUmluZyA9IGV4cCgtcG93KChyIC0gKDAuNjQgKyB3YXZlKSkgKiAxMy4wLCAyLjApKTtcbiAgICAgICAgICAgIGZsb2F0IGlubmVyUmluZyA9IGV4cCgtcG93KChyIC0gKDAuNDIgLSB3YXZlICogMC42KSkgKiAxNi4wLCAyLjApKSAqIDAuNjtcbiAgICAgICAgICAgIGZsb2F0IHRvbmd1ZXMgPSBzbW9vdGhzdGVwKDAuMzUsIDAuOTUsIHNpbihhbmcgKiA2LjAgKyB1VGltZSAqIDMuNCkgKiAwLjUgKyAwLjUpICogc21vb3Roc3RlcCgwLjk1LCAwLjQ1LCByKSAqIDAuMzg7XG4gICAgICAgICAgICByaW5nUGF0dGVybiA9IG1haW5SaW5nICsgaW5uZXJSaW5nICsgdG9uZ3VlcztcbiAgICAgICAgICAgIGFjY2VudE1peCA9IGNsYW1wKG1haW5SaW5nICogMC42NSArIDAuMTUsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9IGVsc2UgaWYgKHVTY2hvb2wgPCAxLjUpIHtcbiAgICAgICAgICAgIC8vIDE6IEZST1NUIFx1MjAxNCA2LXBvaW50ZWQgaGV4YWdvbmFsIHNub3dmbGFrZSBjcnlzdGFsIHJpbmdcbiAgICAgICAgICAgIGZsb2F0IHJvdCA9IGFuZyArIHVUaW1lICogMC40NTtcbiAgICAgICAgICAgIGZsb2F0IGhleCA9IGFicyhjb3Mocm90ICogMy4wKSk7XG4gICAgICAgICAgICBmbG9hdCBjcnlzdGFsUiA9IDAuNjIgKyAwLjA5ICogcG93KGhleCwgMi41KTtcbiAgICAgICAgICAgIGZsb2F0IG1haW5SaW5nID0gZXhwKC1wb3coKHIgLSBjcnlzdGFsUikgKiAxOC4wLCAyLjApKTtcbiAgICAgICAgICAgIGZsb2F0IGlubmVySGV4ID0gZXhwKC1wb3coKHIgLSAoMC4zOCArIDAuMDQgKiBoZXgpKSAqIDIwLjAsIDIuMCkpICogMC42NTtcbiAgICAgICAgICAgIGZsb2F0IHNwb2tlcyA9IHBvdyhhYnMoY29zKHJvdCAqIDMuMCkpLCAxOC4wKSAqIHNtb290aHN0ZXAoMC4xOCwgMC4zNiwgcikgKiBzbW9vdGhzdGVwKDAuNzgsIDAuNTgsIHIpICogMC44NTtcbiAgICAgICAgICAgIHJpbmdQYXR0ZXJuID0gbWFpblJpbmcgKyBpbm5lckhleCArIHNwb2tlcztcbiAgICAgICAgICAgIGFjY2VudE1peCA9IGNsYW1wKHNwb2tlcyArIG1haW5SaW5nICogMC40NSwgMC4wLCAxLjApO1xuICAgICAgICAgIH0gZWxzZSBpZiAodVNjaG9vbCA8IDIuNSkge1xuICAgICAgICAgICAgLy8gMjogVEVNUEVTVCBcdTIwMTQgSmFnZ2VkIGhpZ2gtZnJlcXVlbmN5IGNyYWNrbGluZyBzdG9ybSBhcmNzXG4gICAgICAgICAgICBmbG9hdCBqaXR0ZXIgPSBzaW4oYW5nICogMTQuMCArIGZsb29yKHVUaW1lICogMTYuMCkgKiAxLjcpICogMC4wNTUgKyBjb3MoYW5nICogMjMuMCAtIHVUaW1lICogMTQuMCkgKiAwLjAzO1xuICAgICAgICAgICAgZmxvYXQgbWFpblJpbmcgPSBleHAoLXBvdygociAtICgwLjY0ICsgaml0dGVyKSkgKiAxOC4wLCAyLjApKTtcbiAgICAgICAgICAgIGZsb2F0IGFyYzIgPSBleHAoLXBvdygociAtICgwLjQ4IC0gaml0dGVyICogMS4xNSkpICogMjIuMCwgMi4wKSkgKiAoMC40NSArIDAuNTUgKiBzdGVwKDAuMTUsIHNpbih1VGltZSAqIDIyLjAgKyBhbmcgKiAzLjApKSk7XG4gICAgICAgICAgICBmbG9hdCBmbGFzaCA9IDAuODIgKyAwLjI1ICogc2luKHVUaW1lICogMjQuMCk7XG4gICAgICAgICAgICByaW5nUGF0dGVybiA9IChtYWluUmluZyArIGFyYzIpICogZmxhc2g7XG4gICAgICAgICAgICBhY2NlbnRNaXggPSBjbGFtcChhcmMyICogMC45ICsgMC4xNSwgMC4wLCAxLjApO1xuICAgICAgICAgIH0gZWxzZSBpZiAodVNjaG9vbCA8IDMuNSkge1xuICAgICAgICAgICAgLy8gMzogVkVSREFOVCBcdTIwMTQgRmxvd2luZyA1LXBldGFsIGJvdGFuaWNhbCBzd2lybCAmIGVtZXJhbGQgZGV3IGhhbG9cbiAgICAgICAgICAgIGZsb2F0IHJvdCA9IGFuZyAtIHVUaW1lICogMC42NTtcbiAgICAgICAgICAgIGZsb2F0IHBldGFsID0gMC4wOCAqIHNpbihyb3QgKiA1LjApO1xuICAgICAgICAgICAgZmxvYXQgbWFpblJpbmcgPSBleHAoLXBvdygociAtICgwLjYyICsgcGV0YWwpKSAqIDE0LjAsIDIuMCkpO1xuICAgICAgICAgICAgZmxvYXQgdmluZSA9IGV4cCgtcG93KChyIC0gKDAuNDQgLSBwZXRhbCAqIDAuNykpICogMTYuMCwgMi4wKSkgKiAwLjY4O1xuICAgICAgICAgICAgZmxvYXQgZGV3ID0gcG93KDAuNSArIDAuNSAqIHNpbihyb3QgKiA1LjAgKyAxLjU3KSwgOC4wKSAqIGV4cCgtcG93KChyIC0gMC43MikgKiAxNC4wLCAyLjApKSAqIDAuODU7XG4gICAgICAgICAgICByaW5nUGF0dGVybiA9IG1haW5SaW5nICsgdmluZSArIGRldztcbiAgICAgICAgICAgIGFjY2VudE1peCA9IGNsYW1wKGRldyArIHZpbmUgKiAwLjQsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgLy8gNDogQVNUUkFMIFx1MjAxNCBDb3VudGVyLXJvdGF0aW5nIGNlbGVzdGlhbCBjb21wYXNzICYgOC1wb2ludGVkIHN0YXJsaWdodCByYXlzXG4gICAgICAgICAgICBmbG9hdCByb3RBID0gYW5nICsgdVRpbWUgKiAwLjc7XG4gICAgICAgICAgICBmbG9hdCByb3RCID0gYW5nIC0gdVRpbWUgKiAwLjk1O1xuICAgICAgICAgICAgZmxvYXQgb3V0ZXJSaW5nID0gZXhwKC1wb3coKHIgLSAwLjY4KSAqIDE5LjAsIDIuMCkpO1xuICAgICAgICAgICAgZmxvYXQgaW5uZXJSaW5nID0gZXhwKC1wb3coKHIgLSAwLjQ2KSAqIDIwLjAsIDIuMCkpICogMC43NTtcbiAgICAgICAgICAgIGZsb2F0IHN0YXJSYXlzID0gcG93KGFicyhjb3Mocm90QSAqIDQuMCkpLCAxNC4wKSAqIHNtb290aHN0ZXAoMC4xNSwgMC40MiwgcikgKiBzbW9vdGhzdGVwKDAuODQsIDAuNTYsIHIpICogMC45O1xuICAgICAgICAgICAgZmxvYXQgcnVuZXMgPSBzbW9vdGhzdGVwKDAuMywgMC44LCBzaW4ocm90QiAqIDEyLjApKSAqIGV4cCgtcG93KChyIC0gMC41NykgKiAxNi4wLCAyLjApKSAqIDAuNztcbiAgICAgICAgICAgIHJpbmdQYXR0ZXJuID0gb3V0ZXJSaW5nICsgaW5uZXJSaW5nICsgc3RhclJheXMgKyBydW5lcztcbiAgICAgICAgICAgIGFjY2VudE1peCA9IGNsYW1wKHJ1bmVzICogMC44NSArIG91dGVyUmluZyAqIDAuMjUsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9XG5cbiAgICAgICAgICAvLyBFeHBhbmRpbmcgc2hvY2t3YXZlIHJpbmcgZHVyaW5nIHNwZWxsIGNhc3QgYm9vc3RcbiAgICAgICAgICBmbG9hdCBjYXN0V2F2ZSA9IHVDYXN0Qm9vc3QgKiBleHAoLXBvdygociAtICgxLjAgLSB1Q2FzdEJvb3N0ICogMC44NSkpICogMTIuMCwgMi4wKSkgKiAwLjk1O1xuXG4gICAgICAgICAgZmxvYXQgZWRnZUZhZGUgPSBzbW9vdGhzdGVwKDEuMCwgMC43OCwgcik7XG4gICAgICAgICAgZmxvYXQgYWxwaGEgPSAoc29mdERpc2MgKyByaW5nUGF0dGVybiAqIDAuNzggKyBjYXN0V2F2ZSkgKiBlZGdlRmFkZSAqIHB1bHNlICogYm9vc3QgKiB1SW50ZW5zaXR5ICogMC44MjtcbiAgICAgICAgICB2ZWMzIGNvbCA9IG1peCh1UHJpbWFyeSwgdVNlY29uZGFyeSwgYWNjZW50TWl4KSAqICgxLjI4ICsgdUNhc3RCb29zdCAqIDAuNTUpO1xuXG4gICAgICAgICAgZ2xfRnJhZ0NvbG9yID0gdmVjNChjb2wsIGNsYW1wKGFscGhhLCAwLjAsIDAuOTUpKTtcbiAgICAgICAgfVxuICAgICAgYCxcbiAgICB9KTtcbiAgICB0aGlzLmdyb3VuZFNpZ2lsID0gbmV3IFRIUkVFLk1lc2goZ3JvdW5kR2VvLCB0aGlzLmdyb3VuZE1hdCk7XG4gICAgdGhpcy5ncm91bmRTaWdpbC5wb3NpdGlvbi55ID0gMC4wNjU7XG4gICAgdGhpcy5ncm91bmRTaWdpbC5yZW5kZXJPcmRlciA9IDI7XG4gICAgdGhpcy5ncm91bmRTaWdpbC5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG4gICAgdGhpcy5yb290LmFkZCh0aGlzLmdyb3VuZFNpZ2lsKTtcblxuICAgIC8vIDMuIFN3aXJsaW5nIHRyYW5zbHVjZW50IGVsZW1lbnRhbCBlbmVyZ3kgdmVpbCBhcm91bmQgdGhlIHdpemFyZCdzIHRvcnNvXG4gICAgY29uc3QgdmVpbEdlbyA9IG5ldyBUSFJFRS5DeWxpbmRlckdlb21ldHJ5KDAuODQsIDEuMDYsIDEuNzUsIDI4LCAxLCB0cnVlKTtcbiAgICB0aGlzLnZlaWxNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICAgIHNpZGU6IFRIUkVFLkRvdWJsZVNpZGUsXG4gICAgICBibGVuZGluZzogVEhSRUUuTm9ybWFsQmxlbmRpbmcsXG4gICAgICB1bmlmb3Jtczoge1xuICAgICAgICB1VGltZTogeyB2YWx1ZTogMCB9LFxuICAgICAgICB1UHJpbWFyeTogeyB2YWx1ZTogdGhpcy5jdXJQcmltYXJ5LmNsb25lKCkgfSxcbiAgICAgICAgdVNlY29uZGFyeTogeyB2YWx1ZTogdGhpcy5jdXJTZWNvbmRhcnkuY2xvbmUoKSB9LFxuICAgICAgICB1U2Nob29sOiB7IHZhbHVlOiAwIH0sXG4gICAgICAgIHVJbnRlbnNpdHk6IHsgdmFsdWU6IDEuMCB9LFxuICAgICAgICB1Q2FzdEJvb3N0OiB7IHZhbHVlOiAwLjAgfSxcbiAgICAgIH0sXG4gICAgICB2ZXJ0ZXhTaGFkZXI6IGBcbiAgICAgICAgdmFyeWluZyB2ZWMyIHZVdjtcbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIHZVdiA9IHV2O1xuICAgICAgICAgIGdsX1Bvc2l0aW9uID0gcHJvamVjdGlvbk1hdHJpeCAqIG1vZGVsVmlld01hdHJpeCAqIHZlYzQocG9zaXRpb24sIDEuMCk7XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgICBmcmFnbWVudFNoYWRlcjogYFxuICAgICAgICB1bmlmb3JtIGZsb2F0IHVUaW1lO1xuICAgICAgICB1bmlmb3JtIHZlYzMgdVByaW1hcnk7XG4gICAgICAgIHVuaWZvcm0gdmVjMyB1U2Vjb25kYXJ5O1xuICAgICAgICB1bmlmb3JtIGZsb2F0IHVTY2hvb2w7XG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdUludGVuc2l0eTtcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1Q2FzdEJvb3N0O1xuICAgICAgICB2YXJ5aW5nIHZlYzIgdlV2O1xuXG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICBmbG9hdCB5ID0gdlV2Lnk7XG4gICAgICAgICAgZmxvYXQgYW5nID0gdlV2LnggKiA2LjI4MzE4NTM7XG4gICAgICAgICAgZmxvYXQgdmVydGljYWxGYWRlID0gc21vb3Roc3RlcCgwLjAsIDAuMjIsIHkpICogc21vb3Roc3RlcCgxLjAsIDAuMzUsIHkpO1xuXG4gICAgICAgICAgZmxvYXQgcmliYm9uID0gMC4wO1xuICAgICAgICAgIGlmICh1U2Nob29sIDwgMC41KSB7XG4gICAgICAgICAgICAvLyBFbWJlcjogcmlzaW5nIGZsaWNrZXJpbmcgZmxhbWUgYmFuZHNcbiAgICAgICAgICAgIGZsb2F0IHMxID0gc2luKGFuZyAqIDMuMCAtIHkgKiA1LjAgLSB1VGltZSAqIDQuNSk7XG4gICAgICAgICAgICBmbG9hdCBzMiA9IHNpbihhbmcgKiA1LjAgKyB5ICogNC4wIC0gdVRpbWUgKiA2LjIpO1xuICAgICAgICAgICAgcmliYm9uID0gc21vb3Roc3RlcCgwLjIsIDAuOTUsIChzMSAqIDAuNiArIHMyICogMC40KSAqIDAuNSArIDAuNSk7XG4gICAgICAgICAgfSBlbHNlIGlmICh1U2Nob29sIDwgMS41KSB7XG4gICAgICAgICAgICAvLyBGcm9zdDogc2xvdyBkZXNjZW5kaW5nIGljeSBtaXN0IGN1cnRhaW5zXG4gICAgICAgICAgICBmbG9hdCBzMSA9IHNpbihhbmcgKiA0LjAgKyB5ICogNC41ICsgdVRpbWUgKiAxLjgpO1xuICAgICAgICAgICAgZmxvYXQgczIgPSBjb3MoYW5nICogNi4wIC0geSAqIDMuMCArIHVUaW1lICogMS4yKTtcbiAgICAgICAgICAgIHJpYmJvbiA9IHNtb290aHN0ZXAoMC4yNSwgMC45MiwgKHMxICogMC41NSArIHMyICogMC40NSkgKiAwLjUgKyAwLjUpO1xuICAgICAgICAgIH0gZWxzZSBpZiAodVNjaG9vbCA8IDIuNSkge1xuICAgICAgICAgICAgLy8gVGVtcGVzdDogc2hhcnAgY3JhY2tsaW5nIGRpYWdvbmFsIGxpZ2h0bmluZyBiYW5kc1xuICAgICAgICAgICAgZmxvYXQgczEgPSBhYnMoc2luKGFuZyAqIDQuMCAtIHkgKiA4LjAgKyB1VGltZSAqIDkuNSkpO1xuICAgICAgICAgICAgZmxvYXQgYm9sdCA9IHBvdygxLjAgLSBzMSwgNS4wKTtcbiAgICAgICAgICAgIGZsb2F0IHN0cm9iZSA9IDAuNjUgKyAwLjM1ICogc2luKHVUaW1lICogMjAuMCArIGFuZyAqIDIuMCk7XG4gICAgICAgICAgICByaWJib24gPSBib2x0ICogc3Ryb2JlICogMS4zNTtcbiAgICAgICAgICB9IGVsc2UgaWYgKHVTY2hvb2wgPCAzLjUpIHtcbiAgICAgICAgICAgIC8vIFZlcmRhbnQ6IGdyYWNlZnVsIGludGVydHdpbmluZyB1cHdhcmQgdmluZXMvd2lzcHNcbiAgICAgICAgICAgIGZsb2F0IHMxID0gc2luKGFuZyAqIDIuMCAtIHkgKiA2LjAgLSB1VGltZSAqIDIuNCk7XG4gICAgICAgICAgICBmbG9hdCBzMiA9IHNpbihhbmcgKiAzLjAgKyB5ICogNS4wIC0gdVRpbWUgKiAxLjkpO1xuICAgICAgICAgICAgcmliYm9uID0gc21vb3Roc3RlcCgwLjMsIDAuOTUsIChzMSAqIDAuNTUgKyBzMiAqIDAuNDUpICogMC41ICsgMC41KTtcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgLy8gQXN0cmFsOiBkdWFsIGNvdW50ZXItc3BpcmFsaW5nIHN0YXJsaWdodCByaWJib25zXG4gICAgICAgICAgICBmbG9hdCBzMSA9IHBvdygwLjUgKyAwLjUgKiBzaW4oYW5nICogMi4wIC0geSAqIDcuMCAtIHVUaW1lICogMi44KSwgMy4wKTtcbiAgICAgICAgICAgIGZsb2F0IHMyID0gcG93KDAuNSArIDAuNSAqIHNpbihhbmcgKiAzLjAgKyB5ICogNi4wICsgdVRpbWUgKiAyLjIpLCAzLjApO1xuICAgICAgICAgICAgcmliYm9uID0gKHMxICsgczIpICogMC43MjtcbiAgICAgICAgICB9XG5cbiAgICAgICAgICBmbG9hdCBiYXNlT3AgPSAwLjE2ICsgdUNhc3RCb29zdCAqIDAuMzg7XG4gICAgICAgICAgZmxvYXQgYWxwaGEgPSByaWJib24gKiB2ZXJ0aWNhbEZhZGUgKiBiYXNlT3AgKiB1SW50ZW5zaXR5O1xuICAgICAgICAgIHZlYzMgY29sID0gbWl4KHVQcmltYXJ5LCB1U2Vjb25kYXJ5LCBjbGFtcCh5ICogMC43ICsgdUNhc3RCb29zdCAqIDAuMjUsIDAuMCwgMS4wKSkgKiAoMS4yMiArIHVDYXN0Qm9vc3QgKiAwLjY1KTtcbiAgICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCwgY2xhbXAoYWxwaGEsIDAuMCwgMC43NSkpO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgIH0pO1xuICAgIHRoaXMudmVpbE1lc2ggPSBuZXcgVEhSRUUuTWVzaCh2ZWlsR2VvLCB0aGlzLnZlaWxNYXQpO1xuICAgIHRoaXMudmVpbE1lc2gucG9zaXRpb24ueSA9IDAuOTI7XG4gICAgdGhpcy52ZWlsTWVzaC5yZW5kZXJPcmRlciA9IDM7XG4gICAgdGhpcy52ZWlsTWVzaC5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG4gICAgdGhpcy5yb290LmFkZCh0aGlzLnZlaWxNZXNoKTtcblxuICAgIC8vIDQuIFByZS1hbGxvY2F0ZWQgR1BVIFBhcnRpY2xlIENsb3VkICg1NiBlbGVtZW50YWwgbW90ZXMpXG4gICAgdGhpcy5wb3NpdGlvbnMgPSBuZXcgRmxvYXQzMkFycmF5KFBBUlRJQ0xFX0NPVU5UICogMyk7XG4gICAgdGhpcy5zaXplcyA9IG5ldyBGbG9hdDMyQXJyYXkoUEFSVElDTEVfQ09VTlQpO1xuICAgIHRoaXMuYWxwaGFzID0gbmV3IEZsb2F0MzJBcnJheShQQVJUSUNMRV9DT1VOVCk7XG4gICAgdGhpcy5taXhlcyA9IG5ldyBGbG9hdDMyQXJyYXkoUEFSVElDTEVfQ09VTlQpO1xuXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBQQVJUSUNMRV9DT1VOVDsgaSsrKSB7XG4gICAgICB0aGlzLnBhcnRpY2xlcy5wdXNoKHRoaXMuY3JlYXRlSW5pdGlhbFBhcnRpY2xlKGkpKTtcbiAgICB9XG5cbiAgICB0aGlzLnBvaW50c0dlbyA9IG5ldyBUSFJFRS5CdWZmZXJHZW9tZXRyeSgpO1xuICAgIHRoaXMucG9pbnRzR2VvLnNldEF0dHJpYnV0ZSgncG9zaXRpb24nLCBuZXcgVEhSRUUuQnVmZmVyQXR0cmlidXRlKHRoaXMucG9zaXRpb25zLCAzKSk7XG4gICAgdGhpcy5wb2ludHNHZW8uc2V0QXR0cmlidXRlKCdhU2l6ZScsIG5ldyBUSFJFRS5CdWZmZXJBdHRyaWJ1dGUodGhpcy5zaXplcywgMSkpO1xuICAgIHRoaXMucG9pbnRzR2VvLnNldEF0dHJpYnV0ZSgnYUFscGhhJywgbmV3IFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZSh0aGlzLmFscGhhcywgMSkpO1xuICAgIHRoaXMucG9pbnRzR2VvLnNldEF0dHJpYnV0ZSgnYU1peCcsIG5ldyBUSFJFRS5CdWZmZXJBdHRyaWJ1dGUodGhpcy5taXhlcywgMSkpO1xuXG4gICAgdGhpcy5wb2ludHNNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICAgIGJsZW5kaW5nOiBUSFJFRS5Ob3JtYWxCbGVuZGluZyxcbiAgICAgIHVuaWZvcm1zOiB7XG4gICAgICAgIHVQcmltYXJ5OiB7IHZhbHVlOiB0aGlzLmN1clByaW1hcnkuY2xvbmUoKSB9LFxuICAgICAgICB1U2Vjb25kYXJ5OiB7IHZhbHVlOiB0aGlzLmN1clNlY29uZGFyeS5jbG9uZSgpIH0sXG4gICAgICAgIHVTY2hvb2w6IHsgdmFsdWU6IDAgfSxcbiAgICAgICAgdVBpeGVsUmF0aW86IHsgdmFsdWU6IE1hdGgubWluKHdpbmRvdy5kZXZpY2VQaXhlbFJhdGlvIHx8IDEsIDEuNSkgfSxcbiAgICAgIH0sXG4gICAgICB2ZXJ0ZXhTaGFkZXI6IGBcbiAgICAgICAgYXR0cmlidXRlIGZsb2F0IGFTaXplO1xuICAgICAgICBhdHRyaWJ1dGUgZmxvYXQgYUFscGhhO1xuICAgICAgICBhdHRyaWJ1dGUgZmxvYXQgYU1peDtcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1UGl4ZWxSYXRpbztcbiAgICAgICAgdmFyeWluZyBmbG9hdCB2QWxwaGE7XG4gICAgICAgIHZhcnlpbmcgZmxvYXQgdk1peDtcbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIHZBbHBoYSA9IGFBbHBoYTtcbiAgICAgICAgICB2TWl4ID0gYU1peDtcbiAgICAgICAgICB2ZWM0IG12UG9zID0gbW9kZWxWaWV3TWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgICBnbF9Qb2ludFNpemUgPSBjbGFtcChhU2l6ZSAqIHVQaXhlbFJhdGlvICogKDE5NS4wIC8gbWF4KC1tdlBvcy56LCAxLjIpKSwgMy4wLCA0NC4wKTtcbiAgICAgICAgICBnbF9Qb3NpdGlvbiA9IHByb2plY3Rpb25NYXRyaXggKiBtdlBvcztcbiAgICAgICAgfVxuICAgICAgYCxcbiAgICAgIGZyYWdtZW50U2hhZGVyOiBgXG4gICAgICAgIHVuaWZvcm0gdmVjMyB1UHJpbWFyeTtcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVTZWNvbmRhcnk7XG4gICAgICAgIHVuaWZvcm0gZmxvYXQgdVNjaG9vbDtcbiAgICAgICAgdmFyeWluZyBmbG9hdCB2QWxwaGE7XG4gICAgICAgIHZhcnlpbmcgZmxvYXQgdk1peDtcblxuICAgICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgICAgdmVjMiBwID0gKGdsX1BvaW50Q29vcmQgLSAwLjUpICogMi4wO1xuICAgICAgICAgIGZsb2F0IGQgPSBsZW5ndGgocCk7XG4gICAgICAgICAgaWYgKGQgPiAxLjApIGRpc2NhcmQ7XG5cbiAgICAgICAgICBmbG9hdCBzaGFwZSA9IDAuMDtcbiAgICAgICAgICBpZiAodVNjaG9vbCA+IDAuNSAmJiB1U2Nob29sIDwgMS41KSB7XG4gICAgICAgICAgICAvLyBGcm9zdDogY3Jpc3AgZGlhbW9uZC9zbm93Zmxha2UgZ2xpbnRcbiAgICAgICAgICAgIGZsb2F0IGRpYW1vbmQgPSBhYnMocC54KSArIGFicyhwLnkpO1xuICAgICAgICAgICAgZmxvYXQgY29yZSA9IHNtb290aHN0ZXAoMC43NSwgMC4wLCBkaWFtb25kKTtcbiAgICAgICAgICAgIGZsb2F0IGhhbG8gPSBleHAoLWQgKiBkICogNC4wKSAqIDAuNztcbiAgICAgICAgICAgIHNoYXBlID0gbWF4KGNvcmUsIGhhbG8pO1xuICAgICAgICAgIH0gZWxzZSBpZiAodVNjaG9vbCA+IDEuNSAmJiB1U2Nob29sIDwgMi41KSB7XG4gICAgICAgICAgICAvLyBUZW1wZXN0OiBzaGFycCBlbGVjdHJpYyBzcGFyayBjcm9zcyArIGhvdCBjb3JlXG4gICAgICAgICAgICBmbG9hdCBjcm9zc0dsb3cgPSBleHAoLWFicyhwLngpICogNy41KSAqIGV4cCgtYWJzKHAueSkgKiAyLjIpICsgZXhwKC1hYnMocC55KSAqIDcuNSkgKiBleHAoLWFicyhwLngpICogMi4yKTtcbiAgICAgICAgICAgIHNoYXBlID0gY2xhbXAoZXhwKC1kICogZCAqIDUuOCkgKyBjcm9zc0dsb3cgKiAwLjUsIDAuMCwgMS4wKTtcbiAgICAgICAgICB9IGVsc2UgaWYgKHVTY2hvb2wgPiAzLjUpIHtcbiAgICAgICAgICAgIC8vIEFzdHJhbDogNC1wb2ludCB0d2lua2xpbmcgc3RhciBtb3RlXG4gICAgICAgICAgICBmbG9hdCBzdGFyID0gZXhwKC1hYnMocC54KSAqIDYuNSkgKiBleHAoLWFicyhwLnkpICogMS45KSArIGV4cCgtYWJzKHAueSkgKiA2LjUpICogZXhwKC1hYnMocC54KSAqIDEuOSk7XG4gICAgICAgICAgICBzaGFwZSA9IGNsYW1wKGV4cCgtZCAqIGQgKiA1LjApICsgc3RhciAqIDAuNiwgMC4wLCAxLjApO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICAvLyBFbWJlciAmIFZlcmRhbnQ6IGx1bWlub3VzIHNvZnQgb3JiIHdpdGggYnJpZ2h0IGNlbnRlclxuICAgICAgICAgICAgc2hhcGUgPSBleHAoLWQgKiBkICogMy42KTtcbiAgICAgICAgICB9XG5cbiAgICAgICAgICB2ZWMzIGNvbCA9IG1peCh1UHJpbWFyeSwgdVNlY29uZGFyeSwgdk1peCk7XG4gICAgICAgICAgY29sID0gbWl4KGNvbCwgdmVjMygxLjApLCBzbW9vdGhzdGVwKDAuMzYsIDAuMCwgZCkgKiAwLjMyKTtcbiAgICAgICAgICBmbG9hdCBhbHBoYSA9IHNoYXBlICogdkFscGhhO1xuICAgICAgICAgIGlmIChhbHBoYSA8IDAuMDEpIGRpc2NhcmQ7XG4gICAgICAgICAgZ2xfRnJhZ0NvbG9yID0gdmVjNChjb2wgKiAxLjQyLCBhbHBoYSk7XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgfSk7XG5cbiAgICB0aGlzLnBvaW50cyA9IG5ldyBUSFJFRS5Qb2ludHModGhpcy5wb2ludHNHZW8sIHRoaXMucG9pbnRzTWF0KTtcbiAgICB0aGlzLnBvaW50cy5yZW5kZXJPcmRlciA9IDQ7XG4gICAgdGhpcy5wb2ludHMuZnJ1c3R1bUN1bGxlZCA9IGZhbHNlO1xuICAgIHRoaXMucm9vdC5hZGQodGhpcy5wb2ludHMpO1xuXG4gICAgdGhpcy5zZXRTY2hvb2woaW5pdGlhbFNjaG9vbCwgZmFsc2UpO1xuICAgIHRoaXMudXBkYXRlKDAuMDE2LCAndGl0bGUnLCAwLCAwKTtcbiAgfVxuXG4gIHByaXZhdGUgY3JlYXRlSW5pdGlhbFBhcnRpY2xlKGluZGV4OiBudW1iZXIpOiBBdXJhUGFydGljbGUge1xuICAgIGNvbnN0IGZyYWMgPSBpbmRleCAvIFBBUlRJQ0xFX0NPVU5UO1xuICAgIGNvbnN0IG1heExpZmUgPSAxLjIgKyBNYXRoLnJhbmRvbSgpICogMS40O1xuICAgIHJldHVybiB7XG4gICAgICBhbmdsZTogZnJhYyAqIE1hdGguUEkgKiAyICsgTWF0aC5yYW5kb20oKSAqIDAuNSxcbiAgICAgIHJhZGl1czogMC40NSArIE1hdGgucmFuZG9tKCkgKiAwLjcyLFxuICAgICAgaGVpZ2h0OiBNYXRoLnJhbmRvbSgpICogMi4yLFxuICAgICAgc3BlZWQ6IDAuNzUgKyBNYXRoLnJhbmRvbSgpICogMC45LFxuICAgICAgb3JiaXRTcGVlZDogKDAuNyArIE1hdGgucmFuZG9tKCkgKiAxLjEpICogKGluZGV4ICUgMiA9PT0gMCA/IDEgOiAtMSksXG4gICAgICBwaGFzZTogTWF0aC5yYW5kb20oKSAqIE1hdGguUEkgKiAyLFxuICAgICAgbGlmZTogTWF0aC5yYW5kb20oKSAqIG1heExpZmUsXG4gICAgICBtYXhMaWZlLFxuICAgICAgc2l6ZTogMC42NSArIE1hdGgucmFuZG9tKCkgKiAwLjY1LFxuICAgICAgbWl4OiBNYXRoLnJhbmRvbSgpLFxuICAgICAgc2VlZDogTWF0aC5yYW5kb20oKSAqIDEwMCxcbiAgICB9O1xuICB9XG5cbiAgcHJpdmF0ZSByZXNwYXduUGFydGljbGUocDogQXVyYVBhcnRpY2xlKTogdm9pZCB7XG4gICAgcC5saWZlID0gMDtcbiAgICBwLm1heExpZmUgPSAxLjEgKyBNYXRoLnJhbmRvbSgpICogMS4zNTtcbiAgICBwLmFuZ2xlID0gTWF0aC5yYW5kb20oKSAqIE1hdGguUEkgKiAyO1xuICAgIHAucGhhc2UgPSBNYXRoLnJhbmRvbSgpICogTWF0aC5QSSAqIDI7XG4gICAgcC5taXggPSBNYXRoLnJhbmRvbSgpO1xuICAgIHAuc2l6ZSA9IDAuNiArIE1hdGgucmFuZG9tKCkgKiAwLjc7XG5cbiAgICBpZiAodGhpcy5hY3RpdmVTY2hvb2wgPT09ICdlbWJlcicpIHtcbiAgICAgIHAucmFkaXVzID0gMC4zNSArIE1hdGgucmFuZG9tKCkgKiAwLjY4O1xuICAgICAgcC5oZWlnaHQgPSAwLjA4ICsgTWF0aC5yYW5kb20oKSAqIDAuMzU7XG4gICAgICBwLnNwZWVkID0gMS4xNSArIE1hdGgucmFuZG9tKCkgKiAxLjA1O1xuICAgICAgcC5vcmJpdFNwZWVkID0gKDAuNDUgKyBNYXRoLnJhbmRvbSgpICogMC44KSAqIChNYXRoLnJhbmRvbSgpIDwgMC41ID8gMSA6IC0xKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuYWN0aXZlU2Nob29sID09PSAnZnJvc3QnKSB7XG4gICAgICBwLnJhZGl1cyA9IDAuNDggKyBNYXRoLnJhbmRvbSgpICogMC44NTtcbiAgICAgIHAuaGVpZ2h0ID0gMS42NSArIE1hdGgucmFuZG9tKCkgKiAwLjk1O1xuICAgICAgcC5zcGVlZCA9IDAuNDIgKyBNYXRoLnJhbmRvbSgpICogMC40NTtcbiAgICAgIHAub3JiaXRTcGVlZCA9IDAuNTUgKyBNYXRoLnJhbmRvbSgpICogMC41NTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuYWN0aXZlU2Nob29sID09PSAndGVtcGVzdCcpIHtcbiAgICAgIHAucmFkaXVzID0gMC40MiArIE1hdGgucmFuZG9tKCkgKiAwLjc4O1xuICAgICAgcC5oZWlnaHQgPSAwLjM1ICsgTWF0aC5yYW5kb20oKSAqIDEuNzU7XG4gICAgICBwLnNwZWVkID0gMS40ICsgTWF0aC5yYW5kb20oKSAqIDEuNTtcbiAgICAgIHAub3JiaXRTcGVlZCA9ICgyLjIgKyBNYXRoLnJhbmRvbSgpICogMi40KSAqIChNYXRoLnJhbmRvbSgpIDwgMC41ID8gMSA6IC0xKTtcbiAgICAgIHAubWF4TGlmZSA9IDAuNTUgKyBNYXRoLnJhbmRvbSgpICogMC42NTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuYWN0aXZlU2Nob29sID09PSAndmVyZGFudCcpIHtcbiAgICAgIHAucmFkaXVzID0gMC40OCArIE1hdGgucmFuZG9tKCkgKiAwLjcyO1xuICAgICAgcC5oZWlnaHQgPSAwLjE1ICsgTWF0aC5yYW5kb20oKSAqIDAuNTU7XG4gICAgICBwLnNwZWVkID0gMC42MiArIE1hdGgucmFuZG9tKCkgKiAwLjU1O1xuICAgICAgcC5vcmJpdFNwZWVkID0gMC45NSArIE1hdGgucmFuZG9tKCkgKiAwLjg1O1xuICAgIH0gZWxzZSB7XG4gICAgICAvLyBBc3RyYWw6IGR1YWwgY2VsZXN0aWFsIHJpbmdzXG4gICAgICBwLnJhZGl1cyA9IDAuNjUgKyBNYXRoLnJhbmRvbSgpICogMC41NTtcbiAgICAgIHAuaGVpZ2h0ID0gMC44NSArIE1hdGgucmFuZG9tKCkgKiAwLjg1O1xuICAgICAgcC5zcGVlZCA9IDAuNSArIE1hdGgucmFuZG9tKCkgKiAwLjU7XG4gICAgICBwLm9yYml0U3BlZWQgPSAoMS4xICsgTWF0aC5yYW5kb20oKSAqIDAuOSkgKiAoTWF0aC5yYW5kb20oKSA8IDAuNSA/IDEgOiAtMSk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHNldFNjaG9vbChzY2hvb2w6IFNjaG9vbElkLCB0cmlnZ2VyUHVsc2UgPSBmYWxzZSk6IHZvaWQge1xuICAgIGNvbnN0IGNoYW5nZWQgPSB0aGlzLmFjdGl2ZVNjaG9vbCAhPT0gc2Nob29sO1xuICAgIHRoaXMuYWN0aXZlU2Nob29sID0gc2Nob29sO1xuICAgIHRoaXMuc3VyZ2VTY2hvb2wgPSBzY2hvb2w7XG4gICAgY29uc3QgcGFsID0gQVVSQV9QQUxFVFRFU1tzY2hvb2xdO1xuICAgIHRoaXMudGFyZ2V0UHJpbWFyeS5jb3B5KHBhbC5wcmltYXJ5KTtcbiAgICB0aGlzLnRhcmdldFNlY29uZGFyeS5jb3B5KHBhbC5zZWNvbmRhcnkpO1xuICAgIHRoaXMudGFyZ2V0TGlnaHQuY29weShwYWwubGlnaHQpO1xuXG4gICAgaWYgKCF0cmlnZ2VyUHVsc2UpIHtcbiAgICAgIHRoaXMuY3VyUHJpbWFyeS5jb3B5KHBhbC5wcmltYXJ5KTtcbiAgICAgIHRoaXMuY3VyU2Vjb25kYXJ5LmNvcHkocGFsLnNlY29uZGFyeSk7XG4gICAgICB0aGlzLmN1ckxpZ2h0LmNvcHkocGFsLmxpZ2h0KTtcbiAgICB9IGVsc2UgaWYgKGNoYW5nZWQgfHwgdHJpZ2dlclB1bHNlKSB7XG4gICAgICB0aGlzLnRyYW5zaXRpb25QdWxzZSA9IDAuNjU7XG4gICAgICAvLyBTY2F0dGVyIHBhcnRpY2xlcyBpbW1lZGlhdGVseSBpbnRvIHRoZSBuZXcgc2Nob29sJ3Mgc2lnbmF0dXJlIGxheW91dFxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCB0aGlzLnBhcnRpY2xlcy5sZW5ndGg7IGkrKykge1xuICAgICAgICB0aGlzLnJlc3Bhd25QYXJ0aWNsZSh0aGlzLnBhcnRpY2xlc1tpXSk7XG4gICAgICAgIHRoaXMucGFydGljbGVzW2ldLmxpZmUgPSBNYXRoLnJhbmRvbSgpICogdGhpcy5wYXJ0aWNsZXNbaV0ubWF4TGlmZSAqIDAuNzU7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHRyaWdnZXJDYXN0U3VyZ2UoY2FzdFNjaG9vbDogU2Nob29sSWQsIGludGVuc2l0eSA9IDEuMCk6IHZvaWQge1xuICAgIHRoaXMuc3VyZ2VTY2hvb2wgPSBjYXN0U2Nob29sO1xuICAgIHRoaXMuY2FzdEJvb3N0ID0gTWF0aC5tYXgodGhpcy5jYXN0Qm9vc3QsIE1hdGgubWluKDEuMjUsIGludGVuc2l0eSkpO1xuICB9XG5cbiAgcHVibGljIGdldFNjaG9vbCgpOiBTY2hvb2xJZCB7XG4gICAgcmV0dXJuIHRoaXMuYWN0aXZlU2Nob29sO1xuICB9XG5cbiAgcHVibGljIHVwZGF0ZShcbiAgICBkdDogbnVtYmVyLFxuICAgIG1vZGU6ICd0aXRsZScgfCAncGxheWluZycgfCAnYmF0dGxlJyB8ICdnYW1lb3ZlcicsXG4gICAgcmlkZXJIZWlnaHRPZmZzZXQgPSAwLFxuICAgIG1vdmVTcGVlZCA9IDBcbiAgKTogdm9pZCB7XG4gICAgdGhpcy50aW1lICs9IGR0O1xuXG4gICAgaWYgKHRoaXMuY2FzdEJvb3N0ID4gMCkge1xuICAgICAgdGhpcy5jYXN0Qm9vc3QgPSBNYXRoLm1heCgwLCB0aGlzLmNhc3RCb29zdCAtIGR0ICogMS4xNSk7XG4gICAgfVxuICAgIGlmICh0aGlzLnRyYW5zaXRpb25QdWxzZSA+IDApIHtcbiAgICAgIHRoaXMudHJhbnNpdGlvblB1bHNlID0gTWF0aC5tYXgoMCwgdGhpcy50cmFuc2l0aW9uUHVsc2UgLSBkdCAqIDEuNDUpO1xuICAgIH1cblxuICAgIGNvbnN0IHRvdGFsQm9vc3QgPSBNYXRoLm1pbigxLjM1LCB0aGlzLmNhc3RCb29zdCArIHRoaXMudHJhbnNpdGlvblB1bHNlKTtcbiAgICBjb25zdCBhY3RpdmVQYWwgPSBBVVJBX1BBTEVUVEVTW3RoaXMuYWN0aXZlU2Nob29sXTtcbiAgICBjb25zdCBzdXJnZVBhbCA9IEFVUkFfUEFMRVRURVNbdGhpcy5zdXJnZVNjaG9vbF07XG5cbiAgICAvLyBCbGVuZCBzbW9vdGhseSB0b3dhcmQgYWN0aXZlIHNjaG9vbCwgb3IgZmxhc2ggY2FzdCBzcGVsbCdzIHNjaG9vbCBkdXJpbmcgY2FzdCBzdXJnZVxuICAgIGNvbnN0IHN1cmdlTWl4ID0gdGhpcy5jYXN0Qm9vc3QgPiAwLjA1ID8gTWF0aC5taW4oMSwgdGhpcy5jYXN0Qm9vc3QgKiAxLjEpIDogMDtcbiAgICB0aGlzLnRhcmdldFByaW1hcnkuY29weShhY3RpdmVQYWwucHJpbWFyeSkubGVycChzdXJnZVBhbC5wcmltYXJ5LCBzdXJnZU1peCk7XG4gICAgdGhpcy50YXJnZXRTZWNvbmRhcnkuY29weShhY3RpdmVQYWwuc2Vjb25kYXJ5KS5sZXJwKHN1cmdlUGFsLnNlY29uZGFyeSwgc3VyZ2VNaXgpO1xuICAgIHRoaXMudGFyZ2V0TGlnaHQuY29weShhY3RpdmVQYWwubGlnaHQpLmxlcnAoc3VyZ2VQYWwubGlnaHQsIHN1cmdlTWl4KTtcblxuICAgIGNvbnN0IGNvbG9yTGVycCA9IE1hdGgubWluKDEsIGR0ICogMTApO1xuICAgIHRoaXMuY3VyUHJpbWFyeS5sZXJwKHRoaXMudGFyZ2V0UHJpbWFyeSwgY29sb3JMZXJwKTtcbiAgICB0aGlzLmN1clNlY29uZGFyeS5sZXJwKHRoaXMudGFyZ2V0U2Vjb25kYXJ5LCBjb2xvckxlcnApO1xuICAgIHRoaXMuY3VyTGlnaHQubGVycCh0aGlzLnRhcmdldExpZ2h0LCBjb2xvckxlcnApO1xuXG4gICAgY29uc3QgbW9kZU11bHQgPSBtb2RlID09PSAnYmF0dGxlJyA/IDEuMiA6IG1vZGUgPT09ICd0aXRsZScgPyAxLjE0IDogMS4wO1xuICAgIGNvbnN0IHNjaG9vbElkeCA9IHN1cmdlTWl4ID4gMC40NSA/IHN1cmdlUGFsLmluZGV4IDogYWN0aXZlUGFsLmluZGV4O1xuXG4gICAgLy8gVXBkYXRlIFBvaW50TGlnaHRcbiAgICBjb25zdCBmbGlja2VyID1cbiAgICAgIHRoaXMuYWN0aXZlU2Nob29sID09PSAndGVtcGVzdCdcbiAgICAgICAgPyAwLjg1ICsgMC4zNSAqIE1hdGguc2luKHRoaXMudGltZSAqIDI0KVxuICAgICAgICA6IHRoaXMuYWN0aXZlU2Nob29sID09PSAnZW1iZXInXG4gICAgICAgICAgPyAwLjkyICsgMC4xNiAqIE1hdGguc2luKHRoaXMudGltZSAqIDkuNSlcbiAgICAgICAgICA6IDAuOTUgKyAwLjEgKiBNYXRoLnNpbih0aGlzLnRpbWUgKiAzLjIpO1xuICAgIHRoaXMuYXVyYUxpZ2h0LmNvbG9yLmNvcHkodGhpcy5jdXJMaWdodCk7XG4gICAgdGhpcy5hdXJhTGlnaHQuaW50ZW5zaXR5ID0gKDEuNDUgKiBtb2RlTXVsdCArIHRvdGFsQm9vc3QgKiAyLjUpICogZmxpY2tlcjtcbiAgICB0aGlzLmF1cmFMaWdodC5wb3NpdGlvbi55ID0gMS4xNSArIHJpZGVySGVpZ2h0T2Zmc2V0O1xuXG4gICAgLy8gVXBkYXRlIEdyb3VuZCBTaWdpbCAoc3RheXMgZ3JvdW5kZWQgb24geT0wLjA2NSlcbiAgICB0aGlzLmdyb3VuZFNpZ2lsLnBvc2l0aW9uLnkgPSAwLjA2NTtcbiAgICBjb25zdCByaW5nU2NhbGUgPSAxLjAgKyB0b3RhbEJvb3N0ICogMC4yNCArIChyaWRlckhlaWdodE9mZnNldCA+IDAuMSA/IDAuMTYgOiAwKTtcbiAgICB0aGlzLmdyb3VuZFNpZ2lsLnNjYWxlLnNldFNjYWxhcihyaW5nU2NhbGUpO1xuICAgIHRoaXMuZ3JvdW5kTWF0LnVuaWZvcm1zLnVUaW1lLnZhbHVlID0gdGhpcy50aW1lO1xuICAgIHRoaXMuZ3JvdW5kTWF0LnVuaWZvcm1zLnVQcmltYXJ5LnZhbHVlLmNvcHkodGhpcy5jdXJQcmltYXJ5KTtcbiAgICB0aGlzLmdyb3VuZE1hdC51bmlmb3Jtcy51U2Vjb25kYXJ5LnZhbHVlLmNvcHkodGhpcy5jdXJTZWNvbmRhcnkpO1xuICAgIHRoaXMuZ3JvdW5kTWF0LnVuaWZvcm1zLnVTY2hvb2wudmFsdWUgPSBzY2hvb2xJZHg7XG4gICAgdGhpcy5ncm91bmRNYXQudW5pZm9ybXMudUludGVuc2l0eS52YWx1ZSA9IG1vZGVNdWx0O1xuICAgIHRoaXMuZ3JvdW5kTWF0LnVuaWZvcm1zLnVDYXN0Qm9vc3QudmFsdWUgPSB0b3RhbEJvb3N0O1xuXG4gICAgLy8gVXBkYXRlIEVuZXJneSBWZWlsIChmb2xsb3dzIHdpemFyZCB0b3JzbyBoZWlnaHQpXG4gICAgdGhpcy52ZWlsTWVzaC5wb3NpdGlvbi55ID0gMC45MiArIHJpZGVySGVpZ2h0T2Zmc2V0O1xuICAgIGNvbnN0IHZlaWxTY2FsZSA9IDEuMCArIHRvdGFsQm9vc3QgKiAwLjE4O1xuICAgIHRoaXMudmVpbE1lc2guc2NhbGUuc2V0KHZlaWxTY2FsZSwgMS4wICsgdG90YWxCb29zdCAqIDAuMTIsIHZlaWxTY2FsZSk7XG4gICAgdGhpcy52ZWlsTWF0LnVuaWZvcm1zLnVUaW1lLnZhbHVlID0gdGhpcy50aW1lO1xuICAgIHRoaXMudmVpbE1hdC51bmlmb3Jtcy51UHJpbWFyeS52YWx1ZS5jb3B5KHRoaXMuY3VyUHJpbWFyeSk7XG4gICAgdGhpcy52ZWlsTWF0LnVuaWZvcm1zLnVTZWNvbmRhcnkudmFsdWUuY29weSh0aGlzLmN1clNlY29uZGFyeSk7XG4gICAgdGhpcy52ZWlsTWF0LnVuaWZvcm1zLnVTY2hvb2wudmFsdWUgPSBzY2hvb2xJZHg7XG4gICAgdGhpcy52ZWlsTWF0LnVuaWZvcm1zLnVJbnRlbnNpdHkudmFsdWUgPSBtb2RlTXVsdDtcbiAgICB0aGlzLnZlaWxNYXQudW5pZm9ybXMudUNhc3RCb29zdC52YWx1ZSA9IHRvdGFsQm9vc3Q7XG5cbiAgICAvLyBVcGRhdGUgRWxlbWVudGFsIFBhcnRpY2xlc1xuICAgIHRoaXMucG9pbnRzTWF0LnVuaWZvcm1zLnVQcmltYXJ5LnZhbHVlLmNvcHkodGhpcy5jdXJQcmltYXJ5KTtcbiAgICB0aGlzLnBvaW50c01hdC51bmlmb3Jtcy51U2Vjb25kYXJ5LnZhbHVlLmNvcHkodGhpcy5jdXJTZWNvbmRhcnkpO1xuICAgIHRoaXMucG9pbnRzTWF0LnVuaWZvcm1zLnVTY2hvb2wudmFsdWUgPSBzY2hvb2xJZHg7XG5cbiAgICBjb25zdCBzcGVlZEJvb3N0ID0gMS4wICsgdG90YWxCb29zdCAqIDEuNjUgKyBNYXRoLm1pbigwLjQ1LCBtb3ZlU3BlZWQgKiAwLjA0KTtcbiAgICBjb25zdCB2aXN1YWxTY2hvb2wgPSBzdXJnZU1peCA+IDAuNDUgPyB0aGlzLnN1cmdlU2Nob29sIDogdGhpcy5hY3RpdmVTY2hvb2w7XG5cbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IFBBUlRJQ0xFX0NPVU5UOyBpKyspIHtcbiAgICAgIGNvbnN0IHAgPSB0aGlzLnBhcnRpY2xlc1tpXTtcbiAgICAgIHAubGlmZSArPSBkdCAqICgxLjAgKyB0b3RhbEJvb3N0ICogMC42KTtcbiAgICAgIGlmIChwLmxpZmUgPj0gcC5tYXhMaWZlKSB7XG4gICAgICAgIHRoaXMucmVzcGF3blBhcnRpY2xlKHApO1xuICAgICAgfVxuXG4gICAgICBjb25zdCB0Tm9ybSA9IHAubGlmZSAvIHAubWF4TGlmZTtcbiAgICAgIGNvbnN0IGVudiA9IE1hdGguc2luKHROb3JtICogTWF0aC5QSSk7IC8vIFNtb290aCBmYWRlLWluIGFuZCBmYWRlLW91dFxuICAgICAgbGV0IHggPSAwO1xuICAgICAgbGV0IHkgPSAwO1xuICAgICAgbGV0IHogPSAwO1xuICAgICAgbGV0IGFscGhhID0gZW52ICogKDAuNzIgKyB0b3RhbEJvb3N0ICogMC4yOCk7XG4gICAgICBsZXQgc2l6ZSA9IHAuc2l6ZSAqICgwLjggKyB0b3RhbEJvb3N0ICogMC40NSk7XG4gICAgICBsZXQgbWl4VmFsID0gcC5taXg7XG5cbiAgICAgIGlmICh2aXN1YWxTY2hvb2wgPT09ICdlbWJlcicpIHtcbiAgICAgICAgLy8gV2FybSByaXNpbmcgZW1iZXJzIHdpdGggYnVveWFudCB0aGVybWFsIGZsaWNrZXJcbiAgICAgICAgcC5oZWlnaHQgKz0gcC5zcGVlZCAqIHNwZWVkQm9vc3QgKiBkdDtcbiAgICAgICAgcC5hbmdsZSArPSBwLm9yYml0U3BlZWQgKiBkdDtcbiAgICAgICAgY29uc3QgciA9IHAucmFkaXVzICogKDEuMCAtIHROb3JtICogMC4yMikgKyBNYXRoLnNpbih0aGlzLnRpbWUgKiA3LjUgKyBwLnBoYXNlKSAqIDAuMDk7XG4gICAgICAgIHggPSBNYXRoLmNvcyhwLmFuZ2xlKSAqIHI7XG4gICAgICAgIHogPSBNYXRoLnNpbihwLmFuZ2xlKSAqIHI7XG4gICAgICAgIHkgPSBwLmhlaWdodCArIHJpZGVySGVpZ2h0T2Zmc2V0O1xuICAgICAgICBzaXplICo9IDEuMTUgLSB0Tm9ybSAqIDAuNTU7XG4gICAgICAgIG1peFZhbCA9IE1hdGgubWF4KDAsIDEuMCAtIHROb3JtICogMS4xNSk7IC8vIEJyaWdodCBnb2xkLXdoaXRlIGF0IGJhc2UgLT4gZGVlcCBvcmFuZ2UgaGlnaGVyIHVwXG4gICAgICB9IGVsc2UgaWYgKHZpc3VhbFNjaG9vbCA9PT0gJ2Zyb3N0Jykge1xuICAgICAgICAvLyBDb29sIGRyaWZ0aW5nIGZyb3N0IG1vdGVzICYgaWN5IGNyeXN0YWxzIGdlbnRseSBzd2lybGluZyBkb3dud2FyZFxuICAgICAgICBwLmhlaWdodCAtPSBwLnNwZWVkICogKDAuNzUgKyB0b3RhbEJvb3N0ICogMC42KSAqIGR0O1xuICAgICAgICBwLmFuZ2xlICs9IHAub3JiaXRTcGVlZCAqIGR0O1xuICAgICAgICBjb25zdCBkcmlmdCA9IE1hdGguc2luKHRoaXMudGltZSAqIDIuMiArIHAucGhhc2UpICogMC4xNjtcbiAgICAgICAgY29uc3QgciA9IHAucmFkaXVzICsgZHJpZnQ7XG4gICAgICAgIHggPSBNYXRoLmNvcyhwLmFuZ2xlKSAqIHI7XG4gICAgICAgIHogPSBNYXRoLnNpbihwLmFuZ2xlKSAqIHI7XG4gICAgICAgIHkgPSBNYXRoLm1heCgwLjA4LCBwLmhlaWdodCkgKyByaWRlckhlaWdodE9mZnNldDtcbiAgICAgICAgY29uc3QgdHdpbmtsZSA9IDAuNjUgKyAwLjM1ICogTWF0aC5zaW4odGhpcy50aW1lICogNi41ICsgcC5zZWVkKTtcbiAgICAgICAgYWxwaGEgKj0gdHdpbmtsZTtcbiAgICAgICAgbWl4VmFsID0gMC4zNSArIDAuNjUgKiB0d2lua2xlO1xuICAgICAgfSBlbHNlIGlmICh2aXN1YWxTY2hvb2wgPT09ICd0ZW1wZXN0Jykge1xuICAgICAgICAvLyBDcmFja2xpbmcgZWxlY3RyaWMgc3BhcmtzIHdpdGggZmFzdCBlcnJhdGljIG9yYml0YWwgemlwcyAmIG1pY3JvLWp1bXBzXG4gICAgICAgIHAuYW5nbGUgKz0gcC5vcmJpdFNwZWVkICogc3BlZWRCb29zdCAqIGR0O1xuICAgICAgICBjb25zdCBzbmFwID0gTWF0aC5mbG9vcih0aGlzLnRpbWUgKiAxOCArIHAuc2VlZCk7XG4gICAgICAgIGNvbnN0IGppdHRlclggPSBNYXRoLnNpbihzbmFwICogMTIuOTg5OCkgKiAwLjE2O1xuICAgICAgICBjb25zdCBqaXR0ZXJZID0gTWF0aC5jb3Moc25hcCAqIDc4LjIzMykgKiAwLjE2O1xuICAgICAgICBjb25zdCBqaXR0ZXJaID0gTWF0aC5zaW4oc25hcCAqIDM5LjQyNSkgKiAwLjE2O1xuICAgICAgICBjb25zdCByID0gcC5yYWRpdXMgKiAoMC45ICsgdG90YWxCb29zdCAqIDAuMjgpO1xuICAgICAgICB4ID0gTWF0aC5jb3MocC5hbmdsZSkgKiByICsgaml0dGVyWDtcbiAgICAgICAgeiA9IE1hdGguc2luKHAuYW5nbGUpICogciArIGppdHRlclo7XG4gICAgICAgIHkgPSBwLmhlaWdodCArIE1hdGguc2luKHRoaXMudGltZSAqIDkgKyBwLnBoYXNlKSAqIDAuMiArIGppdHRlclkgKyByaWRlckhlaWdodE9mZnNldDtcbiAgICAgICAgY29uc3Qgc3Ryb2JlID0gTWF0aC5zaW4odGhpcy50aW1lICogMjggKyBwLnNlZWQpID4gLTAuMjUgPyAxLjAgOiAwLjIyO1xuICAgICAgICBhbHBoYSAqPSBzdHJvYmU7XG4gICAgICAgIHNpemUgKj0gMC44NSArIDAuNDUgKiBzdHJvYmU7XG4gICAgICAgIG1peFZhbCA9IHN0cm9iZSA+IDAuNSA/IDAuODUgOiAwLjE1O1xuICAgICAgfSBlbHNlIGlmICh2aXN1YWxTY2hvb2wgPT09ICd2ZXJkYW50Jykge1xuICAgICAgICAvLyBWZXJkYW50IGZsb2F0aW5nIHdpc3BzIGRyaWZ0aW5nIGluIGdyYWNlZnVsIGhlbGljYWwvZmlndXJlLTggb3JiaXRzXG4gICAgICAgIHAuaGVpZ2h0ICs9IHAuc3BlZWQgKiBzcGVlZEJvb3N0ICogMC42OCAqIGR0O1xuICAgICAgICBwLmFuZ2xlICs9IHAub3JiaXRTcGVlZCAqIGR0O1xuICAgICAgICBjb25zdCBzd2F5ID0gTWF0aC5zaW4odGhpcy50aW1lICogMy4xICsgcC5waGFzZSkgKiAwLjIyO1xuICAgICAgICBjb25zdCByID0gcC5yYWRpdXMgKyBzd2F5O1xuICAgICAgICB4ID0gTWF0aC5jb3MocC5hbmdsZSkgKiByO1xuICAgICAgICB6ID0gTWF0aC5zaW4ocC5hbmdsZSkgKiByO1xuICAgICAgICB5ID0gcC5oZWlnaHQgKyBNYXRoLmNvcyh0aGlzLnRpbWUgKiAyLjUgKyBwLnBoYXNlKSAqIDAuMTQgKyByaWRlckhlaWdodE9mZnNldDtcbiAgICAgICAgY29uc3QgcHVsc2UgPSAwLjcyICsgMC4yOCAqIE1hdGguc2luKHRoaXMudGltZSAqIDQuNSArIHAuc2VlZCk7XG4gICAgICAgIGFscGhhICo9IHB1bHNlO1xuICAgICAgICBzaXplICo9IDAuOSArIDAuMyAqIHB1bHNlO1xuICAgICAgICBtaXhWYWwgPSAwLjI1ICsgMC43NSAqICgwLjUgKyAwLjUgKiBNYXRoLnNpbih0aGlzLnRpbWUgKiAzLjIgKyBwLnBoYXNlKSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICAvLyBBc3RyYWw6IGR1YWwgY291bnRlci1vcmJpdGluZyB0aWx0ZWQgY29uc3RlbGxhdGlvbiByaW5ncyBvZiBzdGFybGlnaHQgbW90ZXNcbiAgICAgICAgcC5hbmdsZSArPSBwLm9yYml0U3BlZWQgKiBzcGVlZEJvb3N0ICogZHQ7XG4gICAgICAgIGNvbnN0IHRpbHQgPSBpICUgMiA9PT0gMCA/IDAuNDggOiAtMC40ODtcbiAgICAgICAgY29uc3QgciA9IHAucmFkaXVzICogKDEuMCArIHRvdGFsQm9vc3QgKiAwLjIyKTtcbiAgICAgICAgY29uc3QgY3ggPSBNYXRoLmNvcyhwLmFuZ2xlKSAqIHI7XG4gICAgICAgIGNvbnN0IGN6ID0gTWF0aC5zaW4ocC5hbmdsZSkgKiByO1xuICAgICAgICB4ID0gY3g7XG4gICAgICAgIHogPSBjejtcbiAgICAgICAgeSA9IHAuaGVpZ2h0ICsgY3ggKiB0aWx0ICsgTWF0aC5zaW4odGhpcy50aW1lICogMi4wICsgcC5waGFzZSkgKiAwLjEyICsgcmlkZXJIZWlnaHRPZmZzZXQ7XG4gICAgICAgIGNvbnN0IHR3aW5rbGUgPSAwLjU1ICsgMC40NSAqIE1hdGguc2luKHRoaXMudGltZSAqIDguMCArIHAuc2VlZCk7XG4gICAgICAgIGFscGhhICo9IHR3aW5rbGU7XG4gICAgICAgIHNpemUgKj0gMC44NSArIDAuNSAqIHR3aW5rbGU7XG4gICAgICAgIG1peFZhbCA9IGkgJSAzID09PSAwID8gMC44NSA6IDAuMjtcbiAgICAgIH1cblxuICAgICAgY29uc3QgaWR4MyA9IGkgKiAzO1xuICAgICAgdGhpcy5wb3NpdGlvbnNbaWR4M10gPSB4O1xuICAgICAgdGhpcy5wb3NpdGlvbnNbaWR4MyArIDFdID0geTtcbiAgICAgIHRoaXMucG9zaXRpb25zW2lkeDMgKyAyXSA9IHo7XG4gICAgICB0aGlzLnNpemVzW2ldID0gc2l6ZTtcbiAgICAgIHRoaXMuYWxwaGFzW2ldID0gTWF0aC5taW4oMSwgYWxwaGEgKiBtb2RlTXVsdCk7XG4gICAgICB0aGlzLm1peGVzW2ldID0gbWl4VmFsO1xuICAgIH1cblxuICAgICh0aGlzLnBvaW50c0dlby5hdHRyaWJ1dGVzLnBvc2l0aW9uIGFzIFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZSkubmVlZHNVcGRhdGUgPSB0cnVlO1xuICAgICh0aGlzLnBvaW50c0dlby5hdHRyaWJ1dGVzLmFTaXplIGFzIFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZSkubmVlZHNVcGRhdGUgPSB0cnVlO1xuICAgICh0aGlzLnBvaW50c0dlby5hdHRyaWJ1dGVzLmFBbHBoYSBhcyBUSFJFRS5CdWZmZXJBdHRyaWJ1dGUpLm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgICAodGhpcy5wb2ludHNHZW8uYXR0cmlidXRlcy5hTWl4IGFzIFRIUkVFLkJ1ZmZlckF0dHJpYnV0ZSkubmVlZHNVcGRhdGUgPSB0cnVlO1xuICB9XG5cbiAgcHVibGljIGRpc3Bvc2UoKTogdm9pZCB7XG4gICAgdGhpcy5ncm91bmRTaWdpbC5nZW9tZXRyeS5kaXNwb3NlKCk7XG4gICAgdGhpcy5ncm91bmRNYXQuZGlzcG9zZSgpO1xuICAgIHRoaXMudmVpbE1lc2guZ2VvbWV0cnkuZGlzcG9zZSgpO1xuICAgIHRoaXMudmVpbE1hdC5kaXNwb3NlKCk7XG4gICAgdGhpcy5wb2ludHNHZW8uZGlzcG9zZSgpO1xuICAgIHRoaXMucG9pbnRzTWF0LmRpc3Bvc2UoKTtcbiAgfVxufVxuIiwgImltcG9ydCB7XG4gIEJhdHRsZUNvbWJhdGFudCxcbiAgQmF0dGxlU3RhdGUsXG4gIFBsYXllclByb2dyZXNzaW9uLFxuICBTY2hvb2xJZCxcbiAgU3BlbGxDYXJkRGVmLFxuICBXaXphcmRDdXN0b21pemF0aW9uLFxufSBmcm9tICcuL3R5cGVzJztcbmltcG9ydCB7XG4gIENBUkRfTUFQLFxuICBjb21wdXRlUGxheWVyU3RhdHMsXG4gIGNvbXB1dGVXb3JsZENvbXBsZXRpb24sXG4gIEVORU1ZX1RFTVBMQVRFUyxcbiAgR0VBUl9NQVAsXG4gIFBFVF9TTkFDS19NQVAsXG4gIFFVRVNUX0RFRlMsXG4gIFNDSE9PTF9JTkZPLFxuICBTUEVMTF9DQVJEUyxcbn0gZnJvbSAnLi9kYXRhJztcblxuZXhwb3J0IGludGVyZmFjZSBCYXR0bGVDYWxsYmFja3Mge1xuICBvblBsYXlTZng6IChrZXk6IHN0cmluZykgPT4gdm9pZDtcbiAgb25DYXN0VmZ4OiAoXG4gICAgY2FzdGVyOiAncGxheWVyJyB8ICdlbmVteScsXG4gICAgY2FyZDogU3BlbGxDYXJkRGVmLFxuICAgIGhpdEFtb3VudDogbnVtYmVyLFxuICAgIG1pc3NlZDogYm9vbGVhbixcbiAgICB0YXJnZXRJbmRleD86IG51bWJlcixcbiAgICBpc0NyaXQ/OiBib29sZWFuXG4gICkgPT4gdm9pZDtcbiAgb25TdGF0ZUNoYW5nZTogKCkgPT4gdm9pZDtcbiAgb25CYXR0bGVGaW5pc2hlZDogKHZpY3Rvcnk6IGJvb2xlYW4sIHN1bW1hcnlMaW5lczogc3RyaW5nW10pID0+IHZvaWQ7XG59XG5cbmV4cG9ydCBjbGFzcyBCYXR0bGVFbmdpbmUge1xuICBwdWJsaWMgc3RhdGU6IEJhdHRsZVN0YXRlIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgY2I6IEJhdHRsZUNhbGxiYWNrcztcbiAgcHJpdmF0ZSBhY3Rpb25UaW1lciA9IDA7XG4gIHByaXZhdGUgcGVuZGluZ0FjdGlvbjogKCgpID0+IHZvaWQpIHwgbnVsbCA9IG51bGw7XG4gIHByaXZhdGUgZW5lbXlUdXJuUXVldWU6IG51bWJlcltdID0gW107XG5cbiAgY29uc3RydWN0b3IoY2I6IEJhdHRsZUNhbGxiYWNrcykge1xuICAgIHRoaXMuY2IgPSBjYjtcbiAgfVxuXG4gIHB1YmxpYyBzdGFydEJhdHRsZShcbiAgICBjdXN0b21pemF0aW9uOiBXaXphcmRDdXN0b21pemF0aW9uLFxuICAgIHByb2c6IFBsYXllclByb2dyZXNzaW9uLFxuICAgIGVuZW15VGVtcGxhdGVJZDogc3RyaW5nLFxuICAgIGVuZW15SW5zdGFuY2VJZDogc3RyaW5nXG4gICk6IEJhdHRsZVN0YXRlIHtcbiAgICBjb25zdCB0ZW1wbGF0ZSA9IEVORU1ZX1RFTVBMQVRFU1tlbmVteVRlbXBsYXRlSWRdIHx8IEVORU1ZX1RFTVBMQVRFUy5jb3VydHlhcmRfZ29sZW07XG4gICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHMocHJvZyk7XG4gICAgY29uc3Qgc3RhcnRIcCA9IE1hdGgubWF4KE1hdGgubWluKHByb2cuaHAsIHN0YXRzLm1heEhwKSwgTWF0aC5yb3VuZChzdGF0cy5tYXhIcCAqIDAuNDUpKTtcblxuICAgIGNvbnN0IHBsYXllcjogQmF0dGxlQ29tYmF0YW50ID0ge1xuICAgICAgaWQ6ICdwbGF5ZXInLFxuICAgICAgbmFtZTogY3VzdG9taXphdGlvbi5uYW1lIHx8ICdTcGVsbHdlYXZlcicsXG4gICAgICBzY2hvb2w6IGN1c3RvbWl6YXRpb24uc2Nob29sLFxuICAgICAgaHA6IHN0YXJ0SHAsXG4gICAgICBtYXhIcDogc3RhdHMubWF4SHAsXG4gICAgICBwaXBzOiBbdGhpcy5yb2xsUGlwKHN0YXRzLnBvd2VyUGlwQ2hhbmNlKSwgdGhpcy5yb2xsUGlwKHN0YXRzLnBvd2VyUGlwQ2hhbmNlKV0sXG4gICAgICBibGFkZXM6IFtdLFxuICAgICAgd2FyZHM6IFtdLFxuICAgICAgdHJhcHM6IFtdLFxuICAgICAgc3BlbGxQb3dlclBjdDogc3RhdHMuc3BlbGxQb3dlclBjdCxcbiAgICAgIHBvd2VyUGlwQ2hhbmNlOiBzdGF0cy5wb3dlclBpcENoYW5jZSxcbiAgICAgIGRlZmVuc2VQY3Q6IHN0YXRzLmRlZmVuc2VQY3QsXG4gICAgICBjcml0Q2hhbmNlUGN0OiBzdGF0cy5jcml0Q2hhbmNlUGN0LFxuICAgIH07XG5cbiAgICBjb25zdCBlbmVtaWVzOiBCYXR0bGVDb21iYXRhbnRbXSA9IFtdO1xuICAgIGxldCBzY2FsaW5nVGllcjogbnVtYmVyIHwgdW5kZWZpbmVkO1xuXG4gICAgaWYgKHRlbXBsYXRlLmlzU2NhbGluZ0Jvc3MpIHtcbiAgICAgIGNvbnN0IGNvbXAgPSBjb21wdXRlV29ybGRDb21wbGV0aW9uKHByb2cpO1xuICAgICAgc2NhbGluZ1RpZXIgPSBjb21wLnRpZXI7XG4gICAgICBlbmVtaWVzLnB1c2goe1xuICAgICAgICBpZDogJ2VuZW15XzAnLFxuICAgICAgICB0ZW1wbGF0ZUlkOiB0ZW1wbGF0ZS5pZCxcbiAgICAgICAgbmFtZTogYCR7dGVtcGxhdGUubmFtZX0gKEx2LiR7Y29tcC5zY2FsZWRCb3NzTGV2ZWx9KWAsXG4gICAgICAgIHNjaG9vbDogdGVtcGxhdGUuc2Nob29sLFxuICAgICAgICBocDogY29tcC5zY2FsZWRCb3NzSHAsXG4gICAgICAgIG1heEhwOiBjb21wLnNjYWxlZEJvc3NIcCxcbiAgICAgICAgcGlwczogW3RoaXMucm9sbFBpcCgzNSksIHRoaXMucm9sbFBpcCgzNSldLFxuICAgICAgICBibGFkZXM6IFtdLFxuICAgICAgICB3YXJkczogW10sXG4gICAgICAgIHRyYXBzOiBbXSxcbiAgICAgICAgc3BlbGxQb3dlclBjdDogY29tcC5zY2FsZWRCb3NzU3BlbGxQb3dlcixcbiAgICAgICAgcG93ZXJQaXBDaGFuY2U6IDI4ICsgY29tcC50aWVyICogNixcbiAgICAgICAgZGVmZW5zZVBjdDogY29tcC5zY2FsZWRCb3NzRGVmZW5zZSxcbiAgICAgICAgY3JpdENoYW5jZVBjdDogOCArIGNvbXAudGllciAqIDIsXG4gICAgICAgIGRlY2tJZHM6IGNvbXAuc2NhbGVkQm9zc0RlY2ssXG4gICAgICB9KTtcbiAgICB9IGVsc2Uge1xuICAgICAgZW5lbWllcy5wdXNoKHtcbiAgICAgICAgaWQ6ICdlbmVteV8wJyxcbiAgICAgICAgdGVtcGxhdGVJZDogdGVtcGxhdGUuaWQsXG4gICAgICAgIG5hbWU6IHRlbXBsYXRlLm5hbWUsXG4gICAgICAgIHNjaG9vbDogdGVtcGxhdGUuc2Nob29sLFxuICAgICAgICBocDogdGVtcGxhdGUubWF4SHAsXG4gICAgICAgIG1heEhwOiB0ZW1wbGF0ZS5tYXhIcCxcbiAgICAgICAgcGlwczogdGVtcGxhdGUuaXNGaW5hbEJvc3NcbiAgICAgICAgICA/IFt0aGlzLnJvbGxQaXAoNTApLCB0aGlzLnJvbGxQaXAoNTApXVxuICAgICAgICAgIDogW3RoaXMucm9sbFBpcCgyNSldLFxuICAgICAgICBibGFkZXM6IFtdLFxuICAgICAgICB3YXJkczogW10sXG4gICAgICAgIHRyYXBzOiBbXSxcbiAgICAgICAgc3BlbGxQb3dlclBjdDogKHRlbXBsYXRlLmxldmVsIC0gMSkgKiA2LFxuICAgICAgICBwb3dlclBpcENoYW5jZTogMjAgKyB0ZW1wbGF0ZS5sZXZlbCAqIDYsXG4gICAgICAgIGRlZmVuc2VQY3Q6IHRlbXBsYXRlLmlzRmluYWxCb3NzID8gMTQgOiB0ZW1wbGF0ZS5pc0Jvc3MgPyA4IDogMCxcbiAgICAgICAgY3JpdENoYW5jZVBjdDogdGVtcGxhdGUuaXNGaW5hbEJvc3MgPyAxNCA6IHRlbXBsYXRlLmlzQm9zcyA/IDggOiA0LFxuICAgICAgICBkZWNrSWRzOiB0ZW1wbGF0ZS5kZWNrSWRzLFxuICAgICAgfSk7XG5cbiAgICAgIC8vIFNwYXduIGFjY29tcGFueWluZyBtaW5pb25zIGZvciBtdWx0aS1lbmVteSBib3NzIGVuY291bnRlcnNcbiAgICAgIGlmICh0ZW1wbGF0ZS5taW5pb25zICYmIHRlbXBsYXRlLm1pbmlvbnMubGVuZ3RoID4gMCkge1xuICAgICAgICB0ZW1wbGF0ZS5taW5pb25zLmZvckVhY2goKG1pbmlvbklkLCBpZHgpID0+IHtcbiAgICAgICAgICBjb25zdCBtVHBsID0gRU5FTVlfVEVNUExBVEVTW21pbmlvbklkXTtcbiAgICAgICAgICBpZiAoIW1UcGwpIHJldHVybjtcbiAgICAgICAgICBlbmVtaWVzLnB1c2goe1xuICAgICAgICAgICAgaWQ6IGBlbmVteV8ke2lkeCArIDF9YCxcbiAgICAgICAgICAgIHRlbXBsYXRlSWQ6IG1UcGwuaWQsXG4gICAgICAgICAgICBuYW1lOiBtVHBsLm5hbWUsXG4gICAgICAgICAgICBzY2hvb2w6IG1UcGwuc2Nob29sLFxuICAgICAgICAgICAgaHA6IG1UcGwubWF4SHAsXG4gICAgICAgICAgICBtYXhIcDogbVRwbC5tYXhIcCxcbiAgICAgICAgICAgIHBpcHM6IFt0aGlzLnJvbGxQaXAoMzApXSxcbiAgICAgICAgICAgIGJsYWRlczogW10sXG4gICAgICAgICAgICB3YXJkczogW10sXG4gICAgICAgICAgICB0cmFwczogW10sXG4gICAgICAgICAgICBzcGVsbFBvd2VyUGN0OiAobVRwbC5sZXZlbCAtIDEpICogNSxcbiAgICAgICAgICAgIHBvd2VyUGlwQ2hhbmNlOiAyMCArIG1UcGwubGV2ZWwgKiA1LFxuICAgICAgICAgICAgZGVmZW5zZVBjdDogNCxcbiAgICAgICAgICAgIGNyaXRDaGFuY2VQY3Q6IDYsXG4gICAgICAgICAgICBpc01pbmlvbjogdHJ1ZSxcbiAgICAgICAgICAgIGRlY2tJZHM6IG1UcGwuZGVja0lkcyxcbiAgICAgICAgICB9KTtcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgY29uc3QgZGVjayA9IFsuLi5wcm9nLmRlY2tDYXJkSWRzXTtcbiAgICB0aGlzLnNodWZmbGUoZGVjayk7XG5cbiAgICBjb25zdCBpbnRyb0xvZyA9XG4gICAgICBlbmVtaWVzLmxlbmd0aCA+IDFcbiAgICAgICAgPyBgJHtlbmVtaWVzWzBdLm5hbWV9IGFuZCAke2VuZW1pZXMubGVuZ3RoIC0gMX0gZWxlbWVudGFsIG1pbmlvbnMgc3Vycm91bmQgeW91ISBTZWxlY3QgYSB0YXJnZXQgJiBjYXN0IWBcbiAgICAgICAgOiBgJHtlbmVtaWVzWzBdLm5hbWV9IGNoYWxsZW5nZXMgeW91ISBDaG9vc2UgYSBzcGVsbCBjYXJkLmA7XG5cbiAgICB0aGlzLnN0YXRlID0ge1xuICAgICAgYWN0aXZlOiB0cnVlLFxuICAgICAgZW5lbXlUZW1wbGF0ZUlkOiB0ZW1wbGF0ZS5pZCxcbiAgICAgIGVuZW15SW5zdGFuY2VJZCxcbiAgICAgIHR1cm46ICdwbGF5ZXInLFxuICAgICAgcm91bmQ6IDEsXG4gICAgICBwbGF5ZXIsXG4gICAgICBlbmVteTogZW5lbWllc1swXSxcbiAgICAgIGVuZW1pZXMsXG4gICAgICBzZWxlY3RlZFRhcmdldEluZGV4OiAwLFxuICAgICAgZW1lcmdlbmN5V2FyZFVzZWQ6IGZhbHNlLFxuICAgICAgc2NhbGluZ1RpZXIsXG4gICAgICBpc011bHRpRW5lbXk6IGVuZW1pZXMubGVuZ3RoID4gMSxcbiAgICAgIGRyYXdQaWxlOiBkZWNrLFxuICAgICAgaGFuZDogW10sXG4gICAgICBkaXNjYXJkUGlsZTogW10sXG4gICAgICBsb2c6IGludHJvTG9nLFxuICAgIH07XG5cbiAgICB0aGlzLmRyYXdUb0hhbmQoNSk7XG4gICAgdGhpcy5wZW5kaW5nQWN0aW9uID0gbnVsbDtcbiAgICB0aGlzLmVuZW15VHVyblF1ZXVlID0gW107XG4gICAgdGhpcy5hY3Rpb25UaW1lciA9IDA7XG4gICAgdGhpcy5jYi5vblBsYXlTZngoJ2NhcmRfZHJhdycpO1xuICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuICAgIHJldHVybiB0aGlzLnN0YXRlO1xuICB9XG5cbiAgcHVibGljIHNlbGVjdFRhcmdldChpbmRleDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3Qgc3QgPSB0aGlzLnN0YXRlO1xuICAgIGlmICghc3QgfHwgIXN0LmFjdGl2ZSkgcmV0dXJuO1xuICAgIGlmIChpbmRleCA8IDAgfHwgaW5kZXggPj0gc3QuZW5lbWllcy5sZW5ndGgpIHJldHVybjtcbiAgICBpZiAoc3QuZW5lbWllc1tpbmRleF0uaHAgPD0gMCkgcmV0dXJuO1xuICAgIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXggPSBpbmRleDtcbiAgICBzdC5lbmVteSA9IHN0LmVuZW1pZXNbaW5kZXhdO1xuICAgIHRoaXMuY2Iub25QbGF5U2Z4KCd1aV9jbGljaycpO1xuICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBlbnN1cmVWYWxpZFRhcmdldCgpOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIGlmIChzdC5lbmVtaWVzW3N0LnNlbGVjdGVkVGFyZ2V0SW5kZXhdICYmIHN0LmVuZW1pZXNbc3Quc2VsZWN0ZWRUYXJnZXRJbmRleF0uaHAgPiAwKSB7XG4gICAgICBzdC5lbmVteSA9IHN0LmVuZW1pZXNbc3Quc2VsZWN0ZWRUYXJnZXRJbmRleF07XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IG5leHRBbGl2ZSA9IHN0LmVuZW1pZXMuZmluZEluZGV4KChlKSA9PiBlLmhwID4gMCk7XG4gICAgaWYgKG5leHRBbGl2ZSA+PSAwKSB7XG4gICAgICBzdC5zZWxlY3RlZFRhcmdldEluZGV4ID0gbmV4dEFsaXZlO1xuICAgICAgc3QuZW5lbXkgPSBzdC5lbmVtaWVzW25leHRBbGl2ZV07XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHVwZGF0ZShkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnN0YXRlIHx8ICF0aGlzLnN0YXRlLmFjdGl2ZSkgcmV0dXJuO1xuICAgIGlmICh0aGlzLnBlbmRpbmdBY3Rpb24pIHtcbiAgICAgIHRoaXMuYWN0aW9uVGltZXIgLT0gZHQ7XG4gICAgICBpZiAodGhpcy5hY3Rpb25UaW1lciA8PSAwKSB7XG4gICAgICAgIGNvbnN0IGZuID0gdGhpcy5wZW5kaW5nQWN0aW9uO1xuICAgICAgICB0aGlzLnBlbmRpbmdBY3Rpb24gPSBudWxsO1xuICAgICAgICBmbigpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBnZXRFZmZlY3RpdmVQaXBDb3VudChjb21iYXRhbnQ6IEJhdHRsZUNvbWJhdGFudCwgY2FyZFNjaG9vbDogU2Nob29sSWQpOiBudW1iZXIge1xuICAgIGxldCB0b3RhbCA9IDA7XG4gICAgZm9yIChjb25zdCBwIG9mIGNvbWJhdGFudC5waXBzKSB7XG4gICAgICBpZiAocC5wb3dlciAmJiAoY2FyZFNjaG9vbCA9PT0gY29tYmF0YW50LnNjaG9vbCB8fCBjYXJkU2Nob29sID09PSAnYXN0cmFsJykpIHtcbiAgICAgICAgdG90YWwgKz0gMjtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRvdGFsICs9IDE7XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiB0b3RhbDtcbiAgfVxuXG4gIHB1YmxpYyBjYW5BZmZvcmRDYXJkKGNvbWJhdGFudDogQmF0dGxlQ29tYmF0YW50LCBjYXJkOiBTcGVsbENhcmREZWYpOiBib29sZWFuIHtcbiAgICByZXR1cm4gdGhpcy5nZXRFZmZlY3RpdmVQaXBDb3VudChjb21iYXRhbnQsIGNhcmQuc2Nob29sKSA+PSBjYXJkLnBpcENvc3Q7XG4gIH1cblxuICBwcml2YXRlIHNwZW5kUGlwcyhjb21iYXRhbnQ6IEJhdHRsZUNvbWJhdGFudCwgY29zdDogbnVtYmVyLCBjYXJkU2Nob29sOiBTY2hvb2xJZCk6IHZvaWQge1xuICAgIGlmIChjb3N0IDw9IDApIHJldHVybjtcbiAgICBsZXQgcmVtYWluaW5nID0gY29zdDtcbiAgICBjb25zdCBpc1NjaG9vbE1hdGNoID0gY2FyZFNjaG9vbCA9PT0gY29tYmF0YW50LnNjaG9vbCB8fCBjYXJkU2Nob29sID09PSAnYXN0cmFsJztcblxuICAgIGlmIChpc1NjaG9vbE1hdGNoKSB7XG4gICAgICBmb3IgKGxldCBpID0gY29tYmF0YW50LnBpcHMubGVuZ3RoIC0gMTsgaSA+PSAwICYmIHJlbWFpbmluZyA+PSAyOyBpLS0pIHtcbiAgICAgICAgaWYgKGNvbWJhdGFudC5waXBzW2ldLnBvd2VyKSB7XG4gICAgICAgICAgY29tYmF0YW50LnBpcHMuc3BsaWNlKGksIDEpO1xuICAgICAgICAgIHJlbWFpbmluZyAtPSAyO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIGZvciAobGV0IGkgPSBjb21iYXRhbnQucGlwcy5sZW5ndGggLSAxOyBpID49IDAgJiYgcmVtYWluaW5nID4gMDsgaS0tKSB7XG4gICAgICBpZiAoIWNvbWJhdGFudC5waXBzW2ldLnBvd2VyKSB7XG4gICAgICAgIGNvbWJhdGFudC5waXBzLnNwbGljZShpLCAxKTtcbiAgICAgICAgcmVtYWluaW5nIC09IDE7XG4gICAgICB9XG4gICAgfVxuICAgIHdoaWxlIChyZW1haW5pbmcgPiAwICYmIGNvbWJhdGFudC5waXBzLmxlbmd0aCA+IDApIHtcbiAgICAgIGNvbnN0IHBpcCA9IGNvbWJhdGFudC5waXBzLnBvcCgpITtcbiAgICAgIHJlbWFpbmluZyAtPSBwaXAucG93ZXIgJiYgaXNTY2hvb2xNYXRjaCA/IDIgOiAxO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBwbGF5UGxheWVyQ2FyZChoYW5kSW5kZXg6IG51bWJlciwgcHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiBib29sZWFuIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCB8fCAhc3QuYWN0aXZlIHx8IHN0LnR1cm4gIT09ICdwbGF5ZXInKSByZXR1cm4gZmFsc2U7XG4gICAgY29uc3QgY2FyZElkID0gc3QuaGFuZFtoYW5kSW5kZXhdO1xuICAgIGNvbnN0IGNhcmQgPSBDQVJEX01BUFtjYXJkSWRdO1xuICAgIGlmICghY2FyZCB8fCAhdGhpcy5jYW5BZmZvcmRDYXJkKHN0LnBsYXllciwgY2FyZCkpIHJldHVybiBmYWxzZTtcblxuICAgIHRoaXMuZW5zdXJlVmFsaWRUYXJnZXQoKTtcblxuICAgIHN0LmhhbmQuc3BsaWNlKGhhbmRJbmRleCwgMSk7XG4gICAgc3QuZGlzY2FyZFBpbGUucHVzaChjYXJkSWQpO1xuICAgIHRoaXMuc3BlbmRQaXBzKHN0LnBsYXllciwgY2FyZC5waXBDb3N0LCBjYXJkLnNjaG9vbCk7XG4gICAgc3QudHVybiA9ICdhbmltYXRpbmcnO1xuICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdjYXJkX3BsYXknKTtcblxuICAgIHRoaXMucmVzb2x2ZVBsYXllclNwZWxsKGNhcmQsIHByb2cpO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcHVibGljIHBhc3NUdXJuKHByb2c6IFBsYXllclByb2dyZXNzaW9uKTogYm9vbGVhbiB7XG4gICAgY29uc3Qgc3QgPSB0aGlzLnN0YXRlO1xuICAgIGlmICghc3QgfHwgIXN0LmFjdGl2ZSB8fCBzdC50dXJuICE9PSAncGxheWVyJykgcmV0dXJuIGZhbHNlO1xuXG4gICAgc3QudHVybiA9ICdhbmltYXRpbmcnO1xuICAgIGlmIChzdC5wbGF5ZXIucGlwcy5sZW5ndGggPCA3KSB7XG4gICAgICBzdC5wbGF5ZXIucGlwcy5wdXNoKHRoaXMucm9sbFBpcChzdC5wbGF5ZXIucG93ZXJQaXBDaGFuY2UpKTtcbiAgICB9XG4gICAgdGhpcy5kcmF3VG9IYW5kKDYpO1xuICAgIHN0LmxvZyA9ICdZb3UgY2hhbm5lbCBmb2N1cywgZHJhd2luZyBhIGNhcmQgYW5kIGdhdGhlcmluZyBhbiBleHRyYSBwaXAuJztcbiAgICB0aGlzLmNiLm9uUGxheVNmeCgnY2FyZF9kcmF3Jyk7XG4gICAgdGhpcy5jYi5vblN0YXRlQ2hhbmdlKCk7XG5cbiAgICB0aGlzLnNjaGVkdWxlKDAuNywgKCkgPT4gdGhpcy5iZWdpbkVuZW15UGhhc2UocHJvZykpO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcHVibGljIHJldHJlYXQoKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnN0YXRlKSByZXR1cm47XG4gICAgdGhpcy5zdGF0ZS5hY3RpdmUgPSBmYWxzZTtcbiAgICB0aGlzLnN0YXRlID0gbnVsbDtcbiAgICB0aGlzLnBlbmRpbmdBY3Rpb24gPSBudWxsO1xuICAgIHRoaXMuZW5lbXlUdXJuUXVldWUgPSBbXTtcbiAgICB0aGlzLmNiLm9uU3RhdGVDaGFuZ2UoKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVzb2x2ZVBsYXllclNwZWxsKGNhcmQ6IFNwZWxsQ2FyZERlZiwgcHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuXG4gICAgY29uc3QgY2FzdGVyID0gc3QucGxheWVyO1xuICAgIGNvbnN0IHJvbGwgPSBNYXRoLnJhbmRvbSgpICogMTAwO1xuICAgIGNvbnN0IG1pc3NlZCA9IHJvbGwgPiBjYXJkLmFjY3VyYWN5O1xuXG4gICAgaWYgKG1pc3NlZCkge1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9J3MgJHtjYXJkLm5hbWV9IGZpenpsZWQhYDtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdwbGF5ZXInLCBjYXJkLCAwLCB0cnVlLCBzdC5zZWxlY3RlZFRhcmdldEluZGV4KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ2F0dGFjaycpIHtcbiAgICAgIGNvbnN0IGlzQ3JpdCA9IE1hdGgucmFuZG9tKCkgKiAxMDAgPCBjYXN0ZXIuY3JpdENoYW5jZVBjdDtcbiAgICAgIGNvbnN0IGJsYWRlQm9udXMgPSBjYXN0ZXIuYmxhZGVzLmxlbmd0aCA+IDAgPyBjYXN0ZXIuYmxhZGVzLnNoaWZ0KCkhIDogMDtcblxuICAgICAgY29uc3QgdGFyZ2V0SW5kaWNlcyA9IGNhcmQuYW9lXG4gICAgICAgID8gc3QuZW5lbWllcy5tYXAoKGUsIGkpID0+IChlLmhwID4gMCA/IGkgOiAtMSkpLmZpbHRlcigoaSkgPT4gaSA+PSAwKVxuICAgICAgICA6IFtzdC5zZWxlY3RlZFRhcmdldEluZGV4XTtcblxuICAgICAgbGV0IHRvdGFsRG1nID0gMDtcbiAgICAgIGZvciAoY29uc3QgaWR4IG9mIHRhcmdldEluZGljZXMpIHtcbiAgICAgICAgY29uc3QgdGFyZ2V0ID0gc3QuZW5lbWllc1tpZHhdO1xuICAgICAgICBpZiAoIXRhcmdldCB8fCB0YXJnZXQuaHAgPD0gMCkgY29udGludWU7XG4gICAgICAgIGxldCBkbWcgPSBjYXJkLnBvd2VyICogKDEgKyBjYXN0ZXIuc3BlbGxQb3dlclBjdCAvIDEwMCk7XG4gICAgICAgIGlmIChibGFkZUJvbnVzID4gMCkgZG1nICo9IDEgKyBibGFkZUJvbnVzIC8gMTAwO1xuICAgICAgICBpZiAodGFyZ2V0LnRyYXBzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgICBjb25zdCB0cmFwID0gdGFyZ2V0LnRyYXBzLnNoaWZ0KCkhO1xuICAgICAgICAgIGRtZyAqPSAxICsgdHJhcCAvIDEwMDtcbiAgICAgICAgfVxuICAgICAgICBpZiAodGFyZ2V0LndhcmRzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgICBjb25zdCB3YXJkID0gdGFyZ2V0LndhcmRzLnNoaWZ0KCkhO1xuICAgICAgICAgIGRtZyAqPSAxIC0gd2FyZCAvIDEwMDtcbiAgICAgICAgfVxuICAgICAgICBkbWcgKj0gMSAtIHRhcmdldC5kZWZlbnNlUGN0IC8gMTAwO1xuICAgICAgICBpZiAoaXNDcml0KSBkbWcgKj0gMS40NTtcbiAgICAgICAgY29uc3QgZmluYWxEbWcgPSBNYXRoLm1heCg1LCBNYXRoLnJvdW5kKGRtZykpO1xuICAgICAgICB0YXJnZXQuaHAgPSBNYXRoLm1heCgwLCB0YXJnZXQuaHAgLSBmaW5hbERtZyk7XG4gICAgICAgIHRvdGFsRG1nICs9IGZpbmFsRG1nO1xuICAgICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgZmluYWxEbWcsIGZhbHNlLCBpZHgsIGlzQ3JpdCk7XG4gICAgICB9XG5cbiAgICAgIGlmIChjYXJkLmJvbnVzSGVhbCkge1xuICAgICAgICBjb25zdCBoID0gTWF0aC5yb3VuZChjYXJkLmJvbnVzSGVhbCAqICgxICsgY2FzdGVyLnNwZWxsUG93ZXJQY3QgLyAyMjApKTtcbiAgICAgICAgY2FzdGVyLmhwID0gTWF0aC5taW4oY2FzdGVyLm1heEhwLCBjYXN0ZXIuaHAgKyBoKTtcbiAgICAgIH1cbiAgICAgIGlmIChjYXJkLmJvbnVzV2FyZCkge1xuICAgICAgICBjYXN0ZXIud2FyZHMucHVzaChjYXJkLmJvbnVzV2FyZCk7XG4gICAgICB9XG5cbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KGBzcGVsbF8ke2NhcmQuc2Nob29sID09PSAnYXN0cmFsJyA/ICd0ZW1wZXN0JyA6IGNhcmQuc2Nob29sfWApO1xuICAgICAgY29uc3QgY3JpdFRhZyA9IGlzQ3JpdCA/ICcgQ1JJVElDQUwhJyA6ICcnO1xuICAgICAgc3QubG9nID0gY2FyZC5hb2VcbiAgICAgICAgPyBgJHtjYXN0ZXIubmFtZX0gdW5sZWFzaGVzICR7Y2FyZC5uYW1lfSBoaXR0aW5nIEFMTCBmb2VzICgke3RvdGFsRG1nfSB0b3RhbCBkbWcpISR7Y3JpdFRhZ31gXG4gICAgICAgIDogYCR7Y2FzdGVyLm5hbWV9IGNhc3RzICR7Y2FyZC5uYW1lfSBmb3IgJHt0b3RhbERtZ30gJHtTQ0hPT0xfSU5GT1tjYXJkLnNjaG9vbF0ubmFtZX0gZGFtYWdlISR7Y3JpdFRhZ31gO1xuICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAnaGVhbCcpIHtcbiAgICAgIGNvbnN0IGlzQ3JpdCA9IE1hdGgucmFuZG9tKCkgKiAxMDAgPCBjYXN0ZXIuY3JpdENoYW5jZVBjdDtcbiAgICAgIGNvbnN0IGhlYWxBbXQgPSBNYXRoLnJvdW5kKGNhcmQucG93ZXIgKiAoMSArIGNhc3Rlci5zcGVsbFBvd2VyUGN0IC8gMjAwKSAqIChpc0NyaXQgPyAxLjM1IDogMSkpO1xuICAgICAgY2FzdGVyLmhwID0gTWF0aC5taW4oY2FzdGVyLm1heEhwLCBjYXN0ZXIuaHAgKyBoZWFsQW10KTtcbiAgICAgIGlmIChjYXJkLmJvbnVzV2FyZCkgY2FzdGVyLndhcmRzLnB1c2goY2FyZC5ib251c1dhcmQpO1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IGNhc3RzICR7Y2FyZC5uYW1lfSwgcmVzdG9yaW5nICske2hlYWxBbXR9IEhQISR7aXNDcml0ID8gJyBDUklUSUNBTCEnIDogJyd9YDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzcGVsbF92ZXJkYW50Jyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgaGVhbEFtdCwgZmFsc2UsIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXgsIGlzQ3JpdCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd3YXJkJykge1xuICAgICAgY2FzdGVyLndhcmRzLnB1c2goY2FyZC5wb3dlcik7XG4gICAgICBpZiAoY2FyZC5ib251c0hlYWwpIHtcbiAgICAgICAgY2FzdGVyLmhwID0gTWF0aC5taW4oY2FzdGVyLm1heEhwLCBjYXN0ZXIuaHAgKyBjYXJkLmJvbnVzSGVhbCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5kcmF3Q2FyZHMpIHtcbiAgICAgICAgdGhpcy5kcmF3VG9IYW5kKE1hdGgubWluKDcsIHN0LmhhbmQubGVuZ3RoICsgY2FyZC5kcmF3Q2FyZHMpKTtcbiAgICAgIH1cbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSByYWlzZXMgJHtjYXJkLm5hbWV9ICgtJHtjYXJkLnBvd2VyfSUgbmV4dCBpbmNvbWluZyBoaXQpIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdwbGF5ZXInLCBjYXJkLCBjYXJkLnBvd2VyLCBmYWxzZSwgc3Quc2VsZWN0ZWRUYXJnZXRJbmRleCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICdibGFkZScpIHtcbiAgICAgIGNhc3Rlci5ibGFkZXMucHVzaChjYXJkLnBvd2VyKTtcbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSB3ZWF2ZXMgJHtjYXJkLm5hbWV9ICgrJHtjYXJkLnBvd2VyfSUgbmV4dCBhdHRhY2spIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdwbGF5ZXInLCBjYXJkLCBjYXJkLnBvd2VyLCBmYWxzZSwgc3Quc2VsZWN0ZWRUYXJnZXRJbmRleCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd0cmFwJykge1xuICAgICAgY29uc3QgdGFyZ2V0ID0gc3QuZW5lbWllc1tzdC5zZWxlY3RlZFRhcmdldEluZGV4XTtcbiAgICAgIGlmICh0YXJnZXQpIHRhcmdldC50cmFwcy5wdXNoKGNhcmQucG93ZXIpO1xuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IHBsYWNlcyAke2NhcmQubmFtZX0gKCske2NhcmQucG93ZXJ9JSBuZXh0IGhpdCBvbiAke3RhcmdldD8ubmFtZSB8fCAnZm9lJ30pIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnY2FyZF9wbGF5Jyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgY2FyZC5wb3dlciwgZmFsc2UsIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXgpO1xuICAgIH0gZWxzZSBpZiAoY2FyZC50eXBlID09PSAndXRpbGl0eScpIHtcbiAgICAgIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgaWYgKGNhcmQuYm9udXNIZWFsKSB7XG4gICAgICAgIGNvbnN0IGggPSBNYXRoLnJvdW5kKGNhcmQuYm9udXNIZWFsICogKDEgKyBjYXN0ZXIuc3BlbGxQb3dlclBjdCAvIDIwMCkpO1xuICAgICAgICBjYXN0ZXIuaHAgPSBNYXRoLm1pbihjYXN0ZXIubWF4SHAsIGNhc3Rlci5ocCArIGgpO1xuICAgICAgICBwYXJ0cy5wdXNoKGArJHtofSBIUGApO1xuICAgICAgfVxuICAgICAgaWYgKGNhcmQuYm9udXNXYXJkKSB7XG4gICAgICAgIGNhc3Rlci53YXJkcy5wdXNoKGNhcmQuYm9udXNXYXJkKTtcbiAgICAgICAgcGFydHMucHVzaChgLSR7Y2FyZC5ib251c1dhcmR9JSBXYXJkYCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5ncmFudFBpcHMpIHtcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBjYXJkLmdyYW50UGlwcyAmJiBjYXN0ZXIucGlwcy5sZW5ndGggPCA3OyBpKyspIHtcbiAgICAgICAgICBjYXN0ZXIucGlwcy5wdXNoKHRoaXMucm9sbFBpcChNYXRoLm1pbig5NSwgY2FzdGVyLnBvd2VyUGlwQ2hhbmNlICsgMjApKSk7XG4gICAgICAgIH1cbiAgICAgICAgcGFydHMucHVzaChgKyR7Y2FyZC5ncmFudFBpcHN9IFBpcCR7Y2FyZC5ncmFudFBpcHMgPiAxID8gJ3MnIDogJyd9YCk7XG4gICAgICB9XG4gICAgICBpZiAoY2FyZC5kcmF3Q2FyZHMpIHtcbiAgICAgICAgdGhpcy5kcmF3VG9IYW5kKE1hdGgubWluKDcsIHN0LmhhbmQubGVuZ3RoICsgY2FyZC5kcmF3Q2FyZHMpKTtcbiAgICAgICAgcGFydHMucHVzaChgKyR7Y2FyZC5kcmF3Q2FyZHN9IENhcmQke2NhcmQuZHJhd0NhcmRzID4gMSA/ICdzJyA6ICcnfWApO1xuICAgICAgfVxuICAgICAgc3QubG9nID0gYCR7Y2FzdGVyLm5hbWV9IGNoYW5uZWxzICR7Y2FyZC5uYW1lfTogJHtwYXJ0cy5qb2luKCcsICcpfSFgO1xuICAgICAgdGhpcy5jYi5vblBsYXlTZngoJ3NoaWVsZF93YXJkJyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgncGxheWVyJywgY2FyZCwgY2FyZC5ib251c0hlYWwgfHwgY2FyZC5ib251c1dhcmQgfHwgY2FyZC5ncmFudFBpcHMgfHwgMSwgZmFsc2UsIHN0LnNlbGVjdGVkVGFyZ2V0SW5kZXgpO1xuICAgIH1cblxuICAgIHByb2cuaHAgPSBzdC5wbGF5ZXIuaHA7XG4gICAgdGhpcy5lbnN1cmVWYWxpZFRhcmdldCgpO1xuICAgIHRoaXMuY2Iub25TdGF0ZUNoYW5nZSgpO1xuXG4gICAgY29uc3QgYW55QWxpdmUgPSBzdC5lbmVtaWVzLnNvbWUoKGUpID0+IGUuaHAgPiAwKTtcbiAgICBpZiAoIWFueUFsaXZlKSB7XG4gICAgICBzdC50dXJuID0gJ3ZpY3RvcnknO1xuICAgICAgdGhpcy5zY2hlZHVsZSgwLjk1LCAoKSA9PiB0aGlzLmZpbmlzaFZpY3RvcnkocHJvZykpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIHRoaXMuc2NoZWR1bGUoMS4wLCAoKSA9PiB0aGlzLmJlZ2luRW5lbXlQaGFzZShwcm9nKSk7XG4gIH1cblxuICBwcml2YXRlIGJlZ2luRW5lbXlQaGFzZShwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbik6IHZvaWQge1xuICAgIGNvbnN0IHN0ID0gdGhpcy5zdGF0ZTtcbiAgICBpZiAoIXN0IHx8ICFzdC5hY3RpdmUpIHJldHVybjtcbiAgICB0aGlzLmVuZW15VHVyblF1ZXVlID0gc3QuZW5lbWllc1xuICAgICAgLm1hcCgoZSwgaWR4KSA9PiAoZS5ocCA+IDAgPyBpZHggOiAtMSkpXG4gICAgICAuZmlsdGVyKChpZHgpID0+IGlkeCA+PSAwKTtcblxuICAgIHRoaXMucnVuTmV4dEVuZW15SW5RdWV1ZShwcm9nKTtcbiAgfVxuXG4gIHByaXZhdGUgcnVuTmV4dEVuZW15SW5RdWV1ZShwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbik6IHZvaWQge1xuICAgIGNvbnN0IHN0ID0gdGhpcy5zdGF0ZTtcbiAgICBpZiAoIXN0IHx8ICFzdC5hY3RpdmUpIHJldHVybjtcblxuICAgIGlmICh0aGlzLmVuZW15VHVyblF1ZXVlLmxlbmd0aCA9PT0gMCkge1xuICAgICAgdGhpcy5zdGFydE5leHRQbGF5ZXJSb3VuZCgpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IGVuZW15SWR4ID0gdGhpcy5lbmVteVR1cm5RdWV1ZS5zaGlmdCgpITtcbiAgICBjb25zdCBlbmVteSA9IHN0LmVuZW1pZXNbZW5lbXlJZHhdO1xuICAgIGlmICghZW5lbXkgfHwgZW5lbXkuaHAgPD0gMCkge1xuICAgICAgdGhpcy5ydW5OZXh0RW5lbXlJblF1ZXVlKHByb2cpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIHN0LnR1cm4gPSAnZW5lbXknO1xuICAgIGlmIChlbmVteS5waXBzLmxlbmd0aCA8IDcpIHtcbiAgICAgIGVuZW15LnBpcHMucHVzaCh0aGlzLnJvbGxQaXAoZW5lbXkucG93ZXJQaXBDaGFuY2UpKTtcbiAgICB9XG5cbiAgICBjb25zdCBkZWNrSWRzID0gZW5lbXkuZGVja0lkcyB8fCBFTkVNWV9URU1QTEFURVNbc3QuZW5lbXlUZW1wbGF0ZUlkXT8uZGVja0lkcyB8fCBbJ2VtYmVyX3NwYXJrJ107XG4gICAgY29uc3QgcGxheWFibGUgPSBkZWNrSWRzXG4gICAgICAubWFwKChpZCkgPT4gQ0FSRF9NQVBbaWRdKVxuICAgICAgLmZpbHRlcigoYyk6IGMgaXMgU3BlbGxDYXJkRGVmID0+IEJvb2xlYW4oYykgJiYgdGhpcy5jYW5BZmZvcmRDYXJkKGVuZW15LCBjKSk7XG5cbiAgICBpZiAocGxheWFibGUubGVuZ3RoID09PSAwKSB7XG4gICAgICBzdC5sb2cgPSBgJHtlbmVteS5uYW1lfSBnYXRoZXJzIGFyY2FuZSBlbmVyZ3kuLi5gO1xuICAgICAgdGhpcy5jYi5vblN0YXRlQ2hhbmdlKCk7XG4gICAgICB0aGlzLnNjaGVkdWxlKDAuNjUsICgpID0+IHRoaXMucnVuTmV4dEVuZW15SW5RdWV1ZShwcm9nKSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgcGxheWFibGUuc29ydCgoYSwgYikgPT4gYi5waXBDb3N0IC0gYS5waXBDb3N0KTtcbiAgICBsZXQgY2hvc2VuID0gcGxheWFibGVbMF07XG4gICAgaWYgKGVuZW15LmhwIDwgZW5lbXkubWF4SHAgKiAwLjQ1KSB7XG4gICAgICBjb25zdCBoZWFsT3JXYXJkID0gcGxheWFibGUuZmluZCgoYykgPT4gYy50eXBlID09PSAnaGVhbCcgfHwgYy50eXBlID09PSAnd2FyZCcpO1xuICAgICAgaWYgKGhlYWxPcldhcmQgJiYgTWF0aC5yYW5kb20oKSA8IDAuNTgpIGNob3NlbiA9IGhlYWxPcldhcmQ7XG4gICAgfSBlbHNlIGlmIChNYXRoLnJhbmRvbSgpIDwgMC4zOCAmJiBwbGF5YWJsZS5sZW5ndGggPiAxKSB7XG4gICAgICBjaG9zZW4gPSBwbGF5YWJsZVtNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiBwbGF5YWJsZS5sZW5ndGgpXTtcbiAgICB9XG5cbiAgICB0aGlzLnNwZW5kUGlwcyhlbmVteSwgY2hvc2VuLnBpcENvc3QsIGNob3Nlbi5zY2hvb2wpO1xuICAgIHRoaXMucmVzb2x2ZUVuZW15U3BlbGwoZW5lbXlJZHgsIGVuZW15LCBjaG9zZW4sIHByb2cpO1xuICB9XG5cbiAgcHJpdmF0ZSByZXNvbHZlRW5lbXlTcGVsbChcbiAgICBlbmVteUlkeDogbnVtYmVyLFxuICAgIGNhc3RlcjogQmF0dGxlQ29tYmF0YW50LFxuICAgIGNhcmQ6IFNwZWxsQ2FyZERlZixcbiAgICBwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvblxuICApOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuXG4gICAgY29uc3QgdGFyZ2V0ID0gc3QucGxheWVyO1xuICAgIGNvbnN0IHJvbGwgPSBNYXRoLnJhbmRvbSgpICogMTAwO1xuICAgIGNvbnN0IG1pc3NlZCA9IHJvbGwgPiBjYXJkLmFjY3VyYWN5O1xuXG4gICAgbGV0IGZpbmFsQW1vdW50ID0gMDtcblxuICAgIGlmIChtaXNzZWQpIHtcbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSdzICR7Y2FyZC5uYW1lfSBmaXp6bGVkIWA7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgnZW5lbXknLCBjYXJkLCAwLCB0cnVlLCBlbmVteUlkeCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICdhdHRhY2snKSB7XG4gICAgICBsZXQgZG1nID0gY2FyZC5wb3dlciAqICgxICsgY2FzdGVyLnNwZWxsUG93ZXJQY3QgLyAxMDApO1xuICAgICAgaWYgKGNhc3Rlci5ibGFkZXMubGVuZ3RoID4gMCkge1xuICAgICAgICBjb25zdCBibGFkZSA9IGNhc3Rlci5ibGFkZXMuc2hpZnQoKSE7XG4gICAgICAgIGRtZyAqPSAxICsgYmxhZGUgLyAxMDA7XG4gICAgICB9XG4gICAgICBpZiAodGFyZ2V0LnRyYXBzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgY29uc3QgdHJhcCA9IHRhcmdldC50cmFwcy5zaGlmdCgpITtcbiAgICAgICAgZG1nICo9IDEgKyB0cmFwIC8gMTAwO1xuICAgICAgfVxuICAgICAgaWYgKHRhcmdldC53YXJkcy5sZW5ndGggPiAwKSB7XG4gICAgICAgIGNvbnN0IHdhcmQgPSB0YXJnZXQud2FyZHMuc2hpZnQoKSE7XG4gICAgICAgIGRtZyAqPSAxIC0gd2FyZCAvIDEwMDtcbiAgICAgIH1cbiAgICAgIGRtZyAqPSAxIC0gdGFyZ2V0LmRlZmVuc2VQY3QgLyAxMDA7XG4gICAgICBmaW5hbEFtb3VudCA9IE1hdGgubWF4KDUsIE1hdGgucm91bmQoZG1nKSk7XG4gICAgICB0YXJnZXQuaHAgPSBNYXRoLm1heCgwLCB0YXJnZXQuaHAgLSBmaW5hbEFtb3VudCk7XG4gICAgICBzdC5sb2cgPSBgJHtjYXN0ZXIubmFtZX0gY2FzdHMgJHtjYXJkLm5hbWV9IGZvciAke2ZpbmFsQW1vdW50fSAke1NDSE9PTF9JTkZPW2NhcmQuc2Nob29sXS5uYW1lfSBkYW1hZ2UhYDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KGBzcGVsbF8ke2NhcmQuc2Nob29sID09PSAnYXN0cmFsJyA/ICd0ZW1wZXN0JyA6IGNhcmQuc2Nob29sfWApO1xuICAgICAgdGhpcy5jYi5vbkNhc3RWZngoJ2VuZW15JywgY2FyZCwgZmluYWxBbW91bnQsIGZhbHNlLCBlbmVteUlkeCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICdoZWFsJykge1xuICAgICAgZmluYWxBbW91bnQgPSBNYXRoLnJvdW5kKGNhcmQucG93ZXIgKiAoMSArIGNhc3Rlci5zcGVsbFBvd2VyUGN0IC8gMjAwKSk7XG4gICAgICBjYXN0ZXIuaHAgPSBNYXRoLm1pbihjYXN0ZXIubWF4SHAsIGNhc3Rlci5ocCArIGZpbmFsQW1vdW50KTtcbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSBjYXN0cyAke2NhcmQubmFtZX0sIHJlc3RvcmluZyArJHtmaW5hbEFtb3VudH0gSFAhYDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzcGVsbF92ZXJkYW50Jyk7XG4gICAgICB0aGlzLmNiLm9uQ2FzdFZmeCgnZW5lbXknLCBjYXJkLCBmaW5hbEFtb3VudCwgZmFsc2UsIGVuZW15SWR4KTtcbiAgICB9IGVsc2UgaWYgKGNhcmQudHlwZSA9PT0gJ3dhcmQnKSB7XG4gICAgICBjYXN0ZXIud2FyZHMucHVzaChjYXJkLnBvd2VyKTtcbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSByYWlzZXMgJHtjYXJkLm5hbWV9ICgtJHtjYXJkLnBvd2VyfSUgbmV4dCBpbmNvbWluZyBoaXQpIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdlbmVteScsIGNhcmQsIGNhcmQucG93ZXIsIGZhbHNlLCBlbmVteUlkeCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICdibGFkZScpIHtcbiAgICAgIGNhc3Rlci5ibGFkZXMucHVzaChjYXJkLnBvd2VyKTtcbiAgICAgIHN0LmxvZyA9IGAke2Nhc3Rlci5uYW1lfSB3ZWF2ZXMgJHtjYXJkLm5hbWV9ICgrJHtjYXJkLnBvd2VyfSUgbmV4dCBhdHRhY2spIWA7XG4gICAgICB0aGlzLmNiLm9uUGxheVNmeCgnc2hpZWxkX3dhcmQnKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdlbmVteScsIGNhcmQsIGNhcmQucG93ZXIsIGZhbHNlLCBlbmVteUlkeCk7XG4gICAgfSBlbHNlIGlmIChjYXJkLnR5cGUgPT09ICd0cmFwJykge1xuICAgICAgdGFyZ2V0LnRyYXBzLnB1c2goY2FyZC5wb3dlcik7XG4gICAgICBzdC5sb2cgPSBgJHtjYXN0ZXIubmFtZX0gcGxhY2VzICR7Y2FyZC5uYW1lfSAoKyR7Y2FyZC5wb3dlcn0lIG5leHQgaGl0IG9uIHlvdSkhYDtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdjYXJkX3BsYXknKTtcbiAgICAgIHRoaXMuY2Iub25DYXN0VmZ4KCdlbmVteScsIGNhcmQsIGNhcmQucG93ZXIsIGZhbHNlLCBlbmVteUlkeCk7XG4gICAgfVxuXG4gICAgLy8gQXV0b21hdGljIEVtZXJnZW5jeSBXYXJkIFNoaWVsZCB3aGVuIHBsYXllciBoZWFsdGggZHJvcHMgPD0gMjUlIG9uY2UgcGVyIGJhdHRsZVxuICAgIGlmICghc3QuZW1lcmdlbmN5V2FyZFVzZWQgJiYgdGFyZ2V0LmhwID4gMCAmJiB0YXJnZXQuaHAgLyB0YXJnZXQubWF4SHAgPD0gMC4yNSkge1xuICAgICAgc3QuZW1lcmdlbmN5V2FyZFVzZWQgPSB0cnVlO1xuICAgICAgdGFyZ2V0LndhcmRzLnB1c2goNjUpO1xuICAgICAgc3QubG9nICs9ICcgXHUyNjA1IEVtZXJnZW5jeSBBZWdpcyBXYXJkICgtNjUlKSBhY3RpdmF0ZWQhJztcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdzaGllbGRfd2FyZCcpO1xuICAgIH1cblxuICAgIHByb2cuaHAgPSBzdC5wbGF5ZXIuaHA7XG4gICAgdGhpcy5jYi5vblN0YXRlQ2hhbmdlKCk7XG5cbiAgICBpZiAoc3QucGxheWVyLmhwIDw9IDApIHtcbiAgICAgIHN0LnR1cm4gPSAnZGVmZWF0JztcbiAgICAgIHRoaXMuc2NoZWR1bGUoMC45NSwgKCkgPT4gdGhpcy5maW5pc2hEZWZlYXQocHJvZykpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIHRoaXMuc2NoZWR1bGUoMC45NSwgKCkgPT4gdGhpcy5ydW5OZXh0RW5lbXlJblF1ZXVlKHByb2cpKTtcbiAgfVxuXG4gIHByaXZhdGUgc3RhcnROZXh0UGxheWVyUm91bmQoKTogdm9pZCB7XG4gICAgY29uc3Qgc3QgPSB0aGlzLnN0YXRlO1xuICAgIGlmICghc3QgfHwgIXN0LmFjdGl2ZSkgcmV0dXJuO1xuICAgIHN0LnJvdW5kICs9IDE7XG4gICAgc3QudHVybiA9ICdwbGF5ZXInO1xuXG4gICAgaWYgKHN0LnBsYXllci5waXBzLmxlbmd0aCA8IDcpIHtcbiAgICAgIHN0LnBsYXllci5waXBzLnB1c2godGhpcy5yb2xsUGlwKHN0LnBsYXllci5wb3dlclBpcENoYW5jZSkpO1xuICAgIH1cbiAgICB0aGlzLmRyYXdUb0hhbmQoNSk7XG4gICAgdGhpcy5lbnN1cmVWYWxpZFRhcmdldCgpO1xuICAgIHN0LmxvZyA9IGBSb3VuZCAke3N0LnJvdW5kfSBcdTIwMTQgU2VsZWN0IGEgU3BlbGwgQ2FyZCBmcm9tIHlvdXIgR3JpbW9pcmUhYDtcbiAgICB0aGlzLmNiLm9uUGxheVNmeCgnY2FyZF9kcmF3Jyk7XG4gICAgdGhpcy5jYi5vblN0YXRlQ2hhbmdlKCk7XG4gIH1cblxuICBwcml2YXRlIGZpbmlzaFZpY3RvcnkocHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIGNvbnN0IHRlbXBsYXRlID0gRU5FTVlfVEVNUExBVEVTW3N0LmVuZW15VGVtcGxhdGVJZF0gfHwgRU5FTVlfVEVNUExBVEVTLmNvdXJ0eWFyZF9nb2xlbTtcbiAgICBjb25zdCBzY2FsZU11bHQgPSB0ZW1wbGF0ZS5pc1NjYWxpbmdCb3NzID8gMSArICgoc3Quc2NhbGluZ1RpZXIgfHwgMSkgLSAxKSAqIDAuMjggOiAxO1xuXG4gICAgY29uc3QgeHBHYWluID0gTWF0aC5yb3VuZCh0ZW1wbGF0ZS54cFJld2FyZCAqIHNjYWxlTXVsdCk7XG4gICAgY29uc3QgZ29sZEdhaW4gPSBNYXRoLnJvdW5kKHRlbXBsYXRlLmdvbGRSZXdhcmQgKiBzY2FsZU11bHQpO1xuICAgIGNvbnN0IGVzc0dhaW4gPSBNYXRoLnJvdW5kKHRlbXBsYXRlLmVzc2VuY2VSZXdhcmQgKiBzY2FsZU11bHQpO1xuICAgIGNvbnN0IHBldFhwR2FpbiA9IE1hdGgucm91bmQodGVtcGxhdGUucGV0WHBSZXdhcmQgKiBzY2FsZU11bHQpO1xuXG4gICAgY29uc3QgbGluZXM6IHN0cmluZ1tdID0gW107XG4gICAgcHJvZy5iYXR0bGVzV29uICs9IDE7XG4gICAgcHJvZy54cCArPSB4cEdhaW47XG4gICAgcHJvZy5nb2xkICs9IGdvbGRHYWluO1xuICAgIHByb2cuZXNzZW5jZSArPSBlc3NHYWluO1xuICAgIHByb2cuc2NvcmUgKz0geHBHYWluICogMTAgKyBnb2xkR2FpbiAqIDU7XG5cbiAgICBjb25zdCB0aXRsZU5hbWUgPSBzdC5pc011bHRpRW5lbXkgPyBgJHt0ZW1wbGF0ZS5uYW1lfSAmIE1pbmlvbnNgIDogc3QuZW5lbWllc1swXS5uYW1lO1xuICAgIGxpbmVzLnB1c2goYFZpY3Rvcnkgb3ZlciAke3RpdGxlTmFtZX0hYCk7XG4gICAgbGluZXMucHVzaChgKyR7eHBHYWlufSBYUCBcdTAwQjcgKyR7Z29sZEdhaW59IEdvbGQgXHUwMEI3ICske2Vzc0dhaW59IEFzdHJhbCBFc3NlbmNlYCk7XG5cbiAgICAvLyBQZXQgU25hY2sgZHJvcFxuICAgIGlmICh0ZW1wbGF0ZS5zbmFja0Ryb3BJZCkge1xuICAgICAgY29uc3QgZHJvcENoYW5jZSA9IHRlbXBsYXRlLmlzQm9zcyA/IDEuMCA6IDAuNzI7XG4gICAgICBpZiAoTWF0aC5yYW5kb20oKSA8IGRyb3BDaGFuY2UpIHtcbiAgICAgICAgY29uc3Qgc25hY2tDb3VudCA9IHRlbXBsYXRlLmlzRmluYWxCb3NzID8gMyA6IHRlbXBsYXRlLmlzU2NhbGluZ0Jvc3MgPyAyIDogMTtcbiAgICAgICAgcHJvZy5wZXRTbmFja3NbdGVtcGxhdGUuc25hY2tEcm9wSWRdID0gKHByb2cucGV0U25hY2tzW3RlbXBsYXRlLnNuYWNrRHJvcElkXSB8fCAwKSArIHNuYWNrQ291bnQ7XG4gICAgICAgIGNvbnN0IHNEZWYgPSBQRVRfU05BQ0tfTUFQW3RlbXBsYXRlLnNuYWNrRHJvcElkXTtcbiAgICAgICAgbGluZXMucHVzaChgXHUyNzI2IFBldCBTbmFjayBMb290OiArJHtzbmFja0NvdW50fXggJHtzRGVmLm5hbWV9IWApO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFBldCBYUCAmIExldmVsIFVwXG4gICAgcHJvZy5wZXQueHAgKz0gcGV0WHBHYWluO1xuICAgIGxpbmVzLnB1c2goYENvbXBhbmlvbiAke3Byb2cucGV0Lm5hbWV9IGdhaW5lZCArJHtwZXRYcEdhaW59IFBldCBYUCFgKTtcbiAgICB3aGlsZSAocHJvZy5wZXQueHAgPj0gcHJvZy5wZXQueHBUb05leHQpIHtcbiAgICAgIHByb2cucGV0LnhwIC09IHByb2cucGV0LnhwVG9OZXh0O1xuICAgICAgcHJvZy5wZXQubGV2ZWwgKz0gMTtcbiAgICAgIHByb2cucGV0LnhwVG9OZXh0ID0gTWF0aC5yb3VuZChwcm9nLnBldC54cFRvTmV4dCAqIDEuNDUpO1xuICAgICAgbGluZXMucHVzaChgXHUyNjA1ICR7cHJvZy5wZXQubmFtZX0gcmVhY2hlZCBQZXQgTGV2ZWwgJHtwcm9nLnBldC5sZXZlbH0hICgrSFAsICtTcGVsbCBQb3dlciwgK1Bvd2VyIFBpcCUpYCk7XG4gICAgfVxuXG4gICAgLy8gVW5pcXVlIEJvc3MgU3BlbGwgQ2FyZCBSZXdhcmRzXG4gICAgaWYgKHRlbXBsYXRlLmlzU2NhbGluZ0Jvc3MpIHtcbiAgICAgIHByb2cuc2NhbGluZ0Jvc3Nlc0RlZmVhdGVkID0gKHByb2cuc2NhbGluZ0Jvc3Nlc0RlZmVhdGVkIHx8IDApICsgMTtcbiAgICAgIGNvbnN0IHVubG9ja09yZGVyID0gWydyaXZhbF9lY2xpcHNlJywgJ2FzdHJhbF9zdXBlcm5vdmEnXTtcbiAgICAgIGNvbnN0IHRvVW5sb2NrID0gdW5sb2NrT3JkZXJbTWF0aC5taW4ocHJvZy5zY2FsaW5nQm9zc2VzRGVmZWF0ZWQgLSAxLCB1bmxvY2tPcmRlci5sZW5ndGggLSAxKV07XG4gICAgICBpZiAodG9VbmxvY2sgJiYgIXByb2cudW5sb2NrZWRDYXJkSWRzLmluY2x1ZGVzKHRvVW5sb2NrKSkge1xuICAgICAgICBwcm9nLnVubG9ja2VkQ2FyZElkcy5wdXNoKHRvVW5sb2NrKTtcbiAgICAgICAgcHJvZy5kZWNrQ2FyZElkcy5wdXNoKHRvVW5sb2NrKTtcbiAgICAgICAgY29uc3QgY0RlZiA9IENBUkRfTUFQW3RvVW5sb2NrXTtcbiAgICAgICAgaWYgKGNEZWYpIGxpbmVzLnB1c2goYFx1MjYwNSBVTklRVUUgQk9TUyBTUEVMTCBVTkxPQ0tFRDogJHtjRGVmLm5hbWV9IWApO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh0ZW1wbGF0ZS5pc0ZpbmFsQm9zcykge1xuICAgICAgcHJvZy5maW5hbEJvc3NEZWZlYXRlZCA9IHRydWU7XG4gICAgICBmb3IgKGNvbnN0IGNpZCBvZiB0ZW1wbGF0ZS5yZXdhcmRDYXJkSWRzIHx8IFtdKSB7XG4gICAgICAgIGlmICghcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoY2lkKSkge1xuICAgICAgICAgIHByb2cudW5sb2NrZWRDYXJkSWRzLnB1c2goY2lkKTtcbiAgICAgICAgICBwcm9nLmRlY2tDYXJkSWRzLnB1c2goY2lkKTtcbiAgICAgICAgICBjb25zdCBjRGVmID0gQ0FSRF9NQVBbY2lkXTtcbiAgICAgICAgICBpZiAoY0RlZikgbGluZXMucHVzaChgXHUyNjA1IExFR0VOREFSWSBTT1ZFUkVJR04gU1BFTEwgVU5MT0NLRUQ6ICR7Y0RlZi5uYW1lfSFgKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIEdlYXIgbG9vdCBkcm9wXG4gICAgY29uc3QgdW5vd25lZERyb3BzID0gdGVtcGxhdGUuZHJvcEdlYXJJZHMuZmlsdGVyKChpZCkgPT4gIXByb2cub3duZWRHZWFySWRzLmluY2x1ZGVzKGlkKSk7XG4gICAgaWYgKHVub3duZWREcm9wcy5sZW5ndGggPiAwICYmICh0ZW1wbGF0ZS5pc0Jvc3MgfHwgTWF0aC5yYW5kb20oKSA8IDAuNzIpKSB7XG4gICAgICBjb25zdCBkcm9wSWQgPSB1bm93bmVkRHJvcHNbTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogdW5vd25lZERyb3BzLmxlbmd0aCldO1xuICAgICAgcHJvZy5vd25lZEdlYXJJZHMucHVzaChkcm9wSWQpO1xuICAgICAgY29uc3QgZ2VhciA9IEdFQVJfTUFQW2Ryb3BJZF07XG4gICAgICBpZiAoZ2Vhcikge1xuICAgICAgICBsaW5lcy5wdXNoKGBcdTI3MjYgTG9vdCBEcm9wOiAke2dlYXIubmFtZX0gKCR7Z2Vhci5yYXJpdHl9ICR7Z2Vhci5zbG90fSkhYCk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gUGxheWVyIExldmVsIFVwICYgQXV0b21hdGljIExldmVsLUxvY2tlZCBTcGVsbCBDYXJkIFVubG9ja3NcbiAgICBsZXQgbGV2ZWxlZFVwID0gZmFsc2U7XG4gICAgd2hpbGUgKHByb2cueHAgPj0gcHJvZy54cFRvTmV4dCkge1xuICAgICAgcHJvZy54cCAtPSBwcm9nLnhwVG9OZXh0O1xuICAgICAgcHJvZy5sZXZlbCArPSAxO1xuICAgICAgcHJvZy54cFRvTmV4dCA9IE1hdGgucm91bmQocHJvZy54cFRvTmV4dCAqIDEuNDUpO1xuICAgICAgbGV2ZWxlZFVwID0gdHJ1ZTtcblxuICAgICAgZm9yIChjb25zdCBjIG9mIFNQRUxMX0NBUkRTKSB7XG4gICAgICAgIGlmICghYy51bmxvY2tTb3VyY2UgJiYgYy51bmxvY2tMZXZlbCA8PSBwcm9nLmxldmVsICYmICFwcm9nLnVubG9ja2VkQ2FyZElkcy5pbmNsdWRlcyhjLmlkKSkge1xuICAgICAgICAgIHByb2cudW5sb2NrZWRDYXJkSWRzLnB1c2goYy5pZCk7XG4gICAgICAgICAgbGluZXMucHVzaChgXHUyNzI2IExldmVsICR7cHJvZy5sZXZlbH0gU3BlbGwgVW5sb2NrZWQ6ICR7Yy5uYW1lfSAoJHtTQ0hPT0xfSU5GT1tjLnNjaG9vbF0ubmFtZX0pIWApO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgY29uc3QgdXBkYXRlZFN0YXRzID0gY29tcHV0ZVBsYXllclN0YXRzKHByb2cpO1xuICAgIGlmIChsZXZlbGVkVXApIHtcbiAgICAgIHByb2cuaHAgPSB1cGRhdGVkU3RhdHMubWF4SHA7XG4gICAgICBsaW5lcy5wdXNoKGBcdTI2MDUgTEVWRUwgVVAhIFlvdSBhcmUgbm93IExldmVsICR7cHJvZy5sZXZlbH0gKE1heCBIUCAke3VwZGF0ZWRTdGF0cy5tYXhIcH0pIWApO1xuICAgICAgdGhpcy5jYi5vblBsYXlTZngoJ2xldmVsX3VwJyk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHByb2cuaHAgPSBNYXRoLm1pbih1cGRhdGVkU3RhdHMubWF4SHAsIHByb2cuaHAgKyBNYXRoLnJvdW5kKHVwZGF0ZWRTdGF0cy5tYXhIcCAqIDAuMjUpKTtcbiAgICAgIHRoaXMuY2Iub25QbGF5U2Z4KCdxdWVzdF9jb21wbGV0ZScpO1xuICAgIH1cblxuICAgIC8vIFF1ZXN0IHByb2dyZXNzXG4gICAgZm9yIChjb25zdCBxIG9mIFFVRVNUX0RFRlMpIHtcbiAgICAgIGNvbnN0IHFwID0gcHJvZy5xdWVzdHNbcS5pZF07XG4gICAgICBpZiAocXAgJiYgcXAuc3RhdHVzID09PSAnYWN0aXZlJykge1xuICAgICAgICBpZiAoXG4gICAgICAgICAgKHEub2JqZWN0aXZlVHlwZSA9PT0gJ2RlZmVhdF9lbmVteScgfHwgcS5vYmplY3RpdmVUeXBlID09PSAnZGVmZWF0X2Jvc3MnKSAmJlxuICAgICAgICAgIHEudGFyZ2V0SWQgPT09IHRlbXBsYXRlLmlkXG4gICAgICAgICkge1xuICAgICAgICAgIHFwLmNvdW50ID0gTWF0aC5taW4ocS50YXJnZXRDb3VudCwgcXAuY291bnQgKyAxKTtcbiAgICAgICAgICBpZiAocXAuY291bnQgPj0gcS50YXJnZXRDb3VudCkge1xuICAgICAgICAgICAgcXAuc3RhdHVzID0gJ2NvbXBsZXRlZCc7XG4gICAgICAgICAgICBsaW5lcy5wdXNoKGBcdTI3MTMgUXVlc3QgUmVhZHkgdG8gVHVybiBJbjogJHtxLnRpdGxlfSFgKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBzdC5hY3RpdmUgPSBmYWxzZTtcbiAgICB0aGlzLnN0YXRlID0gbnVsbDtcbiAgICB0aGlzLmNiLm9uQmF0dGxlRmluaXNoZWQodHJ1ZSwgbGluZXMpO1xuICB9XG5cbiAgcHJpdmF0ZSBmaW5pc2hEZWZlYXQocHJvZzogUGxheWVyUHJvZ3Jlc3Npb24pOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIGNvbnN0IHN0YXRzID0gY29tcHV0ZVBsYXllclN0YXRzKHByb2cpO1xuICAgIHByb2cuaHAgPSBzdGF0cy5tYXhIcDtcbiAgICBjb25zdCBsaW5lcyA9IFtcbiAgICAgIGBZb3Ugd2VyZSBvdmVyd2hlbG1lZCBieSAke3N0LmVuZW1pZXNbMF0ubmFtZX0hYCxcbiAgICAgICdUaGUgQXN0cmFsIFNwaXJlIHJldHVybnMgeW91IHNhZmVseSB0byB0aGUgQ291cnR5YXJkIHdpdGggcmVzdG9yZWQgSGVhbHRoLicsXG4gICAgICAnVHJhaW4geW91ciBjb21wYW5pb24gYXQgdGhlIFBldCBQYXZpbGlvbiwgZXF1aXAgc3Ryb25nZXIgZ2Vhciwgb3IgcmVmaW5lIHlvdXIgU3BlbGwgRGVjayBiZWZvcmUgdHJ5aW5nIGFnYWluLicsXG4gICAgXTtcbiAgICBzdC5hY3RpdmUgPSBmYWxzZTtcbiAgICB0aGlzLnN0YXRlID0gbnVsbDtcbiAgICB0aGlzLmNiLm9uQmF0dGxlRmluaXNoZWQoZmFsc2UsIGxpbmVzKTtcbiAgfVxuXG4gIHByaXZhdGUgZHJhd1RvSGFuZCh0YXJnZXRTaXplOiBudW1iZXIpOiB2b2lkIHtcbiAgICBjb25zdCBzdCA9IHRoaXMuc3RhdGU7XG4gICAgaWYgKCFzdCkgcmV0dXJuO1xuICAgIHdoaWxlIChzdC5oYW5kLmxlbmd0aCA8IHRhcmdldFNpemUpIHtcbiAgICAgIGlmIChzdC5kcmF3UGlsZS5sZW5ndGggPT09IDApIHtcbiAgICAgICAgaWYgKHN0LmRpc2NhcmRQaWxlLmxlbmd0aCA9PT0gMCkgYnJlYWs7XG4gICAgICAgIHN0LmRyYXdQaWxlID0gWy4uLnN0LmRpc2NhcmRQaWxlXTtcbiAgICAgICAgc3QuZGlzY2FyZFBpbGUgPSBbXTtcbiAgICAgICAgdGhpcy5zaHVmZmxlKHN0LmRyYXdQaWxlKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IG5leHQgPSBzdC5kcmF3UGlsZS5wb3AoKTtcbiAgICAgIGlmIChuZXh0KSBzdC5oYW5kLnB1c2gobmV4dCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByb2xsUGlwKHBvd2VyQ2hhbmNlOiBudW1iZXIpOiB7IHBvd2VyOiBib29sZWFuIH0ge1xuICAgIHJldHVybiB7IHBvd2VyOiBNYXRoLnJhbmRvbSgpICogMTAwIDwgcG93ZXJDaGFuY2UgfTtcbiAgfVxuXG4gIHByaXZhdGUgc2h1ZmZsZShhcnI6IHN0cmluZ1tdKTogdm9pZCB7XG4gICAgZm9yIChsZXQgaSA9IGFyci5sZW5ndGggLSAxOyBpID4gMDsgaS0tKSB7XG4gICAgICBjb25zdCBqID0gTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogKGkgKyAxKSk7XG4gICAgICBbYXJyW2ldLCBhcnJbal1dID0gW2FycltqXSwgYXJyW2ldXTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHNjaGVkdWxlKGRlbGF5OiBudW1iZXIsIGZuOiAoKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgdGhpcy5hY3Rpb25UaW1lciA9IGRlbGF5O1xuICAgIHRoaXMucGVuZGluZ0FjdGlvbiA9IGZuO1xuICB9XG59XG4iLCAiaW1wb3J0IHsgTWluaWdhbWVJZCwgTWluaWdhbWVSYW5rIH0gZnJvbSAnLi90eXBlcyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgTWluaWdhbWVSZXN1bHQge1xuICBtaW5pZ2FtZUlkOiBNaW5pZ2FtZUlkO1xuICBzY29yZTogbnVtYmVyO1xuICByYW5rOiBNaW5pZ2FtZVJhbms7XG4gIG11bHRpcGxpZXI6IG51bWJlcjtcbiAgc3RhdEZvY3VzOiAncG93ZXInIHwgJ2d1YXJkJyB8ICdjcml0JyB8ICdwaXAnO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIE1pbmlnYW1lTWV0YSB7XG4gIGlkOiBNaW5pZ2FtZUlkO1xuICB0aXRsZTogc3RyaW5nO1xuICBzdWJ0aXRsZTogc3RyaW5nO1xuICBzdGF0Rm9jdXM6ICdwb3dlcicgfCAnZ3VhcmQnIHwgJ2NyaXQnIHwgJ3BpcCc7XG4gIHN0YXRMYWJlbDogc3RyaW5nO1xuICBjb250cm9sc0hpbnQ6IHN0cmluZztcbiAgYWNjZW50OiBzdHJpbmc7XG59XG5cbmV4cG9ydCBjb25zdCBQRVRfTUlOSUdBTUVTOiBNaW5pZ2FtZU1ldGFbXSA9IFtcbiAge1xuICAgIGlkOiAncnVuZV9jYXRjaCcsXG4gICAgdGl0bGU6ICdSdW5lIENhdGNoJyxcbiAgICBzdWJ0aXRsZTogJ0d1aWRlIHlvdXIgZmFtaWxpYXIgdG8gY2F0Y2ggZmFsbGluZyBlbGVtZW50YWwgcnVuZXMgd2hpbGUgZG9kZ2luZyBkYXJrIHZvaWQgc3BhcmtzIScsXG4gICAgc3RhdEZvY3VzOiAncG93ZXInLFxuICAgIHN0YXRMYWJlbDogJytCb251cyBQb3dlciAmIEd1YXJkJyxcbiAgICBjb250cm9sc0hpbnQ6ICdEcmFnIC8gTW91c2Ugb3IgQS9EIC8gQXJyb3dzJyxcbiAgICBhY2NlbnQ6ICcjZmY2YjM1JyxcbiAgfSxcbiAge1xuICAgIGlkOiAnYXN0cmFsX2RhbmNlJyxcbiAgICB0aXRsZTogJ0FzdHJhbCBEYW5jZScsXG4gICAgc3VidGl0bGU6ICdXYXRjaCB0aGUgNCBlbGVtZW50YWwgY3J5c3RhbHMgY2hpbWUsIHRoZW4gbWlycm9yIHRoZSBkYW5jZSBzZXF1ZW5jZSB3aXRoIHlvdXIgZmFtaWxpYXIhJyxcbiAgICBzdGF0Rm9jdXM6ICdwaXAnLFxuICAgIHN0YXRMYWJlbDogJytCb251cyBQaXAgTWFzdGVyeSAmIFBvd2VyJyxcbiAgICBjb250cm9sc0hpbnQ6ICdUYXAgLyBDbGljayBPcmJzIG9yIEtleXMgMVx1MjAxMzQnLFxuICAgIGFjY2VudDogJyNiMzY2ZmYnLFxuICB9LFxuICB7XG4gICAgaWQ6ICd0YXJnZXRfZGFzaCcsXG4gICAgdGl0bGU6ICdUYXJnZXQgRGFzaCcsXG4gICAgc3VidGl0bGU6ICdUYXAgZ2xvd2luZyBhcmNhbmUgcmluZ3MgdG8gZGFzaCB5b3VyIGZhbWlsaWFyIHRocm91Z2ggdGFyZ2V0cyBiZWZvcmUgdGhleSBmYWRlLiBBdm9pZCBtaW5lcyEnLFxuICAgIHN0YXRGb2N1czogJ2NyaXQnLFxuICAgIHN0YXRMYWJlbDogJytCb251cyBDcml0ICYgR3VhcmQnLFxuICAgIGNvbnRyb2xzSGludDogJ0NsaWNrIC8gVGFwIEdsb3dpbmcgVGFyZ2V0cycsXG4gICAgYWNjZW50OiAnIzRjYzlmMCcsXG4gIH0sXG5dO1xuXG5pbnRlcmZhY2UgUGFydGljbGUge1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgdng6IG51bWJlcjtcbiAgdnk6IG51bWJlcjtcbiAgbGlmZTogbnVtYmVyO1xuICBtYXhMaWZlOiBudW1iZXI7XG4gIGNvbG9yOiBzdHJpbmc7XG4gIHNpemU6IG51bWJlcjtcbn1cblxuZXhwb3J0IGNsYXNzIFBldE1pbmlnYW1lUnVubmVyIHtcbiAgcHJpdmF0ZSBjYW52YXM6IEhUTUxDYW52YXNFbGVtZW50O1xuICBwcml2YXRlIGN0eDogQ2FudmFzUmVuZGVyaW5nQ29udGV4dDJEO1xuICBwcml2YXRlIG1pbmlnYW1lSWQ6IE1pbmlnYW1lSWQ7XG4gIHByaXZhdGUgcGV0TmFtZTogc3RyaW5nO1xuICBwcml2YXRlIG9uU2Z4OiAoa2V5OiBzdHJpbmcpID0+IHZvaWQ7XG4gIHByaXZhdGUgb25GaW5pc2g6IChyZXN1bHQ6IE1pbmlnYW1lUmVzdWx0KSA9PiB2b2lkO1xuXG4gIHByaXZhdGUgcmFmSWQ6IG51bWJlciB8IG51bGwgPSBudWxsO1xuICBwcml2YXRlIGxhc3RUaW1lID0gMDtcbiAgcHJpdmF0ZSBkaXNwb3NlZCA9IGZhbHNlO1xuICBwcml2YXRlIGZpbmlzaGVkID0gZmFsc2U7XG5cbiAgcHJpdmF0ZSB3aWR0aCA9IDU2MDtcbiAgcHJpdmF0ZSBoZWlnaHQgPSAzMjA7XG4gIHByaXZhdGUgc2NvcmUgPSAwO1xuICBwcml2YXRlIHRpbWVMZWZ0ID0gMjA7XG4gIHByaXZhdGUgYW5pbVRpbWUgPSAwO1xuICBwcml2YXRlIHBhcnRpY2xlczogUGFydGljbGVbXSA9IFtdO1xuXG4gIC8vIFNoYXJlZCBmYW1pbGlhciBwb3NpdGlvblxuICBwcml2YXRlIHBldFggPSAyODA7XG4gIHByaXZhdGUgcGV0WSA9IDI1MDtcbiAgcHJpdmF0ZSBwZXRUYXJnZXRYID0gMjgwO1xuICBwcml2YXRlIHBldFRhcmdldFkgPSAyNTA7XG4gIHByaXZhdGUga2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuXG4gIC8vIFJ1bmUgQ2F0Y2ggc3RhdGVcbiAgcHJpdmF0ZSBmYWxsaW5nSXRlbXM6IEFycmF5PHtcbiAgICB4OiBudW1iZXI7XG4gICAgeTogbnVtYmVyO1xuICAgIHZ5OiBudW1iZXI7XG4gICAgcjogbnVtYmVyO1xuICAgIGtpbmQ6ICdydW5lJyB8ICdnb2xkJyB8ICdoYXphcmQnO1xuICAgIGNvbG9yOiBzdHJpbmc7XG4gICAgcm90OiBudW1iZXI7XG4gIH0+ID0gW107XG4gIHByaXZhdGUgc3Bhd25UaW1lciA9IDA7XG4gIHByaXZhdGUgc3RyZWFrID0gMDtcblxuICAvLyBBc3RyYWwgRGFuY2Ugc3RhdGVcbiAgcHJpdmF0ZSBkYW5jZU9yYnMgPSBbXG4gICAgeyB4OiAxNDAsIHk6IDExNSwgY29sb3I6ICcjZmY2YjM1JywgbGFiZWw6ICcxJywgZmxhc2g6IDAgfSxcbiAgICB7IHg6IDQyMCwgeTogMTE1LCBjb2xvcjogJyM0Y2M5ZjAnLCBsYWJlbDogJzInLCBmbGFzaDogMCB9LFxuICAgIHsgeDogMTQwLCB5OiAyMzUsIGNvbG9yOiAnI2IzNjZmZicsIGxhYmVsOiAnMycsIGZsYXNoOiAwIH0sXG4gICAgeyB4OiA0MjAsIHk6IDIzNSwgY29sb3I6ICcjNGFkZTgwJywgbGFiZWw6ICc0JywgZmxhc2g6IDAgfSxcbiAgXTtcbiAgcHJpdmF0ZSBkYW5jZVJvdW5kID0gMTtcbiAgcHJpdmF0ZSBkYW5jZVNlcXVlbmNlOiBudW1iZXJbXSA9IFtdO1xuICBwcml2YXRlIGRhbmNlU2hvd0lkeCA9IDA7XG4gIHByaXZhdGUgZGFuY2VTaG93VGltZXIgPSAwLjc7XG4gIHByaXZhdGUgZGFuY2VQaGFzZTogJ3Nob3dpbmcnIHwgJ2lucHV0JyB8ICdzdWNjZXNzJyA9ICdzaG93aW5nJztcbiAgcHJpdmF0ZSBkYW5jZUlucHV0SWR4ID0gMDtcbiAgcHJpdmF0ZSBkYW5jZU1pc3Rha2VzID0gMDtcbiAgcHJpdmF0ZSBkYW5jZUJhbm5lciA9ICdXYXRjaCB0aGUgcnVuZXMuLi4nO1xuXG4gIC8vIFRhcmdldCBEYXNoIHN0YXRlXG4gIHByaXZhdGUgZGFzaFRhcmdldHM6IEFycmF5PHtcbiAgICB4OiBudW1iZXI7XG4gICAgeTogbnVtYmVyO1xuICAgIHI6IG51bWJlcjtcbiAgICBsaWZlOiBudW1iZXI7XG4gICAgbWF4TGlmZTogbnVtYmVyO1xuICAgIGlzTWluZTogYm9vbGVhbjtcbiAgICBjb2xvcjogc3RyaW5nO1xuICB9PiA9IFtdO1xuICBwcml2YXRlIGRhc2hTcGF3blRpbWVyID0gMDtcbiAgcHJpdmF0ZSBkYXNoVHJhaWw6IEFycmF5PHsgeDogbnVtYmVyOyB5OiBudW1iZXI7IGFscGhhOiBudW1iZXIgfT4gPSBbXTtcblxuICAvLyBCb3VuZCBldmVudCBsaXN0ZW5lcnMgZm9yIGNsZWFuIHRlYXJkb3duXG4gIHByaXZhdGUgYm91bmRLZXlEb3duOiAoZTogS2V5Ym9hcmRFdmVudCkgPT4gdm9pZDtcbiAgcHJpdmF0ZSBib3VuZEtleVVwOiAoZTogS2V5Ym9hcmRFdmVudCkgPT4gdm9pZDtcbiAgcHJpdmF0ZSBib3VuZFBvaW50ZXJNb3ZlOiAoZTogUG9pbnRlckV2ZW50KSA9PiB2b2lkO1xuICBwcml2YXRlIGJvdW5kUG9pbnRlckRvd246IChlOiBQb2ludGVyRXZlbnQpID0+IHZvaWQ7XG5cbiAgY29uc3RydWN0b3IoXG4gICAgY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCxcbiAgICBtaW5pZ2FtZUlkOiBNaW5pZ2FtZUlkLFxuICAgIHBldE5hbWU6IHN0cmluZyxcbiAgICBvblNmeDogKGtleTogc3RyaW5nKSA9PiB2b2lkLFxuICAgIG9uRmluaXNoOiAocmVzdWx0OiBNaW5pZ2FtZVJlc3VsdCkgPT4gdm9pZFxuICApIHtcbiAgICB0aGlzLmNhbnZhcyA9IGNhbnZhcztcbiAgICB0aGlzLmN0eCA9IGNhbnZhcy5nZXRDb250ZXh0KCcyZCcpITtcbiAgICB0aGlzLm1pbmlnYW1lSWQgPSBtaW5pZ2FtZUlkO1xuICAgIHRoaXMucGV0TmFtZSA9IHBldE5hbWU7XG4gICAgdGhpcy5vblNmeCA9IG9uU2Z4O1xuICAgIHRoaXMub25GaW5pc2ggPSBvbkZpbmlzaDtcblxuICAgIHRoaXMuY2FudmFzLndpZHRoID0gdGhpcy53aWR0aDtcbiAgICB0aGlzLmNhbnZhcy5oZWlnaHQgPSB0aGlzLmhlaWdodDtcblxuICAgIHRoaXMuYm91bmRLZXlEb3duID0gKGUpID0+IHRoaXMuaGFuZGxlS2V5RG93bihlKTtcbiAgICB0aGlzLmJvdW5kS2V5VXAgPSAoZSkgPT4gdGhpcy5rZXlzLmRlbGV0ZShlLmNvZGUpO1xuICAgIHRoaXMuYm91bmRQb2ludGVyTW92ZSA9IChlKSA9PiB0aGlzLmhhbmRsZVBvaW50ZXJNb3ZlKGUpO1xuICAgIHRoaXMuYm91bmRQb2ludGVyRG93biA9IChlKSA9PiB0aGlzLmhhbmRsZVBvaW50ZXJEb3duKGUpO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCB0aGlzLmJvdW5kS2V5RG93bik7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleXVwJywgdGhpcy5ib3VuZEtleVVwKTtcbiAgICB0aGlzLmNhbnZhcy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIHRoaXMuYm91bmRQb2ludGVyTW92ZSk7XG4gICAgdGhpcy5jYW52YXMuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLmJvdW5kUG9pbnRlckRvd24pO1xuXG4gICAgdGhpcy5pbml0R2FtZSgpO1xuICAgIHRoaXMubGFzdFRpbWUgPSBwZXJmb3JtYW5jZS5ub3coKTtcbiAgICB0aGlzLnJhZklkID0gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCh0KSA9PiB0aGlzLmxvb3AodCkpO1xuICB9XG5cbiAgcHVibGljIGRpc3Bvc2UoKTogdm9pZCB7XG4gICAgdGhpcy5kaXNwb3NlZCA9IHRydWU7XG4gICAgaWYgKHRoaXMucmFmSWQgIT09IG51bGwpIGNhbmNlbEFuaW1hdGlvbkZyYW1lKHRoaXMucmFmSWQpO1xuICAgIHdpbmRvdy5yZW1vdmVFdmVudExpc3RlbmVyKCdrZXlkb3duJywgdGhpcy5ib3VuZEtleURvd24pO1xuICAgIHdpbmRvdy5yZW1vdmVFdmVudExpc3RlbmVyKCdrZXl1cCcsIHRoaXMuYm91bmRLZXlVcCk7XG4gICAgdGhpcy5jYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcm1vdmUnLCB0aGlzLmJvdW5kUG9pbnRlck1vdmUpO1xuICAgIHRoaXMuY2FudmFzLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgdGhpcy5ib3VuZFBvaW50ZXJEb3duKTtcbiAgfVxuXG4gIHByaXZhdGUgaW5pdEdhbWUoKTogdm9pZCB7XG4gICAgdGhpcy5zY29yZSA9IDA7XG4gICAgdGhpcy5wYXJ0aWNsZXMgPSBbXTtcbiAgICBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAncnVuZV9jYXRjaCcpIHtcbiAgICAgIHRoaXMudGltZUxlZnQgPSAyMDtcbiAgICAgIHRoaXMucGV0WCA9IHRoaXMud2lkdGggLyAyO1xuICAgICAgdGhpcy5wZXRZID0gdGhpcy5oZWlnaHQgLSA0NjtcbiAgICAgIHRoaXMucGV0VGFyZ2V0WCA9IHRoaXMucGV0WDtcbiAgICAgIHRoaXMuZmFsbGluZ0l0ZW1zID0gW107XG4gICAgICB0aGlzLnNwYXduVGltZXIgPSAwLjI1O1xuICAgICAgdGhpcy5zdHJlYWsgPSAwO1xuICAgIH0gZWxzZSBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAnYXN0cmFsX2RhbmNlJykge1xuICAgICAgdGhpcy50aW1lTGVmdCA9IDM1O1xuICAgICAgdGhpcy5wZXRYID0gdGhpcy53aWR0aCAvIDI7XG4gICAgICB0aGlzLnBldFkgPSB0aGlzLmhlaWdodCAvIDIgKyAxMjtcbiAgICAgIHRoaXMucGV0VGFyZ2V0WCA9IHRoaXMucGV0WDtcbiAgICAgIHRoaXMucGV0VGFyZ2V0WSA9IHRoaXMucGV0WTtcbiAgICAgIHRoaXMuZGFuY2VSb3VuZCA9IDE7XG4gICAgICB0aGlzLmRhbmNlTWlzdGFrZXMgPSAwO1xuICAgICAgdGhpcy5zdGFydERhbmNlUm91bmQoMSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMudGltZUxlZnQgPSAxODtcbiAgICAgIHRoaXMucGV0WCA9IHRoaXMud2lkdGggLyAyO1xuICAgICAgdGhpcy5wZXRZID0gdGhpcy5oZWlnaHQgLyAyO1xuICAgICAgdGhpcy5wZXRUYXJnZXRYID0gdGhpcy5wZXRYO1xuICAgICAgdGhpcy5wZXRUYXJnZXRZID0gdGhpcy5wZXRZO1xuICAgICAgdGhpcy5kYXNoVGFyZ2V0cyA9IFtdO1xuICAgICAgdGhpcy5kYXNoVHJhaWwgPSBbXTtcbiAgICAgIHRoaXMuZGFzaFNwYXduVGltZXIgPSAwLjI7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGFydERhbmNlUm91bmQocm91bmQ6IG51bWJlcik6IHZvaWQge1xuICAgIHRoaXMuZGFuY2VSb3VuZCA9IHJvdW5kO1xuICAgIGNvbnN0IGxlbiA9IDIgKyByb3VuZDsgLy8gUm91bmQgMTogMywgUm91bmQgMjogNCwgUm91bmQgMzogNVxuICAgIHRoaXMuZGFuY2VTZXF1ZW5jZSA9IFtdO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGVuOyBpKyspIHtcbiAgICAgIHRoaXMuZGFuY2VTZXF1ZW5jZS5wdXNoKE1hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIDQpKTtcbiAgICB9XG4gICAgdGhpcy5kYW5jZVBoYXNlID0gJ3Nob3dpbmcnO1xuICAgIHRoaXMuZGFuY2VTaG93SWR4ID0gMDtcbiAgICB0aGlzLmRhbmNlU2hvd1RpbWVyID0gMC41NTtcbiAgICB0aGlzLmRhbmNlSW5wdXRJZHggPSAwO1xuICAgIHRoaXMuZGFuY2VCYW5uZXIgPSBgUm91bmQgJHtyb3VuZH0vMyBcdTIwMTQgV2F0Y2ggdGhlIHNlcXVlbmNlIWA7XG4gICAgdGhpcy5wZXRUYXJnZXRYID0gdGhpcy53aWR0aCAvIDI7XG4gICAgdGhpcy5wZXRUYXJnZXRZID0gdGhpcy5oZWlnaHQgLyAyICsgMTI7XG4gIH1cblxuICBwcml2YXRlIGdldENhbnZhc0Nvb3JkcyhlOiBQb2ludGVyRXZlbnQpOiB7IHg6IG51bWJlcjsgeTogbnVtYmVyIH0ge1xuICAgIGNvbnN0IHJlY3QgPSB0aGlzLmNhbnZhcy5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICByZXR1cm4ge1xuICAgICAgeDogKChlLmNsaWVudFggLSByZWN0LmxlZnQpIC8gTWF0aC5tYXgoMSwgcmVjdC53aWR0aCkpICogdGhpcy53aWR0aCxcbiAgICAgIHk6ICgoZS5jbGllbnRZIC0gcmVjdC50b3ApIC8gTWF0aC5tYXgoMSwgcmVjdC5oZWlnaHQpKSAqIHRoaXMuaGVpZ2h0LFxuICAgIH07XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZUtleURvd24oZTogS2V5Ym9hcmRFdmVudCk6IHZvaWQge1xuICAgIHRoaXMua2V5cy5hZGQoZS5jb2RlKTtcbiAgICBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAnYXN0cmFsX2RhbmNlJyAmJiB0aGlzLmRhbmNlUGhhc2UgPT09ICdpbnB1dCcpIHtcbiAgICAgIGlmIChlLmNvZGUgPT09ICdEaWdpdDEnKSB0aGlzLnRyaWdnZXJEYW5jZU9yYigwKTtcbiAgICAgIGVsc2UgaWYgKGUuY29kZSA9PT0gJ0RpZ2l0MicpIHRoaXMudHJpZ2dlckRhbmNlT3JiKDEpO1xuICAgICAgZWxzZSBpZiAoZS5jb2RlID09PSAnRGlnaXQzJykgdGhpcy50cmlnZ2VyRGFuY2VPcmIoMik7XG4gICAgICBlbHNlIGlmIChlLmNvZGUgPT09ICdEaWdpdDQnKSB0aGlzLnRyaWdnZXJEYW5jZU9yYigzKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZVBvaW50ZXJNb3ZlKGU6IFBvaW50ZXJFdmVudCk6IHZvaWQge1xuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgY29uc3QgcG9zID0gdGhpcy5nZXRDYW52YXNDb29yZHMoZSk7XG4gICAgICB0aGlzLnBldFRhcmdldFggPSBNYXRoLm1heCgzMiwgTWF0aC5taW4odGhpcy53aWR0aCAtIDMyLCBwb3MueCkpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgaGFuZGxlUG9pbnRlckRvd24oZTogUG9pbnRlckV2ZW50KTogdm9pZCB7XG4gICAgaWYgKHRoaXMuZmluaXNoZWQpIHJldHVybjtcbiAgICBjb25zdCBwb3MgPSB0aGlzLmdldENhbnZhc0Nvb3JkcyhlKTtcblxuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgdGhpcy5wZXRUYXJnZXRYID0gTWF0aC5tYXgoMzIsIE1hdGgubWluKHRoaXMud2lkdGggLSAzMiwgcG9zLngpKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ2FzdHJhbF9kYW5jZScgJiYgdGhpcy5kYW5jZVBoYXNlID09PSAnaW5wdXQnKSB7XG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRoaXMuZGFuY2VPcmJzLmxlbmd0aDsgaSsrKSB7XG4gICAgICAgIGNvbnN0IG9yYiA9IHRoaXMuZGFuY2VPcmJzW2ldO1xuICAgICAgICBpZiAoTWF0aC5oeXBvdChwb3MueCAtIG9yYi54LCBwb3MueSAtIG9yYi55KSA8PSA0NCkge1xuICAgICAgICAgIHRoaXMudHJpZ2dlckRhbmNlT3JiKGkpO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfSBlbHNlIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICd0YXJnZXRfZGFzaCcpIHtcbiAgICAgIHRoaXMuaGFuZGxlRGFzaFRhcChwb3MueCwgcG9zLnkpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgdHJpZ2dlckRhbmNlT3JiKG9yYklkeDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3Qgb3JiID0gdGhpcy5kYW5jZU9yYnNbb3JiSWR4XTtcbiAgICBvcmIuZmxhc2ggPSAwLjQ1O1xuICAgIHRoaXMucGV0VGFyZ2V0WCA9IG9yYi54O1xuICAgIHRoaXMucGV0VGFyZ2V0WSA9IG9yYi55O1xuXG4gICAgaWYgKHRoaXMuZGFuY2VTZXF1ZW5jZVt0aGlzLmRhbmNlSW5wdXRJZHhdID09PSBvcmJJZHgpIHtcbiAgICAgIHRoaXMuc2NvcmUgKz0gMjI7XG4gICAgICB0aGlzLnNwYXduUGFydGljbGVzKG9yYi54LCBvcmIueSwgb3JiLmNvbG9yLCAxNCk7XG4gICAgICB0aGlzLm9uU2Z4KCdzaGFyZF9waWNrdXAnKTtcbiAgICAgIHRoaXMuZGFuY2VJbnB1dElkeCsrO1xuICAgICAgaWYgKHRoaXMuZGFuY2VJbnB1dElkeCA+PSB0aGlzLmRhbmNlU2VxdWVuY2UubGVuZ3RoKSB7XG4gICAgICAgIHRoaXMuc2NvcmUgKz0gMzUgKiB0aGlzLmRhbmNlUm91bmQ7XG4gICAgICAgIHRoaXMub25TZngoJ2xldmVsX3VwJyk7XG4gICAgICAgIGlmICh0aGlzLmRhbmNlUm91bmQgPj0gMykge1xuICAgICAgICAgIHRoaXMuc2NvcmUgKz0gTWF0aC5yb3VuZCh0aGlzLnRpbWVMZWZ0ICogMik7XG4gICAgICAgICAgdGhpcy5maW5pc2hHYW1lKCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5kYW5jZVBoYXNlID0gJ3N1Y2Nlc3MnO1xuICAgICAgICAgIHRoaXMuZGFuY2VCYW5uZXIgPSAnTWFnbmlmaWNlbnQhIE5leHQgcm91bmQuLi4nO1xuICAgICAgICAgIHRoaXMuZGFuY2VTaG93VGltZXIgPSAwLjg1O1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuZGFuY2VNaXN0YWtlcysrO1xuICAgICAgdGhpcy5zY29yZSA9IE1hdGgubWF4KDAsIHRoaXMuc2NvcmUgLSAxNSk7XG4gICAgICB0aGlzLnNwYXduUGFydGljbGVzKG9yYi54LCBvcmIueSwgJyNlZjQ0NDQnLCAxNCk7XG4gICAgICB0aGlzLm9uU2Z4KCdoaXRfaW1wYWN0Jyk7XG4gICAgICB0aGlzLmRhbmNlQmFubmVyID0gJ09vcHMhIFdhdGNoIGNsb3NlbHkgYWdhaW4uLi4nO1xuICAgICAgdGhpcy5kYW5jZVBoYXNlID0gJ3Nob3dpbmcnO1xuICAgICAgdGhpcy5kYW5jZVNob3dJZHggPSAwO1xuICAgICAgdGhpcy5kYW5jZVNob3dUaW1lciA9IDAuNzU7XG4gICAgICB0aGlzLmRhbmNlSW5wdXRJZHggPSAwO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgaGFuZGxlRGFzaFRhcCh4OiBudW1iZXIsIHk6IG51bWJlcik6IHZvaWQge1xuICAgIGxldCBoaXRJbmRleCA9IC0xO1xuICAgIGZvciAobGV0IGkgPSB0aGlzLmRhc2hUYXJnZXRzLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICBjb25zdCB0ID0gdGhpcy5kYXNoVGFyZ2V0c1tpXTtcbiAgICAgIGlmIChNYXRoLmh5cG90KHggLSB0LngsIHkgLSB0LnkpIDw9IHQuciArIDE0KSB7XG4gICAgICAgIGhpdEluZGV4ID0gaTtcbiAgICAgICAgYnJlYWs7XG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGhpdEluZGV4ID49IDApIHtcbiAgICAgIGNvbnN0IHQgPSB0aGlzLmRhc2hUYXJnZXRzLnNwbGljZShoaXRJbmRleCwgMSlbMF07XG4gICAgICAvLyBBZGQgZGFzaCB0cmFpbCBmcm9tIGN1cnJlbnQgcGV0IHBvcyB0byB0YXJnZXRcbiAgICAgIGZvciAobGV0IHMgPSAwOyBzIDwgNjsgcysrKSB7XG4gICAgICAgIGNvbnN0IGYgPSBzIC8gNjtcbiAgICAgICAgdGhpcy5kYXNoVHJhaWwucHVzaCh7XG4gICAgICAgICAgeDogdGhpcy5wZXRYICsgKHQueCAtIHRoaXMucGV0WCkgKiBmLFxuICAgICAgICAgIHk6IHRoaXMucGV0WSArICh0LnkgLSB0aGlzLnBldFkpICogZixcbiAgICAgICAgICBhbHBoYTogMC45IC0gZiAqIDAuNCxcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgICB0aGlzLnBldFggPSB0Lng7XG4gICAgICB0aGlzLnBldFkgPSB0Lnk7XG4gICAgICB0aGlzLnBldFRhcmdldFggPSB0Lng7XG4gICAgICB0aGlzLnBldFRhcmdldFkgPSB0Lnk7XG5cbiAgICAgIGlmICh0LmlzTWluZSkge1xuICAgICAgICB0aGlzLnNjb3JlID0gTWF0aC5tYXgoMCwgdGhpcy5zY29yZSAtIDIwKTtcbiAgICAgICAgdGhpcy5zcGF3blBhcnRpY2xlcyh0LngsIHQueSwgJyNlZjQ0NDQnLCAxOCk7XG4gICAgICAgIHRoaXMub25TZngoJ2hpdF9pbXBhY3QnKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGNvbnN0IHNwZWVkQm9udXMgPSBNYXRoLnJvdW5kKCh0LmxpZmUgLyB0Lm1heExpZmUpICogMTIpO1xuICAgICAgICB0aGlzLnNjb3JlICs9IDE4ICsgc3BlZWRCb251cztcbiAgICAgICAgdGhpcy5zcGF3blBhcnRpY2xlcyh0LngsIHQueSwgdC5jb2xvciwgMTgpO1xuICAgICAgICB0aGlzLm9uU2Z4KCdzaGFyZF9waWNrdXAnKTtcbiAgICAgIH1cbiAgICB9IGVsc2Uge1xuICAgICAgLy8gR2VudGxlIGZseSB0b3dhcmQgdGFwXG4gICAgICB0aGlzLnBldFRhcmdldFggPSBNYXRoLm1heCgyOCwgTWF0aC5taW4odGhpcy53aWR0aCAtIDI4LCB4KSk7XG4gICAgICB0aGlzLnBldFRhcmdldFkgPSBNYXRoLm1heCg1NCwgTWF0aC5taW4odGhpcy5oZWlnaHQgLSAyOCwgeSkpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25QYXJ0aWNsZXMoeDogbnVtYmVyLCB5OiBudW1iZXIsIGNvbG9yOiBzdHJpbmcsIGNvdW50OiBudW1iZXIpOiB2b2lkIHtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGNvdW50OyBpKyspIHtcbiAgICAgIGNvbnN0IGFuZyA9IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMjtcbiAgICAgIGNvbnN0IHNwZCA9IDQ1ICsgTWF0aC5yYW5kb20oKSAqIDEyMDtcbiAgICAgIHRoaXMucGFydGljbGVzLnB1c2goe1xuICAgICAgICB4LFxuICAgICAgICB5LFxuICAgICAgICB2eDogTWF0aC5jb3MoYW5nKSAqIHNwZCxcbiAgICAgICAgdnk6IE1hdGguc2luKGFuZykgKiBzcGQsXG4gICAgICAgIGxpZmU6IDAuNDUgKyBNYXRoLnJhbmRvbSgpICogMC4zLFxuICAgICAgICBtYXhMaWZlOiAwLjc1LFxuICAgICAgICBjb2xvcixcbiAgICAgICAgc2l6ZTogMi41ICsgTWF0aC5yYW5kb20oKSAqIDMuNSxcbiAgICAgIH0pO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgbG9vcChub3c6IG51bWJlcik6IHZvaWQge1xuICAgIGlmICh0aGlzLmRpc3Bvc2VkKSByZXR1cm47XG4gICAgY29uc3QgZHQgPSBNYXRoLm1pbigwLjA1LCAobm93IC0gdGhpcy5sYXN0VGltZSkgLyAxMDAwKTtcbiAgICB0aGlzLmxhc3RUaW1lID0gbm93O1xuICAgIHRoaXMuYW5pbVRpbWUgKz0gZHQ7XG5cbiAgICBpZiAoIXRoaXMuZmluaXNoZWQpIHtcbiAgICAgIHRoaXMudXBkYXRlKGR0KTtcbiAgICB9XG4gICAgdGhpcy5yZW5kZXIoKTtcblxuICAgIGlmICghdGhpcy5kaXNwb3NlZCAmJiAhdGhpcy5maW5pc2hlZCkge1xuICAgICAgdGhpcy5yYWZJZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSgodCkgPT4gdGhpcy5sb29wKHQpKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZShkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgdGhpcy50aW1lTGVmdCA9IE1hdGgubWF4KDAsIHRoaXMudGltZUxlZnQgLSBkdCk7XG4gICAgaWYgKHRoaXMudGltZUxlZnQgPD0gMCkge1xuICAgICAgdGhpcy5maW5pc2hHYW1lKCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gVXBkYXRlIHBhcnRpY2xlc1xuICAgIGZvciAobGV0IGkgPSB0aGlzLnBhcnRpY2xlcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgcCA9IHRoaXMucGFydGljbGVzW2ldO1xuICAgICAgcC5saWZlIC09IGR0O1xuICAgICAgaWYgKHAubGlmZSA8PSAwKSB7XG4gICAgICAgIHRoaXMucGFydGljbGVzLnNwbGljZShpLCAxKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHAueCArPSBwLnZ4ICogZHQ7XG4gICAgICAgIHAueSArPSBwLnZ5ICogZHQ7XG4gICAgICAgIHAudnggKj0gMC45NjtcbiAgICAgICAgcC52eSAqPSAwLjk2O1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgdGhpcy51cGRhdGVSdW5lQ2F0Y2goZHQpO1xuICAgIH0gZWxzZSBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAnYXN0cmFsX2RhbmNlJykge1xuICAgICAgdGhpcy51cGRhdGVBc3RyYWxEYW5jZShkdCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMudXBkYXRlVGFyZ2V0RGFzaChkdCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB1cGRhdGVSdW5lQ2F0Y2goZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IG1vdmVTcGQgPSAzNDA7XG4gICAgaWYgKHRoaXMua2V5cy5oYXMoJ0tleUEnKSB8fCB0aGlzLmtleXMuaGFzKCdBcnJvd0xlZnQnKSkge1xuICAgICAgdGhpcy5wZXRUYXJnZXRYID0gTWF0aC5tYXgoMzIsIHRoaXMucGV0VGFyZ2V0WCAtIG1vdmVTcGQgKiBkdCk7XG4gICAgfVxuICAgIGlmICh0aGlzLmtleXMuaGFzKCdLZXlEJykgfHwgdGhpcy5rZXlzLmhhcygnQXJyb3dSaWdodCcpKSB7XG4gICAgICB0aGlzLnBldFRhcmdldFggPSBNYXRoLm1pbih0aGlzLndpZHRoIC0gMzIsIHRoaXMucGV0VGFyZ2V0WCArIG1vdmVTcGQgKiBkdCk7XG4gICAgfVxuICAgIHRoaXMucGV0WCArPSAodGhpcy5wZXRUYXJnZXRYIC0gdGhpcy5wZXRYKSAqIE1hdGgubWluKDEsIGR0ICogMTUpO1xuXG4gICAgdGhpcy5zcGF3blRpbWVyIC09IGR0O1xuICAgIGlmICh0aGlzLnNwYXduVGltZXIgPD0gMCkge1xuICAgICAgdGhpcy5zcGF3blRpbWVyID0gMC40MiArIE1hdGgucmFuZG9tKCkgKiAwLjI4O1xuICAgICAgY29uc3Qgcm9sbCA9IE1hdGgucmFuZG9tKCk7XG4gICAgICBjb25zdCBraW5kID0gcm9sbCA8IDAuMjQgPyAnaGF6YXJkJyA6IHJvbGwgPCAwLjQyID8gJ2dvbGQnIDogJ3J1bmUnO1xuICAgICAgY29uc3QgY29sb3JzID0gWycjNGNjOWYwJywgJyM0YWRlODAnLCAnI2IzNjZmZicsICcjZmY2YjM1J107XG4gICAgICB0aGlzLmZhbGxpbmdJdGVtcy5wdXNoKHtcbiAgICAgICAgeDogMzQgKyBNYXRoLnJhbmRvbSgpICogKHRoaXMud2lkdGggLSA2OCksXG4gICAgICAgIHk6IC0xOCxcbiAgICAgICAgdnk6IGtpbmQgPT09ICdnb2xkJyA/IDE3NSA6IGtpbmQgPT09ICdoYXphcmQnID8gMTU1IDogMTM1ICsgTWF0aC5yYW5kb20oKSAqIDQwLFxuICAgICAgICByOiBraW5kID09PSAnZ29sZCcgPyAxNCA6IDE2LFxuICAgICAgICBraW5kLFxuICAgICAgICBjb2xvcjoga2luZCA9PT0gJ2hhemFyZCcgPyAnI2VmNDQ0NCcgOiBraW5kID09PSAnZ29sZCcgPyAnI2Y0Y2M2YycgOiBjb2xvcnNbTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogY29sb3JzLmxlbmd0aCldLFxuICAgICAgICByb3Q6IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMixcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIGZvciAobGV0IGkgPSB0aGlzLmZhbGxpbmdJdGVtcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgaXQgPSB0aGlzLmZhbGxpbmdJdGVtc1tpXTtcbiAgICAgIGl0LnkgKz0gaXQudnkgKiBkdDtcbiAgICAgIGl0LnJvdCArPSBkdCAqIDIuNTtcblxuICAgICAgY29uc3QgZGlzdCA9IE1hdGguaHlwb3QoaXQueCAtIHRoaXMucGV0WCwgaXQueSAtIHRoaXMucGV0WSk7XG4gICAgICBpZiAoZGlzdCA8IGl0LnIgKyAyNCkge1xuICAgICAgICBpZiAoaXQua2luZCA9PT0gJ2hhemFyZCcpIHtcbiAgICAgICAgICB0aGlzLnN0cmVhayA9IDA7XG4gICAgICAgICAgdGhpcy5zY29yZSA9IE1hdGgubWF4KDAsIHRoaXMuc2NvcmUgLSAxNSk7XG4gICAgICAgICAgdGhpcy5zcGF3blBhcnRpY2xlcyhpdC54LCBpdC55LCAnI2VmNDQ0NCcsIDE2KTtcbiAgICAgICAgICB0aGlzLm9uU2Z4KCdoaXRfaW1wYWN0Jyk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5zdHJlYWsrKztcbiAgICAgICAgICBjb25zdCBiYXNlID0gaXQua2luZCA9PT0gJ2dvbGQnID8gMjQgOiAxMjtcbiAgICAgICAgICBjb25zdCBib251cyA9IE1hdGgubWluKDE4LCBNYXRoLmZsb29yKHRoaXMuc3RyZWFrIC8gMikgKiAzKTtcbiAgICAgICAgICB0aGlzLnNjb3JlICs9IGJhc2UgKyBib251cztcbiAgICAgICAgICB0aGlzLnNwYXduUGFydGljbGVzKGl0LngsIGl0LnksIGl0LmNvbG9yLCAxNCk7XG4gICAgICAgICAgdGhpcy5vblNmeCgnc2hhcmRfcGlja3VwJyk7XG4gICAgICAgIH1cbiAgICAgICAgdGhpcy5mYWxsaW5nSXRlbXMuc3BsaWNlKGksIDEpO1xuICAgICAgfSBlbHNlIGlmIChpdC55ID4gdGhpcy5oZWlnaHQgKyAyNCkge1xuICAgICAgICB0aGlzLmZhbGxpbmdJdGVtcy5zcGxpY2UoaSwgMSk7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB1cGRhdGVBc3RyYWxEYW5jZShkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgdGhpcy5wZXRYICs9ICh0aGlzLnBldFRhcmdldFggLSB0aGlzLnBldFgpICogTWF0aC5taW4oMSwgZHQgKiAxMCk7XG4gICAgdGhpcy5wZXRZICs9ICh0aGlzLnBldFRhcmdldFkgLSB0aGlzLnBldFkpICogTWF0aC5taW4oMSwgZHQgKiAxMCk7XG5cbiAgICBmb3IgKGNvbnN0IG9yYiBvZiB0aGlzLmRhbmNlT3Jicykge1xuICAgICAgaWYgKG9yYi5mbGFzaCA+IDApIG9yYi5mbGFzaCA9IE1hdGgubWF4KDAsIG9yYi5mbGFzaCAtIGR0KTtcbiAgICB9XG5cbiAgICBpZiAodGhpcy5kYW5jZVBoYXNlID09PSAnc2hvd2luZycpIHtcbiAgICAgIHRoaXMuZGFuY2VTaG93VGltZXIgLT0gZHQ7XG4gICAgICBpZiAodGhpcy5kYW5jZVNob3dUaW1lciA8PSAwKSB7XG4gICAgICAgIGlmICh0aGlzLmRhbmNlU2hvd0lkeCA8IHRoaXMuZGFuY2VTZXF1ZW5jZS5sZW5ndGgpIHtcbiAgICAgICAgICBjb25zdCBvcmJJZHggPSB0aGlzLmRhbmNlU2VxdWVuY2VbdGhpcy5kYW5jZVNob3dJZHhdO1xuICAgICAgICAgIGNvbnN0IG9yYiA9IHRoaXMuZGFuY2VPcmJzW29yYklkeF07XG4gICAgICAgICAgb3JiLmZsYXNoID0gMC41O1xuICAgICAgICAgIHRoaXMucGV0VGFyZ2V0WCA9IG9yYi54O1xuICAgICAgICAgIHRoaXMucGV0VGFyZ2V0WSA9IG9yYi55O1xuICAgICAgICAgIHRoaXMuc3Bhd25QYXJ0aWNsZXMob3JiLngsIG9yYi55LCBvcmIuY29sb3IsIDEwKTtcbiAgICAgICAgICB0aGlzLm9uU2Z4KCdjYXJkX2RyYXcnKTtcbiAgICAgICAgICB0aGlzLmRhbmNlU2hvd0lkeCsrO1xuICAgICAgICAgIHRoaXMuZGFuY2VTaG93VGltZXIgPSAwLjYyO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHRoaXMuZGFuY2VQaGFzZSA9ICdpbnB1dCc7XG4gICAgICAgICAgdGhpcy5kYW5jZUJhbm5lciA9IGBSb3VuZCAke3RoaXMuZGFuY2VSb3VuZH0vMyBcdTIwMTQgWW91ciB0dXJuISBNaXJyb3IgdGhlIHJ1bmVzIWA7XG4gICAgICAgICAgdGhpcy5wZXRUYXJnZXRYID0gdGhpcy53aWR0aCAvIDI7XG4gICAgICAgICAgdGhpcy5wZXRUYXJnZXRZID0gdGhpcy5oZWlnaHQgLyAyICsgMTI7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHRoaXMuZGFuY2VQaGFzZSA9PT0gJ3N1Y2Nlc3MnKSB7XG4gICAgICB0aGlzLmRhbmNlU2hvd1RpbWVyIC09IGR0O1xuICAgICAgaWYgKHRoaXMuZGFuY2VTaG93VGltZXIgPD0gMCkge1xuICAgICAgICB0aGlzLnN0YXJ0RGFuY2VSb3VuZCh0aGlzLmRhbmNlUm91bmQgKyAxKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZVRhcmdldERhc2goZHQ6IG51bWJlcik6IHZvaWQge1xuICAgIHRoaXMucGV0WCArPSAodGhpcy5wZXRUYXJnZXRYIC0gdGhpcy5wZXRYKSAqIE1hdGgubWluKDEsIGR0ICogMTIpO1xuICAgIHRoaXMucGV0WSArPSAodGhpcy5wZXRUYXJnZXRZIC0gdGhpcy5wZXRZKSAqIE1hdGgubWluKDEsIGR0ICogMTIpO1xuXG4gICAgZm9yIChsZXQgaSA9IHRoaXMuZGFzaFRyYWlsLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICB0aGlzLmRhc2hUcmFpbFtpXS5hbHBoYSAtPSBkdCAqIDIuNTtcbiAgICAgIGlmICh0aGlzLmRhc2hUcmFpbFtpXS5hbHBoYSA8PSAwKSB0aGlzLmRhc2hUcmFpbC5zcGxpY2UoaSwgMSk7XG4gICAgfVxuXG4gICAgdGhpcy5kYXNoU3Bhd25UaW1lciAtPSBkdDtcbiAgICBpZiAodGhpcy5kYXNoU3Bhd25UaW1lciA8PSAwICYmIHRoaXMuZGFzaFRhcmdldHMubGVuZ3RoIDwgNSkge1xuICAgICAgdGhpcy5kYXNoU3Bhd25UaW1lciA9IDAuNTUgKyBNYXRoLnJhbmRvbSgpICogMC4zNTtcbiAgICAgIGNvbnN0IGlzTWluZSA9IE1hdGgucmFuZG9tKCkgPCAwLjIyO1xuICAgICAgY29uc3QgY29sb3JzID0gWycjNGNjOWYwJywgJyNmNGNjNmMnLCAnIzRhZGU4MCcsICcjYjM2NmZmJ107XG4gICAgICB0aGlzLmRhc2hUYXJnZXRzLnB1c2goe1xuICAgICAgICB4OiA0OCArIE1hdGgucmFuZG9tKCkgKiAodGhpcy53aWR0aCAtIDk2KSxcbiAgICAgICAgeTogNjYgKyBNYXRoLnJhbmRvbSgpICogKHRoaXMuaGVpZ2h0IC0gMTA4KSxcbiAgICAgICAgcjogaXNNaW5lID8gMjAgOiAyNCxcbiAgICAgICAgbGlmZTogaXNNaW5lID8gMi40IDogMi42LFxuICAgICAgICBtYXhMaWZlOiBpc01pbmUgPyAyLjQgOiAyLjYsXG4gICAgICAgIGlzTWluZSxcbiAgICAgICAgY29sb3I6IGlzTWluZSA/ICcjZWY0NDQ0JyA6IGNvbG9yc1tNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiBjb2xvcnMubGVuZ3RoKV0sXG4gICAgICB9KTtcbiAgICB9XG5cbiAgICBmb3IgKGxldCBpID0gdGhpcy5kYXNoVGFyZ2V0cy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgdGhpcy5kYXNoVGFyZ2V0c1tpXS5saWZlIC09IGR0O1xuICAgICAgaWYgKHRoaXMuZGFzaFRhcmdldHNbaV0ubGlmZSA8PSAwKSB7XG4gICAgICAgIHRoaXMuZGFzaFRhcmdldHMuc3BsaWNlKGksIDEpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgZmluaXNoR2FtZSgpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5maW5pc2hlZCkgcmV0dXJuO1xuICAgIHRoaXMuZmluaXNoZWQgPSB0cnVlO1xuICAgIGNvbnN0IG1ldGEgPSBQRVRfTUlOSUdBTUVTLmZpbmQoKG0pID0+IG0uaWQgPT09IHRoaXMubWluaWdhbWVJZCkhO1xuXG4gICAgbGV0IHJhbms6IE1pbmlnYW1lUmFuayA9ICdCcm9uemUnO1xuICAgIGxldCBtdWx0aXBsaWVyID0gMS4wO1xuICAgIGlmICh0aGlzLm1pbmlnYW1lSWQgPT09ICdydW5lX2NhdGNoJykge1xuICAgICAgaWYgKHRoaXMuc2NvcmUgPj0gMjEwKSB7IHJhbmsgPSAnR29sZCc7IG11bHRpcGxpZXIgPSAxLjg1OyB9XG4gICAgICBlbHNlIGlmICh0aGlzLnNjb3JlID49IDExNSkgeyByYW5rID0gJ1NpbHZlcic7IG11bHRpcGxpZXIgPSAxLjQ7IH1cbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ2FzdHJhbF9kYW5jZScpIHtcbiAgICAgIGlmICh0aGlzLnNjb3JlID49IDM0MCkgeyByYW5rID0gJ0dvbGQnOyBtdWx0aXBsaWVyID0gMS44NTsgfVxuICAgICAgZWxzZSBpZiAodGhpcy5zY29yZSA+PSAxODApIHsgcmFuayA9ICdTaWx2ZXInOyBtdWx0aXBsaWVyID0gMS40OyB9XG4gICAgfSBlbHNlIHtcbiAgICAgIGlmICh0aGlzLnNjb3JlID49IDE5NSkgeyByYW5rID0gJ0dvbGQnOyBtdWx0aXBsaWVyID0gMS44NTsgfVxuICAgICAgZWxzZSBpZiAodGhpcy5zY29yZSA+PSAxMDUpIHsgcmFuayA9ICdTaWx2ZXInOyBtdWx0aXBsaWVyID0gMS40OyB9XG4gICAgfVxuXG4gICAgdGhpcy5vblNmeCgncXVlc3RfY29tcGxldGUnKTtcbiAgICB0aGlzLm9uRmluaXNoKHtcbiAgICAgIG1pbmlnYW1lSWQ6IHRoaXMubWluaWdhbWVJZCxcbiAgICAgIHNjb3JlOiB0aGlzLnNjb3JlLFxuICAgICAgcmFuayxcbiAgICAgIG11bHRpcGxpZXIsXG4gICAgICBzdGF0Rm9jdXM6IG1ldGEuc3RhdEZvY3VzLFxuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXIoKTogdm9pZCB7XG4gICAgY29uc3QgY3R4ID0gdGhpcy5jdHg7XG4gICAgY3R4LmNsZWFyUmVjdCgwLCAwLCB0aGlzLndpZHRoLCB0aGlzLmhlaWdodCk7XG5cbiAgICAvLyBOaWdodC1za3kgc2FuY3R1YXJ5IGJhY2tkcm9wXG4gICAgY29uc3QgZ3JhZCA9IGN0eC5jcmVhdGVMaW5lYXJHcmFkaWVudCgwLCAwLCAwLCB0aGlzLmhlaWdodCk7XG4gICAgZ3JhZC5hZGRDb2xvclN0b3AoMCwgJyMxNzExMzAnKTtcbiAgICBncmFkLmFkZENvbG9yU3RvcCgxLCAnIzI1MWM0OCcpO1xuICAgIGN0eC5maWxsU3R5bGUgPSBncmFkO1xuICAgIGN0eC5maWxsUmVjdCgwLCAwLCB0aGlzLndpZHRoLCB0aGlzLmhlaWdodCk7XG5cbiAgICAvLyBEZWNvcmF0aXZlIGFyY2FuZSByaW5nIGluIGJhY2tncm91bmRcbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5zdHJva2VTdHlsZSA9ICdyZ2JhKDI0NCwgMjA0LCAxMDgsIDAuMTQpJztcbiAgICBjdHgubGluZVdpZHRoID0gMjtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYyh0aGlzLndpZHRoIC8gMiwgdGhpcy5oZWlnaHQgLyAyICsgMTIsIDExOCwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5zdHJva2UoKTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYyh0aGlzLndpZHRoIC8gMiwgdGhpcy5oZWlnaHQgLyAyICsgMTIsIDc0LCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LnN0cm9rZSgpO1xuICAgIGN0eC5yZXN0b3JlKCk7XG5cbiAgICBpZiAodGhpcy5taW5pZ2FtZUlkID09PSAncnVuZV9jYXRjaCcpIHtcbiAgICAgIGZvciAoY29uc3QgaXQgb2YgdGhpcy5mYWxsaW5nSXRlbXMpIHtcbiAgICAgICAgY3R4LnNhdmUoKTtcbiAgICAgICAgY3R4LnRyYW5zbGF0ZShpdC54LCBpdC55KTtcbiAgICAgICAgY3R4LnJvdGF0ZShpdC5yb3QpO1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gaXQuY29sb3I7XG4gICAgICAgIGN0eC5zaGFkb3dDb2xvciA9IGl0LmNvbG9yO1xuICAgICAgICBjdHguc2hhZG93Qmx1ciA9IDEyO1xuICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgIGlmIChpdC5raW5kID09PSAnaGF6YXJkJykge1xuICAgICAgICAgIGZvciAobGV0IGsgPSAwOyBrIDwgODsgaysrKSB7XG4gICAgICAgICAgICBjb25zdCByYWQgPSBrICUgMiA9PT0gMCA/IGl0LnIgOiBpdC5yICogMC40ODtcbiAgICAgICAgICAgIGNvbnN0IGEgPSAoayAvIDgpICogTWF0aC5QSSAqIDI7XG4gICAgICAgICAgICBpZiAoayA9PT0gMCkgY3R4Lm1vdmVUbyhNYXRoLmNvcyhhKSAqIHJhZCwgTWF0aC5zaW4oYSkgKiByYWQpO1xuICAgICAgICAgICAgZWxzZSBjdHgubGluZVRvKE1hdGguY29zKGEpICogcmFkLCBNYXRoLnNpbihhKSAqIHJhZCk7XG4gICAgICAgICAgfVxuICAgICAgICAgIGN0eC5jbG9zZVBhdGgoKTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBjdHgubW92ZVRvKDAsIC1pdC5yKTtcbiAgICAgICAgICBjdHgubGluZVRvKGl0LnIgKiAwLjc4LCAwKTtcbiAgICAgICAgICBjdHgubGluZVRvKDAsIGl0LnIpO1xuICAgICAgICAgIGN0eC5saW5lVG8oLWl0LnIgKiAwLjc4LCAwKTtcbiAgICAgICAgICBjdHguY2xvc2VQYXRoKCk7XG4gICAgICAgIH1cbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ2FzdHJhbF9kYW5jZScpIHtcbiAgICAgIGZvciAoY29uc3Qgb3JiIG9mIHRoaXMuZGFuY2VPcmJzKSB7XG4gICAgICAgIGN0eC5zYXZlKCk7XG4gICAgICAgIGNvbnN0IGxpdCA9IG9yYi5mbGFzaCA+IDA7XG4gICAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgICAgY3R4LmFyYyhvcmIueCwgb3JiLnksIGxpdCA/IDM4IDogMzIsIDAsIE1hdGguUEkgKiAyKTtcbiAgICAgICAgY3R4LmZpbGxTdHlsZSA9IGxpdCA/IG9yYi5jb2xvciA6ICdyZ2JhKDIwLCAxNiwgNDAsIDAuODUpJztcbiAgICAgICAgY3R4LnNoYWRvd0NvbG9yID0gb3JiLmNvbG9yO1xuICAgICAgICBjdHguc2hhZG93Qmx1ciA9IGxpdCA/IDI0IDogODtcbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgICAgY3R4LmxpbmVXaWR0aCA9IDM7XG4gICAgICAgIGN0eC5zdHJva2VTdHlsZSA9IG9yYi5jb2xvcjtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAgIGN0eC5maWxsU3R5bGUgPSBsaXQgPyAnIzEwMGQxZCcgOiAnI2Y4ZjRlOCc7XG4gICAgICAgIGN0eC5mb250ID0gJ2JvbGQgMjBweCBTcGVjdHJhbCwgR2VvcmdpYSwgc2VyaWYnO1xuICAgICAgICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gICAgICAgIGN0eC50ZXh0QmFzZWxpbmUgPSAnbWlkZGxlJztcbiAgICAgICAgY3R4LmZpbGxUZXh0KG9yYi5sYWJlbCwgb3JiLngsIG9yYi55KTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH1cblxuICAgICAgLy8gRGFuY2UgcGhhc2UgYmFubmVyXG4gICAgICBjdHguZmlsbFN0eWxlID0gJyNmNGNjNmMnO1xuICAgICAgY3R4LmZvbnQgPSAnYm9sZCAxNnB4IFNwZWN0cmFsLCBHZW9yZ2lhLCBzZXJpZic7XG4gICAgICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gICAgICBjdHguZmlsbFRleHQodGhpcy5kYW5jZUJhbm5lciwgdGhpcy53aWR0aCAvIDIsIDU2KTtcbiAgICB9IGVsc2UgaWYgKHRoaXMubWluaWdhbWVJZCA9PT0gJ3RhcmdldF9kYXNoJykge1xuICAgICAgLy8gRGFzaCB0cmFpbFxuICAgICAgZm9yIChjb25zdCB0ciBvZiB0aGlzLmRhc2hUcmFpbCkge1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gYHJnYmEoNzYsIDIwMSwgMjQwLCAke01hdGgubWF4KDAsIHRyLmFscGhhKX0pYDtcbiAgICAgICAgY3R4LmJlZ2luUGF0aCgpO1xuICAgICAgICBjdHguYXJjKHRyLngsIHRyLnksIDgsIDAsIE1hdGguUEkgKiAyKTtcbiAgICAgICAgY3R4LmZpbGwoKTtcbiAgICAgIH1cblxuICAgICAgZm9yIChjb25zdCB0IG9mIHRoaXMuZGFzaFRhcmdldHMpIHtcbiAgICAgICAgY29uc3QgcmF0aW8gPSBNYXRoLm1heCgwLCB0LmxpZmUgLyB0Lm1heExpZmUpO1xuICAgICAgICBjdHguc2F2ZSgpO1xuICAgICAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgICAgIGN0eC5hcmModC54LCB0LnksIHQuciwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgICBjdHguZmlsbFN0eWxlID0gdC5pc01pbmUgPyAncmdiYSgxODUsIDI4LCAyOCwgMC43OCknIDogJ3JnYmEoMjQsIDIwLCA0OCwgMC44NSknO1xuICAgICAgICBjdHguZmlsbCgpO1xuICAgICAgICBjdHgubGluZVdpZHRoID0gMztcbiAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gdC5jb2xvcjtcbiAgICAgICAgY3R4LnNoYWRvd0NvbG9yID0gdC5jb2xvcjtcbiAgICAgICAgY3R4LnNoYWRvd0JsdXIgPSAxNDtcbiAgICAgICAgY3R4LnN0cm9rZSgpO1xuXG4gICAgICAgIC8vIFNocmlua2luZyB0aW1lciByaW5nXG4gICAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgICAgY3R4LmFyYyh0LngsIHQueSwgdC5yICsgNiwgLU1hdGguUEkgLyAyLCAtTWF0aC5QSSAvIDIgKyBNYXRoLlBJICogMiAqIHJhdGlvKTtcbiAgICAgICAgY3R4LnN0cm9rZVN0eWxlID0gdC5pc01pbmUgPyAnI2ZjYTVhNScgOiAnI2ZmZjNjNCc7XG4gICAgICAgIGN0eC5saW5lV2lkdGggPSAyLjU7XG4gICAgICAgIGN0eC5zdHJva2UoKTtcblxuICAgICAgICBjdHguZmlsbFN0eWxlID0gJyNmZmYnO1xuICAgICAgICBjdHguZm9udCA9ICdib2xkIDE1cHggU3BlY3RyYWwsIEdlb3JnaWEsIHNlcmlmJztcbiAgICAgICAgY3R4LnRleHRBbGlnbiA9ICdjZW50ZXInO1xuICAgICAgICBjdHgudGV4dEJhc2VsaW5lID0gJ21pZGRsZSc7XG4gICAgICAgIGN0eC5maWxsVGV4dCh0LmlzTWluZSA/ICdcdTI3MTUnIDogJ1x1MjcyNicsIHQueCwgdC55KTtcbiAgICAgICAgY3R4LnJlc3RvcmUoKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBEcmF3IEZhbWlsaWFyIChMdW1pKVxuICAgIHRoaXMuZHJhd0ZhbWlsaWFyKGN0eCwgdGhpcy5wZXRYLCB0aGlzLnBldFkpO1xuXG4gICAgLy8gRHJhdyBQYXJ0aWNsZXNcbiAgICBmb3IgKGNvbnN0IHAgb2YgdGhpcy5wYXJ0aWNsZXMpIHtcbiAgICAgIGN0eC5nbG9iYWxBbHBoYSA9IE1hdGgubWF4KDAsIHAubGlmZSAvIHAubWF4TGlmZSk7XG4gICAgICBjdHguZmlsbFN0eWxlID0gcC5jb2xvcjtcbiAgICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICAgIGN0eC5hcmMocC54LCBwLnksIHAuc2l6ZSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgICAgY3R4LmZpbGwoKTtcbiAgICB9XG4gICAgY3R4Lmdsb2JhbEFscGhhID0gMTtcblxuICAgIC8vIFRvcCBIVUQgYmFyIGluc2lkZSBjYW52YXNcbiAgICBjdHguZmlsbFN0eWxlID0gJ3JnYmEoMTAsIDgsIDIyLCAwLjcyKSc7XG4gICAgY3R4LmZpbGxSZWN0KDAsIDAsIHRoaXMud2lkdGgsIDM2KTtcbiAgICBjdHguZmlsbFN0eWxlID0gJyNmNGNjNmMnO1xuICAgIGN0eC5mb250ID0gJ2JvbGQgMTZweCBTcGVjdHJhbCwgR2VvcmdpYSwgc2VyaWYnO1xuICAgIGN0eC50ZXh0QWxpZ24gPSAnbGVmdCc7XG4gICAgY3R4LmZpbGxUZXh0KGAke3RoaXMucGV0TmFtZX0gXHUwMEI3IFNjb3JlOiAke3RoaXMuc2NvcmV9YCwgMTQsIDIzKTtcblxuICAgIGN0eC50ZXh0QWxpZ24gPSAncmlnaHQnO1xuICAgIGN0eC5maWxsU3R5bGUgPSB0aGlzLnRpbWVMZWZ0IDw9IDUgPyAnI2Y4NzE3MScgOiAnI2UyZThmMCc7XG4gICAgY3R4LmZpbGxUZXh0KGBUaW1lOiAke01hdGguY2VpbCh0aGlzLnRpbWVMZWZ0KX1zYCwgdGhpcy53aWR0aCAtIDE0LCAyMyk7XG4gIH1cblxuICBwcml2YXRlIGRyYXdGYW1pbGlhcihjdHg6IENhbnZhc1JlbmRlcmluZ0NvbnRleHQyRCwgeDogbnVtYmVyLCB5OiBudW1iZXIpOiB2b2lkIHtcbiAgICBjb25zdCBib2IgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogOCkgKiAzO1xuICAgIGNvbnN0IGZsYXAgPSBNYXRoLnNpbih0aGlzLmFuaW1UaW1lICogMTYpICogMC40NTtcblxuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LnRyYW5zbGF0ZSh4LCB5ICsgYm9iKTtcblxuICAgIC8vIFdpbmdzXG4gICAgY3R4LmZpbGxTdHlsZSA9ICdyZ2JhKDEyNSwgMjExLCAyNTIsIDAuODUpJztcbiAgICBjdHguc2F2ZSgpO1xuICAgIGN0eC5yb3RhdGUoLTAuNCArIGZsYXApO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguZWxsaXBzZSgtMTgsIC0yLCAxNCwgNywgLTAuMywgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5maWxsKCk7XG4gICAgY3R4LnJlc3RvcmUoKTtcblxuICAgIGN0eC5zYXZlKCk7XG4gICAgY3R4LnJvdGF0ZSgwLjQgLSBmbGFwKTtcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmVsbGlwc2UoMTgsIC0yLCAxNCwgNywgMC4zLCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LmZpbGwoKTtcbiAgICBjdHgucmVzdG9yZSgpO1xuXG4gICAgLy8gR2xvd2luZyBib2R5XG4gICAgY3R4LnNoYWRvd0NvbG9yID0gJyMzOGJkZjgnO1xuICAgIGN0eC5zaGFkb3dCbHVyID0gMTY7XG4gICAgY29uc3QgYm9keUdyYWQgPSBjdHguY3JlYXRlUmFkaWFsR3JhZGllbnQoLTQsIC00LCAzLCAwLCAwLCAxNyk7XG4gICAgYm9keUdyYWQuYWRkQ29sb3JTdG9wKDAsICcjZTBmMmZlJyk7XG4gICAgYm9keUdyYWQuYWRkQ29sb3JTdG9wKDAuNTUsICcjMzhiZGY4Jyk7XG4gICAgYm9keUdyYWQuYWRkQ29sb3JTdG9wKDEsICcjMWQ0ZWQ4Jyk7XG4gICAgY3R4LmZpbGxTdHlsZSA9IGJvZHlHcmFkO1xuICAgIGN0eC5iZWdpblBhdGgoKTtcbiAgICBjdHguYXJjKDAsIDAsIDE2LCAwLCBNYXRoLlBJICogMik7XG4gICAgY3R4LmZpbGwoKTtcblxuICAgIC8vIEV5ZXNcbiAgICBjdHguc2hhZG93Qmx1ciA9IDA7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjMGYxNzJhJztcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYygtNSwgLTIsIDIuNSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5hcmMoNSwgLTIsIDIuNSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5maWxsKCk7XG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjZmZmJztcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4LmFyYygtNC4yLCAtMywgMSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5hcmMoNS44LCAtMywgMSwgMCwgTWF0aC5QSSAqIDIpO1xuICAgIGN0eC5maWxsKCk7XG5cbiAgICAvLyBHb2xkZW4gY3Jvd24gZ2VtXG4gICAgY3R4LmZpbGxTdHlsZSA9ICcjZjRjYzZjJztcbiAgICBjdHguYmVnaW5QYXRoKCk7XG4gICAgY3R4Lm1vdmVUbygwLCAtMjIpO1xuICAgIGN0eC5saW5lVG8oNCwgLTE0KTtcbiAgICBjdHgubGluZVRvKC00LCAtMTQpO1xuICAgIGN0eC5jbG9zZVBhdGgoKTtcbiAgICBjdHguZmlsbCgpO1xuXG4gICAgY3R4LnJlc3RvcmUoKTtcbiAgfVxufVxuIiwgImltcG9ydCB7XG4gIEJhdHRsZVN0YXRlLFxuICBHZWFyU2xvdCxcbiAgSGF0U3R5bGUsXG4gIE1pbmlnYW1lSWQsXG4gIE1vdW50SWQsXG4gIFBldFNuYWNrSWQsXG4gIFBsYXllclByb2dyZXNzaW9uLFxuICBSZWFsbUlkLFxuICBTY2hvb2xJZCxcbiAgV2VhcG9uU3R5bGUsXG4gIFdpemFyZEN1c3RvbWl6YXRpb24sXG59IGZyb20gJy4vdHlwZXMnO1xuaW1wb3J0IHtcbiAgQ0FSRF9NQVAsXG4gIGNvbXB1dGVQbGF5ZXJTdGF0cyxcbiAgR0VBUl9JVEVNUyxcbiAgR0VBUl9NQVAsXG4gIGdldENhcmRVbmxvY2tMYWJlbCxcbiAgSEFJUl9DT0xPUlMsXG4gIE1PVU5UX0RFRlMsXG4gIE1PVU5UX01BUCxcbiAgUEVUX1NOQUNLX01BUCxcbiAgUEVUX1NOQUNLUyxcbiAgUVVFU1RfREVGUyxcbiAgUkVBTE1fQ09ORklHUyxcbiAgUmVhbG1OcGNEZWYsXG4gIFJPQkVfUEFMRVRURVMsXG4gIFNDSE9PTF9JTkZPLFxuICBTS0lOX1RPTkVTLFxuICBTUEVMTF9DQVJEUyxcbn0gZnJvbSAnLi9kYXRhJztcbmltcG9ydCB7IE1pbmlnYW1lUmVzdWx0LCBQRVRfTUlOSUdBTUVTLCBQZXRNaW5pZ2FtZVJ1bm5lciB9IGZyb20gJy4vcGV0TWluaWdhbWVzJztcblxuZXhwb3J0IHR5cGUgR3JpbW9pcmVUYWIgPSAnZ2VhcicgfCAnZGVjaycgfCAnbW91bnRzJyB8ICdwZXQnIHwgJ3F1ZXN0cyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgVUlDYWxsYmFja3Mge1xuICBvbkN1c3RvbWl6ZUNoYW5nZTogKGN1c3RvbTogV2l6YXJkQ3VzdG9taXphdGlvbikgPT4gdm9pZDtcbiAgb25TdGFydE5ld0dhbWU6IChjdXN0b206IFdpemFyZEN1c3RvbWl6YXRpb24pID0+IHZvaWQ7XG4gIG9uQ29udGludWVTYXZlOiAoKSA9PiB2b2lkO1xuICBvblBsYXlDYXJkOiAoaGFuZEluZGV4OiBudW1iZXIpID0+IHZvaWQ7XG4gIG9uU2VsZWN0QmF0dGxlVGFyZ2V0OiAoZW5lbXlJbmRleDogbnVtYmVyKSA9PiB2b2lkO1xuICBvblBhc3NUdXJuOiAoKSA9PiB2b2lkO1xuICBvblJldHJlYXRCYXR0bGU6ICgpID0+IHZvaWQ7XG4gIG9uRXF1aXBHZWFyOiAoZ2VhcklkOiBzdHJpbmcpID0+IHZvaWQ7XG4gIG9uQ3JhZnRHZWFyOiAoZ2VhcklkOiBzdHJpbmcpID0+IHZvaWQ7XG4gIG9uVG9nZ2xlRGVja0NhcmQ6IChjYXJkSWQ6IHN0cmluZykgPT4gdm9pZDtcbiAgb25BY2NlcHRRdWVzdDogKHF1ZXN0SWQ6IHN0cmluZykgPT4gdm9pZDtcbiAgb25UdXJuSW5RdWVzdDogKHF1ZXN0SWQ6IHN0cmluZykgPT4gdm9pZDtcbiAgb25UcmFja1F1ZXN0OiAocXVlc3RJZDogc3RyaW5nKSA9PiB2b2lkO1xuICBvblRvZ2dsZU1vdW50OiAoKSA9PiB2b2lkO1xuICBvblNlbGVjdE1vdW50OiAobW91bnRJZDogTW91bnRJZCkgPT4gdm9pZDtcbiAgb25VbmxvY2tNb3VudDogKG1vdW50SWQ6IE1vdW50SWQpID0+IHZvaWQ7XG4gIG9uQnV5UGV0U25hY2s6IChzbmFja0lkOiBQZXRTbmFja0lkKSA9PiB2b2lkO1xuICBvbkZlZWRQZXRTbmFjazogKHNuYWNrSWQ6IFBldFNuYWNrSWQsIHJlc3VsdD86IE1pbmlnYW1lUmVzdWx0KSA9PiB2b2lkO1xuICBvbk9wZW5QZXRQYXZpbGlvbjogKCkgPT4gdm9pZDtcbiAgb25QbGF5U2Z4OiAoa2V5OiBzdHJpbmcpID0+IHZvaWQ7XG4gIG9uVG9nZ2xlTXV0ZTogKCkgPT4gdm9pZDtcbiAgb25JbnRlcmFjdENsaWNrOiAoKSA9PiB2b2lkO1xuICBvbk1vZGFsVG9nZ2xlOiAob3BlbjogYm9vbGVhbiwgdGFiPzogR3JpbW9pcmVUYWIpID0+IHZvaWQ7XG4gIG9uQ2hhbmdlU2Nob29sOiAoc2Nob29sOiBTY2hvb2xJZCkgPT4gdm9pZDtcbn1cblxuY29uc3QgUkVBTE1fQkFER0VfQ09MT1JTOiBSZWNvcmQ8UmVhbG1JZCwgc3RyaW5nPiA9IHtcbiAgc3VubGl0X2NvdXJ0eWFyZDogJyNmNGNjNmMnLFxuICB3aGlzcGVyaW5nX3dpbGRzOiAnIzRhZGU4MCcsXG4gIHRlbXBlc3RfY3JhZ3M6ICcjMzhiZGY4JyxcbiAgb2JzaWRpYW5fc3BpcmU6ICcjYzA4NGZjJyxcbn07XG5cbmV4cG9ydCBjbGFzcyBHYW1lVUkge1xuICBwcml2YXRlIGNiOiBVSUNhbGxiYWNrcztcbiAgcHJpdmF0ZSBjdXN0b206IFdpemFyZEN1c3RvbWl6YXRpb247XG4gIHByaXZhdGUgdG9hc3RUaW1lb3V0OiBudW1iZXIgfCBudWxsID0gbnVsbDtcbiAgcHJpdmF0ZSBjdXJyZW50TW9kYWxUYWI6IEdyaW1vaXJlVGFiID0gJ2dlYXInO1xuICBwcml2YXRlIHF1ZXN0RmlsdGVyOiAnYWN0aXZlJyB8ICdhdmFpbGFibGUnIHwgJ2NvbXBsZXRlZCcgfCAnYWxsJyA9ICdhY3RpdmUnO1xuICBwcml2YXRlIGRlY2tTY2hvb2xGaWx0ZXI6ICdhbGwnIHwgU2Nob29sSWQgPSAnYWxsJztcbiAgcHJpdmF0ZSBkZWNrTG9ja0ZpbHRlcjogJ2FsbCcgfCAndW5sb2NrZWQnIHwgJ2xvY2tlZCcgPSAnYWxsJztcbiAgcHJpdmF0ZSBhY3RpdmVNaW5pZ2FtZTogUGV0TWluaWdhbWVSdW5uZXIgfCBudWxsID0gbnVsbDtcbiAgcHVibGljIG1vZGFsT3BlbiA9IGZhbHNlO1xuXG4gIC8vIERPTSByZWZlcmVuY2VzXG4gIHByaXZhdGUgbG9hZGluZ0dhdGUgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnbG9hZGluZy1nYXRlJykhO1xuICBwcml2YXRlIHRpdGxlU2NyZWVuID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3RpdGxlLXNjcmVlbicpITtcbiAgcHJpdmF0ZSBleHBsb3JlSHVkID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2V4cGxvcmUtaHVkJykhO1xuICBwcml2YXRlIGJhdHRsZUh1ZCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdiYXR0bGUtaHVkJykhO1xuICBwcml2YXRlIGxvd0hwVmlnbmV0dGUgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnbG93LWhlYWx0aC12aWduZXR0ZScpITtcbiAgcHJpdmF0ZSB0b2FzdEJhbm5lciA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd0b2FzdC1iYW5uZXInKSE7XG4gIHByaXZhdGUgc2NhbGluZ0Jvc3NCYW5uZXIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnc2NhbGluZy1ib3NzLWJhbm5lcicpITtcbiAgcHJpdmF0ZSBpbnRlcmFjdFByb21wdCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdpbnRlcmFjdC1wcm9tcHQnKSE7XG4gIHByaXZhdGUgaW50ZXJhY3RMYWJlbCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdpbnRlcmFjdC1sYWJlbCcpITtcbiAgcHJpdmF0ZSBmbG9hdGluZ051bWJlcnMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnZmxvYXRpbmctbnVtYmVycycpITtcblxuICBwcml2YXRlIG1vZGFsQmFja2Ryb3AgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnbW9kYWwtYmFja2Ryb3AnKSE7XG4gIHByaXZhdGUgbW9kYWxUaXRsZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdtb2RhbC10aXRsZScpITtcbiAgcHJpdmF0ZSBtb2RhbFRhYnMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnbW9kYWwtdGFicycpITtcbiAgcHJpdmF0ZSBtb2RhbEJvZHkgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnbW9kYWwtYm9keScpITtcblxuICBjb25zdHJ1Y3Rvcihpbml0aWFsQ3VzdG9tOiBXaXphcmRDdXN0b21pemF0aW9uLCBjYjogVUlDYWxsYmFja3MpIHtcbiAgICB0aGlzLmN1c3RvbSA9IHsgLi4uaW5pdGlhbEN1c3RvbSB9O1xuICAgIHRoaXMuY2IgPSBjYjtcbiAgICB0aGlzLmluaXRDcmVhdG9yVUkoKTtcbiAgICB0aGlzLmluaXRCdXR0b25zKCk7XG4gICAgdGhpcy51cGRhdGVQb2ludGVyQ29weSgpO1xuICB9XG5cbiAgcHJpdmF0ZSB1cGRhdGVQb2ludGVyQ29weSgpOiB2b2lkIHtcbiAgICBjb25zdCBjb2Fyc2UgPSB3aW5kb3cubWF0Y2hNZWRpYSgnKHBvaW50ZXI6IGNvYXJzZSknKS5tYXRjaGVzO1xuICAgIGNvbnN0IGhpbnQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnY29udHJvbHMtaGludCcpO1xuICAgIGlmIChoaW50ICYmIGNvYXJzZSkge1xuICAgICAgaGludC50ZXh0Q29udGVudCA9ICdQYWQgTW92ZSBcdTAwQjcgRHJhZyBPcmJpdCBcdTAwQjcgVGFwIE1vdW50IC8gUXVlc3RzIFx1MDBCNyBUYXAgU3BlbGwgQ2FyZHMnO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgaW5pdEJ1dHRvbnMoKTogdm9pZCB7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1zdGFydC1uZXcnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICBjb25zdCBuYW1lSW5wdXQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnd2l6YXJkLW5hbWUtaW5wdXQnKSBhcyBIVE1MSW5wdXRFbGVtZW50O1xuICAgICAgY29uc3QgY2xlYW5OYW1lID0gKG5hbWVJbnB1dC52YWx1ZSB8fCAnQWV0aGVyTm92aWNlJykudHJpbSgpLnNsaWNlKDAsIDE2KSB8fCAnQWV0aGVyTm92aWNlJztcbiAgICAgIHRoaXMuY3VzdG9tLm5hbWUgPSBjbGVhbk5hbWU7XG4gICAgICB0aGlzLmNiLm9uU3RhcnROZXdHYW1lKHsgLi4udGhpcy5jdXN0b20gfSk7XG4gICAgfSk7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLWNvbnRpbnVlLXNhdmUnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmNiLm9uQ29udGludWVTYXZlKCk7XG4gICAgfSk7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLXRvZ2dsZS1tb3VudCcpIS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuY2Iub25Ub2dnbGVNb3VudCgpO1xuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1vcGVuLXF1ZXN0cycpIS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMuY3VycmVudE1vZGFsVGFiID0gJ3F1ZXN0cyc7XG4gICAgICB0aGlzLmNiLm9uTW9kYWxUb2dnbGUodHJ1ZSwgJ3F1ZXN0cycpO1xuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1xdWVzdC10cmFja2VyJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy5jdXJyZW50TW9kYWxUYWIgPSAncXVlc3RzJztcbiAgICAgIHRoaXMuY2Iub25Nb2RhbFRvZ2dsZSh0cnVlLCAncXVlc3RzJyk7XG4gICAgfSk7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLW9wZW4tZ3JpbW9pcmUnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmN1cnJlbnRNb2RhbFRhYiA9ICdnZWFyJztcbiAgICAgIHRoaXMuY2Iub25Nb2RhbFRvZ2dsZSh0cnVlLCAnZ2VhcicpO1xuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1vcGVuLWRlY2snKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLmN1cnJlbnRNb2RhbFRhYiA9ICdkZWNrJztcbiAgICAgIHRoaXMuY2Iub25Nb2RhbFRvZ2dsZSh0cnVlLCAnZGVjaycpO1xuICAgIH0pO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi10b2dnbGUtbXV0ZScpIS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMuY2Iub25Ub2dnbGVNdXRlKCkpO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tYmF0dGxlLW11dGUnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNiLm9uVG9nZ2xlTXV0ZSgpKTtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLWJhdHRsZS1wYXNzJykhLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy5jYi5vblBhc3NUdXJuKCkpO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tYmF0dGxlLWZsZWUnKSEuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB0aGlzLmNiLm9uUmV0cmVhdEJhdHRsZSgpKTtcbiAgICB0aGlzLmludGVyYWN0UHJvbXB0LmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4gdGhpcy5jYi5vbkludGVyYWN0Q2xpY2soKSk7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1tb2RhbC1jbG9zZScpIS5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHRoaXMuY2xvc2VNb2RhbCgpKTtcbiAgfVxuXG4gIHByaXZhdGUgaW5pdENyZWF0b3JVSSgpOiB2b2lkIHtcbiAgICBjb25zdCBuYW1lSW5wdXQgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnd2l6YXJkLW5hbWUtaW5wdXQnKSBhcyBIVE1MSW5wdXRFbGVtZW50O1xuICAgIG5hbWVJbnB1dC52YWx1ZSA9IHRoaXMuY3VzdG9tLm5hbWU7XG4gICAgbmFtZUlucHV0LmFkZEV2ZW50TGlzdGVuZXIoJ2lucHV0JywgKCkgPT4ge1xuICAgICAgdGhpcy5jdXN0b20ubmFtZSA9IG5hbWVJbnB1dC52YWx1ZS50cmltKCkgfHwgJ0FldGhlck5vdmljZSc7XG4gICAgfSk7XG5cbiAgICBjb25zdCBzY2hvb2xXcmFwID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3NjaG9vbC1vcHRpb25zJykhO1xuICAgIGNvbnN0IHNjaG9vbHM6IFNjaG9vbElkW10gPSBbJ2VtYmVyJywgJ2Zyb3N0JywgJ3RlbXBlc3QnLCAndmVyZGFudCcsICdhc3RyYWwnXTtcbiAgICBjb25zdCByZW5kZXJTY2hvb2xzID0gKCkgPT4ge1xuICAgICAgc2Nob29sV3JhcC5pbm5lckhUTUwgPSAnJztcbiAgICAgIGZvciAoY29uc3QgcyBvZiBzY2hvb2xzKSB7XG4gICAgICAgIGNvbnN0IGluZm8gPSBTQ0hPT0xfSU5GT1tzXTtcbiAgICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIGJ0bi5jbGFzc05hbWUgPSBgY2hpcC1idG4gJHt0aGlzLmN1c3RvbS5zY2hvb2wgPT09IHMgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgICAgYnRuLnN0eWxlLmJvcmRlckNvbG9yID0gdGhpcy5jdXN0b20uc2Nob29sID09PSBzID8gaW5mby5jb2xvciA6ICcnO1xuICAgICAgICBidG4udGl0bGUgPSBpbmZvLm1vdHRvO1xuICAgICAgICBidG4udGV4dENvbnRlbnQgPSBpbmZvLm5hbWU7XG4gICAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICAgIHRoaXMuY3VzdG9tLnNjaG9vbCA9IHM7XG4gICAgICAgICAgcmVuZGVyU2Nob29scygpO1xuICAgICAgICAgIHRoaXMuY2Iub25DdXN0b21pemVDaGFuZ2UoeyAuLi50aGlzLmN1c3RvbSB9KTtcbiAgICAgICAgfTtcbiAgICAgICAgc2Nob29sV3JhcC5hcHBlbmRDaGlsZChidG4pO1xuICAgICAgfVxuICAgIH07XG4gICAgcmVuZGVyU2Nob29scygpO1xuXG4gICAgY29uc3Qgcm9iZVdyYXAgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncm9iZS1vcHRpb25zJykhO1xuICAgIGNvbnN0IHJlbmRlclJvYmVzID0gKCkgPT4ge1xuICAgICAgcm9iZVdyYXAuaW5uZXJIVE1MID0gJyc7XG4gICAgICBmb3IgKGNvbnN0IHAgb2YgUk9CRV9QQUxFVFRFUykge1xuICAgICAgICBjb25zdCBlbCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBlbC5jbGFzc05hbWUgPSBgc3dhdGNoICR7dGhpcy5jdXN0b20ucm9iZUNvbG9yID09PSBwLmNvbG9yID8gJ3NlbGVjdGVkJyA6ICcnfWA7XG4gICAgICAgIGVsLnN0eWxlLmJhY2tncm91bmQgPSBwLmNvbG9yO1xuICAgICAgICBlbC50aXRsZSA9IHAubmFtZTtcbiAgICAgICAgZWwub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICB0aGlzLmN1c3RvbS5yb2JlQ29sb3IgPSBwLmNvbG9yO1xuICAgICAgICAgIHJlbmRlclJvYmVzKCk7XG4gICAgICAgICAgdGhpcy5jYi5vbkN1c3RvbWl6ZUNoYW5nZSh7IC4uLnRoaXMuY3VzdG9tIH0pO1xuICAgICAgICB9O1xuICAgICAgICByb2JlV3JhcC5hcHBlbmRDaGlsZChlbCk7XG4gICAgICB9XG4gICAgfTtcbiAgICByZW5kZXJSb2JlcygpO1xuXG4gICAgY29uc3QgaGF0V3JhcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdoYXQtb3B0aW9ucycpITtcbiAgICBjb25zdCBoYXRzOiBBcnJheTx7IGlkOiBIYXRTdHlsZTsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdwb2ludGVkJywgbGFiZWw6ICdQb2ludGVkIEhhdCcgfSxcbiAgICAgIHsgaWQ6ICdob29kJywgbGFiZWw6ICdNeXN0aWMgSG9vZCcgfSxcbiAgICAgIHsgaWQ6ICdjcm93bicsIGxhYmVsOiAnQXN0cmFsIENyb3duJyB9LFxuICAgIF07XG4gICAgY29uc3QgcmVuZGVySGF0cyA9ICgpID0+IHtcbiAgICAgIGhhdFdyYXAuaW5uZXJIVE1MID0gJyc7XG4gICAgICBmb3IgKGNvbnN0IGggb2YgaGF0cykge1xuICAgICAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgYnRuLmNsYXNzTmFtZSA9IGBjaGlwLWJ0biAke3RoaXMuY3VzdG9tLmhhdFN0eWxlID09PSBoLmlkID8gJ3NlbGVjdGVkJyA6ICcnfWA7XG4gICAgICAgIGJ0bi50ZXh0Q29udGVudCA9IGgubGFiZWw7XG4gICAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICAgIHRoaXMuY3VzdG9tLmhhdFN0eWxlID0gaC5pZDtcbiAgICAgICAgICByZW5kZXJIYXRzKCk7XG4gICAgICAgICAgdGhpcy5jYi5vbkN1c3RvbWl6ZUNoYW5nZSh7IC4uLnRoaXMuY3VzdG9tIH0pO1xuICAgICAgICB9O1xuICAgICAgICBoYXRXcmFwLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgICB9XG4gICAgfTtcbiAgICByZW5kZXJIYXRzKCk7XG5cbiAgICBjb25zdCB3ZWFwb25XcmFwID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3dlYXBvbi1vcHRpb25zJykhO1xuICAgIGNvbnN0IHdlYXBvbnM6IEFycmF5PHsgaWQ6IFdlYXBvblN0eWxlOyBsYWJlbDogc3RyaW5nIH0+ID0gW1xuICAgICAgeyBpZDogJ3N0YWZmJywgbGFiZWw6ICdTdGFmZicgfSxcbiAgICAgIHsgaWQ6ICd0b21lJywgbGFiZWw6ICdUb21lJyB9LFxuICAgICAgeyBpZDogJ3R3aW4nLCBsYWJlbDogJ1N0YWZmICYgVG9tZScgfSxcbiAgICBdO1xuICAgIGNvbnN0IHJlbmRlcldlYXBvbnMgPSAoKSA9PiB7XG4gICAgICB3ZWFwb25XcmFwLmlubmVySFRNTCA9ICcnO1xuICAgICAgZm9yIChjb25zdCB3IG9mIHdlYXBvbnMpIHtcbiAgICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIGJ0bi5jbGFzc05hbWUgPSBgY2hpcC1idG4gJHt0aGlzLmN1c3RvbS53ZWFwb25TdHlsZSA9PT0gdy5pZCA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgICBidG4udGV4dENvbnRlbnQgPSB3LmxhYmVsO1xuICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICB0aGlzLmN1c3RvbS53ZWFwb25TdHlsZSA9IHcuaWQ7XG4gICAgICAgICAgcmVuZGVyV2VhcG9ucygpO1xuICAgICAgICAgIHRoaXMuY2Iub25DdXN0b21pemVDaGFuZ2UoeyAuLi50aGlzLmN1c3RvbSB9KTtcbiAgICAgICAgfTtcbiAgICAgICAgd2VhcG9uV3JhcC5hcHBlbmRDaGlsZChidG4pO1xuICAgICAgfVxuICAgIH07XG4gICAgcmVuZGVyV2VhcG9ucygpO1xuXG4gICAgY29uc3Qgc2tpbldyYXAgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnc2tpbi1vcHRpb25zJykhO1xuICAgIGNvbnN0IHJlbmRlclNraW5zID0gKCkgPT4ge1xuICAgICAgc2tpbldyYXAuaW5uZXJIVE1MID0gJyc7XG4gICAgICBmb3IgKGNvbnN0IGMgb2YgU0tJTl9UT05FUykge1xuICAgICAgICBjb25zdCBlbCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBlbC5jbGFzc05hbWUgPSBgc3dhdGNoICR7dGhpcy5jdXN0b20uc2tpbkNvbG9yID09PSBjID8gJ3NlbGVjdGVkJyA6ICcnfWA7XG4gICAgICAgIGVsLnN0eWxlLmJhY2tncm91bmQgPSBjO1xuICAgICAgICBlbC5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICAgIHRoaXMuY3VzdG9tLnNraW5Db2xvciA9IGM7XG4gICAgICAgICAgcmVuZGVyU2tpbnMoKTtcbiAgICAgICAgICB0aGlzLmNiLm9uQ3VzdG9taXplQ2hhbmdlKHsgLi4udGhpcy5jdXN0b20gfSk7XG4gICAgICAgIH07XG4gICAgICAgIHNraW5XcmFwLmFwcGVuZENoaWxkKGVsKTtcbiAgICAgIH1cbiAgICB9O1xuICAgIHJlbmRlclNraW5zKCk7XG5cbiAgICBjb25zdCBoYWlyV3JhcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdoYWlyLW9wdGlvbnMnKSE7XG4gICAgY29uc3QgcmVuZGVySGFpciA9ICgpID0+IHtcbiAgICAgIGhhaXJXcmFwLmlubmVySFRNTCA9ICcnO1xuICAgICAgZm9yIChjb25zdCBjIG9mIEhBSVJfQ09MT1JTKSB7XG4gICAgICAgIGNvbnN0IGVsID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIGVsLmNsYXNzTmFtZSA9IGBzd2F0Y2ggJHt0aGlzLmN1c3RvbS5oYWlyQ29sb3IgPT09IGMgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgICAgZWwuc3R5bGUuYmFja2dyb3VuZCA9IGM7XG4gICAgICAgIGVsLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5jdXN0b20uaGFpckNvbG9yID0gYztcbiAgICAgICAgICByZW5kZXJIYWlyKCk7XG4gICAgICAgICAgdGhpcy5jYi5vbkN1c3RvbWl6ZUNoYW5nZSh7IC4uLnRoaXMuY3VzdG9tIH0pO1xuICAgICAgICB9O1xuICAgICAgICBoYWlyV3JhcC5hcHBlbmRDaGlsZChlbCk7XG4gICAgICB9XG4gICAgfTtcbiAgICByZW5kZXJIYWlyKCk7XG4gIH1cblxuICBwdWJsaWMgc3luY1NlbGVjdGVkU2Nob29sKHNjaG9vbDogU2Nob29sSWQpOiB2b2lkIHtcbiAgICB0aGlzLmN1c3RvbS5zY2hvb2wgPSBzY2hvb2w7XG4gICAgY29uc3Qgc2Nob29sV3JhcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdzY2hvb2wtb3B0aW9ucycpO1xuICAgIGlmIChzY2hvb2xXcmFwKSB7XG4gICAgICBjb25zdCBidXR0b25zID0gc2Nob29sV3JhcC5xdWVyeVNlbGVjdG9yQWxsKCdidXR0b24nKTtcbiAgICAgIGNvbnN0IHNjaG9vbHM6IFNjaG9vbElkW10gPSBbJ2VtYmVyJywgJ2Zyb3N0JywgJ3RlbXBlc3QnLCAndmVyZGFudCcsICdhc3RyYWwnXTtcbiAgICAgIGJ1dHRvbnMuZm9yRWFjaCgoYnRuLCBpZHgpID0+IHtcbiAgICAgICAgY29uc3QgcyA9IHNjaG9vbHNbaWR4XTtcbiAgICAgICAgY29uc3Qgc2VsZWN0ZWQgPSBzID09PSBzY2hvb2w7XG4gICAgICAgIGJ0bi5jbGFzc0xpc3QudG9nZ2xlKCdzZWxlY3RlZCcsIHNlbGVjdGVkKTtcbiAgICAgICAgYnRuLnN0eWxlLmJvcmRlckNvbG9yID0gc2VsZWN0ZWQgPyBTQ0hPT0xfSU5GT1tzXS5jb2xvciA6ICcnO1xuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHNldFJlYWR5KGhhc1NhdmU6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICB0aGlzLmxvYWRpbmdHYXRlLnNldEF0dHJpYnV0ZSgnZGF0YS1nYXRlJywgJ3JlYWR5Jyk7XG4gICAgdGhpcy5sb2FkaW5nR2F0ZS5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLnRpdGxlU2NyZWVuLmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tY29udGludWUtc2F2ZScpIS5jbGFzc0xpc3QudG9nZ2xlKCdoaWRkZW4nLCAhaGFzU2F2ZSk7XG4gIH1cblxuICBwdWJsaWMgc2V0U2NyZWVuKHNjcmVlbjogJ3RpdGxlJyB8ICdwbGF5aW5nJyB8ICdiYXR0bGUnIHwgJ2dhbWVvdmVyJyk6IHZvaWQge1xuICAgIHRoaXMudGl0bGVTY3JlZW4uY2xhc3NMaXN0LnRvZ2dsZSgnaGlkZGVuJywgc2NyZWVuICE9PSAndGl0bGUnKTtcbiAgICB0aGlzLmV4cGxvcmVIdWQuY2xhc3NMaXN0LnRvZ2dsZSgnaGlkZGVuJywgc2NyZWVuICE9PSAncGxheWluZycpO1xuICAgIHRoaXMuYmF0dGxlSHVkLmNsYXNzTGlzdC50b2dnbGUoJ2hpZGRlbicsIHNjcmVlbiAhPT0gJ2JhdHRsZScpO1xuICAgIGlmIChzY3JlZW4gIT09ICdwbGF5aW5nJykge1xuICAgICAgdGhpcy5pbnRlcmFjdFByb21wdC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICAgIHRoaXMudG9hc3RCYW5uZXIuY2xhc3NMaXN0LnJlbW92ZSgnc2hvdycpO1xuICAgICAgdGhpcy50b2FzdEJhbm5lci50ZXh0Q29udGVudCA9ICcnO1xuICAgICAgaWYgKHRoaXMudG9hc3RUaW1lb3V0ICE9PSBudWxsKSB7XG4gICAgICAgIHdpbmRvdy5jbGVhclRpbWVvdXQodGhpcy50b2FzdFRpbWVvdXQpO1xuICAgICAgICB0aGlzLnRvYXN0VGltZW91dCA9IG51bGw7XG4gICAgICB9XG4gICAgICB0aGlzLnNjYWxpbmdCb3NzQmFubmVyLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBzZXRNdXRlTGFiZWwobXV0ZWQ6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBjb25zdCB0eHQgPSBtdXRlZCA/ICdBdWRpbzogT2ZmJyA6ICdBdWRpbzogT24nO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tdG9nZ2xlLW11dGUnKSEudGV4dENvbnRlbnQgPSB0eHQ7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2J0bi1iYXR0bGUtbXV0ZScpIS50ZXh0Q29udGVudCA9IHR4dDtcbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGVMb3dIZWFsdGhQdWxzZShocDogbnVtYmVyLCBtYXhIcDogbnVtYmVyLCBhY3RpdmU6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBjb25zdCBsb3cgPSBhY3RpdmUgJiYgbWF4SHAgPiAwICYmIGhwIC8gbWF4SHAgPD0gMC4zO1xuICAgIHRoaXMubG93SHBWaWduZXR0ZS5jbGFzc0xpc3QudG9nZ2xlKCdhY3RpdmUnLCBsb3cpO1xuICB9XG5cbiAgcHVibGljIHNob3dUb2FzdChtc2c6IHN0cmluZywgZHVyYXRpb25NcyA9IDI4MDApOiB2b2lkIHtcbiAgICB0aGlzLnRvYXN0QmFubmVyLnRleHRDb250ZW50ID0gbXNnO1xuICAgIHRoaXMudG9hc3RCYW5uZXIuY2xhc3NMaXN0LmFkZCgnc2hvdycpO1xuICAgIGlmICh0aGlzLnRvYXN0VGltZW91dCAhPT0gbnVsbCkgd2luZG93LmNsZWFyVGltZW91dCh0aGlzLnRvYXN0VGltZW91dCk7XG4gICAgdGhpcy50b2FzdFRpbWVvdXQgPSB3aW5kb3cuc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICB0aGlzLnRvYXN0QmFubmVyLmNsYXNzTGlzdC5yZW1vdmUoJ3Nob3cnKTtcbiAgICB9LCBkdXJhdGlvbk1zKTtcbiAgfVxuXG4gIHB1YmxpYyBzZXRTY2FsaW5nQm9zc0Jhbm5lcih0ZXh0OiBzdHJpbmcgfCBudWxsKTogdm9pZCB7XG4gICAgaWYgKCF0ZXh0KSB7XG4gICAgICB0aGlzLnNjYWxpbmdCb3NzQmFubmVyLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLnNjYWxpbmdCb3NzQmFubmVyLnRleHRDb250ZW50ID0gdGV4dDtcbiAgICAgIHRoaXMuc2NhbGluZ0Jvc3NCYW5uZXIuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHNldEludGVyYWN0UHJvbXB0KGxhYmVsOiBzdHJpbmcgfCBudWxsKTogdm9pZCB7XG4gICAgaWYgKCFsYWJlbCkge1xuICAgICAgdGhpcy5pbnRlcmFjdFByb21wdC5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5pbnRlcmFjdExhYmVsLnRleHRDb250ZW50ID0gbGFiZWw7XG4gICAgICB0aGlzLmludGVyYWN0UHJvbXB0LmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBzcGF3bkZsb2F0aW5nTnVtYmVyKHg6IG51bWJlciwgeTogbnVtYmVyLCB0ZXh0OiBzdHJpbmcsIGNvbG9yOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBjb25zdCBlbCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIGVsLmNsYXNzTmFtZSA9ICdmbG9hdC1udW0nO1xuICAgIGVsLnRleHRDb250ZW50ID0gdGV4dDtcbiAgICBlbC5zdHlsZS5sZWZ0ID0gYCR7eH1weGA7XG4gICAgZWwuc3R5bGUudG9wID0gYCR7eX1weGA7XG4gICAgZWwuc3R5bGUuY29sb3IgPSBjb2xvcjtcbiAgICB0aGlzLmZsb2F0aW5nTnVtYmVycy5hcHBlbmRDaGlsZChlbCk7XG4gICAgd2luZG93LnNldFRpbWVvdXQoKCkgPT4gZWwucmVtb3ZlKCksIDExNTApO1xuICB9XG5cbiAgcHVibGljIHVwZGF0ZUV4cGxvcmVIdWQoXG4gICAgY3VzdG9tOiBXaXphcmRDdXN0b21pemF0aW9uLFxuICAgIHByb2c6IFBsYXllclByb2dyZXNzaW9uLFxuICAgIHJlYWxtSWQ6IFJlYWxtSWQsXG4gICAgYWN0aXZlTW91bnRJZDogTW91bnRJZCB8IG51bGxcbiAgKTogdm9pZCB7XG4gICAgdGhpcy5jdXN0b20uc2Nob29sID0gY3VzdG9tLnNjaG9vbDtcbiAgICBjb25zdCBzdGF0cyA9IGNvbXB1dGVQbGF5ZXJTdGF0cyhwcm9nKTtcbiAgICBjb25zdCByZWFsbSA9IFJFQUxNX0NPTkZJR1NbcmVhbG1JZF07XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLW5hbWUnKSEudGV4dENvbnRlbnQgPSBjdXN0b20ubmFtZTtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLWxldmVsJykhLnRleHRDb250ZW50ID0gYEx2LiAke3Byb2cubGV2ZWx9YDtcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLWhwLXRleHQnKSEudGV4dENvbnRlbnQgPSBgJHtwcm9nLmhwfSAvICR7c3RhdHMubWF4SHB9YDtcbiAgICAoZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1ocC1iYXInKSBhcyBIVE1MRWxlbWVudCkuc3R5bGUud2lkdGggPSBgJHtNYXRoLm1heCgwLCBNYXRoLm1pbigxMDAsIChwcm9nLmhwIC8gc3RhdHMubWF4SHApICogMTAwKSl9JWA7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXhwLXRleHQnKSEudGV4dENvbnRlbnQgPSBgJHtwcm9nLnhwfSAvICR7cHJvZy54cFRvTmV4dH1gO1xuICAgIChkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXhwLWJhcicpIGFzIEhUTUxFbGVtZW50KS5zdHlsZS53aWR0aCA9IGAke01hdGgubWF4KDAsIE1hdGgubWluKDEwMCwgKHByb2cueHAgLyBwcm9nLnhwVG9OZXh0KSAqIDEwMCkpfSVgO1xuXG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1nb2xkJykhLnRleHRDb250ZW50ID0gYEdvbGQ6ICR7cHJvZy5nb2xkfWA7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1lc3NlbmNlJykhLnRleHRDb250ZW50ID0gYEVzc2VuY2U6ICR7cHJvZy5lc3NlbmNlfWA7XG4gICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1wZXQnKSEudGV4dENvbnRlbnQgPSBgJHtwcm9nLnBldC5uYW1lfSBMdi4ke3Byb2cucGV0LmxldmVsfWA7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXJlYWxtLW5hbWUnKSEudGV4dENvbnRlbnQgPSByZWFsbS5uYW1lO1xuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdodWQtcmVhbG0tc3ViJykhLnRleHRDb250ZW50ID0gcmVhbG0uc3VidGl0bGU7XG5cbiAgICBjb25zdCBtb3VudEJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdidG4tdG9nZ2xlLW1vdW50JykhO1xuICAgIGlmIChhY3RpdmVNb3VudElkKSB7XG4gICAgICBtb3VudEJ0bi50ZXh0Q29udGVudCA9ICdEaXNtb3VudCBbTV0nO1xuICAgICAgbW91bnRCdG4uY2xhc3NMaXN0LmFkZCgnYnRuLW1vdW50LWFjdGl2ZScpO1xuICAgIH0gZWxzZSB7XG4gICAgICBtb3VudEJ0bi50ZXh0Q29udGVudCA9ICdNb3VudCBbTV0nO1xuICAgICAgbW91bnRCdG4uY2xhc3NMaXN0LnJlbW92ZSgnYnRuLW1vdW50LWFjdGl2ZScpO1xuICAgIH1cblxuICAgIGNvbnN0IHFMaXN0ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1xdWVzdC1saXN0JykhO1xuICAgIGNvbnN0IGFjdGl2ZVF1ZXN0cyA9IFFVRVNUX0RFRlMuZmlsdGVyKChxKSA9PiB7XG4gICAgICBjb25zdCBzdCA9IHByb2cucXVlc3RzW3EuaWRdPy5zdGF0dXM7XG4gICAgICByZXR1cm4gc3QgPT09ICdhY3RpdmUnIHx8IHN0ID09PSAnY29tcGxldGVkJztcbiAgICB9KTtcblxuICAgIGlmIChhY3RpdmVRdWVzdHMubGVuZ3RoID09PSAwKSB7XG4gICAgICBjb25zdCBhdmFpbCA9IFFVRVNUX0RFRlMuZmluZCgocSkgPT4gcHJvZy5xdWVzdHNbcS5pZF0/LnN0YXR1cyA9PT0gJ2F2YWlsYWJsZScpO1xuICAgICAgaWYgKGF2YWlsKSB7XG4gICAgICAgIGNvbnN0IHJOYW1lID0gUkVBTE1fQ09ORklHU1thdmFpbC5yZWFsbV0ubmFtZTtcbiAgICAgICAgcUxpc3QuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJxdWVzdC1pdGVtXCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LXRpdGxlXCI+TmV4dDogJHthdmFpbC50aXRsZX08L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtcmVhbG0taGludFwiPlNwZWFrIHRvICR7YXZhaWwuZ2l2ZXJOYW1lfSBpbiAke3JOYW1lfTwvZGl2PlxuICAgICAgICA8L2Rpdj5gO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgcUxpc3QuaW5uZXJIVE1MID0gYDxkaXYgY2xhc3M9XCJxdWVzdC1pdGVtXCI+PHNwYW4gY2xhc3M9XCJxdWVzdC1wcm9nXCI+QWxsIFJlYWxtIFF1ZXN0cyBDb21wbGV0ZWQhPC9zcGFuPjwvZGl2PmA7XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgdHJhY2tlZCA9XG4gICAgICBhY3RpdmVRdWVzdHMuZmluZCgocSkgPT4gcS5pZCA9PT0gcHJvZy50cmFja2VkUXVlc3RJZCkgfHxcbiAgICAgIGFjdGl2ZVF1ZXN0cy5maW5kKChxKSA9PiBxLnJlYWxtID09PSByZWFsbUlkKSB8fFxuICAgICAgYWN0aXZlUXVlc3RzWzBdO1xuXG4gICAgY29uc3QgcXAgPSBwcm9nLnF1ZXN0c1t0cmFja2VkLmlkXTtcbiAgICBjb25zdCBkb25lID0gcXAuc3RhdHVzID09PSAnY29tcGxldGVkJztcbiAgICBjb25zdCBwY3QgPSBNYXRoLm1pbigxMDAsIE1hdGgucm91bmQoKHFwLmNvdW50IC8gdHJhY2tlZC50YXJnZXRDb3VudCkgKiAxMDApKTtcbiAgICBjb25zdCBxUmVhbG1OYW1lID0gUkVBTE1fQ09ORklHU1t0cmFja2VkLnJlYWxtXS5uYW1lO1xuICAgIGNvbnN0IHJlYWxtSGludCA9IGRvbmVcbiAgICAgID8gYFJldHVybiB0byAke3RyYWNrZWQuZ2l2ZXJOYW1lfSAoJHtxUmVhbG1OYW1lfSlgXG4gICAgICA6IHRyYWNrZWQucmVhbG0gIT09IHJlYWxtSWRcbiAgICAgICAgPyBgVHJhdmVsIHRvICR7cVJlYWxtTmFtZX1gXG4gICAgICAgIDogYEluICR7cVJlYWxtTmFtZX1gO1xuICAgIGNvbnN0IG90aGVyc0NvdW50ID0gYWN0aXZlUXVlc3RzLmxlbmd0aCAtIDE7XG5cbiAgICBxTGlzdC5pbm5lckhUTUwgPSBgXG4gICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtaXRlbVwiPlxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtdGl0bGVcIj4ke2RvbmUgPyAnXHUyNzEzICcgOiAnXHUyNjA1ICd9JHt0cmFja2VkLnRpdGxlfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtcmVhbG0taGludFwiPiR7cmVhbG1IaW50fTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiYmFyLXRyYWNrXCIgc3R5bGU9XCJoZWlnaHQ6N3B4OyBtYXJnaW46MnB4IDA7XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImJhci1maWxsICR7ZG9uZSA/ICdwZXQtZmlsbCcgOiAneHAtZmlsbCd9XCIgc3R5bGU9XCJ3aWR0aDoke3BjdH0lXCI+PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtcHJvZ1wiPiR7ZG9uZSA/ICdSZWFkeSB0byBUdXJuIEluIScgOiBgT2JqZWN0aXZlOiAke3FwLmNvdW50fSAvICR7dHJhY2tlZC50YXJnZXRDb3VudH1gfSR7b3RoZXJzQ291bnQgPiAwID8gYCBcdTAwQjcgKyR7b3RoZXJzQ291bnR9IG1vcmVgIDogJyd9PC9kaXY+XG4gICAgICA8L2Rpdj5cbiAgICBgO1xuICB9XG5cbiAgcHVibGljIHVwZGF0ZUJhdHRsZUh1ZChcbiAgICBiYXR0bGU6IEJhdHRsZVN0YXRlLFxuICAgIGNhbkFmZm9yZDogKGNhcmRJZDogc3RyaW5nKSA9PiBib29sZWFuXG4gICk6IHZvaWQge1xuICAgIC8vIFBsYXllciBwYW5lbFxuICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdiYXQtcGxheWVyLW5hbWUnKSEudGV4dENvbnRlbnQgPSBiYXR0bGUucGxheWVyLm5hbWU7XG4gICAgY29uc3QgcFNjaG9vbCA9IFNDSE9PTF9JTkZPW2JhdHRsZS5wbGF5ZXIuc2Nob29sXTtcbiAgICBjb25zdCBwU2Nob29sRWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LXBsYXllci1zY2hvb2wnKSE7XG4gICAgcFNjaG9vbEVsLnRleHRDb250ZW50ID0gcFNjaG9vbC5uYW1lO1xuICAgIHBTY2hvb2xFbC5zdHlsZS5jb2xvciA9IHBTY2hvb2wuY29sb3I7XG5cbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LXBsYXllci1ocC10ZXh0JykhLnRleHRDb250ZW50ID0gYCR7YmF0dGxlLnBsYXllci5ocH0gLyAke2JhdHRsZS5wbGF5ZXIubWF4SHB9YDtcbiAgICAoZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2JhdC1wbGF5ZXItaHAtYmFyJykgYXMgSFRNTEVsZW1lbnQpLnN0eWxlLndpZHRoID0gYCR7TWF0aC5tYXgoMCwgKGJhdHRsZS5wbGF5ZXIuaHAgLyBiYXR0bGUucGxheWVyLm1heEhwKSAqIDEwMCl9JWA7XG4gICAgdGhpcy5yZW5kZXJQaXBzKGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdiYXQtcGxheWVyLXBpcHMnKSEsIGJhdHRsZS5wbGF5ZXIucGlwcyk7XG4gICAgdGhpcy5yZW5kZXJUYWdzKGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdiYXQtcGxheWVyLXRhZ3MnKSEsIGJhdHRsZS5wbGF5ZXIuYmxhZGVzLCBiYXR0bGUucGxheWVyLndhcmRzLCBiYXR0bGUucGxheWVyLnRyYXBzKTtcblxuICAgIC8vIE11bHRpLUVuZW15IFBhbmVsc1xuICAgIGNvbnN0IGVuZW1pZXNXcmFwID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2JhdC1lbmVtaWVzLXdyYXAnKSE7XG4gICAgZW5lbWllc1dyYXAuaW5uZXJIVE1MID0gJyc7XG4gICAgYmF0dGxlLmVuZW1pZXMuZm9yRWFjaCgoZW5lbXksIGlkeCkgPT4ge1xuICAgICAgY29uc3QgZVNjaG9vbCA9IFNDSE9PTF9JTkZPW2VuZW15LnNjaG9vbF07XG4gICAgICBjb25zdCBhbGl2ZSA9IGVuZW15LmhwID4gMDtcbiAgICAgIGNvbnN0IGlzVGFyZ2V0ZWQgPSBiYXR0bGUuc2VsZWN0ZWRUYXJnZXRJbmRleCA9PT0gaWR4ICYmIGFsaXZlO1xuICAgICAgY29uc3QgYm94ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBib3guY2xhc3NOYW1lID0gYGdyaW1vaXJlLXBhbmVsIGNvbWJhdGFudC1ib3ggJHtiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxID8gJ2VuZW15LXRhcmdldGFibGUnIDogJyd9ICR7aXNUYXJnZXRlZCA/ICd0YXJnZXRlZCcgOiAnJ30gJHshYWxpdmUgPyAnZGVmZWF0ZWQnIDogJyd9YDtcbiAgICAgIGlmIChhbGl2ZSAmJiBiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxKSB7XG4gICAgICAgIGJveC50aXRsZSA9ICdDbGljayB0byB0YXJnZXQgdGhpcyBmb2UnO1xuICAgICAgICBib3gub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25TZWxlY3RCYXR0bGVUYXJnZXQoaWR4KTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgaHBQY3QgPSBNYXRoLm1heCgwLCAoZW5lbXkuaHAgLyBlbmVteS5tYXhIcCkgKiAxMDApO1xuICAgICAgYm94LmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInN0YXR1cy1oZWFkZXJcIj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cIndpemFyZC1uYW1lXCIgc3R5bGU9XCJmb250LXNpemU6JHtiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxID8gJzE1cHgnIDogJzE4cHgnfVwiPiR7ZW5lbXkubmFtZX08L3NwYW4+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJsZXZlbC1waWxsXCIgc3R5bGU9XCJjb2xvcjoke2VTY2hvb2wuY29sb3J9XCI+JHtlU2Nob29sLm5hbWV9PC9zcGFuPlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgJHtiYXR0bGUuZW5lbWllcy5sZW5ndGggPiAxID8gYDxkaXYgc3R5bGU9XCJkaXNwbGF5OmZsZXg7IGp1c3RpZnktY29udGVudDpzcGFjZS1iZXR3ZWVuOyBhbGlnbi1pdGVtczpjZW50ZXI7XCI+XG4gICAgICAgICAgPHNwYW4gc3R5bGU9XCJmb250LXNpemU6MTFweDsgY29sb3I6dmFyKC0tdGV4dC1tdXRlZCk7XCI+JHtlbmVteS5pc01pbmlvbiA/ICdNaW5pb24nIDogJ0Jvc3MnfTwvc3Bhbj5cbiAgICAgICAgICAke2lzVGFyZ2V0ZWQgPyAnPHNwYW4gY2xhc3M9XCJ0YXJnZXQtYmFkZ2VcIj5UYXJnZXQ8L3NwYW4+JyA6ICFhbGl2ZSA/ICc8c3BhbiBjbGFzcz1cInRhcmdldC1iYWRnZVwiIHN0eWxlPVwiYm9yZGVyLWNvbG9yOiM5NGEzYjg7Y29sb3I6Izk0YTNiODtcIj5EZWZlYXRlZDwvc3Bhbj4nIDogJzxzcGFuIHN0eWxlPVwiZm9udC1zaXplOjExcHg7Y29sb3I6dmFyKC0tdGV4dC1tdXRlZCk7XCI+VGFwIHRvIHRhcmdldDwvc3Bhbj4nfVxuICAgICAgICA8L2Rpdj5gIDogJyd9XG4gICAgICAgIDxkaXYgY2xhc3M9XCJiYXItd3JhcFwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJiYXItbGFiZWxcIj48c3Bhbj5IUDwvc3Bhbj48c3Bhbj4ke2VuZW15LmhwfSAvICR7ZW5lbXkubWF4SHB9PC9zcGFuPjwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJiYXItdHJhY2tcIj48ZGl2IGNsYXNzPVwiYmFyLWZpbGwgaHAtZmlsbFwiIHN0eWxlPVwid2lkdGg6JHtocFBjdH0lXCI+PC9kaXY+PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicGlwLXJvd1wiIGRhdGEtcGlwcz48L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInN0YXR1cy10YWdzXCIgZGF0YS10YWdzPjwvZGl2PlxuICAgICAgYDtcbiAgICAgIHRoaXMucmVuZGVyUGlwcyhib3gucXVlcnlTZWxlY3RvcignW2RhdGEtcGlwc10nKSBhcyBIVE1MRWxlbWVudCwgZW5lbXkucGlwcyk7XG4gICAgICB0aGlzLnJlbmRlclRhZ3MoYm94LnF1ZXJ5U2VsZWN0b3IoJ1tkYXRhLXRhZ3NdJykgYXMgSFRNTEVsZW1lbnQsIGVuZW15LmJsYWRlcywgZW5lbXkud2FyZHMsIGVuZW15LnRyYXBzKTtcbiAgICAgIGVuZW1pZXNXcmFwLmFwcGVuZENoaWxkKGJveCk7XG4gICAgfSk7XG5cbiAgICAvLyBMb2dcbiAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LWxvZycpIS50ZXh0Q29udGVudCA9IGJhdHRsZS5sb2c7XG5cbiAgICAvLyBQYXNzIGJ1dHRvblxuICAgIGNvbnN0IHBhc3NCdG4gPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYnRuLWJhdHRsZS1wYXNzJykgYXMgSFRNTEJ1dHRvbkVsZW1lbnQ7XG4gICAgcGFzc0J0bi5kaXNhYmxlZCA9IGJhdHRsZS50dXJuICE9PSAncGxheWVyJztcblxuICAgIC8vIEhhbmQgY2FyZHNcbiAgICBjb25zdCBoYW5kRWwgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYmF0LWNhcmQtaGFuZCcpITtcbiAgICBoYW5kRWwuaW5uZXJIVE1MID0gJyc7XG4gICAgYmF0dGxlLmhhbmQuZm9yRWFjaCgoY2FyZElkLCBpZHgpID0+IHtcbiAgICAgIGNvbnN0IGNhcmQgPSBDQVJEX01BUFtjYXJkSWRdO1xuICAgICAgaWYgKCFjYXJkKSByZXR1cm47XG4gICAgICBjb25zdCBhZmZvcmRhYmxlID0gYmF0dGxlLnR1cm4gPT09ICdwbGF5ZXInICYmIGNhbkFmZm9yZChjYXJkSWQpO1xuICAgICAgY29uc3Qgc0luZm8gPSBTQ0hPT0xfSU5GT1tjYXJkLnNjaG9vbF07XG5cbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9IGBzcGVsbC1jYXJkICR7YWZmb3JkYWJsZSA/ICcnIDogJ2Rpc2FibGVkJ31gO1xuICAgICAgYnRuLnN0eWxlLmJvcmRlckNvbG9yID0gYWZmb3JkYWJsZSA/IHNJbmZvLmNvbG9yIDogJ3JnYmEoMjU1LDI1NSwyNTUsMC4yMiknO1xuICAgICAgYnRuLmRpc2FibGVkID0gIWFmZm9yZGFibGU7XG4gICAgICBidG4uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC10b3BcIj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtY29zdFwiPiR7Y2FyZC5waXBDb3N0fTwvc3Bhbj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cImNhcmQtc2Nob29sXCIgc3R5bGU9XCJjb2xvcjoke3NJbmZvLmNvbG9yfVwiPiR7c0luZm8ubmFtZX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2FyZC10aXRsZVwiPiR7Y2FyZC5uYW1lfSAke2NhcmQuYW9lID8gJzxzcGFuIGNsYXNzPVwiYW9lLWJhZGdlXCI+QUxMPC9zcGFuPicgOiAnJ308L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtZGVzY1wiPiR7Y2FyZC5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImNhcmQtbWV0YVwiPlxuICAgICAgICAgIDxzcGFuPiR7Y2FyZC50eXBlLnRvVXBwZXJDYXNlKCl9PC9zcGFuPlxuICAgICAgICAgIDxzcGFuPiR7Y2FyZC5hY2N1cmFjeX0lIEFjYzwvc3Bhbj5cbiAgICAgICAgPC9kaXY+XG4gICAgICBgO1xuICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB0aGlzLmNiLm9uUGxheUNhcmQoaWR4KTtcbiAgICAgIGhhbmRFbC5hcHBlbmRDaGlsZChidG4pO1xuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJQaXBzKGNvbnRhaW5lcjogSFRNTEVsZW1lbnQsIHBpcHM6IEFycmF5PHsgcG93ZXI6IGJvb2xlYW4gfT4pOiB2b2lkIHtcbiAgICBjb250YWluZXIuaW5uZXJIVE1MID0gJyc7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCA3OyBpKyspIHtcbiAgICAgIGNvbnN0IG9yYiA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICAgIGlmIChpIDwgcGlwcy5sZW5ndGgpIHtcbiAgICAgICAgb3JiLmNsYXNzTmFtZSA9IGBwaXAtb3JiICR7cGlwc1tpXS5wb3dlciA/ICdwb3dlcicgOiAnJ31gO1xuICAgICAgICBvcmIudGl0bGUgPSBwaXBzW2ldLnBvd2VyID8gJ1Bvd2VyIFBpcCAoMnggZm9yIG1hdGNoaW5nIHNjaG9vbCknIDogJ0FyY2FuZSBQaXAnO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgb3JiLmNsYXNzTmFtZSA9ICdwaXAtb3JiIGVtcHR5JztcbiAgICAgIH1cbiAgICAgIGNvbnRhaW5lci5hcHBlbmRDaGlsZChvcmIpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyVGFncyhjb250YWluZXI6IEhUTUxFbGVtZW50LCBibGFkZXM6IG51bWJlcltdLCB3YXJkczogbnVtYmVyW10sIHRyYXBzOiBudW1iZXJbXSk6IHZvaWQge1xuICAgIGNvbnRhaW5lci5pbm5lckhUTUwgPSAnJztcbiAgICBibGFkZXMuZm9yRWFjaCgoYikgPT4ge1xuICAgICAgY29uc3QgcyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ3NwYW4nKTtcbiAgICAgIHMuY2xhc3NOYW1lID0gJ3N0YXR1cy10YWcgYmxhZGUnO1xuICAgICAgcy50ZXh0Q29udGVudCA9IGArJHtifSUgQmxhZGVgO1xuICAgICAgY29udGFpbmVyLmFwcGVuZENoaWxkKHMpO1xuICAgIH0pO1xuICAgIHdhcmRzLmZvckVhY2goKHcpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgICBzLmNsYXNzTmFtZSA9ICdzdGF0dXMtdGFnJztcbiAgICAgIHMudGV4dENvbnRlbnQgPSBgLSR7d30lIFdhcmRgO1xuICAgICAgY29udGFpbmVyLmFwcGVuZENoaWxkKHMpO1xuICAgIH0pO1xuICAgIHRyYXBzLmZvckVhY2goKHQpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdzcGFuJyk7XG4gICAgICBzLmNsYXNzTmFtZSA9ICdzdGF0dXMtdGFnIHRyYXAnO1xuICAgICAgcy50ZXh0Q29udGVudCA9IGArJHt0fSUgVHJhcGA7XG4gICAgICBjb250YWluZXIuYXBwZW5kQ2hpbGQocyk7XG4gICAgfSk7XG4gIH1cblxuICBwdWJsaWMgb3BlbkdyaW1vaXJlTW9kYWwoXG4gICAgcHJvZzogUGxheWVyUHJvZ3Jlc3Npb24sXG4gICAgdGFiPzogR3JpbW9pcmVUYWIsXG4gICAgYWN0aXZlTW91bnRJZDogTW91bnRJZCB8IG51bGwgPSBudWxsLFxuICAgIGN1cnJlbnRSZWFsbTogUmVhbG1JZCA9ICdzdW5saXRfY291cnR5YXJkJ1xuICApOiB2b2lkIHtcbiAgICB0aGlzLnN0b3BBY3RpdmVNaW5pZ2FtZSgpO1xuICAgIGlmICh0YWIpIHRoaXMuY3VycmVudE1vZGFsVGFiID0gdGFiO1xuICAgIHRoaXMubW9kYWxPcGVuID0gdHJ1ZTtcbiAgICB0aGlzLm1vZGFsVGl0bGUudGV4dENvbnRlbnQgPVxuICAgICAgdGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdxdWVzdHMnXG4gICAgICAgID8gJ1dpemFyZCBRdWVzdCBMb2cnXG4gICAgICAgIDogdGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdtb3VudHMnXG4gICAgICAgICAgPyAnTWFnaWNhbCBNb3VudHMnXG4gICAgICAgICAgOiB0aGlzLmN1cnJlbnRNb2RhbFRhYiA9PT0gJ2RlY2snXG4gICAgICAgICAgICA/ICdTcGVsbCBHcmltb2lyZSAmIERlY2tidWlsZGVyJ1xuICAgICAgICAgICAgOiAnU3BlbGx3ZWF2ZXIgR3JpbW9pcmUnO1xuICAgIHRoaXMubW9kYWxCYWNrZHJvcC5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsVGFicy5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcblxuICAgIGNvbnN0IGFjdGl2ZUNvdW50ID0gUVVFU1RfREVGUy5maWx0ZXIoKHEpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBwcm9nLnF1ZXN0c1txLmlkXT8uc3RhdHVzO1xuICAgICAgcmV0dXJuIHMgPT09ICdhY3RpdmUnIHx8IHMgPT09ICdjb21wbGV0ZWQnO1xuICAgIH0pLmxlbmd0aDtcblxuICAgIGNvbnN0IHRhYnM6IEFycmF5PHsgaWQ6IEdyaW1vaXJlVGFiOyBsYWJlbDogc3RyaW5nIH0+ID0gW1xuICAgICAgeyBpZDogJ3F1ZXN0cycsIGxhYmVsOiBgUXVlc3QgTG9nICgke2FjdGl2ZUNvdW50fSlgIH0sXG4gICAgICB7IGlkOiAnbW91bnRzJywgbGFiZWw6IGBNb3VudHMgKCR7cHJvZy5vd25lZE1vdW50SWRzLmxlbmd0aH0vJHtNT1VOVF9ERUZTLmxlbmd0aH0pYCB9LFxuICAgICAgeyBpZDogJ2dlYXInLCBsYWJlbDogJ0VxdWlwbWVudCAmIENyYWZ0JyB9LFxuICAgICAgeyBpZDogJ2RlY2snLCBsYWJlbDogYFNwZWxsIERlY2sgKCR7cHJvZy5kZWNrQ2FyZElkcy5sZW5ndGh9KWAgfSxcbiAgICAgIHsgaWQ6ICdwZXQnLCBsYWJlbDogJ0NvbXBhbmlvbiBQZXQnIH0sXG4gICAgXTtcbiAgICB0aGlzLm1vZGFsVGFicy5pbm5lckhUTUwgPSAnJztcbiAgICBmb3IgKGNvbnN0IHQgb2YgdGFicykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5jdXJyZW50TW9kYWxUYWIgPT09IHQuaWQgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgIGJ0bi50ZXh0Q29udGVudCA9IHQubGFiZWw7XG4gICAgICBidG4ub25jbGljayA9ICgpID0+IHRoaXMub3BlbkdyaW1vaXJlTW9kYWwocHJvZywgdC5pZCwgYWN0aXZlTW91bnRJZCwgY3VycmVudFJlYWxtKTtcbiAgICAgIHRoaXMubW9kYWxUYWJzLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgfVxuXG4gICAgdGhpcy5tb2RhbEJvZHkuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBpZiAodGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdnZWFyJykge1xuICAgICAgY29uc3Qgc3RhdHMgPSBjb21wdXRlUGxheWVyU3RhdHMocHJvZyk7XG4gICAgICBjb25zdCBzdW1tYXJ5ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBzdW1tYXJ5LmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgc3VtbWFyeS5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+V2l6YXJkIEF0dHJpYnV0ZXMgKEx2LiAke3Byb2cubGV2ZWx9KTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPlxuICAgICAgICAgIE1heCBIUDogPHN0cm9uZz4ke3N0YXRzLm1heEhwfTwvc3Ryb25nPiBcdTAwQjcgU3BlbGwgUG93ZXI6IDxzdHJvbmc+KyR7c3RhdHMuc3BlbGxQb3dlclBjdH0lPC9zdHJvbmc+IFx1MDBCNyBQb3dlciBQaXA6IDxzdHJvbmc+JHtzdGF0cy5wb3dlclBpcENoYW5jZX0lPC9zdHJvbmc+IFx1MDBCNyBEZWZlbnNlOiA8c3Ryb25nPiR7c3RhdHMuZGVmZW5zZVBjdH0lPC9zdHJvbmc+IFx1MDBCNyBDcml0OiA8c3Ryb25nPiR7c3RhdHMuY3JpdENoYW5jZVBjdH0lPC9zdHJvbmc+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPkdvbGQ6IDxzdHJvbmc+JHtwcm9nLmdvbGR9PC9zdHJvbmc+IFx1MDBCNyBBc3RyYWwgRXNzZW5jZTogPHN0cm9uZz4ke3Byb2cuZXNzZW5jZX08L3N0cm9uZz48L2Rpdj5cbiAgICAgIGA7XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChzdW1tYXJ5KTtcblxuICAgICAgY29uc3Qgc2Nob29sQ2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgc2Nob29sQ2FyZC5jbGFzc05hbWUgPSAnaXRlbS1jYXJkJztcbiAgICAgIGNvbnN0IGN1ckluZm8gPSBTQ0hPT0xfSU5GT1t0aGlzLmN1c3RvbS5zY2hvb2xdO1xuICAgICAgc2Nob29sQ2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+QWN0aXZlIEVsZW1lbnRhbCBTY2hvb2wgPHNwYW4gc3R5bGU9XCJjb2xvcjoke2N1ckluZm8uY29sb3J9OyBmb250LXNpemU6MTNweDsgbWFyZ2luLWxlZnQ6NnB4O1wiPiR7Y3VySW5mby5uYW1lfSBBdXJhPC9zcGFuPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiIHN0eWxlPVwibWFyZ2luLWJvdHRvbTo4cHg7XCI+JHtjdXJJbmZvLm1vdHRvfTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiY2hpcC1yb3dcIiBkYXRhLXNjaG9vbC1hdHR1bmU+PC9kaXY+XG4gICAgICBgO1xuICAgICAgY29uc3QgYXR0dW5lUm93ID0gc2Nob29sQ2FyZC5xdWVyeVNlbGVjdG9yKCdbZGF0YS1zY2hvb2wtYXR0dW5lXScpIGFzIEhUTUxFbGVtZW50O1xuICAgICAgY29uc3QgYWxsU2Nob29sczogU2Nob29sSWRbXSA9IFsnZW1iZXInLCAnZnJvc3QnLCAndGVtcGVzdCcsICd2ZXJkYW50JywgJ2FzdHJhbCddO1xuICAgICAgZm9yIChjb25zdCBzIG9mIGFsbFNjaG9vbHMpIHtcbiAgICAgICAgY29uc3QgaW5mbyA9IFNDSE9PTF9JTkZPW3NdO1xuICAgICAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgYnRuLmNsYXNzTmFtZSA9IGBjaGlwLWJ0biAke3RoaXMuY3VzdG9tLnNjaG9vbCA9PT0gcyA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgICBidG4uc3R5bGUuYm9yZGVyQ29sb3IgPSB0aGlzLmN1c3RvbS5zY2hvb2wgPT09IHMgPyBpbmZvLmNvbG9yIDogJyc7XG4gICAgICAgIGJ0bi50ZXh0Q29udGVudCA9IGluZm8ubmFtZTtcbiAgICAgICAgYnRuLnRpdGxlID0gaW5mby5tb3R0bztcbiAgICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5jdXN0b20uc2Nob29sID0gcztcbiAgICAgICAgICB0aGlzLmNiLm9uQ2hhbmdlU2Nob29sKHMpO1xuICAgICAgICB9O1xuICAgICAgICBhdHR1bmVSb3cuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICAgIH1cbiAgICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKHNjaG9vbENhcmQpO1xuXG4gICAgICBjb25zdCBncmlkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBncmlkLmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIEdFQVJfSVRFTVMpIHtcbiAgICAgICAgY29uc3Qgb3duZWQgPSBwcm9nLm93bmVkR2Vhcklkcy5pbmNsdWRlcyhpdGVtLmlkKTtcbiAgICAgICAgY29uc3QgZXF1aXBwZWQgPSBwcm9nLmVxdWlwcGVkW2l0ZW0uc2xvdCBhcyBHZWFyU2xvdF0gPT09IGl0ZW0uaWQ7XG4gICAgICAgIGNvbnN0IGNhcmQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgICAgY2FyZC5jbGFzc05hbWUgPSBgaXRlbS1jYXJkICR7ZXF1aXBwZWQgPyAnZXF1aXBwZWQnIDogJyd9YDtcbiAgICAgICAgY2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tdGl0bGVcIj4ke2l0ZW0ubmFtZX08L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7aXRlbS5yYXJpdHl9ICR7aXRlbS5zbG90LnRvVXBwZXJDYXNlKCl9PC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj4rJHtpdGVtLmJvbnVzSHB9IEhQIFx1MDBCNyArJHtpdGVtLmJvbnVzU3BlbGxQb3dlcn0lIFB3ciBcdTAwQjcgKyR7aXRlbS5ib251c1Bvd2VyUGlwfSUgUFAgXHUwMEI3ICske2l0ZW0uYm9udXNEZWZlbnNlfSUgRGVmPC9kaXY+XG4gICAgICAgIGA7XG4gICAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBidG4uY2xhc3NOYW1lID0gJ2J0biBidG4tc20nO1xuICAgICAgICBpZiAoZXF1aXBwZWQpIHtcbiAgICAgICAgICBidG4udGV4dENvbnRlbnQgPSAnRXF1aXBwZWQnO1xuICAgICAgICAgIGJ0bi5kaXNhYmxlZCA9IHRydWU7XG4gICAgICAgIH0gZWxzZSBpZiAob3duZWQpIHtcbiAgICAgICAgICBidG4udGV4dENvbnRlbnQgPSAnRXF1aXAnO1xuICAgICAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5jYi5vbkVxdWlwR2VhcihpdGVtLmlkKTtcbiAgICAgICAgfSBlbHNlIGlmIChpdGVtLmNyYWZ0R29sZCAhPT0gdW5kZWZpbmVkICYmIGl0ZW0uY3JhZnRFc3NlbmNlICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgICBjb25zdCBjYW5DcmFmdCA9IHByb2cuZ29sZCA+PSBpdGVtLmNyYWZ0R29sZCAmJiBwcm9nLmVzc2VuY2UgPj0gaXRlbS5jcmFmdEVzc2VuY2U7XG4gICAgICAgICAgYnRuLnRleHRDb250ZW50ID0gYENyYWZ0ICgke2l0ZW0uY3JhZnRHb2xkfWcsICR7aXRlbS5jcmFmdEVzc2VuY2V9IEVzcylgO1xuICAgICAgICAgIGJ0bi5kaXNhYmxlZCA9ICFjYW5DcmFmdDtcbiAgICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25DcmFmdEdlYXIoaXRlbS5pZCk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgYnRuLnRleHRDb250ZW50ID0gJ0xvY2tlZCc7XG4gICAgICAgICAgYnRuLmRpc2FibGVkID0gdHJ1ZTtcbiAgICAgICAgfVxuICAgICAgICBjYXJkLmFwcGVuZENoaWxkKGJ0bik7XG4gICAgICAgIGdyaWQuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgICB9XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuY3VycmVudE1vZGFsVGFiID09PSAnZGVjaycpIHtcbiAgICAgIHRoaXMucmVuZGVyRGVja1RhYihwcm9nLCBhY3RpdmVNb3VudElkLCBjdXJyZW50UmVhbG0pO1xuICAgIH0gZWxzZSBpZiAodGhpcy5jdXJyZW50TW9kYWxUYWIgPT09ICdtb3VudHMnKSB7XG4gICAgICB0aGlzLnJlbmRlck1vdW50c1RhYihwcm9nLCBhY3RpdmVNb3VudElkKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuY3VycmVudE1vZGFsVGFiID09PSAncGV0Jykge1xuICAgICAgdGhpcy5yZW5kZXJQZXRUYWIocHJvZywgY3VycmVudFJlYWxtKTtcbiAgICB9IGVsc2UgaWYgKHRoaXMuY3VycmVudE1vZGFsVGFiID09PSAncXVlc3RzJykge1xuICAgICAgdGhpcy5yZW5kZXJRdWVzdExvZ1RhYihwcm9nLCBhY3RpdmVNb3VudElkLCBjdXJyZW50UmVhbG0pO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVuZGVyRGVja1RhYihcbiAgICBwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbixcbiAgICBhY3RpdmVNb3VudElkOiBNb3VudElkIHwgbnVsbCxcbiAgICBjdXJyZW50UmVhbG06IFJlYWxtSWRcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgdW5sb2NrZWRDb3VudCA9IHByb2cudW5sb2NrZWRDYXJkSWRzLmxlbmd0aDtcbiAgICBjb25zdCB0b3RhbENvdW50ID0gU1BFTExfQ0FSRFMubGVuZ3RoO1xuICAgIGNvbnN0IHVubG9ja1BjdCA9IE1hdGgucm91bmQoKHVubG9ja2VkQ291bnQgLyB0b3RhbENvdW50KSAqIDEwMCk7XG5cbiAgICBjb25zdCBoZWFkZXJDYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgaGVhZGVyQ2FyZC5jbGFzc05hbWUgPSAnaXRlbS1jYXJkJztcbiAgICBoZWFkZXJDYXJkLmlubmVySFRNTCA9IGBcbiAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS10aXRsZVwiPlNwZWxsIENvbGxlY3Rpb246ICR7dW5sb2NrZWRDb3VudH0gLyAke3RvdGFsQ291bnR9IFVubG9ja2VkPC9kaXY+XG4gICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGxcIj5BY3RpdmUgRGVjazogJHtwcm9nLmRlY2tDYXJkSWRzLmxlbmd0aH0gQ2FyZHM8L3NwYW4+XG4gICAgICA8L2Rpdj5cbiAgICAgIDxkaXYgY2xhc3M9XCJiYXItdHJhY2tcIiBzdHlsZT1cImhlaWdodDo4cHg7IG1hcmdpbjoycHggMDtcIj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImJhci1maWxsIHhwLWZpbGxcIiBzdHlsZT1cIndpZHRoOiR7dW5sb2NrUGN0fSVcIj48L2Rpdj5cbiAgICAgIDwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5MZXZlbCB1cCB5b3VyIFdpemFyZCBvciBkZWZlYXQgU2NhbGluZyAmYW1wOyBTb3ZlcmVpZ24gQm9zc2VzIHRvIHVubG9jayBwb3dlcmZ1bCBuZXcgc3BlbGxzISBDbGljayB1bmxvY2tlZCBjYXJkcyB0byBhZGQvcmVtb3ZlIGNvcGllcyAobWluIDggY2FyZHMsIG1heCAyIGNvcGllcyBlYWNoKS48L2Rpdj5cbiAgICBgO1xuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGhlYWRlckNhcmQpO1xuXG4gICAgLy8gU2Nob29sIGZpbHRlciByb3dcbiAgICBjb25zdCBzY2hvb2xSb3cgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBzY2hvb2xSb3cuY2xhc3NOYW1lID0gJ3F1ZXN0LWxvZy1maWx0ZXJzJztcbiAgICBjb25zdCBzY2hvb2xDaG9pY2VzOiBBcnJheTx7IGlkOiAnYWxsJyB8IFNjaG9vbElkOyBsYWJlbDogc3RyaW5nIH0+ID0gW1xuICAgICAgeyBpZDogJ2FsbCcsIGxhYmVsOiAnQWxsIFNjaG9vbHMnIH0sXG4gICAgICB7IGlkOiAnZW1iZXInLCBsYWJlbDogJ0VtYmVyJyB9LFxuICAgICAgeyBpZDogJ2Zyb3N0JywgbGFiZWw6ICdGcm9zdCcgfSxcbiAgICAgIHsgaWQ6ICd0ZW1wZXN0JywgbGFiZWw6ICdUZW1wZXN0JyB9LFxuICAgICAgeyBpZDogJ3ZlcmRhbnQnLCBsYWJlbDogJ1ZlcmRhbnQnIH0sXG4gICAgICB7IGlkOiAnYXN0cmFsJywgbGFiZWw6ICdBc3RyYWwnIH0sXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IHNjIG9mIHNjaG9vbENob2ljZXMpIHtcbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9IGBjaGlwLWJ0biAke3RoaXMuZGVja1NjaG9vbEZpbHRlciA9PT0gc2MuaWQgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgIGlmIChzYy5pZCAhPT0gJ2FsbCcpIGJ0bi5zdHlsZS5ib3JkZXJDb2xvciA9IHRoaXMuZGVja1NjaG9vbEZpbHRlciA9PT0gc2MuaWQgPyBTQ0hPT0xfSU5GT1tzYy5pZF0uY29sb3IgOiAnJztcbiAgICAgIGJ0bi50ZXh0Q29udGVudCA9IHNjLmxhYmVsO1xuICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgIHRoaXMuZGVja1NjaG9vbEZpbHRlciA9IHNjLmlkO1xuICAgICAgICB0aGlzLm9wZW5Hcmltb2lyZU1vZGFsKHByb2csICdkZWNrJywgYWN0aXZlTW91bnRJZCwgY3VycmVudFJlYWxtKTtcbiAgICAgIH07XG4gICAgICBzY2hvb2xSb3cuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoc2Nob29sUm93KTtcblxuICAgIC8vIExvY2sgc3RhdHVzIGZpbHRlciByb3dcbiAgICBjb25zdCBsb2NrUm93ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgbG9ja1Jvdy5jbGFzc05hbWUgPSAncXVlc3QtbG9nLWZpbHRlcnMnO1xuICAgIGNvbnN0IGxvY2tDaG9pY2VzOiBBcnJheTx7IGlkOiAnYWxsJyB8ICd1bmxvY2tlZCcgfCAnbG9ja2VkJzsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdhbGwnLCBsYWJlbDogJ0FsbCBTcGVsbHMnIH0sXG4gICAgICB7IGlkOiAndW5sb2NrZWQnLCBsYWJlbDogYFVubG9ja2VkICgke3VubG9ja2VkQ291bnR9KWAgfSxcbiAgICAgIHsgaWQ6ICdsb2NrZWQnLCBsYWJlbDogYExvY2tlZCAoJHt0b3RhbENvdW50IC0gdW5sb2NrZWRDb3VudH0pYCB9LFxuICAgIF07XG4gICAgZm9yIChjb25zdCBsayBvZiBsb2NrQ2hvaWNlcykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5kZWNrTG9ja0ZpbHRlciA9PT0gbGsuaWQgPyAnc2VsZWN0ZWQnIDogJyd9YDtcbiAgICAgIGJ0bi50ZXh0Q29udGVudCA9IGxrLmxhYmVsO1xuICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgIHRoaXMuZGVja0xvY2tGaWx0ZXIgPSBsay5pZDtcbiAgICAgICAgdGhpcy5vcGVuR3JpbW9pcmVNb2RhbChwcm9nLCAnZGVjaycsIGFjdGl2ZU1vdW50SWQsIGN1cnJlbnRSZWFsbSk7XG4gICAgICB9O1xuICAgICAgbG9ja1Jvdy5hcHBlbmRDaGlsZChidG4pO1xuICAgIH1cbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChsb2NrUm93KTtcblxuICAgIGNvbnN0IGZpbHRlcmVkQ2FyZHMgPSBTUEVMTF9DQVJEUy5maWx0ZXIoKGMpID0+IHtcbiAgICAgIGlmICh0aGlzLmRlY2tTY2hvb2xGaWx0ZXIgIT09ICdhbGwnICYmIGMuc2Nob29sICE9PSB0aGlzLmRlY2tTY2hvb2xGaWx0ZXIpIHJldHVybiBmYWxzZTtcbiAgICAgIGNvbnN0IHVubG9ja2VkID0gcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoYy5pZCk7XG4gICAgICBpZiAodGhpcy5kZWNrTG9ja0ZpbHRlciA9PT0gJ3VubG9ja2VkJyAmJiAhdW5sb2NrZWQpIHJldHVybiBmYWxzZTtcbiAgICAgIGlmICh0aGlzLmRlY2tMb2NrRmlsdGVyID09PSAnbG9ja2VkJyAmJiB1bmxvY2tlZCkgcmV0dXJuIGZhbHNlO1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfSkuc29ydCgoYSwgYikgPT4ge1xuICAgICAgY29uc3QgYVVubCA9IHByb2cudW5sb2NrZWRDYXJkSWRzLmluY2x1ZGVzKGEuaWQpID8gMCA6IDE7XG4gICAgICBjb25zdCBiVW5sID0gcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoYi5pZCkgPyAwIDogMTtcbiAgICAgIGlmIChhVW5sICE9PSBiVW5sKSByZXR1cm4gYVVubCAtIGJVbmw7XG4gICAgICByZXR1cm4gYS51bmxvY2tMZXZlbCAtIGIudW5sb2NrTGV2ZWwgfHwgYS5waXBDb3N0IC0gYi5waXBDb3N0O1xuICAgIH0pO1xuXG4gICAgY29uc3QgZ3JpZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIGdyaWQuY2xhc3NOYW1lID0gJ2dyaWQtMic7XG4gICAgZm9yIChjb25zdCBjIG9mIGZpbHRlcmVkQ2FyZHMpIHtcbiAgICAgIGNvbnN0IHVubG9ja2VkID0gcHJvZy51bmxvY2tlZENhcmRJZHMuaW5jbHVkZXMoYy5pZCk7XG4gICAgICBjb25zdCBjb3VudCA9IHByb2cuZGVja0NhcmRJZHMuZmlsdGVyKChpZCkgPT4gaWQgPT09IGMuaWQpLmxlbmd0aDtcbiAgICAgIGNvbnN0IHNJbmZvID0gU0NIT09MX0lORk9bYy5zY2hvb2xdO1xuICAgICAgY29uc3QgaXNCb3NzQ2FyZCA9IGMudW5sb2NrU291cmNlID09PSAnc2NhbGluZ19ib3NzJyB8fCBjLnVubG9ja1NvdXJjZSA9PT0gJ2ZpbmFsX2Jvc3MnO1xuXG4gICAgICBjb25zdCBjYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBjYXJkLmNsYXNzTmFtZSA9IGBpdGVtLWNhcmQgJHshdW5sb2NrZWQgPyAnbG9ja2VkLWNhcmQnIDogY291bnQgPiAwID8gJ2VxdWlwcGVkJyA6ICcnfWA7XG4gICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LWNhcmQtaGVhZGVyXCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tdGl0bGVcIiBzdHlsZT1cImNvbG9yOiR7c0luZm8uY29sb3J9XCI+JHtjLm5hbWV9ICgke2MucGlwQ29zdH0gUGlwKTwvZGl2PlxuICAgICAgICAgICR7Yy5hb2UgPyAnPHNwYW4gY2xhc3M9XCJhb2UtYmFkZ2VcIj5BTEwgRk9FUzwvc3Bhbj4nIDogJyd9XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7c0luZm8ubmFtZX0gXHUwMEI3ICR7Yy50eXBlLnRvVXBwZXJDYXNlKCl9IFx1MDBCNyAke2MuYWNjdXJhY3l9JSBBY2Mke2MudW5sb2NrTGV2ZWwgPCA5MCA/IGAgXHUwMEI3IEx2LiR7Yy51bmxvY2tMZXZlbH1gIDogJyBcdTAwQjcgQm9zcyBSZWxpYyd9PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+JHtjLmRlc2NyaXB0aW9ufTwvZGl2PlxuICAgICAgYDtcblxuICAgICAgaWYgKCF1bmxvY2tlZCkge1xuICAgICAgICBjb25zdCBsb2NrRWwgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgICAgbG9ja0VsLmlubmVySFRNTCA9IGA8c3BhbiBjbGFzcz1cImxvY2stcGlsbCAke2lzQm9zc0NhcmQgPyAnYm9zcycgOiAnJ31cIj5cdUQ4M0RcdUREMTIgJHtnZXRDYXJkVW5sb2NrTGFiZWwoYyl9PC9zcGFuPmA7XG4gICAgICAgIGNhcmQuYXBwZW5kQ2hpbGQobG9ja0VsKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBidG4uY2xhc3NOYW1lID0gJ2J0biBidG4tc20nO1xuICAgICAgICBidG4udGV4dENvbnRlbnQgPSBjb3VudCA9PT0gMCA/ICdBZGQgdG8gRGVjayAoMCknIDogY291bnQgPT09IDEgPyAnSW4gRGVjazogMSAoQWRkIDJuZCknIDogJ0luIERlY2s6IDIgKFJlbW92ZSknO1xuICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25Ub2dnbGVEZWNrQ2FyZChjLmlkKTtcbiAgICAgICAgY2FyZC5hcHBlbmRDaGlsZChidG4pO1xuICAgICAgfVxuICAgICAgZ3JpZC5hcHBlbmRDaGlsZChjYXJkKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoZ3JpZCk7XG4gIH1cblxuICBwcml2YXRlIHJlbmRlck1vdW50c1RhYihwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbiwgYWN0aXZlTW91bnRJZDogTW91bnRJZCB8IG51bGwpOiB2b2lkIHtcbiAgICBjb25zdCBpbnRybyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIGludHJvLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgIGludHJvLmlubmVySFRNTCA9IGBcbiAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+U3VtbW9uYWJsZSBNYWdpY2FsIE1vdW50czwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5QcmVzcyA8c3Ryb25nPk08L3N0cm9uZz4gb3IgY2xpY2sgPHN0cm9uZz5Nb3VudDwvc3Ryb25nPiBvbiB0aGUgSFVEIHRvIHN1bW1vbiB5b3VyIHNlbGVjdGVkIG1vdW50IGFjcm9zcyBhbnkgb3BlbiByZWFsbS4gWW91IHdpbGwgYXV0b21hdGljYWxseSBkaXNtb3VudCB3aGVuIGVudGVyaW5nIGR1ZWxzIG9yIHN0ZXBwaW5nIHRocm91Z2ggQXN0cmFsIFNwaXJlIHBvcnRhbHMuPC9kaXY+XG4gICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPkdvbGQ6IDxzdHJvbmc+JHtwcm9nLmdvbGR9PC9zdHJvbmc+IFx1MDBCNyBBc3RyYWwgRXNzZW5jZTogPHN0cm9uZz4ke3Byb2cuZXNzZW5jZX08L3N0cm9uZz48L2Rpdj5cbiAgICBgO1xuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGludHJvKTtcblxuICAgIGNvbnN0IGdyaWQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBncmlkLmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgIGZvciAoY29uc3QgbSBvZiBNT1VOVF9ERUZTKSB7XG4gICAgICBjb25zdCBvd25lZCA9IHByb2cub3duZWRNb3VudElkcy5pbmNsdWRlcyhtLmlkKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID0gcHJvZy5zZWxlY3RlZE1vdW50SWQgPT09IG0uaWQ7XG4gICAgICBjb25zdCByaWRpbmcgPSBhY3RpdmVNb3VudElkID09PSBtLmlkO1xuICAgICAgY29uc3Qgc3BlZWRQY3QgPSBNYXRoLnJvdW5kKChtLnNwZWVkTXVsdGlwbGllciAtIDEpICogMTAwKTtcblxuICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgY2FyZC5jbGFzc05hbWUgPSBgaXRlbS1jYXJkICR7c2VsZWN0ZWQgPyAnZXF1aXBwZWQnIDogJyd9YDtcbiAgICAgIGNhcmQuaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtY2FyZC1oZWFkZXJcIj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS10aXRsZVwiPiR7bS5uYW1lfTwvZGl2PlxuICAgICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgJHtyaWRpbmcgPyAncmVhZHknIDogJyd9XCI+JHtyaWRpbmcgPyAnUklESU5HJyA6IHNlbGVjdGVkID8gJ1NFTEVDVEVEJyA6IG93bmVkID8gJ09XTkVEJyA6ICdMT0NLRUQnfTwvc3Bhbj5cbiAgICAgICAgPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCIgc3R5bGU9XCJjb2xvcjp2YXIoLS1nb2xkKTsgZm9udC13ZWlnaHQ6NzAwO1wiPiR7bS5jYXRlZ29yeX0gXHUwMEI3ICske3NwZWVkUGN0fSUgTW92ZSBTcGVlZDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7bS5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgIGA7XG5cbiAgICAgIGNvbnN0IGFjdGlvblJvdyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgYWN0aW9uUm93LnN0eWxlLmRpc3BsYXkgPSAnZmxleCc7XG4gICAgICBhY3Rpb25Sb3cuc3R5bGUuZ2FwID0gJzZweCc7XG4gICAgICBhY3Rpb25Sb3cuc3R5bGUubWFyZ2luVG9wID0gJzRweCc7XG5cbiAgICAgIGlmIChvd25lZCkge1xuICAgICAgICBpZiAoIXNlbGVjdGVkKSB7XG4gICAgICAgICAgY29uc3Qgc2VsQnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgICAgc2VsQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICAgICAgICBzZWxCdG4udGV4dENvbnRlbnQgPSAnU2VsZWN0JztcbiAgICAgICAgICBzZWxCdG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25TZWxlY3RNb3VudChtLmlkKTtcbiAgICAgICAgICBhY3Rpb25Sb3cuYXBwZW5kQ2hpbGQoc2VsQnRuKTtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCByaWRlQnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIHJpZGVCdG4uY2xhc3NOYW1lID0gYGJ0biBidG4tc20gJHtyaWRpbmcgPyAnJyA6ICdidG4tcHJpbWFyeSd9YDtcbiAgICAgICAgcmlkZUJ0bi50ZXh0Q29udGVudCA9IHJpZGluZyA/ICdEaXNtb3VudCcgOiAnU3VtbW9uICYgUmlkZSc7XG4gICAgICAgIHJpZGVCdG4ub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICBpZiAoIXNlbGVjdGVkKSB0aGlzLmNiLm9uU2VsZWN0TW91bnQobS5pZCk7XG4gICAgICAgICAgdGhpcy5jYi5vblRvZ2dsZU1vdW50KCk7XG4gICAgICAgICAgdGhpcy5jbG9zZU1vZGFsKCk7XG4gICAgICAgIH07XG4gICAgICAgIGFjdGlvblJvdy5hcHBlbmRDaGlsZChyaWRlQnRuKTtcbiAgICAgIH0gZWxzZSBpZiAobS51bmxvY2tHb2xkICE9PSB1bmRlZmluZWQgJiYgbS51bmxvY2tFc3NlbmNlICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgY29uc3QgY2FuVW5sb2NrID0gcHJvZy5nb2xkID49IG0udW5sb2NrR29sZCAmJiBwcm9nLmVzc2VuY2UgPj0gbS51bmxvY2tFc3NlbmNlO1xuICAgICAgICBjb25zdCB1bmxvY2tCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgICAgdW5sb2NrQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtIGJ0bi1wcmltYXJ5JztcbiAgICAgICAgdW5sb2NrQnRuLmRpc2FibGVkID0gIWNhblVubG9jaztcbiAgICAgICAgdW5sb2NrQnRuLnRleHRDb250ZW50ID0gYFVubG9jayAoJHttLnVubG9ja0dvbGR9ZywgJHttLnVubG9ja0Vzc2VuY2V9IEVzcylgO1xuICAgICAgICB1bmxvY2tCdG4ub25jbGljayA9ICgpID0+IHRoaXMuY2Iub25VbmxvY2tNb3VudChtLmlkKTtcbiAgICAgICAgYWN0aW9uUm93LmFwcGVuZENoaWxkKHVubG9ja0J0bik7XG5cbiAgICAgICAgaWYgKG0udW5sb2NrUXVlc3RJZCkge1xuICAgICAgICAgIGNvbnN0IHFIaW50ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICAgICAgcUhpbnQuY2xhc3NOYW1lID0gJ3F1ZXN0LXJlYWxtLWhpbnQnO1xuICAgICAgICAgIHFIaW50LnRleHRDb250ZW50ID0gJ09yIGNvbXBsZXRlIFwiSGVhcnQgb2YgdGhlIFN0b3JtbG9yZFwiIGluIFRlbXBlc3QgQ3JhZ3MuJztcbiAgICAgICAgICBjYXJkLmFwcGVuZENoaWxkKHFIaW50KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgY2FyZC5hcHBlbmRDaGlsZChhY3Rpb25Sb3cpO1xuICAgICAgZ3JpZC5hcHBlbmRDaGlsZChjYXJkKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoZ3JpZCk7XG4gIH1cblxuICBwcml2YXRlIHJlbmRlclBldFRhYihwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbiwgY3VycmVudFJlYWxtOiBSZWFsbUlkKTogdm9pZCB7XG4gICAgY29uc3QgcFN0YXRzID0gcHJvZy5wZXQuc3RhdHMgfHwgeyBwb3dlcjogMCwgZ3VhcmQ6IDAsIGNyaXQ6IDAsIHBpcDogMCB9O1xuICAgIGNvbnN0IHRvdGFsU25hY2tzID1cbiAgICAgIChwcm9nLnBldFNuYWNrcz8uc3Rhcl9iZXJyeSB8fCAwKSArXG4gICAgICAocHJvZy5wZXRTbmFja3M/LmVtYmVyX2Jpc2N1aXQgfHwgMCkgK1xuICAgICAgKHByb2cucGV0U25hY2tzPy5hZXRoZXJfdGFydCB8fCAwKTtcblxuICAgIGNvbnN0IHBldENhcmQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBwZXRDYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQgZXF1aXBwZWQnO1xuICAgIHBldENhcmQuaW5uZXJIVE1MID0gYFxuICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LWNhcmQtaGVhZGVyXCI+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHtwcm9nLnBldC5uYW1lfSBcdTIwMTQgQXN0cmFsIEZhbWlsaWFyIChMdi4gJHtwcm9nLnBldC5sZXZlbH0pPC9kaXY+XG4gICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgcmVhZHlcIj5TbmFja3M6ICR7dG90YWxTbmFja3N9PC9zcGFuPlxuICAgICAgPC9kaXY+XG4gICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPlBldCBYUDogJHtwcm9nLnBldC54cH0gLyAke3Byb2cucGV0LnhwVG9OZXh0fTwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cImJhci10cmFja1wiIHN0eWxlPVwibWFyZ2luOjRweCAwO1wiPjxkaXYgY2xhc3M9XCJiYXItZmlsbCBwZXQtZmlsbFwiIHN0eWxlPVwid2lkdGg6JHtNYXRoLm1pbigxMDAsIChwcm9nLnBldC54cCAvIHByb2cucGV0LnhwVG9OZXh0KSAqIDEwMCl9JVwiPjwvZGl2PjwvZGl2PlxuICAgICAgPGRpdiBjbGFzcz1cInBldC1zdGF0LWdyaWRcIj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInBldC1zdGF0LXBpbGxcIj48ZGl2IGNsYXNzPVwidmFsXCI+JHtwU3RhdHMucG93ZXJ9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPlBvd2VyICgrJHtwU3RhdHMucG93ZXJ9JSBEbWcpPC9kaXY+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmd1YXJkfTwvZGl2PjxkaXYgY2xhc3M9XCJsYmxcIj5HdWFyZCAoKyR7cFN0YXRzLmd1YXJkICogNH0gSFApPC9kaXY+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmNyaXR9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPkNyaXQgKCske01hdGgucm91bmQocFN0YXRzLmNyaXQgKiAxLjUpfSUpPC9kaXY+PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLnBpcH08L2Rpdj48ZGl2IGNsYXNzPVwibGJsXCI+UGlwICgrJHtwU3RhdHMucGlwfSUgUFApPC9kaXY+PC9kaXY+XG4gICAgICA8L2Rpdj5cbiAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+Q29tYmluZWQgQmF0dGxlIEJvbnVzZXM6IDxzdHJvbmc+KyR7cHJvZy5wZXQubGV2ZWwgKiAxMiArIHBTdGF0cy5ndWFyZCAqIDR9IEhQPC9zdHJvbmc+IFx1MDBCNyA8c3Ryb25nPiske3Byb2cucGV0LmxldmVsICogMyArIHBTdGF0cy5wb3dlcn0lIFNwZWxsIFBvd2VyPC9zdHJvbmc+IFx1MDBCNyA8c3Ryb25nPiske3Byb2cucGV0LmxldmVsICogMyArIHBTdGF0cy5waXB9JSBQb3dlciBQaXA8L3N0cm9uZz4gXHUwMEI3IDxzdHJvbmc+KyR7TWF0aC5yb3VuZChwU3RhdHMuY3JpdCAqIDEuNSl9JSBDcml0PC9zdHJvbmc+PC9kaXY+XG4gICAgYDtcblxuICAgIGNvbnN0IGFjdGlvbkJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgIGFjdGlvbkJ0bi5jbGFzc05hbWUgPSAnYnRuIGJ0bi1wcmltYXJ5JztcbiAgICBhY3Rpb25CdG4uc3R5bGUubWFyZ2luVG9wID0gJzhweCc7XG4gICAgaWYgKGN1cnJlbnRSZWFsbSA9PT0gJ3N1bmxpdF9jb3VydHlhcmQnKSB7XG4gICAgICBhY3Rpb25CdG4udGV4dENvbnRlbnQgPSAnRW50ZXIgUGV0IFRyYWluaW5nIFBhdmlsaW9uJztcbiAgICAgIGFjdGlvbkJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5jYi5vbk9wZW5QZXRQYXZpbGlvbigpO1xuICAgIH0gZWxzZSB7XG4gICAgICBhY3Rpb25CdG4udGV4dENvbnRlbnQgPSAnVmlzaXQgUGV0IE1hc3RlciBSb3dhbiBpbiBTdW5saXQgQ291cnR5YXJkIHRvIFRyYWluJztcbiAgICAgIGFjdGlvbkJ0bi5kaXNhYmxlZCA9IHRydWU7XG4gICAgfVxuICAgIHBldENhcmQuYXBwZW5kQ2hpbGQoYWN0aW9uQnRuKTtcbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChwZXRDYXJkKTtcblxuICAgIC8vIFNuYWNrIFBhbnRyeSBzdW1tYXJ5XG4gICAgY29uc3QgcGFudHJ5ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgcGFudHJ5LmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgIGZvciAoY29uc3QgcyBvZiBQRVRfU05BQ0tTKSB7XG4gICAgICBjb25zdCBxdHkgPSBwcm9nLnBldFNuYWNrcz8uW3MuaWRdIHx8IDA7XG4gICAgICBjb25zdCBzYyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgc2MuY2xhc3NOYW1lID0gJ2l0ZW0tY2FyZCc7XG4gICAgICBzYy5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke3MuY29sb3J9XCI+JHtzLm5hbWV9PC9kaXY+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJzdGF0dXMtcGlsbFwiPk93bmVkOiAke3F0eX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiske3MueHBCb251c30gQmFzZSBQZXQgWFAgXHUwMEI3ICske3MucG93ZXJHYWlufSBQd3IgXHUwMEI3ICske3MuZ3VhcmRHYWlufSBHcmQgXHUwMEI3ICske3MuY3JpdEdhaW59IENyaXQgXHUwMEI3ICske3MucGlwR2Fpbn0gUGlwPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+JHtzLmRlc2NyaXB0aW9ufTwvZGl2PlxuICAgICAgYDtcbiAgICAgIHBhbnRyeS5hcHBlbmRDaGlsZChzYyk7XG4gICAgfVxuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKHBhbnRyeSk7XG4gIH1cblxuICBwdWJsaWMgb3BlblBldFBhdmlsaW9uKHByb2c6IFBsYXllclByb2dyZXNzaW9uLCB2aWV3OiAnaHViJyB8ICdzaG9wJyA9ICdodWInKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICB0aGlzLm1vZGFsT3BlbiA9IHRydWU7XG4gICAgdGhpcy5tb2RhbFRpdGxlLnRleHRDb250ZW50ID0gJ1NhbmN0dWFyeSBQZXQgVHJhaW5pbmcgUGF2aWxpb24nO1xuICAgIHRoaXMubW9kYWxCYWNrZHJvcC5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsVGFicy5jbGFzc0xpc3QucmVtb3ZlKCdoaWRkZW4nKTtcblxuICAgIGNvbnN0IHRvdGFsU25hY2tzID1cbiAgICAgIChwcm9nLnBldFNuYWNrcz8uc3Rhcl9iZXJyeSB8fCAwKSArXG4gICAgICAocHJvZy5wZXRTbmFja3M/LmVtYmVyX2Jpc2N1aXQgfHwgMCkgK1xuICAgICAgKHByb2cucGV0U25hY2tzPy5hZXRoZXJfdGFydCB8fCAwKTtcblxuICAgIHRoaXMubW9kYWxUYWJzLmlubmVySFRNTCA9ICcnO1xuICAgIGNvbnN0IHRhYkRlZnM6IEFycmF5PHsgaWQ6ICdodWInIHwgJ3Nob3AnOyBsYWJlbDogc3RyaW5nIH0+ID0gW1xuICAgICAgeyBpZDogJ2h1YicsIGxhYmVsOiBgVHJhaW5pbmcgR2FtZXMgKCR7cHJvZy5wZXQubmFtZX0gTHYuJHtwcm9nLnBldC5sZXZlbH0pYCB9LFxuICAgICAgeyBpZDogJ3Nob3AnLCBsYWJlbDogYFBldCBTbmFjayBTaG9wICgke3Byb2cuZ29sZH1nIFx1MDBCNyAke3RvdGFsU25hY2tzfSBPd25lZClgIH0sXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IHQgb2YgdGFiRGVmcykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dmlldyA9PT0gdC5pZCA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgYnRuLnRleHRDb250ZW50ID0gdC5sYWJlbDtcbiAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgdC5pZCk7XG4gICAgICB0aGlzLm1vZGFsVGFicy5hcHBlbmRDaGlsZChidG4pO1xuICAgIH1cblxuICAgIHRoaXMubW9kYWxCb2R5LmlubmVySFRNTCA9ICcnO1xuXG4gICAgaWYgKHZpZXcgPT09ICdodWInKSB7XG4gICAgICBjb25zdCBwU3RhdHMgPSBwcm9nLnBldC5zdGF0cyB8fCB7IHBvd2VyOiAwLCBndWFyZDogMCwgY3JpdDogMCwgcGlwOiAwIH07XG4gICAgICBjb25zdCBiYW5uZXIgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgIGJhbm5lci5jbGFzc05hbWUgPSAnaXRlbS1jYXJkIGVxdWlwcGVkJztcbiAgICAgIGJhbm5lci5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHtwcm9nLnBldC5uYW1lfSBcdTIwMTQgTHYuICR7cHJvZy5wZXQubGV2ZWx9ICgke3Byb2cucGV0LnhwfS8ke3Byb2cucGV0LnhwVG9OZXh0fSBYUCk8L2Rpdj5cbiAgICAgICAgICA8c3BhbiBjbGFzcz1cInN0YXR1cy1waWxsIHJlYWR5XCI+U25hY2tzIFJlYWR5OiAke3RvdGFsU25hY2tzfTwvc3Bhbj5cbiAgICAgICAgPC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+Q29tcGxldGUgYSBxdWljayB0cmFpbmluZyBtaW5pZ2FtZSB0byBlYXJuIGEgUmFuayBNdWx0aXBsaWVyICh1cCB0byAxLjg1eCksIHRoZW4gZmVlZCAke3Byb2cucGV0Lm5hbWV9IGEgUGV0IFNuYWNrIGZvciBtYXNzaXZlIFhQIGFuZCBwZXJtYW5lbnQgYmF0dGxlIHN0YXRzITwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwicGV0LXN0YXQtZ3JpZFwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLnBvd2VyfTwvZGl2PjxkaXYgY2xhc3M9XCJsYmxcIj5Qb3dlcjwvZGl2PjwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmd1YXJkfTwvZGl2PjxkaXYgY2xhc3M9XCJsYmxcIj5HdWFyZDwvZGl2PjwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJwZXQtc3RhdC1waWxsXCI+PGRpdiBjbGFzcz1cInZhbFwiPiR7cFN0YXRzLmNyaXR9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPkNyaXQ8L2Rpdj48L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicGV0LXN0YXQtcGlsbFwiPjxkaXYgY2xhc3M9XCJ2YWxcIj4ke3BTdGF0cy5waXB9PC9kaXY+PGRpdiBjbGFzcz1cImxibFwiPlBpcCBNYXN0ZXJ5PC9kaXY+PC9kaXY+XG4gICAgICAgIDwvZGl2PlxuICAgICAgYDtcbiAgICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGJhbm5lcik7XG5cbiAgICAgIGNvbnN0IGdyaWQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICAgIGdyaWQuY2xhc3NOYW1lID0gJ2dyaWQtMic7XG4gICAgICBmb3IgKGNvbnN0IG1nIG9mIFBFVF9NSU5JR0FNRVMpIHtcbiAgICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgICBjYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgICBjYXJkLnN0eWxlLmJvcmRlckNvbG9yID0gbWcuYWNjZW50O1xuICAgICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtY2FyZC1oZWFkZXJcIj5cbiAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke21nLmFjY2VudH1cIj4ke21nLnRpdGxlfTwvZGl2PlxuICAgICAgICAgICAgPHNwYW4gY2xhc3M9XCJzdGF0dXMtcGlsbFwiPiR7bWcuc3RhdExhYmVsfTwvc3Bhbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7bWcuc3VidGl0bGV9PC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIiBzdHlsZT1cImNvbG9yOnZhcigtLWdvbGQpO1wiPkNvbnRyb2xzOiAke21nLmNvbnRyb2xzSGludH08L2Rpdj5cbiAgICAgICAgYDtcbiAgICAgICAgY29uc3QgcGxheUJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICBwbGF5QnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtIGJ0bi1wcmltYXJ5JztcbiAgICAgICAgcGxheUJ0bi50ZXh0Q29udGVudCA9IGBQbGF5ICR7bWcudGl0bGV9YDtcbiAgICAgICAgcGxheUJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5sYXVuY2hNaW5pZ2FtZShtZy5pZCwgcHJvZyk7XG4gICAgICAgIGNhcmQuYXBwZW5kQ2hpbGQocGxheUJ0bik7XG4gICAgICAgIGdyaWQuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgICB9XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3Qgc2hvcEludHJvID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBzaG9wSW50cm8uY2xhc3NOYW1lID0gJ2l0ZW0tY2FyZCc7XG4gICAgICBzaG9wSW50cm8uaW5uZXJIVE1MID0gYFxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS10aXRsZVwiPlBldCBNYXN0ZXIgUm93YW4ncyBTbmFjayBQYW50cnk8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5TcGVuZCBHb2xkIHRvIHN0b2NrIHVwIG9uIFBldCBTbmFja3MsIG9yIGVhcm4gdGhlbSBhcyBkcm9wcyBmcm9tIGJhdHRsZXMgYW5kIHF1ZXN0cyEgQ3VycmVudCBHb2xkOiA8c3Ryb25nPiR7cHJvZy5nb2xkfWc8L3N0cm9uZz48L2Rpdj5cbiAgICAgIGA7XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChzaG9wSW50cm8pO1xuXG4gICAgICBjb25zdCBncmlkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBncmlkLmNsYXNzTmFtZSA9ICdncmlkLTInO1xuICAgICAgZm9yIChjb25zdCBzIG9mIFBFVF9TTkFDS1MpIHtcbiAgICAgICAgY29uc3QgcXR5ID0gcHJvZy5wZXRTbmFja3M/LltzLmlkXSB8fCAwO1xuICAgICAgICBjb25zdCBjYW5CdXkgPSBwcm9nLmdvbGQgPj0gcy5jb3N0R29sZDtcbiAgICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgICBjYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgICA8ZGl2IGNsYXNzPVwicXVlc3QtY2FyZC1oZWFkZXJcIj5cbiAgICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke3MuY29sb3J9XCI+JHtzLm5hbWV9PC9kaXY+XG4gICAgICAgICAgICA8c3BhbiBjbGFzcz1cInN0YXR1cy1waWxsXCI+T3duZWQ6ICR7cXR5fTwvc3Bhbj5cbiAgICAgICAgICA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7cy5yYXJpdHl9IFNuYWNrIFx1MDBCNyArJHtzLnhwQm9udXN9IEJhc2UgUGV0IFhQPC9kaXY+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5TdGF0czogKyR7cy5wb3dlckdhaW59IFB3ciBcdTAwQjcgKyR7cy5ndWFyZEdhaW59IEdyZCBcdTAwQjcgKyR7cy5jcml0R2Fpbn0gQ3JpdCBcdTAwQjcgKyR7cy5waXBHYWlufSBQaXA8L2Rpdj5cbiAgICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7cy5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgICAgYDtcbiAgICAgICAgY29uc3QgYnV5QnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICAgIGJ1eUJ0bi5jbGFzc05hbWUgPSAnYnRuIGJ0bi1zbSBidG4tcHJpbWFyeSc7XG4gICAgICAgIGJ1eUJ0bi5kaXNhYmxlZCA9ICFjYW5CdXk7XG4gICAgICAgIGJ1eUJ0bi50ZXh0Q29udGVudCA9IGBCdXkgZm9yICR7cy5jb3N0R29sZH0gR29sZGA7XG4gICAgICAgIGJ1eUJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5jYi5vbkJ1eVBldFNuYWNrKHMuaWQpO1xuICAgICAgICBjYXJkLmFwcGVuZENoaWxkKGJ1eUJ0bik7XG4gICAgICAgIGdyaWQuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgICB9XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGxhdW5jaE1pbmlnYW1lKG1pbmlnYW1lSWQ6IE1pbmlnYW1lSWQsIHByb2c6IFBsYXllclByb2dyZXNzaW9uKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICBjb25zdCBtZXRhID0gUEVUX01JTklHQU1FUy5maW5kKChtKSA9PiBtLmlkID09PSBtaW5pZ2FtZUlkKSE7XG4gICAgdGhpcy5tb2RhbFRpdGxlLnRleHRDb250ZW50ID0gYFBldCBUcmFpbmluZzogJHttZXRhLnRpdGxlfWA7XG4gICAgdGhpcy5tb2RhbFRhYnMuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgdGhpcy5tb2RhbEJvZHkuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBjb25zdCBzdGFnZSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIHN0YWdlLmNsYXNzTmFtZSA9ICdtaW5pZ2FtZS1zdGFnZSc7XG5cbiAgICBjb25zdCBoaW50ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgaGludC5jbGFzc05hbWUgPSAnaXRlbS1zdGF0cyc7XG4gICAgaGludC5zdHlsZS50ZXh0QWxpZ24gPSAnY2VudGVyJztcbiAgICBoaW50LnRleHRDb250ZW50ID0gYCR7bWV0YS5zdWJ0aXRsZX0gKCR7bWV0YS5jb250cm9sc0hpbnR9KWA7XG4gICAgc3RhZ2UuYXBwZW5kQ2hpbGQoaGludCk7XG5cbiAgICBjb25zdCBjYW52YXMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdjYW52YXMnKTtcbiAgICBjYW52YXMuY2xhc3NOYW1lID0gJ21pbmlnYW1lLWNhbnZhcyc7XG4gICAgc3RhZ2UuYXBwZW5kQ2hpbGQoY2FudmFzKTtcblxuICAgIGNvbnN0IGJhY2tCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBiYWNrQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICBiYWNrQnRuLnRleHRDb250ZW50ID0gJ0NhbmNlbCBUcmFpbmluZyc7XG4gICAgYmFja0J0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgJ2h1YicpO1xuICAgIHN0YWdlLmFwcGVuZENoaWxkKGJhY2tCdG4pO1xuXG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoc3RhZ2UpO1xuXG4gICAgdGhpcy5hY3RpdmVNaW5pZ2FtZSA9IG5ldyBQZXRNaW5pZ2FtZVJ1bm5lcihcbiAgICAgIGNhbnZhcyxcbiAgICAgIG1pbmlnYW1lSWQsXG4gICAgICBwcm9nLnBldC5uYW1lLFxuICAgICAgKHNmeCkgPT4gdGhpcy5jYi5vblBsYXlTZngoc2Z4KSxcbiAgICAgIChyZXN1bHQpID0+IHRoaXMuc2hvd01pbmlnYW1lRmVlZFNjcmVlbihyZXN1bHQsIHByb2cpXG4gICAgKTtcbiAgfVxuXG4gIHByaXZhdGUgc2hvd01pbmlnYW1lRmVlZFNjcmVlbihyZXN1bHQ6IE1pbmlnYW1lUmVzdWx0LCBwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbik6IHZvaWQge1xuICAgIHRoaXMuc3RvcEFjdGl2ZU1pbmlnYW1lKCk7XG4gICAgY29uc3QgbWV0YSA9IFBFVF9NSU5JR0FNRVMuZmluZCgobSkgPT4gbS5pZCA9PT0gcmVzdWx0Lm1pbmlnYW1lSWQpITtcbiAgICB0aGlzLm1vZGFsVGl0bGUudGV4dENvbnRlbnQgPSBgVHJhaW5pbmcgQ29tcGxldGUgXHUyMDE0ICR7cmVzdWx0LnJhbmt9IFJhbmshYDtcbiAgICB0aGlzLm1vZGFsVGFicy5jbGFzc0xpc3QuYWRkKCdoaWRkZW4nKTtcbiAgICB0aGlzLm1vZGFsQm9keS5pbm5lckhUTUwgPSAnJztcblxuICAgIGNvbnN0IHN1bW1hcnkgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBzdW1tYXJ5LmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQgZXF1aXBwZWQnO1xuICAgIHN1bW1hcnkuaW5uZXJIVE1MID0gYFxuICAgICAgPGRpdiBjbGFzcz1cInF1ZXN0LWNhcmQtaGVhZGVyXCI+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHttZXRhLnRpdGxlfSBTY29yZTogJHtyZXN1bHQuc2NvcmV9PC9kaXY+XG4gICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgcmVhZHlcIj4ke3Jlc3VsdC5yYW5rfSBSYW5rICgke3Jlc3VsdC5tdWx0aXBsaWVyfXggQm9vc3QpPC9zcGFuPlxuICAgICAgPC9kaXY+XG4gICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPkZlZWQgPHN0cm9uZz4ke3Byb2cucGV0Lm5hbWV9PC9zdHJvbmc+IGEgUGV0IFNuYWNrIGJlbG93IHRvIGFwcGx5IHlvdXIgPHN0cm9uZz4ke3Jlc3VsdC5tdWx0aXBsaWVyfXg8L3N0cm9uZz4gdHJhaW5pbmcgbXVsdGlwbGllciBhbmQgZ2FpbiBwZXJtYW5lbnQgYmF0dGxlIHN0YXRzITwvZGl2PlxuICAgIGA7XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoc3VtbWFyeSk7XG5cbiAgICBjb25zdCBncmlkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgZ3JpZC5jbGFzc05hbWUgPSAnZ3JpZC0yJztcbiAgICBmb3IgKGNvbnN0IHMgb2YgUEVUX1NOQUNLUykge1xuICAgICAgY29uc3QgcXR5ID0gcHJvZy5wZXRTbmFja3M/LltzLmlkXSB8fCAwO1xuICAgICAgY29uc3QgYm9vc3RlZFhwID0gTWF0aC5yb3VuZChzLnhwQm9udXMgKiByZXN1bHQubXVsdGlwbGllcik7XG4gICAgICBjb25zdCBjYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBjYXJkLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgY2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCIgc3R5bGU9XCJjb2xvcjoke3MuY29sb3J9XCI+JHtzLm5hbWV9PC9kaXY+XG4gICAgICAgICAgPHNwYW4gY2xhc3M9XCJzdGF0dXMtcGlsbFwiPk93bmVkOiAke3F0eX08L3NwYW4+XG4gICAgICAgIDwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiIHN0eWxlPVwiY29sb3I6dmFyKC0tZ29sZCk7IGZvbnQtd2VpZ2h0OjcwMDtcIj4rJHtib29zdGVkWHB9IFBldCBYUCAoJHtyZXN1bHQubXVsdGlwbGllcn14KTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiske3MucG93ZXJHYWlufSBQd3IgXHUwMEI3ICske3MuZ3VhcmRHYWlufSBHcmQgXHUwMEI3ICske3MuY3JpdEdhaW59IENyaXQgXHUwMEI3ICske3MucGlwR2Fpbn0gUGlwICgrRm9jdXMgQm9udXMhKTwvZGl2PlxuICAgICAgYDtcbiAgICAgIGNvbnN0IGZlZWRCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICAgIGZlZWRCdG4uY2xhc3NOYW1lID0gJ2J0biBidG4tc20gYnRuLXByaW1hcnknO1xuICAgICAgZmVlZEJ0bi5kaXNhYmxlZCA9IHF0eSA8PSAwO1xuICAgICAgZmVlZEJ0bi50ZXh0Q29udGVudCA9IHF0eSA+IDAgPyBgRmVlZCAke3MubmFtZX1gIDogJ091dCBvZiBTdG9jayc7XG4gICAgICBmZWVkQnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgIHRoaXMuY2Iub25GZWVkUGV0U25hY2socy5pZCwgcmVzdWx0KTtcbiAgICAgICAgdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgJ2h1YicpO1xuICAgICAgfTtcbiAgICAgIGNhcmQuYXBwZW5kQ2hpbGQoZmVlZEJ0bik7XG4gICAgICBncmlkLmFwcGVuZENoaWxkKGNhcmQpO1xuICAgIH1cbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmlkKTtcblxuICAgIGNvbnN0IHJvdyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgIHJvdy5zdHlsZS5kaXNwbGF5ID0gJ2ZsZXgnO1xuICAgIHJvdy5zdHlsZS5nYXAgPSAnOHB4JztcbiAgICByb3cuc3R5bGUuanVzdGlmeUNvbnRlbnQgPSAnY2VudGVyJztcblxuICAgIGNvbnN0IHNob3BCdG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBzaG9wQnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICBzaG9wQnRuLnRleHRDb250ZW50ID0gJ0J1eSBNb3JlIFNuYWNrcyc7XG4gICAgc2hvcEJ0bi5vbmNsaWNrID0gKCkgPT4gdGhpcy5vcGVuUGV0UGF2aWxpb24ocHJvZywgJ3Nob3AnKTtcbiAgICByb3cuYXBwZW5kQ2hpbGQoc2hvcEJ0bik7XG5cbiAgICBjb25zdCBza2lwQnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgc2tpcEJ0bi5jbGFzc05hbWUgPSAnYnRuIGJ0bi1zbSc7XG4gICAgc2tpcEJ0bi50ZXh0Q29udGVudCA9ICdSZXR1cm4gdG8gUGF2aWxpb24nO1xuICAgIHNraXBCdG4ub25jbGljayA9ICgpID0+IHRoaXMub3BlblBldFBhdmlsaW9uKHByb2csICdodWInKTtcbiAgICByb3cuYXBwZW5kQ2hpbGQoc2tpcEJ0bik7XG5cbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChyb3cpO1xuICB9XG5cbiAgcHJpdmF0ZSByZW5kZXJRdWVzdExvZ1RhYihcbiAgICBwcm9nOiBQbGF5ZXJQcm9ncmVzc2lvbixcbiAgICBhY3RpdmVNb3VudElkOiBNb3VudElkIHwgbnVsbCxcbiAgICBjdXJyZW50UmVhbG06IFJlYWxtSWRcbiAgKTogdm9pZCB7XG4gICAgY29uc3QgY291bnRzID0ge1xuICAgICAgYWN0aXZlOiBRVUVTVF9ERUZTLmZpbHRlcigocSkgPT4ge1xuICAgICAgICBjb25zdCBzID0gcHJvZy5xdWVzdHNbcS5pZF0/LnN0YXR1cztcbiAgICAgICAgcmV0dXJuIHMgPT09ICdhY3RpdmUnIHx8IHMgPT09ICdjb21wbGV0ZWQnO1xuICAgICAgfSkubGVuZ3RoLFxuICAgICAgYXZhaWxhYmxlOiBRVUVTVF9ERUZTLmZpbHRlcigocSkgPT4gcHJvZy5xdWVzdHNbcS5pZF0/LnN0YXR1cyA9PT0gJ2F2YWlsYWJsZScpLmxlbmd0aCxcbiAgICAgIGNvbXBsZXRlZDogUVVFU1RfREVGUy5maWx0ZXIoKHEpID0+IHByb2cucXVlc3RzW3EuaWRdPy5zdGF0dXMgPT09ICd0dXJuZWRfaW4nKS5sZW5ndGgsXG4gICAgICBhbGw6IFFVRVNUX0RFRlMubGVuZ3RoLFxuICAgIH07XG5cbiAgICBjb25zdCBmaWx0ZXJSb3cgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgICBmaWx0ZXJSb3cuY2xhc3NOYW1lID0gJ3F1ZXN0LWxvZy1maWx0ZXJzJztcbiAgICBjb25zdCBmaWx0ZXJzOiBBcnJheTx7IGlkOiAnYWN0aXZlJyB8ICdhdmFpbGFibGUnIHwgJ2NvbXBsZXRlZCcgfCAnYWxsJzsgbGFiZWw6IHN0cmluZyB9PiA9IFtcbiAgICAgIHsgaWQ6ICdhY3RpdmUnLCBsYWJlbDogYEFjdGl2ZSAoJHtjb3VudHMuYWN0aXZlfSlgIH0sXG4gICAgICB7IGlkOiAnYXZhaWxhYmxlJywgbGFiZWw6IGBBdmFpbGFibGUgKCR7Y291bnRzLmF2YWlsYWJsZX0pYCB9LFxuICAgICAgeyBpZDogJ2NvbXBsZXRlZCcsIGxhYmVsOiBgQ29tcGxldGVkICgke2NvdW50cy5jb21wbGV0ZWR9KWAgfSxcbiAgICAgIHsgaWQ6ICdhbGwnLCBsYWJlbDogYEFsbCAoJHtjb3VudHMuYWxsfSlgIH0sXG4gICAgXTtcbiAgICBmb3IgKGNvbnN0IGYgb2YgZmlsdGVycykge1xuICAgICAgY29uc3QgYnRuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnYnV0dG9uJyk7XG4gICAgICBidG4uY2xhc3NOYW1lID0gYGNoaXAtYnRuICR7dGhpcy5xdWVzdEZpbHRlciA9PT0gZi5pZCA/ICdzZWxlY3RlZCcgOiAnJ31gO1xuICAgICAgYnRuLnRleHRDb250ZW50ID0gZi5sYWJlbDtcbiAgICAgIGJ0bi5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICB0aGlzLnF1ZXN0RmlsdGVyID0gZi5pZDtcbiAgICAgICAgdGhpcy5vcGVuR3JpbW9pcmVNb2RhbChwcm9nLCAncXVlc3RzJywgYWN0aXZlTW91bnRJZCwgY3VycmVudFJlYWxtKTtcbiAgICAgIH07XG4gICAgICBmaWx0ZXJSb3cuYXBwZW5kQ2hpbGQoYnRuKTtcbiAgICB9XG4gICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoZmlsdGVyUm93KTtcblxuICAgIGNvbnN0IGZpbHRlcmVkID0gUVVFU1RfREVGUy5maWx0ZXIoKHEpID0+IHtcbiAgICAgIGNvbnN0IHMgPSBwcm9nLnF1ZXN0c1txLmlkXT8uc3RhdHVzIHx8ICdhdmFpbGFibGUnO1xuICAgICAgaWYgKHRoaXMucXVlc3RGaWx0ZXIgPT09ICdhY3RpdmUnKSByZXR1cm4gcyA9PT0gJ2FjdGl2ZScgfHwgcyA9PT0gJ2NvbXBsZXRlZCc7XG4gICAgICBpZiAodGhpcy5xdWVzdEZpbHRlciA9PT0gJ2F2YWlsYWJsZScpIHJldHVybiBzID09PSAnYXZhaWxhYmxlJztcbiAgICAgIGlmICh0aGlzLnF1ZXN0RmlsdGVyID09PSAnY29tcGxldGVkJykgcmV0dXJuIHMgPT09ICd0dXJuZWRfaW4nO1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfSk7XG5cbiAgICBpZiAoZmlsdGVyZWQubGVuZ3RoID09PSAwKSB7XG4gICAgICBjb25zdCBlbXB0eSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgZW1wdHkuY2xhc3NOYW1lID0gJ2l0ZW0tY2FyZCc7XG4gICAgICBlbXB0eS5pbm5lckhUTUwgPSBgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5ObyBxdWVzdHMgaW4gdGhpcyBjYXRlZ29yeSB5ZXQuIEV4cGxvcmUgdGhlIHJlYWxtcyBhbmQgc3BlYWsgdG8gTlBDcyBtYXJrZWQgd2l0aCBmbG9hdGluZyBnb2xkZW4gY3J5c3RhbHMhPC9kaXY+YDtcbiAgICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGVtcHR5KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBmb3IgKGNvbnN0IHEgb2YgZmlsdGVyZWQpIHtcbiAgICAgIGNvbnN0IHFwID0gcHJvZy5xdWVzdHNbcS5pZF0gfHwgeyBxdWVzdElkOiBxLmlkLCBzdGF0dXM6ICdhdmFpbGFibGUnLCBjb3VudDogMCB9O1xuICAgICAgY29uc3QgaXNUcmFja2VkID0gcHJvZy50cmFja2VkUXVlc3RJZCA9PT0gcS5pZCAmJiAocXAuc3RhdHVzID09PSAnYWN0aXZlJyB8fCBxcC5zdGF0dXMgPT09ICdjb21wbGV0ZWQnKTtcbiAgICAgIGNvbnN0IGlzUmVhZHkgPSBxcC5zdGF0dXMgPT09ICdjb21wbGV0ZWQnO1xuICAgICAgY29uc3QgaXNUdXJuZWRJbiA9IHFwLnN0YXR1cyA9PT0gJ3R1cm5lZF9pbic7XG4gICAgICBjb25zdCByZWFsbUNmZyA9IFJFQUxNX0NPTkZJR1NbcS5yZWFsbV07XG4gICAgICBjb25zdCByZWFsbUNvbG9yID0gUkVBTE1fQkFER0VfQ09MT1JTW3EucmVhbG1dO1xuICAgICAgY29uc3QgcGN0ID0gaXNUdXJuZWRJbiA/IDEwMCA6IE1hdGgubWluKDEwMCwgTWF0aC5yb3VuZCgocXAuY291bnQgLyBxLnRhcmdldENvdW50KSAqIDEwMCkpO1xuXG4gICAgICBjb25zdCBzdGF0dXNUZXh0ID0gaXNUcmFja2VkXG4gICAgICAgID8gaXNSZWFkeVxuICAgICAgICAgID8gJ1x1MjYwNSBUUkFDS0VEIFx1MDBCNyBSRUFEWSdcbiAgICAgICAgICA6ICdcdTI2MDUgVFJBQ0tFRCdcbiAgICAgICAgOiBpc1JlYWR5XG4gICAgICAgICAgPyAnUkVBRFkgVE8gVFVSTiBJTidcbiAgICAgICAgICA6IGlzVHVybmVkSW5cbiAgICAgICAgICAgID8gJ0NPTVBMRVRFRCdcbiAgICAgICAgICAgIDogcXAuc3RhdHVzID09PSAnYWN0aXZlJ1xuICAgICAgICAgICAgICA/ICdBQ1RJVkUnXG4gICAgICAgICAgICAgIDogJ0FWQUlMQUJMRSc7XG5cbiAgICAgIGNvbnN0IHN0YXR1c0NsYXNzID0gaXNSZWFkeSA/ICdyZWFkeScgOiBpc1R1cm5lZEluID8gJ2RvbmUnIDogJyc7XG5cbiAgICAgIGNvbnN0IHJld2FyZENoaXBzOiBzdHJpbmdbXSA9IFtcbiAgICAgICAgYDxzcGFuIGNsYXNzPVwicmV3YXJkLWNoaXBcIj4rJHtxLnJld2FyZFhwfSBYUDwvc3Bhbj5gLFxuICAgICAgICBgPHNwYW4gY2xhc3M9XCJyZXdhcmQtY2hpcFwiPiske3EucmV3YXJkR29sZH0gR29sZDwvc3Bhbj5gLFxuICAgICAgICBgPHNwYW4gY2xhc3M9XCJyZXdhcmQtY2hpcFwiPiske3EucmV3YXJkRXNzZW5jZX0gRXNzZW5jZTwvc3Bhbj5gLFxuICAgICAgXTtcbiAgICAgIGlmIChxLnJld2FyZEdlYXJJZCAmJiBHRUFSX01BUFtxLnJld2FyZEdlYXJJZF0pIHtcbiAgICAgICAgY29uc3QgZyA9IEdFQVJfTUFQW3EucmV3YXJkR2VhcklkXTtcbiAgICAgICAgcmV3YXJkQ2hpcHMucHVzaChgPHNwYW4gY2xhc3M9XCJyZXdhcmQtY2hpcCBzcGVjaWFsXCI+R2VhcjogJHtnLm5hbWV9PC9zcGFuPmApO1xuICAgICAgfVxuICAgICAgaWYgKHEucmV3YXJkQ2FyZElkICYmIENBUkRfTUFQW3EucmV3YXJkQ2FyZElkXSkge1xuICAgICAgICBjb25zdCBjID0gQ0FSRF9NQVBbcS5yZXdhcmRDYXJkSWRdO1xuICAgICAgICByZXdhcmRDaGlwcy5wdXNoKGA8c3BhbiBjbGFzcz1cInJld2FyZC1jaGlwIHNwZWNpYWxcIj5TcGVsbDogJHtjLm5hbWV9PC9zcGFuPmApO1xuICAgICAgfVxuICAgICAgaWYgKHEucmV3YXJkTW91bnRJZCAmJiBNT1VOVF9NQVBbcS5yZXdhcmRNb3VudElkXSkge1xuICAgICAgICBjb25zdCBtID0gTU9VTlRfTUFQW3EucmV3YXJkTW91bnRJZF07XG4gICAgICAgIHJld2FyZENoaXBzLnB1c2goYDxzcGFuIGNsYXNzPVwicmV3YXJkLWNoaXAgc3BlY2lhbFwiPk1vdW50OiAke20ubmFtZX08L3NwYW4+YCk7XG4gICAgICB9XG4gICAgICBpZiAocS5yZXdhcmRTbmFja0lkICYmIFBFVF9TTkFDS19NQVBbcS5yZXdhcmRTbmFja0lkXSkge1xuICAgICAgICBjb25zdCBzID0gUEVUX1NOQUNLX01BUFtxLnJld2FyZFNuYWNrSWRdO1xuICAgICAgICByZXdhcmRDaGlwcy5wdXNoKGA8c3BhbiBjbGFzcz1cInJld2FyZC1jaGlwIHNwZWNpYWxcIj4ke3EucmV3YXJkU25hY2tDb3VudCB8fCAxfXggJHtzLm5hbWV9PC9zcGFuPmApO1xuICAgICAgfVxuXG4gICAgICBjb25zdCBjYXJkID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBjYXJkLmNsYXNzTmFtZSA9IGBpdGVtLWNhcmQgJHtpc1RyYWNrZWQgfHwgaXNSZWFkeSA/ICdlcXVpcHBlZCcgOiAnJ31gO1xuICAgICAgY2FyZC5pbm5lckhUTUwgPSBgXG4gICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1jYXJkLWhlYWRlclwiPlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXRpdGxlXCI+JHtxLnRpdGxlfTwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJxdWVzdC1iYWRnZXNcIj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwicmVhbG0tcGlsbFwiIHN0eWxlPVwiYm9yZGVyLWNvbG9yOiR7cmVhbG1Db2xvcn07IGNvbG9yOiR7cmVhbG1Db2xvcn07XCI+JHtyZWFsbUNmZy5uYW1lfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuIGNsYXNzPVwic3RhdHVzLXBpbGwgJHtzdGF0dXNDbGFzc31cIj4ke3N0YXR1c1RleHR9PC9zcGFuPlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tc3RhdHNcIj5RdWVzdCBHaXZlcjogPHN0cm9uZz4ke3EuZ2l2ZXJOYW1lfTwvc3Ryb25nPiBcdTAwQjcgUmVhbG06IDxzdHJvbmc+JHtyZWFsbUNmZy5uYW1lfTwvc3Ryb25nPjwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiPiR7cS5kZXNjcmlwdGlvbn08L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cImJhci13cmFwXCIgc3R5bGU9XCJtYXJnaW46MnB4IDA7XCI+XG4gICAgICAgICAgPGRpdiBjbGFzcz1cImJhci1sYWJlbFwiPlxuICAgICAgICAgICAgPHNwYW4+JHtpc1JlYWR5ID8gYFJldHVybiB0byAke3EuZ2l2ZXJOYW1lfSBpbiAke3JlYWxtQ2ZnLm5hbWV9YCA6IGlzVHVybmVkSW4gPyAnT2JqZWN0aXZlIENvbXBsZXRlJyA6ICdPYmplY3RpdmUgUHJvZ3Jlc3MnfTwvc3Bhbj5cbiAgICAgICAgICAgIDxzcGFuPiR7aXNUdXJuZWRJbiA/IHEudGFyZ2V0Q291bnQgOiBxcC5jb3VudH0gLyAke3EudGFyZ2V0Q291bnR9PC9zcGFuPlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICAgIDxkaXYgY2xhc3M9XCJiYXItdHJhY2tcIiBzdHlsZT1cImhlaWdodDo4cHg7XCI+XG4gICAgICAgICAgICA8ZGl2IGNsYXNzPVwiYmFyLWZpbGwgJHtpc1JlYWR5IHx8IGlzVHVybmVkSW4gPyAncGV0LWZpbGwnIDogJ3hwLWZpbGwnfVwiIHN0eWxlPVwid2lkdGg6JHtwY3R9JVwiPjwvZGl2PlxuICAgICAgICAgIDwvZGl2PlxuICAgICAgICA8L2Rpdj5cbiAgICAgICAgPGRpdiBjbGFzcz1cInJld2FyZC1yb3dcIj4ke3Jld2FyZENoaXBzLmpvaW4oJycpfTwvZGl2PlxuICAgICAgYDtcblxuICAgICAgaWYgKHFwLnN0YXR1cyA9PT0gJ2FjdGl2ZScgfHwgcXAuc3RhdHVzID09PSAnY29tcGxldGVkJykge1xuICAgICAgICBjb25zdCB0cmFja0J0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgICB0cmFja0J0bi5jbGFzc05hbWUgPSBgYnRuIGJ0bi1zbSAke2lzVHJhY2tlZCA/ICcnIDogJ2J0bi1wcmltYXJ5J31gO1xuICAgICAgICB0cmFja0J0bi5zdHlsZS5hbGlnblNlbGYgPSAnZmxleC1zdGFydCc7XG4gICAgICAgIHRyYWNrQnRuLnN0eWxlLm1hcmdpblRvcCA9ICc0cHgnO1xuICAgICAgICB0cmFja0J0bi50ZXh0Q29udGVudCA9IGlzVHJhY2tlZCA/ICdUcmFja2luZyBvbiBIVUQgXHUyNjA1JyA6ICdUcmFjayBRdWVzdCc7XG4gICAgICAgIHRyYWNrQnRuLmRpc2FibGVkID0gaXNUcmFja2VkO1xuICAgICAgICB0cmFja0J0bi5vbmNsaWNrID0gKCkgPT4ge1xuICAgICAgICAgIHRoaXMuY2Iub25UcmFja1F1ZXN0KHEuaWQpO1xuICAgICAgICAgIHRoaXMub3BlbkdyaW1vaXJlTW9kYWwocHJvZywgJ3F1ZXN0cycsIGFjdGl2ZU1vdW50SWQsIGN1cnJlbnRSZWFsbSk7XG4gICAgICAgIH07XG4gICAgICAgIGNhcmQuYXBwZW5kQ2hpbGQodHJhY2tCdG4pO1xuICAgICAgfVxuXG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChjYXJkKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgb3Blbk5wY0RpYWxvZ3VlKG5wYzogUmVhbG1OcGNEZWYsIHByb2c6IFBsYXllclByb2dyZXNzaW9uKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICBpZiAobnBjLmlzUGV0TWFzdGVyKSB7XG4gICAgICB0aGlzLm9wZW5QZXRQYXZpbGlvbihwcm9nLCAnaHViJyk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgdGhpcy5tb2RhbE9wZW4gPSB0cnVlO1xuICAgIHRoaXMubW9kYWxUaXRsZS50ZXh0Q29udGVudCA9IGAke25wYy5uYW1lfSBcdTIwMTQgJHtucGMudGl0bGV9YDtcbiAgICB0aGlzLm1vZGFsQmFja2Ryb3AuY2xhc3NMaXN0LnJlbW92ZSgnaGlkZGVuJyk7XG4gICAgdGhpcy5tb2RhbFRhYnMuY2xhc3NMaXN0LmFkZCgnaGlkZGVuJyk7XG4gICAgdGhpcy5tb2RhbEJvZHkuaW5uZXJIVE1MID0gJyc7XG5cbiAgICBjb25zdCBncmVldCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ3AnKTtcbiAgICBncmVldC5zdHlsZS5tYXJnaW4gPSAnMCAwIDhweCAwJztcbiAgICBncmVldC5zdHlsZS5mb250U2l6ZSA9ICcxNnB4JztcbiAgICBncmVldC50ZXh0Q29udGVudCA9IGBcIiR7bnBjLmdyZWV0aW5nfVwiYDtcbiAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChncmVldCk7XG5cbiAgICBmb3IgKGNvbnN0IHFJZCBvZiBucGMucXVlc3RJZHMpIHtcbiAgICAgIGNvbnN0IHEgPSBRVUVTVF9ERUZTLmZpbmQoKGQpID0+IGQuaWQgPT09IHFJZCk7XG4gICAgICBjb25zdCBxcCA9IHByb2cucXVlc3RzW3FJZF07XG4gICAgICBpZiAoIXEgfHwgIXFwKSBjb250aW51ZTtcblxuICAgICAgY29uc3QgY2FyZCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICAgICAgY2FyZC5jbGFzc05hbWUgPSAnaXRlbS1jYXJkJztcbiAgICAgIGNvbnN0IGV4dHJhczogc3RyaW5nW10gPSBbXTtcbiAgICAgIGlmIChxLnJld2FyZEdlYXJJZCAmJiBHRUFSX01BUFtxLnJld2FyZEdlYXJJZF0pIGV4dHJhcy5wdXNoKEdFQVJfTUFQW3EucmV3YXJkR2VhcklkXS5uYW1lKTtcbiAgICAgIGlmIChxLnJld2FyZENhcmRJZCAmJiBDQVJEX01BUFtxLnJld2FyZENhcmRJZF0pIGV4dHJhcy5wdXNoKGBTcGVsbDogJHtDQVJEX01BUFtxLnJld2FyZENhcmRJZF0ubmFtZX1gKTtcbiAgICAgIGlmIChxLnJld2FyZE1vdW50SWQgJiYgTU9VTlRfTUFQW3EucmV3YXJkTW91bnRJZF0pIGV4dHJhcy5wdXNoKGBNb3VudDogJHtNT1VOVF9NQVBbcS5yZXdhcmRNb3VudElkXS5uYW1lfWApO1xuICAgICAgaWYgKHEucmV3YXJkU25hY2tJZCAmJiBQRVRfU05BQ0tfTUFQW3EucmV3YXJkU25hY2tJZF0pIHtcbiAgICAgICAgZXh0cmFzLnB1c2goYCR7cS5yZXdhcmRTbmFja0NvdW50IHx8IDF9eCAke1BFVF9TTkFDS19NQVBbcS5yZXdhcmRTbmFja0lkXS5uYW1lfWApO1xuICAgICAgfVxuICAgICAgY29uc3QgZXh0cmFUZXh0ID0gZXh0cmFzLmxlbmd0aCA+IDAgPyBgICsgJHtleHRyYXMuam9pbignICsgJyl9YCA6ICcnO1xuXG4gICAgICBjYXJkLmlubmVySFRNTCA9IGBcbiAgICAgICAgPGRpdiBjbGFzcz1cIml0ZW0tdGl0bGVcIj4ke3EudGl0bGV9PC9kaXY+XG4gICAgICAgIDxkaXYgY2xhc3M9XCJpdGVtLXN0YXRzXCI+JHtxLmRlc2NyaXB0aW9ufTwvZGl2PlxuICAgICAgICA8ZGl2IGNsYXNzPVwiaXRlbS1zdGF0c1wiIHN0eWxlPVwiY29sb3I6dmFyKC0tZ29sZClcIj5SZXdhcmRzOiAke3EucmV3YXJkWHB9IFhQLCAke3EucmV3YXJkR29sZH0gR29sZCwgJHtxLnJld2FyZEVzc2VuY2V9IEVzc2VuY2Uke2V4dHJhVGV4dH08L2Rpdj5cbiAgICAgIGA7XG5cbiAgICAgIGNvbnN0IGJ0biA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2J1dHRvbicpO1xuICAgICAgYnRuLmNsYXNzTmFtZSA9ICdidG4gYnRuLXNtJztcbiAgICAgIGlmIChxcC5zdGF0dXMgPT09ICdhdmFpbGFibGUnKSB7XG4gICAgICAgIGJ0bi5jbGFzc0xpc3QuYWRkKCdidG4tcHJpbWFyeScpO1xuICAgICAgICBidG4udGV4dENvbnRlbnQgPSAnQWNjZXB0IFF1ZXN0JztcbiAgICAgICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5jYi5vbkFjY2VwdFF1ZXN0KHEuaWQpO1xuICAgICAgICAgIHRoaXMub3Blbk5wY0RpYWxvZ3VlKG5wYywgcHJvZyk7XG4gICAgICAgIH07XG4gICAgICB9IGVsc2UgaWYgKHFwLnN0YXR1cyA9PT0gJ2FjdGl2ZScpIHtcbiAgICAgICAgYnRuLnRleHRDb250ZW50ID0gYEluIFByb2dyZXNzICgke3FwLmNvdW50fSAvICR7cS50YXJnZXRDb3VudH0pYDtcbiAgICAgICAgYnRuLmRpc2FibGVkID0gdHJ1ZTtcbiAgICAgIH0gZWxzZSBpZiAocXAuc3RhdHVzID09PSAnY29tcGxldGVkJykge1xuICAgICAgICBidG4uY2xhc3NMaXN0LmFkZCgnYnRuLXByaW1hcnknKTtcbiAgICAgICAgYnRuLnRleHRDb250ZW50ID0gJ0NsYWltIFJld2FyZCEnO1xuICAgICAgICBidG4ub25jbGljayA9ICgpID0+IHtcbiAgICAgICAgICB0aGlzLmNiLm9uVHVybkluUXVlc3QocS5pZCk7XG4gICAgICAgICAgdGhpcy5vcGVuTnBjRGlhbG9ndWUobnBjLCBwcm9nKTtcbiAgICAgICAgfTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGJ0bi50ZXh0Q29udGVudCA9ICdDb21wbGV0ZWQnO1xuICAgICAgICBidG4uZGlzYWJsZWQgPSB0cnVlO1xuICAgICAgfVxuICAgICAgY2FyZC5hcHBlbmRDaGlsZChidG4pO1xuICAgICAgdGhpcy5tb2RhbEJvZHkuYXBwZW5kQ2hpbGQoY2FyZCk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIG9wZW5CYXR0bGVSZXN1bHQodmljdG9yeTogYm9vbGVhbiwgbGluZXM6IHN0cmluZ1tdLCBvbkNvbnRpbnVlOiAoKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgdGhpcy5zdG9wQWN0aXZlTWluaWdhbWUoKTtcbiAgICB0aGlzLm1vZGFsT3BlbiA9IHRydWU7XG4gICAgdGhpcy5tb2RhbFRpdGxlLnRleHRDb250ZW50ID0gdmljdG9yeSA/ICdTcGVsbCBEdWVsIFZpY3RvcnkhJyA6ICdSZXR1cm5lZCB0byBBZXRoZXIgQWNhZGVteSc7XG4gICAgdGhpcy5tb2RhbEJhY2tkcm9wLmNsYXNzTGlzdC5yZW1vdmUoJ2hpZGRlbicpO1xuICAgIHRoaXMubW9kYWxUYWJzLmNsYXNzTGlzdC5hZGQoJ2hpZGRlbicpO1xuICAgIHRoaXMubW9kYWxCb2R5LmlubmVySFRNTCA9ICcnO1xuXG4gICAgZm9yIChjb25zdCBsaW5lIG9mIGxpbmVzKSB7XG4gICAgICBjb25zdCBwID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudCgnZGl2Jyk7XG4gICAgICBwLmNsYXNzTmFtZSA9ICdpdGVtLWNhcmQnO1xuICAgICAgcC50ZXh0Q29udGVudCA9IGxpbmU7XG4gICAgICB0aGlzLm1vZGFsQm9keS5hcHBlbmRDaGlsZChwKTtcbiAgICB9XG5cbiAgICBjb25zdCBidG4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBidG4uY2xhc3NOYW1lID0gJ2J0biBidG4tcHJpbWFyeSc7XG4gICAgYnRuLnRleHRDb250ZW50ID0gJ0NvbnRpbnVlIEFkdmVudHVyZSc7XG4gICAgYnRuLm9uY2xpY2sgPSAoKSA9PiB7XG4gICAgICB0aGlzLmNsb3NlTW9kYWwoKTtcbiAgICAgIG9uQ29udGludWUoKTtcbiAgICB9O1xuICAgIHRoaXMubW9kYWxCb2R5LmFwcGVuZENoaWxkKGJ0bik7XG4gIH1cblxuICBwcml2YXRlIHN0b3BBY3RpdmVNaW5pZ2FtZSgpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5hY3RpdmVNaW5pZ2FtZSkge1xuICAgICAgdGhpcy5hY3RpdmVNaW5pZ2FtZS5kaXNwb3NlKCk7XG4gICAgICB0aGlzLmFjdGl2ZU1pbmlnYW1lID0gbnVsbDtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgY2xvc2VNb2RhbCgpOiB2b2lkIHtcbiAgICB0aGlzLnN0b3BBY3RpdmVNaW5pZ2FtZSgpO1xuICAgIHRoaXMubW9kYWxPcGVuID0gZmFsc2U7XG4gICAgdGhpcy5tb2RhbEJhY2tkcm9wLmNsYXNzTGlzdC5hZGQoJ2hpZGRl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UztBQUFBLFFBQ1QsU0FBUztBQUFBLFFBQ1QsZUFBZTtBQUFBLFFBQ2YsWUFBWSxZQUFZO0FBQUEsUUFDeEIsVUFBVTtBQUFBLFFBQ1YsZ0JBQWdCO0FBQUEsUUFDaEIsbUJBQW1CO0FBQUEsUUFDbkIsbUJBQW1CO0FBQUEsTUFDckI7QUFBQSxNQUNBLEtBQUssQ0FBQyxZQUFvQjtBQUN4QixjQUFNLFFBQVEsS0FBSyxJQUFJLEdBQUcsS0FBSyxNQUFNLFVBQVUsRUFBRSxDQUFDO0FBQ2xELGlCQUFTLElBQUksR0FBRyxJQUFJLE9BQU8sS0FBSztBQUM5QixlQUFLLGVBQWUsSUFBSSxFQUFFO0FBQUEsUUFDNUI7QUFBQSxNQUNGO0FBQUEsTUFDQSxPQUFPLE1BQU07QUFDWCxhQUFLLFNBQVM7QUFBQSxNQUNoQjtBQUFBLE1BQ0EsUUFBUSxNQUFNO0FBQ1osYUFBSyxTQUFTO0FBQ2QsYUFBSyxNQUFNLE1BQU07QUFBQSxNQUNuQjtBQUFBLE1BQ0EsVUFBVSxDQUFDLFVBQW1CO0FBQzVCLFlBQUksY0FBYyxLQUFLLEVBQUcsTUFBSyxjQUFjLEtBQUs7QUFBQSxNQUNwRDtBQUFBLE1BQ0EsV0FBVyxDQUFDLFdBQXFCO0FBQy9CLFlBQUksWUFBWSxNQUFNLEdBQUc7QUFDdkIsY0FBSSxLQUFLLFdBQVcsU0FBUztBQUMzQixpQkFBSyxjQUFjLFNBQVM7QUFDNUIsaUJBQUssR0FBRyxtQkFBbUIsTUFBTTtBQUNqQyxpQkFBSyxNQUFNLHlCQUF5QixLQUFLLGVBQWUsUUFBVyxJQUFJO0FBQ3ZFLGlCQUFLLGdCQUFnQjtBQUFBLFVBQ3ZCLE9BQU87QUFDTCxpQkFBSyxtQkFBbUIsTUFBTTtBQUFBLFVBQ2hDO0FBQUEsUUFDRjtBQUFBLE1BQ0Y7QUFBQSxNQUNBLGtCQUFrQixNQUFNO0FBQ3RCLGNBQU0sYUFBYSxLQUFLLE1BQU0sUUFBUSxLQUFLLENBQUMsTUFBTSxDQUFDLEVBQUUsUUFBUTtBQUM3RCxZQUFJLFdBQVksTUFBSyxZQUFZLFdBQVcsWUFBWSxXQUFXLEVBQUU7QUFBQSxZQUNoRSxNQUFLLFlBQVksbUJBQW1CLFlBQVk7QUFBQSxNQUN2RDtBQUFBLE1BQ0EsYUFBYSxNQUFNO0FBQ2pCLGFBQUssWUFBWTtBQUFBLE1BQ25CO0FBQUEsTUFDQSxjQUFjLE1BQU07QUFDbEIsYUFBSyxhQUFhLFFBQVE7QUFBQSxNQUM1QjtBQUFBLE1BQ0EsaUJBQWlCLE1BQU07QUFDckIsYUFBSyxnQkFBZ0I7QUFBQSxNQUN2QjtBQUFBLE1BQ0EsaUJBQWlCLE1BQU07QUFDckIsYUFBSyxhQUFhLE1BQU07QUFBQSxNQUMxQjtBQUFBLE1BQ0Esa0JBQWtCLE1BQU07QUFDdEIsYUFBSyx3QkFBd0I7QUFBQSxNQUMvQjtBQUFBLE1BQ0Esc0JBQXNCLE1BQU07QUFDMUIsYUFBSyxZQUFZLHVCQUF1QixzQkFBc0I7QUFBQSxNQUNoRTtBQUFBLElBQ0Y7QUFBQSxFQUNGO0FBQ0Y7QUFFQSxJQUFJLGdCQUFnQjsiLAogICJuYW1lcyI6IFsiVEhSRUUiLCAiVEhSRUUiLCAiVEhSRUUiXQp9Cg==
