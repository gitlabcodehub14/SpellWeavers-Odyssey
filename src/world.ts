import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  MountId,
  RealmId,
  SpellCardDef,
  WizardCustomization,
} from './types';
import {
  ENEMY_TEMPLATES,
  GEAR_MAP,
  MOUNT_MAP,
  REALM_CONFIGS,
  RealmNpcDef,
  RealmPortalDef,
  SCHOOL_INFO,
} from './data';
import { warmupShaders } from './shaderWarmup';
import { ElementalAuraSystem } from './elementalAura';

export interface RoamingEnemyEntity {
  id: string;
  templateId: string;
  root: THREE.Group;
  homeX: number;
  homeZ: number;
  patrolRadius: number;
  angle: number;
  speed: number;
  defeated: boolean;
  respawnTimer: number;
  aggroRing: THREE.Mesh;
}

export interface WorldPortalEntity {
  def: RealmPortalDef;
  root: THREE.Group;
  vortexMesh: THREE.Object3D | null;
}

export interface WorldNpcEntity {
  def: RealmNpcDef;
  root: THREE.Group;
  markerMesh: THREE.Mesh;
  markerMat: THREE.MeshStandardMaterial;
}

export interface WorldShardEntity {
  id: string;
  root: THREE.Group;
  collected: boolean;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

interface PooledProjectile {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  inUse: boolean;
}

interface SpellProjectile {
  slot: PooledProjectile;
  start: THREE.Vector3;
  end: THREE.Vector3;
  t: number;
  duration: number;
  color: number;
  onImpact: () => void;
}

export class GameWorld {
  public renderer: THREE.WebGLRenderer;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private isMobileViewport: boolean;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private skyMat: THREE.ShaderMaterial;
  private groundMesh: THREE.Mesh;
  private groundTextures: Partial<Record<RealmId, THREE.Texture>> = {};

  // Loaded GLB templates
  private wizardTemplate: THREE.Group | null = null;
  private petTemplate: THREE.Group | null = null;
  private enemyTemplates: Record<string, THREE.Object3D> = {};
  private propTemplates: Record<string, THREE.Object3D> = {};
  private mountTemplates: Record<string, THREE.Object3D> = {};

  // Live actors
  public playerRoot = new THREE.Group();
  private playerModel: THREE.Group | null = null;
  private playerMaterials: Record<string, THREE.MeshStandardMaterial> = {};
  private playerParts: Record<string, THREE.Object3D> = {};
  private playerShadow: THREE.Mesh;
  private playerAura = new ElementalAuraSystem('ember');

  // Mount state
  private mountRoot = new THREE.Group();
  private mountModel: THREE.Object3D | null = null;
  public activeMountId: MountId | null = null;
  private mountPopTimer = 0;
  private mountTrailAccum = 0;
  private stagLegs: Record<string, THREE.Object3D> = {};

  public petRoot = new THREE.Group();
  private petModel: THREE.Group | null = null;
  private petWingL: THREE.Object3D | null = null;
  private petWingR: THREE.Object3D | null = null;

  // Realm dynamic group & GPU resource trackers
  private realmGroup = new THREE.Group();
  private realmDisposables: Array<THREE.BufferGeometry | THREE.Material> = [];
  private scalingBossDisposables: Array<THREE.BufferGeometry | THREE.Material> = [];
  public portals: WorldPortalEntity[] = [];
  public npcs: WorldNpcEntity[] = [];
  public enemies: RoamingEnemyEntity[] = [];
  public shards: WorldShardEntity[] = [];
  public colliders: Array<{ x: number; z: number; r: number }> = [];
  private stormSpireOrbs: THREE.Object3D[] = [];
  private pavilionRing: THREE.Mesh | null = null;
  private pavilionPet: THREE.Object3D | null = null;
  public finalBossAltarPos: THREE.Vector3 | null = null;
  private finalBossSealRing: THREE.Mesh | null = null;

  // Dynamic Scaling Rival Boss entity in the current realm
  public scalingBoss: {
    id: string;
    level: number;
    tier: number;
    root: THREE.Group;
    beacon: THREE.Mesh;
    homeX: number;
    homeZ: number;
    angle: number;
    timeRemaining: number;
  } | null = null;

  // Battle stage (supports 1 or 3 enemies)
  private battleGroup = new THREE.Group();
  private battleEnemyModels: THREE.Object3D[] = [];
  private battleEnemyPositions: THREE.Vector3[] = [new THREE.Vector3(0, 0, -4.5)];
  private battleRingMesh: THREE.Mesh;
  private battleWardMesh: THREE.Mesh;
  private battleEnemyPos = new THREE.Vector3(0, 0, -4.5);
  private battlePlayerPos = new THREE.Vector3(0, 0, 4.5);

  // VFX pools & shared geometries
  private sparkPool: SparkParticle[] = [];
  private projectilePool: PooledProjectile[] = [];
  private activeProjectiles: SpellProjectile[] = [];
  private contactShadowMat: THREE.ShaderMaterial;
  private sharedShadowGeo: THREE.PlaneGeometry;

  // Reusable scratch vectors to eliminate per-frame GC allocations
  private tmpVec1 = new THREE.Vector3();
  private tmpVec2 = new THREE.Vector3();
  private tmpVec3 = new THREE.Vector3();

  // Player physics & camera state
  public playerPos = new THREE.Vector3(0, 0, 12);
  public playerVelY = 0;
  public playerYaw = Math.PI;
  public isGrounded = true;
  public camYaw = 0;
  public camPitch = 0.34;
  private camShake = 0;
  private animTime = 0;
  private playerCastAnim = 0;
  private enemyHitFlash = 0;
  private enemyHitIndex = 0;
  private playerHitFlash = 0;

  public currentRealm: RealmId = 'sunlit_courtyard';

  constructor(canvas: HTMLCanvasElement) {
    this.isMobileViewport = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'default' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobileViewport ? 1.25 : 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xd9c2a3, 36, 95);

    this.camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.2, 240);

