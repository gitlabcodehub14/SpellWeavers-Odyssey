import * as THREE from 'three';
import { SchoolId } from './types';

interface AuraPalette {
  index: number;
  primary: THREE.Color;
  secondary: THREE.Color;
  light: THREE.Color;
}

const AURA_PALETTES: Record<SchoolId, AuraPalette> = {
  ember: {
    index: 0,
    primary: new THREE.Color('#ff4814'),
    secondary: new THREE.Color('#ffbe2e'),
    light: new THREE.Color('#ff6b24'),
  },
  frost: {
    index: 1,
    primary: new THREE.Color('#00a8f3'),
    secondary: new THREE.Color('#a5f3fc'),
    light: new THREE.Color('#38bdf8'),
  },
  tempest: {
    index: 2,
    primary: new THREE.Color('#9333ea'),
    secondary: new THREE.Color('#38bdf8'),
    light: new THREE.Color('#a855f7'),
  },
  verdant: {
    index: 3,
    primary: new THREE.Color('#16a34a'),
    secondary: new THREE.Color('#a3e635'),
    light: new THREE.Color('#22c55e'),
  },
  astral: {
    index: 4,
    primary: new THREE.Color('#eab308'),
    secondary: new THREE.Color('#a855f7'),
    light: new THREE.Color('#f4cc6c'),
  },
};

interface AuraParticle {
  angle: number;
  radius: number;
  height: number;
  speed: number;
  orbitSpeed: number;
  phase: number;
  life: number;
  maxLife: number;
  size: number;
  mix: number;
  seed: number;
}

const PARTICLE_COUNT = 56;

export class ElementalAuraSystem {
  public readonly root = new THREE.Group();

  private activeSchool: SchoolId = 'ember';
  private surgeSchool: SchoolId = 'ember';
  private castBoost = 0;
  private transitionPulse = 0;
  private time = 0;

  // Permanent soft point light (kept visible=true so WebGL2 active light count never changes)
  private auraLight: THREE.PointLight;

  // Ground glowing elemental sigil ring
  private groundSigil: THREE.Mesh;
  private groundMat: THREE.ShaderMaterial;

  // Swirling translucent elemental energy veil around torso
  private veilMesh: THREE.Mesh;
  private veilMat: THREE.ShaderMaterial;

  // Pre-allocated GPU point particle cloud (zero per-frame allocations)
  private points: THREE.Points;
  private pointsGeo: THREE.BufferGeometry;
  private pointsMat: THREE.ShaderMaterial;
  private positions: Float32Array;
  private sizes: Float32Array;
  private alphas: Float32Array;
  private mixes: Float32Array;
  private particles: AuraParticle[] = [];

  // Reusable scratch colors to avoid GC pressure
  private curPrimary = new THREE.Color('#ff4814');
  private curSecondary = new THREE.Color('#ffbe2e');
  private curLight = new THREE.Color('#ff6b24');
  private targetPrimary = new THREE.Color('#ff4814');
  private targetSecondary = new THREE.Color('#ffbe2e');
  private targetLight = new THREE.Color('#ff6b24');

