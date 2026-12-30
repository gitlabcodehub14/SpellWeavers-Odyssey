import {
  EnemyTemplate,
  GearItemDef,
  GearSlot,
  MountDef,
  MountId,
  PetSnackDef,
  PetSnackId,
  PlayerProgression,
  QuestDef,
  QuestProgress,
  RealmId,
  SchoolId,
  SpellCardDef,
  WizardCustomization,
} from './types';

export const SCHOOL_INFO: Record<
  SchoolId,
  { name: string; color: string; hex: number; motto: string; badge: string }
> = {
  ember: {
    name: 'Ember',
    color: '#ff6b35',
    hex: 0xff6b35,
    motto: 'Blazing bursts & searing flame',
    badge: 'Ember',
  },
  frost: {
    name: 'Frost',
    color: '#4cc9f0',
    hex: 0x4cc9f0,
    motto: 'Glacial wards & piercing ice',
    badge: 'Frost',
  },
  tempest: {
    name: 'Tempest',
    color: '#b366ff',
    hex: 0xb366ff,
    motto: 'High-voltage storm surges',
    badge: 'Tempest',
  },
  verdant: {
    name: 'Verdant',
    color: '#4ade80',
    hex: 0x4ade80,
    motto: 'Living thorns & soothing blooms',
    badge: 'Verdant',
  },
  astral: {
    name: 'Astral',
    color: '#f4cc6c',
    hex: 0xf4cc6c,
    motto: 'Universal spire sorcery',
    badge: 'Astral',
  },
};

export const ROBE_PALETTES = [
  { name: 'Cobalt', color: '#2b47a8' },
  { name: 'Crimson', color: '#9e2634' },
  { name: 'Emerald', color: '#1f7a4c' },
  { name: 'Amethyst', color: '#643299' },
  { name: 'Obsidian', color: '#2c293d' },
  { name: 'Solar', color: '#b56e1d' },
];

export const SKIN_TONES = ['#f2c9a6', '#e0ab82', '#c48a62', '#8f5d3e', '#593724'];
export const HAIR_COLORS = ['#3b2416', '#1c1824', '#c9933c', '#9c3621', '#d8dee9'];

export const DEFAULT_CUSTOMIZATION: WizardCustomization = {
  name: 'AetherNovice',
  school: 'ember',
  robeColor: '#2b47a8',
  hatStyle: 'pointed',
  weaponStyle: 'staff',
  skinColor: '#f2c9a6',
  hairColor: '#3b2416',
};

export const PET_SNACKS: PetSnackDef[] = [
  {
    id: 'star_berry',
    name: 'Starlight Berry',
    rarity: 'Common',
    costGold: 75,
    xpBonus: 28,
    powerGain: 1,
    guardGain: 1,
    critGain: 1,
    pipGain: 0,
    description: 'Sweet luminous berries that grant steady Pet XP and balanced Power, Guard, and Crit.',
    color: '#38bdf8',
  },
  {
    id: 'ember_biscuit',
    name: 'Ember Biscuit',
    rarity: 'Arcane',
    costGold: 185,
    xpBonus: 58,
    powerGain: 2,
    guardGain: 1,
    critGain: 2,
    pipGain: 1,
    description: 'Spiced hearth-baked treats that supercharge offensive Power, Crit, and Pip Mastery.',
    color: '#ff6b35',
  },
  {
    id: 'aether_tart',
    name: 'Aether Tart',
    rarity: 'Mythic',
    costGold: 420,
    xpBonus: 115,
    powerGain: 3,
    guardGain: 3,
    critGain: 2,
    pipGain: 2,
    description: 'Exquisite spire-infused delicacy granting massive Pet XP and major permanent stat boosts.',
    color: '#f4cc6c',
  },
];

export const PET_SNACK_MAP: Record<PetSnackId, PetSnackDef> = Object.fromEntries(
  PET_SNACKS.map((s) => [s.id, s])
) as Record<PetSnackId, PetSnackDef>;

export const MOUNT_DEFS: MountDef[] = [
  {
    id: 'flying_carpet',
    name: 'Astral Flying Carpet',
    modelName: 'MountCarpet',
    category: 'Hovering Artifact',
    speedMultiplier: 1.55,
    jumpBoost: 0.4,
    riderHeight: 0.68,
    trailColor: 0xf4cc6c,
    description: 'An ornate enchanted rug woven with sky-runes. Hovers smoothly above the ground at +55% speed.',
  },
  {
    id: 'astral_stag',
    name: 'Starlight Stag',
    modelName: 'MountStag',
    category: 'Enchanted Beast',
    speedMultiplier: 1.72,
    jumpBoost: 1.3,
    riderHeight: 1.08,
    trailColor: 0x4cc9f0,
    description: 'A luminous celestial stag with crystalline antlers. Gallops across realms at +72% speed with higher leaps.',
    unlockGold: 450,
    unlockEssence: 14,
    unlockQuestId: 'q_stormlord_vanguard',
  },
];

export const MOUNT_MAP: Record<MountId, MountDef> = Object.fromEntries(
  MOUNT_DEFS.map((m) => [m.id, m])
) as Record<MountId, MountDef>;

