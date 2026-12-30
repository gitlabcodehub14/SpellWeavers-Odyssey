import { MinigameId, MinigameRank } from './types';

export interface MinigameResult {
  minigameId: MinigameId;
  score: number;
  rank: MinigameRank;
  multiplier: number;
  statFocus: 'power' | 'guard' | 'crit' | 'pip';
}

export interface MinigameMeta {
  id: MinigameId;
  title: string;
  subtitle: string;
  statFocus: 'power' | 'guard' | 'crit' | 'pip';
  statLabel: string;
  controlsHint: string;
  accent: string;
}

export const PET_MINIGAMES: MinigameMeta[] = [
  {
    id: 'rune_catch',
    title: 'Rune Catch',
    subtitle: 'Guide your familiar to catch falling elemental runes while dodging dark void sparks!',
    statFocus: 'power',
    statLabel: '+Bonus Power & Guard',
    controlsHint: 'Drag / Mouse or A/D / Arrows',
    accent: '#ff6b35',
  },
  {
    id: 'astral_dance',
    title: 'Astral Dance',
    subtitle: 'Watch the 4 elemental crystals chime, then mirror the dance sequence with your familiar!',
    statFocus: 'pip',
    statLabel: '+Bonus Pip Mastery & Power',
    controlsHint: 'Tap / Click Orbs or Keys 1–4',
    accent: '#b366ff',
  },
  {
    id: 'target_dash',
    title: 'Target Dash',
    subtitle: 'Tap glowing arcane rings to dash your familiar through targets before they fade. Avoid mines!',
    statFocus: 'crit',
    statLabel: '+Bonus Crit & Guard',
    controlsHint: 'Click / Tap Glowing Targets',
    accent: '#4cc9f0',
  },
];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

export class PetMinigameRunner {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private minigameId: MinigameId;
  private petName: string;
  private onSfx: (key: string) => void;
  private onFinish: (result: MinigameResult) => void;

  private rafId: number | null = null;
  private lastTime = 0;
  private disposed = false;
  private finished = false;

  private width = 560;
  private height = 320;
  private score = 0;
  private timeLeft = 20;
  private animTime = 0;
  private particles: Particle[] = [];

  // Shared familiar position
  private petX = 280;
  private petY = 250;
  private petTargetX = 280;
  private petTargetY = 250;
  private keys = new Set<string>();

  // Rune Catch state
  private fallingItems: Array<{
    x: number;
    y: number;
    vy: number;
    r: number;
    kind: 'rune' | 'gold' | 'hazard';
    color: string;
    rot: number;
  }> = [];
  private spawnTimer = 0;
  private streak = 0;

  // Astral Dance state
  private danceOrbs = [
    { x: 140, y: 115, color: '#ff6b35', label: '1', flash: 0 },
    { x: 420, y: 115, color: '#4cc9f0', label: '2', flash: 0 },
    { x: 140, y: 235, color: '#b366ff', label: '3', flash: 0 },
    { x: 420, y: 235, color: '#4ade80', label: '4', flash: 0 },
  ];
  private danceRound = 1;
  private danceSequence: number[] = [];
  private danceShowIdx = 0;
  private danceShowTimer = 0.7;
  private dancePhase: 'showing' | 'input' | 'success' = 'showing';
  private danceInputIdx = 0;
  private danceMistakes = 0;
  private danceBanner = 'Watch the runes...';

  // Target Dash state
  private dashTargets: Array<{
    x: number;
    y: number;
    r: number;
    life: number;
    maxLife: number;
    isMine: boolean;
    color: string;
  }> = [];
  private dashSpawnTimer = 0;
  private dashTrail: Array<{ x: number; y: number; alpha: number }> = [];

  // Bound event listeners for clean teardown
  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundPointerMove: (e: PointerEvent) => void;
  private boundPointerDown: (e: PointerEvent) => void;

