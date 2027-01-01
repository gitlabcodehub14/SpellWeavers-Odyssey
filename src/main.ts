import * as THREE from 'three';
import { createAudio } from '@pillowfort/web-kit/audio';
import {
  deleteState,
  loadState,
  registerAutoSave,
  saveState,
  setTouchControls,
} from '@pillowfort/web-kit/platform';
import {
  MountId,
  PetSnackId,
  PlayerProgression,
  PotionId,
  RealmId,
  RemotePlayerState,
  SaveData,
  SchoolId,
  ScreenState,
  WizardCustomization,
} from './types';
import {
  advanceDailyBounties,
  CARD_MAP,
  computePlayerStats,
  computeWorldCompletion,
  createInitialProgression,
  DAILY_BOUNTY_MAP,
  DAILY_TRIAD_BONUS,
  DEFAULT_CUSTOMIZATION,
  ENEMY_TEMPLATES,
  ensureCurrentDailyBounties,
  GEAR_MAP,
  HERB_MAP,
  MOUNT_MAP,
  PET_SNACK_MAP,
  POTION_MAP,
  QUEST_DEFS,
  REALM_CONFIGS,
  SCHOOL_INFO,
  SPELL_CARDS,
} from './data';
import { GameWorld } from './world';
import { BattleEngine } from './battle';
import { GameUI, GrimoireTab } from './ui';
import { MinigameResult } from './petMinigames';
import { MultiplayerService } from './multiplayer';

const SAVE_KEY = 'spellweaver_save_v1';

interface NearestInteractable {
  type: 'portal' | 'npc' | 'enemy' | 'shard' | 'herb' | 'alchemy' | 'bounty_board' | 'scaling_boss' | 'final_boss';
  id: string;
  label: string;
  dist: number;
}

class SpellweaverGame {
  private canvas: HTMLCanvasElement;
  private world: GameWorld;
  private ui: GameUI;
  private battle: BattleEngine;
  private audio = createAudio({ bgmVolume: 0.42, sfxVolume: 0.65, muteStorageKey: 'spellweaver_mute' });
  private timer = new THREE.Timer();

  private screen: ScreenState = 'title';
  private paused = false;
  private contextLost = false;
  private audioUnlocked = false;
  private currentBgm: 'explore' | 'battle' | null = null;
  private boundLoop = (t: number) => this.loop(t);
  private markerStates: Record<string, 'available' | 'completed' | 'none'> = {};

  private customization: WizardCustomization = { ...DEFAULT_CUSTOMIZATION };
  private progression: PlayerProgression = createInitialProgression(DEFAULT_CUSTOMIZATION.school);
  private savedData: SaveData | null = null;
  private activeBattleEnemyId: string | null = null;
  private postBattleImmunity = 0;
  private scalingBossSpawnTimer = 38;
  private multiplayer: MultiplayerService;
  private lastSpellName = '';
  private lastSpellSchool: '' | SchoolId = '';
  private lastSpellSeq = 0;
  private openModalSource: 'none' | 'grimoire' | 'alchemy' | 'bounty' = 'none';

  // Input state
  private keys = new Set<string>();
  private draggingOrbit = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private nearestInteract: NearestInteractable | null = null;

