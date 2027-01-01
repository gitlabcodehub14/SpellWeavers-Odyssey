import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  HerbId,
  MountId,
  RealmId,
  RemotePlayerState,
  SpellCardDef,
  WizardCustomization,
} from './types';
import {
  ENEMY_TEMPLATES,
  GEAR_MAP,
  HERB_MAP,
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

export interface WorldHerbEntity {
  id: string;
  herbId: HerbId;
  root: THREE.Group;
  collected: boolean;
  respawnTimer: number;
}

export interface RemotePlayerLabelData {
  uid: string;
  x: number;
  y: number;
  name: string;
  level: number;
  schoolColor: string;
  inBattle: boolean;
  enemyName: string;
  hp: number;
  maxHp: number;
  enemyHp: number;
  enemyMaxHp: number;
  lastSpellName: string;
  lastSpellColor: string;
  showSpell: boolean;
}

interface RemotePlayerVisual {
  uid: string;
  root: THREE.Group;
  model: THREE.Group | null;
  materials: Record<string, THREE.MeshStandardMaterial>;
  parts: Record<string, THREE.Object3D>;
  aura: ElementalAuraSystem;
  mountRoot: THREE.Group;
  mountModel: THREE.Object3D | null;
  mountId: '' | MountId;
  duelGroup: THREE.Group;
  duelRing: THREE.Mesh;
  duelEnemyModel: THREE.Object3D | null;
  duelEnemyTemplateId: string;
  targetPos: THREE.Vector3;
  targetYaw: number;
  state: RemotePlayerState;
  lastSeenSpellSeq: number;
  spellBannerTimer: number;
  styleSig: string;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  baseScale: number;
  gravity: number;
}

interface ShockwaveRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface CoreFlashSphere {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxScale: number;
}

export interface SpellVfxMeta {
  highTierAstral?: boolean;
  stackedWards?: number;
  stackedBlades?: number;
}

interface SpellProjectile {
  mesh: THREE.Mesh;
  start: THREE.Vector3;
  end: THREE.Vector3;
  t: number;
  duration: number;
  color: number;
  isAstralHigh?: boolean;
  onImpact: () => void;
}

export class GameWorld {
  public renderer: THREE.WebGLRenderer;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public composer: EffectComposer;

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

  // Realm dynamic group
  private realmGroup = new THREE.Group();
  public portals: WorldPortalEntity[] = [];
  public npcs: WorldNpcEntity[] = [];
  public enemies: RoamingEnemyEntity[] = [];
  public shards: WorldShardEntity[] = [];
  public herbs: WorldHerbEntity[] = [];
  public colliders: Array<{ x: number; z: number; r: number }> = [];
  private stormSpireOrbs: THREE.Object3D[] = [];
  private pavilionRing: THREE.Mesh | null = null;
  private pavilionPet: THREE.Object3D | null = null;
  public alchemyStationPos: THREE.Vector3 | null = null;
  private alchemyLiquidMesh: THREE.Mesh | null = null;
  private alchemyRingMesh: THREE.Mesh | null = null;
  private alchemyBubbleAccum = 0;
  public bountyBoardPos: THREE.Vector3 | null = null;
  private bountyRingMesh: THREE.Mesh | null = null;
  private bountyDiamondMesh: THREE.Mesh | null = null;
  public finalBossAltarPos: THREE.Vector3 | null = null;
  private finalBossSealRing: THREE.Mesh | null = null;

  // Remote multiplayer players
  private remotePlayersGroup = new THREE.Group();
  private remotePlayers = new Map<string, RemotePlayerVisual>();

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

  // VFX pools
  private sparkPool: SparkParticle[] = [];
  private shockwavePool: ShockwaveRing[] = [];
  private flashPool: CoreFlashSphere[] = [];
  private activeProjectiles: SpellProjectile[] = [];
  private contactShadowMat: THREE.ShaderMaterial;

  // Player physics & camera state
  public playerPos = new THREE.Vector3(0, 0, 12);
  public playerVelY = 0;
  public playerYaw = Math.PI;
  public isGrounded = true;
  public camYaw = 0;
  public camPitch = 0.34;
  private camShakeTime = 0;
  private camShakeDuration = 0.25;
  private camShakeIntensity = 0;
  private battleWardFlareTimer = 0;
  private animTime = 0;
  private playerCastAnim = 0;
  private enemyHitFlash = 0;
  private enemyHitIndex = 0;
  private playerHitFlash = 0;

  public currentRealm: RealmId = 'sunlit_courtyard';

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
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
    this.sunLight.shadow.mapSize.set(1024, 1024);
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

    // Contact shadow shader material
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
    this.scene.add(this.remotePlayersGroup);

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

    // Post-processing composer (selective bloom for glowing portals, crystals & spell sparks)
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2)),
      0.28,
      0.42,
      0.9
    );
    this.composer.addPass(bloom);
    this.composer.addPass(new OutputPass());

    // Pre-allocate spark particle pool
    const sparkGeo = new THREE.OctahedronGeometry(0.14, 0);
    for (let i = 0; i < 180; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xffaa44,
        emissiveIntensity: 2.1,
        roughness: 0.2,
      });
      const mesh = new THREE.Mesh(sparkGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.sparkPool.push({ mesh, vel: new THREE.Vector3(), life: 0, maxLife: 1, baseScale: 1, gravity: 5.2 });
    }

    // Pre-allocate expanding shockwave ring pool for high-tier astral & stacked ward bursts
    const shockGeo = new THREE.TorusGeometry(1.0, 0.065, 8, 36);
    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xf4cc6c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(shockGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.shockwavePool.push({ mesh, mat, life: 0, maxLife: 0.5, maxScale: 3.5 });
    }

    // Pre-allocate luminous core flash sphere pool
    const flashGeo = new THREE.SphereGeometry(0.95, 16, 12);
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xfff3c4,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(flashGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.flashPool.push({ mesh, mat, life: 0, maxLife: 0.35, maxScale: 2.8 });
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

    // Clear previous realm objects
    while (this.realmGroup.children.length > 0) {
      this.realmGroup.remove(this.realmGroup.children[0]);
    }
    this.portals = [];
    this.npcs = [];
    this.enemies = [];
    this.shards = [];
    this.herbs = [];
    this.colliders = [];
    this.stormSpireOrbs = [];
    this.pavilionRing = null;
    this.pavilionPet = null;
    this.alchemyStationPos = null;
    this.alchemyLiquidMesh = null;
    this.alchemyRingMesh = null;
    this.bountyBoardPos = null;
    this.bountyRingMesh = null;
    this.bountyDiamondMesh = null;
    this.finalBossAltarPos = null;
    this.finalBossSealRing = null;
    this.clearScalingBoss();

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
    gMat.map = this.groundTextures[realmId] || null;
    gMat.needsUpdate = true;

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

    // Alchemy Crafting Station Landmark (Sunlit Courtyard)
    if (cfg.alchemyStationPos) {
      const ax = cfg.alchemyStationPos.x;
      const az = cfg.alchemyStationPos.z;
      this.alchemyStationPos = new THREE.Vector3(ax, 0, az);

      const station = new THREE.Group();
      station.position.set(ax, 0, az);

      const alchRingGeo = new THREE.RingGeometry(2.15, 2.55, 36);
      alchRingGeo.rotateX(-Math.PI / 2);
      const alchRingMat = new THREE.MeshStandardMaterial({
        color: 0x4ade80,
        emissive: 0x22c55e,
        emissiveIntensity: 1.4,
        side: THREE.DoubleSide,
        roughness: 0.25,
      });
      this.alchemyRingMesh = new THREE.Mesh(alchRingGeo, alchRingMat);
      this.alchemyRingMesh.position.y = 0.05;
      station.add(this.alchemyRingMesh);

      const plinthMat = new THREE.MeshStandardMaterial({ color: 0x5f5a72, roughness: 0.78 });
      const plinth = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.35, 0.36, 10), plinthMat);
      plinth.position.y = 0.18;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      station.add(plinth);

      const ironMat = new THREE.MeshStandardMaterial({ color: 0x262432, metalness: 0.75, roughness: 0.35 });
      const cauldron = new THREE.Mesh(new THREE.SphereGeometry(0.76, 16, 12), ironMat);
      cauldron.scale.set(1.0, 0.85, 1.0);
      cauldron.position.y = 0.88;
      cauldron.castShadow = true;
      station.add(cauldron);

      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.09, 10, 20), ironMat);
      rim.rotation.x = Math.PI / 2;
      rim.position.y = 1.32;
      station.add(rim);

      const liqMat = new THREE.MeshStandardMaterial({
        color: 0x4ade80,
        emissive: 0x22c55e,
        emissiveIntensity: 2.0,
        roughness: 0.15,
      });
      this.alchemyLiquidMesh = new THREE.Mesh(new THREE.CircleGeometry(0.57, 18), liqMat);
      this.alchemyLiquidMesh.rotation.x = -Math.PI / 2;
      this.alchemyLiquidMesh.position.y = 1.33;
      station.add(this.alchemyLiquidMesh);

      // Decorative glowing potion flasks around the pedestal
      const flaskColors = [0x38bdf8, 0xc084fc, 0xfb923c];
      flaskColors.forEach((fc, idx) => {
        const ang = (idx / 3) * Math.PI * 2 + 0.5;
        const fMat = new THREE.MeshStandardMaterial({ color: fc, emissive: fc, emissiveIntensity: 1.5, roughness: 0.2 });
        const flask = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), fMat);
        flask.position.set(Math.cos(ang) * 0.96, 0.54, Math.sin(ang) * 0.96);
        station.add(flask);
      });

      this.realmGroup.add(station);
      this.colliders.push({ x: ax, z: az, r: 1.35 });
    }

    // Daily Bounty Board Landmark (Sunlit Courtyard)
    if (cfg.bountyBoardPos) {
      const bx = cfg.bountyBoardPos.x;
      const bz = cfg.bountyBoardPos.z;
      this.bountyBoardPos = new THREE.Vector3(bx, 0, bz);

      const board = new THREE.Group();
      board.position.set(bx, 0, bz);

      const bRingGeo = new THREE.RingGeometry(2.05, 2.42, 36);
      bRingGeo.rotateX(-Math.PI / 2);
      const bRingMat = new THREE.MeshStandardMaterial({
        color: 0xf4cc6c,
        emissive: 0xd99b38,
        emissiveIntensity: 1.4,
        side: THREE.DoubleSide,
        roughness: 0.25,
      });
      this.bountyRingMesh = new THREE.Mesh(bRingGeo, bRingMat);
      this.bountyRingMesh.position.y = 0.05;
      board.add(this.bountyRingMesh);

      const woodMat = new THREE.MeshStandardMaterial({ color: 0x5c3d24, roughness: 0.8 });
      const goldMat = new THREE.MeshStandardMaterial({ color: 0xf4cc6c, metalness: 0.65, roughness: 0.3 });
      const paperMat = new THREE.MeshStandardMaterial({
        color: 0xfef3c7,
        emissive: 0xfde68a,
        emissiveIntensity: 0.45,
        roughness: 0.85,
      });

      for (const sx of [-1.05, 1.05]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.55, 0.18), woodMat);
        post.position.set(sx, 1.27, 0);
        post.castShadow = true;
        board.add(post);
      }

      const panel = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.32, 0.14), woodMat);
      panel.position.set(0, 1.65, 0);
      panel.castShadow = true;
      board.add(panel);

      const roof = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.16, 0.65), goldMat);
      roof.position.set(0, 2.42, 0);
      roof.castShadow = true;
      board.add(roof);

      // Pinned glowing bounty sheets on both sides
      for (const fz of [-0.085, 0.085]) {
        for (let i = -1; i <= 1; i++) {
          const note = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.62, 0.02), paperMat);
          note.position.set(i * 0.6, 1.65 + (i === 0 ? 0.05 : -0.05), fz);
          note.rotation.z = i * 0.06;
          board.add(note);
        }
      }

      const diamondMat = new THREE.MeshStandardMaterial({
        color: 0xf4cc6c,
        emissive: 0xf4cc6c,
        emissiveIntensity: 1.85,
        roughness: 0.2,
      });
      this.bountyDiamondMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), diamondMat);
      this.bountyDiamondMesh.position.set(0, 3.05, 0);
      board.add(this.bountyDiamondMesh);

      this.realmGroup.add(board);
      this.colliders.push({ x: bx, z: bz, r: 1.25 });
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
    for (const npcDef of cfg.npcs) {
      const root = new THREE.Group();
      if (this.wizardTemplate) {
        const npcModel = this.wizardTemplate.clone(true);
        npcModel.rotation.y = Math.PI;
        npcModel.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            const m = (obj.material as THREE.MeshStandardMaterial).clone();
            if (m.name === 'WizardRobeMat') m.color.set(npcDef.robeColor);
            if (m.name === 'StaffOrbMat') {
              m.color.set(npcDef.isPetMaster ? '#38bdf8' : '#f4cc6c');
              m.emissive.set(npcDef.isPetMaster ? '#38bdf8' : '#f4cc6c');
            }
            obj.material = m;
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
      const markerMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), markerMat);
      markerMesh.position.set(0, 2.9, 0);
      root.add(markerMesh);

      root.position.set(npcDef.x, 0, npcDef.z);
      root.lookAt(0, 0, 12);
      this.realmGroup.add(root);
      this.npcs.push({ def: npcDef, root, markerMesh, markerMat });
      this.colliders.push({ x: npcDef.x, z: npcDef.z, r: 0.8 });
    }

    // Roaming Enemies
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
      const ringGeo = new THREE.RingGeometry(1.7, 1.95, 28);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshStandardMaterial({
        color: tplData ? SCHOOL_INFO[tplData.school].hex : 0xff5555,
        emissive: tplData ? SCHOOL_INFO[tplData.school].hex : 0xff5555,
        emissiveIntensity: 1.1,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
      });
      const aggroRing = new THREE.Mesh(ringGeo, ringMat);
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

    // Gatherable Alchemy Herbs
    for (const hb of cfg.herbs) {
      const herbDef = HERB_MAP[hb.herbId];
      const root = this.createHerbMesh(hb.herbId, herbDef.hex);
      root.position.set(hb.x, 0, hb.z);
      this.realmGroup.add(root);
      this.herbs.push({ id: hb.id, herbId: hb.herbId, root, collected: false, respawnTimer: 0 });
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

    root.position.set(spot.x, 0, spot.z);
    this.realmGroup.add(root);
    this.spawnSparks(new THREE.Vector3(spot.x, 1.5, spot.z), 0xef4444, 32);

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
    enemyIndex = 0,
    vfxMeta?: SpellVfxMeta
  ): void {
    const color = SCHOOL_INFO[card.school].hex;
    const isHighAstral = Boolean(
      !missed &&
        (vfxMeta?.highTierAstral ||
          (card.school === 'astral' &&
            (card.pipCost >= 3 || card.unlockSource === 'scaling_boss' || card.unlockSource === 'final_boss')))
    );
    const stackedWards = vfxMeta?.stackedWards || 0;
    const hasStackedWards = !missed && stackedWards >= 2;
    const astralTier = card.pipCost >= 5 || card.unlockSource === 'final_boss' ? 1.4 : 1.0;

    const enemyPos = this.battleEnemyPositions[enemyIndex] || this.battleEnemyPos;
    const from = (caster === 'player' ? this.battlePlayerPos : enemyPos)
      .clone()
      .add(new THREE.Vector3(0, 1.4, 0));
    const to = (caster === 'player' ? enemyPos : this.battlePlayerPos)
      .clone()
      .add(new THREE.Vector3(0, 1.4, 0));

    if (caster === 'player') {
      this.playerCastAnim = isHighAstral ? 0.72 : 0.55;
      this.playerAura.triggerCastSurge(card.school, missed ? 0.35 : isHighAstral ? 1.65 : 1.1);
      if (!missed) {
        if (isHighAstral) {
          this.spawnSparks(from, 0xf4cc6c, 22, 1.25, 2.2, 6.2);
          this.spawnSparks(from, 0xc084fc, 14, 1.15, 2.0, 5.4);
          this.spawnShockwaveRing(from, 0xf4cc6c, 2.8 * astralTier, 0.48, Math.PI * 0.5, 0);
          this.triggerCameraShake(0.18 * astralTier, 0.24);
        } else {
          this.spawnSparks(from, color, 14);
        }
      }
    }

    if (card.type === 'heal' || card.type === 'ward' || card.type === 'blade' || card.type === 'utility') {
      if (isHighAstral) {
        this.spawnAstralBurst(from, astralTier);
        this.triggerCameraShake(0.32 * astralTier, 0.42);
      } else {
        this.spawnSparks(from, color, 26);
      }
      onImpact();
      return;
    }

    if (missed) {
      this.spawnSparks(from, 0xaaaaaa, 12);
      onImpact();
      return;
    }

    // Launch glowing elemental spell projectile (larger luminous comet for high-tier astral spells)
    const projGeo = new THREE.SphereGeometry(isHighAstral ? 0.48 : 0.32, 14, 12);
    const projMat = new THREE.MeshStandardMaterial({
      color: isHighAstral ? 0xfff3c4 : color,
      emissive: isHighAstral ? 0xf4cc6c : color,
      emissiveIntensity: isHighAstral ? 2.8 : 2.2,
      roughness: 0.1,
    });
    const mesh = new THREE.Mesh(projGeo, projMat);
    mesh.position.copy(from);
    this.scene.add(mesh);

    this.activeProjectiles.push({
      mesh,
      start: from,
      end: to,
      t: 0,
      duration: isHighAstral ? 0.48 : 0.42,
      color: isHighAstral ? 0xf4cc6c : color,
      isAstralHigh: isHighAstral,
      onImpact: () => {
        if (isHighAstral) {
          this.spawnAstralBurst(to, astralTier);
          this.triggerCameraShake(0.46 * astralTier, 0.52);
        } else {
          this.spawnSparks(to, color, 30);
          this.triggerCameraShake(0.2, 0.26);
        }

        if (hasStackedWards) {
          this.spawnStackedWardBurst(to, stackedWards);
          this.triggerCameraShake(Math.min(0.68, 0.32 + stackedWards * 0.1), 0.48);
          if (caster === 'enemy') {
            this.battleWardFlareTimer = 0.55;
          }
        }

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

  public triggerCameraShake(intensity: number, duration: number): void {
    // Keep the stronger active shake so stacked wards + astral hits combine cleanly
    if (intensity >= this.camShakeIntensity || this.camShakeTime <= 0.04) {
      this.camShakeIntensity = Math.min(0.82, Math.max(this.camShakeIntensity * 0.65, intensity));
      this.camShakeDuration = Math.max(this.camShakeDuration, duration);
      this.camShakeTime = Math.max(this.camShakeTime, duration);
    }
  }

  public spawnShockwaveRing(
    origin: THREE.Vector3,
    colorHex: number,
    maxScale: number,
    duration: number,
    tiltX = Math.PI * 0.5,
    tiltZ = 0
  ): void {
    for (const r of this.shockwavePool) {
      if (r.life <= 0) {
        r.life = duration;
        r.maxLife = duration;
        r.maxScale = maxScale;
        r.mesh.visible = true;
        r.mesh.position.copy(origin);
        r.mesh.rotation.set(tiltX, 0, tiltZ);
        r.mesh.scale.setScalar(0.25);
        r.mat.color.setHex(colorHex);
        r.mat.opacity = 0.92;
        return;
      }
    }
  }

  public spawnCoreFlash(origin: THREE.Vector3, colorHex: number, maxScale: number, duration: number): void {
    for (const f of this.flashPool) {
      if (f.life <= 0) {
        f.life = duration;
        f.maxLife = duration;
        f.maxScale = maxScale;
        f.mesh.visible = true;
        f.mesh.position.copy(origin);
        f.mesh.scale.setScalar(0.35);
        f.mat.color.setHex(colorHex);
        f.mat.opacity = 0.72;
        return;
      }
    }
  }

  private spawnAstralBurst(origin: THREE.Vector3, tier: number): void {
    this.spawnCoreFlash(origin, 0xfff3c4, 2.75 * tier, 0.34);
    this.spawnShockwaveRing(origin, 0xf4cc6c, 4.2 * tier, 0.56, Math.PI * 0.5, 0);
    this.spawnShockwaveRing(origin, 0xc084fc, 3.6 * tier, 0.52, Math.PI * 0.32, 0.65);
    this.spawnShockwaveRing(origin, 0xfff3c4, 3.2 * tier, 0.44, Math.PI * 0.68, -0.58);
    this.spawnSparks(origin, 0xf4cc6c, Math.round(32 * tier), 1.45, 2.5, 7.6);
    this.spawnSparks(origin, 0xc084fc, Math.round(24 * tier), 1.35, 1.8, 6.8);
    this.spawnSparks(origin, 0xfff7d6, Math.round(16 * tier), 1.15, 0.8, 8.4);
  }

  private spawnStackedWardBurst(origin: THREE.Vector3, wardCount: number): void {
    const layers = Math.min(4, Math.max(2, wardCount));
    this.spawnCoreFlash(origin, 0x4cc9f0, 2.15 + layers * 0.3, 0.32);
    for (let i = 0; i < layers; i++) {
      const tiltX = i === 0 ? Math.PI * 0.5 : Math.PI * (0.28 + i * 0.16);
      const tiltZ = i * 0.82;
      this.spawnShockwaveRing(
        origin,
        i % 2 === 0 ? 0x4cc9f0 : 0xe0f7ff,
        2.6 + i * 0.68,
        0.46 + i * 0.08,
        tiltX,
        tiltZ
      );
    }
    this.spawnSparks(origin, 0x4cc9f0, 20 + layers * 8, 1.35, 2.8, 6.4);
    this.spawnSparks(origin, 0xe0f7ff, 12 + layers * 4, 1.1, 1.6, 7.2);
    this.spawnSparks(origin, 0xf4cc6c, 8 + layers * 2, 1.0, 2.0, 5.5);
  }

  public spawnSparks(
    origin: THREE.Vector3,
    colorHex: number,
    count: number,
    scaleBase = 1.0,
    gravity = 5.2,
    speedMax = 6.6
  ): void {
    let spawned = 0;
    for (const p of this.sparkPool) {
      if (p.life <= 0) {
        p.life = 0.55 + Math.random() * 0.5;
        p.maxLife = p.life;
        p.baseScale = scaleBase * (0.75 + Math.random() * 0.55);
        p.gravity = gravity;
        p.mesh.visible = true;
        p.mesh.position.copy(origin);
        const speed = 2.2 + Math.random() * (speedMax - 2.0);
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.random() * Math.PI - Math.PI * 0.35;
        p.vel.set(Math.cos(theta) * Math.cos(phi) * speed, Math.abs(Math.sin(phi)) * speed + 1.2, Math.sin(theta) * Math.cos(phi) * speed);
        const mat = p.mesh.material as THREE.MeshStandardMaterial;
        mat.color.setHex(colorHex);
        mat.emissive.setHex(colorHex);
        spawned++;
        if (spawned >= count) break;
      }
    }
  }

  public projectToScreen(worldPos: THREE.Vector3): { x: number; y: number } {
    const v = worldPos.clone().project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
    };
  }

  public getBattleTargetScreenPos(target: 'player' | 'enemy', enemyIndex = 0): { x: number; y: number } {
    const base = target === 'player'
      ? this.battlePlayerPos
      : this.battleEnemyPositions[enemyIndex] || this.battleEnemyPos;
    return this.projectToScreen(base.clone().add(new THREE.Vector3(0, 2.2, 0)));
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
          const backOffset = new THREE.Vector3(
            -Math.sin(this.playerYaw) * 0.9,
            this.activeMountId === 'flying_carpet' ? 0.55 : 0.35,
            -Math.cos(this.playerYaw) * 0.9
          );
          this.spawnSparks(this.playerPos.clone().add(backOffset), def.trailColor, 1);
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
      const targetPet = new THREE.Vector3(
        this.playerPos.x + Math.cos(this.playerYaw) * 1.45,
        this.playerPos.y + petHeight + Math.sin(this.animTime * 3.2) * 0.18,
        this.playerPos.z - Math.sin(this.playerYaw) * 1.45
      );
      this.petRoot.position.lerp(targetPet, Math.min(1, dt * 6.5));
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
      for (const hb of this.herbs) {
        if (hb.collected) {
          hb.respawnTimer -= dt;
          if (hb.respawnTimer <= 0) {
            hb.collected = false;
            hb.root.visible = true;
          }
          continue;
        }
        hb.root.rotation.y = this.animTime * 0.9 + hb.root.position.x;
        hb.root.position.y = Math.sin(this.animTime * 2.8 + hb.root.position.z) * 0.08;
      }
      if (this.alchemyRingMesh) {
        this.alchemyRingMesh.rotation.z = this.animTime * 0.55;
      }
      if (this.alchemyLiquidMesh && this.alchemyStationPos && mode === 'playing') {
        this.alchemyLiquidMesh.position.y = 1.33 + Math.sin(this.animTime * 4.2) * 0.025;
        this.alchemyBubbleAccum += dt;
        if (this.alchemyBubbleAccum >= 0.35) {
          this.alchemyBubbleAccum = 0;
          this.spawnSparks(
            new THREE.Vector3(
              this.alchemyStationPos.x + (Math.random() - 0.5) * 0.5,
              1.4,
              this.alchemyStationPos.z + (Math.random() - 0.5) * 0.5
            ),
            Math.random() > 0.4 ? 0x4ade80 : 0xf4cc6c,
            1
          );
        }
      }
      if (this.bountyRingMesh) {
        this.bountyRingMesh.rotation.z = -this.animTime * 0.45;
      }
      if (this.bountyDiamondMesh) {
        this.bountyDiamondMesh.position.y = 3.05 + Math.sin(this.animTime * 3.1) * 0.12;
        this.bountyDiamondMesh.rotation.y = this.animTime * 2.0;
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

    // Real-time Multiplayer Remote Players visibility & interpolation
    this.remotePlayersGroup.visible = mode === 'playing';
    if (mode === 'playing') {
      this.updateRemotePlayers(dt);
    }

    // Update Third-Person Camera during exploration
    if (mode === 'playing') {
      const dist = 7.4;
      const camX = this.playerPos.x + Math.sin(this.camYaw) * Math.cos(this.camPitch) * dist;
      const camY = this.playerPos.y + 2.0 + Math.sin(this.camPitch) * dist;
      const camZ = this.playerPos.z + Math.cos(this.camYaw) * Math.cos(this.camPitch) * dist;
      this.camera.position.lerp(new THREE.Vector3(camX, camY, camZ), Math.min(1, dt * 10));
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

      // Brief luminous ward shield flare when stacked wards absorb a hit
      if (this.battleWardFlareTimer > 0) {
        this.battleWardFlareTimer = Math.max(0, this.battleWardFlareTimer - dt);
        const p = this.battleWardFlareTimer / 0.55;
        const wardMat = this.battleWardMesh.material as THREE.MeshStandardMaterial;
        this.battleWardMesh.scale.setScalar(1 + Math.sin(p * Math.PI) * 0.42);
        wardMat.emissiveIntensity = 1.2 + p * 2.4;
        wardMat.opacity = 0.28 + p * 0.42;
      } else {
        this.battleWardMesh.scale.setScalar(1);
        const wardMat = this.battleWardMesh.material as THREE.MeshStandardMaterial;
        wardMat.emissiveIntensity = 1.2;
        wardMat.opacity = 0.28;
      }

      const sway = Math.sin(this.animTime * 0.45) * 0.7;
      const multiOffset = this.battleEnemyModels.length > 1 ? 1.3 : 0;
      this.camera.position.lerp(
        new THREE.Vector3(6.4 + sway, 4.3 + multiOffset * 0.35, 7.8 + multiOffset),
        Math.min(1, dt * 6)
      );

      // Apply sharp decaying screen shake AFTER smooth lerp so high-tier astral & stacked ward impacts punch cleanly
      let lookJitterX = 0;
      let lookJitterY = 0;
      if (this.camShakeTime > 0) {
        this.camShakeTime = Math.max(0, this.camShakeTime - dt);
        const decay = this.camShakeDuration > 0 ? this.camShakeTime / this.camShakeDuration : 0;
        const mag = this.camShakeIntensity * decay * decay;
        const sx = (Math.random() - 0.5) * 2 * mag;
        const sy = (Math.random() - 0.5) * 2 * mag * 0.85;
        const sz = (Math.random() - 0.5) * mag * 0.5;
        this.camera.position.x += sx;
        this.camera.position.y += sy;
        this.camera.position.z += sz;
        lookJitterX = sx * 0.45;
        lookJitterY = sy * 0.45;
        if (this.camShakeTime <= 0) {
          this.camShakeIntensity = 0;
        }
      }
      this.camera.lookAt(lookJitterX, 1.25 + lookJitterY, -0.8);
    }

    // Update projectiles
    for (let i = this.activeProjectiles.length - 1; i >= 0; i--) {
      const pr = this.activeProjectiles[i];
      pr.t += dt / pr.duration;
      if (pr.t >= 1) {
        this.scene.remove(pr.mesh);
        pr.mesh.geometry.dispose();
        (pr.mesh.material as THREE.Material).dispose();
        this.activeProjectiles.splice(i, 1);
        pr.onImpact();
      } else {
        pr.mesh.position.lerpVectors(pr.start, pr.end, pr.t);
        pr.mesh.position.y += Math.sin(pr.t * Math.PI) * (pr.isAstralHigh ? 1.85 : 1.1);
        if (pr.isAstralHigh) {
          this.spawnSparks(pr.mesh.position, Math.random() > 0.4 ? 0xf4cc6c : 0xc084fc, 2, 1.1, 1.2, 3.8);
        } else if (Math.random() < 0.65) {
          this.spawnSparks(pr.mesh.position, pr.color, 1);
        }
      }
    }

    // Update expanding shockwave rings
    for (const r of this.shockwavePool) {
      if (r.life > 0) {
        r.life -= dt;
        if (r.life <= 0) {
          r.mesh.visible = false;
        } else {
          const t = 1 - r.life / r.maxLife;
          const easeOut = 1 - (1 - t) * (1 - t);
          r.mesh.scale.setScalar(0.25 + easeOut * r.maxScale);
          r.mat.opacity = (1 - t) * 0.92;
        }
      }
    }

    // Update luminous core flash spheres
    for (const f of this.flashPool) {
      if (f.life > 0) {
        f.life -= dt;
        if (f.life <= 0) {
          f.mesh.visible = false;
        } else {
          const t = 1 - f.life / f.maxLife;
          f.mesh.scale.setScalar(0.35 + t * f.maxScale);
          f.mat.opacity = (1 - t) * (1 - t) * 0.72;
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
          p.vel.y -= p.gravity * dt;
          const s = Math.max(0.05, (p.life / p.maxLife) * p.baseScale);
          p.mesh.scale.setScalar(s);
          p.mesh.rotation.x += dt * 7;
          p.mesh.rotation.y += dt * 6;
        }
      }
    }
  }

  public render(): void {
    this.composer.render();
  }

  public resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  }

  private createContactShadow(size: number): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(size, size);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, this.contactShadowMat);
    mesh.position.y = 0.03;
    return mesh;
  }

  private createContactShadowAt(x: number, z: number, size: number): THREE.Mesh {
    const m = this.createContactShadow(size);
    m.position.set(x, 0.03, z);
    return m;
  }

  private createHerbMesh(herbId: HerbId, hex: number): THREE.Group {
    const group = new THREE.Group();
    const glowMat = new THREE.MeshStandardMaterial({
      color: hex,
      emissive: hex,
      emissiveIntensity: 1.5,
      roughness: 0.25,
    });
    const stemMat = new THREE.MeshStandardMaterial({
      color: herbId === 'stormroot' ? 0x581c87 : 0x166534,
      roughness: 0.75,
    });

    // Subtle ground ring so herbs are easy to spot across realms
    const rGeo = new THREE.RingGeometry(0.45, 0.58, 18);
    rGeo.rotateX(-Math.PI / 2);
    const rMat = new THREE.MeshStandardMaterial({
      color: hex,
      emissive: hex,
      emissiveIntensity: 1.1,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(rGeo, rMat);
    ring.position.y = 0.04;
    group.add(ring);

    if (herbId === 'embercap') {
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.52, 8), new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.7 }));
      stalk.position.y = 0.26;
      group.add(stalk);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.36, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.6), glowMat);
      cap.position.y = 0.45;
      cap.castShadow = true;
      group.add(cap);
    } else if (herbId === 'stormroot') {
      for (let i = 0; i < 3; i++) {
        const ang = (i / 3) * Math.PI * 2;
        const spire = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.85, 6), i === 0 ? glowMat : stemMat);
        spire.position.set(Math.cos(ang) * 0.14, 0.4, Math.sin(ang) * 0.14);
        spire.rotation.z = (i - 1) * 0.22;
        spire.castShadow = true;
        group.add(spire);
      }
      const spark = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), glowMat);
      spark.position.y = 0.86;
      group.add(spark);
    } else {
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2;
        const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.62, 5), stemMat);
        leaf.position.set(Math.cos(ang) * 0.18, 0.28, Math.sin(ang) * 0.18);
        leaf.rotation.z = Math.cos(ang) * 0.5;
        leaf.rotation.x = Math.sin(ang) * 0.5;
        group.add(leaf);
      }
      const bloom = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), glowMat);
      bloom.position.y = 0.62;
      bloom.castShadow = true;
      group.add(bloom);
    }
    return group;
  }

  public syncRemotePlayers(players: RemotePlayerState[]): void {
    const activeIds = new Set<string>();
    for (const st of players) {
      activeIds.add(st.uid);
      let vis = this.remotePlayers.get(st.uid);
      if (!vis) {
        vis = this.createRemotePlayerVisual(st);
        this.remotePlayers.set(st.uid, vis);
        this.remotePlayersGroup.add(vis.root);
      }

      const prevSeq = vis.lastSeenSpellSeq;
      vis.state = st;
      vis.targetPos.set(st.x, st.y, st.z);
      vis.targetYaw = st.yaw;

      const styleSig = `${st.school}|${st.robeColor}|${st.hatStyle}|${st.weaponStyle}|${st.skinColor}|${st.hairColor}`;
      if (vis.styleSig !== styleSig) {
        this.applyRemoteWizardStyle(vis, st);
        vis.styleSig = styleSig;
      }

      if (vis.mountId !== st.mountId) {
        this.applyRemoteMount(vis, st.mountId);
      }

      vis.duelGroup.visible = st.inBattle;
      if (st.inBattle) {
        const tplId = st.battleEnemyTemplateId || 'courtyard_golem';
        if (vis.duelEnemyTemplateId !== tplId) {
          this.setRemoteDuelEnemy(vis, tplId);
        }
      }

      if (st.lastSpellSeq > prevSeq && prevSeq >= 0) {
        vis.lastSeenSpellSeq = st.lastSpellSeq;
        if (prevSeq > 0 || st.lastSpellName) {
          vis.spellBannerTimer = 2.6;
          const schoolHex = SCHOOL_INFO[st.lastSpellSchool || st.school]?.hex ?? 0xf4cc6c;
          const from = vis.root.position.clone().add(new THREE.Vector3(0, 1.35, 0));
          if (st.inBattle && vis.duelEnemyModel) {
            const to = vis.root.position
              .clone()
              .add(new THREE.Vector3(Math.sin(vis.root.rotation.y) * 3.1, 1.35, Math.cos(vis.root.rotation.y) * 3.1));
            const projGeo = new THREE.SphereGeometry(0.24, 10, 8);
            const projMat = new THREE.MeshStandardMaterial({
              color: schoolHex,
              emissive: schoolHex,
              emissiveIntensity: 2.0,
              roughness: 0.15,
            });
            const proj = new THREE.Mesh(projGeo, projMat);
            proj.position.copy(from);
            this.scene.add(proj);
            this.activeProjectiles.push({
              mesh: proj,
              start: from,
              end: to,
              t: 0,
              duration: 0.4,
              color: schoolHex,
              onImpact: () => this.spawnSparks(to, schoolHex, 18),
            });
          } else {
            this.spawnSparks(from, schoolHex, 16);
          }
        }
      }
    }

    for (const [uid, vis] of this.remotePlayers.entries()) {
      if (!activeIds.has(uid)) {
        this.remotePlayersGroup.remove(vis.root);
        this.remotePlayers.delete(uid);
      }
    }
  }

  private createRemotePlayerVisual(st: RemotePlayerState): RemotePlayerVisual {
    const root = new THREE.Group();
    root.position.set(st.x, st.y, st.z);
    root.rotation.y = st.yaw;
    root.add(this.createContactShadow(1.25));

    const aura = new ElementalAuraSystem(st.school);
    root.add(aura.root);

    const mountRoot = new THREE.Group();
    root.add(mountRoot);

    const materials: Record<string, THREE.MeshStandardMaterial> = {};
    const parts: Record<string, THREE.Object3D> = {};
    let model: THREE.Group | null = null;
    if (this.wizardTemplate) {
      model = this.wizardTemplate.clone(true);
      model.rotation.y = Math.PI;
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          const orig = obj.material as THREE.MeshStandardMaterial;
          if (orig && orig.name) {
            if (!materials[orig.name]) materials[orig.name] = orig.clone();
            obj.material = materials[orig.name];
          }
        }
        if (obj.name) parts[obj.name] = obj;
      });
      root.add(model);
    }

    // Remote Duel Circle visualization
    const duelGroup = new THREE.Group();
    const rGeo = new THREE.RingGeometry(2.6, 3.05, 36);
    rGeo.rotateX(-Math.PI / 2);
    const rMat = new THREE.MeshStandardMaterial({
      color: 0xf4cc6c,
      emissive: 0xf4cc6c,
      emissiveIntensity: 1.5,
      side: THREE.DoubleSide,
      roughness: 0.25,
    });
    const duelRing = new THREE.Mesh(rGeo, rMat);
    duelRing.position.set(0, 0.06, 1.55);
    duelGroup.add(duelRing);
    duelGroup.visible = st.inBattle;
    root.add(duelGroup);

    const vis: RemotePlayerVisual = {
      uid: st.uid,
      root,
      model,
      materials,
      parts,
      aura,
      mountRoot,
      mountModel: null,
      mountId: '',
      duelGroup,
      duelRing,
      duelEnemyModel: null,
      duelEnemyTemplateId: '',
      targetPos: new THREE.Vector3(st.x, st.y, st.z),
      targetYaw: st.yaw,
      state: st,
      lastSeenSpellSeq: st.lastSpellSeq,
      spellBannerTimer: 0,
      styleSig: '',
    };

    this.applyRemoteWizardStyle(vis, st);
    vis.styleSig = `${st.school}|${st.robeColor}|${st.hatStyle}|${st.weaponStyle}|${st.skinColor}|${st.hairColor}`;
    if (st.mountId) this.applyRemoteMount(vis, st.mountId);
    if (st.inBattle) this.setRemoteDuelEnemy(vis, st.battleEnemyTemplateId || 'courtyard_golem');
    return vis;
  }

  private applyRemoteWizardStyle(vis: RemotePlayerVisual, st: RemotePlayerState): void {
    const school = SCHOOL_INFO[st.school] || SCHOOL_INFO.ember;
    vis.aura.setSchool(st.school, false);
    if (vis.materials.WizardRobeMat) vis.materials.WizardRobeMat.color.set(st.robeColor || '#2b47a8');
    if (vis.materials.WizardHoodInnerMat) {
      vis.materials.WizardHoodInnerMat.color.set(st.robeColor || '#2b47a8').multiplyScalar(0.16);
    }
    if (vis.materials.WizardSkinMat) vis.materials.WizardSkinMat.color.set(st.skinColor || '#f2c9a6');
    if (vis.materials.WizardHairMat) vis.materials.WizardHairMat.color.set(st.hairColor || '#3b2416');
    if (vis.materials.StaffOrbMat) {
      vis.materials.StaffOrbMat.color.set(school.color);
      vis.materials.StaffOrbMat.emissive.set(school.color);
      vis.materials.StaffOrbMat.emissiveIntensity = 1.8;
    }
    if (vis.parts.HatPointed) vis.parts.HatPointed.visible = st.hatStyle === 'pointed';
    if (vis.parts.HatHood) vis.parts.HatHood.visible = st.hatStyle === 'hood';
    if (vis.parts.HatCrown) vis.parts.HatCrown.visible = st.hatStyle === 'crown';
    if (vis.parts.WeaponStaff) vis.parts.WeaponStaff.visible = st.weaponStyle === 'staff' || st.weaponStyle === 'twin';
    if (vis.parts.WeaponTome) vis.parts.WeaponTome.visible = st.weaponStyle === 'tome' || st.weaponStyle === 'twin';
  }

  private applyRemoteMount(vis: RemotePlayerVisual, mountId: '' | MountId): void {
    vis.mountId = mountId;
    while (vis.mountRoot.children.length > 0) {
      vis.mountRoot.remove(vis.mountRoot.children[0]);
    }
    vis.mountModel = null;
    if (mountId && MOUNT_MAP[mountId]) {
      const def = MOUNT_MAP[mountId];
      const tpl = this.mountTemplates[def.modelName];
      if (tpl) {
        const clone = tpl.clone(true);
        clone.rotation.y = Math.PI;
        this.enableShadows(clone);
        vis.mountModel = clone;
        vis.mountRoot.add(clone);
      }
      vis.mountRoot.position.y = mountId === 'flying_carpet' ? 0.52 : 0;
      if (vis.model) vis.model.position.y = def.riderHeight;
    } else {
      if (vis.model) vis.model.position.y = 0;
    }
  }

  private setRemoteDuelEnemy(vis: RemotePlayerVisual, templateId: string): void {
    if (vis.duelEnemyModel) {
      vis.duelGroup.remove(vis.duelEnemyModel);
      vis.duelEnemyModel = null;
    }
    vis.duelEnemyTemplateId = templateId;
    const tpl = ENEMY_TEMPLATES[templateId] || ENEMY_TEMPLATES.courtyard_golem;
    const raw = this.enemyTemplates[tpl.modelName];
    if (raw) {
      const clone = raw.clone(true);
      clone.scale.setScalar(tpl.isFinalBoss ? 1.15 : tpl.isBoss ? 1.05 : 0.9);
      clone.position.set(0, 0, 3.15);
      clone.lookAt(0, 0, 0);
      this.enableShadows(clone);
      vis.duelGroup.add(clone);
      vis.duelEnemyModel = clone;
    }
  }

  private updateRemotePlayers(dt: number): void {
    const lerpF = Math.min(1, dt * 8);
    for (const vis of this.remotePlayers.values()) {
      vis.root.position.lerp(vis.targetPos, lerpF);
      // Shortest angle interpolation
      let dyaw = vis.targetYaw - vis.root.rotation.y;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      vis.root.rotation.y += dyaw * lerpF;

      const moving = !vis.state.inBattle && vis.state.moveSpeed > 0.3;
      const stride = moving ? Math.sin(this.animTime * 10) * 0.5 : 0;
      if (vis.parts.LeftLegPivot) vis.parts.LeftLegPivot.rotation.x = vis.mountId ? -0.18 : stride;
      if (vis.parts.RightLegPivot) vis.parts.RightLegPivot.rotation.x = vis.mountId ? -0.18 : -stride;
      if (vis.parts.LeftArmPivot) vis.parts.LeftArmPivot.rotation.x = -stride * 0.55;
      if (vis.parts.RightArmPivot) vis.parts.RightArmPivot.rotation.x = stride * 0.55 - 0.1;

      if (vis.mountId === 'flying_carpet' && vis.mountModel) {
        const hover = 0.52 + Math.sin(this.animTime * 3.2) * 0.12;
        vis.mountRoot.position.y = hover;
        if (vis.model) vis.model.position.y = hover + 0.16;
      }

      if (vis.duelGroup.visible) {
        vis.duelRing.rotation.z = this.animTime * 0.5;
        if (vis.duelEnemyModel) {
          vis.duelEnemyModel.position.y = Math.sin(this.animTime * 2.5) * 0.08;
        }
      }

      if (vis.spellBannerTimer > 0) {
        vis.spellBannerTimer = Math.max(0, vis.spellBannerTimer - dt);
      }

      vis.aura.update(dt, vis.state.inBattle ? 'battle' : 'playing', vis.model?.position.y || 0, vis.state.moveSpeed);
    }
  }

  public getRemotePlayerLabels(): RemotePlayerLabelData[] {
    if (!this.remotePlayersGroup.visible) return [];
    const out: RemotePlayerLabelData[] = [];
    for (const vis of this.remotePlayers.values()) {
      const worldPt = vis.root.position.clone().add(new THREE.Vector3(0, vis.mountId ? 3.25 : 2.65, 0));
      const v = worldPt.project(this.camera);
      if (v.z < -1 || v.z > 1) continue;
      const x = (v.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-v.y * 0.5 + 0.5) * window.innerHeight;
      if (x < -80 || x > window.innerWidth + 80 || y < -80 || y > window.innerHeight + 80) continue;

      const sInfo = SCHOOL_INFO[vis.state.school] || SCHOOL_INFO.ember;
      const spellSchool = vis.state.lastSpellSchool ? SCHOOL_INFO[vis.state.lastSpellSchool] : sInfo;
      out.push({
        uid: vis.uid,
        x,
        y,
        name: vis.state.displayName,
        level: vis.state.level,
        schoolColor: sInfo.color,
        inBattle: vis.state.inBattle,
        enemyName: vis.state.battleEnemyName,
        hp: vis.state.battlePlayerHp,
        maxHp: Math.max(1, vis.state.battlePlayerMaxHp),
        enemyHp: vis.state.battleEnemyHp,
        enemyMaxHp: Math.max(1, vis.state.battleEnemyMaxHp),
        lastSpellName: vis.state.lastSpellName,
        lastSpellColor: spellSchool?.color || '#f4cc6c',
        showSpell: vis.spellBannerTimer > 0 && Boolean(vis.state.lastSpellName),
      });
    }
    return out;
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