  constructor(
    canvas: HTMLCanvasElement,
    minigameId: MinigameId,
    petName: string,
    onSfx: (key: string) => void,
    onFinish: (result: MinigameResult) => void
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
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

    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    this.canvas.addEventListener('pointermove', this.boundPointerMove);
    this.canvas.addEventListener('pointerdown', this.boundPointerDown);

    this.initGame();
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    this.canvas.removeEventListener('pointermove', this.boundPointerMove);
    this.canvas.removeEventListener('pointerdown', this.boundPointerDown);
  }

  private initGame(): void {
    this.score = 0;
    this.particles = [];
    if (this.minigameId === 'rune_catch') {
      this.timeLeft = 20;
      this.petX = this.width / 2;
      this.petY = this.height - 46;
      this.petTargetX = this.petX;
      this.fallingItems = [];
      this.spawnTimer = 0.25;
      this.streak = 0;
    } else if (this.minigameId === 'astral_dance') {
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

  private startDanceRound(round: number): void {
    this.danceRound = round;
    const len = 2 + round; // Round 1: 3, Round 2: 4, Round 3: 5
    this.danceSequence = [];
    for (let i = 0; i < len; i++) {
      this.danceSequence.push(Math.floor(Math.random() * 4));
    }
    this.dancePhase = 'showing';
    this.danceShowIdx = 0;
    this.danceShowTimer = 0.55;
    this.danceInputIdx = 0;
    this.danceBanner = `Round ${round}/3 — Watch the sequence!`;
    this.petTargetX = this.width / 2;
    this.petTargetY = this.height / 2 + 12;
  }

  private getCanvasCoords(e: PointerEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * this.width,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * this.height,
    };
  }

  private handleKeyDown(e: KeyboardEvent): void {
    this.keys.add(e.code);
    if (this.minigameId === 'astral_dance' && this.dancePhase === 'input') {
      if (e.code === 'Digit1') this.triggerDanceOrb(0);
      else if (e.code === 'Digit2') this.triggerDanceOrb(1);
      else if (e.code === 'Digit3') this.triggerDanceOrb(2);
      else if (e.code === 'Digit4') this.triggerDanceOrb(3);
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.minigameId === 'rune_catch') {
      const pos = this.getCanvasCoords(e);
      this.petTargetX = Math.max(32, Math.min(this.width - 32, pos.x));
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.finished) return;
    const pos = this.getCanvasCoords(e);

    if (this.minigameId === 'rune_catch') {
      this.petTargetX = Math.max(32, Math.min(this.width - 32, pos.x));
    } else if (this.minigameId === 'astral_dance' && this.dancePhase === 'input') {
      for (let i = 0; i < this.danceOrbs.length; i++) {
        const orb = this.danceOrbs[i];
        if (Math.hypot(pos.x - orb.x, pos.y - orb.y) <= 44) {
          this.triggerDanceOrb(i);
          break;
        }
      }
    } else if (this.minigameId === 'target_dash') {
      this.handleDashTap(pos.x, pos.y);
    }
  }

  private triggerDanceOrb(orbIdx: number): void {
    const orb = this.danceOrbs[orbIdx];
    orb.flash = 0.45;
    this.petTargetX = orb.x;
    this.petTargetY = orb.y;

    if (this.danceSequence[this.danceInputIdx] === orbIdx) {
      this.score += 22;
      this.spawnParticles(orb.x, orb.y, orb.color, 14);
      this.onSfx('shard_pickup');
      this.danceInputIdx++;
      if (this.danceInputIdx >= this.danceSequence.length) {
        this.score += 35 * this.danceRound;
        this.onSfx('level_up');
        if (this.danceRound >= 3) {
          this.score += Math.round(this.timeLeft * 2);
          this.finishGame();
        } else {
          this.dancePhase = 'success';
          this.danceBanner = 'Magnificent! Next round...';
          this.danceShowTimer = 0.85;
        }
      }
    } else {
      this.danceMistakes++;
      this.score = Math.max(0, this.score - 15);
      this.spawnParticles(orb.x, orb.y, '#ef4444', 14);
      this.onSfx('hit_impact');
      this.danceBanner = 'Oops! Watch closely again...';
      this.dancePhase = 'showing';
      this.danceShowIdx = 0;
      this.danceShowTimer = 0.75;
      this.danceInputIdx = 0;
    }
  }

  private handleDashTap(x: number, y: number): void {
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
      // Add dash trail from current pet pos to target
      for (let s = 0; s < 6; s++) {
        const f = s / 6;
        this.dashTrail.push({
          x: this.petX + (t.x - this.petX) * f,
          y: this.petY + (t.y - this.petY) * f,
          alpha: 0.9 - f * 0.4,
        });
      }
      this.petX = t.x;
      this.petY = t.y;
      this.petTargetX = t.x;
      this.petTargetY = t.y;

      if (t.isMine) {
        this.score = Math.max(0, this.score - 20);
        this.spawnParticles(t.x, t.y, '#ef4444', 18);
        this.onSfx('hit_impact');
      } else {
        const speedBonus = Math.round((t.life / t.maxLife) * 12);
        this.score += 18 + speedBonus;
        this.spawnParticles(t.x, t.y, t.color, 18);
        this.onSfx('shard_pickup');
      }
    } else {
      // Gentle fly toward tap
      this.petTargetX = Math.max(28, Math.min(this.width - 28, x));
      this.petTargetY = Math.max(54, Math.min(this.height - 28, y));
    }
  }