export const SPELL_CARDS: SpellCardDef[] = [
  // ===================== EMBER SCHOOL (10 cards) =====================
  {
    id: 'ember_spark',
    name: 'Ember Spark',
    school: 'ember',
    type: 'attack',
    pipCost: 1,
    accuracy: 92,
    power: 34,
    description: 'Hurl a searing spark dealing 34 Ember damage.',
    unlockLevel: 1,
  },
  {
    id: 'cinder_lance',
    name: 'Cinder Lance',
    school: 'ember',
    type: 'attack',
    pipCost: 2,
    accuracy: 88,
    power: 62,
    description: 'Conjure a blazing spear dealing 62 Ember damage.',
    unlockLevel: 1,
  },
  {
    id: 'flame_blade',
    name: 'Flame Blade',
    school: 'ember',
    type: 'blade',
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: 'Ignite your focus: +40% damage on your next attack spell.',
    unlockLevel: 2,
  },
  {
    id: 'solar_flare',
    name: 'Solar Flare',
    school: 'ember',
    type: 'attack',
    pipCost: 4,
    accuracy: 85,
    power: 128,
    description: 'Unleash a radiant detonation dealing 128 Ember damage.',
    unlockLevel: 3,
  },
  {
    id: 'cinder_sweep',
    name: 'Cinder Sweep',
    school: 'ember',
    type: 'attack',
    pipCost: 3,
    accuracy: 86,
    power: 76,
    aoe: true,
    description: 'Sweep ALL enemies in roaring embers for 76 Ember damage.',
    unlockLevel: 4,
  },
  {
    id: 'searing_hex',
    name: 'Searing Hex',
    school: 'ember',
    type: 'trap',
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: 'Brand the target with fire: +45% damage on the next hit.',
    unlockLevel: 4,
  },
  {
    id: 'phoenix_nova',
    name: 'Phoenix Nova',
    school: 'ember',
    type: 'attack',
    pipCost: 5,
    accuracy: 86,
    power: 175,
    description: 'Summon fiery wings dealing 175 Ember damage.',
    unlockLevel: 6,
  },
  {
    id: 'magma_bulwark',
    name: 'Magma Bulwark',
    school: 'ember',
    type: 'ward',
    pipCost: 1,
    accuracy: 100,
    power: 60,
    description: 'Harden molten crust around you, reducing the next attack by 60%.',
    unlockLevel: 7,
  },
  {
    id: 'inferno_cascade',
    name: 'Inferno Cascade',
    school: 'ember',
    type: 'attack',
    pipCost: 6,
    accuracy: 85,
    power: 165,
    aoe: true,
    description: 'Rain volcanic meteors upon ALL foes for 165 Ember damage.',
    unlockLevel: 8,
  },
  {
    id: 'sunfire_zenith',
    name: 'Sunfire Zenith',
    school: 'ember',
    type: 'attack',
    pipCost: 7,
    accuracy: 88,
    power: 265,
    description: 'Call down a miniature sun dealing 265 catastrophic Ember damage.',
    unlockLevel: 9,
  },

  // ===================== FROST SCHOOL (10 cards) =====================
  {
    id: 'frost_shard',
    name: 'Frost Shard',
    school: 'frost',
    type: 'attack',
    pipCost: 1,
    accuracy: 95,
    power: 30,
    description: 'Launch an icy splinter dealing 30 Frost damage.',
    unlockLevel: 1,
  },
  {
    id: 'glacier_lance',
    name: 'Glacier Lance',
    school: 'frost',
    type: 'attack',
    pipCost: 2,
    accuracy: 90,
    power: 56,
    description: 'Impale the foe with 56 Frost damage.',
    unlockLevel: 1,
  },
  {
    id: 'frost_barrier',
    name: 'Frost Barrier',
    school: 'frost',
    type: 'ward',
    pipCost: 1,
    accuracy: 100,
    power: 55,
    description: 'Weave a crystalline ward absorbing 55% of the next attack.',
    unlockLevel: 1,
  },
  {
    id: 'blizzard_spire',
    name: 'Blizzard Spire',
    school: 'frost',
    type: 'attack',
    pipCost: 4,
    accuracy: 88,
    power: 118,
    description: 'Drop a freezing spire dealing 118 Frost damage.',
    unlockLevel: 3,
  },
  {
    id: 'rime_blade',
    name: 'Rime Blade',
    school: 'frost',
    type: 'blade',
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: 'Coat your staff in glacial runes: +40% next attack damage.',
    unlockLevel: 2,
  },
  {
    id: 'frostbite_gale',
    name: 'Frostbite Gale',
    school: 'frost',
    type: 'attack',
    pipCost: 3,
    accuracy: 90,
    power: 68,
    aoe: true,
    description: 'Blast ALL enemies with slicing hail for 68 Frost damage.',
    unlockLevel: 4,
  },
  {
    id: 'permafrost_trap',
    name: 'Permafrost Trap',
    school: 'frost',
    type: 'trap',
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: 'Chill the foe brittle: +45% damage taken on the next hit.',
    unlockLevel: 5,
  },
  {
    id: 'glacial_fortress',
    name: 'Glacial Fortress',
    school: 'frost',
    type: 'ward',
    pipCost: 2,
    accuracy: 100,
    power: 75,
    bonusHeal: 35,
    description: 'Raise a -75% Ice Ward and restore 35 Health.',
    unlockLevel: 7,
  },
  {
    id: 'avalanche_surge',
    name: 'Avalanche Surge',
    school: 'frost',
    type: 'attack',
    pipCost: 6,
    accuracy: 88,
    power: 152,
    aoe: true,
    description: 'Bury ALL enemies beneath a glacier for 152 Frost damage.',
    unlockLevel: 8,
  },
  {
    id: 'absolute_zero',
    name: 'Absolute Zero',
    school: 'frost',
    type: 'attack',
    pipCost: 7,
    accuracy: 92,
    power: 240,
    bonusWard: 45,
    description: 'Deal 240 Frost damage and form a -45% Frost Ward.',
    unlockLevel: 9,
  },

  // ===================== TEMPEST SCHOOL (10 cards) =====================
  {
    id: 'volt_jolt',
    name: 'Volt Jolt',
    school: 'tempest',
    type: 'attack',
    pipCost: 1,
    accuracy: 84,
    power: 40,
    description: 'Crackling bolt dealing 40 Tempest damage.',
    unlockLevel: 1,
  },
  {
    id: 'gale_strike',
    name: 'Gale Strike',
    school: 'tempest',
    type: 'attack',
    pipCost: 2,
    accuracy: 82,
    power: 72,
    description: 'Fierce storm blast dealing 72 Tempest damage.',
    unlockLevel: 1,
  },
  {
    id: 'thunder_crest',
    name: 'Thunder Crest',
    school: 'tempest',
    type: 'attack',
    pipCost: 4,
    accuracy: 80,
    power: 145,
    description: 'Call down roaring lightning for 145 Tempest damage.',
    unlockLevel: 3,
  },
  {
    id: 'storm_charge',
    name: 'Storm Charge',
    school: 'tempest',
    type: 'blade',
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: 'Overcharge your next spell for +45% attack damage.',
    unlockLevel: 2,
  },
  {
    id: 'chain_lightning',
    name: 'Chain Lightning',
    school: 'tempest',
    type: 'attack',
    pipCost: 3,
    accuracy: 85,
    power: 86,
    aoe: true,
    description: 'Arcing crag-bolts hit ALL enemies for 86 Tempest damage.',
    unlockLevel: 4,
  },
  {
    id: 'static_snare',
    name: 'Static Snare',
    school: 'tempest',
    type: 'trap',
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: 'Magnetize the target: +45% damage on the next hit.',
    unlockLevel: 4,
  },
  {
    id: 'storm_cataclysm',
    name: 'Storm Cataclysm',
    school: 'tempest',
    type: 'attack',
    pipCost: 5,
    accuracy: 80,
    power: 195,
    description: 'Shatter the arena with 195 Tempest damage.',
    unlockLevel: 6,
  },
  {
    id: 'cyclone_veil',
    name: 'Cyclone Veil',
    school: 'tempest',
    type: 'ward',
    pipCost: 1,
    accuracy: 100,
    power: 55,
    drawCards: 1,
    description: 'Spin up a -55% wind ward and draw 1 extra card.',
    unlockLevel: 7,
  },
  {
    id: 'tempest_maelstrom',
    name: 'Tempest Maelstrom',
    school: 'tempest',
    type: 'attack',
    pipCost: 6,
    accuracy: 82,
    power: 180,
    aoe: true,
    description: 'Engulf ALL foes in a thunderous vortex for 180 Tempest damage.',
    unlockLevel: 8,
  },
  {
    id: 'skybreaker_wrath',
    name: 'Skybreaker Wrath',
    school: 'tempest',
    type: 'attack',
    pipCost: 7,
    accuracy: 84,
    power: 290,
    description: 'Split the heavens with 290 devastating Tempest damage.',
    unlockLevel: 10,
  },

  // ===================== VERDANT SCHOOL (10 cards) =====================
  {
    id: 'briar_bolt',
    name: 'Briar Bolt',
    school: 'verdant',
    type: 'attack',
    pipCost: 1,
    accuracy: 95,
    power: 30,
    description: 'Lash with living thorns dealing 30 Verdant damage.',
    unlockLevel: 1,
  },
  {
    id: 'verdant_mend',
    name: 'Verdant Mend',
    school: 'verdant',
    type: 'heal',
    pipCost: 2,
    accuracy: 100,
    power: 68,
    description: 'Channel emerald bloom to restore 68 Health.',
    unlockLevel: 1,
  },
  {
    id: 'sylvan_wrath',
    name: 'Sylvan Wrath',
    school: 'verdant',
    type: 'attack',
    pipCost: 3,
    accuracy: 92,
    power: 88,
    description: 'Summon ancient roots dealing 88 Verdant damage.',
    unlockLevel: 3,
  },
  {
    id: 'thorn_blessing',
    name: 'Thorn Blessing',
    school: 'verdant',
    type: 'blade',
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: 'Infuse your magic with wild vigor: +40% next attack damage.',
    unlockLevel: 2,
  },
  {
    id: 'renewal_bloom',
    name: 'Renewal Bloom',
    school: 'verdant',
    type: 'heal',
    pipCost: 3,
    accuracy: 100,
    power: 115,
    description: 'Radiant forest light restoring 115 Health.',
    unlockLevel: 4,
  },
  {
    id: 'bramble_wave',
    name: 'Bramble Wave',
    school: 'verdant',
    type: 'attack',
    pipCost: 3,
    accuracy: 92,
    power: 70,
    aoe: true,
    description: 'Erupt razor vines under ALL enemies for 70 Verdant damage.',
    unlockLevel: 4,
  },
  {
    id: 'spore_hex',
    name: 'Spore Hex',
    school: 'verdant',
    type: 'trap',
    pipCost: 0,
    accuracy: 100,
    power: 40,
    description: 'Weaken the foe with glowing spores: +40% next hit damage.',
    unlockLevel: 5,
  },
  {
    id: 'ironbark_sanctuary',
    name: 'Ironbark Sanctuary',
    school: 'verdant',
    type: 'heal',
    pipCost: 4,
    accuracy: 100,
    power: 145,
    bonusWard: 45,
    description: 'Restore 145 Health and weave a -45% protective bark ward.',
    unlockLevel: 7,
  },
  {
    id: 'elderwood_stampede',
    name: 'Elderwood Stampede',
    school: 'verdant',
    type: 'attack',
    pipCost: 6,
    accuracy: 92,
    power: 155,
    aoe: true,
    description: 'Summon forest spirits crushing ALL foes for 155 Verdant damage.',
    unlockLevel: 8,
  },
  {
    id: 'worldtree_rebirth',
    name: 'Worldtree Rebirth',
    school: 'verdant',
    type: 'heal',
    pipCost: 5,
    accuracy: 100,
    power: 240,
    bonusWard: 55,
    description: 'Channel primal life to restore 240 Health and raise a -55% ward.',
    unlockLevel: 9,
  },

  // ===================== ASTRAL & UNIQUE BOSS SPELLS (12 cards) =====================
  {
    id: 'arcane_blade',
    name: 'Arcane Blade',
    school: 'astral',
    type: 'blade',
    pipCost: 0,
    accuracy: 100,
    power: 35,
    description: 'Enchant yourself: +35% damage on your next attack spell.',
    unlockLevel: 1,
  },
  {
    id: 'shatter_hex',
    name: 'Shatter Hex',
    school: 'astral',
    type: 'trap',
    pipCost: 0,
    accuracy: 100,
    power: 35,
    description: 'Place a trap on the foe: +35% damage on the next hit.',
    unlockLevel: 1,
  },
  {
    id: 'aegis_ward',
    name: 'Aegis Ward',
    school: 'astral',
    type: 'ward',
    pipCost: 0,
    accuracy: 100,
    power: 45,
    description: 'Raise a shimmering ward reducing the next attack by 45%.',
    unlockLevel: 1,
  },
  {
    id: 'mana_conduit',
    name: 'Mana Conduit',
    school: 'astral',
    type: 'utility',
    pipCost: 0,
    accuracy: 100,
    power: 0,
    grantPips: 2,
    drawCards: 1,
    description: 'Channel spire ley-lines: gain 2 Arcane Pips and draw 1 card.',
    unlockLevel: 3,
  },
  {
    id: 'astral_meteor',
    name: 'Astral Meteor',
    school: 'astral',
    type: 'attack',
    pipCost: 3,
    accuracy: 92,
    power: 96,
    description: 'Drop a starlit comet dealing 96 Astral damage.',
    unlockLevel: 4,
  },
  {
    id: 'aether_surge',
    name: 'Aether Surge',
    school: 'astral',
    type: 'blade',
    pipCost: 1,
    accuracy: 100,
    power: 55,
    description: 'Supercharge your focus: +55% damage on your next attack spell.',
    unlockLevel: 4,
  },
  {
    id: 'starfall_barrage',
    name: 'Starfall Barrage',
    school: 'astral',
    type: 'attack',
    pipCost: 4,
    accuracy: 92,
    power: 105,
    aoe: true,
    description: 'Shower ALL enemies with falling stars for 105 Astral damage.',
    unlockLevel: 5,
  },
  {
    id: 'celestial_insight',
    name: 'Celestial Insight',
    school: 'astral',
    type: 'utility',
    pipCost: 1,
    accuracy: 100,
    power: 0,
    grantPips: 2,
    drawCards: 2,
    bonusWard: 35,
    description: 'Gain 2 Pips, draw 2 cards, and weave a -35% Astral Ward.',
    unlockLevel: 7,
  },

  // --- UNIQUE SCALING RIVAL BOSS REWARD SPELLS ---
  {
    id: 'rival_eclipse',
    name: 'Eclipse Grasp',
    school: 'astral',
    type: 'attack',
    pipCost: 4,
    accuracy: 94,
    power: 150,
    bonusHeal: 55,
    description: 'Deal 150 Astral damage and siphon 55 Health from the foe.',
    unlockLevel: 99,
    unlockSource: 'scaling_boss',
    unlockHint: 'Defeat a Scaling Rival Wizard Boss',
  },
  {
    id: 'astral_supernova',
    name: 'Astral Supernova',
    school: 'astral',
    type: 'attack',
    pipCost: 5,
    accuracy: 92,
    power: 165,
    aoe: true,
    description: 'Detonate a star core hitting ALL enemies for 165 Astral damage.',
    unlockLevel: 99,
    unlockSource: 'scaling_boss',
    unlockHint: 'Defeat 2 Scaling Rival Wizard Bosses',
  },

  // --- UNIQUE FINAL 4-REALM BOSS REWARD SPELLS ---
  {
    id: 'cataclysm_singularity',
    name: 'Cataclysm Singularity',
    school: 'astral',
    type: 'attack',
    pipCost: 6,
    accuracy: 95,
    power: 245,
    aoe: true,
    description: 'Collapse a cosmic rift on ALL enemies for 245 Astral damage!',
    unlockLevel: 99,
    unlockSource: 'final_boss',
    unlockHint: 'Defeat the Cataclysmic Sovereign',
  },
  {
    id: 'sovereign_aegis',
    name: "Sovereign's Aegis",
    school: 'astral',
    type: 'utility',
    pipCost: 2,
    accuracy: 100,
    power: 65,
    bonusHeal: 140,
    bonusWard: 70,
    grantPips: 1,
    description: 'Restore 140 HP, raise a -70% Ward, and gain 1 Power Pip.',
    unlockLevel: 99,
    unlockSource: 'final_boss',
    unlockHint: 'Defeat the Cataclysmic Sovereign',
  },
];

