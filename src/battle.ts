import {
  BattleCombatant,
  BattleLogEntry,
  BattleState,
  ModifierToken,
  PlayerProgression,
  PotionId,
  SchoolId,
  SpellCardDef,
  WizardCustomization,
} from './types';
import {
  advanceDailyBounties,
  CARD_MAP,
  computePlayerStats,
  computeWorldCompletion,
  ENEMY_TEMPLATES,
  GEAR_MAP,
  PET_SNACK_MAP,
  POTION_MAP,
  QUEST_DEFS,
  SCHOOL_INFO,
  SPELL_CARDS,
} from './data';

export function buildModifierSignature(
  name: string,
  description: string,
  percent: number,
  pipCost: number
): string {
  return `${name.trim().toLowerCase()}|${description.trim().toLowerCase()}|${percent}|${pipCost}`;
}

export function createModifierToken(
  cardId: string,
  name: string,
  description: string,
  percent: number,
  pipCost: number,
  source: 'spell' | 'emergency' | 'potion' = 'spell'
): ModifierToken {
  return {
    cardId,
    name,
    description,
    percent,
    pipCost,
    source,
    signature: buildModifierSignature(name, description, percent, pipCost),
  };
}

export function consumeUniqueModifiers(list: ModifierToken[]): {
  consumed: ModifierToken[];
  remaining: ModifierToken[];
} {
  const seenCardIds = new Set<string>();
  const seenSignatures = new Set<string>();
  const consumed: ModifierToken[] = [];
  const remaining: ModifierToken[] = [];
  for (const tok of list) {
    const isDuplicate = seenCardIds.has(tok.cardId) || seenSignatures.has(tok.signature);
    if (isDuplicate) {
      remaining.push(tok);
    } else {
      seenCardIds.add(tok.cardId);
      seenSignatures.add(tok.signature);
      consumed.push(tok);
    }
  }
  return { consumed, remaining };
}

export interface SpellVfxMeta {
  highTierAstral?: boolean;
  stackedWards?: number;
  stackedBlades?: number;
}

export interface CardPreviewInfo {
  kind: 'damage' | 'heal' | 'ward' | 'blade' | 'trap' | 'utility';
  primaryText: string;
  secondaryText: string;
  color: string;
  willQueueDuplicate?: boolean;
}

export function computeCardPreview(battle: BattleState, card: SpellCardDef): CardPreviewInfo {
  const caster = battle.player;
  const target = battle.enemies[battle.selectedTargetIndex] || battle.enemies[0] || battle.enemy;
  const { consumed: uniqueBlades } = consumeUniqueModifiers(caster.blades);

  if (card.type === 'attack') {
    let dmg = card.power * (1 + caster.spellPowerPct / 100);
    let modMult = 1;
    for (const b of uniqueBlades) modMult *= 1 + b.percent / 100;
    const { consumed: uniqueTraps } = consumeUniqueModifiers(target.traps);
    for (const t of uniqueTraps) modMult *= 1 + t.percent / 100;
    dmg *= modMult;

    const { consumed: uniqueWards } = consumeUniqueModifiers(target.wards);
    for (const w of uniqueWards) dmg *= 1 - w.percent / 100;

    dmg *= 1 - target.defensePct / 100;
    const normalDmg = Math.max(5, Math.round(dmg));
    const critDmg = Math.max(5, Math.round(dmg * 1.45));

    const extras: string[] = [`Crit ${critDmg}`];
    if (card.bonusHeal) {
      const drainAmt = Math.round(
        card.bonusHeal * (1 + caster.spellPowerPct / 220) * Math.min(4, modMult)
      );
      extras.push(`+${drainAmt} HP`);
    }
    if (card.aoe && battle.enemies.filter((e) => e.hp > 0).length > 1) {
      extras.push('All Foes');
    }
    const modsUsed = uniqueBlades.length + uniqueTraps.length;
    if (modsUsed > 0) extras.push(`${modsUsed}x Boost`);

    return {
      kind: 'damage',
      primaryText: `~${normalDmg} DMG`,
      secondaryText: extras.join(' · '),
      color: '#fca5a5',
    };
  }

  if (card.type === 'heal') {
    let healRaw = card.power * (1 + caster.spellPowerPct / 200);
    for (const b of uniqueBlades) healRaw *= 1 + b.percent / 100;
    const normalHeal = Math.round(healRaw);
    const critHeal = Math.round(healRaw * 1.35);
    const extras = [`Crit +${critHeal}`];
    if (card.bonusWard) extras.push(`-${card.bonusWard}% Ward`);
    if (uniqueBlades.length > 0) extras.push(`${uniqueBlades.length}x Blade`);
    return {
      kind: 'heal',
      primaryText: `+${normalHeal} HP`,
      secondaryText: extras.join(' · '),
      color: '#86efac',
    };
  }

  const candidateSig = buildModifierSignature(card.name, card.description, card.power, card.pipCost);
  const checkDup = (list: ModifierToken[]) =>
    list.some((t) => t.cardId === card.id || t.signature === candidateSig);

  if (card.type === 'blade') {
    const isDup = checkDup(caster.blades);
    return {
      kind: 'blade',
      primaryText: `+${card.power}% Hit`,
      secondaryText: isDup ? 'Queued (Same card)' : uniqueBlades.length > 0 ? `Stacks (${uniqueBlades.length + 1}x)` : 'Next Attack/Heal',
      color: '#fde68a',
      willQueueDuplicate: isDup,
    };
  }

  if (card.type === 'ward') {
    const isDup = checkDup(caster.wards);
    const { consumed: uw } = consumeUniqueModifiers(caster.wards);
    return {
      kind: 'ward',
      primaryText: `-${card.power}% Guard`,
      secondaryText: isDup ? 'Queued (Same ward)' : uw.length > 0 ? `Stacks (${uw.length + 1}x)` : 'Next Enemy Hit',
      color: '#7dd3fc',
      willQueueDuplicate: isDup,
    };
  }

  if (card.type === 'trap') {
    const isDup = checkDup(target.traps);
    const { consumed: ut } = consumeUniqueModifiers(target.traps);
    return {
      kind: 'trap',
      primaryText: `+${card.power}% Trap`,
      secondaryText: isDup ? 'Queued on target' : ut.length > 0 ? `Stacks (${ut.length + 1}x)` : `On ${target.name.split(' ')[0]}`,
      color: '#d8b4fe',
      willQueueDuplicate: isDup,
    };
  }

  // Utility
  const parts: string[] = [];
  if (card.bonusHeal) {
    let hRaw = card.bonusHeal * (1 + caster.spellPowerPct / 200);
    for (const b of uniqueBlades) hRaw *= 1 + b.percent / 100;
    parts.push(`+${Math.round(hRaw)} HP`);
  }
  if (card.bonusWard) parts.push(`-${card.bonusWard}% Ward`);
  if (card.grantPips) parts.push(`+${card.grantPips} Pip${card.grantPips > 1 ? 's' : ''}`);
  if (card.drawCards) parts.push(`+${card.drawCards} Card${card.drawCards > 1 ? 's' : ''}`);

  return {
    kind: 'utility',
    primaryText: parts[0] || 'Arcane Surge',
    secondaryText: parts.slice(1).join(' · ') || 'Utility',
    color: '#f4cc6c',
  };
}