  constructor() {
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.world = new GameWorld(this.canvas);

    this.battle = new BattleEngine({
      onPlaySfx: (key) => this.playSfx(key),
      onCastVfx: (caster, card, hitAmount, missed, targetIndex = 0, isCrit = false, vfxMeta) => {
        const targetRole =
          card.type === 'attack' || card.type === 'trap'
            ? caster === 'player'
              ? 'enemy'
              : 'player'
            : caster;

        const isHighAstral = Boolean(
          !missed &&
            (vfxMeta?.highTierAstral ||
              (card.school === 'astral' &&
                (card.pipCost >= 3 || card.unlockSource === 'scaling_boss' || card.unlockSource === 'final_boss')))
        );
        const stackedWards = !missed ? vfxMeta?.stackedWards || 0 : 0;

        this.world.triggerSpellVfx(
          caster,
          card,
          missed,
          () => {
            const pos = this.world.getBattleTargetScreenPos(targetRole, targetIndex);
            if (isHighAstral) {
              this.triggerVfxFlash('astral-flash');
            } else if (stackedWards >= 2) {
              this.triggerVfxFlash('ward-flash');
            }

            if (missed) {
              this.ui.spawnFloatingNumber(pos.x, pos.y, 'Fizzle!', '#cbd5e1');
            } else if (card.type === 'attack') {
              this.playSfx('hit_impact');
              const txt = isCrit ? `-${hitAmount} CRIT!` : `-${hitAmount}`;
              this.ui.spawnFloatingNumber(
                pos.x,
                pos.y,
                txt,
                isHighAstral ? '#fff8d6' : isCrit ? '#f4cc6c' : SCHOOL_INFO[card.school].color,
                { isCrit, isHighAstral }
              );
              if (stackedWards >= 2) {
                this.ui.spawnFloatingNumber(pos.x, pos.y - 38, `🛡️ ${stackedWards}x WARDS!`, '#4cc9f0');
                if (isHighAstral) {
                  this.ui.spawnFloatingNumber(pos.x, pos.y - 74, `✦ ${card.name.toUpperCase()}!`, '#fff3c4', { isHighAstral: true });
                }
              } else if (isHighAstral) {
                this.ui.spawnFloatingNumber(pos.x, pos.y - 42, `✦ ${card.name.toUpperCase()}!`, '#fff3c4', { isHighAstral: true });
              }
            } else if (card.type === 'heal') {
              const healTxt = isCrit ? `+${hitAmount} HP CRIT!` : `+${hitAmount} HP`;
              this.ui.spawnFloatingNumber(pos.x, pos.y, healTxt, isCrit ? '#f4cc6c' : '#4ade80', { isCrit });
            } else if (card.type === 'ward') {
              this.ui.spawnFloatingNumber(pos.x, pos.y, `-${hitAmount}% Ward`, '#4cc9f0');
            } else if (card.type === 'blade') {
              this.ui.spawnFloatingNumber(pos.x, pos.y, `+${hitAmount}% Blade`, '#fbbf24');
            } else if (card.type === 'trap') {
              this.ui.spawnFloatingNumber(pos.x, pos.y, `+${hitAmount}% Trap`, '#c084fc');
            } else if (card.type === 'utility') {
              this.ui.spawnFloatingNumber(pos.x, pos.y, card.name, '#f4cc6c');
            }
          },
          targetIndex,
          vfxMeta
        );
      },
      onBossEvent: (title, _phase, isAstral, isCheat) => {
        this.ui.showToast(title, 3200);
        this.triggerVfxFlash(isAstral ? 'astral-flash' : 'ward-flash');
        this.world.triggerCameraShake(isAstral ? 0.48 : 0.3, 0.42);
        const pos = this.world.getBattleTargetScreenPos(isCheat ? 'player' : 'enemy', 0);
        this.ui.spawnFloatingNumber(
          pos.x,
          pos.y - 54,
          title,
          isAstral ? '#fff8d6' : isCheat ? '#fde68a' : '#c084fc',
          { isCrit: true, isHighAstral: isAstral }
        );
      },
      onStateChange: () => this.syncBattleUI(),
      onBattleFinished: (victory, summaryLines) => this.handleBattleFinished(victory, summaryLines),
      onSpellBroadcast: (spellName, school) => {
        this.lastSpellName = spellName;
        this.lastSpellSchool = school;
        this.lastSpellSeq += 1;
        this.publishMultiplayerPresence(0, true);
      },
    });

    this.multiplayer = new MultiplayerService(
      (user) => {
        this.ui.setCloudAuthStatus(user, this.multiplayer.remotePlayers.length);
        if (user) {
          this.multiplayer
            .loadCloudSave()
            .then((cloudSave) => {
              if (cloudSave && this.screen === 'title') {
                this.savedData = cloudSave;
                document.getElementById('btn-continue-save')?.classList.remove('hidden');
                this.ui.showToast('Cloud Odyssey save found! Click Continue Saved Odyssey.', 3200);
              }
            })
            .catch(() => {});
          this.multiplayer.subscribeToRealm(this.world.currentRealm);
          if (this.screen === 'playing' || this.screen === 'battle') {
            this.publishMultiplayerPresence(0, true);
          }
        } else {
          this.world.syncRemotePlayers([]);
          this.ui.updateRemoteLabels([]);
        }
      },
      (players: RemotePlayerState[]) => {
        this.world.syncRemotePlayers(players);
        this.ui.setCloudAuthStatus(this.multiplayer.user, players.length);
      }
    );

    this.ui = new GameUI(this.customization, {
      onCustomizeChange: (custom) => {
        const schoolChanged = custom.school !== this.customization.school;
        this.customization = custom;
        this.world.applyWizardCustomization(custom, undefined, schoolChanged);
        this.playSfx('ui_click');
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
      onBrewPotion: (potionId) => this.brewPotion(potionId),
      onUsePotionExplore: (potionId) => this.usePotionExplore(potionId),
      onUsePotionBattle: (potionId) => this.battle.usePotion(potionId, this.progression),
      onClaimBounty: (bountyId) => this.claimBounty(bountyId),
      onClaimDailyTriadBonus: () => this.claimDailyTriadBonus(),
      onOpenAlchemyStation: () => this.openAlchemyStation(),
      onOpenBountyBoard: () => this.openBountyBoard(),
      onCloudAuthClick: () => this.handleCloudAuthClick(),
      onPlaySfx: (key) => this.playSfx(key),
      onToggleMute: () => {
        this.unlockAudio();
        const muted = this.audio.toggleMute();
        this.ui.setMuteLabel(muted);
      },
      onInteractClick: () => this.triggerInteract(),
      onModalToggle: (open, tab) => {
        if (open && this.screen === 'playing') {
          this.openModalSource = 'grimoire';
          this.ui.openGrimoireModal(this.progression, tab, this.world.activeMountId, this.world.currentRealm);
          setTouchControls(null);
        } else if (!open) {
          this.openModalSource = 'none';
          if (this.screen === 'playing') {
            this.enableExploreTouchControls();
          }
        }
      },
      onChangeSchool: (school) => this.changeActiveSchool(school),
      onInspectRemotePlayer: (uid) => {
        const remote = this.multiplayer.remotePlayers.find((p) => p.uid === uid);
        if (!remote) {
          this.ui.showToast('That wizard has left the realm.');
          return;
        }
        this.playSfx('ui_click');
        setTouchControls(null);
        this.openModalSource = 'grimoire';
        this.ui.openInspectPlayerModal(remote);
      },
    });

    this.bindEvents();
    this.registerWindowHandle();
    this.boot();
  }

  private async boot(): Promise<void> {
    try {
      await Promise.all([
        this.world.loadAssets(),
        this.audio.load({
          bgm_explore: 'assets/audio/bgm_explore.mp3',
          bgm_battle: 'assets/audio/bgm_battle.mp3',
          ui_click: 'assets/audio/ui_click.wav',
          jump: 'assets/audio/jump.wav',
          card_draw: 'assets/audio/card_draw.wav',
          card_play: 'assets/audio/card_play.wav',
          spell_ember: 'assets/audio/spell_ember.wav',
          spell_frost: 'assets/audio/spell_frost.wav',
          spell_tempest: 'assets/audio/spell_tempest.wav',
          spell_verdant: 'assets/audio/spell_verdant.wav',
          shield_ward: 'assets/audio/shield_ward.wav',
          hit_impact: 'assets/audio/hit_impact.wav',
          portal: 'assets/audio/portal.wav',
          shard_pickup: 'assets/audio/shard_pickup.wav',
          level_up: 'assets/audio/level_up.wav',
          quest_complete: 'assets/audio/quest_complete.wav',
        }),
        document.fonts?.ready ?? Promise.resolve(),
      ]);

      const rawSave = await loadState<SaveData | null>(SAVE_KEY, null);
      if (rawSave && rawSave.schemaVersion >= 1 && rawSave.customization && rawSave.progression) {
        this.savedData = rawSave;
      }

      this.world.applyWizardCustomization(this.customization);
      this.ui.setMuteLabel(this.audio.isMuted());
      this.ui.setCloudAuthStatus(this.multiplayer.user, this.multiplayer.remotePlayers.length);
      this.ui.setReady(Boolean(this.savedData));

      registerAutoSave(() => {
        if (this.screen === 'playing' || this.screen === 'battle') {
          return { [SAVE_KEY]: this.buildSaveSnapshot() };
        }
        return undefined;
      }, { intervalMs: 12000 });

      this.timer.reset();
      requestAnimationFrame(this.boundLoop);
    } catch (err) {
      console.error('Boot error:', err);
      const status = document.getElementById('loading-status');
      if (status) status.textContent = 'Failed to load realm assets. Please reload.';
    }
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.world.resize());

    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
      this.paused = true;
      if (this.screen !== 'title') {
        this.ui.showToast('Graphics context interrupted — restoring...', 4000);
      }
    });

    this.canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.world.handleContextRestored();
      this.timer.reset();
      this.paused = document.hidden;
      if (this.screen !== 'title') {
        this.ui.showToast('Graphics restored!', 2200);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.paused = true;
        this.audio.context?.suspend?.().catch(() => {});
      } else {
        if (!this.contextLost) {
          this.paused = false;
          this.timer.reset();
        }
        if (this.audioUnlocked && !this.audio.isMuted()) {
          this.audio.context?.resume?.().catch(() => {});
        }
      }
    });

    window.addEventListener('keydown', (e) => {
      if (document.activeElement?.tagName === 'INPUT') return;
      this.keys.add(e.code);

      if (this.screen === 'playing' && !this.ui.modalOpen) {
        if (e.code === 'Space' && this.world.isGrounded) {
          const boost = this.world.activeMountId ? MOUNT_MAP[this.world.activeMountId].jumpBoost : 0;
          this.world.playerVelY = 7.8 + boost;
          this.world.isGrounded = false;
          this.playSfx('jump');
        } else if (e.code === 'KeyE') {
          this.triggerInteract();
        } else if (e.code === 'KeyM') {
          this.toggleMount();
        } else if (e.code === 'KeyJ') {
          e.preventDefault();
          this.openGrimoire('quests');
        } else if (e.code === 'Tab') {
          e.preventDefault();
          this.openGrimoire('gear');
        }
      } else if (this.ui.modalOpen && (e.code === 'Escape' || e.code === 'Tab')) {
        e.preventDefault();
        this.ui.closeModal();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      this.unlockAudio();
      if (this.screen === 'playing' && !this.ui.modalOpen) {
        this.draggingOrbit = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.draggingOrbit || this.screen !== 'playing') return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.world.camYaw -= dx * 0.0065;
      this.world.camPitch = Math.max(0.14, Math.min(0.82, this.world.camPitch + dy * 0.005));
    });

    window.addEventListener('pointerup', () => {
      this.draggingOrbit = false;
    });
  }

  private unlockAudio(): void {
    if (this.audioUnlocked) return;
    this.audioUnlocked = true;
    this.audio.unlock();
    if (this.screen === 'battle') this.switchBgm('battle');
    else if (this.screen === 'playing') this.switchBgm('explore');
  }

  private switchBgm(mode: 'explore' | 'battle'): void {
    if (!this.audioUnlocked || this.currentBgm === mode) return;
    this.currentBgm = mode;
    this.audio.playBgm(mode === 'battle' ? 'bgm_battle' : 'bgm_explore', { loop: true, fadeMs: 350 });
  }

  private playSfx(key: string): void {
    if (!this.audioUnlocked) return;
    this.audio.playSfx(key);
  }

  private triggerVfxFlash(flashClass: 'astral-flash' | 'ward-flash'): void {
    const el = document.getElementById('vfx-flash');
    if (!el) return;
    el.classList.remove('astral-flash', 'ward-flash');
    void el.offsetWidth;
    el.classList.add(flashClass);
  }

  private enableExploreTouchControls(): void {
    setTouchControls({
      dpad: 'wasd',
      a: { label: 'Jump', key: 'Space' },
      b: { label: 'Act', key: 'KeyE' },
      x: { label: 'Mount', key: 'KeyM' },
      look: (dx, dy) => {
        if (this.screen === 'playing' && !this.ui.modalOpen) {
          this.world.camYaw -= dx * 0.008;
          this.world.camPitch = Math.max(0.14, Math.min(0.82, this.world.camPitch + dy * 0.006));
        }
      },
    });
  }

  private openGrimoire(tab: GrimoireTab): void {
    if (this.screen !== 'playing') return;
    this.playSfx('ui_click');
    this.openModalSource = 'grimoire';
    this.ui.openGrimoireModal(this.progression, tab, this.world.activeMountId, this.world.currentRealm);
    setTouchControls(null);
  }

  private openAlchemyStation(): void {
    if (this.screen !== 'playing') return;
    this.playSfx('ui_click');
    this.openModalSource = 'alchemy';
    this.ui.openAlchemyModal(this.progression);
    setTouchControls(null);
  }

  private openBountyBoard(): void {
    if (this.screen !== 'playing') return;
    ensureCurrentDailyBounties(this.progression);
    this.playSfx('ui_click');
    this.openModalSource = 'bounty';
    this.ui.openBountyBoardModal(this.progression);
    setTouchControls(null);
  }

  private async handleCloudAuthClick(): Promise<void> {
    this.unlockAudio();
    try {
      if (this.multiplayer.user) {
        await this.multiplayer.signOutUser();
        this.ui.setCloudAuthStatus(null, 0);
        this.ui.showToast('Signed out of Cloud & Multiplayer (local save still active).');
      } else {
        const user = await this.multiplayer.signInWithGoogle();
        if (user) {
          this.ui.setCloudAuthStatus(user, this.multiplayer.remotePlayers.length);
          this.ui.showToast(`Welcome, ${user.displayName || 'Spellweaver'}! Cloud saves & live co-op enabled.`);
          if (this.screen === 'playing' || this.screen === 'battle') {
            this.multiplayer.subscribeToRealm(this.world.currentRealm);
            this.saveProgress();
            this.publishMultiplayerPresence(0, true);
          }
        }
      }
    } catch {
      this.ui.showToast('Google sign-in was cancelled or blocked by popup settings.');
    }
  }

  private brewPotion(potionId: PotionId): void {
    const recipe = POTION_MAP[potionId];
    if (!recipe) return;
    if (this.progression.gold < recipe.goldCost) {
      this.ui.showToast('Not enough Gold to brew that potion!');
      return;
    }
    for (const [hid, need] of Object.entries(recipe.ingredients)) {
      const key = hid as keyof typeof this.progression.herbs;
      if ((this.progression.herbs[key] || 0) < (need || 0)) {
        this.ui.showToast(`Missing ${HERB_MAP[key].name}!`);
        return;
      }
    }
    this.progression.gold -= recipe.goldCost;
    for (const [hid, need] of Object.entries(recipe.ingredients)) {
      const key = hid as keyof typeof this.progression.herbs;
      this.progression.herbs[key] = (this.progression.herbs[key] || 0) - (need || 0);
    }
    this.progression.potions[potionId] = (this.progression.potions[potionId] || 0) + 1;
    this.progression.potionsBrewed = (this.progression.potionsBrewed || 0) + 1;
    this.progression.score += 45;

    const doneBounties = advanceDailyBounties(this.progression, 'brew_potion', 'any_potion');
    this.playSfx('quest_complete');
    this.ui.showToast(
      doneBounties.length > 0
        ? `Brewed ${recipe.name}! ★ Bounty Ready: ${doneBounties[0]}!`
        : `Brewed ${recipe.name}!`
    );
    this.refreshExploreHud();
    if (this.openModalSource === 'alchemy') {
      this.ui.openAlchemyModal(this.progression);
    } else if (this.openModalSource === 'grimoire') {
      this.ui.openGrimoireModal(this.progression, 'alchemy', this.world.activeMountId, this.world.currentRealm);
    }
    this.saveProgress();
  }

  private usePotionExplore(potionId: PotionId): void {
    const recipe = POTION_MAP[potionId];
    const qty = this.progression.potions[potionId] || 0;
    if (!recipe || qty <= 0) return;

    this.progression.potions[potionId] = qty - 1;
    const statsBefore = computePlayerStats(this.progression);
    const notes: string[] = [];

    if (recipe.fullHeal) {
      this.progression.hp = statsBefore.maxHp;
      notes.push('Full HP');
    } else if (recipe.healAmount) {
      this.progression.hp = Math.min(statsBefore.maxHp, this.progression.hp + recipe.healAmount);
      notes.push(`+${recipe.healAmount} HP`);
    }
    if (recipe.buff) {
      this.progression.activeBuffs = (this.progression.activeBuffs || []).filter((b) => b.id !== recipe.id && b.battlesRemaining > 0);
      this.progression.activeBuffs.push({
        id: recipe.id,
        label: recipe.buff.label,
        spellPowerPct: recipe.buff.spellPowerPct,
        powerPipPct: recipe.buff.powerPipPct,
        critPct: recipe.buff.critPct,
        defensePct: recipe.buff.defensePct,
        battlesRemaining: recipe.buff.battles,
      });
      notes.push(`${recipe.buff.label} (${recipe.buff.battles} battles)`);
    }

    const updated = computePlayerStats(this.progression);
    this.progression.hp = Math.min(updated.maxHp, this.progression.hp);
    this.playSfx('spell_verdant');
    this.ui.showToast(`Drank ${recipe.name}: ${notes.join(', ')}!`);
    this.refreshExploreHud();
    this.ui.updateLowHealthPulse(this.progression.hp, updated.maxHp, true);
    if (this.openModalSource === 'alchemy') {
      this.ui.openAlchemyModal(this.progression);
    } else if (this.openModalSource === 'grimoire') {
      this.ui.openGrimoireModal(this.progression, 'alchemy', this.world.activeMountId, this.world.currentRealm);
    }
    this.saveProgress();
  }

  private applyXpAndLevelUp(xpGain: number): string[] {
    this.progression.xp += xpGain;
    const unlocked: string[] = [];
    while (this.progression.xp >= this.progression.xpToNext) {
      this.progression.xp -= this.progression.xpToNext;
      this.progression.level += 1;
      this.progression.xpToNext = Math.round(this.progression.xpToNext * 1.45);
      for (const c of SPELL_CARDS) {
        if (!c.unlockSource && c.unlockLevel <= this.progression.level && !this.progression.unlockedCardIds.includes(c.id)) {
          this.progression.unlockedCardIds.push(c.id);
          unlocked.push(c.name);
        }
      }
    }
    return unlocked;
  }

  private claimBounty(bountyId: string): void {
    ensureCurrentDailyBounties(this.progression);
    const bp = this.progression.dailyBountyState.bounties.find((b) => b.bountyId === bountyId);
    const def = DAILY_BOUNTY_MAP[bountyId];
    if (!bp || !def || bp.claimed || bp.count < def.targetCount) return;

    bp.claimed = true;
    this.progression.gold += def.rewardGold;
    this.progression.essence += def.rewardEssence;
    this.progression.score += def.rewardXp * 12;
    if (def.rewardHerbId) {
      this.progression.herbs[def.rewardHerbId] =
        (this.progression.herbs[def.rewardHerbId] || 0) + (def.rewardHerbCount || 1);
    }
    const newSpells = this.applyXpAndLevelUp(def.rewardXp);
    const stats = computePlayerStats(this.progression);
    this.progression.hp = Math.min(stats.maxHp, this.progression.hp + 20);
    this.playSfx(newSpells.length > 0 ? 'level_up' : 'quest_complete');
    this.ui.showToast(`Claimed "${def.title}": +${def.rewardEssence} Essence, +${def.rewardGold}g!`);
    this.refreshExploreHud();
    this.ui.openBountyBoardModal(this.progression);
    this.saveProgress();
  }

  private claimDailyTriadBonus(): void {
    ensureCurrentDailyBounties(this.progression);
    const st = this.progression.dailyBountyState;
    if (st.allCompletedBonusClaimed || !st.bounties.every((b) => b.claimed)) return;

    st.allCompletedBonusClaimed = true;
    this.progression.gold += DAILY_TRIAD_BONUS.gold;
    this.progression.essence += DAILY_TRIAD_BONUS.essence;
    this.progression.score += DAILY_TRIAD_BONUS.xp * 15;
    this.applyXpAndLevelUp(DAILY_TRIAD_BONUS.xp);
    const stats = computePlayerStats(this.progression);
    this.progression.hp = stats.maxHp;
    this.playSfx('level_up');
    this.ui.showToast(`★ Daily Triad Bonus Claimed! +${DAILY_TRIAD_BONUS.essence} Essence & +${DAILY_TRIAD_BONUS.gold}g!`);
    this.refreshExploreHud();
    this.ui.openBountyBoardModal(this.progression);
    this.saveProgress();
  }

  private openPetPavilion(): void {
    if (this.screen !== 'playing') return;
    this.playSfx('ui_click');
    this.openModalSource = 'none';
    this.ui.openPetPavilion(this.progression, 'hub');
    setTouchControls(null);
  }

  private buyPetSnack(snackId: PetSnackId): void {
    const def = PET_SNACK_MAP[snackId];
    if (!def || this.progression.gold < def.costGold) return;
    this.progression.gold -= def.costGold;
    this.progression.petSnacks[snackId] = (this.progression.petSnacks[snackId] || 0) + 1;
    this.playSfx('shard_pickup');
    this.ui.showToast(`Purchased ${def.name}!`);
    this.refreshExploreHud();
    this.ui.openPetPavilion(this.progression, 'shop');
    this.saveProgress();
  }

  private feedPetSnack(snackId: PetSnackId, result?: MinigameResult): void {
    const def = PET_SNACK_MAP[snackId];
    const qty = this.progression.petSnacks[snackId] || 0;
    if (!def || qty <= 0) return;

    this.progression.petSnacks[snackId] = qty - 1;
    const mult = result ? result.multiplier : 1.0;
    const xpGain = Math.round(def.xpBonus * mult);
    const bonusFocus = result && (result.rank === 'Gold' || result.rank === 'Silver') ? (result.rank === 'Gold' ? 2 : 1) : 0;

    const stats = this.progression.pet.stats;
    stats.power += def.powerGain + (result?.statFocus === 'power' ? bonusFocus : 0);
    stats.guard += def.guardGain + (result?.statFocus === 'guard' ? bonusFocus : 0);
    stats.crit += def.critGain + (result?.statFocus === 'crit' ? bonusFocus : 0);
    stats.pip += def.pipGain + (result?.statFocus === 'pip' ? bonusFocus : 0);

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

    this.playSfx(petLeveled ? 'level_up' : 'quest_complete');
    this.ui.showToast(
      petLeveled
        ? `★ ${this.progression.pet.name} reached Lv. ${this.progression.pet.level} (+${xpGain} XP & permanent stats)!`
        : `${this.progression.pet.name} loved the ${def.name}! (+${xpGain} Pet XP & stats!)`,
      3400
    );
    this.refreshExploreHud();
    this.saveProgress();
  }

  private refreshExploreHud(): void {
    this.ui.updateExploreHud(
      this.customization,
      this.progression,
      this.world.currentRealm,
      this.world.activeMountId
    );
  }

  private startNewGame(custom: WizardCustomization): void {
    this.unlockAudio();
    this.customization = { ...custom };
    this.progression = createInitialProgression(custom.school);
    const stats = computePlayerStats(this.progression);
    this.progression.hp = stats.maxHp;
    this.scalingBossSpawnTimer = 34;

    deleteState(SAVE_KEY).catch(() => {});
    if (this.multiplayer.isSignedInVerified()) {
      this.multiplayer.deleteCloudSave().catch(() => {});
    }
    this.world.setMountVisual(null, true);
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe);
    this.world.loadRealm('sunlit_courtyard', this.progression.collectedShards);

    this.screen = 'playing';
    this.ui.setScreen('playing');
    this.ui.setScalingBossBanner(null);
    this.refreshExploreHud();
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.enableExploreTouchControls();
    this.switchBgm('explore');
    this.playSfx('portal');
    this.ui.showToast(`Welcome to Aether Academy, ${custom.name}!`);
    this.multiplayer.subscribeToRealm('sunlit_courtyard');
    this.publishMultiplayerPresence(0, true);
    this.saveProgress();
  }

  private continueSavedGame(): void {
    if (!this.savedData) return;
    this.unlockAudio();
    this.customization = { ...DEFAULT_CUSTOMIZATION, ...this.savedData.customization };
    const defaults = createInitialProgression(this.customization.school);
    const savedProg = this.savedData.progression;

    const mergedQuests = { ...defaults.quests, ...(savedProg.quests || {}) };
    const ownedMountIds: MountId[] =
      Array.isArray(savedProg.ownedMountIds) && savedProg.ownedMountIds.length > 0
        ? savedProg.ownedMountIds
        : ['flying_carpet'];
    const selectedMountId: MountId =
      savedProg.selectedMountId && ownedMountIds.includes(savedProg.selectedMountId)
        ? savedProg.selectedMountId
        : ownedMountIds[0];

    const mergedPet = {
      ...defaults.pet,
      ...(savedProg.pet || {}),
      stats: {
        ...defaults.pet.stats,
        ...(savedProg.pet?.stats || {}),
      },
    };
    const mergedSnacks = {
      ...defaults.petSnacks,
      ...(savedProg.petSnacks || {}),
    };

    // Ensure all level-locked cards up to current level are unlocked
    const unlockedSet = new Set<string>(savedProg.unlockedCardIds || defaults.unlockedCardIds);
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
      herbs: { ...defaults.herbs, ...(savedProg.herbs || {}) },
      potions: { ...defaults.potions, ...(savedProg.potions || {}) },
      activeBuffs: Array.isArray(savedProg.activeBuffs) ? savedProg.activeBuffs : [],
      potionsBrewed: savedProg.potionsBrewed || 0,
      dailyBountyState: savedProg.dailyBountyState || defaults.dailyBountyState,
      unlockedCardIds: Array.from(unlockedSet),
      quests: mergedQuests,
      trackedQuestId: savedProg.trackedQuestId ?? defaults.trackedQuestId,
      ownedMountIds,
      selectedMountId,
      scalingBossesDefeated: savedProg.scalingBossesDefeated || 0,
      finalBossDefeated: Boolean(savedProg.finalBossDefeated),
      visitedRealms: Array.isArray(savedProg.visitedRealms) ? savedProg.visitedRealms : ['sunlit_courtyard'],
    };
    ensureCurrentDailyBounties(this.progression);

    const realm: RealmId = REALM_CONFIGS[this.savedData.realm] ? this.savedData.realm : 'sunlit_courtyard';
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

    this.screen = 'playing';
    this.ui.setScreen('playing');
    this.ui.setScalingBossBanner(null);
    this.refreshExploreHud();
    const stats = computePlayerStats(this.progression);
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.enableExploreTouchControls();
    this.switchBgm('explore');
    this.playSfx('portal');
    this.multiplayer.subscribeToRealm(realm);
    this.publishMultiplayerPresence(0, true);
    this.ui.showToast(`Welcome back, ${this.customization.name}!`);
  }

  private toggleMount(): void {
    if (this.screen !== 'playing') return;
    if (this.world.activeMountId) {
      this.dismount(false);
    } else {
      const mountId = this.progression.selectedMountId || 'flying_carpet';
      if (!this.progression.ownedMountIds.includes(mountId)) return;
      this.world.setMountVisual(mountId, false);
      this.playSfx('shield_ward');
      this.ui.showToast(`Summoned ${MOUNT_MAP[mountId].name}!`);
      this.refreshExploreHud();
    }
  }

  private dismount(silent = false): void {
    if (!this.world.activeMountId) return;
    this.world.setMountVisual(null, silent);
    if (!silent) {
      this.playSfx('ui_click');
      this.ui.showToast('Dismounted.');
    }
    this.refreshExploreHud();
  }

  private selectMount(mountId: MountId): void {
    if (!this.progression.ownedMountIds.includes(mountId)) return;
    this.progression.selectedMountId = mountId;
    this.playSfx('ui_click');
    if (this.world.activeMountId && this.world.activeMountId !== mountId) {
      this.world.setMountVisual(mountId, false);
      this.ui.showToast(`Switched mount to ${MOUNT_MAP[mountId].name}!`);
    }
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, 'mounts', this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }

  private unlockMount(mountId: MountId): void {
    const def = MOUNT_MAP[mountId];
    if (!def || this.progression.ownedMountIds.includes(mountId)) return;
    if (def.unlockGold === undefined || def.unlockEssence === undefined) return;
    if (this.progression.gold < def.unlockGold || this.progression.essence < def.unlockEssence) return;

    this.progression.gold -= def.unlockGold;
    this.progression.essence -= def.unlockEssence;
    this.progression.ownedMountIds.push(mountId);
    this.progression.selectedMountId = mountId;
    this.playSfx('level_up');
    this.ui.showToast(`Unlocked ${def.name}! Press M to summon.`);
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, 'mounts', this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }

  private travelToRealm(targetRealm: RealmId): void {
    this.dismount(true);
    if (!this.progression.visitedRealms.includes(targetRealm)) {
      this.progression.visitedRealms.push(targetRealm);
    }
    this.world.loadRealm(targetRealm, this.progression.collectedShards);
    this.ui.setScalingBossBanner(null);
    this.playSfx('portal');
    this.world.spawnSparks(this.world.playerPos.clone().add(new THREE.Vector3(0, 1.2, 0)), 0x4cc9f0, 28);
    this.refreshExploreHud();
    this.ui.showToast(`Arrived at ${REALM_CONFIGS[targetRealm].name}!`);
    this.multiplayer.subscribeToRealm(targetRealm);
    this.publishMultiplayerPresence(0, true);

    // Chance for a Scaling Rival Boss to ambush shortly after realm travel
    this.scalingBossSpawnTimer = 18 + Math.random() * 24;
    this.saveProgress();
  }

  private spawnScalingBossInRealm(): void {
    if (this.screen !== 'playing' || this.world.scalingBoss) return;
    const comp = computeWorldCompletion(this.progression);
    this.world.spawnScalingBoss(comp.scaledBossLevel, comp.tier);
    this.playSfx('portal');
    const msg = `⚡ Rival Magister Vex (Lv.${comp.scaledBossLevel}) appeared! Follow the Crimson Beacon!`;
    this.ui.showToast(msg, 4200);
    this.ui.setScalingBossBanner(`⚡ Scaling Boss Active: Rival Magister Vex (Lv.${comp.scaledBossLevel} · Tier ${comp.tier})`);
  }

  private startBattle(enemyTemplateId: string, enemyInstanceId: string): void {
    if (this.screen === 'battle') return;
    this.dismount(true);
    this.activeBattleEnemyId = enemyInstanceId;
    this.screen = 'battle';
    setTouchControls(null);
    this.ui.closeModal();
    this.ui.setScreen('battle');
    const tpl = ENEMY_TEMPLATES[enemyTemplateId] || ENEMY_TEMPLATES.courtyard_golem;
    this.world.enterBattleStage(enemyTemplateId, tpl.minions || []);
    this.battle.startBattle(this.customization, this.progression, enemyTemplateId, enemyInstanceId);
    this.switchBgm('battle');
    this.syncBattleUI();
  }

  private syncBattleUI(): void {
    const st = this.battle.state;
    if (!st) return;
    this.world.setWardVisual(st.player.wards.length > 0);
    st.enemies.forEach((en, idx) => {
      this.world.setBattleEnemyAlive(idx, en.hp > 0);
    });
    this.ui.updateLowHealthPulse(st.player.hp, st.player.maxHp, true);
    this.ui.updateBattleHud(
      st,
      (cardId) => {
        const card = CARD_MAP[cardId];
        return card ? this.battle.canAffordCard(st.player, card) : false;
      },
      this.progression
    );
  }

  private handleBattleFinished(victory: boolean, summaryLines: string[]): void {
    this.world.setWardVisual(false);
    const defeatedId = victory ? this.activeBattleEnemyId ?? undefined : undefined;
    this.activeBattleEnemyId = null;

    if (!victory) {
      this.world.loadRealm('sunlit_courtyard', this.progression.collectedShards);
    }

    this.world.exitBattleStage(defeatedId);
    this.ui.setScalingBossBanner(
      this.world.scalingBoss
        ? `⚡ Scaling Boss Active: Rival Magister Vex (Lv.${this.world.scalingBoss.level} · Tier ${this.world.scalingBoss.tier})`
        : null
    );
    this.postBattleImmunity = 3.2;
    this.screen = 'playing';
    this.ui.setScreen('playing');
    this.switchBgm('explore');

    const stats = computePlayerStats(this.progression);
    this.refreshExploreHud();
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.publishMultiplayerPresence(0, true);
    this.saveProgress();

    this.ui.openBattleResult(victory, summaryLines, () => {
      this.enableExploreTouchControls();
    });
  }

  private retreatFromBattle(): void {
    this.battle.retreat();
    this.world.exitBattleStage();
    this.postBattleImmunity = 3.5;
    this.activeBattleEnemyId = null;
    this.screen = 'playing';
    this.ui.setScreen('playing');
    this.enableExploreTouchControls();
    this.switchBgm('explore');
    const stats = computePlayerStats(this.progression);
    this.refreshExploreHud();
    this.ui.updateLowHealthPulse(this.progression.hp, stats.maxHp, true);
    this.ui.showToast('Retreated from the duel circle.');
  }

  private equipGear(gearId: string): void {
    const item = GEAR_MAP[gearId];
    if (!item || !this.progression.ownedGearIds.includes(gearId)) return;
    this.progression.equipped[item.slot] = gearId;
    const stats = computePlayerStats(this.progression);
    this.progression.hp = Math.min(stats.maxHp, this.progression.hp + 15);
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe);
    this.playSfx('ui_click');
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, 'gear', this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }

  private craftGear(gearId: string): void {
    const item = GEAR_MAP[gearId];
    if (!item || item.craftGold === undefined || item.craftEssence === undefined) return;
    if (this.progression.gold < item.craftGold || this.progression.essence < item.craftEssence) return;

    this.progression.gold -= item.craftGold;
    this.progression.essence -= item.craftEssence;
    if (!this.progression.ownedGearIds.includes(gearId)) {
      this.progression.ownedGearIds.push(gearId);
    }
    this.progression.equipped[item.slot] = gearId;
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe);
    this.playSfx('level_up');
    this.ui.showToast(`Crafted & equipped ${item.name}!`);
    this.refreshExploreHud();
    this.ui.openGrimoireModal(this.progression, 'gear', this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }

  private changeActiveSchool(school: SchoolId): void {
    if (!SCHOOL_INFO[school]) return;
    this.customization.school = school;
    this.world.applyWizardCustomization(this.customization, this.progression.equipped.robe, true);
    if (this.battle.state) {
      this.battle.state.player.school = school;
      this.syncBattleUI();
    }
    this.playSfx('shield_ward');
    this.ui.showToast(`Attuned to ${SCHOOL_INFO[school].name} School Aura!`);
    this.refreshExploreHud();
    if (this.ui.modalOpen) {
      this.ui.openGrimoireModal(this.progression, 'gear', this.world.activeMountId, this.world.currentRealm);
    }
    this.saveProgress();
  }

  private toggleDeckCard(cardId: string): void {
    if (!this.progression.unlockedCardIds.includes(cardId)) return;
    const deck = this.progression.deckCardIds;
    const count = deck.filter((id) => id === cardId).length;
    if (count === 0 || count === 1) {
      deck.push(cardId);
    } else {
      if (deck.length - count < 8) {
        this.ui.showToast('Deck must have at least 8 spell cards!');
        return;
      }
      this.progression.deckCardIds = deck.filter((id) => id !== cardId);
    }
    this.playSfx('card_draw');
    this.ui.openGrimoireModal(this.progression, 'deck', this.world.activeMountId, this.world.currentRealm);
    this.saveProgress();
  }

  private trackQuest(questId: string): void {
    const qp = this.progression.quests[questId];
    if (!qp || (qp.status !== 'active' && qp.status !== 'completed')) return;
    this.progression.trackedQuestId = questId;
    const q = QUEST_DEFS.find((d) => d.id === questId);
    this.playSfx('ui_click');
    if (q) this.ui.showToast(`Tracking Quest: ${q.title}`);
    this.refreshExploreHud();
    this.saveProgress();
  }

  private acceptQuest(questId: string): void {
    const qp = this.progression.quests[questId];
    if (!qp || qp.status !== 'available') return;
    qp.status = 'active';
    this.progression.trackedQuestId = questId;
    this.playSfx('ui_click');
    this.ui.showToast('Quest Accepted & Tracked!');
    this.refreshExploreHud();
    this.saveProgress();
  }

  private turnInQuest(questId: string): void {
    const q = QUEST_DEFS.find((d) => d.id === questId);
    const qp = this.progression.quests[questId];
    if (!q || !qp || qp.status !== 'completed') return;

    qp.status = 'turned_in';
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
      this.progression.petSnacks[q.rewardSnackId] =
        (this.progression.petSnacks[q.rewardSnackId] || 0) + (q.rewardSnackCount || 1);
    }

    const newlyUnlocked: string[] = [];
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
        return s === 'active' || s === 'completed';
      });
      this.progression.trackedQuestId = nextActive ? nextActive.id : null;
    }

    const stats = computePlayerStats(this.progression);
    this.progression.hp = stats.maxHp;
    this.playSfx(newlyUnlocked.length > 0 ? 'level_up' : 'quest_complete');
    this.ui.showToast(
      newlyUnlocked.length > 0
        ? `Quest Complete! Lv.${this.progression.level} — Unlocked ${newlyUnlocked.length} new spells!`
        : `Quest Completed: ${q.title}!`,
      3600
    );
    this.refreshExploreHud();
    this.saveProgress();
  }

  private triggerInteract(): void {
    if (this.screen !== 'playing' || this.ui.modalOpen || !this.nearestInteract) return;
    const item = this.nearestInteract;
    if (item.type === 'portal') {
      const p = this.world.portals.find((pt) => pt.def.id === item.id);
      if (p) this.travelToRealm(p.def.targetRealm);
    } else if (item.type === 'npc') {
      const npc = this.world.npcs.find((n) => n.def.id === item.id);
      if (npc) {
        this.playSfx('ui_click');
        setTouchControls(null);
        this.ui.openNpcDialogue(npc.def, this.progression);
      }
    } else if (item.type === 'enemy') {
      const en = this.world.enemies.find((e) => e.id === item.id && !e.defeated);
      if (en) this.startBattle(en.templateId, en.id);
    } else if (item.type === 'scaling_boss') {
      if (this.world.scalingBoss) {
        this.startBattle('scaling_rival_boss', this.world.scalingBoss.id);
      }
    } else if (item.type === 'final_boss') {
      this.startBattle('cataclysm_sovereign', 'final_sovereign_boss');
    } else if (item.type === 'shard') {
      this.collectShard(item.id);
    } else if (item.type === 'herb') {
      this.gatherHerb(item.id);
    } else if (item.type === 'alchemy') {
      this.openAlchemyStation();
    } else if (item.type === 'bounty_board') {
      this.openBountyBoard();
    }
  }

  private gatherHerb(herbEntityId: string): void {
    const hb = this.world.herbs.find((h) => h.id === herbEntityId);
    if (!hb || hb.collected) return;
    hb.collected = true;
    hb.respawnTimer = 35;
    hb.root.visible = false;

    const def = HERB_MAP[hb.herbId];
    this.progression.herbs[hb.herbId] = (this.progression.herbs[hb.herbId] || 0) + 1;
    this.progression.score += 35;
    this.playSfx('shard_pickup');
    this.world.spawnSparks(hb.root.position.clone().add(new THREE.Vector3(0, 0.7, 0)), def.hex, 16);

    const doneBounties = advanceDailyBounties(this.progression, 'gather_herb', 'any_herb');
    this.ui.showToast(
      doneBounties.length > 0
        ? `Gathered ${def.name}! ★ Bounty Ready: ${doneBounties[0]}!`
        : `Gathered +1 ${def.name}!`
    );
    this.refreshExploreHud();
    this.saveProgress();
  }

  private collectShard(shardId: string): void {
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
    this.playSfx('shard_pickup');
    this.world.spawnSparks(sh.root.position.clone().add(new THREE.Vector3(0, 0.8, 0)), 0x4cc9f0, 22);

    const q = QUEST_DEFS.find((d) => d.objectiveType === 'collect_shard');
    if (q) {
      const qp = this.progression.quests[q.id];
      if (qp && (qp.status === 'active' || qp.status === 'available')) {
        qp.status = 'active';
        qp.count = Math.min(q.targetCount, qp.count + 1);
        if (qp.count >= q.targetCount) {
          qp.status = 'completed';
          this.ui.showToast(`Collected Astral Shard! Quest "${q.title}" ready to turn in!`);
        } else {
          this.ui.showToast(`Collected Astral Shard (+1 Essence, +8 Gold)! (${qp.count}/${q.targetCount})`);
        }
      }
    } else {
      this.ui.showToast('Collected Astral Shard (+1 Essence, +8 Gold)!');
    }
    const doneShardBounties = advanceDailyBounties(this.progression, 'collect_shard', 'any_shard');
    if (doneShardBounties.length > 0) {
      this.ui.showToast(`★ Daily Bounty Ready: ${doneShardBounties[0]}!`);
    }

    this.refreshExploreHud();
    this.saveProgress();
  }

  private stepSimulation(dt: number): void {
    if (this.postBattleImmunity > 0) {
      this.postBattleImmunity = Math.max(0, this.postBattleImmunity - dt);
    }

    let moveSpeed = 0;

    if (this.screen === 'playing' && !this.ui.modalOpen) {
      // Dynamic Scaling Rival Boss random spawn timer across all 4 realms
      if (!this.world.scalingBoss) {
        this.scalingBossSpawnTimer -= dt;
        if (this.scalingBossSpawnTimer <= 0) {
          this.scalingBossSpawnTimer = 50 + Math.random() * 25;
          this.spawnScalingBossInRealm();
        }
      }

      let ix = 0;
      let iz = 0;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) iz -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) iz += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) ix -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) ix += 1;
      if (this.keys.has('KeyQ')) this.world.camYaw += 1.9 * dt;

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
          this.playSfx('jump');
        }
        if (pad.buttons[2]?.pressed) this.triggerInteract();
      }

      const len = Math.hypot(ix, iz);
      if (len > 0.05) {
        const nx = ix / Math.max(1, len);
        const nz = iz / Math.max(1, len);
        const mountMult = this.world.activeMountId ? MOUNT_MAP[this.world.activeMountId].speedMultiplier : 1.0;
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
        this.world.playerPos.x = (this.world.playerPos.x / rDist) * 33;
        this.world.playerPos.z = (this.world.playerPos.z / rDist) * 33;
      }

      for (const col of this.world.colliders) {
        const dx = this.world.playerPos.x - col.x;
        const dz = this.world.playerPos.z - col.z;
        const d = Math.hypot(dx, dz);
        const minD = col.r + 0.55;
        if (d < minD && d > 1e-4) {
          this.world.playerPos.x = col.x + (dx / d) * minD;
          this.world.playerPos.z = col.z + (dz / d) * minD;
        }
      }

      this.world.playerRoot.position.copy(this.world.playerPos);
      this.world.playerRoot.rotation.y = this.world.playerYaw;

      let best: NearestInteractable | null = null;
      const consider = (cand: NearestInteractable) => {
        if (!best || cand.dist < best.dist) best = cand;
      };

      for (const sh of this.world.shards) {
        if (sh.collected) continue;
        const d = Math.hypot(this.world.playerPos.x - sh.root.position.x, this.world.playerPos.z - sh.root.position.z);
        if (d < 1.8) {
          this.collectShard(sh.id);
        } else if (d < 3.6) {
          consider({ type: 'shard', id: sh.id, label: 'Collect Astral Shard', dist: d });
        }
      }

      for (const hb of this.world.herbs) {
        if (hb.collected) continue;
        const d = Math.hypot(this.world.playerPos.x - hb.root.position.x, this.world.playerPos.z - hb.root.position.z);
        if (d < 1.75) {
          this.gatherHerb(hb.id);
        } else if (d < 3.4) {
          consider({ type: 'herb', id: hb.id, label: `Gather ${HERB_MAP[hb.herbId].name}`, dist: d });
        }
      }

      if (this.world.alchemyStationPos) {
        const d = Math.hypot(
          this.world.playerPos.x - this.world.alchemyStationPos.x,
          this.world.playerPos.z - this.world.alchemyStationPos.z
        );
        if (d < 4.0) {
          consider({ type: 'alchemy', id: 'alchemy_station', label: 'Open Alchemy Crafting Station', dist: d });
        }
      }

      if (this.world.bountyBoardPos) {
        const d = Math.hypot(
          this.world.playerPos.x - this.world.bountyBoardPos.x,
          this.world.playerPos.z - this.world.bountyBoardPos.z
        );
        if (d < 4.0) {
          consider({ type: 'bounty_board', id: 'bounty_board', label: 'Inspect Daily Bounty Board', dist: d });
        }
      }

      for (const p of this.world.portals) {
        const d = Math.hypot(this.world.playerPos.x - p.def.x, this.world.playerPos.z - p.def.z);
        if (d < 3.8) {
          consider({ type: 'portal', id: p.def.id, label: p.def.label, dist: d });
        }
      }

      for (const npc of this.world.npcs) {
        const d = Math.hypot(this.world.playerPos.x - npc.def.x, this.world.playerPos.z - npc.def.z);
        if (d < 3.8) {
          const lbl = npc.def.isPetMaster
            ? 'Enter Pet Training Pavilion'
            : `Speak to ${npc.def.name}`;
          consider({ type: 'npc', id: npc.def.id, label: lbl, dist: d });
        }
      }

      // Check Final 4-Realm Cataclysmic Sovereign Boss Altar in Obsidian Spire
      if (this.world.finalBossAltarPos) {
        const d = Math.hypot(
          this.world.playerPos.x - this.world.finalBossAltarPos.x,
          this.world.playerPos.z - this.world.finalBossAltarPos.z
        );
        if (d < 5.2) {
          consider({
            type: 'final_boss',
            id: 'final_sovereign_boss',
            label: 'Challenge Grand Archmage Zephyros & Minions (Lv. 10 Boss)',
            dist: d,
          });
        }
      }

      // Check Scaling Rival Boss
      if (this.world.scalingBoss) {
        const sb = this.world.scalingBoss;
        const d = Math.hypot(this.world.playerPos.x - sb.root.position.x, this.world.playerPos.z - sb.root.position.z);
        if (d < 2.2 && this.postBattleImmunity <= 0) {
          this.startBattle('scaling_rival_boss', sb.id);
        } else if (d < 5.2) {
          consider({
            type: 'scaling_boss',
            id: sb.id,
            label: `Duel Rival Magister Vex (Lv.${sb.level} Scaling Boss)`,
            dist: d,
          });
        }
      }

      // Roaming enemies: ambush on contact inside aggro ring
      for (const en of this.world.enemies) {
        if (en.defeated) continue;
        const d = Math.hypot(this.world.playerPos.x - en.root.position.x, this.world.playerPos.z - en.root.position.z);
        if (d < 2.05 && this.postBattleImmunity <= 0) {
          this.startBattle(en.templateId, en.id);
          break;
        } else if (d < 4.5) {
          const tpl = ENEMY_TEMPLATES[en.templateId];
          consider({ type: 'enemy', id: en.id, label: `Duel ${tpl?.name || 'Monster'}`, dist: d });
        }
      }

      this.nearestInteract = best;
      this.ui.setInteractPrompt(best ? (best as NearestInteractable).label : null);
    }

    if (this.screen === 'battle') {
      this.battle.update(dt);
    }

    const markerStates = this.markerStates;
    for (const npc of this.world.npcs) {
      let state: 'available' | 'completed' | 'none' = 'none';
      for (const qId of npc.def.questIds) {
        const qp = this.progression.quests[qId];
        if (qp?.status === 'completed') {
          state = 'completed';
          break;
        }
        if (qp?.status === 'available') {
          state = 'available';
        }
      }
      markerStates[npc.def.id] = state;
    }

    const hadScalingBoss = Boolean(this.world.scalingBoss);
    this.world.update(dt, this.screen, moveSpeed, markerStates);
    if (hadScalingBoss && !this.world.scalingBoss && this.screen === 'playing') {
      this.ui.setScalingBossBanner(null);
    }

    if (this.screen === 'playing' || this.screen === 'battle') {
      this.publishMultiplayerPresence(moveSpeed, false);
    }
    if (this.screen === 'playing') {
      this.ui.updateRemoteLabels(this.world.getRemotePlayerLabels());
    }
    this.syncWindowState();
  }

  private publishMultiplayerPresence(moveSpeed: number, force: boolean): void {
    if (!this.multiplayer.isSignedInVerified()) return;
    const st = this.battle.state;
    const inBattle = Boolean(this.screen === 'battle' && st);
    const enemy = st?.enemies[st.selectedTargetIndex] || st?.enemies[0];
    this.multiplayer.publishPresence(
      {
        customization: this.customization,
        level: this.progression.level,
        realm: this.world.currentRealm,
        x: this.world.playerPos.x,
        y: this.world.playerPos.y,
        z: this.world.playerPos.z,
        yaw: this.world.playerYaw,
        moveSpeed,
        mountId: this.world.activeMountId,
        inBattle,
        battleEnemyName: inBattle && enemy ? enemy.name : '',
        battleEnemyTemplateId: inBattle && st ? st.enemyTemplateId : '',
        battleRound: inBattle && st ? st.round : 0,
        battlePlayerHp: inBattle && st ? st.player.hp : this.progression.hp,
        battlePlayerMaxHp: inBattle && st ? st.player.maxHp : computePlayerStats(this.progression).maxHp,
        battleEnemyHp: inBattle && enemy ? enemy.hp : 0,
        battleEnemyMaxHp: inBattle && enemy ? enemy.maxHp : 0,
        lastSpellName: this.lastSpellName,
        lastSpellSchool: this.lastSpellSchool,
        lastSpellSeq: this.lastSpellSeq,
        petName: this.progression.pet?.name || 'Spark',
        petLevel: this.progression.pet?.level || 1,
        battlesWon: this.progression.battlesWon || 0,
        equippedGear: { ...this.progression.equipped },
        deckCardIds: [...this.progression.deckCardIds],
      },
      force
    );
  }

  private loop(time: number): void {
    requestAnimationFrame(this.boundLoop);
    if (this.paused || this.contextLost || this.world.isContextLost()) return;
    this.timer.update(time);
    const dt = Math.min(this.timer.getDelta(), 0.05);
    this.stepSimulation(dt);
    try {
      this.world.render();
    } catch {
      // Transient WebGL error during context loss — wait for webglcontextrestored
    }
  }

  private buildSaveSnapshot(): SaveData {
    return {
      schemaVersion: 2,
      customization: { ...this.customization },
      progression: structuredClone(this.progression),
      realm: this.world.currentRealm,
      playerPos: {
        x: Math.round(this.world.playerPos.x * 100) / 100,
        y: 0,
        z: Math.round(this.world.playerPos.z * 100) / 100,
      },
    };
  }

  private saveProgress(): void {
    const snap = this.buildSaveSnapshot();
    saveState(SAVE_KEY, snap).catch(() => {});
    if (this.multiplayer.isSignedInVerified()) {
      this.multiplayer.saveCloudSave(snap).catch(() => {});
    }
  }

  private syncWindowState(): void {
    if (!window.game) return;
    const stats = computePlayerStats(this.progression);
    let activeQuests = 0;
    const quests = this.progression.quests;
    for (const key in quests) {
      const st = quests[key].status;
      if (st === 'active' || st === 'completed') activeQuests++;
    }
    const totalSnacks =
      (this.progression.petSnacks.star_berry || 0) +
      (this.progression.petSnacks.ember_biscuit || 0) +
      (this.progression.petSnacks.aether_tart || 0);

    const s = window.game.state;
    s.screen = this.screen;
    s.score = this.progression.score;
    s.lives = Math.max(1, this.progression.level);
    s.realm = this.world.currentRealm;
    s.school = this.customization.school;
    s.level = this.progression.level;
    s.hp = this.battle.state ? this.battle.state.player.hp : this.progression.hp;
    s.maxHp = stats.maxHp;
    s.inBattle = this.screen === 'battle';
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

  private registerWindowHandle(): void {
    window.game = {
      state: {
        screen: 'title',
        score: 0,
        lives: 1,
        realm: 'sunlit_courtyard',
        school: this.customization.school,
        level: 1,
        hp: 150,
        maxHp: 150,
        inBattle: false,
        player: { x: 0, y: 0, z: 12 },
        questsActive: 1,
        trackedQuestId: 'q_academy_trial',
        mounted: false,
        mountId: null,
        unlockedCards: 12,
        totalCards: SPELL_CARDS.length,
        petLevel: 1,
        petSnacksTotal: 1,
        scalingBossActive: false,
        finalBossDefeated: false,
      },
      sim: (seconds: number) => {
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
      travelTo: (realm: RealmId) => {
        if (REALM_CONFIGS[realm]) this.travelToRealm(realm);
      },
      setSchool: (school: SchoolId) => {
        if (SCHOOL_INFO[school]) {
          if (this.screen === 'title') {
            this.customization.school = school;
            this.ui.syncSelectedSchool(school);
            this.world.applyWizardCustomization(this.customization, undefined, true);
            this.syncWindowState();
          } else {
            this.changeActiveSchool(school);
          }
        }
      },
      startQuickBattle: () => {
        const firstEnemy = this.world.enemies.find((e) => !e.defeated);
        if (firstEnemy) this.startBattle(firstEnemy.templateId, firstEnemy.id);
        else this.startBattle('courtyard_golem', 'quick_duel');
      },
      toggleMount: () => {
        this.toggleMount();
      },
      openQuestLog: () => {
        this.openGrimoire('quests');
      },
      openPetPavilion: () => {
        this.openPetPavilion();
      },
      openDeckBuilder: () => {
        this.openGrimoire('deck');
      },
      spawnScalingBoss: () => {
        this.spawnScalingBossInRealm();
      },
      startFinalBossBattle: () => {
        this.startBattle('cataclysm_sovereign', 'final_sovereign_boss');
      },
    };
  }
}

new SpellweaverGame();
