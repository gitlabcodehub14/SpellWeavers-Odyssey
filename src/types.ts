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
}

export interface PipToken {
  power: boolean;
}

export interface BattleCombatant {
  id: string;
  templateId?: string;
  name: string;
  school: SchoolId;
  hp: number;
  maxHp: number;
  pips: PipToken[];
  blades: number[]; // percent boosts e.g. [35]
  wards: number[]; // percent reductions e.g. [50]
  traps: number[]; // percent incoming boost e.g. [35]
  spellPowerPct: number;
  powerPipChance: number;
  defensePct: number;
  critChancePct: number;
  isMinion?: boolean;
  deckIds?: string[];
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
  drawPile: string[];
  hand: string[];
  discardPile: string[];
  log: string;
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
