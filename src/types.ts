export type SchoolId = 'ember' | 'frost' | 'tempest' | 'verdant' | 'astral';
export type HatStyle = 'pointed' | 'hood' | 'crown';
export type WeaponStyle = 'staff' | 'tome' | 'twin';
export type RealmId = 'sunlit_courtyard' | 'whispering_wilds' | 'tempest_crags' | 'obsidian_spire';
export type GearSlot = 'hat' | 'robe' | 'boots' | 'staff' | 'tome';
export type CardType = 'attack' | 'ward' | 'blade' | 'trap' | 'heal' | 'utility';
export type ScreenState = 'title' | 'playing' | 'battle' | 'gameover';
export type MountId = 'flying_carpet' | 'astral_stag';
export type PetSnackId = 'star_berry' | 'ember_biscuit' | 'aether_tart';
export type MinigameId = 'rune_catch' | 'astral_dance' | 'target_dash';
export type MinigameRank = 'Bronze' | 'Silver' | 'Gold';
export type CardUnlockSource = 'level' | 'quest' | 'scaling_boss' | 'final_boss';
export type HerbId = 'sunleaf' | 'moonblossom' | 'stormroot' | 'embercap';
export type PotionId =
  | 'minor_health_elixir'
  | 'greater_health_elixir'
  | 'mana_surge_draught'
  | 'tempest_focus_tonic'
  | 'phoenix_draught';
export type DailyBountyObjectiveType =
  | 'defeat_any'
  | 'defeat_enemy'
  | 'gather_herb'
  | 'collect_shard'
  | 'brew_potion'
  | 'defeat_scaling_boss';

export interface ModifierToken {
  cardId: string;
  name: string;
  description: string;
  percent: number;
  pipCost: number;
  source: 'spell' | 'emergency' | 'potion';
  signature: string;
}

export interface HerbDef {
  id: HerbId;
  name: string;
  color: string;
  hex: number;
  realmHint: string;
  description: string;
}

export interface PotionRecipeDef {
  id: PotionId;
  name: string;
  category: 'health' | 'mana_buff' | 'elixir';
  rarity: 'Common' | 'Arcane' | 'Mythic';
  color: string;
  description: string;
  ingredients: Partial<Record<HerbId, number>>;
  goldCost: number;
  healAmount?: number;
  fullHeal?: boolean;
  battleWardPct?: number;
  battleWardName?: string;
  battleGrantPips?: number;
  battleDrawCards?: number;
  buff?: {
    label: string;
    spellPowerPct: number;
    powerPipPct: number;
    critPct: number;
    defensePct: number;
    battles: number;
  };
}

export interface ActiveBuffState {
  id: string;
  label: string;
  spellPowerPct: number;
  powerPipPct: number;
  critPct: number;
  defensePct: number;
  battlesRemaining: number;
}

export interface DailyBountyDef {
  id: string;
  title: string;
  description: string;
  objectiveType: DailyBountyObjectiveType;
  targetId: string;
  targetCount: number;
  realmHint: RealmId | 'any';
  rewardXp: number;
  rewardGold: number;
  rewardEssence: number;
  rewardHerbId?: HerbId;
  rewardHerbCount?: number;
}

export interface DailyBountyProgress {
  bountyId: string;
  count: number;
  claimed: boolean;
}

export interface DailyBountyState {
  dateKey: string;
  bounties: DailyBountyProgress[];
  allCompletedBonusClaimed: boolean;
}

export interface RemotePlayerState {
  uid: string;
  displayName: string;
  school: SchoolId;
  robeColor: string;
  hatStyle: HatStyle;
  weaponStyle: WeaponStyle;
  skinColor: string;
  hairColor: string;
  level: number;
  realm: RealmId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  moveSpeed: number;
  mountId: '' | MountId;
  inBattle: boolean;
  battleEnemyName: string;
  battleEnemyTemplateId: string;
  battleRound: number;
  battlePlayerHp: number;
  battlePlayerMaxHp: number;
  battleEnemyHp: number;
  battleEnemyMaxHp: number;
  lastSpellName: string;
  lastSpellSchool: '' | SchoolId;
  lastSpellSeq: number;
  petName: string;
  petLevel: number;
  battlesWon: number;
  equippedGear: Record<GearSlot, string>;
  deckCardIds: string[];
  updatedAtMs: number;
}

export interface WizardCustomization {
  name: string;
  school: SchoolId;
  robeColor: string;
  hatStyle: HatStyle;
  weaponStyle: WeaponStyle;
  skinColor: string;
  hairColor: string;
}

export interface MountDef {
  id: MountId;
  name: string;
  modelName: 'MountCarpet' | 'MountStag';
  category: 'Hovering Artifact' | 'Enchanted Beast';
  speedMultiplier: number;
  jumpBoost: number;
  riderHeight: number;
  trailColor: number;
  description: string;
  unlockGold?: number;
  unlockEssence?: number;
  unlockQuestId?: string;
}

export interface PetSnackDef {
  id: PetSnackId;
  name: string;
  rarity: 'Common' | 'Arcane' | 'Mythic';
  costGold: number;
  xpBonus: number;
  powerGain: number;
  guardGain: number;
  critGain: number;
  pipGain: number;
  description: string;
  color: string;
}

export interface PetStats {
  power: number; // +1% spell power per point
  guard: number; // +0.5% defense & +4 max HP per point
  crit: number;  // +1.5% crit chance per point
  pip: number;   // +1% power pip chance per point
}