    // 3-point world light rig (kept constant for WebGL2 shader stability)
    this.hemiLight = new THREE.HemisphereLight(0xfff3d6, 0x4b5e4a, 1.45);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff0cc, 2.5);
    this.sunLight.position.set(18, 32, 16);
    this.sunLight.castShadow = true;
    const shadowSize = this.isMobileViewport ? 512 : 1024;
    this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 95;
    this.sunLight.shadow.camera.left = -28;
    this.sunLight.shadow.camera.right = 28;
    this.sunLight.shadow.camera.top = 28;
    this.sunLight.shadow.camera.bottom = -28;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0x9ec5ff, 0.65);
    this.rimLight.position.set(-20, 14, -18);
    this.scene.add(this.rimLight);

    // Atmospheric gradient sky dome
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE.Color('#2a5db0') },
        uHorizon: { value: new THREE.Color('#f4c587') },
        uGround: { value: new THREE.Color('#3d4f38') },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(mat3(modelMatrix) * position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldDir;
        void main() {
          float h = clamp(vWorldDir.y, -1.0, 1.0);
          vec3 col = h >= 0.0
            ? mix(uHorizon, uZenith, pow(max(h, 1e-4), 0.55))
            : mix(uHorizon, uGround, pow(max(-h, 1e-4), 0.45));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(140, 24, 16), this.skyMat);
    skyDome.frustumCulled = false;
    this.scene.add(skyDome);

    // Contact shadow shader material + single shared unit geometry
    this.sharedShadowGeo = new THREE.PlaneGeometry(1, 1);
    this.sharedShadowGeo.rotateX(-Math.PI / 2);
    this.contactShadowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      uniforms: { uOpacity: { value: 0.45 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float alpha = (1.0 - smoothstep(0.15, 1.0, d)) * uOpacity;
          gl_FragColor = vec4(0.04, 0.03, 0.08, alpha);
        }
      `,
    });

    // Ground plane
    const groundGeo = new THREE.CircleGeometry(42, 48);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05 });
    this.groundMesh = new THREE.Mesh(groundGeo, groundMat);
    this.groundMesh.receiveShadow = true;
    this.scene.add(this.groundMesh);

    // Player & Pet groups
    this.playerShadow = this.createContactShadow(1.3);
    this.playerRoot.add(this.playerShadow);
    this.playerRoot.add(this.playerAura.root);
    this.playerRoot.add(this.mountRoot);
    this.scene.add(this.playerRoot);
    this.scene.add(this.petRoot);
    this.scene.add(this.realmGroup);

    // Battle Duel Circle group
    this.battleGroup.visible = false;
    const ringGeo = new THREE.RingGeometry(5.6, 6.2, 48);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xf4cc6c,
      emissive: 0xf4cc6c,
      emissiveIntensity: 1.5,
      side: THREE.DoubleSide,
      roughness: 0.3,
    });
    this.battleRingMesh = new THREE.Mesh(ringGeo, ringMat);
    this.battleRingMesh.position.y = 0.05;
    this.battleGroup.add(this.battleRingMesh);

    // Inner rune sigil
    const innerGeo = new THREE.RingGeometry(2.2, 2.4, 32);
    innerGeo.rotateX(-Math.PI / 2);
    const innerMesh = new THREE.Mesh(innerGeo, ringMat);
    innerMesh.position.y = 0.05;
    this.battleGroup.add(innerMesh);

    // Ward shield sphere (shown when player has active player-cast ward)
    const wardGeo = new THREE.SphereGeometry(1.35, 20, 14);
    const wardMat = new THREE.MeshStandardMaterial({
      color: 0x4cc9f0,
      emissive: 0x4cc9f0,
      emissiveIntensity: 1.2,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      roughness: 0.15,
    });
    this.battleWardMesh = new THREE.Mesh(wardGeo, wardMat);
    this.battleWardMesh.position.set(0, 1.15, 0);
    this.battleWardMesh.visible = false;
    this.playerRoot.add(this.battleWardMesh);

    this.scene.add(this.battleGroup);

    // Post-processing composer (selective bloom kept at half resolution)
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(window.innerWidth / 2)), Math.max(1, Math.floor(window.innerHeight / 2))),
      0.28,
      0.42,
      0.9
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    // Pre-allocate lightweight spark particle pool (unlit HDR MeshBasicMaterial triggers bloom cheaply)
    const sparkGeo = new THREE.OctahedronGeometry(0.14, 0);
    for (let i = 0; i < 90; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffaa44,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(sparkGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.sparkPool.push({ mesh, mat, vel: new THREE.Vector3(), life: 0, maxLife: 1 });
    }

    // Pre-allocate spell projectile pool (zero runtime geometry/material allocation in battle)
    const projGeo = new THREE.SphereGeometry(0.32, 12, 10);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffaa44,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(projGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.projectilePool.push({ mesh, mat, inUse: false });
    }
  }

  public async loadAssets(): Promise<void> {
    const gltfLoader = new GLTFLoader();
    const texLoader = new THREE.TextureLoader();

    const [wizGltf, petGltf, enemiesGltf, propsGltf, mountsGltf, tCourt, tWilds, tTempest, tObs] = await Promise.all([
      gltfLoader.loadAsync('assets/models/wizard.glb'),
      gltfLoader.loadAsync('assets/models/pet.glb'),
      gltfLoader.loadAsync('assets/models/enemies.glb'),
      gltfLoader.loadAsync('assets/models/props.glb'),
      gltfLoader.loadAsync('assets/models/mounts.glb'),
      texLoader.loadAsync(REALM_CONFIGS.sunlit_courtyard.texturePath),
      texLoader.loadAsync(REALM_CONFIGS.whispering_wilds.texturePath),
      texLoader.loadAsync(REALM_CONFIGS.tempest_crags.texturePath),
      texLoader.loadAsync(REALM_CONFIGS.obsidian_spire.texturePath),
    ]);

    for (const tex of [tCourt, tWilds, tTempest, tObs]) {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(14, 14);
      tex.anisotropy = 4;
    }
    this.groundTextures.sunlit_courtyard = tCourt;
    this.groundTextures.whispering_wilds = tWilds;
    this.groundTextures.tempest_crags = tTempest;
    this.groundTextures.obsidian_spire = tObs;

    this.wizardTemplate = wizGltf.scene;
    this.petTemplate = petGltf.scene;

    for (const child of enemiesGltf.scene.children) {
      this.enemyTemplates[child.name] = child;
    }
    for (const child of propsGltf.scene.children) {
      this.propTemplates[child.name] = child;
    }
    for (const child of mountsGltf.scene.children) {
      this.mountTemplates[child.name] = child;
    }

    this.setupPlayerAndPet();
    this.loadRealm('sunlit_courtyard', []);

    await warmupShaders({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      composer: this.composer,
      deferredObjects: Object.values(this.mountTemplates),
      textures: [tCourt, tWilds, tTempest, tObs],
    });
  }

  private setupPlayerAndPet(): void {
    if (this.wizardTemplate) {
      this.playerModel = this.wizardTemplate.clone(true);
      this.playerModel.rotation.y = Math.PI;
      this.playerModel.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          const orig = obj.material as THREE.MeshStandardMaterial;
          if (orig && orig.name) {
            if (!this.playerMaterials[orig.name]) {
              this.playerMaterials[orig.name] = orig.clone();
            }
            obj.material = this.playerMaterials[orig.name];
          }
        }
        if (obj.name) {
          this.playerParts[obj.name] = obj;
        }
      });
      this.playerRoot.add(this.playerModel);
    }

    if (this.petTemplate) {
      this.petModel = this.petTemplate.clone(true);
      this.petModel.rotation.y = Math.PI;
      this.petModel.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
        }
        if (obj.name === 'PetWingLPivot') this.petWingL = obj;
        if (obj.name === 'PetWingRPivot') this.petWingR = obj;
      });
      this.petRoot.add(this.petModel);
      this.petRoot.position.set(1.3, 1.3, 12.5);
    }
  }

  public setMountVisual(mountId: MountId | null, silent = false): void {
    const prevId = this.activeMountId;
    this.activeMountId = mountId;

    while (this.mountRoot.children.length > 0) {
      this.mountRoot.remove(this.mountRoot.children[0]);
    }
    this.mountModel = null;
    this.stagLegs = {};

    if (mountId) {
      const def = MOUNT_MAP[mountId];
      const tpl = this.mountTemplates[def.modelName];
      if (tpl) {
        const clone = tpl.clone(true);
        clone.rotation.y = Math.PI;
        this.enableShadows(clone);
        clone.traverse((obj) => {
          if (obj.name === 'StagLegFL' || obj.name === 'StagLegFR' || obj.name === 'StagLegBL' || obj.name === 'StagLegBR') {
            this.stagLegs[obj.name] = obj;
          }
        });
        this.mountModel = clone;
        this.mountRoot.add(clone);
      }
      this.mountRoot.position.set(0, mountId === 'flying_carpet' ? 0.52 : 0, 0);
      this.mountRoot.rotation.set(0, 0, 0);
      this.mountPopTimer = 0.28;
      if (this.playerModel) {
        this.playerModel.position.y = def.riderHeight;
      }
      this.playerShadow.scale.setScalar(mountId === 'astral_stag' ? 1.55 : 1.35);
      if (!silent) {
        this.spawnSparks(this.playerPos.clone().add(new THREE.Vector3(0, 0.9, 0)), def.trailColor, 26);
      }
    } else {
      if (this.playerModel) {
        this.playerModel.position.y = 0;
        this.playerModel.rotation.x = 0;
      }
      this.playerShadow.scale.setScalar(1.0);
      if (!silent && prevId) {
        const prevColor = MOUNT_MAP[prevId]?.trailColor ?? 0xf4cc6c;
        this.spawnSparks(this.playerPos.clone().add(new THREE.Vector3(0, 0.8, 0)), prevColor, 18);
      }
    }
  }

  public applyWizardCustomization(
    custom: WizardCustomization,
    equippedRobeId?: string,
    triggerPulse = false
  ): void {
    const school = SCHOOL_INFO[custom.school];
    this.playerAura.setSchool(custom.school, triggerPulse);
    const robeGear = equippedRobeId ? GEAR_MAP[equippedRobeId] : undefined;
    const robeHex = robeGear?.robeTint || custom.robeColor;

    if (this.playerMaterials.WizardRobeMat) {
      this.playerMaterials.WizardRobeMat.color.set(robeHex);
    }
    if (this.playerMaterials.WizardHoodInnerMat) {
      this.playerMaterials.WizardHoodInnerMat.color.set(robeHex).multiplyScalar(0.16);
    }
    if (this.playerMaterials.WizardSkinMat) {
      this.playerMaterials.WizardSkinMat.color.set(custom.skinColor);
    }
    if (this.playerMaterials.WizardHairMat) {
      this.playerMaterials.WizardHairMat.color.set(custom.hairColor);
    }
    if (this.playerMaterials.StaffOrbMat) {
      this.playerMaterials.StaffOrbMat.color.set(school.color);
      this.playerMaterials.StaffOrbMat.emissive.set(school.color);
      this.playerMaterials.StaffOrbMat.emissiveIntensity = 1.8;
    }

    if (this.playerParts.HatPointed) this.playerParts.HatPointed.visible = custom.hatStyle === 'pointed';
    if (this.playerParts.HatHood) this.playerParts.HatHood.visible = custom.hatStyle === 'hood';
    if (this.playerParts.HatCrown) this.playerParts.HatCrown.visible = custom.hatStyle === 'crown';

    if (this.playerParts.WeaponStaff) {
      this.playerParts.WeaponStaff.visible = custom.weaponStyle === 'staff' || custom.weaponStyle === 'twin';
    }
    if (this.playerParts.WeaponTome) {
      this.playerParts.WeaponTome.visible = custom.weaponStyle === 'tome' || custom.weaponStyle === 'twin';
    }
  }

  public loadRealm(realmId: RealmId, collectedShards: string[]): void {
    this.currentRealm = realmId;
    const cfg = REALM_CONFIGS[realmId];

    // Dispose previously allocated realm geometries & cloned materials before clearing
    this.clearScalingBoss();
    for (const res of this.realmDisposables) {
      res.dispose();
    }
    this.realmDisposables.length = 0;

    // Clear previous realm objects
    while (this.realmGroup.children.length > 0) {
      this.realmGroup.remove(this.realmGroup.children[0]);
    }
    this.portals = [];
    this.npcs = [];
    this.enemies = [];
    this.shards = [];
    this.colliders = [];
    this.stormSpireOrbs = [];
    this.pavilionRing = null;
    this.pavilionPet = null;
    this.finalBossAltarPos = null;
    this.finalBossSealRing = null;

    // Atmosphere & Lighting
    this.skyMat.uniforms.uZenith.value.set(cfg.skyZenith);
    this.skyMat.uniforms.uHorizon.value.set(cfg.skyHorizon);
    this.skyMat.uniforms.uGround.value.set(cfg.skyGround);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.setHex(cfg.fogColor);
    fog.near = cfg.fogNear;
    fog.far = cfg.fogFar;

    this.hemiLight.color.setHex(cfg.hemiSky);
    this.hemiLight.groundColor.setHex(cfg.hemiGround);
    this.hemiLight.intensity = cfg.hemiIntensity;
    this.sunLight.color.setHex(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;

    const gMat = this.groundMesh.material as THREE.MeshStandardMaterial;
    const nextMap = this.groundTextures[realmId] || null;
    const mapPresenceChanged = Boolean(gMat.map) !== Boolean(nextMap);
    gMat.map = nextMap;
    if (mapPresenceChanged) gMat.needsUpdate = true;

    // Central Arcane Fountain (Sunlit Courtyard)
    if (cfg.hasFountain && this.propTemplates.ArcaneFountain) {
      const f = this.propTemplates.ArcaneFountain.clone(true);
      this.enableShadows(f);
      f.position.set(0, 0, 0);
      this.realmGroup.add(f);
      this.colliders.push({ x: 0, z: 0, r: 3.1 });
    }

    // Pet Training Pavilion Landmark (Sunlit Courtyard)
    if (cfg.petPavilionPos) {
      const px = cfg.petPavilionPos.x;
      const pz = cfg.petPavilionPos.z;
      const pavRingGeo = new THREE.RingGeometry(2.8, 3.25, 36);
      pavRingGeo.rotateX(-Math.PI / 2);
      const pavRingMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x38bdf8,
        emissiveIntensity: 1.5,
        side: THREE.DoubleSide,
        roughness: 0.25,
      });
      this.realmDisposables.push(pavRingGeo, pavRingMat);
      this.pavilionRing = new THREE.Mesh(pavRingGeo, pavRingMat);
      this.pavilionRing.position.set(px, 0.05, pz);
      this.realmGroup.add(this.pavilionRing);

      // Four decorative crystal pylons around the Pet Pavilion
      if (this.propTemplates.CrystalCluster) {
        for (let i = 0; i < 4; i++) {
          const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
          const cx = px + Math.cos(ang) * 3.1;
          const cz = pz + Math.sin(ang) * 3.1;
          const cObj = this.propTemplates.CrystalCluster.clone(true);
          cObj.scale.setScalar(0.65);
          cObj.position.set(cx, 0, cz);
          this.enableShadows(cObj);
          this.realmGroup.add(cObj);
        }
      }

      // Hovering demonstration familiar next to Pet Master Rowan
      if (this.petTemplate) {
        const pDemo = this.petTemplate.clone(true);
        pDemo.scale.setScalar(0.95);
        pDemo.position.set(px + 1.35, 1.4, pz + 0.6);
        this.realmGroup.add(pDemo);
        this.pavilionPet = pDemo;
      }
    }

    // Final 4-Realm Cataclysmic Sovereign Boss Altar (Obsidian Spire)
    if (cfg.finalBossPos) {
      const bx = cfg.finalBossPos.x;
      const bz = cfg.finalBossPos.z;
      this.finalBossAltarPos = new THREE.Vector3(bx, 0, bz);

      const sealGeo = new THREE.RingGeometry(3.4, 4.1, 44);
      sealGeo.rotateX(-Math.PI / 2);
      const sealMat = new THREE.MeshStandardMaterial({
        color: 0xc084fc,
        emissive: 0xc084fc,
        emissiveIntensity: 1.85,
        side: THREE.DoubleSide,
        roughness: 0.2,
      });
      this.realmDisposables.push(sealGeo, sealMat);
      this.finalBossSealRing = new THREE.Mesh(sealGeo, sealMat);
      this.finalBossSealRing.position.set(bx, 0.06, bz);
      this.realmGroup.add(this.finalBossSealRing);

      // Stage Grand Archmage Zephyros + 2 flanking minions on the northern altar
      const bossTpl = this.enemyTemplates.EnemyRival;
      if (bossTpl) {
        const bObj = bossTpl.clone(true);
        bObj.scale.setScalar(1.55);
        bObj.position.set(bx, 0, bz);
        bObj.lookAt(0, 0, 15);
        this.enableShadows(bObj);
        this.realmGroup.add(bObj);
        this.realmGroup.add(this.createContactShadowAt(bx, bz, 2.4));
      }
      const m1Tpl = this.enemyTemplates.EnemyWisp;
      if (m1Tpl) {
        const m1 = m1Tpl.clone(true);
        m1.scale.setScalar(1.05);
        m1.position.set(bx - 2.6, 0, bz + 1.1);
        m1.lookAt(0, 0, 15);
        this.enableShadows(m1);
        this.realmGroup.add(m1);
      }
      const m2Tpl = this.enemyTemplates.EnemyStormElemental;
      if (m2Tpl) {
        const m2 = m2Tpl.clone(true);
        m2.scale.setScalar(1.05);
        m2.position.set(bx + 2.6, 0, bz + 1.1);
        m2.lookAt(0, 0, 15);
        this.enableShadows(m2);
        this.realmGroup.add(m2);
      }
    }

    // Perimeter glowing border stones
    const borderMat = new THREE.MeshStandardMaterial({
      color: realmId === 'tempest_crags' ? 0x3b496b : 0x5c576e,
      roughness: 0.78,
    });
    const pillarGeo = new THREE.CylinderGeometry(0.45, 0.6, 2.2, 6);
    this.realmDisposables.push(borderMat, pillarGeo);
    for (let i = 0; i < 24; i++) {
      const ang = (i / 24) * Math.PI * 2;
      const px = Math.cos(ang) * 35;
      const pz = Math.sin(ang) * 35;
      const p = new THREE.Mesh(pillarGeo, borderMat);
      p.position.set(px, 1.1, pz);
      this.realmGroup.add(p);
    }

    // Towers / Monoliths
    for (const t of cfg.towers) {
      const tpl = t.monolith ? this.propTemplates.ObsidianMonolith : this.propTemplates.AcademyTower;
      if (!tpl) continue;
      const obj = tpl.clone(true);
      obj.position.set(t.x, 0, t.z);
      obj.scale.setScalar(t.scale);
      this.enableShadows(obj);
      this.realmGroup.add(obj);
      this.colliders.push({ x: t.x, z: t.z, r: 2.5 * t.scale });
    }

    // Trees
    for (const tr of cfg.trees) {
      const tpl = this.propTemplates.FantasyTree;
      if (!tpl) continue;
      const obj = tpl.clone(true);
      obj.position.set(tr.x, 0, tr.z);
      obj.scale.setScalar(tr.scale);
      obj.rotation.y = (tr.x * 0.7 + tr.z * 0.3) % (Math.PI * 2);
      this.enableShadows(obj);
      this.realmGroup.add(obj);
      this.colliders.push({ x: tr.x, z: tr.z, r: 1.1 * tr.scale });
    }

    // Tempest Lightning Spires (Tempest Crags)
    if (cfg.stormSpires && this.propTemplates.StormSpire) {
      for (const sp of cfg.stormSpires) {
        const obj = this.propTemplates.StormSpire.clone(true);
        obj.position.set(sp.x, 0, sp.z);
        obj.scale.setScalar(sp.scale);
        obj.rotation.y = (sp.x * 0.4 + sp.z * 0.5) % (Math.PI * 2);
        obj.traverse((child) => {
          if (child.name === 'StormSpireOrb') {
            this.stormSpireOrbs.push(child);
          }
        });
        this.enableShadows(obj);
        this.realmGroup.add(obj);
        this.colliders.push({ x: sp.x, z: sp.z, r: 1.8 * sp.scale });
      }
    }

    // Tempest Crag Rock Formations
    if (cfg.cragRocks && this.propTemplates.TempestCragRock) {
      for (const rk of cfg.cragRocks) {
        const obj = this.propTemplates.TempestCragRock.clone(true);
        obj.position.set(rk.x, 0, rk.z);
        obj.scale.setScalar(rk.scale);
        obj.rotation.y = (rk.x * 0.9 + rk.z * 0.6) % (Math.PI * 2);
        this.enableShadows(obj);
        this.realmGroup.add(obj);
        this.colliders.push({ x: rk.x, z: rk.z, r: 1.7 * rk.scale });
      }
    }

    // Astral Spire Portals
    for (const pDef of cfg.portals) {
      const tpl = this.propTemplates.SpirePortal;
      const root = new THREE.Group();
      let vortexMesh: THREE.Object3D | null = null;
      if (tpl) {
        const clone = tpl.clone(true);
        clone.traverse((c) => {
          if (c instanceof THREE.Mesh && c.name === 'PortalVortex') {
            const mat = (c.material as THREE.MeshStandardMaterial).clone();
            mat.color.setHex(pDef.color);
            mat.emissive.setHex(pDef.color);
            mat.emissiveIntensity = 1.9;
            mat.transparent = true;
            mat.opacity = 0.78;
            c.material = mat;
            this.realmDisposables.push(mat);
            vortexMesh = c;
          }
        });
        this.enableShadows(clone);
        root.add(clone);
      }
      root.position.set(pDef.x, 0, pDef.z);
      root.rotation.y = pDef.rotY;
      this.realmGroup.add(root);
      this.portals.push({ def: pDef, root, vortexMesh });
    }

    // Quest NPCs (built from wizard template with distinct robe + floating quest marker)
    const sharedMarkerGeo = new THREE.OctahedronGeometry(0.28, 0);
    this.realmDisposables.push(sharedMarkerGeo);
    for (const npcDef of cfg.npcs) {
      const root = new THREE.Group();
      if (this.wizardTemplate) {
        const npcModel = this.wizardTemplate.clone(true);
        npcModel.rotation.y = Math.PI;
        npcModel.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            const orig = obj.material as THREE.MeshStandardMaterial;
            if (orig && (orig.name === 'WizardRobeMat' || orig.name === 'StaffOrbMat')) {
              const m = orig.clone();
              if (m.name === 'WizardRobeMat') m.color.set(npcDef.robeColor);
              if (m.name === 'StaffOrbMat') {
                m.color.set(npcDef.isPetMaster ? '#38bdf8' : '#f4cc6c');
                m.emissive.set(npcDef.isPetMaster ? '#38bdf8' : '#f4cc6c');
              }
              obj.material = m;
              this.realmDisposables.push(m);
            }
          }
          if (obj.name === 'HatHood' || obj.name === 'HatCrown') obj.visible = false;
          if (obj.name === 'WeaponTome') obj.visible = false;
        });
        root.add(npcModel);
      }
      root.add(this.createContactShadow(1.2));

      // Floating marker diamond
      const markerColor = npcDef.isPetMaster ? 0x38bdf8 : 0xf4cc6c;
      const markerMat = new THREE.MeshStandardMaterial({
        color: markerColor,
        emissive: markerColor,
        emissiveIntensity: 1.7,
        roughness: 0.2,
      });
      this.realmDisposables.push(markerMat);
      const markerMesh = new THREE.Mesh(sharedMarkerGeo, markerMat);
      markerMesh.position.set(0, 2.9, 0);
      root.add(markerMesh);

      root.position.set(npcDef.x, 0, npcDef.z);
      root.lookAt(0, 0, 12);
      this.realmGroup.add(root);
      this.npcs.push({ def: npcDef, root, markerMesh, markerMat });
      this.colliders.push({ x: npcDef.x, z: npcDef.z, r: 0.8 });
    }

    // Roaming Enemies
    const sharedAggroRingGeo = new THREE.RingGeometry(1.7, 1.95, 28);
    sharedAggroRingGeo.rotateX(-Math.PI / 2);
    this.realmDisposables.push(sharedAggroRingGeo);
    for (const eSpawn of cfg.enemies) {
      const tplData = ENEMY_TEMPLATES[eSpawn.templateId];
      const modelTpl = tplData ? this.enemyTemplates[tplData.modelName] : null;
      const root = new THREE.Group();
      if (modelTpl) {
        const clone = modelTpl.clone(true);
        clone.rotation.y = Math.PI;
        if (tplData?.isBoss) clone.scale.setScalar(1.35);
        this.enableShadows(clone);
        root.add(clone);
      }
      root.add(this.createContactShadow(tplData?.isBoss ? 2.0 : 1.4));

      // Visible aggro ring on ground
      const ringMat = new THREE.MeshStandardMaterial({
        color: tplData ? SCHOOL_INFO[tplData.school].hex : 0xff5555,
        emissive: tplData ? SCHOOL_INFO[tplData.school].hex : 0xff5555,
        emissiveIntensity: 1.1,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
      });
      this.realmDisposables.push(ringMat);
      const aggroRing = new THREE.Mesh(sharedAggroRingGeo, ringMat);
      aggroRing.position.y = 0.04;
      root.add(aggroRing);

      root.position.set(eSpawn.x, 0, eSpawn.z);
      this.realmGroup.add(root);
      this.enemies.push({
        id: eSpawn.id,
        templateId: eSpawn.templateId,
        root,
        homeX: eSpawn.x,
        homeZ: eSpawn.z,
        patrolRadius: eSpawn.patrolRadius,
        angle: Math.random() * Math.PI * 2,
        speed: tplData?.isBoss ? 0.55 : 0.85,
        defeated: false,
        respawnTimer: 0,
        aggroRing,
      });
    }

    // Collectible Astral Shards
    for (const sh of cfg.shards) {
      const collected = collectedShards.includes(sh.id);
      const root = new THREE.Group();
      if (this.propTemplates.CrystalCluster) {
        const clone = this.propTemplates.CrystalCluster.clone(true);
        clone.scale.setScalar(0.95);
        this.enableShadows(clone);
        root.add(clone);
      }
      root.position.set(sh.x, 0, sh.z);
      root.visible = !collected;
      this.realmGroup.add(root);
      this.shards.push({ id: sh.id, root, collected });
    }

    // Place player at realm spawn with clear sightline toward landmarks
    this.playerPos.set(cfg.spawnPos.x, 0, cfg.spawnPos.z);
    this.playerVelY = 0;
    this.isGrounded = true;
    this.playerYaw = Math.PI;
    this.camYaw = 0;
    this.playerRoot.position.copy(this.playerPos);
    this.petRoot.position.set(cfg.spawnPos.x + 1.3, 1.3, cfg.spawnPos.z + 0.5);
  }

  public spawnScalingBoss(level: number, tier: number): void {
    this.clearScalingBoss();
    const spots = [
      { x: -10, z: -2 },
      { x: 10, z: -4 },
      { x: -8, z: 9 },
      { x: 9, z: -12 },
    ];
    const spot = spots[Math.floor(Math.random() * spots.length)];

    const root = new THREE.Group();
    const rawModel = this.enemyTemplates.EnemyRival;
    if (rawModel) {
      const clone = rawModel.clone(true);
      clone.rotation.y = Math.PI;
      clone.scale.setScalar(1.38);
      this.enableShadows(clone);
      root.add(clone);
    }
    root.add(this.createContactShadow(2.1));

    // Dramatic tall crimson/gold arcane beacon column
    const beaconGeo = new THREE.CylinderGeometry(0.45, 0.95, 18, 14, 1, true);
    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0xf87171,
      emissive: 0xef4444,
      emissiveIntensity: 1.8,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beacon = new THREE.Mesh(beaconGeo, beaconMat);
    beacon.position.y = 9;
    root.add(beacon);

    // Pulsing crimson boss ring
    const ringGeo = new THREE.RingGeometry(2.1, 2.45, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xf87171,
      emissiveIntensity: 1.6,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.06;
    root.add(ring);

    this.scalingBossDisposables.push(beaconGeo, beaconMat, ringGeo, ringMat);

    root.position.set(spot.x, 0, spot.z);
    this.realmGroup.add(root);
    this.tmpVec1.set(spot.x, 1.5, spot.z);
    this.spawnSparks(this.tmpVec1, 0xef4444, 32);

    this.scalingBoss = {
      id: `scaling_boss_${Date.now()}`,
      level,
      tier,
      root,
      beacon,
      homeX: spot.x,
      homeZ: spot.z,
      angle: 0,
      timeRemaining: 95,
    };
  }

  public clearScalingBoss(): void {
    if (this.scalingBoss) {
      this.realmGroup.remove(this.scalingBoss.root);
      this.scalingBoss = null;
    }
    if (this.scalingBossDisposables.length > 0) {
      for (const res of this.scalingBossDisposables) {
        res.dispose();
      }
      this.scalingBossDisposables.length = 0;
    }
  }

  public enterBattleStage(enemyTemplateId: string, minionTemplateIds: string[] = []): void {
    this.realmGroup.visible = false;
    this.battleGroup.visible = true;

    for (const m of this.battleEnemyModels) {
      this.battleGroup.remove(m);
    }
    this.battleEnemyModels = [];
    this.battleEnemyPositions = [];

    const allIds = [enemyTemplateId, ...minionTemplateIds];
    const positions =
      allIds.length > 1
        ? [
            new THREE.Vector3(0, 0, -5.0),
            new THREE.Vector3(-3.1, 0, -3.5),
            new THREE.Vector3(3.1, 0, -3.5),
          ]
        : [new THREE.Vector3(0, 0, -4.5)];

    allIds.forEach((tplId, idx) => {
      const tpl = ENEMY_TEMPLATES[tplId] || ENEMY_TEMPLATES.courtyard_golem;
      const pos = positions[idx] || new THREE.Vector3(0, 0, -4.5);
      this.battleEnemyPositions.push(pos);

      const rawModel = this.enemyTemplates[tpl.modelName];
      const holder = new THREE.Group();
      if (rawModel) {
        const clone = rawModel.clone(true);
        clone.rotation.y = Math.PI;
        if (tpl.isFinalBoss) clone.scale.setScalar(1.5);
        else if (tpl.isBoss) clone.scale.setScalar(1.36);
        this.enableShadows(clone);
        holder.add(clone);
      }
      holder.add(this.createContactShadow(tpl.isBoss ? 2.1 : 1.5));
      holder.position.copy(pos);
      holder.lookAt(this.battlePlayerPos);
      this.battleGroup.add(holder);
      this.battleEnemyModels.push(holder);
    });

    this.playerRoot.position.copy(this.battlePlayerPos);
    this.playerRoot.rotation.y = Math.PI;
    this.petRoot.position.set(this.battlePlayerPos.x + 1.4, 1.4, this.battlePlayerPos.z + 0.4);
    this.petRoot.rotation.y = Math.PI;
  }

  public setBattleEnemyAlive(index: number, alive: boolean): void {
    const model = this.battleEnemyModels[index];
    if (model) model.visible = alive;
  }

  public exitBattleStage(markEnemyId?: string): void {
    this.battleGroup.visible = false;
    this.realmGroup.visible = true;
    this.battleWardMesh.visible = false;
    // Return any in-flight spell projectiles to the pool
    for (const pr of this.activeProjectiles) {
      pr.slot.mesh.visible = false;
      pr.slot.inUse = false;
    }
    this.activeProjectiles.length = 0;

    if (markEnemyId) {
      if (this.scalingBoss && this.scalingBoss.id === markEnemyId) {
        this.clearScalingBoss();
      } else {
        const e = this.enemies.find((en) => en.id === markEnemyId);
        if (e) {
          e.defeated = true;
          e.respawnTimer = 28;
          e.root.visible = false;
        }
      }
    }
    this.playerRoot.position.copy(this.playerPos);
    this.playerRoot.rotation.y = this.playerYaw;
  }

  public setWardVisual(active: boolean): void {
    this.battleWardMesh.visible = active;
  }

  public triggerSpellVfx(
    caster: 'player' | 'enemy',
    card: SpellCardDef,
    missed: boolean,
    onImpact: () => void,
    enemyIndex = 0
  ): void {
    const color = SCHOOL_INFO[card.school].hex;
    const enemyPos = this.battleEnemyPositions[enemyIndex] || this.battleEnemyPos;
    const fromBase = caster === 'player' ? this.battlePlayerPos : enemyPos;
    const toBase = caster === 'player' ? enemyPos : this.battlePlayerPos;
    const from = new THREE.Vector3(fromBase.x, fromBase.y + 1.4, fromBase.z);
    const to = new THREE.Vector3(toBase.x, toBase.y + 1.4, toBase.z);

    if (caster === 'player') {
      this.playerCastAnim = 0.55;
      this.playerAura.triggerCastSurge(card.school, missed ? 0.35 : 1.1);
      if (!missed) {
        this.spawnSparks(from, color, 14);
      }
    }

    if (card.type === 'heal' || card.type === 'ward' || card.type === 'blade' || card.type === 'utility') {
      this.spawnSparks(from, color, 26);
      onImpact();
      return;
    }

    if (missed) {
      this.spawnSparks(from, 0xaaaaaa, 12);
      onImpact();
      return;
    }

    // Grab a pooled projectile mesh (zero runtime geometry/material allocation)
    const slot = this.projectilePool.find((s) => !s.inUse);
    if (!slot) {
      this.spawnSparks(to, color, 24);
      onImpact();
      return;
    }
    slot.inUse = true;
    slot.mat.color.setHex(color).multiplyScalar(1.85);
    slot.mesh.position.copy(from);
    slot.mesh.visible = true;

    this.activeProjectiles.push({
      slot,
      start: from,
      end: to,
      t: 0,
      duration: 0.42,
      color,
      onImpact: () => {
        this.spawnSparks(to, color, 30);
        this.camShake = 0.28;
        if (caster === 'player') {
          this.enemyHitFlash = 0.25;
          this.enemyHitIndex = enemyIndex;
        } else {
          this.playerHitFlash = 0.25;
        }
        onImpact();
      },
    });
  }

  public spawnSparks(origin: THREE.Vector3, colorHex: number, count: number): void {
    let spawned = 0;
    for (const p of this.sparkPool) {
      if (p.life <= 0) {
        p.life = 0.55 + Math.random() * 0.45;
        p.maxLife = p.life;
        p.mesh.visible = true;
        p.mesh.position.copy(origin);
        const speed = 2.4 + Math.random() * 4.2;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.random() * Math.PI - Math.PI * 0.35;
        p.vel.set(Math.cos(theta) * Math.cos(phi) * speed, Math.abs(Math.sin(phi)) * speed + 1.2, Math.sin(theta) * Math.cos(phi) * speed);
        p.mat.color.setHex(colorHex).multiplyScalar(1.65);
        spawned++;
        if (spawned >= count) break;
      }
    }
  }

  public projectToScreen(worldPos: THREE.Vector3): { x: number; y: number } {
    const v = this.tmpVec3.copy(worldPos).project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
    };
  }

  public getBattleTargetScreenPos(target: 'player' | 'enemy', enemyIndex = 0): { x: number; y: number } {
    const base = target === 'player'
      ? this.battlePlayerPos
      : this.battleEnemyPositions[enemyIndex] || this.battleEnemyPos;
    this.tmpVec2.set(base.x, base.y + 2.2, base.z);
    return this.projectToScreen(this.tmpVec2);
  }

  public update(
    dt: number,
    mode: 'title' | 'playing' | 'battle' | 'gameover',
    moveSpeed: number,
    questMarkerStates: Record<string, 'available' | 'completed' | 'none'>
  ): void {
    this.animTime += dt;

    // Update wizard limb animation & mount animation
    const isMounted = mode === 'playing' && this.activeMountId !== null;
    const walkAmp = mode === 'playing' && !isMounted ? Math.min(1, moveSpeed / 5.5) : 0;
    const stride = Math.sin(this.animTime * 10) * 0.55 * walkAmp;
    if (this.playerParts.LeftLegPivot) this.playerParts.LeftLegPivot.rotation.x = isMounted ? -0.18 : stride;
    if (this.playerParts.RightLegPivot) this.playerParts.RightLegPivot.rotation.x = isMounted ? -0.18 : -stride;

    if (this.playerCastAnim > 0) {
      this.playerCastAnim = Math.max(0, this.playerCastAnim - dt);
      const lift = Math.sin((this.playerCastAnim / 0.55) * Math.PI) * 1.35;
      if (this.playerParts.RightArmPivot) this.playerParts.RightArmPivot.rotation.x = -lift;
      if (this.playerParts.LeftArmPivot) this.playerParts.LeftArmPivot.rotation.x = -lift * 0.6;
    } else if (isMounted) {
      const sway = Math.sin(this.animTime * 4) * 0.08;
      if (this.playerParts.LeftArmPivot) this.playerParts.LeftArmPivot.rotation.x = -0.35 + sway;
      if (this.playerParts.RightArmPivot) this.playerParts.RightArmPivot.rotation.x = -0.35 - sway;
    } else {
      if (this.playerParts.LeftArmPivot) this.playerParts.LeftArmPivot.rotation.x = -stride * 0.6;
      if (this.playerParts.RightArmPivot) this.playerParts.RightArmPivot.rotation.x = stride * 0.6 - 0.12;
    }

    // Mount visual animation (hovering carpet or galloping stag)
    if (isMounted && this.activeMountId && this.mountModel) {
      const def = MOUNT_MAP[this.activeMountId];
      if (this.mountPopTimer > 0) {
        this.mountPopTimer = Math.max(0, this.mountPopTimer - dt);
        const p = 1 - this.mountPopTimer / 0.28;
        const popScale = 0.2 + 0.8 * Math.min(1, p * 1.15);
        this.mountRoot.scale.setScalar(popScale);
      } else {
        this.mountRoot.scale.setScalar(1);
      }

      const speedRatio = Math.min(1, moveSpeed / 9.0);
      if (this.activeMountId === 'flying_carpet') {
        const hover = 0.52 + Math.sin(this.animTime * 3.4) * 0.14;
        this.mountRoot.position.y = hover;
        this.mountRoot.rotation.x = speedRatio * 0.12;
        this.mountRoot.rotation.z = Math.sin(this.animTime * 2.4) * 0.05;
        if (this.playerModel) {
          this.playerModel.position.y = hover + 0.16;
          this.playerModel.rotation.x = speedRatio * 0.08;
        }
      } else if (this.activeMountId === 'astral_stag') {
        const gallopFreq = 12.5;
        const gallopAmp = 0.68 * speedRatio;
        const fSwing = Math.sin(this.animTime * gallopFreq) * gallopAmp;
        const bSwing = Math.sin(this.animTime * gallopFreq + Math.PI * 0.85) * gallopAmp;
        if (this.stagLegs.StagLegFL) this.stagLegs.StagLegFL.rotation.x = fSwing;
        if (this.stagLegs.StagLegFR) this.stagLegs.StagLegFR.rotation.x = fSwing * 0.85 + 0.08 * speedRatio;
        if (this.stagLegs.StagLegBL) this.stagLegs.StagLegBL.rotation.x = bSwing;
        if (this.stagLegs.StagLegBR) this.stagLegs.StagLegBR.rotation.x = bSwing * 0.85 - 0.08 * speedRatio;
        const bob = Math.abs(Math.sin(this.animTime * gallopFreq * 0.5)) * 0.16 * speedRatio;
        this.mountRoot.position.y = bob;
        this.mountRoot.rotation.x = -Math.cos(this.animTime * gallopFreq) * 0.06 * speedRatio;
        if (this.playerModel) {
          this.playerModel.position.y = def.riderHeight + bob;
          this.playerModel.rotation.x = speedRatio * 0.10;
        }
      }

      // Magical trail sparks while riding
      if (moveSpeed > 1.5) {
        this.mountTrailAccum += dt;
        if (this.mountTrailAccum >= 0.07) {
          this.mountTrailAccum = 0;
          this.tmpVec1.set(
            this.playerPos.x - Math.sin(this.playerYaw) * 0.9,
            this.playerPos.y + (this.activeMountId === 'flying_carpet' ? 0.55 : 0.35),
            this.playerPos.z - Math.cos(this.playerYaw) * 0.9
          );
          this.spawnSparks(this.tmpVec1, def.trailColor, 1);
        }
      }
    }

    // Update wizard elemental school aura & particles
    const riderHeightOffset = isMounted && this.playerModel ? this.playerModel.position.y : 0;
    this.playerAura.update(dt, mode, riderHeightOffset, moveSpeed);

    // Companion pet hover & wing flap
    if (this.petWingL && this.petWingR) {
      const flap = Math.sin(this.animTime * 11) * 0.5;
      this.petWingL.rotation.z = flap;
      this.petWingR.rotation.z = -flap;
    }

    if (mode === 'playing') {
      const petHeight = isMounted ? 2.15 : 1.25;
      this.tmpVec1.set(
        this.playerPos.x + Math.cos(this.playerYaw) * 1.45,
        this.playerPos.y + petHeight + Math.sin(this.animTime * 3.2) * 0.18,
        this.playerPos.z - Math.sin(this.playerYaw) * 1.45
      );
      this.petRoot.position.lerp(this.tmpVec1, Math.min(1, dt * 6.5));
      this.petRoot.rotation.y = this.playerYaw;
    } else if (mode === 'title') {
      // Live wizard turntable showcase in Sunlit Courtyard
      this.playerPos.set(0, 0, 12);
      this.playerRoot.position.set(-1.3, 0, 11.2);
      this.playerRoot.rotation.y = Math.sin(this.animTime * 0.55) * 0.45 + 0.35;
      this.petRoot.position.set(-2.6, 1.35 + Math.sin(this.animTime * 3) * 0.16, 11.6);
      this.petRoot.rotation.y = 0.45;
      this.camera.position.set(-0.3, 2.05, 16.0);
      this.camera.lookAt(-0.5, 1.25, 10.6);
    }

    // Update realm portals, NPCs, shards, storm spires, and roaming enemies
    if (mode === 'playing' || mode === 'title') {
      for (const p of this.portals) {
        if (p.vortexMesh) {
          p.vortexMesh.rotation.z = this.animTime * 1.2;
        }
      }
      for (const orb of this.stormSpireOrbs) {
        orb.rotation.y = this.animTime * 1.8;
      }
      for (const sh of this.shards) {
        if (!sh.collected) {
          sh.root.rotation.y = this.animTime * 1.4;
          sh.root.position.y = Math.sin(this.animTime * 2.5 + sh.root.position.x) * 0.12;
        }
      }
      if (this.pavilionRing) {
        this.pavilionRing.rotation.z = this.animTime * 0.45;
      }
      if (this.pavilionPet) {
        this.pavilionPet.position.y = 1.4 + Math.sin(this.animTime * 3.4) * 0.18;
        this.pavilionPet.rotation.y = this.animTime * 1.1;
      }
      if (this.finalBossSealRing) {
        this.finalBossSealRing.rotation.z = -this.animTime * 0.55;
      }
      if (this.scalingBoss) {
        this.scalingBoss.angle += dt * 0.55;
        const bx = this.scalingBoss.homeX + Math.cos(this.scalingBoss.angle) * 2.8;
        const bz = this.scalingBoss.homeZ + Math.sin(this.scalingBoss.angle) * 2.8;
        const dx = bx - this.scalingBoss.root.position.x;
        const dz = bz - this.scalingBoss.root.position.z;
        this.scalingBoss.root.position.x = bx;
        this.scalingBoss.root.position.z = bz;
        if (dx * dx + dz * dz > 1e-6) {
          this.scalingBoss.root.rotation.y = Math.atan2(dx, dz);
        }
        this.scalingBoss.beacon.rotation.y = this.animTime * 1.6;
        if (mode === 'playing') {
          this.scalingBoss.timeRemaining -= dt;
          if (this.scalingBoss.timeRemaining <= 0) {
            this.clearScalingBoss();
          }
        }
      }
      for (const npc of this.npcs) {
        if (npc.def.isPetMaster) {
          npc.markerMesh.visible = true;
          npc.markerMesh.position.y = 2.85 + Math.sin(this.animTime * 3.5) * 0.14;
          npc.markerMesh.rotation.y = this.animTime * 2.2;
          npc.markerMat.color.setHex(0x38bdf8);
          npc.markerMat.emissive.setHex(0x38bdf8);
          continue;
        }
        const st = questMarkerStates[npc.def.id] || 'none';
        npc.markerMesh.visible = st !== 'none';
        npc.markerMesh.position.y = 2.85 + Math.sin(this.animTime * 3.5) * 0.14;
        npc.markerMesh.rotation.y = this.animTime * 2.2;
        if (st === 'completed') {
          npc.markerMat.color.setHex(0x4ade80);
          npc.markerMat.emissive.setHex(0x4ade80);
        } else {
          npc.markerMat.color.setHex(0xf4cc6c);
          npc.markerMat.emissive.setHex(0xf4cc6c);
        }
      }
      for (const en of this.enemies) {
        if (en.defeated) {
          en.respawnTimer -= dt;
          if (en.respawnTimer <= 0) {
            en.defeated = false;
            en.root.visible = true;
          }
          continue;
        }
        en.angle += dt * en.speed * 0.55;
        const nx = en.homeX + Math.cos(en.angle) * en.patrolRadius;
        const nz = en.homeZ + Math.sin(en.angle) * en.patrolRadius;
        const dx = nx - en.root.position.x;
        const dz = nz - en.root.position.z;
        en.root.position.x = nx;
        en.root.position.z = nz;
        if (dx * dx + dz * dz > 1e-6) {
          en.root.rotation.y = Math.atan2(dx, dz);
        }
        en.aggroRing.rotation.y = this.animTime * 0.8;
      }
    }

    // Update Third-Person Camera during exploration
    if (mode === 'playing') {
      const dist = 7.4;
      const camX = this.playerPos.x + Math.sin(this.camYaw) * Math.cos(this.camPitch) * dist;
      const camY = this.playerPos.y + 2.0 + Math.sin(this.camPitch) * dist;
      const camZ = this.playerPos.z + Math.cos(this.camYaw) * Math.cos(this.camPitch) * dist;
      this.tmpVec1.set(camX, camY, camZ);
      this.camera.position.lerp(this.tmpVec1, Math.min(1, dt * 10));
      this.camera.lookAt(this.playerPos.x, this.playerPos.y + 1.45, this.playerPos.z);

      // Keep shadow frustum centered on player
      this.sunLight.position.set(this.playerPos.x + 16, 30, this.playerPos.z + 14);
      this.sunLight.target.position.copy(this.playerPos);
      this.sunLight.target.updateMatrixWorld();
    }

    // Update Battle Camera & Idle Animations
    if (mode === 'battle') {
      this.battleRingMesh.rotation.y = this.animTime * 0.35;
      if (this.enemyHitFlash > 0) {
        this.enemyHitFlash = Math.max(0, this.enemyHitFlash - dt);
      }
      this.battleEnemyModels.forEach((model, idx) => {
        const basePos = this.battleEnemyPositions[idx] || this.battleEnemyPos;
        model.position.y = Math.sin(this.animTime * 2.4 + idx * 1.4) * 0.08;
        if (this.enemyHitFlash > 0 && this.enemyHitIndex === idx) {
          model.position.z = basePos.z - Math.sin((this.enemyHitFlash / 0.25) * Math.PI) * 0.45;
        } else {
          model.position.z = basePos.z;
        }
      });

      if (this.playerHitFlash > 0) {
        this.playerHitFlash = Math.max(0, this.playerHitFlash - dt);
        this.playerRoot.position.z = this.battlePlayerPos.z + Math.sin((this.playerHitFlash / 0.25) * Math.PI) * 0.4;
      } else {
        this.playerRoot.position.z = this.battlePlayerPos.z;
      }

      const sway = Math.sin(this.animTime * 0.45) * 0.7;
      let sx = 0;
      let sy = 0;
      if (this.camShake > 0) {
        this.camShake = Math.max(0, this.camShake - dt);
        sx = (Math.random() - 0.5) * this.camShake * 1.1;
        sy = (Math.random() - 0.5) * this.camShake * 0.9;
      }
      const multiOffset = this.battleEnemyModels.length > 1 ? 1.3 : 0;
      this.tmpVec1.set(6.4 + sway + sx, 4.3 + multiOffset * 0.35 + sy, 7.8 + multiOffset);
      this.camera.position.lerp(this.tmpVec1, Math.min(1, dt * 6));
      this.camera.lookAt(0, 1.25, -0.8);
    }

    // Update pooled projectiles
    for (let i = this.activeProjectiles.length - 1; i >= 0; i--) {
      const pr = this.activeProjectiles[i];
      pr.t += dt / pr.duration;
      if (pr.t >= 1) {
        pr.slot.mesh.visible = false;
        pr.slot.inUse = false;
        this.activeProjectiles.splice(i, 1);
        pr.onImpact();
      } else {
        pr.slot.mesh.position.lerpVectors(pr.start, pr.end, pr.t);
        pr.slot.mesh.position.y += Math.sin(pr.t * Math.PI) * 1.1;
        if (Math.random() < 0.65) {
          this.spawnSparks(pr.slot.mesh.position, pr.color, 1);
        }
      }
    }

    // Update spark particles
    for (const p of this.sparkPool) {
      if (p.life > 0) {
        p.life -= dt;
        if (p.life <= 0) {
          p.mesh.visible = false;
        } else {
          p.mesh.position.addScaledVector(p.vel, dt);
          p.vel.y -= 5.2 * dt;
          const s = Math.max(0.05, p.life / p.maxLife);
          p.mesh.scale.setScalar(s);
          p.mesh.rotation.x += dt * 7;
          p.mesh.rotation.y += dt * 6;
        }
      }
    }
  }

  public isContextLost(): boolean {
    return this.renderer.getContext().isContextLost();
  }

  public handleContextRestored(): void {
    for (const tex of Object.values(this.groundTextures)) {
      if (tex) this.renderer.initTexture(tex);
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.resize();
  }

  public render(): void {
    if (this.isContextLost()) return;
    this.composer.render();
  }

  public resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    // Keep bloom pass at half resolution to prevent full-DPR VRAM spikes on resize
    this.bloomPass.setSize(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
  }

  private createContactShadow(size: number): THREE.Mesh {
    const mesh = new THREE.Mesh(this.sharedShadowGeo, this.contactShadowMat);
    mesh.scale.setScalar(size);
    mesh.position.y = 0.03;
    return mesh;
  }

  private createContactShadowAt(x: number, z: number, size: number): THREE.Mesh {
    const m = this.createContactShadow(size);
    m.position.set(x, 0.03, z);
    return m;
  }

  private enableShadows(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
  }
}