export const CARD_MAP: Record<string, SpellCardDef> = Object.fromEntries(
  SPELL_CARDS.map((c) => [c.id, c])
);

export const GEAR_ITEMS: GearItemDef[] = [
  // Starter Gear
  { id: 'hat_novice', name: 'Novice Aether Cap', slot: 'hat', rarity: 'Common', bonusHp: 10, bonusSpellPower: 2, bonusPowerPip: 2, bonusDefense: 2 },
  { id: 'robe_novice', name: 'Initiate Academy Robe', slot: 'robe', rarity: 'Common', bonusHp: 20, bonusSpellPower: 3, bonusPowerPip: 2, bonusDefense: 3 },
  { id: 'boots_novice', name: 'Courtyard Striders', slot: 'boots', rarity: 'Common', bonusHp: 10, bonusSpellPower: 0, bonusPowerPip: 3, bonusDefense: 2 },
  { id: 'staff_novice', name: 'Oakwood Focus Staff', slot: 'staff', rarity: 'Common', bonusHp: 5, bonusSpellPower: 5, bonusPowerPip: 4, bonusDefense: 0 },
  { id: 'tome_novice', name: 'Primer of Sparks', slot: 'tome', rarity: 'Common', bonusHp: 5, bonusSpellPower: 4, bonusPowerPip: 4, bonusDefense: 0 },

  // Arcane Tier (Drops & Craftable)
  { id: 'hat_wilds', name: 'Whispering Crown', slot: 'hat', rarity: 'Arcane', bonusHp: 28, bonusSpellPower: 8, bonusPowerPip: 6, bonusDefense: 5, craftGold: 180, craftEssence: 8 },
  { id: 'robe_wilds', name: 'Sylvan Weaver Mantle', slot: 'robe', rarity: 'Arcane', bonusHp: 48, bonusSpellPower: 10, bonusPowerPip: 6, bonusDefense: 7, craftGold: 250, craftEssence: 11, robeTint: '#1f7a4c' },
  { id: 'boots_wilds', name: 'Gale-Step Boots', slot: 'boots', rarity: 'Arcane', bonusHp: 24, bonusSpellPower: 5, bonusPowerPip: 8, bonusDefense: 4, craftGold: 165, craftEssence: 8 },
  { id: 'staff_astral', name: 'Starlight Spire Staff', slot: 'staff', rarity: 'Arcane', bonusHp: 15, bonusSpellPower: 16, bonusPowerPip: 10, bonusDefense: 2, craftGold: 290, craftEssence: 12 },
  { id: 'tome_runes', name: 'Codex of the Shattered Spire', slot: 'tome', rarity: 'Arcane', bonusHp: 18, bonusSpellPower: 14, bonusPowerPip: 12, bonusDefense: 3, craftGold: 270, craftEssence: 11 },

  // Tempest Crags Tier (Arcane / Mythic Storm Relics)
  { id: 'hat_tempest', name: 'Stormcaller Diadem', slot: 'hat', rarity: 'Arcane', bonusHp: 40, bonusSpellPower: 13, bonusPowerPip: 9, bonusDefense: 7, craftGold: 360, craftEssence: 15 },
  { id: 'robe_tempest', name: 'Tempest Sovereign Mantle', slot: 'robe', rarity: 'Mythic', bonusHp: 70, bonusSpellPower: 18, bonusPowerPip: 10, bonusDefense: 10, craftGold: 520, craftEssence: 20, robeTint: '#2b3e7a' },
  { id: 'boots_tempest', name: 'Cloudstrider Greaves', slot: 'boots', rarity: 'Arcane', bonusHp: 32, bonusSpellPower: 8, bonusPowerPip: 11, bonusDefense: 6, craftGold: 320, craftEssence: 14 },
  { id: 'staff_tempest', name: 'Fulmination Conduit', slot: 'staff', rarity: 'Mythic', bonusHp: 24, bonusSpellPower: 23, bonusPowerPip: 14, bonusDefense: 3, craftGold: 560, craftEssence: 22 },

  // Mythic Tier (Obsidian Spire & Boss)
  { id: 'hat_archon', name: 'Diadem of the Archon', slot: 'hat', rarity: 'Mythic', bonusHp: 55, bonusSpellPower: 16, bonusPowerPip: 12, bonusDefense: 9, craftGold: 540, craftEssence: 22 },
  { id: 'robe_archon', name: 'Obsidian Sovereign Vestments', slot: 'robe', rarity: 'Mythic', bonusHp: 85, bonusSpellPower: 20, bonusPowerPip: 12, bonusDefense: 12, craftGold: 680, craftEssence: 26, robeTint: '#482475' },
  { id: 'boots_archon', name: 'Riftwalker Greaves', slot: 'boots', rarity: 'Mythic', bonusHp: 42, bonusSpellPower: 10, bonusPowerPip: 14, bonusDefense: 8, craftGold: 480, craftEssence: 19 },
  { id: 'staff_archon', name: 'Scepter of Cosmic Fire', slot: 'staff', rarity: 'Mythic', bonusHp: 30, bonusSpellPower: 28, bonusPowerPip: 16, bonusDefense: 4, craftGold: 780, craftEssence: 30 },
  { id: 'tome_archon', name: 'Grimoire of Endless Stars', slot: 'tome', rarity: 'Mythic', bonusHp: 35, bonusSpellPower: 25, bonusPowerPip: 18, bonusDefense: 5, craftGold: 740, craftEssence: 28 },
];

