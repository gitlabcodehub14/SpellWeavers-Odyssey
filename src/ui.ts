import {
  BattleState,
  GearSlot,
  HatStyle,
  MinigameId,
  MountId,
  PetSnackId,
  PlayerProgression,
  RealmId,
  SchoolId,
  WeaponStyle,
  WizardCustomization,
} from './types';
import {
  CARD_MAP,
  computePlayerStats,
  GEAR_ITEMS,
  GEAR_MAP,
  getCardUnlockLabel,
  HAIR_COLORS,
  MOUNT_DEFS,
  MOUNT_MAP,
  PET_SNACK_MAP,
  PET_SNACKS,
  QUEST_DEFS,
  REALM_CONFIGS,
  RealmNpcDef,
  ROBE_PALETTES,
  SCHOOL_INFO,
  SKIN_TONES,
  SPELL_CARDS,
} from './data';
import { MinigameResult, PET_MINIGAMES, PetMinigameRunner } from './petMinigames';

export type GrimoireTab = 'gear' | 'deck' | 'mounts' | 'pet' | 'quests';

export interface UICallbacks {
  onCustomizeChange: (custom: WizardCustomization) => void;
  onStartNewGame: (custom: WizardCustomization) => void;
  onContinueSave: () => void;
  onPlayCard: (handIndex: number) => void;
  onSelectBattleTarget: (enemyIndex: number) => void;
  onPassTurn: () => void;
  onRetreatBattle: () => void;
  onEquipGear: (gearId: string) => void;
  onCraftGear: (gearId: string) => void;
  onToggleDeckCard: (cardId: string) => void;
  onAcceptQuest: (questId: string) => void;
  onTurnInQuest: (questId: string) => void;
  onTrackQuest: (questId: string) => void;
  onToggleMount: () => void;
  onSelectMount: (mountId: MountId) => void;
  onUnlockMount: (mountId: MountId) => void;
  onBuyPetSnack: (snackId: PetSnackId) => void;
  onFeedPetSnack: (snackId: PetSnackId, result?: MinigameResult) => void;
  onOpenPetPavilion: () => void;
  onPlaySfx: (key: string) => void;
  onToggleMute: () => void;
  onInteractClick: () => void;
  onModalToggle: (open: boolean, tab?: GrimoireTab) => void;
  onChangeSchool: (school: SchoolId) => void;
}

const REALM_BADGE_COLORS: Record<RealmId, string> = {
  sunlit_courtyard: '#f4cc6c',
  whispering_wilds: '#4ade80',
  tempest_crags: '#38bdf8',
  obsidian_spire: '#c084fc',
};

export class GameUI {
  private cb: UICallbacks;
  private custom: WizardCustomization;
  private toastTimeout: number | null = null;
  private currentModalTab: GrimoireTab = 'gear';
  private questFilter: 'active' | 'available' | 'completed' | 'all' = 'active';
  private deckSchoolFilter: 'all' | SchoolId = 'all';
  private deckLockFilter: 'all' | 'unlocked' | 'locked' = 'all';
  private activeMinigame: PetMinigameRunner | null = null;
  private lastInteractLabel: string | null = null;
  public modalOpen = false;

  // DOM references
  private loadingGate = document.getElementById('loading-gate')!;
  private titleScreen = document.getElementById('title-screen')!;
  private exploreHud = document.getElementById('explore-hud')!;
  private battleHud = document.getElementById('battle-hud')!;
  private lowHpVignette = document.getElementById('low-health-vignette')!;
  private toastBanner = document.getElementById('toast-banner')!;
  private scalingBossBanner = document.getElementById('scaling-boss-banner')!;
  private interactPrompt = document.getElementById('interact-prompt')!;
  private interactLabel = document.getElementById('interact-label')!;
  private floatingNumbers = document.getElementById('floating-numbers')!;

  private modalBackdrop = document.getElementById('modal-backdrop')!;
  private modalTitle = document.getElementById('modal-title')!;
  private modalTabs = document.getElementById('modal-tabs')!;
  private modalBody = document.getElementById('modal-body')!;

  constructor(initialCustom: WizardCustomization, cb: UICallbacks) {
    this.custom = { ...initialCustom };
    this.cb = cb;
    this.initCreatorUI();
    this.initButtons();
    this.updatePointerCopy();
  }

  private updatePointerCopy(): void {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const hint = document.getElementById('controls-hint');
    if (hint && coarse) {
      hint.textContent = 'Pad Move · Drag Orbit · Tap Mount / Quests · Tap Spell Cards';
    }
  }

  private initButtons(): void {
    document.getElementById('btn-start-new')!.addEventListener('click', () => {
      const nameInput = document.getElementById('wizard-name-input') as HTMLInputElement;
      const cleanName = (nameInput.value || 'AetherNovice').trim().slice(0, 16) || 'AetherNovice';
      this.custom.name = cleanName;
      this.cb.onStartNewGame({ ...this.custom });
    });

    document.getElementById('btn-continue-save')!.addEventListener('click', () => {
      this.cb.onContinueSave();
    });

    document.getElementById('btn-toggle-mount')!.addEventListener('click', () => {
      this.cb.onToggleMount();
    });

    document.getElementById('btn-open-quests')!.addEventListener('click', () => {
      this.currentModalTab = 'quests';
      this.cb.onModalToggle(true, 'quests');
    });

    document.getElementById('hud-quest-tracker')!.addEventListener('click', () => {
      this.currentModalTab = 'quests';
      this.cb.onModalToggle(true, 'quests');
    });

    document.getElementById('btn-open-grimoire')!.addEventListener('click', () => {
      this.currentModalTab = 'gear';
      this.cb.onModalToggle(true, 'gear');
    });

    document.getElementById('btn-open-deck')!.addEventListener('click', () => {
      this.currentModalTab = 'deck';
      this.cb.onModalToggle(true, 'deck');
    });

    document.getElementById('btn-toggle-mute')!.addEventListener('click', () => this.cb.onToggleMute());
    document.getElementById('btn-battle-mute')!.addEventListener('click', () => this.cb.onToggleMute());
    document.getElementById('btn-battle-pass')!.addEventListener('click', () => this.cb.onPassTurn());
    document.getElementById('btn-battle-flee')!.addEventListener('click', () => this.cb.onRetreatBattle());
    this.interactPrompt.addEventListener('click', () => this.cb.onInteractClick());
    document.getElementById('btn-modal-close')!.addEventListener('click', () => this.closeModal());
  }