  constructor(initialSchool: SchoolId = 'ember') {
    this.root.name = 'WizardElementalAura';

    // 1. Soft elemental PointLight illuminating the wizard's robes & nearby ground
    this.auraLight = new THREE.PointLight(0xff6b24, 1.5, 6.8, 2);
    this.auraLight.position.set(0, 1.15, 0);
    this.auraLight.castShadow = false;
    this.root.add(this.auraLight);

    // 2. Ground glowing arcane sigil ring (custom shader tailored per school)
    const groundGeo = new THREE.PlaneGeometry(2.85, 2.85);
    groundGeo.rotateX(-Math.PI / 2);
    this.groundMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      uniforms: {
        uTime: { value: 0 },
        uPrimary: { value: this.curPrimary.clone() },
        uSecondary: { value: this.curSecondary.clone() },
        uSchool: { value: 0 },
        uIntensity: { value: 1.0 },
        uCastBoost: { value: 0.0 },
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

        float sq(float v) { return v * v; }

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
            // 0: EMBER — Flickering flame corona & rising heat tongues
            float wave = 0.045 * sin(ang * 7.0 - uTime * 5.2) + 0.028 * cos(ang * 11.0 + uTime * 6.8);
            float mainRing = exp(-sq((r - (0.64 + wave)) * 13.0));
            float innerRing = exp(-sq((r - (0.42 - wave * 0.6)) * 16.0)) * 0.6;
            float tongues = smoothstep(0.35, 0.95, sin(ang * 6.0 + uTime * 3.4) * 0.5 + 0.5) * smoothstep(0.95, 0.45, r) * 0.38;
            ringPattern = mainRing + innerRing + tongues;
            accentMix = clamp(mainRing * 0.65 + 0.15, 0.0, 1.0);
          } else if (uSchool < 1.5) {
            // 1: FROST — 6-pointed hexagonal snowflake crystal ring
            float rot = ang + uTime * 0.45;
            float hex = abs(cos(rot * 3.0));
            float crystalR = 0.62 + 0.09 * pow(max(hex, 1e-4), 2.5);
            float mainRing = exp(-sq((r - crystalR) * 18.0));
            float innerHex = exp(-sq((r - (0.38 + 0.04 * hex)) * 20.0)) * 0.65;
            float spokes = pow(max(abs(cos(rot * 3.0)), 1e-4), 18.0) * smoothstep(0.18, 0.36, r) * smoothstep(0.78, 0.58, r) * 0.85;
            ringPattern = mainRing + innerHex + spokes;
            accentMix = clamp(spokes + mainRing * 0.45, 0.0, 1.0);
          } else if (uSchool < 2.5) {
            // 2: TEMPEST — Jagged high-frequency crackling storm arcs
            float jitter = sin(ang * 14.0 + floor(uTime * 16.0) * 1.7) * 0.055 + cos(ang * 23.0 - uTime * 14.0) * 0.03;
            float mainRing = exp(-sq((r - (0.64 + jitter)) * 18.0));
            float arc2 = exp(-sq((r - (0.48 - jitter * 1.15)) * 22.0)) * (0.45 + 0.55 * step(0.15, sin(uTime * 22.0 + ang * 3.0)));
            float flash = 0.82 + 0.25 * sin(uTime * 24.0);
            ringPattern = (mainRing + arc2) * flash;
            accentMix = clamp(arc2 * 0.9 + 0.15, 0.0, 1.0);
          } else if (uSchool < 3.5) {
            // 3: VERDANT — Flowing 5-petal botanical swirl & emerald dew halo
            float rot = ang - uTime * 0.65;
            float petal = 0.08 * sin(rot * 5.0);
            float mainRing = exp(-sq((r - (0.62 + petal)) * 14.0));
            float vine = exp(-sq((r - (0.44 - petal * 0.7)) * 16.0)) * 0.68;
            float dew = pow(max(0.5 + 0.5 * sin(rot * 5.0 + 1.57), 1e-4), 8.0) * exp(-sq((r - 0.72) * 14.0)) * 0.85;
            ringPattern = mainRing + vine + dew;
            accentMix = clamp(dew + vine * 0.4, 0.0, 1.0);
          } else {
            // 4: ASTRAL — Counter-rotating celestial compass & 8-pointed starlight rays
            float rotA = ang + uTime * 0.7;
            float rotB = ang - uTime * 0.95;
            float outerRing = exp(-sq((r - 0.68) * 19.0));
            float innerRing = exp(-sq((r - 0.46) * 20.0)) * 0.75;
            float starRays = pow(max(abs(cos(rotA * 4.0)), 1e-4), 14.0) * smoothstep(0.15, 0.42, r) * smoothstep(0.84, 0.56, r) * 0.9;
            float runes = smoothstep(0.3, 0.8, sin(rotB * 12.0)) * exp(-sq((r - 0.57) * 16.0)) * 0.7;
            ringPattern = outerRing + innerRing + starRays + runes;
            accentMix = clamp(runes * 0.85 + outerRing * 0.25, 0.0, 1.0);
          }

          // Expanding shockwave ring during spell cast boost
          float castWave = uCastBoost * exp(-sq((r - (1.0 - uCastBoost * 0.85)) * 12.0)) * 0.95;

          float edgeFade = smoothstep(1.0, 0.78, r);
          float alpha = (softDisc + ringPattern * 0.78 + castWave) * edgeFade * pulse * boost * uIntensity * 0.82;
          vec3 col = mix(uPrimary, uSecondary, accentMix) * (1.28 + uCastBoost * 0.55);

          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
        }
      `,
    });
    this.groundSigil = new THREE.Mesh(groundGeo, this.groundMat);
    this.groundSigil.position.y = 0.065;
    this.groundSigil.renderOrder = 2;
    this.groundSigil.frustumCulled = false;
    this.root.add(this.groundSigil);

    // 3. Swirling translucent elemental energy veil around the wizard's torso
    const veilGeo = new THREE.CylinderGeometry(0.84, 1.06, 1.75, 28, 1, true);
    this.veilMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: {
        uTime: { value: 0 },
        uPrimary: { value: this.curPrimary.clone() },
        uSecondary: { value: this.curSecondary.clone() },
        uSchool: { value: 0 },
        uIntensity: { value: 1.0 },
        uCastBoost: { value: 0.0 },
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
            float bolt = pow(max(1.0 - s1, 1e-4), 5.0);
            float strobe = 0.65 + 0.35 * sin(uTime * 20.0 + ang * 2.0);
            ribbon = bolt * strobe * 1.35;
          } else if (uSchool < 3.5) {
            // Verdant: graceful intertwining upward vines/wisps
            float s1 = sin(ang * 2.0 - y * 6.0 - uTime * 2.4);
            float s2 = sin(ang * 3.0 + y * 5.0 - uTime * 1.9);
            ribbon = smoothstep(0.3, 0.95, (s1 * 0.55 + s2 * 0.45) * 0.5 + 0.5);
          } else {
            // Astral: dual counter-spiraling starlight ribbons
            float s1 = pow(max(0.5 + 0.5 * sin(ang * 2.0 - y * 7.0 - uTime * 2.8), 1e-4), 3.0);
            float s2 = pow(max(0.5 + 0.5 * sin(ang * 3.0 + y * 6.0 + uTime * 2.2), 1e-4), 3.0);
            ribbon = (s1 + s2) * 0.72;
          }

          float baseOp = 0.16 + uCastBoost * 0.38;
          float alpha = ribbon * verticalFade * baseOp * uIntensity;
          vec3 col = mix(uPrimary, uSecondary, clamp(y * 0.7 + uCastBoost * 0.25, 0.0, 1.0)) * (1.22 + uCastBoost * 0.65);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.75));
        }
      `,
    });
    this.veilMesh = new THREE.Mesh(veilGeo, this.veilMat);
    this.veilMesh.position.y = 0.92;
    this.veilMesh.renderOrder = 3;
    this.veilMesh.frustumCulled = false;
    this.root.add(this.veilMesh);

    // 4. Pre-allocated GPU Particle Cloud (56 elemental motes)
    this.positions = new Float32Array(PARTICLE_COUNT * 3);
    this.sizes = new Float32Array(PARTICLE_COUNT);
    this.alphas = new Float32Array(PARTICLE_COUNT);
    this.mixes = new Float32Array(PARTICLE_COUNT);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      this.particles.push(this.createInitialParticle(i));
    }

    this.pointsGeo = new THREE.BufferGeometry();
    this.pointsGeo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.pointsGeo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    this.pointsGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    this.pointsGeo.setAttribute('aMix', new THREE.BufferAttribute(this.mixes, 1));

    this.pointsMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uPrimary: { value: this.curPrimary.clone() },
        uSecondary: { value: this.curSecondary.clone() },
        uSchool: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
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
      `,
    });

    this.points = new THREE.Points(this.pointsGeo, this.pointsMat);
    this.points.renderOrder = 4;
    this.points.frustumCulled = false;
    this.root.add(this.points);

    this.setSchool(initialSchool, false);
    this.update(0.016, 'title', 0, 0);
  }

  private createInitialParticle(index: number): AuraParticle {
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
      seed: Math.random() * 100,
    };
  }

  private respawnParticle(p: AuraParticle): void {
    p.life = 0;
    p.maxLife = 1.1 + Math.random() * 1.35;
    p.angle = Math.random() * Math.PI * 2;
    p.phase = Math.random() * Math.PI * 2;
    p.mix = Math.random();
    p.size = 0.6 + Math.random() * 0.7;

    if (this.activeSchool === 'ember') {
      p.radius = 0.35 + Math.random() * 0.68;
      p.height = 0.08 + Math.random() * 0.35;
      p.speed = 1.15 + Math.random() * 1.05;
      p.orbitSpeed = (0.45 + Math.random() * 0.8) * (Math.random() < 0.5 ? 1 : -1);
    } else if (this.activeSchool === 'frost') {
      p.radius = 0.48 + Math.random() * 0.85;
      p.height = 1.65 + Math.random() * 0.95;
      p.speed = 0.42 + Math.random() * 0.45;
      p.orbitSpeed = 0.55 + Math.random() * 0.55;
    } else if (this.activeSchool === 'tempest') {
      p.radius = 0.42 + Math.random() * 0.78;
      p.height = 0.35 + Math.random() * 1.75;
      p.speed = 1.4 + Math.random() * 1.5;
      p.orbitSpeed = (2.2 + Math.random() * 2.4) * (Math.random() < 0.5 ? 1 : -1);
      p.maxLife = 0.55 + Math.random() * 0.65;
    } else if (this.activeSchool === 'verdant') {
      p.radius = 0.48 + Math.random() * 0.72;
      p.height = 0.15 + Math.random() * 0.55;
      p.speed = 0.62 + Math.random() * 0.55;
      p.orbitSpeed = 0.95 + Math.random() * 0.85;
    } else {
      // Astral: dual celestial rings
      p.radius = 0.65 + Math.random() * 0.55;
      p.height = 0.85 + Math.random() * 0.85;
      p.speed = 0.5 + Math.random() * 0.5;
      p.orbitSpeed = (1.1 + Math.random() * 0.9) * (Math.random() < 0.5 ? 1 : -1);
    }
  }

  public setSchool(school: SchoolId, triggerPulse = false): void {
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
      // Scatter particles immediately into the new school's signature layout
      for (let i = 0; i < this.particles.length; i++) {
        this.respawnParticle(this.particles[i]);
        this.particles[i].life = Math.random() * this.particles[i].maxLife * 0.75;
      }
    }
  }

  public triggerCastSurge(castSchool: SchoolId, intensity = 1.0): void {
    this.surgeSchool = castSchool;
    this.castBoost = Math.max(this.castBoost, Math.min(1.25, intensity));
  }

  public getSchool(): SchoolId {
    return this.activeSchool;
  }

  public update(
    dt: number,
    mode: 'title' | 'playing' | 'battle' | 'gameover',
    riderHeightOffset = 0,
    moveSpeed = 0
  ): void {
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

    // Blend smoothly toward active school, or flash cast spell's school during cast surge
    const surgeMix = this.castBoost > 0.05 ? Math.min(1, this.castBoost * 1.1) : 0;
    this.targetPrimary.copy(activePal.primary).lerp(surgePal.primary, surgeMix);
    this.targetSecondary.copy(activePal.secondary).lerp(surgePal.secondary, surgeMix);
    this.targetLight.copy(activePal.light).lerp(surgePal.light, surgeMix);

    const colorLerp = Math.min(1, dt * 10);
    this.curPrimary.lerp(this.targetPrimary, colorLerp);
    this.curSecondary.lerp(this.targetSecondary, colorLerp);
    this.curLight.lerp(this.targetLight, colorLerp);

    const modeMult = mode === 'battle' ? 1.2 : mode === 'title' ? 1.14 : 1.0;
    const schoolIdx = surgeMix > 0.45 ? surgePal.index : activePal.index;

    // Update PointLight
    const flicker =
      this.activeSchool === 'tempest'
        ? 0.85 + 0.35 * Math.sin(this.time * 24)
        : this.activeSchool === 'ember'
          ? 0.92 + 0.16 * Math.sin(this.time * 9.5)
          : 0.95 + 0.1 * Math.sin(this.time * 3.2);
    this.auraLight.color.copy(this.curLight);
    this.auraLight.intensity = (1.45 * modeMult + totalBoost * 2.5) * flicker;
    this.auraLight.position.y = 1.15 + riderHeightOffset;

    // Update Ground Sigil (stays grounded on y=0.065)
    this.groundSigil.position.y = 0.065;
    const ringScale = 1.0 + totalBoost * 0.24 + (riderHeightOffset > 0.1 ? 0.16 : 0);
    this.groundSigil.scale.setScalar(ringScale);
    this.groundMat.uniforms.uTime.value = this.time;
    this.groundMat.uniforms.uPrimary.value.copy(this.curPrimary);
    this.groundMat.uniforms.uSecondary.value.copy(this.curSecondary);
    this.groundMat.uniforms.uSchool.value = schoolIdx;
    this.groundMat.uniforms.uIntensity.value = modeMult;
    this.groundMat.uniforms.uCastBoost.value = totalBoost;

    // Update Energy Veil (follows wizard torso height)
    this.veilMesh.position.y = 0.92 + riderHeightOffset;
    const veilScale = 1.0 + totalBoost * 0.18;
    this.veilMesh.scale.set(veilScale, 1.0 + totalBoost * 0.12, veilScale);
    this.veilMat.uniforms.uTime.value = this.time;
    this.veilMat.uniforms.uPrimary.value.copy(this.curPrimary);
    this.veilMat.uniforms.uSecondary.value.copy(this.curSecondary);
    this.veilMat.uniforms.uSchool.value = schoolIdx;
    this.veilMat.uniforms.uIntensity.value = modeMult;
    this.veilMat.uniforms.uCastBoost.value = totalBoost;

    // Update Elemental Particles
    this.pointsMat.uniforms.uPrimary.value.copy(this.curPrimary);
    this.pointsMat.uniforms.uSecondary.value.copy(this.curSecondary);
    this.pointsMat.uniforms.uSchool.value = schoolIdx;

    const speedBoost = 1.0 + totalBoost * 1.65 + Math.min(0.45, moveSpeed * 0.04);
    const visualSchool = surgeMix > 0.45 ? this.surgeSchool : this.activeSchool;

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const p = this.particles[i];
      p.life += dt * (1.0 + totalBoost * 0.6);
      if (p.life >= p.maxLife) {
        this.respawnParticle(p);
      }

      const tNorm = p.life / p.maxLife;
      const env = Math.sin(tNorm * Math.PI); // Smooth fade-in and fade-out
      let x = 0;
      let y = 0;
      let z = 0;
      let alpha = env * (0.72 + totalBoost * 0.28);
      let size = p.size * (0.8 + totalBoost * 0.45);
      let mixVal = p.mix;

      if (visualSchool === 'ember') {
        // Warm rising embers with buoyant thermal flicker
        p.height += p.speed * speedBoost * dt;
        p.angle += p.orbitSpeed * dt;
        const r = p.radius * (1.0 - tNorm * 0.22) + Math.sin(this.time * 7.5 + p.phase) * 0.09;
        x = Math.cos(p.angle) * r;
        z = Math.sin(p.angle) * r;
        y = p.height + riderHeightOffset;
        size *= 1.15 - tNorm * 0.55;
        mixVal = Math.max(0, 1.0 - tNorm * 1.15); // Bright gold-white at base -> deep orange higher up
      } else if (visualSchool === 'frost') {
        // Cool drifting frost motes & icy crystals gently swirling downward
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
      } else if (visualSchool === 'tempest') {
        // Crackling electric sparks with fast erratic orbital zips & micro-jumps
        p.angle += p.orbitSpeed * speedBoost * dt;
        const snap = Math.floor(this.time * 18 + p.seed);
        const jitterX = Math.sin(snap * 12.9898) * 0.16;
        const jitterY = Math.cos(snap * 78.233) * 0.16;
        const jitterZ = Math.sin(snap * 39.425) * 0.16;
        const r = p.radius * (0.9 + totalBoost * 0.28);
        x = Math.cos(p.angle) * r + jitterX;
        z = Math.sin(p.angle) * r + jitterZ;
        y = p.height + Math.sin(this.time * 9 + p.phase) * 0.2 + jitterY + riderHeightOffset;
        const strobe = Math.sin(this.time * 28 + p.seed) > -0.25 ? 1.0 : 0.22;
        alpha *= strobe;
        size *= 0.85 + 0.45 * strobe;
        mixVal = strobe > 0.5 ? 0.85 : 0.15;
      } else if (visualSchool === 'verdant') {
        // Verdant floating wisps drifting in graceful helical/figure-8 orbits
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
        // Astral: dual counter-orbiting tilted constellation rings of starlight motes
        p.angle += p.orbitSpeed * speedBoost * dt;
        const tilt = i % 2 === 0 ? 0.48 : -0.48;
        const r = p.radius * (1.0 + totalBoost * 0.22);
        const cx = Math.cos(p.angle) * r;
        const cz = Math.sin(p.angle) * r;
        x = cx;
        z = cz;
        y = p.height + cx * tilt + Math.sin(this.time * 2.0 + p.phase) * 0.12 + riderHeightOffset;
        const twinkle = 0.55 + 0.45 * Math.sin(this.time * 8.0 + p.seed);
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

    (this.pointsGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.pointsGeo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.pointsGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    (this.pointsGeo.attributes.aMix as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.groundSigil.geometry.dispose();
    this.groundMat.dispose();
    this.veilMesh.geometry.dispose();
    this.veilMat.dispose();
    this.pointsGeo.dispose();
    this.pointsMat.dispose();
  }
}