export const GEAR_MAP: Record<string, GearItemDef> = Object.fromEntries(
  GEAR_ITEMS.map((g) => [g.id, g])
);

export const ENEMY_TEMPLATES: Record<string, EnemyTemplate> = {
  courtyard_golem: {
    id: 'courtyard_golem',
    name: 'Mossbound Golem',
    modelName: 'EnemyGolem',
    school: 'verdant',
    maxHp: 210,
    level: 1,
    xpReward: 28,
    goldReward: 14,
    essenceReward: 1,
    petXpReward: 16,
    dropGearIds: ['boots_wilds', 'hat_wilds'],
    deckIds: ['briar_bolt', 'sylvan_wrath', 'thorn_blessing', 'aegis_ward', 'verdant_mend'],
    snackDropId: 'star_berry',
  },
  wilds_wisp: {
    id: 'wilds_wisp',
    name: 'Rift Phantom',
    modelName: 'EnemyWisp',
    school: 'tempest',
    maxHp: 330,
    level: 3,
    xpReward: 45,
    goldReward: 22,
    essenceReward: 1,
    petXpReward: 24,
    dropGearIds: ['staff_astral', 'tome_runes', 'robe_wilds'],
    deckIds: ['volt_jolt', 'gale_strike', 'thunder_crest', 'storm_charge', 'static_snare', 'cyclone_veil'],
    snackDropId: 'star_berry',
  },
  wilds_golem: {
    id: 'wilds_golem',
    name: 'Bramble Sentinel',
    modelName: 'EnemyGolem',
    school: 'frost',
    maxHp: 410,
    level: 4,
    xpReward: 58,
    goldReward: 28,
    essenceReward: 1,
    petXpReward: 28,
    dropGearIds: ['robe_wilds', 'hat_wilds', 'boots_wilds'],
    deckIds: ['frost_shard', 'glacier_lance', 'blizzard_spire', 'frost_barrier', 'rime_blade', 'permafrost_trap'],
    snackDropId: 'ember_biscuit',
  },
  obsidian_acolyte: {
    id: 'obsidian_acolyte',
    name: 'Obsidian Acolyte',
    modelName: 'EnemyRival',
    school: 'ember',
    maxHp: 620,
    level: 7,
    xpReward: 92,
    goldReward: 42,
    essenceReward: 2,
    petXpReward: 42,
    dropGearIds: ['boots_archon', 'hat_archon', 'tome_archon'],
    deckIds: ['cinder_lance', 'solar_flare', 'phoenix_nova', 'flame_blade', 'searing_hex', 'magma_bulwark'],
    snackDropId: 'ember_biscuit',
  },
  archon_boss: {
    id: 'archon_boss',
    name: 'Archon Malakor',
    modelName: 'EnemyRival',
    school: 'ember',
    maxHp: 1080,
    level: 8,
    isBoss: true,
    xpReward: 175,
    goldReward: 90,
    essenceReward: 4,
    petXpReward: 75,
    dropGearIds: ['staff_archon', 'robe_archon'],
    deckIds: ['solar_flare', 'phoenix_nova', 'inferno_cascade', 'flame_blade', 'aether_surge', 'searing_hex', 'magma_bulwark', 'renewal_bloom'],
    snackDropId: 'aether_tart',
  },
  tempest_elemental: {
    id: 'tempest_elemental',
    name: 'Galebound Elemental',
    modelName: 'EnemyStormElemental',
    school: 'tempest',
    maxHp: 510,
    level: 5,
    xpReward: 74,
    goldReward: 35,
    essenceReward: 2,
    petXpReward: 35,
    dropGearIds: ['hat_tempest', 'boots_tempest'],
    deckIds: ['gale_strike', 'chain_lightning', 'thunder_crest', 'storm_charge', 'static_snare', 'cyclone_veil'],
    snackDropId: 'ember_biscuit',
  },
  frost_drifter: {
    id: 'frost_drifter',
    name: 'Glacier Wraith',
    modelName: 'EnemyWisp',
    school: 'frost',
    maxHp: 470,
    level: 5,
    xpReward: 68,
    goldReward: 32,
    essenceReward: 1,
    petXpReward: 32,
    dropGearIds: ['boots_tempest', 'tome_runes'],
    deckIds: ['glacier_lance', 'blizzard_spire', 'glacial_fortress', 'rime_blade', 'permafrost_trap'],
    snackDropId: 'star_berry',
  },
  stormlord_boss: {
    id: 'stormlord_boss',
    name: 'Stormlord Vaelis',
    modelName: 'EnemyStormElemental',
    school: 'tempest',
    maxHp: 880,
    level: 7,
    isBoss: true,
    xpReward: 150,
    goldReward: 75,
    essenceReward: 3,
    petXpReward: 65,
    dropGearIds: ['staff_tempest', 'robe_tempest'],
    deckIds: ['chain_lightning', 'thunder_crest', 'storm_cataclysm', 'storm_charge', 'aether_surge', 'cyclone_veil', 'static_snare'],
    snackDropId: 'aether_tart',
  },

  // --- SCALING ROAMING WIZARD BOSS ---
  scaling_rival_boss: {
    id: 'scaling_rival_boss',
    name: 'Rival Magister Vex',
    modelName: 'EnemyRival',
    school: 'tempest',
    maxHp: 420, // dynamically scaled at battle start
    level: 3,   // dynamically scaled at battle start
    isBoss: true,
    isScalingBoss: true,
    xpReward: 120,
    goldReward: 65,
    essenceReward: 3,
    petXpReward: 55,
    dropGearIds: ['tome_runes', 'hat_tempest', 'boots_archon', 'tome_archon'],
    deckIds: ['cinder_lance', 'gale_strike', 'solar_flare', 'arcane_blade', 'frost_barrier', 'astral_meteor'],
    rewardCardIds: ['rival_eclipse', 'astral_supernova'],
    snackDropId: 'ember_biscuit',
  },

  // --- FINAL 4-REALM ENDGAME BOSS + 2 MINIONS ---
  cataclysm_sovereign: {
    id: 'cataclysm_sovereign',
    name: 'Grand Archmage Zephyros',
    modelName: 'EnemyRival',
    school: 'tempest',
    maxHp: 1650,
    level: 10,
    isBoss: true,
    isFinalBoss: true,
    minions: ['sovereign_minion_ember', 'sovereign_minion_frost'],
    xpReward: 340,
    goldReward: 220,
    essenceReward: 8,
    petXpReward: 140,
    dropGearIds: ['staff_archon', 'robe_archon', 'tome_archon', 'hat_archon'],
    deckIds: ['thunder_crest', 'storm_cataclysm', 'skybreaker_wrath', 'aether_surge', 'static_snare', 'glacial_fortress', 'ironbark_sanctuary', 'starfall_barrage'],
    rewardCardIds: ['cataclysm_singularity', 'sovereign_aegis'],
    snackDropId: 'aether_tart',
  },
  sovereign_minion_ember: {
    id: 'sovereign_minion_ember',
    name: 'Cinder Weaver',
    modelName: 'EnemyWisp',
    school: 'ember',
    maxHp: 540,
    level: 8,
    xpReward: 0,
    goldReward: 0,
    essenceReward: 0,
    petXpReward: 0,
    dropGearIds: [],
    deckIds: ['cinder_lance', 'solar_flare', 'phoenix_nova', 'flame_blade', 'searing_hex', 'magma_bulwark'],
  },
  sovereign_minion_frost: {
    id: 'sovereign_minion_frost',
    name: 'Glacier Warden',
    modelName: 'EnemyStormElemental',
    school: 'frost',
    maxHp: 580,
    level: 8,
    xpReward: 0,
    goldReward: 0,
    essenceReward: 0,
    petXpReward: 0,
    dropGearIds: [],
    deckIds: ['glacier_lance', 'blizzard_spire', 'glacial_fortress', 'rime_blade', 'permafrost_trap', 'renewal_bloom'],
  },
};