export interface SpellCardDef {
  id: string;
  name: string;
  school: SchoolId;
  type: CardType;
  pipCost: number;
  accuracy: number; // 0-100
  power: number; // damage, heal amount, or percentage for blade/ward/trap
  description: string;
  unlockLevel: number;
  unlockSource?: CardUnlockSource;
  unlockHint?: string;
  aoe?: boolean;
  drawCards?: number;
  grantPips?: number;
  bonusWard?: number;
  bonusHeal?: number;
}

export interface GearItemDef {
  id: string;
  name: string;
  slot: GearSlot;
  rarity: 'Common' | 'Arcane' | 'Mythic';
  bonusHp: number;
  bonusSpellPower: number; // percentage e.g. 10 = +10%
  bonusPowerPip: number; // percentage e.g. 8 = +8%
  bonusDefense: number; // percentage damage reduction
  craftGold?: number;
  craftEssence?: number;
  robeTint?: string;
}

export interface QuestDef {
  id: string;
  title: string;
  giverName: string;
  realm: RealmId;
  description: string;
  objectiveType: 'defeat_enemy' | 'collect_shard' | 'defeat_boss';
  targetId: string;
  targetCount: number;
  rewardXp: number;
  rewardGold: number;
  rewardEssence: number;
  rewardGearId?: string;
  rewardCardId?: string;
  rewardMountId?: MountId;
  rewardSnackId?: PetSnackId;
  rewardSnackCount?: number;
}

export interface QuestProgress {
  questId: string;
  status: 'available' | 'active' | 'completed' | 'turned_in';
  count: number;
}

export interface EnemyTemplate {
  id: string;
  name: string;
  modelName: 'EnemyGolem' | 'EnemyWisp' | 'EnemyRival' | 'EnemyStormElemental';
  school: Exclude<SchoolId, 'astral'>;
  maxHp: number;
  level: number;
  isBoss?: boolean;
  isScalingBoss?: boolean;
  isFinalBoss?: boolean;
  minions?: string[];
  xpReward: number;
  goldReward: number;
  essenceReward: number;
  petXpReward: number;
  dropGearIds: string[];
  deckIds: string[];
  rewardCardIds?: string[];
  snackDropId?: PetSnackId;
}

export interface PetState {
  name: string;
  level: number;
  xp: number;
  xpToNext: number;
  stats: PetStats;
}

export interface PlayerProgression {
  level: number;
  xp: number;
  xpToNext: number;
  hp: number;
  gold: number;
  essence: number;
  score: number;
  battlesWon: number;
  ownedGearIds: string[];
  equipped: Record<GearSlot, string>;
  unlockedCardIds: string[];
  deckCardIds: string[];
  pet: PetState;
  petSnacks: Record<PetSnackId, number>;
  quests: Record<string, QuestProgress>;
  trackedQuestId: string | null;
  collectedShards: string[];
  ownedMountIds: MountId[];
  selectedMountId: MountId;
  scalingBossesDefeated: number;
  finalBossDefeated: boolean;
  visitedRealms: RealmId[];
  herbs: Record<HerbId, number>;
  potions: Record<PotionId, number>;
  activeBuffs: ActiveBuffState[];
  potionsBrewed: number;
  dailyBountyState: DailyBountyState;
}

export interface PipToken {
  power: boolean;
}

export interface BattleLogEntry {
  round: number;
  text: string;
  kind: 'player' | 'enemy' | 'cheat' | 'phase' | 'system';
}

export interface BattleCombatant {
  id: string;
  templateId?: string;
  name: string;
  school: SchoolId;
  hp: number;
  maxHp: number;
  pips: PipToken[];
  blades: ModifierToken[];
  wards: ModifierToken[];
  traps: ModifierToken[];
  spellPowerPct: number;
  powerPipChance: number;
  defensePct: number;
  critChancePct: number;
  isMinion?: boolean;
  deckIds?: string[];
  bossPhase?: 1 | 2 | 3;
  bossMaxPhase?: 1 | 2 | 3;
  activeCheats?: string[];
}

export interface BattleState {
  active: boolean;
  enemyTemplateId: string;
  enemyInstanceId: string;
  turn: 'player' | 'enemy' | 'animating' | 'victory' | 'defeat';
  round: number;
  player: BattleCombatant;
  enemy: BattleCombatant; // Primary / currently targeted enemy for backwards compatibility
  enemies: BattleCombatant[];
  selectedTargetIndex: number;
  emergencyWardUsed: boolean;
  scalingTier?: number;
  isMultiEnemy?: boolean;
  triggeredPhases?: number[];
  drawPile: string[];
  hand: string[];
  discardPile: string[];
  log: string;
  logHistory: BattleLogEntry[];
}

export interface SaveData {
  schemaVersion: number;
  customization: WizardCustomization;
  progression: PlayerProgression;
  realm: RealmId;
  playerPos: { x: number; y: number; z: number };
}

export interface GameHandle {
  state: {
    screen: ScreenState;
    score: number;
    lives: number;
    realm: RealmId;
    school: SchoolId;
    level: number;
    hp: number;
    maxHp: number;
    inBattle: boolean;
    player: { x: number; y: number; z: number };
    questsActive: number;
    trackedQuestId: string | null;
    mounted: boolean;
    mountId: MountId | null;
    unlockedCards: number;
    totalCards: number;
    petLevel: number;
    petSnacksTotal: number;
    scalingBossActive: boolean;
    finalBossDefeated: boolean;
  };
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  travelTo(realm: RealmId): void;
  setSchool(school: SchoolId): void;
  startQuickBattle(): void;
  toggleMount(): void;
  openQuestLog(): void;
  openPetPavilion(): void;
  openDeckBuilder(): void;
  spawnScalingBoss(): void;
  startFinalBossBattle(): void;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}
