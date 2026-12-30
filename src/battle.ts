import {
  BattleCombatant,
  BattleState,
  PlayerProgression,
  SchoolId,
  SpellCardDef,
  WizardCustomization,
} from './types';
import {
  CARD_MAP,
  computePlayerStats,
  computeWorldCompletion,
  ENEMY_TEMPLATES,
  GEAR_MAP,
  PET_SNACK_MAP,
  QUEST_DEFS,
  SCHOOL_INFO,
  SPELL_CARDS,
} from './data';

export interface BattleCallbacks {
  onPlaySfx: (key: string) => void;
  onCastVfx: (
    caster: 'player' | 'enemy',
    card: SpellCardDef,
    hitAmount: number,
    missed: boolean,
    targetIndex?: number,
    isCrit?: boolean
  ) => void;
  onStateChange: () => void;
  onBattleFinished: (victory: boolean, summaryLines: string[]) => void;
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

    const introLog =
      enemies.length > 1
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
      drawPile: deck,
      hand: [],
      discardPile: [],
      log: introLog,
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

  public passTurn(prog: PlayerProgression): boolean {
    const st = this.state;
    if (!st || !st.active || st.turn !== 'player') return false;

    st.turn = 'animating';
    if (st.player.pips.length < 7) {
      st.player.pips.push(this.rollPip(st.player.powerPipChance));
    }
    this.drawToHand(6);
    st.log = 'You channel focus, drawing a card and gathering an extra pip.';
    this.cb.onPlaySfx('card_draw');
    this.cb.onStateChange();

    this.schedule(0.7, () => this.beginEnemyPhase(prog));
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

    if (missed) {
      st.log = `${caster.name}'s ${card.name} fizzled!`;
      this.cb.onCastVfx('player', card, 0, true, st.selectedTargetIndex);
    } else if (card.type === 'attack') {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      const bladeBonus = caster.blades.length > 0 ? caster.blades.shift()! : 0;

      const targetIndices = card.aoe
        ? st.enemies.map((e, i) => (e.hp > 0 ? i : -1)).filter((i) => i >= 0)
        : [st.selectedTargetIndex];

      let totalDmg = 0;
      for (const idx of targetIndices) {
        const target = st.enemies[idx];
        if (!target || target.hp <= 0) continue;
        let dmg = card.power * (1 + caster.spellPowerPct / 100);
        if (bladeBonus > 0) dmg *= 1 + bladeBonus / 100;
        if (target.traps.length > 0) {
          const trap = target.traps.shift()!;
          dmg *= 1 + trap / 100;
        }
        if (target.wards.length > 0) {
          const ward = target.wards.shift()!;
          dmg *= 1 - ward / 100;
        }
        dmg *= 1 - target.defensePct / 100;
        if (isCrit) dmg *= 1.45;
        const finalDmg = Math.max(5, Math.round(dmg));
        target.hp = Math.max(0, target.hp - finalDmg);
        totalDmg += finalDmg;
        this.cb.onCastVfx('player', card, finalDmg, false, idx, isCrit);
      }

      if (card.bonusHeal) {
        const h = Math.round(card.bonusHeal * (1 + caster.spellPowerPct / 220));
        caster.hp = Math.min(caster.maxHp, caster.hp + h);
      }
      if (card.bonusWard) {
        caster.wards.push(card.bonusWard);
      }

      this.cb.onPlaySfx(`spell_${card.school === 'astral' ? 'tempest' : card.school}`);
      const critTag = isCrit ? ' CRITICAL!' : '';
      st.log = card.aoe
        ? `${caster.name} unleashes ${card.name} hitting ALL foes (${totalDmg} total dmg)!${critTag}`
        : `${caster.name} casts ${card.name} for ${totalDmg} ${SCHOOL_INFO[card.school].name} damage!${critTag}`;
    } else if (card.type === 'heal') {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      const healAmt = Math.round(card.power * (1 + caster.spellPowerPct / 200) * (isCrit ? 1.35 : 1));
      caster.hp = Math.min(caster.maxHp, caster.hp + healAmt);
      if (card.bonusWard) caster.wards.push(card.bonusWard);
      st.log = `${caster.name} casts ${card.name}, restoring +${healAmt} HP!${isCrit ? ' CRITICAL!' : ''}`;
      this.cb.onPlaySfx('spell_verdant');
      this.cb.onCastVfx('player', card, healAmt, false, st.selectedTargetIndex, isCrit);
    } else if (card.type === 'ward') {
      caster.wards.push(card.power);
      if (card.bonusHeal) {
        caster.hp = Math.min(caster.maxHp, caster.hp + card.bonusHeal);
      }
      if (card.drawCards) {
        this.drawToHand(Math.min(7, st.hand.length + card.drawCards));
      }
      st.log = `${caster.name} raises ${card.name} (-${card.power}% next incoming hit)!`;
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('player', card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === 'blade') {
      caster.blades.push(card.power);
      st.log = `${caster.name} weaves ${card.name} (+${card.power}% next attack)!`;
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('player', card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === 'trap') {
      const target = st.enemies[st.selectedTargetIndex];
      if (target) target.traps.push(card.power);
      st.log = `${caster.name} places ${card.name} (+${card.power}% next hit on ${target?.name || 'foe'})!`;
      this.cb.onPlaySfx('card_play');
      this.cb.onCastVfx('player', card, card.power, false, st.selectedTargetIndex);
    } else if (card.type === 'utility') {
      const parts: string[] = [];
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
        parts.push(`+${card.grantPips} Pip${card.grantPips > 1 ? 's' : ''}`);
      }
      if (card.drawCards) {
        this.drawToHand(Math.min(7, st.hand.length + card.drawCards));
        parts.push(`+${card.drawCards} Card${card.drawCards > 1 ? 's' : ''}`);
      }
      st.log = `${caster.name} channels ${card.name}: ${parts.join(', ')}!`;
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('player', card, card.bonusHeal || card.bonusWard || card.grantPips || 1, false, st.selectedTargetIndex);
    }

    prog.hp = st.player.hp;
    this.ensureValidTarget();
    this.cb.onStateChange();

    const anyAlive = st.enemies.some((e) => e.hp > 0);
    if (!anyAlive) {
      st.turn = 'victory';
      this.schedule(0.95, () => this.finishVictory(prog));
      return;
    }

    this.schedule(1.0, () => this.beginEnemyPhase(prog));
  }

  private beginEnemyPhase(prog: PlayerProgression): void {
    const st = this.state;
    if (!st || !st.active) return;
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
      st.log = `${enemy.name} gathers arcane energy...`;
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

    if (missed) {
      st.log = `${caster.name}'s ${card.name} fizzled!`;
      this.cb.onCastVfx('enemy', card, 0, true, enemyIdx);
    } else if (card.type === 'attack') {
      let dmg = card.power * (1 + caster.spellPowerPct / 100);
      if (caster.blades.length > 0) {
        const blade = caster.blades.shift()!;
        dmg *= 1 + blade / 100;
      }
      if (target.traps.length > 0) {
        const trap = target.traps.shift()!;
        dmg *= 1 + trap / 100;
      }
      if (target.wards.length > 0) {
        const ward = target.wards.shift()!;
        dmg *= 1 - ward / 100;
      }
      dmg *= 1 - target.defensePct / 100;
      finalAmount = Math.max(5, Math.round(dmg));
      target.hp = Math.max(0, target.hp - finalAmount);
      st.log = `${caster.name} casts ${card.name} for ${finalAmount} ${SCHOOL_INFO[card.school].name} damage!`;
      this.cb.onPlaySfx(`spell_${card.school === 'astral' ? 'tempest' : card.school}`);
      this.cb.onCastVfx('enemy', card, finalAmount, false, enemyIdx);
    } else if (card.type === 'heal') {
      finalAmount = Math.round(card.power * (1 + caster.spellPowerPct / 200));
      caster.hp = Math.min(caster.maxHp, caster.hp + finalAmount);
      st.log = `${caster.name} casts ${card.name}, restoring +${finalAmount} HP!`;
      this.cb.onPlaySfx('spell_verdant');
      this.cb.onCastVfx('enemy', card, finalAmount, false, enemyIdx);
    } else if (card.type === 'ward') {
      caster.wards.push(card.power);
      st.log = `${caster.name} raises ${card.name} (-${card.power}% next incoming hit)!`;
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('enemy', card, card.power, false, enemyIdx);
    } else if (card.type === 'blade') {
      caster.blades.push(card.power);
      st.log = `${caster.name} weaves ${card.name} (+${card.power}% next attack)!`;
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('enemy', card, card.power, false, enemyIdx);
    } else if (card.type === 'trap') {
      target.traps.push(card.power);
      st.log = `${caster.name} places ${card.name} (+${card.power}% next hit on you)!`;
      this.cb.onPlaySfx('card_play');
      this.cb.onCastVfx('enemy', card, card.power, false, enemyIdx);
    }

    // Automatic Emergency Ward Shield when player health drops <= 25% once per battle
    if (!st.emergencyWardUsed && target.hp > 0 && target.hp / target.maxHp <= 0.25) {
      st.emergencyWardUsed = true;
      target.wards.push(65);
      st.log += ' ★ Emergency Aegis Ward (-65%) activated!';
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
    st.log = `Round ${st.round} — Select a Spell Card from your Grimoire!`;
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