export const QUEST_DEFS: QuestDef[] = [
  {
    id: 'q_academy_trial',
    title: 'Academy Initiation',
    giverName: 'Archmage Lyra',
    realm: 'sunlit_courtyard',
    description: 'Prove your spellcraft by defeating 3 Mossbound Golems patrolling the outer Courtyard.',
    objectiveType: 'defeat_enemy',
    targetId: 'courtyard_golem',
    targetCount: 3,
    rewardXp: 45,
    rewardGold: 30,
    rewardEssence: 1,
    rewardGearId: 'hat_wilds',
    rewardSnackId: 'star_berry',
    rewardSnackCount: 1,
  },
  {
    id: 'q_astral_shards',
    title: 'Shards of the Spire',
    giverName: 'Artificer Orin',
    realm: 'sunlit_courtyard',
    description: 'Gather 4 glowing Astral Shards scattered across the Sunlit Courtyard, Whispering Wilds, or Tempest Crags.',
    objectiveType: 'collect_shard',
    targetId: 'any_shard',
    targetCount: 4,
    rewardXp: 50,
    rewardGold: 35,
    rewardEssence: 2,
    rewardSnackId: 'star_berry',
    rewardSnackCount: 1,
  },
  {
    id: 'q_wilds_phantoms',
    title: 'Calming the Whispering Wilds',
    giverName: 'Ranger Sylva',
    realm: 'whispering_wilds',
    description: 'Banish 4 Rift Phantoms destabilizing the enchanted forest grove.',
    objectiveType: 'defeat_enemy',
    targetId: 'wilds_wisp',
    targetCount: 4,
    rewardXp: 80,
    rewardGold: 55,
    rewardEssence: 2,
    rewardCardId: 'aether_surge',
    rewardSnackId: 'ember_biscuit',
    rewardSnackCount: 1,
  },
  {
    id: 'q_tempest_surge',
    title: 'Taming the Tempest Surge',
    giverName: 'Tempest Seer Kaelen',
    realm: 'tempest_crags',
    description: 'Defeat 4 Galebound Elementals surging across the lightning-scarred plateaus of Tempest Crags.',
    objectiveType: 'defeat_enemy',
    targetId: 'tempest_elemental',
    targetCount: 4,
    rewardXp: 105,
    rewardGold: 70,
    rewardEssence: 3,
    rewardCardId: 'chain_lightning',
    rewardSnackId: 'ember_biscuit',
    rewardSnackCount: 1,
  },
  {
    id: 'q_stormlord_vanguard',
    title: 'Heart of the Stormlord',
    giverName: 'Tempest Seer Kaelen',
    realm: 'tempest_crags',
    description: 'Ascend to the northern crags of Tempest Crags and defeat Stormlord Vaelis to earn the Starlight Stag mount!',
    objectiveType: 'defeat_boss',
    targetId: 'stormlord_boss',
    targetCount: 1,
    rewardXp: 150,
    rewardGold: 95,
    rewardEssence: 4,
    rewardMountId: 'astral_stag',
    rewardSnackId: 'aether_tart',
    rewardSnackCount: 1,
  },
  {
    id: 'q_obsidian_crown',
    title: 'Crown of the Obsidian Spire',
    giverName: 'Archmage Lyra',
    realm: 'obsidian_spire',
    description: 'Travel through the Astral Spire portal to Obsidian Spire and defeat Archon Malakor!',
    objectiveType: 'defeat_boss',
    targetId: 'archon_boss',
    targetCount: 1,
    rewardXp: 170,
    rewardGold: 110,
    rewardEssence: 5,
    rewardSnackId: 'aether_tart',
    rewardSnackCount: 1,
  },
  {
    id: 'q_cataclysm_sovereign',
    title: 'The Cataclysmic Sovereign',
    giverName: 'Archmage Lyra',
    realm: 'obsidian_spire',
    description: 'Confront Grand Archmage Zephyros and his two elemental minions at the northern Spire Altar in Obsidian Spire!',
    objectiveType: 'defeat_boss',
    targetId: 'cataclysm_sovereign',
    targetCount: 1,
    rewardXp: 300,
    rewardGold: 200,
    rewardEssence: 8,
    rewardCardId: 'cataclysm_singularity',
    rewardSnackId: 'aether_tart',
    rewardSnackCount: 2,
  },
];