  private spawnParticles(x: number, y: number, color: string, count: number): void {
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
        size: 2.5 + Math.random() * 3.5,
      });
    }
  }

  private loop(now: number): void {
    if (this.disposed) return;
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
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

  private update(dt: number): void {
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (this.timeLeft <= 0) {
      this.finishGame();
      return;
    }

    // Update particles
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

    if (this.minigameId === 'rune_catch') {
      this.updateRuneCatch(dt);
    } else if (this.minigameId === 'astral_dance') {
      this.updateAstralDance(dt);
    } else {
      this.updateTargetDash(dt);
    }
  }

  private updateRuneCatch(dt: number): void {
    const moveSpd = 340;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) {
      this.petTargetX = Math.max(32, this.petTargetX - moveSpd * dt);
    }
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) {
      this.petTargetX = Math.min(this.width - 32, this.petTargetX + moveSpd * dt);
    }
    this.petX += (this.petTargetX - this.petX) * Math.min(1, dt * 15);

    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 0.42 + Math.random() * 0.28;
      const roll = Math.random();
      const kind = roll < 0.24 ? 'hazard' : roll < 0.42 ? 'gold' : 'rune';
      const colors = ['#4cc9f0', '#4ade80', '#b366ff', '#ff6b35'];
      this.fallingItems.push({
        x: 34 + Math.random() * (this.width - 68),
        y: -18,
        vy: kind === 'gold' ? 175 : kind === 'hazard' ? 155 : 135 + Math.random() * 40,
        r: kind === 'gold' ? 14 : 16,
        kind,
        color: kind === 'hazard' ? '#ef4444' : kind === 'gold' ? '#f4cc6c' : colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI * 2,
      });
    }

    for (let i = this.fallingItems.length - 1; i >= 0; i--) {
      const it = this.fallingItems[i];
      it.y += it.vy * dt;
      it.rot += dt * 2.5;

      const dist = Math.hypot(it.x - this.petX, it.y - this.petY);
      if (dist < it.r + 24) {
        if (it.kind === 'hazard') {
          this.streak = 0;
          this.score = Math.max(0, this.score - 15);
          this.spawnParticles(it.x, it.y, '#ef4444', 16);
          this.onSfx('hit_impact');
        } else {
          this.streak++;
          const base = it.kind === 'gold' ? 24 : 12;
          const bonus = Math.min(18, Math.floor(this.streak / 2) * 3);
          this.score += base + bonus;
          this.spawnParticles(it.x, it.y, it.color, 14);
          this.onSfx('shard_pickup');
        }
        this.fallingItems.splice(i, 1);
      } else if (it.y > this.height + 24) {
        this.fallingItems.splice(i, 1);
      }
    }
  }

  private updateAstralDance(dt: number): void {
    this.petX += (this.petTargetX - this.petX) * Math.min(1, dt * 10);
    this.petY += (this.petTargetY - this.petY) * Math.min(1, dt * 10);

    for (const orb of this.danceOrbs) {
      if (orb.flash > 0) orb.flash = Math.max(0, orb.flash - dt);
    }

    if (this.dancePhase === 'showing') {
      this.danceShowTimer -= dt;
      if (this.danceShowTimer <= 0) {
        if (this.danceShowIdx < this.danceSequence.length) {
          const orbIdx = this.danceSequence[this.danceShowIdx];
          const orb = this.danceOrbs[orbIdx];
          orb.flash = 0.5;
          this.petTargetX = orb.x;
          this.petTargetY = orb.y;
          this.spawnParticles(orb.x, orb.y, orb.color, 10);
          this.onSfx('card_draw');
          this.danceShowIdx++;
          this.danceShowTimer = 0.62;
        } else {
          this.dancePhase = 'input';
          this.danceBanner = `Round ${this.danceRound}/3 — Your turn! Mirror the runes!`;
          this.petTargetX = this.width / 2;
          this.petTargetY = this.height / 2 + 12;
        }
      }
    } else if (this.dancePhase === 'success') {
      this.danceShowTimer -= dt;
      if (this.danceShowTimer <= 0) {
        this.startDanceRound(this.danceRound + 1);
      }
    }
  }

  private updateTargetDash(dt: number): void {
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
      const colors = ['#4cc9f0', '#f4cc6c', '#4ade80', '#b366ff'];
      this.dashTargets.push({
        x: 48 + Math.random() * (this.width - 96),
        y: 66 + Math.random() * (this.height - 108),
        r: isMine ? 20 : 24,
        life: isMine ? 2.4 : 2.6,
        maxLife: isMine ? 2.4 : 2.6,
        isMine,
        color: isMine ? '#ef4444' : colors[Math.floor(Math.random() * colors.length)],
      });
    }

    for (let i = this.dashTargets.length - 1; i >= 0; i--) {
      this.dashTargets[i].life -= dt;
      if (this.dashTargets[i].life <= 0) {
        this.dashTargets.splice(i, 1);
      }
    }
  }

  private finishGame(): void {
    if (this.finished) return;
    this.finished = true;
    const meta = PET_MINIGAMES.find((m) => m.id === this.minigameId)!;

    let rank: MinigameRank = 'Bronze';
    let multiplier = 1.0;
    if (this.minigameId === 'rune_catch') {
      if (this.score >= 210) { rank = 'Gold'; multiplier = 1.85; }
      else if (this.score >= 115) { rank = 'Silver'; multiplier = 1.4; }
    } else if (this.minigameId === 'astral_dance') {
      if (this.score >= 340) { rank = 'Gold'; multiplier = 1.85; }
      else if (this.score >= 180) { rank = 'Silver'; multiplier = 1.4; }
    } else {
      if (this.score >= 195) { rank = 'Gold'; multiplier = 1.85; }
      else if (this.score >= 105) { rank = 'Silver'; multiplier = 1.4; }
    }

    this.onSfx('quest_complete');
    this.onFinish({
      minigameId: this.minigameId,
      score: this.score,
      rank,
      multiplier,
      statFocus: meta.statFocus,
    });
  }

  private render(): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // Night-sky sanctuary backdrop
    const grad = ctx.createLinearGradient(0, 0, 0, this.height);
    grad.addColorStop(0, '#171130');
    grad.addColorStop(1, '#251c48');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Decorative arcane ring in background
    ctx.save();
    ctx.strokeStyle = 'rgba(244, 204, 108, 0.14)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(this.width / 2, this.height / 2 + 12, 118, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(this.width / 2, this.height / 2 + 12, 74, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    if (this.minigameId === 'rune_catch') {
      for (const it of this.fallingItems) {
        ctx.save();
        ctx.translate(it.x, it.y);
        ctx.rotate(it.rot);
        ctx.fillStyle = it.color;
        ctx.shadowColor = it.color;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        if (it.kind === 'hazard') {
          for (let k = 0; k < 8; k++) {
            const rad = k % 2 === 0 ? it.r : it.r * 0.48;
            const a = (k / 8) * Math.PI * 2;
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
    } else if (this.minigameId === 'astral_dance') {
      for (const orb of this.danceOrbs) {
        ctx.save();
        const lit = orb.flash > 0;
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, lit ? 38 : 32, 0, Math.PI * 2);
        ctx.fillStyle = lit ? orb.color : 'rgba(20, 16, 40, 0.85)';
        ctx.shadowColor = orb.color;
        ctx.shadowBlur = lit ? 24 : 8;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = orb.color;
        ctx.stroke();

        ctx.fillStyle = lit ? '#100d1d' : '#f8f4e8';
        ctx.font = 'bold 20px Spectral, Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(orb.label, orb.x, orb.y);
        ctx.restore();
      }

      // Dance phase banner
      ctx.fillStyle = '#f4cc6c';
      ctx.font = 'bold 16px Spectral, Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText(this.danceBanner, this.width / 2, 56);
    } else if (this.minigameId === 'target_dash') {
      // Dash trail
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
        ctx.fillStyle = t.isMine ? 'rgba(185, 28, 28, 0.78)' : 'rgba(24, 20, 48, 0.85)';
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = t.color;
        ctx.shadowColor = t.color;
        ctx.shadowBlur = 14;
        ctx.stroke();

        // Shrinking timer ring
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.r + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
        ctx.strokeStyle = t.isMine ? '#fca5a5' : '#fff3c4';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.fillStyle = '#fff';
        ctx.font = 'bold 15px Spectral, Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(t.isMine ? '✕' : '✦', t.x, t.y);
        ctx.restore();
      }
    }

    // Draw Familiar (Lumi)
    this.drawFamiliar(ctx, this.petX, this.petY);

    // Draw Particles
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Top HUD bar inside canvas
    ctx.fillStyle = 'rgba(10, 8, 22, 0.72)';
    ctx.fillRect(0, 0, this.width, 36);
    ctx.fillStyle = '#f4cc6c';
    ctx.font = 'bold 16px Spectral, Georgia, serif';
    ctx.textAlign = 'left';
    ctx.fillText(`${this.petName} · Score: ${this.score}`, 14, 23);

    ctx.textAlign = 'right';
    ctx.fillStyle = this.timeLeft <= 5 ? '#f87171' : '#e2e8f0';
    ctx.fillText(`Time: ${Math.ceil(this.timeLeft)}s`, this.width - 14, 23);
  }

  private drawFamiliar(ctx: CanvasRenderingContext2D, x: number, y: number): void {
    const bob = Math.sin(this.animTime * 8) * 3;
    const flap = Math.sin(this.animTime * 16) * 0.45;

    ctx.save();
    ctx.translate(x, y + bob);

    // Wings
    ctx.fillStyle = 'rgba(125, 211, 252, 0.85)';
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

    // Glowing body
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 16;
    const bodyGrad = ctx.createRadialGradient(-4, -4, 3, 0, 0, 17);
    bodyGrad.addColorStop(0, '#e0f2fe');
    bodyGrad.addColorStop(0.55, '#38bdf8');
    bodyGrad.addColorStop(1, '#1d4ed8');
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 16, 0, Math.PI * 2);
    ctx.fill();

    // Eyes
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-5, -2, 2.5, 0, Math.PI * 2);
    ctx.arc(5, -2, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(-4.2, -3, 1, 0, Math.PI * 2);
    ctx.arc(5.8, -3, 1, 0, Math.PI * 2);
    ctx.fill();

    // Golden crown gem
    ctx.fillStyle = '#f4cc6c';
    ctx.beginPath();
    ctx.moveTo(0, -22);
    ctx.lineTo(4, -14);
    ctx.lineTo(-4, -14);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }
}