  private initCreatorUI(): void {
    const nameInput = document.getElementById('wizard-name-input') as HTMLInputElement;
    nameInput.value = this.custom.name;
    nameInput.addEventListener('input', () => {
      this.custom.name = nameInput.value.trim() || 'AetherNovice';
    });

    const schoolWrap = document.getElementById('school-options')!;
    const schools: SchoolId[] = ['ember', 'frost', 'tempest', 'verdant', 'astral'];
    const renderSchools = () => {
      schoolWrap.innerHTML = '';
      for (const s of schools) {
        const info = SCHOOL_INFO[s];
        const btn = document.createElement('button');
        btn.className = `chip-btn ${this.custom.school === s ? 'selected' : ''}`;
        btn.style.borderColor = this.custom.school === s ? info.color : '';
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

    const robeWrap = document.getElementById('robe-options')!;
    const renderRobes = () => {
      robeWrap.innerHTML = '';
      for (const p of ROBE_PALETTES) {
        const el = document.createElement('button');
        el.className = `swatch ${this.custom.robeColor === p.color ? 'selected' : ''}`;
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

    const hatWrap = document.getElementById('hat-options')!;
    const hats: Array<{ id: HatStyle; label: string }> = [
      { id: 'pointed', label: 'Pointed Hat' },
      { id: 'hood', label: 'Mystic Hood' },
      { id: 'crown', label: 'Astral Crown' },
    ];
    const renderHats = () => {
      hatWrap.innerHTML = '';
      for (const h of hats) {
        const btn = document.createElement('button');
        btn.className = `chip-btn ${this.custom.hatStyle === h.id ? 'selected' : ''}`;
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

    const weaponWrap = document.getElementById('weapon-options')!;
    const weapons: Array<{ id: WeaponStyle; label: string }> = [
      { id: 'staff', label: 'Staff' },
      { id: 'tome', label: 'Tome' },
      { id: 'twin', label: 'Staff & Tome' },
    ];
    const renderWeapons = () => {
      weaponWrap.innerHTML = '';
      for (const w of weapons) {
        const btn = document.createElement('button');
        btn.className = `chip-btn ${this.custom.weaponStyle === w.id ? 'selected' : ''}`;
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

    const skinWrap = document.getElementById('skin-options')!;
    const renderSkins = () => {
      skinWrap.innerHTML = '';
      for (const c of SKIN_TONES) {
        const el = document.createElement('button');
        el.className = `swatch ${this.custom.skinColor === c ? 'selected' : ''}`;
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

    const hairWrap = document.getElementById('hair-options')!;
    const renderHair = () => {
      hairWrap.innerHTML = '';
      for (const c of HAIR_COLORS) {
        const el = document.createElement('button');
        el.className = `swatch ${this.custom.hairColor === c ? 'selected' : ''}`;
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

  public syncSelectedSchool(school: SchoolId): void {
    this.custom.school = school;
    const schoolWrap = document.getElementById('school-options');
    if (schoolWrap) {
      const buttons = schoolWrap.querySelectorAll('button');
      const schools: SchoolId[] = ['ember', 'frost', 'tempest', 'verdant', 'astral'];
      buttons.forEach((btn, idx) => {
        const s = schools[idx];
        const selected = s === school;
        btn.classList.toggle('selected', selected);
        btn.style.borderColor = selected ? SCHOOL_INFO[s].color : '';
      });
    }
  }

  public setReady(hasSave: boolean): void {
    this.loadingGate.setAttribute('data-gate', 'ready');
    this.loadingGate.classList.add('hidden');
    this.titleScreen.classList.remove('hidden');
    document.getElementById('btn-continue-save')!.classList.toggle('hidden', !hasSave);
  }

  public setScreen(screen: 'title' | 'playing' | 'battle' | 'gameover'): void {
    this.titleScreen.classList.toggle('hidden', screen !== 'title');
    this.exploreHud.classList.toggle('hidden', screen !== 'playing');
    this.battleHud.classList.toggle('hidden', screen !== 'battle');
    if (screen !== 'playing') {
      this.lastInteractLabel = null;
      this.interactPrompt.classList.add('hidden');
      this.toastBanner.classList.remove('show');
      this.toastBanner.textContent = '';
      if (this.toastTimeout !== null) {
        window.clearTimeout(this.toastTimeout);
        this.toastTimeout = null;
      }
      this.scalingBossBanner.classList.add('hidden');
    }
  }

  public setMuteLabel(muted: boolean): void {
    const txt = muted ? 'Audio: Off' : 'Audio: On';
    document.getElementById('btn-toggle-mute')!.textContent = txt;
    document.getElementById('btn-battle-mute')!.textContent = txt;
  }

  public updateLowHealthPulse(hp: number, maxHp: number, active: boolean): void {
    const low = active && maxHp > 0 && hp / maxHp <= 0.3;
    this.lowHpVignette.classList.toggle('active', low);
  }

  public showToast(msg: string, durationMs = 2800): void {
    this.toastBanner.textContent = msg;
    this.toastBanner.classList.add('show');
    if (this.toastTimeout !== null) window.clearTimeout(this.toastTimeout);
    this.toastTimeout = window.setTimeout(() => {
      this.toastBanner.classList.remove('show');
    }, durationMs);
  }

  public setScalingBossBanner(text: string | null): void {
    if (!text) {
      this.scalingBossBanner.classList.add('hidden');
    } else {
      this.scalingBossBanner.textContent = text;
      this.scalingBossBanner.classList.remove('hidden');
    }
  }

  public setInteractPrompt(label: string | null): void {
    if (label === this.lastInteractLabel) return;
    this.lastInteractLabel = label;
    if (!label) {
      this.interactPrompt.classList.add('hidden');
    } else {
      this.interactLabel.textContent = label;
      this.interactPrompt.classList.remove('hidden');
    }
  }

  public spawnFloatingNumber(x: number, y: number, text: string, color: string): void {
    while (this.floatingNumbers.children.length >= 16) {
      this.floatingNumbers.firstElementChild?.remove();
    }
    const el = document.createElement('div');
    el.className = 'float-num';
    el.textContent = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.color = color;
    this.floatingNumbers.appendChild(el);
    window.setTimeout(() => el.remove(), 1150);
  }

  public updateExploreHud(
    custom: WizardCustomization,
    prog: PlayerProgression,
    realmId: RealmId,
    activeMountId: MountId | null
  ): void {
    this.custom.school = custom.school;
    const stats = computePlayerStats(prog);
    const realm = REALM_CONFIGS[realmId];

    document.getElementById('hud-name')!.textContent = custom.name;
    document.getElementById('hud-level')!.textContent = `Lv. ${prog.level}`;
    document.getElementById('hud-hp-text')!.textContent = `${prog.hp} / ${stats.maxHp}`;
    (document.getElementById('hud-hp-bar') as HTMLElement).style.width = `${Math.max(0, Math.min(100, (prog.hp / stats.maxHp) * 100))}%`;

    document.getElementById('hud-xp-text')!.textContent = `${prog.xp} / ${prog.xpToNext}`;
    (document.getElementById('hud-xp-bar') as HTMLElement).style.width = `${Math.max(0, Math.min(100, (prog.xp / prog.xpToNext) * 100))}%`;

    document.getElementById('hud-gold')!.textContent = `Gold: ${prog.gold}`;
    document.getElementById('hud-essence')!.textContent = `Essence: ${prog.essence}`;
    document.getElementById('hud-pet')!.textContent = `${prog.pet.name} Lv.${prog.pet.level}`;

    document.getElementById('hud-realm-name')!.textContent = realm.name;
    document.getElementById('hud-realm-sub')!.textContent = realm.subtitle;

    const mountBtn = document.getElementById('btn-toggle-mount')!;
    if (activeMountId) {
      mountBtn.textContent = 'Dismount [M]';
      mountBtn.classList.add('btn-mount-active');
    } else {
      mountBtn.textContent = 'Mount [M]';
      mountBtn.classList.remove('btn-mount-active');
    }

    const qList = document.getElementById('hud-quest-list')!;
    const activeQuests = QUEST_DEFS.filter((q) => {
      const st = prog.quests[q.id]?.status;
      return st === 'active' || st === 'completed';
    });

    if (activeQuests.length === 0) {
      const avail = QUEST_DEFS.find((q) => prog.quests[q.id]?.status === 'available');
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

    const tracked =
      activeQuests.find((q) => q.id === prog.trackedQuestId) ||
      activeQuests.find((q) => q.realm === realmId) ||
      activeQuests[0];

    const qp = prog.quests[tracked.id];
    const done = qp.status === 'completed';
    const pct = Math.min(100, Math.round((qp.count / tracked.targetCount) * 100));
    const qRealmName = REALM_CONFIGS[tracked.realm].name;
    const realmHint = done
      ? `Return to ${tracked.giverName} (${qRealmName})`
      : tracked.realm !== realmId
        ? `Travel to ${qRealmName}`
        : `In ${qRealmName}`;
    const othersCount = activeQuests.length - 1;

    qList.innerHTML = `
      <div class="quest-item">
        <div class="quest-title">${done ? '✓ ' : '★ '}${tracked.title}</div>
        <div class="quest-realm-hint">${realmHint}</div>
        <div class="bar-track" style="height:7px; margin:2px 0;">
          <div class="bar-fill ${done ? 'pet-fill' : 'xp-fill'}" style="width:${pct}%"></div>
        </div>
        <div class="quest-prog">${done ? 'Ready to Turn In!' : `Objective: ${qp.count} / ${tracked.targetCount}`}${othersCount > 0 ? ` · +${othersCount} more` : ''}</div>
      </div>
    `;
  }

  public updateBattleHud(
    battle: BattleState,
    canAfford: (cardId: string) => boolean
  ): void {
    // Player panel
    document.getElementById('bat-player-name')!.textContent = battle.player.name;
    const pSchool = SCHOOL_INFO[battle.player.school];
    const pSchoolEl = document.getElementById('bat-player-school')!;
    pSchoolEl.textContent = pSchool.name;
    pSchoolEl.style.color = pSchool.color;

    document.getElementById('bat-player-hp-text')!.textContent = `${battle.player.hp} / ${battle.player.maxHp}`;
    (document.getElementById('bat-player-hp-bar') as HTMLElement).style.width = `${Math.max(0, (battle.player.hp / battle.player.maxHp) * 100)}%`;
    this.renderPips(document.getElementById('bat-player-pips')!, battle.player.pips);
    this.renderTags(document.getElementById('bat-player-tags')!, battle.player.blades, battle.player.wards, battle.player.traps);

    // Multi-Enemy Panels
    const enemiesWrap = document.getElementById('bat-enemies-wrap')!;
    enemiesWrap.innerHTML = '';
    battle.enemies.forEach((enemy, idx) => {
      const eSchool = SCHOOL_INFO[enemy.school];
      const alive = enemy.hp > 0;
      const isTargeted = battle.selectedTargetIndex === idx && alive;
      const box = document.createElement('div');
      box.className = `grimoire-panel combatant-box ${battle.enemies.length > 1 ? 'enemy-targetable' : ''} ${isTargeted ? 'targeted' : ''} ${!alive ? 'defeated' : ''}`;
      if (alive && battle.enemies.length > 1) {
        box.title = 'Click to target this foe';
        box.onclick = () => this.cb.onSelectBattleTarget(idx);
      }

      const hpPct = Math.max(0, (enemy.hp / enemy.maxHp) * 100);
      box.innerHTML = `
        <div class="status-header">
          <span class="wizard-name" style="font-size:${battle.enemies.length > 1 ? '15px' : '18px'}">${enemy.name}</span>
          <span class="level-pill" style="color:${eSchool.color}">${eSchool.name}</span>
        </div>
        ${battle.enemies.length > 1 ? `<div style="display:flex; justify-content:space-between; align-items:center;">
          <span style="font-size:11px; color:var(--text-muted);">${enemy.isMinion ? 'Minion' : 'Boss'}</span>
          ${isTargeted ? '<span class="target-badge">Target</span>' : !alive ? '<span class="target-badge" style="border-color:#94a3b8;color:#94a3b8;">Defeated</span>' : '<span style="font-size:11px;color:var(--text-muted);">Tap to target</span>'}
        </div>` : ''}
        <div class="bar-wrap">
          <div class="bar-label"><span>HP</span><span>${enemy.hp} / ${enemy.maxHp}</span></div>
          <div class="bar-track"><div class="bar-fill hp-fill" style="width:${hpPct}%"></div></div>
        </div>
        <div class="pip-row" data-pips></div>
        <div class="status-tags" data-tags></div>
      `;
      this.renderPips(box.querySelector('[data-pips]') as HTMLElement, enemy.pips);
      this.renderTags(box.querySelector('[data-tags]') as HTMLElement, enemy.blades, enemy.wards, enemy.traps);
      enemiesWrap.appendChild(box);
    });

    // Log
    document.getElementById('bat-log')!.textContent = battle.log;

    // Pass button
    const passBtn = document.getElementById('btn-battle-pass') as HTMLButtonElement;
    passBtn.disabled = battle.turn !== 'player';

    // Hand cards
    const handEl = document.getElementById('bat-card-hand')!;
    handEl.innerHTML = '';
    battle.hand.forEach((cardId, idx) => {
      const card = CARD_MAP[cardId];
      if (!card) return;
      const affordable = battle.turn === 'player' && canAfford(cardId);
      const sInfo = SCHOOL_INFO[card.school];

      const btn = document.createElement('button');
      btn.className = `spell-card ${affordable ? '' : 'disabled'}`;
      btn.style.borderColor = affordable ? sInfo.color : 'rgba(255,255,255,0.22)';
      btn.disabled = !affordable;
      btn.innerHTML = `
        <div class="card-top">
          <span class="card-cost">${card.pipCost}</span>
          <span class="card-school" style="color:${sInfo.color}">${sInfo.name}</span>
        </div>
        <div class="card-title">${card.name} ${card.aoe ? '<span class="aoe-badge">ALL</span>' : ''}</div>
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

  private renderPips(container: HTMLElement, pips: Array<{ power: boolean }>): void {
    container.innerHTML = '';
    for (let i = 0; i < 7; i++) {
      const orb = document.createElement('span');
      if (i < pips.length) {
        orb.className = `pip-orb ${pips[i].power ? 'power' : ''}`;
        orb.title = pips[i].power ? 'Power Pip (2x for matching school)' : 'Arcane Pip';
      } else {
        orb.className = 'pip-orb empty';
      }
      container.appendChild(orb);
    }
  }

  private renderTags(container: HTMLElement, blades: number[], wards: number[], traps: number[]): void {
    container.innerHTML = '';
    blades.forEach((b) => {
      const s = document.createElement('span');
      s.className = 'status-tag blade';
      s.textContent = `+${b}% Blade`;
      container.appendChild(s);
    });
    wards.forEach((w) => {
      const s = document.createElement('span');
      s.className = 'status-tag';
      s.textContent = `-${w}% Ward`;
      container.appendChild(s);
    });
    traps.forEach((t) => {
      const s = document.createElement('span');
      s.className = 'status-tag trap';
      s.textContent = `+${t}% Trap`;
      container.appendChild(s);
    });
  }

  public openGrimoireModal(
    prog: PlayerProgression,
    tab?: GrimoireTab,
    activeMountId: MountId | null = null,
    currentRealm: RealmId = 'sunlit_courtyard'
  ): void {
    this.stopActiveMinigame();
    if (tab) this.currentModalTab = tab;
    this.modalOpen = true;
    this.modalTitle.textContent =
      this.currentModalTab === 'quests'
        ? 'Wizard Quest Log'
        : this.currentModalTab === 'mounts'
          ? 'Magical Mounts'
          : this.currentModalTab === 'deck'
            ? 'Spell Grimoire & Deckbuilder'
            : 'Spellweaver Grimoire';
    this.modalBackdrop.classList.remove('hidden');
    this.modalTabs.classList.remove('hidden');

    const activeCount = QUEST_DEFS.filter((q) => {
      const s = prog.quests[q.id]?.status;
      return s === 'active' || s === 'completed';
    }).length;

    const tabs: Array<{ id: GrimoireTab; label: string }> = [
      { id: 'quests', label: `Quest Log (${activeCount})` },
      { id: 'mounts', label: `Mounts (${prog.ownedMountIds.length}/${MOUNT_DEFS.length})` },
      { id: 'gear', label: 'Equipment & Craft' },
      { id: 'deck', label: `Spell Deck (${prog.deckCardIds.length})` },
      { id: 'pet', label: 'Companion Pet' },
    ];
    this.modalTabs.innerHTML = '';
    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.className = `chip-btn ${this.currentModalTab === t.id ? 'selected' : ''}`;
      btn.textContent = t.label;
      btn.onclick = () => this.openGrimoireModal(prog, t.id, activeMountId, currentRealm);
      this.modalTabs.appendChild(btn);
    }

    this.modalBody.innerHTML = '';

    if (this.currentModalTab === 'gear') {
      const stats = computePlayerStats(prog);
      const summary = document.createElement('div');
      summary.className = 'item-card';
      summary.innerHTML = `
        <div class="item-title">Wizard Attributes (Lv. ${prog.level})</div>
        <div class="item-stats">
          Max HP: <strong>${stats.maxHp}</strong> · Spell Power: <strong>+${stats.spellPowerPct}%</strong> · Power Pip: <strong>${stats.powerPipChance}%</strong> · Defense: <strong>${stats.defensePct}%</strong> · Crit: <strong>${stats.critChancePct}%</strong>
        </div>
        <div class="item-stats">Gold: <strong>${prog.gold}</strong> · Astral Essence: <strong>${prog.essence}</strong></div>
      `;
      this.modalBody.appendChild(summary);

      const schoolCard = document.createElement('div');
      schoolCard.className = 'item-card';
      const curInfo = SCHOOL_INFO[this.custom.school];
      schoolCard.innerHTML = `
        <div class="item-title">Active Elemental School <span style="color:${curInfo.color}; font-size:13px; margin-left:6px;">${curInfo.name} Aura</span></div>
        <div class="item-stats" style="margin-bottom:8px;">${curInfo.motto}</div>
        <div class="chip-row" data-school-attune></div>
      `;
      const attuneRow = schoolCard.querySelector('[data-school-attune]') as HTMLElement;
      const allSchools: SchoolId[] = ['ember', 'frost', 'tempest', 'verdant', 'astral'];
      for (const s of allSchools) {
        const info = SCHOOL_INFO[s];
        const btn = document.createElement('button');
        btn.className = `chip-btn ${this.custom.school === s ? 'selected' : ''}`;
        btn.style.borderColor = this.custom.school === s ? info.color : '';
        btn.textContent = info.name;
        btn.title = info.motto;
        btn.onclick = () => {
          this.custom.school = s;
          this.cb.onChangeSchool(s);
        };
        attuneRow.appendChild(btn);
      }
      this.modalBody.appendChild(schoolCard);

      const grid = document.createElement('div');
      grid.className = 'grid-2';
      for (const item of GEAR_ITEMS) {
        const owned = prog.ownedGearIds.includes(item.id);
        const equipped = prog.equipped[item.slot as GearSlot] === item.id;
        const card = document.createElement('div');
        card.className = `item-card ${equipped ? 'equipped' : ''}`;
        card.innerHTML = `
          <div class="item-title">${item.name}</div>
          <div class="item-stats">${item.rarity} ${item.slot.toUpperCase()}</div>
          <div class="item-stats">+${item.bonusHp} HP · +${item.bonusSpellPower}% Pwr · +${item.bonusPowerPip}% PP · +${item.bonusDefense}% Def</div>
        `;
        const btn = document.createElement('button');
        btn.className = 'btn btn-sm';
        if (equipped) {
          btn.textContent = 'Equipped';
          btn.disabled = true;
        } else if (owned) {
          btn.textContent = 'Equip';
          btn.onclick = () => this.cb.onEquipGear(item.id);
        } else if (item.craftGold !== undefined && item.craftEssence !== undefined) {
          const canCraft = prog.gold >= item.craftGold && prog.essence >= item.craftEssence;
          btn.textContent = `Craft (${item.craftGold}g, ${item.craftEssence} Ess)`;
          btn.disabled = !canCraft;
          btn.onclick = () => this.cb.onCraftGear(item.id);
        } else {
          btn.textContent = 'Locked';
          btn.disabled = true;
        }
        card.appendChild(btn);
        grid.appendChild(card);
      }
      this.modalBody.appendChild(grid);
    } else if (this.currentModalTab === 'deck') {
      this.renderDeckTab(prog, activeMountId, currentRealm);
    } else if (this.currentModalTab === 'mounts') {
      this.renderMountsTab(prog, activeMountId);
    } else if (this.currentModalTab === 'pet') {
      this.renderPetTab(prog, currentRealm);
    } else if (this.currentModalTab === 'quests') {
      this.renderQuestLogTab(prog, activeMountId, currentRealm);
    }
  }

  private renderDeckTab(
    prog: PlayerProgression,
    activeMountId: MountId | null,
    currentRealm: RealmId
  ): void {
    const unlockedCount = prog.unlockedCardIds.length;
    const totalCount = SPELL_CARDS.length;
    const unlockPct = Math.round((unlockedCount / totalCount) * 100);

    const headerCard = document.createElement('div');
    headerCard.className = 'item-card';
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

    // School filter row
    const schoolRow = document.createElement('div');
    schoolRow.className = 'quest-log-filters';
    const schoolChoices: Array<{ id: 'all' | SchoolId; label: string }> = [
      { id: 'all', label: 'All Schools' },
      { id: 'ember', label: 'Ember' },
      { id: 'frost', label: 'Frost' },
      { id: 'tempest', label: 'Tempest' },
      { id: 'verdant', label: 'Verdant' },
      { id: 'astral', label: 'Astral' },
    ];
    for (const sc of schoolChoices) {
      const btn = document.createElement('button');
      btn.className = `chip-btn ${this.deckSchoolFilter === sc.id ? 'selected' : ''}`;
      if (sc.id !== 'all') btn.style.borderColor = this.deckSchoolFilter === sc.id ? SCHOOL_INFO[sc.id].color : '';
      btn.textContent = sc.label;
      btn.onclick = () => {
        this.deckSchoolFilter = sc.id;
        this.openGrimoireModal(prog, 'deck', activeMountId, currentRealm);
      };
      schoolRow.appendChild(btn);
    }
    this.modalBody.appendChild(schoolRow);

    // Lock status filter row
    const lockRow = document.createElement('div');
    lockRow.className = 'quest-log-filters';
    const lockChoices: Array<{ id: 'all' | 'unlocked' | 'locked'; label: string }> = [
      { id: 'all', label: 'All Spells' },
      { id: 'unlocked', label: `Unlocked (${unlockedCount})` },
      { id: 'locked', label: `Locked (${totalCount - unlockedCount})` },
    ];
    for (const lk of lockChoices) {
      const btn = document.createElement('button');
      btn.className = `chip-btn ${this.deckLockFilter === lk.id ? 'selected' : ''}`;
      btn.textContent = lk.label;
      btn.onclick = () => {
        this.deckLockFilter = lk.id;
        this.openGrimoireModal(prog, 'deck', activeMountId, currentRealm);
      };
      lockRow.appendChild(btn);
    }
    this.modalBody.appendChild(lockRow);

    const filteredCards = SPELL_CARDS.filter((c) => {
      if (this.deckSchoolFilter !== 'all' && c.school !== this.deckSchoolFilter) return false;
      const unlocked = prog.unlockedCardIds.includes(c.id);
      if (this.deckLockFilter === 'unlocked' && !unlocked) return false;
      if (this.deckLockFilter === 'locked' && unlocked) return false;
      return true;
    }).sort((a, b) => {
      const aUnl = prog.unlockedCardIds.includes(a.id) ? 0 : 1;
      const bUnl = prog.unlockedCardIds.includes(b.id) ? 0 : 1;
      if (aUnl !== bUnl) return aUnl - bUnl;
      return a.unlockLevel - b.unlockLevel || a.pipCost - b.pipCost;
    });

    const grid = document.createElement('div');
    grid.className = 'grid-2';
    for (const c of filteredCards) {
      const unlocked = prog.unlockedCardIds.includes(c.id);
      const count = prog.deckCardIds.filter((id) => id === c.id).length;
      const sInfo = SCHOOL_INFO[c.school];
      const isBossCard = c.unlockSource === 'scaling_boss' || c.unlockSource === 'final_boss';

      const card = document.createElement('div');
      card.className = `item-card ${!unlocked ? 'locked-card' : count > 0 ? 'equipped' : ''}`;
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title" style="color:${sInfo.color}">${c.name} (${c.pipCost} Pip)</div>
          ${c.aoe ? '<span class="aoe-badge">ALL FOES</span>' : ''}
        </div>
        <div class="item-stats">${sInfo.name} · ${c.type.toUpperCase()} · ${c.accuracy}% Acc${c.unlockLevel < 90 ? ` · Lv.${c.unlockLevel}` : ' · Boss Relic'}</div>
        <div class="item-stats">${c.description}</div>
      `;

      if (!unlocked) {
        const lockEl = document.createElement('div');
        lockEl.innerHTML = `<span class="lock-pill ${isBossCard ? 'boss' : ''}">🔒 ${getCardUnlockLabel(c)}</span>`;
        card.appendChild(lockEl);
      } else {
        const btn = document.createElement('button');
        btn.className = 'btn btn-sm';
        btn.textContent = count === 0 ? 'Add to Deck (0)' : count === 1 ? 'In Deck: 1 (Add 2nd)' : 'In Deck: 2 (Remove)';
        btn.onclick = () => this.cb.onToggleDeckCard(c.id);
        card.appendChild(btn);
      }
      grid.appendChild(card);
    }
    this.modalBody.appendChild(grid);
  }

  private renderMountsTab(prog: PlayerProgression, activeMountId: MountId | null): void {
    const intro = document.createElement('div');
    intro.className = 'item-card';
    intro.innerHTML = `
      <div class="item-title">Summonable Magical Mounts</div>
      <div class="item-stats">Press <strong>M</strong> or click <strong>Mount</strong> on the HUD to summon your selected mount across any open realm. You will automatically dismount when entering duels or stepping through Astral Spire portals.</div>
      <div class="item-stats">Gold: <strong>${prog.gold}</strong> · Astral Essence: <strong>${prog.essence}</strong></div>
    `;
    this.modalBody.appendChild(intro);

    const grid = document.createElement('div');
    grid.className = 'grid-2';
    for (const m of MOUNT_DEFS) {
      const owned = prog.ownedMountIds.includes(m.id);
      const selected = prog.selectedMountId === m.id;
      const riding = activeMountId === m.id;
      const speedPct = Math.round((m.speedMultiplier - 1) * 100);

      const card = document.createElement('div');
      card.className = `item-card ${selected ? 'equipped' : ''}`;
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title">${m.name}</div>
          <span class="status-pill ${riding ? 'ready' : ''}">${riding ? 'RIDING' : selected ? 'SELECTED' : owned ? 'OWNED' : 'LOCKED'}</span>
        </div>
        <div class="item-stats" style="color:var(--gold); font-weight:700;">${m.category} · +${speedPct}% Move Speed</div>
        <div class="item-stats">${m.description}</div>
      `;

      const actionRow = document.createElement('div');
      actionRow.style.display = 'flex';
      actionRow.style.gap = '6px';
      actionRow.style.marginTop = '4px';

      if (owned) {
        if (!selected) {
          const selBtn = document.createElement('button');
          selBtn.className = 'btn btn-sm';
          selBtn.textContent = 'Select';
          selBtn.onclick = () => this.cb.onSelectMount(m.id);
          actionRow.appendChild(selBtn);
        }
        const rideBtn = document.createElement('button');
        rideBtn.className = `btn btn-sm ${riding ? '' : 'btn-primary'}`;
        rideBtn.textContent = riding ? 'Dismount' : 'Summon & Ride';
        rideBtn.onclick = () => {
          if (!selected) this.cb.onSelectMount(m.id);
          this.cb.onToggleMount();
          this.closeModal();
        };
        actionRow.appendChild(rideBtn);
      } else if (m.unlockGold !== undefined && m.unlockEssence !== undefined) {
        const canUnlock = prog.gold >= m.unlockGold && prog.essence >= m.unlockEssence;
        const unlockBtn = document.createElement('button');
        unlockBtn.className = 'btn btn-sm btn-primary';
        unlockBtn.disabled = !canUnlock;
        unlockBtn.textContent = `Unlock (${m.unlockGold}g, ${m.unlockEssence} Ess)`;
        unlockBtn.onclick = () => this.cb.onUnlockMount(m.id);
        actionRow.appendChild(unlockBtn);

        if (m.unlockQuestId) {
          const qHint = document.createElement('div');
          qHint.className = 'quest-realm-hint';
          qHint.textContent = 'Or complete "Heart of the Stormlord" in Tempest Crags.';
          card.appendChild(qHint);
        }
      }
      card.appendChild(actionRow);
      grid.appendChild(card);
    }
    this.modalBody.appendChild(grid);
  }

  private renderPetTab(prog: PlayerProgression, currentRealm: RealmId): void {
    const pStats = prog.pet.stats || { power: 0, guard: 0, crit: 0, pip: 0 };
    const totalSnacks =
      (prog.petSnacks?.star_berry || 0) +
      (prog.petSnacks?.ember_biscuit || 0) +
      (prog.petSnacks?.aether_tart || 0);

    const petCard = document.createElement('div');
    petCard.className = 'item-card equipped';
    petCard.innerHTML = `
      <div class="quest-card-header">
        <div class="item-title">${prog.pet.name} — Astral Familiar (Lv. ${prog.pet.level})</div>
        <span class="status-pill ready">Snacks: ${totalSnacks}</span>
      </div>
      <div class="item-stats">Pet XP: ${prog.pet.xp} / ${prog.pet.xpToNext}</div>
      <div class="bar-track" style="margin:4px 0;"><div class="bar-fill pet-fill" style="width:${Math.min(100, (prog.pet.xp / prog.pet.xpToNext) * 100)}%"></div></div>
      <div class="pet-stat-grid">
        <div class="pet-stat-pill"><div class="val">${pStats.power}</div><div class="lbl">Power (+${pStats.power}% Dmg)</div></div>
        <div class="pet-stat-pill"><div class="val">${pStats.guard}</div><div class="lbl">Guard (+${pStats.guard * 4} HP)</div></div>
        <div class="pet-stat-pill"><div class="val">${pStats.crit}</div><div class="lbl">Crit (+${Math.round(pStats.crit * 1.5)}%)</div></div>
        <div class="pet-stat-pill"><div class="val">${pStats.pip}</div><div class="lbl">Pip (+${pStats.pip}% PP)</div></div>
      </div>
      <div class="item-stats">Combined Battle Bonuses: <strong>+${prog.pet.level * 12 + pStats.guard * 4} HP</strong> · <strong>+${prog.pet.level * 3 + pStats.power}% Spell Power</strong> · <strong>+${prog.pet.level * 3 + pStats.pip}% Power Pip</strong> · <strong>+${Math.round(pStats.crit * 1.5)}% Crit</strong></div>
    `;

    const actionBtn = document.createElement('button');
    actionBtn.className = 'btn btn-primary';
    actionBtn.style.marginTop = '8px';
    if (currentRealm === 'sunlit_courtyard') {
      actionBtn.textContent = 'Enter Pet Training Pavilion';
      actionBtn.onclick = () => this.cb.onOpenPetPavilion();
    } else {
      actionBtn.textContent = 'Visit Pet Master Rowan in Sunlit Courtyard to Train';
      actionBtn.disabled = true;
    }
    petCard.appendChild(actionBtn);
    this.modalBody.appendChild(petCard);

    // Snack Pantry summary
    const pantry = document.createElement('div');
    pantry.className = 'grid-2';
    for (const s of PET_SNACKS) {
      const qty = prog.petSnacks?.[s.id] || 0;
      const sc = document.createElement('div');
      sc.className = 'item-card';
      sc.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title" style="color:${s.color}">${s.name}</div>
          <span class="status-pill">Owned: ${qty}</span>
        </div>
        <div class="item-stats">+${s.xpBonus} Base Pet XP · +${s.powerGain} Pwr · +${s.guardGain} Grd · +${s.critGain} Crit · +${s.pipGain} Pip</div>
        <div class="item-stats">${s.description}</div>
      `;
      pantry.appendChild(sc);
    }
    this.modalBody.appendChild(pantry);
  }

  public openPetPavilion(prog: PlayerProgression, view: 'hub' | 'shop' = 'hub'): void {
    this.stopActiveMinigame();
    this.modalOpen = true;
    this.modalTitle.textContent = 'Sanctuary Pet Training Pavilion';
    this.modalBackdrop.classList.remove('hidden');
    this.modalTabs.classList.remove('hidden');

    const totalSnacks =
      (prog.petSnacks?.star_berry || 0) +
      (prog.petSnacks?.ember_biscuit || 0) +
      (prog.petSnacks?.aether_tart || 0);

    this.modalTabs.innerHTML = '';
    const tabDefs: Array<{ id: 'hub' | 'shop'; label: string }> = [
      { id: 'hub', label: `Training Games (${prog.pet.name} Lv.${prog.pet.level})` },
      { id: 'shop', label: `Pet Snack Shop (${prog.gold}g · ${totalSnacks} Owned)` },
    ];
    for (const t of tabDefs) {
      const btn = document.createElement('button');
      btn.className = `chip-btn ${view === t.id ? 'selected' : ''}`;
      btn.textContent = t.label;
      btn.onclick = () => this.openPetPavilion(prog, t.id);
      this.modalTabs.appendChild(btn);
    }

    this.modalBody.innerHTML = '';

    if (view === 'hub') {
      const pStats = prog.pet.stats || { power: 0, guard: 0, crit: 0, pip: 0 };
      const banner = document.createElement('div');
      banner.className = 'item-card equipped';
      banner.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title">${prog.pet.name} — Lv. ${prog.pet.level} (${prog.pet.xp}/${prog.pet.xpToNext} XP)</div>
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

      const grid = document.createElement('div');
      grid.className = 'grid-2';
      for (const mg of PET_MINIGAMES) {
        const card = document.createElement('div');
        card.className = 'item-card';
        card.style.borderColor = mg.accent;
        card.innerHTML = `
          <div class="quest-card-header">
            <div class="item-title" style="color:${mg.accent}">${mg.title}</div>
            <span class="status-pill">${mg.statLabel}</span>
          </div>
          <div class="item-stats">${mg.subtitle}</div>
          <div class="item-stats" style="color:var(--gold);">Controls: ${mg.controlsHint}</div>
        `;
        const playBtn = document.createElement('button');
        playBtn.className = 'btn btn-sm btn-primary';
        playBtn.textContent = `Play ${mg.title}`;
        playBtn.onclick = () => this.launchMinigame(mg.id, prog);
        card.appendChild(playBtn);
        grid.appendChild(card);
      }
      this.modalBody.appendChild(grid);
    } else {
      const shopIntro = document.createElement('div');
      shopIntro.className = 'item-card';
      shopIntro.innerHTML = `
        <div class="item-title">Pet Master Rowan's Snack Pantry</div>
        <div class="item-stats">Spend Gold to stock up on Pet Snacks, or earn them as drops from battles and quests! Current Gold: <strong>${prog.gold}g</strong></div>
      `;
      this.modalBody.appendChild(shopIntro);

      const grid = document.createElement('div');
      grid.className = 'grid-2';
      for (const s of PET_SNACKS) {
        const qty = prog.petSnacks?.[s.id] || 0;
        const canBuy = prog.gold >= s.costGold;
        const card = document.createElement('div');
        card.className = 'item-card';
        card.innerHTML = `
          <div class="quest-card-header">
            <div class="item-title" style="color:${s.color}">${s.name}</div>
            <span class="status-pill">Owned: ${qty}</span>
          </div>
          <div class="item-stats">${s.rarity} Snack · +${s.xpBonus} Base Pet XP</div>
          <div class="item-stats">Stats: +${s.powerGain} Pwr · +${s.guardGain} Grd · +${s.critGain} Crit · +${s.pipGain} Pip</div>
          <div class="item-stats">${s.description}</div>
        `;
        const buyBtn = document.createElement('button');
        buyBtn.className = 'btn btn-sm btn-primary';
        buyBtn.disabled = !canBuy;
        buyBtn.textContent = `Buy for ${s.costGold} Gold`;
        buyBtn.onclick = () => this.cb.onBuyPetSnack(s.id);
        card.appendChild(buyBtn);
        grid.appendChild(card);
      }
      this.modalBody.appendChild(grid);
    }
  }

  private launchMinigame(minigameId: MinigameId, prog: PlayerProgression): void {
    this.stopActiveMinigame();
    const meta = PET_MINIGAMES.find((m) => m.id === minigameId)!;
    this.modalTitle.textContent = `Pet Training: ${meta.title}`;
    this.modalTabs.classList.add('hidden');
    this.modalBody.innerHTML = '';

    const stage = document.createElement('div');
    stage.className = 'minigame-stage';

    const hint = document.createElement('div');
    hint.className = 'item-stats';
    hint.style.textAlign = 'center';
    hint.textContent = `${meta.subtitle} (${meta.controlsHint})`;
    stage.appendChild(hint);

    const canvas = document.createElement('canvas');
    canvas.className = 'minigame-canvas';
    stage.appendChild(canvas);

    const backBtn = document.createElement('button');
    backBtn.className = 'btn btn-sm';
    backBtn.textContent = 'Cancel Training';
    backBtn.onclick = () => this.openPetPavilion(prog, 'hub');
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

  private showMinigameFeedScreen(result: MinigameResult, prog: PlayerProgression): void {
    this.stopActiveMinigame();
    const meta = PET_MINIGAMES.find((m) => m.id === result.minigameId)!;
    this.modalTitle.textContent = `Training Complete — ${result.rank} Rank!`;
    this.modalTabs.classList.add('hidden');
    this.modalBody.innerHTML = '';

    const summary = document.createElement('div');
    summary.className = 'item-card equipped';
    summary.innerHTML = `
      <div class="quest-card-header">
        <div class="item-title">${meta.title} Score: ${result.score}</div>
        <span class="status-pill ready">${result.rank} Rank (${result.multiplier}x Boost)</span>
      </div>
      <div class="item-stats">Feed <strong>${prog.pet.name}</strong> a Pet Snack below to apply your <strong>${result.multiplier}x</strong> training multiplier and gain permanent battle stats!</div>
    `;
    this.modalBody.appendChild(summary);

    const grid = document.createElement('div');
    grid.className = 'grid-2';
    for (const s of PET_SNACKS) {
      const qty = prog.petSnacks?.[s.id] || 0;
      const boostedXp = Math.round(s.xpBonus * result.multiplier);
      const card = document.createElement('div');
      card.className = 'item-card';
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title" style="color:${s.color}">${s.name}</div>
          <span class="status-pill">Owned: ${qty}</span>
        </div>
        <div class="item-stats" style="color:var(--gold); font-weight:700;">+${boostedXp} Pet XP (${result.multiplier}x)</div>
        <div class="item-stats">+${s.powerGain} Pwr · +${s.guardGain} Grd · +${s.critGain} Crit · +${s.pipGain} Pip (+Focus Bonus!)</div>
      `;
      const feedBtn = document.createElement('button');
      feedBtn.className = 'btn btn-sm btn-primary';
      feedBtn.disabled = qty <= 0;
      feedBtn.textContent = qty > 0 ? `Feed ${s.name}` : 'Out of Stock';
      feedBtn.onclick = () => {
        this.cb.onFeedPetSnack(s.id, result);
        this.openPetPavilion(prog, 'hub');
      };
      card.appendChild(feedBtn);
      grid.appendChild(card);
    }
    this.modalBody.appendChild(grid);

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.gap = '8px';
    row.style.justifyContent = 'center';

    const shopBtn = document.createElement('button');
    shopBtn.className = 'btn btn-sm';
    shopBtn.textContent = 'Buy More Snacks';
    shopBtn.onclick = () => this.openPetPavilion(prog, 'shop');
    row.appendChild(shopBtn);

    const skipBtn = document.createElement('button');
    skipBtn.className = 'btn btn-sm';
    skipBtn.textContent = 'Return to Pavilion';
    skipBtn.onclick = () => this.openPetPavilion(prog, 'hub');
    row.appendChild(skipBtn);

    this.modalBody.appendChild(row);
  }

  private renderQuestLogTab(
    prog: PlayerProgression,
    activeMountId: MountId | null,
    currentRealm: RealmId
  ): void {
    const counts = {
      active: QUEST_DEFS.filter((q) => {
        const s = prog.quests[q.id]?.status;
        return s === 'active' || s === 'completed';
      }).length,
      available: QUEST_DEFS.filter((q) => prog.quests[q.id]?.status === 'available').length,
      completed: QUEST_DEFS.filter((q) => prog.quests[q.id]?.status === 'turned_in').length,
      all: QUEST_DEFS.length,
    };

    const filterRow = document.createElement('div');
    filterRow.className = 'quest-log-filters';
    const filters: Array<{ id: 'active' | 'available' | 'completed' | 'all'; label: string }> = [
      { id: 'active', label: `Active (${counts.active})` },
      { id: 'available', label: `Available (${counts.available})` },
      { id: 'completed', label: `Completed (${counts.completed})` },
      { id: 'all', label: `All (${counts.all})` },
    ];
    for (const f of filters) {
      const btn = document.createElement('button');
      btn.className = `chip-btn ${this.questFilter === f.id ? 'selected' : ''}`;
      btn.textContent = f.label;
      btn.onclick = () => {
        this.questFilter = f.id;
        this.openGrimoireModal(prog, 'quests', activeMountId, currentRealm);
      };
      filterRow.appendChild(btn);
    }
    this.modalBody.appendChild(filterRow);

    const filtered = QUEST_DEFS.filter((q) => {
      const s = prog.quests[q.id]?.status || 'available';
      if (this.questFilter === 'active') return s === 'active' || s === 'completed';
      if (this.questFilter === 'available') return s === 'available';
      if (this.questFilter === 'completed') return s === 'turned_in';
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'item-card';
      empty.innerHTML = `<div class="item-stats">No quests in this category yet. Explore the realms and speak to NPCs marked with floating golden crystals!</div>`;
      this.modalBody.appendChild(empty);
      return;
    }

    for (const q of filtered) {
      const qp = prog.quests[q.id] || { questId: q.id, status: 'available', count: 0 };
      const isTracked = prog.trackedQuestId === q.id && (qp.status === 'active' || qp.status === 'completed');
      const isReady = qp.status === 'completed';
      const isTurnedIn = qp.status === 'turned_in';
      const realmCfg = REALM_CONFIGS[q.realm];
      const realmColor = REALM_BADGE_COLORS[q.realm];
      const pct = isTurnedIn ? 100 : Math.min(100, Math.round((qp.count / q.targetCount) * 100));

      const statusText = isTracked
        ? isReady
          ? '★ TRACKED · READY'
          : '★ TRACKED'
        : isReady
          ? 'READY TO TURN IN'
          : isTurnedIn
            ? 'COMPLETED'
            : qp.status === 'active'
              ? 'ACTIVE'
              : 'AVAILABLE';

      const statusClass = isReady ? 'ready' : isTurnedIn ? 'done' : '';

      const rewardChips: string[] = [
        `<span class="reward-chip">+${q.rewardXp} XP</span>`,
        `<span class="reward-chip">+${q.rewardGold} Gold</span>`,
        `<span class="reward-chip">+${q.rewardEssence} Essence</span>`,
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

      const card = document.createElement('div');
      card.className = `item-card ${isTracked || isReady ? 'equipped' : ''}`;
      card.innerHTML = `
        <div class="quest-card-header">
          <div class="item-title">${q.title}</div>
          <div class="quest-badges">
            <span class="realm-pill" style="border-color:${realmColor}; color:${realmColor};">${realmCfg.name}</span>
            <span class="status-pill ${statusClass}">${statusText}</span>
          </div>
        </div>
        <div class="item-stats">Quest Giver: <strong>${q.giverName}</strong> · Realm: <strong>${realmCfg.name}</strong></div>
        <div class="item-stats">${q.description}</div>
        <div class="bar-wrap" style="margin:2px 0;">
          <div class="bar-label">
            <span>${isReady ? `Return to ${q.giverName} in ${realmCfg.name}` : isTurnedIn ? 'Objective Complete' : 'Objective Progress'}</span>
            <span>${isTurnedIn ? q.targetCount : qp.count} / ${q.targetCount}</span>
          </div>
          <div class="bar-track" style="height:8px;">
            <div class="bar-fill ${isReady || isTurnedIn ? 'pet-fill' : 'xp-fill'}" style="width:${pct}%"></div>
          </div>
        </div>
        <div class="reward-row">${rewardChips.join('')}</div>
      `;

      if (qp.status === 'active' || qp.status === 'completed') {
        const trackBtn = document.createElement('button');
        trackBtn.className = `btn btn-sm ${isTracked ? '' : 'btn-primary'}`;
        trackBtn.style.alignSelf = 'flex-start';
        trackBtn.style.marginTop = '4px';
        trackBtn.textContent = isTracked ? 'Tracking on HUD ★' : 'Track Quest';
        trackBtn.disabled = isTracked;
        trackBtn.onclick = () => {
          this.cb.onTrackQuest(q.id);
          this.openGrimoireModal(prog, 'quests', activeMountId, currentRealm);
        };
        card.appendChild(trackBtn);
      }

      this.modalBody.appendChild(card);
    }
  }

  public openNpcDialogue(npc: RealmNpcDef, prog: PlayerProgression): void {
    this.stopActiveMinigame();
    if (npc.isPetMaster) {
      this.openPetPavilion(prog, 'hub');
      return;
    }

    this.modalOpen = true;
    this.modalTitle.textContent = `${npc.name} — ${npc.title}`;
    this.modalBackdrop.classList.remove('hidden');
    this.modalTabs.classList.add('hidden');
    this.modalBody.innerHTML = '';

    const greet = document.createElement('p');
    greet.style.margin = '0 0 8px 0';
    greet.style.fontSize = '16px';
    greet.textContent = `"${npc.greeting}"`;
    this.modalBody.appendChild(greet);

    for (const qId of npc.questIds) {
      const q = QUEST_DEFS.find((d) => d.id === qId);
      const qp = prog.quests[qId];
      if (!q || !qp) continue;

      const card = document.createElement('div');
      card.className = 'item-card';
      const extras: string[] = [];
      if (q.rewardGearId && GEAR_MAP[q.rewardGearId]) extras.push(GEAR_MAP[q.rewardGearId].name);
      if (q.rewardCardId && CARD_MAP[q.rewardCardId]) extras.push(`Spell: ${CARD_MAP[q.rewardCardId].name}`);
      if (q.rewardMountId && MOUNT_MAP[q.rewardMountId]) extras.push(`Mount: ${MOUNT_MAP[q.rewardMountId].name}`);
      if (q.rewardSnackId && PET_SNACK_MAP[q.rewardSnackId]) {
        extras.push(`${q.rewardSnackCount || 1}x ${PET_SNACK_MAP[q.rewardSnackId].name}`);
      }
      const extraText = extras.length > 0 ? ` + ${extras.join(' + ')}` : '';

      card.innerHTML = `
        <div class="item-title">${q.title}</div>
        <div class="item-stats">${q.description}</div>
        <div class="item-stats" style="color:var(--gold)">Rewards: ${q.rewardXp} XP, ${q.rewardGold} Gold, ${q.rewardEssence} Essence${extraText}</div>
      `;

      const btn = document.createElement('button');
      btn.className = 'btn btn-sm';
      if (qp.status === 'available') {
        btn.classList.add('btn-primary');
        btn.textContent = 'Accept Quest';
        btn.onclick = () => {
          this.cb.onAcceptQuest(q.id);
          this.openNpcDialogue(npc, prog);
        };
      } else if (qp.status === 'active') {
        btn.textContent = `In Progress (${qp.count} / ${q.targetCount})`;
        btn.disabled = true;
      } else if (qp.status === 'completed') {
        btn.classList.add('btn-primary');
        btn.textContent = 'Claim Reward!';
        btn.onclick = () => {
          this.cb.onTurnInQuest(q.id);
          this.openNpcDialogue(npc, prog);
        };
      } else {
        btn.textContent = 'Completed';
        btn.disabled = true;
      }
      card.appendChild(btn);
      this.modalBody.appendChild(card);
    }
  }

  public openBattleResult(victory: boolean, lines: string[], onContinue: () => void): void {
    this.stopActiveMinigame();
    this.modalOpen = true;
    this.modalTitle.textContent = victory ? 'Spell Duel Victory!' : 'Returned to Aether Academy';
    this.modalBackdrop.classList.remove('hidden');
    this.modalTabs.classList.add('hidden');
    this.modalBody.innerHTML = '';

    for (const line of lines) {
      const p = document.createElement('div');
      p.className = 'item-card';
      p.textContent = line;
      this.modalBody.appendChild(p);
    }

    const btn = document.createElement('button');
    btn.className = 'btn btn-primary';
    btn.textContent = 'Continue Adventure';
    btn.onclick = () => {
      this.closeModal();
      onContinue();
    };
    this.modalBody.appendChild(btn);
  }

  private stopActiveMinigame(): void {
    if (this.activeMinigame) {
      this.activeMinigame.dispose();
      this.activeMinigame = null;
    }
  }

  public closeModal(): void {
    this.stopActiveMinigame();
    this.modalOpen = false;
    this.modalBackdrop.classList.add('hidden');
    this.cb.onModalToggle(false);
  }
}