export interface RealmPortalDef {
  id: string;
  label: string;
  targetRealm: RealmId;
  x: number;
  z: number;
  rotY: number;
  color: number;
}

export interface RealmNpcDef {
  id: string;
  name: string;
  title: string;
  x: number;
  z: number;
  robeColor: string;
  questIds: string[];
  greeting: string;
  isPetMaster?: boolean;
}

export interface RealmEnemySpawn {
  id: string;
  templateId: string;
  x: number;
  z: number;
  patrolRadius: number;
}

export interface RealmShardSpawn {
  id: string;
  x: number;
  z: number;
}

export interface RealmConfig {
  id: RealmId;
  name: string;
  subtitle: string;
  texturePath: string;
  skyZenith: string;
  skyHorizon: string;
  skyGround: string;
  fogColor: number;
  fogNear: number;
  fogFar: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sunColor: number;
  sunIntensity: number;
  spawnPos: { x: number; z: number };
  portals: RealmPortalDef[];
  npcs: RealmNpcDef[];
  enemies: RealmEnemySpawn[];
  shards: RealmShardSpawn[];
  trees: Array<{ x: number; z: number; scale: number }>;
  towers: Array<{ x: number; z: number; scale: number; monolith?: boolean }>;
  stormSpires?: Array<{ x: number; z: number; scale: number }>;
  cragRocks?: Array<{ x: number; z: number; scale: number }>;
  hasFountain?: boolean;
  petPavilionPos?: { x: number; z: number };
  finalBossPos?: { x: number; z: number };
}