export interface BattleCallbacks {
  onPlaySfx: (key: string) => void;
  onCastVfx: (
    caster: 'player' | 'enemy',
    card: SpellCardDef,
    hitAmount: number,
    missed: boolean,
    targetIndex?: number,
    isCrit?: boolean,
    vfxMeta?: SpellVfxMeta
  ) => void;
  onBossEvent?: (title: string, phase: number, isAstral: boolean, isCheat: boolean) => void;
  onStateChange: () => void;
  onBattleFinished: (victory: boolean, summaryLines: string[]) => void;
  onSpellBroadcast?: (spellName: string, school: SchoolId) => void;
}

export class BattleEngine {
  public state: BattleState | null = null;
  private cb: BattleCallbacks;
  private actionTimer = 0;
  private pendingAction: (() => void) | null = null;
  private enemyTurnQueue: number[] = [];

  constructor(cb: BattleCallbacks) {
    this.cb = cb;
  }

  public startBattle(
    customization: WizardCustomization,
    prog: PlayerProgression,
    enemyTemplateId: string,
    enemyInstanceId: string
  ): BattleState {
    const template = ENEMY_TEMPLATES[enemyTemplateId] || ENEMY_TEMPLATES.courtyard_golem;
    const stats = computePlayerStats(prog);
    const startHp = Math.max(Math.min(prog.hp, stats.maxHp), Math.round(stats.maxHp * 0.45));

    const player: BattleCombatant = {
      id: 'player',
      name: customization.name || 'Spellweaver',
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
      critChancePct: stats.critChancePct,
    };

    const enemies: BattleCombatant[] = [];
    let scalingTier: number | undefined;

    if (template.isScalingBoss) {
      const comp = computeWorldCompletion(prog);
      scalingTier = comp.tier;
      enemies.push({
        id: 'enemy_0',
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
        deckIds: comp.scaledBossDeck,
        bossPhase: 1,
        bossMaxPhase: 3,
        activeCheats: [
          'Blade Tax: Holding 3+ unique blades triggers Vex’s siphon (+20% Blade & -25% Ward).',
          'Arcane Tempo: Every 3rd round grants +1 Pip & places +20% Trap.',
          'Phase Shifts at 66% HP (Tempest Overload) and 33% HP (Astral Singularity).',
        ],
      });
    } else {
      enemies.push({
        id: 'enemy_0',
        templateId: template.id,
        name: template.name,
        school: template.school,
        hp: template.maxHp,
        maxHp: template.maxHp,
        pips: template.isFinalBoss
          ? [this.rollPip(50), this.rollPip(50)]
          : [this.rollPip(25)],
        blades: [],
        wards: [],
        traps: [],
        spellPowerPct: (template.level - 1) * 6,
        powerPipChance: 20 + template.level * 6,
        defensePct: template.isFinalBoss ? 14 : template.isBoss ? 8 : 0,
        critChancePct: template.isFinalBoss ? 14 : template.isBoss ? 8 : 4,
        deckIds: template.deckIds,
        bossPhase: template.isFinalBoss ? 1 : undefined,
        bossMaxPhase: template.isFinalBoss ? 2 : undefined,
        activeCheats: template.isFinalBoss
          ? [
              'Blade Tax: Holding 3+ unique blades grants Malakor -25% Ward & +20% Blade.',
              'Phase Shift at 50% HP: Abyssal Eclipse (+12% Pwr, +15% Crit, -35% Ward).',
            ]
          : undefined,
      });

      // Spawn accompanying minions for multi-enemy boss encounters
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
            deckIds: mTpl.deckIds,
          });
        });
      }
    }

    const deck = [...prog.deckCardIds];
    this.shuffle(deck);

    const introLog = template.isScalingBoss
      ? `Phase 1 (Arcane Duelist): ${enemies[0].name} watches your blades closely! Select a spell card.`
      : enemies.length > 1
        ? `${enemies[0].name} and ${enemies.length - 1} elemental minions surround you! Select a target & cast!`
        : `${enemies[0].name} challenges you! Choose a spell card.`;

    this.state = {
      active: true,
      enemyTemplateId: template.id,
      enemyInstanceId,
      turn: 'player',
      round: 1,
      player,
      enemy: enemies[0],
      enemies,
      selectedTargetIndex: 0,
      emergencyWardUsed: false,
      scalingTier,
      isMultiEnemy: enemies.length > 1,
      triggeredPhases: [],
      drawPile: deck,
      hand: [],
      discardPile: [],
      log: introLog,
      logHistory: [{ round: 1, text: introLog, kind: 'system' }],
    };

    this.drawToHand(5);
    this.pendingAction = null;
    this.enemyTurnQueue = [];
    this.actionTimer = 0;
    this.cb.onPlaySfx('card_draw');
    this.cb.onStateChange();
    return this.state;
  }

  public selectTarget(index: number): void {
    const st = this.state;
    if (!st || !st.active) return;
    if (index < 0 || index >= st.enemies.length) return;
    if (st.enemies[index].hp <= 0) return;
    st.selectedTargetIndex = index;
    st.enemy = st.enemies[index];
    this.cb.onPlaySfx('ui_click');
    this.cb.onStateChange();
  }

  private ensureValidTarget(): void {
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

  public update(dt: number): void {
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

  public getEffectivePipCount(combatant: BattleCombatant, cardSchool: SchoolId): number {
    let total = 0;
    for (const p of combatant.pips) {
      if (p.power && (cardSchool === combatant.school || cardSchool === 'astral')) {
        total += 2;
      } else {
        total += 1;
      }
    }
    return total;
  }

  public canAffordCard(combatant: BattleCombatant, card: SpellCardDef): boolean {
    return this.getEffectivePipCount(combatant, card.school) >= card.pipCost;
  }

  private spendPips(combatant: BattleCombatant, cost: number, cardSchool: SchoolId): void {
    if (cost <= 0) return;
    let remaining = cost;
    const isSchoolMatch = cardSchool === combatant.school || cardSchool === 'astral';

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
      const pip = combatant.pips.pop()!;
      remaining -= pip.power && isSchoolMatch ? 2 : 1;
    }
  }

  public playPlayerCard(handIndex: number, prog: PlayerProgression): boolean {
    const st = this.state;
    if (!st || !st.active || st.turn !== 'player') return false;
    const cardId = st.hand[handIndex];
    const card = CARD_MAP[cardId];
    if (!card || !this.canAffordCard(st.player, card)) return false;

    this.ensureValidTarget();

    st.hand.splice(handIndex, 1);
    st.discardPile.push(cardId);
    this.spendPips(st.player, card.pipCost, card.school);
    st.turn = 'animating';
    this.cb.onPlaySfx('card_play');

    this.resolvePlayerSpell(card, prog);
    return true;
  }

  private pushLog(text: string, kind: BattleLogEntry['kind'] = 'system'): void {
    const st = this.state;
    if (!st) return;
    st.log = text;
    st.logHistory.push({ round: st.round, text, kind });
    if (st.logHistory.length > 40) {
      st.logHistory.shift();
    }
  }

  public passTurn(prog: PlayerProgression): boolean {
    const st = this.state;
    if (!st || !st.active || st.turn !== 'player') return false;

    st.turn = 'animating';
    if (st.player.pips.length < 7) {
      st.player.pips.push(this.rollPip(st.player.powerPipChance));
    }
    this.drawToHand(6);
    this.pushLog('You channel focus, drawing a card and gathering an extra pip.', 'player');
    this.cb.onPlaySfx('card_draw');
    this.cb.onStateChange();

    this.schedule(0.7, () => this.beginEnemyPhase(prog));
    return true;
  }

  public usePotion(potionId: PotionId, prog: PlayerProgression): boolean {
    const st = this.state;
    if (!st || !st.active || st.turn !== 'player') return false;
    const qty = prog.potions[potionId] || 0;
    const recipe = POTION_MAP[potionId];
    if (!recipe || qty <= 0) return false;

    prog.potions[potionId] = qty - 1;
    const parts: string[] = [];

    if (recipe.fullHeal) {
      const gained = st.player.maxHp - st.player.hp;
      st.player.hp = st.player.maxHp;
      parts.push(`Full HP (+${Math.max(0, gained)})`);
    } else if (recipe.healAmount) {
      const prev = st.player.hp;
      st.player.hp = Math.min(st.player.maxHp, st.player.hp + recipe.healAmount);
      parts.push(`+${st.player.hp - prev} HP`);
    }

    if (recipe.battleWardPct) {
      const wName = recipe.battleWardName || `${recipe.name} Ward`;
      st.player.wards.push(
        createModifierToken(
          `potion_ward_${recipe.id}`,
          wName,
          recipe.description,
          recipe.battleWardPct,
          0,
          'potion'
        )
      );
      parts.push(`-${recipe.battleWardPct}% ${wName}`);
    }

    if (recipe.battleGrantPips) {
      for (let i = 0; i < recipe.battleGrantPips && st.player.pips.length < 7; i++) {
        st.player.pips.push(this.rollPip(Math.min(95, st.player.powerPipChance + 25)));
      }
      parts.push(`+${recipe.battleGrantPips} Pips`);
    }

    if (recipe.battleDrawCards) {
      this.drawToHand(Math.min(7, st.hand.length + recipe.battleDrawCards));
      parts.push(`+${recipe.battleDrawCards} Card`);
    }

    if (recipe.buff) {
      prog.activeBuffs = (prog.activeBuffs || []).filter((b) => b.id !== recipe.id && b.battlesRemaining > 0);
      prog.activeBuffs.push({
        id: recipe.id,
        label: recipe.buff.label,
        spellPowerPct: recipe.buff.spellPowerPct,
        powerPipPct: recipe.buff.powerPipPct,
        critPct: recipe.buff.critPct,
        defensePct: recipe.buff.defensePct,
        battlesRemaining: recipe.buff.battles,
      });
      const stats = computePlayerStats(prog);
      st.player.spellPowerPct = stats.spellPowerPct;
      st.player.powerPipChance = stats.powerPipChance;
      st.player.critChancePct = stats.critChancePct;
      st.player.defensePct = stats.defensePct;
      parts.push(`${recipe.buff.label} (${recipe.buff.battles} battles)`);
    }

    prog.hp = st.player.hp;
    this.pushLog(`Drank ${recipe.name}: ${parts.join(', ')}!`, 'player');
    this.cb.onPlaySfx('spell_verdant');
    this.cb.onSpellBroadcast?.(recipe.name, recipe.category === 'mana_buff' ? 'astral' : 'verdant');
    this.cb.onStateChange();
    return true;
  }

  public retreat(): void {
    if (!this.state) return;
    this.state.active = false;
    this.state = null;
    this.pendingAction = null;
    this.enemyTurnQueue = [];
    this.cb.onStateChange();
  }

  private resolvePlayerSpell(card: SpellCardDef, prog: PlayerProgression): void {
    const st = this.state;
    if (!st) return;

    const caster = st.player;
    const roll = Math.random() * 100;
    const missed = roll > card.accuracy;

    const highTierAstral =
      card.school === 'astral' &&
      (card.pipCost >= 3 || card.unlockSource === 'scaling_boss' || card.unlockSource === 'final_boss');

    if (missed) {
      this.pushLog(`${caster.name}'s ${card.name} fizzled!`, 'player');
      this.cb.onCastVfx('player', card, 0, true, st.selectedTargetIndex);
    } else if (card.type === 'attack') {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      // Stack ALL unique blades (different card/name/description/percent/pipCost)
      const { consumed: usedBlades, remaining: remBlades } = consumeUniqueModifiers(caster.blades);
      caster.blades = remBlades;

      const targetIndices = card.aoe
        ? st.enemies.map((e, i) => (e.hp > 0 ? i : -1)).filter((i) => i >= 0)
        : [st.selectedTargetIndex];

      let totalDmg = 0;
      let totalDrainBoostMult = 1;
      const stackSummary: string[] = [];
      if (usedBlades.length > 0) {
        stackSummary.push(`${usedBlades.length} Blade${usedBlades.length > 1 ? 's' : ''}`);
      }
      let totalTrapsUsed = 0;
      let totalWardsUsed = 0;

      for (const idx of targetIndices) {
        const target = st.enemies[idx];
        if (!target || target.hp <= 0) continue;

        let dmg = card.power * (1 + caster.spellPowerPct / 100);
        let modifierMult = 1;
        for (const b of usedBlades) {
          modifierMult *= 1 + b.percent / 100;
        }

        const { consumed: usedTraps, remaining: remTraps } = consumeUniqueModifiers(target.traps);
        target.traps = remTraps;
        totalTrapsUsed += usedTraps.length;
        for (const t of usedTraps) {
          modifierMult *= 1 + t.percent / 100;
        }
        dmg *= modifierMult;
        if (idx === targetIndices[0]) {
          totalDrainBoostMult = modifierMult;
        }

        const { consumed: usedWards, remaining: remWards } = consumeUniqueModifiers(target.wards);
        target.wards = remWards;
        totalWardsUsed += usedWards.length;
        for (const w of usedWards) {
          dmg *= 1 - w.percent / 100;
        }

        dmg *= 1 - target.defensePct / 100;
        if (isCrit) dmg *= 1.45;
        const finalDmg = Math.max(5, Math.round(dmg));
        target.hp = Math.max(0, target.hp - finalDmg);
        totalDmg += finalDmg;
        this.cb.onCastVfx('player', card, finalDmg, false, idx, isCrit, {
          highTierAstral,
          stackedWards: usedWards.length,
          stackedBlades: usedBlades.length,
        });
      }

      if (totalTrapsUsed > 0) {
        stackSummary.push(`${totalTrapsUsed} Trap${totalTrapsUsed > 1 ? 's' : ''}`);
      }
      if (totalWardsUsed > 0) {
        stackSummary.push(`${totalWardsUsed} Ward${totalWardsUsed > 1 ? 's' : ''}`);
      }

      let drainHealText = '';
      if (card.bonusHeal) {
        const h = Math.round(
          card.bonusHeal * (1 + caster.spellPowerPct / 220) * Math.min(4, totalDrainBoostMult)
        );
        caster.hp = Math.min(caster.maxHp, caster.hp + h);
        drainHealText = ` (+${h} HP drained!)`;
      }
      if (card.bonusWard) {
        caster.wards.push(
          createModifierToken(
            `${card.id}_ward`,
            `${card.name} Ward`,
            card.description,
            card.bonusWard,
            card.pipCost,
            'spell'
          )
        );
      }

      this.cb.onPlaySfx(`spell_${card.school === 'astral' ? 'tempest' : card.school}`);
      this.cb.onSpellBroadcast?.(card.name, card.school);
      const critTag = isCrit ? ' CRITICAL!' : '';
      const stackTag = stackSummary.length > 0 ? ` [Stacked: ${stackSummary.join(', ')}]` : '';
      this.pushLog(
        card.aoe
          ? `${caster.name} unleashes ${card.name} hitting ALL foes (${totalDmg} total dmg)!${drainHealText}${critTag}${stackTag}`
          : `${caster.name} casts ${card.name} for ${totalDmg} ${SCHOOL_INFO[card.school].name} damage!${drainHealText}${critTag}${stackTag}`,
        'player'
      );
    } else if (card.type === 'heal') {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      // Stack unique blades into heal spells as well
      const { consumed: usedBlades, remaining: remBlades } = consumeUniqueModifiers(caster.blades);
      caster.blades = remBlades;
      let healRaw = card.power * (1 + caster.spellPowerPct / 200);
      for (const b of usedBlades) {
        healRaw *= 1 + b.percent / 100;
      }
      if (isCrit) healRaw *= 1.35;
      const healAmt = Math.round(healRaw);
      caster.hp = Math.min(caster.maxHp, caster.hp + healAmt);
      if (card.bonusWard) {
        caster.wards.push(
          createModifierToken(
            `${card.id}_ward`,
            `${card.name} Ward`,
            card.description,
            card.bonusWard,
            card.pipCost,
            'spell'
          )
        );
      }
      const stackTag =
        usedBlades.length > 0
          ? ` [Stacked: ${usedBlades.length} Blade${usedBlades.length > 1 ? 's' : ''}]`
          : '';
      this.pushLog(
        `${caster.name} casts ${card.name}, restoring +${healAmt} HP!${isCrit ? ' CRITICAL!' : ''}${stackTag}`,
        'player'
      );
      this.cb.onPlaySfx('spell_verdant');
      this.cb.onSpellBroadcast?.(card.name, card.school);
      this.cb.onCastVfx('player', card, healAmt, false, st.selectedTargetIndex, isCrit);
    } else if (card.type === 'ward') {
      caster.wards.push(
        createModifierToken(card.id, card.name, card.description, card.power, card.pipCost, 'spell')
      );
      if (card.bonusHeal) {
        caster.hp = Math.min(caster.maxHp, caster.hp + card.bonusHeal);
      }
      if (card.drawCards) {
        this.drawToHand(Math.min(7, st.hand.length + card.drawCards));
      }
      this.pushLog(`${caster.name} raises ${card.name} (-${card.power}% incoming hit, stacks with unique wards)!`, 'player');
      this.cb.onPlaySfx('shield_ward');
      this.cb.onSpellBroadcast?.(card.name, card.school);
      this.cb.onCastVfx('player', card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === 'blade') {
      caster.blades.push(
        createModifierToken(card.id, card.name, card.description, card.power, card.pipCost, 'spell')
      );
      this.pushLog(`${caster.name} weaves ${card.name} (+${card.power}%, stacks with unique blades)!`, 'player');
      this.cb.onPlaySfx('shield_ward');
      this.cb.onSpellBroadcast?.(card.name, card.school);
      this.cb.onCastVfx('player', card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === 'trap') {
      const target = st.enemies[st.selectedTargetIndex];
      if (target) {
        target.traps.push(
          createModifierToken(card.id, card.name, card.description, card.power, card.pipCost, 'spell')
        );
      }
      this.pushLog(`${caster.name} places ${card.name} (+${card.power}% on ${target?.name || 'foe'}, stacks with unique traps)!`, 'player');
      this.cb.onPlaySfx('card_play');
      this.cb.onSpellBroadcast?.(card.name, card.school);
      this.cb.onCastVfx('player', card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === 'utility') {
      const parts: string[] = [];
      if (card.bonusHeal) {
        const { consumed: usedBlades, remaining: remBlades } = consumeUniqueModifiers(caster.blades);
        caster.blades = remBlades;
        let hRaw = card.bonusHeal * (1 + caster.spellPowerPct / 200);
        for (const b of usedBlades) hRaw *= 1 + b.percent / 100;
        const h = Math.round(hRaw);
        caster.hp = Math.min(caster.maxHp, caster.hp + h);
        parts.push(`+${h} HP`);
      }
      if (card.bonusWard) {
        caster.wards.push(
          createModifierToken(
            `${card.id}_ward`,
            `${card.name} Ward`,
            card.description,
            card.bonusWard,
            card.pipCost,
            'spell'
          )
        );
        parts.push(`-${card.bonusWard}% Ward`);
      }
      if (card.grantPips) {
        for (let i = 0; i < card.grantPips && caster.pips.length < 7; i++) {
          caster.pips.push(this.rollPip(Math.min(95, caster.powerPipChance + 20)));
        }
        parts.push(`+${card.grantPips} Pip${card.grantPips > 1 ? 's' : ''}`);
      }
      if (card.drawCards) {
        this.drawToHand(Math.min(7, st.hand.length + card.drawCards));
        parts.push(`+${card.drawCards} Card${card.drawCards > 1 ? 's' : ''}`);
      }
      this.pushLog(`${caster.name} channels ${card.name}: ${parts.join(', ')}!`, 'player');
      this.cb.onPlaySfx('shield_ward');
      this.cb.onSpellBroadcast?.(card.name, card.school);
      this.cb.onCastVfx('player', card, card.bonusHeal || card.bonusWard || card.grantPips || 1, false, st.selectedTargetIndex, false, { highTierAstral });
    }

    // Evaluate multi-phase boss thresholds & responsive boss cheats after player action
    if (!missed) {
      this.evaluateBossReactionsAfterPlayerAction(card);
    }

    prog.hp = st.player.hp;
    this.ensureValidTarget();
    this.cb.onStateChange();

    if (st.player.hp <= 0) {
      st.turn = 'defeat';
      this.schedule(0.95, () => this.finishDefeat(prog));
      return;
    }

    const anyAlive = st.enemies.some((e) => e.hp > 0);
    if (!anyAlive) {
      st.turn = 'victory';
      this.schedule(0.95, () => this.finishVictory(prog));
      return;
    }

    this.schedule(1.0, () => this.beginEnemyPhase(prog));
  }

  private evaluateBossReactionsAfterPlayerAction(card: SpellCardDef): void {
    const st = this.state;
    if (!st) return;
    const boss = st.enemies[0];
    if (!boss || boss.hp <= 0) return;
    const tpl = ENEMY_TEMPLATES[st.enemyTemplateId];
    if (!tpl) return;

    const triggered = st.triggeredPhases || (st.triggeredPhases = []);
    const hpRatio = boss.hp / boss.maxHp;
    const tier = st.scalingTier || 1;

    if (tpl.isScalingBoss) {
      // Phase 2 at <= 66% HP: Tempest Overload
      if (hpRatio <= 0.66 && !triggered.includes(2)) {
        triggered.push(2);
        boss.bossPhase = 2;
        boss.spellPowerPct += 12;
        boss.powerPipChance = Math.min(90, boss.powerPipChance + 10);
        for (let i = 0; i < 2 && boss.pips.length < 7; i++) {
          boss.pips.push({ power: true });
        }
        boss.wards.push(
          createModifierToken(
            'boss_tempest_overload_ward',
            'Tempest Overload Ward',
            'Phase 2 storm surge barrier.',
            35,
            0,
            'spell'
          )
        );
        boss.deckIds = Array.from(
          new Set([
            ...(boss.deckIds || []),
            'chain_lightning',
            'astral_meteor',
            'tempest_blade',
            'frost_barrier',
          ])
        );
        boss.activeCheats = [
          'Blade Tax: 3+ unique player blades triggers siphon (+20% Blade & -25% Ward).',
          'Static Retaliation (Phase 2+): 4+ Pip casts or Heals trigger a lightning counter +25% Trap!',
          'Phase 3 Shift at 33% HP: Astral Singularity.',
        ];
        const msg = `⚡ PHASE 2 — TEMPEST OVERLOAD! ${boss.name} surges (+12% Pwr, +2 Power Pips, -35% Ward)!`;
        this.pushLog(msg, 'phase');
        this.cb.onPlaySfx('spell_tempest');
        this.cb.onBossEvent?.('PHASE 2: TEMPEST OVERLOAD!', 2, false, false);
      }

      // Phase 3 at <= 33% HP: Astral Singularity
      if (hpRatio <= 0.33 && !triggered.includes(3)) {
        triggered.push(3);
        boss.bossPhase = 3;
        boss.spellPowerPct += 15;
        boss.critChancePct = Math.min(55, boss.critChancePct + 15);
        boss.wards.push(
          createModifierToken(
            'boss_cosmic_barrier_ward',
            'Cosmic Singularity Ward',
            'Phase 3 astral barrier.',
            40,
            0,
            'spell'
          )
        );
        st.player.traps.push(
          createModifierToken(
            'boss_singularity_trap',
            'Singularity Trap',
            'Boss Phase 3 cosmic vulnerability.',
            30,
            0,
            'spell'
          )
        );
        boss.deckIds = Array.from(
          new Set([
            ...(boss.deckIds || []),
            'starfall_barrage',
            'astral_supernova',
            'phoenix_nova',
            'glacial_fortress',
          ])
        );
        boss.activeCheats = [
          'Blade Tax: 3+ unique player blades triggers siphon.',
          'Static Retaliation: 4+ Pip casts or Heals trigger lightning counter +25% Trap.',
          'Astral Singularity (Phase 3): +15% Crit & Astral Supernova unleashed!',
        ];
        const msg = `✦ PHASE 3 — ASTRAL SINGULARITY! ${boss.name} shatters limits (+15% Pwr, +15% Crit, -40% Ward, +30% Trap)!`;
        this.pushLog(msg, 'phase');
        this.cb.onPlaySfx('level_up');
        this.cb.onBossEvent?.('PHASE 3: ASTRAL SINGULARITY!', 3, true, false);
      }

      // Reactive Cheat 1: Blade Tax if player holds 3+ unique blades
      const { consumed: playerUniqueBlades } = consumeUniqueModifiers(st.player.blades);
      if (playerUniqueBlades.length >= 3) {
        boss.blades.push(
          createModifierToken(
            'cheat_blade_tax_edge',
            'Siphoned Edge',
            'Cheat triggered by 3+ player blades.',
            20,
            0,
            'spell'
          )
        );
        boss.wards.push(
          createModifierToken(
            'cheat_blade_tax_ward',
            'Dampening Ward',
            'Cheat counter-ward triggered by 3+ blades.',
            25,
            0,
            'spell'
          )
        );
        const msg = `★ BOSS CHEAT — Blade Tax! ${boss.name} counters your stacked blades (+20% Blade, -25% Ward)!`;
        this.pushLog(msg, 'cheat');
        this.cb.onPlaySfx('shield_ward');
        this.cb.onBossEvent?.('BOSS CHEAT: BLADE TAX!', boss.bossPhase || 1, false, true);
      }

      // Reactive Cheat 2 (Phase 2+): Static Retaliation on 4+ Pip cards or Heals
      if ((boss.bossPhase || 1) >= 2 && (card.pipCost >= 4 || card.type === 'heal')) {
        const boltDmg = Math.max(12, Math.round(16 + tier * 5));
        st.player.hp = Math.max(0, st.player.hp - boltDmg);
        st.player.traps.push(
          createModifierToken(
            'cheat_static_retaliation_trap',
            'Static Trap',
            'Phase 2+ cheat trap from heavy cast or heal.',
            25,
            0,
            'spell'
          )
        );
        const msg = `★ BOSS CHEAT — Static Retaliation! ${boss.name} zaps you for ${boltDmg} shock dmg & places +25% Trap!`;
        this.pushLog(msg, 'cheat');
        this.cb.onPlaySfx('hit_impact');
        this.cb.onBossEvent?.(`STATIC RETALIATION (-${boltDmg})!`, boss.bossPhase || 2, false, true);
      }
    } else if (tpl.isFinalBoss) {
      // Final Boss 2-Phase shift at <= 50% HP
      if (hpRatio <= 0.5 && !triggered.includes(2)) {
        triggered.push(2);
        boss.bossPhase = 2;
        boss.spellPowerPct += 12;
        boss.critChancePct = Math.min(50, boss.critChancePct + 15);
        for (let i = 0; i < 2 && boss.pips.length < 7; i++) {
          boss.pips.push({ power: true });
        }
        boss.wards.push(
          createModifierToken(
            'boss_sovereign_eclipse_ward',
            'Abyssal Eclipse Ward',
            'Final Boss Phase 2 sovereign shield.',
            35,
            0,
            'spell'
          )
        );
        boss.activeCheats = [
          'Blade Tax: 3+ unique player blades grants Malakor -25% Ward & +20% Blade.',
          'Abyssal Eclipse (Phase 2): +12% Spell Power & +15% Crit unlocked!',
        ];
        const msg = `✦ PHASE 2 — ABYSSAL ECLIPSE! ${boss.name} awakens (+12% Pwr, +15% Crit, -35% Ward)!`;
        this.pushLog(msg, 'phase');
        this.cb.onPlaySfx('level_up');
        this.cb.onBossEvent?.('PHASE 2: ABYSSAL ECLIPSE!', 2, true, false);
      }

      const { consumed: playerUniqueBlades } = consumeUniqueModifiers(st.player.blades);
      if (playerUniqueBlades.length >= 3) {
        boss.blades.push(
          createModifierToken(
            'cheat_sovereign_blade',
            'Sovereign Ambition',
            'Counter-blade triggered by 3+ player blades.',
            20,
            0,
            'spell'
          )
        );
        boss.wards.push(
          createModifierToken(
            'cheat_sovereign_ward',
            'Sovereign Ward',
            'Counter-ward triggered by 3+ player blades.',
            25,
            0,
            'spell'
          )
        );
        const msg = `★ BOSS CHEAT — Sovereign Tax! ${boss.name} counters your blades (+20% Blade, -25% Ward)!`;
        this.pushLog(msg, 'cheat');
        this.cb.onPlaySfx('shield_ward');
        this.cb.onBossEvent?.('BOSS CHEAT: SOVEREIGN TAX!', boss.bossPhase || 1, true, true);
      }
    }
  }

  private beginEnemyPhase(prog: PlayerProgression): void {
    const st = this.state;
    if (!st || !st.active) return;

    // Scaling Boss Round-Tempo Cheat: every 3rd round grants +1 Pip & +20% Trap on player
    const boss = st.enemies[0];
    const tpl = ENEMY_TEMPLATES[st.enemyTemplateId];
    if (tpl?.isScalingBoss && boss && boss.hp > 0 && st.round % 3 === 0) {
      if (boss.pips.length < 7) boss.pips.push({ power: true });
      st.player.traps.push(
        createModifierToken(
          'cheat_arcane_tempo_trap',
          'Arcane Tempo Trap',
          'Every 3rd round tempo cheat.',
          20,
          0,
          'spell'
        )
      );
      this.pushLog(
        `★ BOSS CHEAT — Arcane Tempo (Round ${st.round})! ${boss.name} gains +1 Power Pip & places +20% Trap!`,
        'cheat'
      );
      this.cb.onBossEvent?.('BOSS CHEAT: ARCANE TEMPO!', boss.bossPhase || 1, false, true);
    }

    this.enemyTurnQueue = st.enemies
      .map((e, idx) => (e.hp > 0 ? idx : -1))
      .filter((idx) => idx >= 0);

    this.runNextEnemyInQueue(prog);
  }

  private runNextEnemyInQueue(prog: PlayerProgression): void {
    const st = this.state;
    if (!st || !st.active) return;

    if (this.enemyTurnQueue.length === 0) {
      this.startNextPlayerRound();
      return;
    }

    const enemyIdx = this.enemyTurnQueue.shift()!;
    const enemy = st.enemies[enemyIdx];
    if (!enemy || enemy.hp <= 0) {
      this.runNextEnemyInQueue(prog);
      return;
    }

    st.turn = 'enemy';
    if (enemy.pips.length < 7) {
      enemy.pips.push(this.rollPip(enemy.powerPipChance));
    }

    const deckIds = enemy.deckIds || ENEMY_TEMPLATES[st.enemyTemplateId]?.deckIds || ['ember_spark'];
    const playable = deckIds
      .map((id) => CARD_MAP[id])
      .filter((c): c is SpellCardDef => Boolean(c) && this.canAffordCard(enemy, c));

    if (playable.length === 0) {
      this.pushLog(`${enemy.name} gathers arcane energy...`, 'enemy');
      this.cb.onStateChange();
      this.schedule(0.65, () => this.runNextEnemyInQueue(prog));
      return;
    }

    playable.sort((a, b) => b.pipCost - a.pipCost);
    let chosen = playable[0];
    if (enemy.hp < enemy.maxHp * 0.45) {
      const healOrWard = playable.find((c) => c.type === 'heal' || c.type === 'ward');
      if (healOrWard && Math.random() < 0.58) chosen = healOrWard;
    } else if (Math.random() < 0.38 && playable.length > 1) {
      chosen = playable[Math.floor(Math.random() * playable.length)];
    }

    this.spendPips(enemy, chosen.pipCost, chosen.school);
    this.resolveEnemySpell(enemyIdx, enemy, chosen, prog);
  }

  private resolveEnemySpell(
    enemyIdx: number,
    caster: BattleCombatant,
    card: SpellCardDef,
    prog: PlayerProgression
  ): void {
    const st = this.state;
    if (!st) return;

    const target = st.player;
    const roll = Math.random() * 100;
    const missed = roll > card.accuracy;

    let finalAmount = 0;

    const highTierAstral =
      card.school === 'astral' &&
      (card.pipCost >= 3 || card.unlockSource === 'scaling_boss' || card.unlockSource === 'final_boss');

    if (missed) {
      this.pushLog(`${caster.name}'s ${card.name} fizzled!`, 'enemy');
      this.cb.onCastVfx('enemy', card, 0, true, enemyIdx);
    } else if (card.type === 'attack') {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      let dmg = card.power * (1 + caster.spellPowerPct / 100);
      const { consumed: usedBlades, remaining: remBlades } = consumeUniqueModifiers(caster.blades);
      caster.blades = remBlades;
      for (const b of usedBlades) {
        dmg *= 1 + b.percent / 100;
      }

      const { consumed: usedTraps, remaining: remTraps } = consumeUniqueModifiers(target.traps);
      target.traps = remTraps;
      for (const t of usedTraps) {
        dmg *= 1 + t.percent / 100;
      }

      const { consumed: usedWards, remaining: remWards } = consumeUniqueModifiers(target.wards);
      target.wards = remWards;
      for (const w of usedWards) {
        dmg *= 1 - w.percent / 100;
      }

      dmg *= 1 - target.defensePct / 100;
      if (isCrit) dmg *= 1.35;
      finalAmount = Math.max(5, Math.round(dmg));
      target.hp = Math.max(0, target.hp - finalAmount);

      const critTag = isCrit ? ' CRITICAL!' : '';
      const wardSummary =
        usedWards.length > 0
          ? ` [${usedWards.length} Ward${usedWards.length > 1 ? 's' : ''} absorbed: ${usedWards.map((w) => `-${w.percent}%`).join(', ')}]`
          : '';
      const trapSummary =
        usedTraps.length > 0
          ? ` [${usedTraps.length} Trap${usedTraps.length > 1 ? 's' : ''}]`
          : '';
      this.pushLog(
        `${caster.name} casts ${card.name} for ${finalAmount} ${SCHOOL_INFO[card.school].name} damage!${critTag}${trapSummary}${wardSummary}`,
        'enemy'
      );
      this.cb.onPlaySfx(`spell_${card.school === 'astral' ? 'tempest' : card.school}`);
      this.cb.onCastVfx('enemy', card, finalAmount, false, enemyIdx, isCrit, {
        highTierAstral,
        stackedWards: usedWards.length,
        stackedBlades: usedBlades.length,
      });
    } else if (card.type === 'heal') {
      const { consumed: usedBlades, remaining: remBlades } = consumeUniqueModifiers(caster.blades);
      caster.blades = remBlades;
      let healRaw = card.power * (1 + caster.spellPowerPct / 200);
      for (const b of usedBlades) {
        healRaw *= 1 + b.percent / 100;
      }
      finalAmount = Math.round(healRaw);
      caster.hp = Math.min(caster.maxHp, caster.hp + finalAmount);
      this.pushLog(`${caster.name} casts ${card.name}, restoring +${finalAmount} HP!`, 'enemy');
      this.cb.onPlaySfx('spell_verdant');
      this.cb.onCastVfx('enemy', card, finalAmount, false, enemyIdx);
    } else if (card.type === 'ward') {
      caster.wards.push(
        createModifierToken(card.id, card.name, card.description, card.power, card.pipCost, 'spell')
      );
      this.pushLog(`${caster.name} raises ${card.name} (-${card.power}% next incoming hit)!`, 'enemy');
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('enemy', card, card.power, false, enemyIdx);
    } else if (card.type === 'blade') {
      caster.blades.push(
        createModifierToken(card.id, card.name, card.description, card.power, card.pipCost, 'spell')
      );
      this.pushLog(`${caster.name} weaves ${card.name} (+${card.power}% next attack)!`, 'enemy');
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('enemy', card, card.power, false, enemyIdx);
    } else if (card.type === 'trap') {
      target.traps.push(
        createModifierToken(card.id, card.name, card.description, card.power, card.pipCost, 'spell')
      );
      this.pushLog(`${caster.name} places ${card.name} (+${card.power}% next hit on you)!`, 'enemy');
      this.cb.onPlaySfx('card_play');
      this.cb.onCastVfx('enemy', card, card.power, false, enemyIdx);
    }

    // Automatic Emergency Ward Shield when player health drops <= 25% once per battle
    if (!st.emergencyWardUsed && target.hp > 0 && target.hp / target.maxHp <= 0.25) {
      st.emergencyWardUsed = true;
      target.wards.push(
        createModifierToken(
          'emergency_aegis_ward',
          'Emergency Aegis Ward',
          'Auto-triggered shield when HP falls below 25%.',
          65,
          0,
          'emergency'
        )
      );
      this.pushLog('★ Emergency Aegis Ward (-65%) auto-activated!', 'system');
      this.cb.onPlaySfx('shield_ward');
    }

    prog.hp = st.player.hp;
    this.cb.onStateChange();

    if (st.player.hp <= 0) {
      st.turn = 'defeat';
      this.schedule(0.95, () => this.finishDefeat(prog));
      return;
    }

    this.schedule(0.95, () => this.runNextEnemyInQueue(prog));
  }

  private startNextPlayerRound(): void {
    const st = this.state;
    if (!st || !st.active) return;
    st.round += 1;
    st.turn = 'player';

    if (st.player.pips.length < 7) {
      st.player.pips.push(this.rollPip(st.player.powerPipChance));
    }
    this.drawToHand(5);
    this.ensureValidTarget();
    this.pushLog(`Round ${st.round} — Select a Spell Card from your Grimoire!`, 'system');
    this.cb.onPlaySfx('card_draw');
    this.cb.onStateChange();
  }

  private finishVictory(prog: PlayerProgression): void {
    const st = this.state;
    if (!st) return;
    const template = ENEMY_TEMPLATES[st.enemyTemplateId] || ENEMY_TEMPLATES.courtyard_golem;
    const scaleMult = template.isScalingBoss ? 1 + ((st.scalingTier || 1) - 1) * 0.28 : 1;

    const xpGain = Math.round(template.xpReward * scaleMult);
    const goldGain = Math.round(template.goldReward * scaleMult);
    const essGain = Math.round(template.essenceReward * scaleMult);
    const petXpGain = Math.round(template.petXpReward * scaleMult);

    const lines: string[] = [];
    prog.battlesWon += 1;
    prog.xp += xpGain;
    prog.gold += goldGain;
    prog.essence += essGain;
    prog.score += xpGain * 10 + goldGain * 5;

    const titleName = st.isMultiEnemy ? `${template.name} & Minions` : st.enemies[0].name;
    lines.push(`Victory over ${titleName}!`);
    lines.push(`+${xpGain} XP · +${goldGain} Gold · +${essGain} Astral Essence`);

    // Pet Snack drop
    if (template.snackDropId) {
      const dropChance = template.isBoss ? 1.0 : 0.72;
      if (Math.random() < dropChance) {
        const snackCount = template.isFinalBoss ? 3 : template.isScalingBoss ? 2 : 1;
        prog.petSnacks[template.snackDropId] = (prog.petSnacks[template.snackDropId] || 0) + snackCount;
        const sDef = PET_SNACK_MAP[template.snackDropId];
        lines.push(`✦ Pet Snack Loot: +${snackCount}x ${sDef.name}!`);
      }
    }

    // Pet XP & Level Up
    prog.pet.xp += petXpGain;
    lines.push(`Companion ${prog.pet.name} gained +${petXpGain} Pet XP!`);
    while (prog.pet.xp >= prog.pet.xpToNext) {
      prog.pet.xp -= prog.pet.xpToNext;
      prog.pet.level += 1;
      prog.pet.xpToNext = Math.round(prog.pet.xpToNext * 1.45);
      lines.push(`★ ${prog.pet.name} reached Pet Level ${prog.pet.level}! (+HP, +Spell Power, +Power Pip%)`);
    }

    // Unique Boss Spell Card Rewards
    if (template.isScalingBoss) {
      prog.scalingBossesDefeated = (prog.scalingBossesDefeated || 0) + 1;
      const unlockOrder = ['rival_eclipse', 'astral_supernova'];
      const toUnlock = unlockOrder[Math.min(prog.scalingBossesDefeated - 1, unlockOrder.length - 1)];
      if (toUnlock && !prog.unlockedCardIds.includes(toUnlock)) {
        prog.unlockedCardIds.push(toUnlock);
        prog.deckCardIds.push(toUnlock);
        const cDef = CARD_MAP[toUnlock];
        if (cDef) lines.push(`★ UNIQUE BOSS SPELL UNLOCKED: ${cDef.name}!`);
      }
    }

    if (template.isFinalBoss) {
      prog.finalBossDefeated = true;
      for (const cid of template.rewardCardIds || []) {
        if (!prog.unlockedCardIds.includes(cid)) {
          prog.unlockedCardIds.push(cid);
          prog.deckCardIds.push(cid);
          const cDef = CARD_MAP[cid];
          if (cDef) lines.push(`★ LEGENDARY SOVEREIGN SPELL UNLOCKED: ${cDef.name}!`);
        }
      }
    }

    // Gear loot drop
    const unownedDrops = template.dropGearIds.filter((id) => !prog.ownedGearIds.includes(id));
    if (unownedDrops.length > 0 && (template.isBoss || Math.random() < 0.72)) {
      const dropId = unownedDrops[Math.floor(Math.random() * unownedDrops.length)];
      prog.ownedGearIds.push(dropId);
      const gear = GEAR_MAP[dropId];
      if (gear) {
        lines.push(`✦ Loot Drop: ${gear.name} (${gear.rarity} ${gear.slot})!`);
      }
    }

    // Player Level Up & Automatic Level-Locked Spell Card Unlocks
    let leveledUp = false;
    while (prog.xp >= prog.xpToNext) {
      prog.xp -= prog.xpToNext;
      prog.level += 1;
      prog.xpToNext = Math.round(prog.xpToNext * 1.45);
      leveledUp = true;

      for (const c of SPELL_CARDS) {
        if (!c.unlockSource && c.unlockLevel <= prog.level && !prog.unlockedCardIds.includes(c.id)) {
          prog.unlockedCardIds.push(c.id);
          lines.push(`✦ Level ${prog.level} Spell Unlocked: ${c.name} (${SCHOOL_INFO[c.school].name})!`);
        }
      }
    }

    const updatedStats = computePlayerStats(prog);
    if (leveledUp) {
      prog.hp = updatedStats.maxHp;
      lines.push(`★ LEVEL UP! You are now Level ${prog.level} (Max HP ${updatedStats.maxHp})!`);
      this.cb.onPlaySfx('level_up');
    } else {
      prog.hp = Math.min(updatedStats.maxHp, prog.hp + Math.round(updatedStats.maxHp * 0.25));
      this.cb.onPlaySfx('quest_complete');
    }

    // Tick down active mana buff durations
    if (Array.isArray(prog.activeBuffs) && prog.activeBuffs.length > 0) {
      for (const b of prog.activeBuffs) b.battlesRemaining -= 1;
      const expired = prog.activeBuffs.filter((b) => b.battlesRemaining <= 0);
      prog.activeBuffs = prog.activeBuffs.filter((b) => b.battlesRemaining > 0);
      for (const ex of expired) {
        lines.push(`Mana Buff expired: ${ex.label}`);
      }
    }

    // Daily Bounty Board progress
    const completedBounties: string[] = [
      ...advanceDailyBounties(prog, 'defeat_any', 'any_enemy'),
      ...advanceDailyBounties(prog, 'defeat_enemy', template.id),
      ...(template.isScalingBoss ? advanceDailyBounties(prog, 'defeat_scaling_boss', template.id) : []),
    ];
    for (const bt of new Set(completedBounties)) {
      lines.push(`★ Daily Bounty Ready to Claim at Hub Board: ${bt}!`);
    }

    // Quest progress
    for (const q of QUEST_DEFS) {
      const qp = prog.quests[q.id];
      if (qp && qp.status === 'active') {
        if (
          (q.objectiveType === 'defeat_enemy' || q.objectiveType === 'defeat_boss') &&
          q.targetId === template.id
        ) {
          qp.count = Math.min(q.targetCount, qp.count + 1);
          if (qp.count >= q.targetCount) {
            qp.status = 'completed';
            lines.push(`✓ Quest Ready to Turn In: ${q.title}!`);
          }
        }
      }
    }

    st.active = false;
    this.state = null;
    this.cb.onBattleFinished(true, lines);
  }

  private finishDefeat(prog: PlayerProgression): void {
    const st = this.state;
    if (!st) return;
    const stats = computePlayerStats(prog);
    prog.hp = stats.maxHp;
    const lines = [
      `You were overwhelmed by ${st.enemies[0].name}!`,
      'The Astral Spire returns you safely to the Courtyard with restored Health.',
      'Train your companion at the Pet Pavilion, equip stronger gear, or refine your Spell Deck before trying again.',
    ];
    st.active = false;
    this.state = null;
    this.cb.onBattleFinished(false, lines);
  }

  private drawToHand(targetSize: number): void {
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

  private rollPip(powerChance: number): { power: boolean } {
    return { power: Math.random() * 100 < powerChance };
  }

  private shuffle(arr: string[]): void {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  private schedule(delay: number, fn: () => void): void {
    this.actionTimer = delay;
    this.pendingAction = fn;
  }
}
