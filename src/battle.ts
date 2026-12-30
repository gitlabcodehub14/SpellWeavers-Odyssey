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
    const startHp = Math.max(Math.min(prog.hp, stats.maxHp), Math.round(stats.maxHp * 0.35));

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
      const bossPipChance = Math.min(90, 42 + comp.tier * 8);
      const startPips = [this.rollPip(bossPipChance), this.rollPip(bossPipChance)];
      if (comp.tier >= 3) startPips.push(this.rollPip(bossPipChance));
      enemies.push({
        id: 'enemy_0',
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
        deckIds: comp.scaledBossDeck,
      });
    } else {
      const enemyPipChance = Math.min(
        90,
        32 + template.level * 7 + (template.isFinalBoss ? 18 : template.isBoss ? 12 : 0)
      );
      const enemyStartPips = template.isFinalBoss
        ? [this.rollPip(75), this.rollPip(70), this.rollPip(60)]
        : template.isBoss
          ? [this.rollPip(65), this.rollPip(55)]
          : [this.rollPip(40), this.rollPip(25)];

      enemies.push({
        id: 'enemy_0',
        templateId: template.id,
        name: template.name,
        school: template.school,
        hp: template.maxHp,
        maxHp: template.maxHp,
        pips: enemyStartPips,
        blades: [],
        wards: [],
        traps: [],
        spellPowerPct:
          10 + (template.level - 1) * 11 + (template.isFinalBoss ? 22 : template.isBoss ? 14 : 0),
        powerPipChance: enemyPipChance,
        defensePct: template.isFinalBoss ? 26 : template.isBoss ? 18 : Math.min(18, template.level * 2),
        critChancePct: template.isFinalBoss ? 24 : template.isBoss ? 16 : Math.min(14, 5 + template.level),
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
            pips: [this.rollPip(50), this.rollPip(40)],
            blades: [],
            wards: [],
            traps: [],
            spellPowerPct: 8 + (mTpl.level - 1) * 9,
            powerPipChance: Math.min(80, 30 + mTpl.level * 6),
            defensePct: 12,
            critChancePct: 12,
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
    const deckCards = deckIds
      .map((id) => CARD_MAP[id])
      .filter((c): c is SpellCardDef => Boolean(c));
    const playable = deckCards.filter((c) => this.canAffordCard(enemy, c));

    if (playable.length === 0) {
      st.log = `${enemy.name} gathers arcane energy...`;
      this.cb.onStateChange();
      this.schedule(0.65, () => this.runNextEnemyInQueue(prog));
      return;
    }

    const chosen = this.chooseEnemyAction(enemy, st.player, deckCards, playable);
    if (!chosen) {
      // Tactical pip-saving pass to unleash a devastating high-pip spell next turn
      st.log = `${enemy.name} channels arcane focus, saving pips for a devastating spell...`;
      this.cb.onStateChange();
      this.schedule(0.65, () => this.runNextEnemyInQueue(prog));
      return;
    }

    this.spendPips(enemy, chosen.pipCost, chosen.school);
    this.resolveEnemySpell(enemyIdx, enemy, chosen, prog);
  }

  private estimateEnemyAttackDamage(
    enemy: BattleCombatant,
    player: BattleCombatant,
    card: SpellCardDef
  ): number {
    let dmg = card.power * (1 + enemy.spellPowerPct / 100);
    if (enemy.blades.length > 0) dmg *= 1 + enemy.blades[0] / 100;
    if (player.traps.length > 0) dmg *= 1 + player.traps[0] / 100;
    if (player.wards.length > 0) dmg *= 1 - player.wards[0] / 100;
    dmg *= 1 - player.defensePct / 100;
    return Math.max(5, Math.round(dmg));
  }

  private chooseEnemyAction(
    enemy: BattleCombatant,
    player: BattleCombatant,
    deckCards: SpellCardDef[],
    playable: SpellCardDef[]
  ): SpellCardDef | null {
    const hpRatio = enemy.hp / Math.max(1, enemy.maxHp);
    const playerWard = player.wards.length > 0 ? player.wards[0] : 0;
    const playerHasHeavyThreat = player.blades.length > 0 || player.pips.length >= 4;
    const enemyEffectivePips = this.getEffectivePipCount(enemy, enemy.school);

    // Check if there is a heavier attack in deck we can save up for soon
    const maxDeckAttackCost = deckCards
      .filter((c) => c.type === 'attack')
      .reduce((mx, c) => Math.max(mx, c.pipCost), 0);
    const waitingForBigNuke =
      maxDeckAttackCost >= 4 &&
      enemyEffectivePips < maxDeckAttackCost &&
      enemyEffectivePips >= maxDeckAttackCost - 2;

    let bestCard: SpellCardDef | null = null;
    let bestScore = -999;

    for (const card of playable) {
      let score = 0;

      if (card.type === 'attack') {
        const expectedDmg = this.estimateEnemyAttackDamage(enemy, player, card);

        // Immediate lethal priority
        if (expectedDmg >= player.hp) {
          score += 240 + expectedDmg;
        } else {
          score += expectedDmg * 0.95 + card.pipCost * 10;

          // Punish heavily when buffed with a blade or player has a trap
          if ((enemy.blades.length > 0 || player.traps.length > 0) && card.pipCost >= 3) {
            score += 55 + card.pipCost * 8;
          }

          // Don't waste a huge nuke into a heavy player ward; strip it with a cheap hit or buff instead
          if (playerWard >= 45) {
            if (card.pipCost >= 4) {
              score -= 75;
            } else if (card.pipCost <= 2) {
              score += 32;
            }
          }

          // If saving for a high-pip nuke, discourage blowing pips on a weak 1-2 pip attack
          if (waitingForBigNuke && card.pipCost <= 2 && playerWard < 45) {
            score -= 48;
          }
        }
      } else if (card.type === 'heal') {
        if (hpRatio < 0.38) {
          score += 145 + (1 - hpRatio) * 60;
        } else if (hpRatio < 0.62) {
          score += 85;
        } else {
          score -= 60; // Don't waste heal at high HP
        }
        if (card.bonusWard && enemy.wards.length === 0) {
          score += 22;
        }
      } else if (card.type === 'ward') {
        if (enemy.wards.length >= 2) {
          score -= 80;
        } else {
          score += enemy.wards.length === 0 ? 48 : 15;
          if (playerHasHeavyThreat) score += 45;
          if (hpRatio < 0.55) score += 35;
          if (card.bonusHeal && hpRatio < 0.75) score += 30;
          if (playerWard >= 45) score += 20;
        }
      } else if (card.type === 'blade') {
        if (enemy.blades.length >= 2) {
          score -= 90;
        } else {
          score += enemy.blades.length === 0 ? 64 : 26;
          if (waitingForBigNuke) score += 42;
          if (playerWard >= 45) score += 35;
          if (card.pipCost === 0) score += 16;
        }
      } else if (card.type === 'trap') {
        if (player.traps.length >= 2) {
          score -= 90;
        } else {
          score += player.traps.length === 0 ? 60 : 22;
          if (waitingForBigNuke) score += 38;
          if (playerWard >= 45) score += 30;
          if (card.pipCost === 0) score += 15;
        }
      } else if (card.type === 'utility') {
        score += 50;
        if (card.grantPips && enemy.pips.length <= 4) score += 40;
        if (card.bonusHeal && hpRatio < 0.6) score += 55;
        if (card.bonusWard && enemy.wards.length === 0) score += 25;
      }

      // Small controlled tactical jitter so battles remain dynamic
      score += Math.random() * 14;
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }

    // If waiting for a big nuke and the only affordable moves are weak low-score hits, pass to bank pips
    if (waitingForBigNuke && bestCard && bestCard.type === 'attack' && bestCard.pipCost <= 2 && bestScore < 42) {
      return null;
    }

    return bestCard;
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
      const isCrit = Math.random() * 100 < caster.critChancePct;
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
      st.log = `${caster.name} casts ${card.name} for ${finalAmount} ${SCHOOL_INFO[card.school].name} damage!${isCrit ? ' CRITICAL!' : ''}`;
      this.cb.onPlaySfx(`spell_${card.school === 'astral' ? 'tempest' : card.school}`);
      this.cb.onCastVfx('enemy', card, finalAmount, false, enemyIdx, isCrit);
    } else if (card.type === 'heal') {
      const isCrit = Math.random() * 100 < caster.critChancePct;
      finalAmount = Math.round(card.power * (1 + caster.spellPowerPct / 200) * (isCrit ? 1.3 : 1));
      caster.hp = Math.min(caster.maxHp, caster.hp + finalAmount);
      if (card.bonusWard) caster.wards.push(card.bonusWard);
      st.log = `${caster.name} casts ${card.name}, restoring +${finalAmount} HP!${isCrit ? ' CRITICAL!' : ''}`;
      this.cb.onPlaySfx('spell_verdant');
      this.cb.onCastVfx('enemy', card, finalAmount, false, enemyIdx, isCrit);
    } else if (card.type === 'ward') {
      caster.wards.push(card.power);
      if (card.bonusHeal) {
        caster.hp = Math.min(caster.maxHp, caster.hp + card.bonusHeal);
      }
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
    } else if (card.type === 'utility') {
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
      this.cb.onPlaySfx('shield_ward');
      this.cb.onCastVfx('enemy', card, card.bonusHeal || card.bonusWard || 1, false, enemyIdx);
    }

    // Automatic Emergency Ward Shield when player health drops <= 25% once per battle
    if (!st.emergencyWardUsed && target.hp > 0 && target.hp / target.maxHp <= 0.25) {
      st.emergencyWardUsed = true;
      target.wards.push(50);
      st.log += ' ★ Emergency Aegis Ward (-50%) activated!';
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
    const scaleMult = template.isScalingBoss ? 1 + ((st.scalingTier || 1) - 1) * 0.22 : 1;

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
      const dropChance = template.isBoss ? 0.75 : 0.35;
      if (Math.random() < dropChance) {
        const snackCount = template.isFinalBoss ? 2 : 1;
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
      prog.pet.xpToNext = Math.round(prog.pet.xpToNext * 1.65);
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

    // Gear loot drop (rarer so players grind & craft upgrades)
    const unownedDrops = template.dropGearIds.filter((id) => !prog.ownedGearIds.includes(id));
    const gearDropChance = template.isFinalBoss ? 0.65 : template.isBoss ? 0.45 : 0.2;
    if (unownedDrops.length > 0 && Math.random() < gearDropChance) {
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
      prog.xpToNext = Math.round(prog.xpToNext * 1.65);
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
      prog.hp = Math.min(updatedStats.maxHp, prog.hp + Math.round(updatedStats.maxHp * 0.1));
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