export const REALM_CONFIGS: Record<RealmId, RealmConfig> = {
  sunlit_courtyard: {
    id: 'sunlit_courtyard',
    name: 'Sunlit Courtyard',
    subtitle: 'Aether Academy Sanctuary',
    texturePath: 'assets/textures/courtyard_stone.png',
    skyZenith: '#2a5db0',
    skyHorizon: '#f4c587',
    skyGround: '#3d4f38',
    fogColor: 0xd9c2a3,
    fogNear: 36,
    fogFar: 95,
    hemiSky: 0xfff3d6,
    hemiGround: 0x4b5e4a,
    hemiIntensity: 1.45,
    sunColor: 0xfff0cc,
    sunIntensity: 2.5,
    spawnPos: { x: 0, z: 12 },
    hasFountain: true,
    petPavilionPos: { x: 10.5, z: 2.5 },
    portals: [
      {
        id: 'portal_to_wilds',
        label: 'Portal: Whispering Wilds',
        targetRealm: 'whispering_wilds',
        x: -15,
        z: -10,
        rotY: 0.65,
        color: 0x4ade80,
      },
      {
        id: 'portal_to_tempest',
        label: 'Portal: Tempest Crags',
        targetRealm: 'tempest_crags',
        x: 0,
        z: -14,
        rotY: 0,
        color: 0x38bdf8,
      },
      {
        id: 'portal_to_obsidian',
        label: 'Portal: Obsidian Spire',
        targetRealm: 'obsidian_spire',
        x: 15,
        z: -10,
        rotY: -0.65,
        color: 0xb366ff,
      },
    ],
    npcs: [
      {
        id: 'npc_lyra',
        name: 'Archmage Lyra',
        title: 'Headmistress of Aether Academy',
        x: -4.2,
        z: 5.5,
        robeColor: '#3a4eb8',
        questIds: ['q_academy_trial', 'q_obsidian_crown', 'q_cataclysm_sovereign'],
        greeting: 'Welcome to Aether Academy, young Spellweaver! Master the four realms, train your companion at the Pet Pavilion, and prepare to face the Cataclysmic Sovereign.',
      },
      {
        id: 'npc_orin',
        name: 'Artificer Orin',
        title: 'Relic Crafter',
        x: 4.5,
        z: 5.2,
        robeColor: '#9c5221',
        questIds: ['q_astral_shards'],
        greeting: 'Bring me glowing Astral Shards and I shall forge you relics worthy of the Shattered Realms!',
      },
      {
        id: 'npc_rowan',
        name: 'Pet Master Rowan',
        title: 'Sanctuary Pet Pavilion Keeper',
        x: 10.5,
        z: 2.5,
        robeColor: '#0e7490',
        questIds: [],
        greeting: 'Welcome to the Pet Training Pavilion! Play training minigames with your familiar and feed them Pet Snacks to unlock permanent battle stats.',
        isPetMaster: true,
      },
    ],
    enemies: [
      { id: 'sc_golem_1', templateId: 'courtyard_golem', x: -16, z: 6, patrolRadius: 4.5 },
      { id: 'sc_golem_2', templateId: 'courtyard_golem', x: 18, z: 10, patrolRadius: 4.0 },
      { id: 'sc_golem_3', templateId: 'courtyard_golem', x: -14, z: -19, patrolRadius: 4.5 },
    ],
    shards: [
      { id: 'shard_sc_1', x: -11, z: 14 },
      { id: 'shard_sc_2', x: 12, z: 13 },
    ],
    trees: [
      { x: -22, z: 14, scale: 1.15 },
      { x: 22, z: 14, scale: 1.2 },
      { x: -24, z: -4, scale: 1.0 },
      { x: 24, z: -4, scale: 1.1 },
      { x: -12, z: -24, scale: 1.25 },
      { x: 12, z: -24, scale: 1.15 },
    ],
    towers: [
      { x: -24, z: -22, scale: 1.1 },
      { x: 24, z: -22, scale: 1.1 },
      { x: 0, z: -28, scale: 1.25 },
    ],
  },

  whispering_wilds: {
    id: 'whispering_wilds',
    name: 'Whispering Wilds',
    subtitle: 'Enchanted Emerald Grove',
    texturePath: 'assets/textures/wilds_grass.png',
    skyZenith: '#14424d',
    skyHorizon: '#6ed4b8',
    skyGround: '#1a382b',
    fogColor: 0x5eb8a4,
    fogNear: 30,
    fogFar: 85,
    hemiSky: 0xc2ffec,
    hemiGround: 0x264d36,
    hemiIntensity: 1.45,
    sunColor: 0xd9ffe8,
    sunIntensity: 2.2,
    spawnPos: { x: 0, z: 14 },
    portals: [
      {
        id: 'portal_wilds_courtyard',
        label: 'Portal: Sunlit Courtyard',
        targetRealm: 'sunlit_courtyard',
        x: 0,
        z: 21,
        rotY: Math.PI,
        color: 0xf4cc6c,
      },
      {
        id: 'portal_wilds_tempest',
        label: 'Portal: Tempest Crags',
        targetRealm: 'tempest_crags',
        x: 15,
        z: -14,
        rotY: -0.6,
        color: 0x38bdf8,
      },
      {
        id: 'portal_wilds_obsidian',
        label: 'Portal: Obsidian Spire',
        targetRealm: 'obsidian_spire',
        x: -14,
        z: -16,
        rotY: 0.55,
        color: 0xb366ff,
      },
    ],
    npcs: [
      {
        id: 'npc_sylva',
        name: 'Ranger Sylva',
        title: 'Keeper of the Grove',
        x: -4.5,
        z: 10,
        robeColor: '#1f7a4c',
        questIds: ['q_wilds_phantoms'],
        greeting: 'The ancient trees whisper of Rift Phantoms drifting out from the Spire tears. Tread carefully!',
      },
    ],
    enemies: [
      { id: 'ww_wisp_1', templateId: 'wilds_wisp', x: -13, z: -2, patrolRadius: 5 },
      { id: 'ww_wisp_2', templateId: 'wilds_wisp', x: 13, z: -4, patrolRadius: 5 },
      { id: 'ww_golem_1', templateId: 'wilds_golem', x: 0, z: -10, patrolRadius: 4.5 },
    ],
    shards: [
      { id: 'shard_ww_1', x: -16, z: 10 },
      { id: 'shard_ww_2', x: 16, z: 8 },
      { id: 'shard_ww_3', x: 9, z: -14 },
    ],
    trees: [
      { x: -14, z: 16, scale: 1.3 },
      { x: 14, z: 16, scale: 1.25 },
      { x: -22, z: 4, scale: 1.4 },
      { x: 22, z: 4, scale: 1.35 },
      { x: -18, z: -14, scale: 1.3 },
      { x: 18, z: -14, scale: 1.4 },
      { x: -8, z: -22, scale: 1.2 },
      { x: 8, z: -22, scale: 1.25 },
    ],
    towers: [
      { x: -24, z: -20, scale: 1.0, monolith: true },
      { x: 24, z: -20, scale: 1.0, monolith: true },
    ],
  },

  tempest_crags: {
    id: 'tempest_crags',
    name: 'Tempest Crags',
    subtitle: 'Shattered Storm Highlands',
    texturePath: 'assets/textures/tempest_crags.png',
    skyZenith: '#131d47',
    skyHorizon: '#5698d4',
    skyGround: '#1a2038',
    fogColor: 0x3b5882,
    fogNear: 32,
    fogFar: 92,
    hemiSky: 0xcceeff,
    hemiGround: 0x2c365c,
    hemiIntensity: 1.4,
    sunColor: 0xd6efff,
    sunIntensity: 2.35,
    spawnPos: { x: 0, z: 15 },
    portals: [
      {
        id: 'portal_tempest_courtyard',
        label: 'Portal: Sunlit Courtyard',
        targetRealm: 'sunlit_courtyard',
        x: -11,
        z: 21,
        rotY: Math.PI - 0.3,
        color: 0xf4cc6c,
      },
      {
        id: 'portal_tempest_wilds',
        label: 'Portal: Whispering Wilds',
        targetRealm: 'whispering_wilds',
        x: 11,
        z: 21,
        rotY: Math.PI + 0.3,
        color: 0x4ade80,
      },
      {
        id: 'portal_tempest_obsidian',
        label: 'Portal: Obsidian Spire',
        targetRealm: 'obsidian_spire',
        x: 0,
        z: -22,
        rotY: 0,
        color: 0xb366ff,
      },
    ],
    npcs: [
      {
        id: 'npc_kaelen',
        name: 'Tempest Seer Kaelen',
        title: 'Keeper of the Lightning Veins',
        x: -4.8,
        z: 10.5,
        robeColor: '#4b3088',
        questIds: ['q_tempest_surge', 'q_stormlord_vanguard'],
        greeting: 'Lightning splits the sky above Tempest Crags! Summon a mount to ride the storm winds and help quell the elemental surge.',
      },
    ],
    enemies: [
      { id: 'tc_elem_1', templateId: 'tempest_elemental', x: -13, z: 0, patrolRadius: 4.8 },
      { id: 'tc_elem_2', templateId: 'tempest_elemental', x: 13, z: 1, patrolRadius: 4.8 },
      { id: 'tc_wraith_1', templateId: 'frost_drifter', x: 10, z: -11, patrolRadius: 4.2 },
      { id: 'tc_boss_vaelis', templateId: 'stormlord_boss', x: 0, z: -13, patrolRadius: 3.2 },
    ],
    shards: [
      { id: 'shard_tc_1', x: -17, z: 11 },
      { id: 'shard_tc_2', x: 17, z: 10 },
      { id: 'shard_tc_3', x: -12, z: -14 },
    ],
    trees: [],
    towers: [],
    stormSpires: [
      { x: -19, z: -14, scale: 1.2 },
      { x: 19, z: -14, scale: 1.2 },
      { x: -23, z: 6, scale: 1.05 },
      { x: 23, z: 6, scale: 1.05 },
      { x: 0, z: -28, scale: 1.35 },
    ],
    cragRocks: [
      { x: -15, z: 16, scale: 1.1 },
      { x: 15, z: 16, scale: 1.15 },
      { x: -24, z: -4, scale: 1.25 },
      { x: 24, z: -4, scale: 1.2 },
      { x: -10, z: -21, scale: 1.1 },
      { x: 10, z: -21, scale: 1.1 },
    ],
  },

  obsidian_spire: {
    id: 'obsidian_spire',
    name: 'Obsidian Spire',
    subtitle: 'Volcanic Arcane Citadel',
    texturePath: 'assets/textures/obsidian_floor.png',
    skyZenith: '#1c1238',
    skyHorizon: '#b0485c',
    skyGround: '#24142b',
    fogColor: 0x5c3048,
    fogNear: 32,
    fogFar: 90,
    hemiSky: 0xffd1e0,
    hemiGround: 0x452b54,
    hemiIntensity: 1.35,
    sunColor: 0xffb38a,
    sunIntensity: 2.35,
    spawnPos: { x: 0, z: 15 },
    finalBossPos: { x: 0, z: -18.5 },
    portals: [
      {
        id: 'portal_obs_courtyard',
        label: 'Portal: Sunlit Courtyard',
        targetRealm: 'sunlit_courtyard',
        x: -12,
        z: 20,
        rotY: Math.PI - 0.35,
        color: 0xf4cc6c,
      },
      {
        id: 'portal_obs_tempest',
        label: 'Portal: Tempest Crags',
        targetRealm: 'tempest_crags',
        x: 0,
        z: 22,
        rotY: Math.PI,
        color: 0x38bdf8,
      },
      {
        id: 'portal_obs_wilds',
        label: 'Portal: Whispering Wilds',
        targetRealm: 'whispering_wilds',
        x: 12,
        z: 20,
        rotY: Math.PI + 0.35,
        color: 0x4ade80,
      },
    ],
    npcs: [],
    enemies: [
      { id: 'os_acolyte_1', templateId: 'obsidian_acolyte', x: -12, z: 2, patrolRadius: 4.5 },
      { id: 'os_acolyte_2', templateId: 'obsidian_acolyte', x: 12, z: 2, patrolRadius: 4.5 },
      { id: 'os_boss_malakor', templateId: 'archon_boss', x: 0, z: -9, patrolRadius: 2.8 },
    ],
    shards: [
      { id: 'shard_os_1', x: -15, z: -8 },
      { id: 'shard_os_2', x: 15, z: -8 },
    ],
    trees: [],
    towers: [
      { x: -18, z: 10, scale: 1.2, monolith: true },
      { x: 18, z: 10, scale: 1.2, monolith: true },
      { x: -18, z: -12, scale: 1.35, monolith: true },
      { x: 18, z: -12, scale: 1.35, monolith: true },
      { x: 0, z: -26, scale: 1.5, monolith: true },
    ],
  },
};

export function createInitialProgression(school: SchoolId): PlayerProgression {
  const starterSchoolCards: Record<SchoolId, string[]> = {
    ember: ['ember_spark', 'ember_spark', 'cinder_lance', 'cinder_lance'],
    frost: ['frost_shard', 'frost_shard', 'glacier_lance', 'frost_barrier'],
    tempest: ['volt_jolt', 'volt_jolt', 'gale_strike', 'gale_strike'],
    verdant: ['briar_bolt', 'briar_bolt', 'verdant_mend', 'verdant_mend'],
    astral: ['ember_spark', 'frost_shard', 'volt_jolt', 'briar_bolt'],
  };

  const baseUnlocked = SPELL_CARDS.filter((c) => !c.unlockSource && c.unlockLevel <= 1).map((c) => c.id);
  const deck = [
    ...starterSchoolCards[school],
    'arcane_blade',
    'arcane_blade',
    'aegis_ward',
    'aegis_ward',
    'shatter_hex',
    'verdant_mend',
  ];

  const quests: Record<string, QuestProgress> = {};
  for (const q of QUEST_DEFS) {
    quests[q.id] = {
      questId: q.id,
      status: q.id === 'q_academy_trial' ? 'active' : 'available',
      count: 0,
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
    ownedGearIds: ['hat_novice', 'robe_novice', 'boots_novice', 'staff_novice', 'tome_novice'],
    equipped: {
      hat: 'hat_novice',
      robe: 'robe_novice',
      boots: 'boots_novice',
      staff: 'staff_novice',
      tome: 'tome_novice',
    },
    unlockedCardIds: baseUnlocked,
    deckCardIds: deck,
    pet: {
      name: 'Lumi',
      level: 1,
      xp: 0,
      xpToNext: 140,
      stats: {
        power: 0,
        guard: 0,
        crit: 0,
        pip: 0,
      },
    },
    petSnacks: {
      star_berry: 1,
      ember_biscuit: 0,
      aether_tart: 0,
    },
    quests,
    trackedQuestId: 'q_academy_trial',
    collectedShards: [],
    ownedMountIds: ['flying_carpet'],
    selectedMountId: 'flying_carpet',
    scalingBossesDefeated: 0,
    finalBossDefeated: false,
    visitedRealms: ['sunlit_courtyard'],
  };
}

export function computeWorldCompletion(prog: PlayerProgression): {
  ratio: number; // 0.0 to 1.0
  tier: number;  // 1 to 6
  realmsConquered: number;
  scaledBossLevel: number;
  scaledBossHp: number;
  scaledBossSpellPower: number;
  scaledBossDefense: number;
  scaledBossDeck: string[];
} {
  const doneQuests = Object.values(prog.quests).filter(
    (q) => q.status === 'completed' || q.status === 'turned_in'
  ).length;
  const questRatio = Math.min(1, doneQuests / Math.max(1, QUEST_DEFS.length - 1));
  const shardRatio = Math.min(1, prog.collectedShards.length / 8);
  const realmRatio = Math.min(1, (prog.visitedRealms?.length || 1) / 4);
  const levelRatio = Math.min(1, (prog.level - 1) / 8);

  const ratio = Math.min(1, questRatio * 0.45 + levelRatio * 0.25 + realmRatio * 0.15 + shardRatio * 0.15);
  const tier = Math.max(1, Math.min(6, 1 + Math.floor(ratio * 5.2)));

  // Count how many realm storylines are completed
  const realmMainQuests = ['q_academy_trial', 'q_wilds_phantoms', 'q_stormlord_vanguard', 'q_obsidian_crown'];
  const realmsConquered = realmMainQuests.filter((id) => {
    const s = prog.quests[id]?.status;
    return s === 'completed' || s === 'turned_in';
  }).length;

  const scaledBossLevel = Math.max(3, Math.min(12, prog.level + 1 + Math.floor(tier / 2)));
  const scaledBossHp = Math.round(320 + tier * 135 + prog.level * 55);
  const scaledBossSpellPower = Math.round(14 + (tier - 1) * 14 + prog.level * 5);
  const scaledBossDefense = Math.min(36, 10 + tier * 4);

  const scaledBossDeck =
    tier <= 2
      ? ['cinder_lance', 'gale_strike', 'solar_flare', 'arcane_blade', 'shatter_hex', 'frost_barrier', 'verdant_mend']
      : tier <= 4
        ? ['solar_flare', 'thunder_crest', 'phoenix_nova', 'aether_surge', 'searing_hex', 'glacial_fortress', 'renewal_bloom']
        : ['phoenix_nova', 'storm_cataclysm', 'sunfire_zenith', 'aether_surge', 'static_snare', 'glacial_fortress', 'ironbark_sanctuary'];

  return {
    ratio,
    tier,
    realmsConquered,
    scaledBossLevel,
    scaledBossHp,
    scaledBossSpellPower,
    scaledBossDefense,
    scaledBossDeck,
  };
}

export function computePlayerStats(prog: PlayerProgression): {
  maxHp: number;
  spellPowerPct: number;
  powerPipChance: number;
  defensePct: number;
  critChancePct: number;
} {
  let maxHp = 100 + (prog.level - 1) * 35;
  let spellPowerPct = (prog.level - 1) * 5;
  let powerPipChance = 32 + (prog.level - 1) * 5;
  let defensePct = 0;
  let critChancePct = 5;

  const slots: GearSlot[] = ['hat', 'robe', 'boots', 'staff', 'tome'];
  for (const slot of slots) {
    const item = GEAR_MAP[prog.equipped[slot]];
    if (item) {
      maxHp += item.bonusHp;
      spellPowerPct += item.bonusSpellPower;
      powerPipChance += item.bonusPowerPip;
      defensePct += item.bonusDefense;
    }
  }

  // Pet level passive bonuses
  maxHp += prog.pet.level * 12;
  spellPowerPct += prog.pet.level * 3;
  powerPipChance += prog.pet.level * 3;

  // Pet trained stats bonuses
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
    critChancePct: Math.min(60, critChancePct),
  };
}

export function getCardUnlockLabel(card: SpellCardDef): string {
  if (card.unlockHint) return card.unlockHint;
  return `Requires Wizard Lv. ${card.unlockLevel}`;
}
