import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  GearSlot,
  MountId,
  RealmId,
  RemotePlayerState,
  SaveData,
  SchoolId,
  WizardCustomization,
} from './types';

export interface LocalPresenceInput {
  customization: WizardCustomization;
  level: number;
  realm: RealmId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  moveSpeed: number;
  mountId: MountId | null;
  inBattle: boolean;
  battleEnemyName: string;
  battleEnemyTemplateId: string;
  battleRound: number;
  battlePlayerHp: number;
  battlePlayerMaxHp: number;
  battleEnemyHp: number;
  battleEnemyMaxHp: number;
  lastSpellName: string;
  lastSpellSchool: '' | SchoolId;
  lastSpellSeq: number;
  petName: string;
  petLevel: number;
  battlesWon: number;
  equippedGear: Record<GearSlot, string>;
  deckCardIds: string[];
}

const VALID_HEX = /^#[0-9a-fA-F]{3,8}$/;
const VALID_REALMS = new Set<string>([
  'sunlit_courtyard',
  'whispering_wilds',
  'tempest_crags',
  'obsidian_spire',
]);

function safeHex(color: string | undefined, fallback: string): string {
  const c = (color || '').trim();
  return VALID_HEX.test(c) ? c.slice(0, 12) : fallback;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function clampInt(n: number, min: number, max: number): number {
  return Math.round(clamp(n, min, max));
}

const VALID_ITEM_ID = /^[a-zA-Z0-9_\-]+$/;

function safeItemId(id: unknown): string {
  if (typeof id !== 'string') return '';
  const trimmed = id.trim().slice(0, 48);
  return VALID_ITEM_ID.test(trimmed) ? trimmed : '';
}

function sanitizeEquippedGear(raw: unknown): Record<GearSlot, string> {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    hat: safeItemId(src.hat),
    robe: safeItemId(src.robe),
    boots: safeItemId(src.boots),
    staff: safeItemId(src.staff),
    tome: safeItemId(src.tome),
  };
}

function sanitizeDeckCards(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    const clean = safeItemId(entry);
    if (clean) out.push(clean);
    if (out.length >= 40) break;
  }
  return out;
}

function sanitizeSavePayload(save: SaveData): SaveData {
  // Strip undefined values so Firestore accepts cleanly
  return JSON.parse(JSON.stringify(save)) as SaveData;
}

export class MultiplayerService {
  public user: User | null = null;
  public authReady = false;
  public remotePlayers: RemotePlayerState[] = [];

  private presenceUnsub: Unsubscribe | null = null;
  private activeSubscribedRealm: RealmId | null = null;
  private hasCreatedCloudSave = false;
  private hasCreatedPresence = false;
  private lastWriteMs = 0;
  private lastSerializedSig = '';
  private writeInFlight = false;
  private onAuthChangeCb: (user: User | null) => void;
  private onRemotePlayersCb: (players: RemotePlayerState[]) => void;

  constructor(
    onAuthChange: (user: User | null) => void,
    onRemotePlayers: (players: RemotePlayerState[]) => void
  ) {
    this.onAuthChangeCb = onAuthChange;
    this.onRemotePlayersCb = onRemotePlayers;

    onAuthStateChanged(auth, (u) => {
      this.user = u;
      this.authReady = true;
      this.hasCreatedCloudSave = false;
      this.hasCreatedPresence = false;
      this.lastSerializedSig = '';
      if (!u) {
        this.unsubscribePresence();
        this.remotePlayers = [];
        this.onRemotePlayersCb([]);
      }
      this.onAuthChangeCb(u);
    });

    window.addEventListener('beforeunload', () => {
      this.removeOwnPresence();
    });
  }

  public isSignedInVerified(): boolean {
    return Boolean(this.user && this.user.emailVerified);
  }

  public async signInWithGoogle(): Promise<User | null> {
    const res = await signInWithPopup(auth, googleProvider);
    return res.user;
  }

  public async signOutUser(): Promise<void> {
    await this.removeOwnPresenceAsync();
    this.unsubscribePresence();
    await signOut(auth);
  }

  public async loadCloudSave(): Promise<SaveData | null> {
    const uid = this.user?.uid;
    if (!uid) return null;
    const path = `saves/${uid}`;
    try {
      const snap = await getDoc(doc(db, 'saves', uid));
      if (!snap.exists()) {
        this.hasCreatedCloudSave = false;
        return null;
      }
      this.hasCreatedCloudSave = true;
      const data = snap.data() as { saveData?: SaveData };
      if (data && data.saveData && data.saveData.customization && data.saveData.progression) {
        return data.saveData;
      }
      return null;
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  }

  public async saveCloudSave(save: SaveData): Promise<void> {
    const u = this.user;
    if (!u || !u.emailVerified) return;
    const uid = u.uid;
    const path = `saves/${uid}`;
    const displayName = (save.customization.name || 'Spellweaver').trim().slice(0, 20) || 'Spellweaver';
    const realm: RealmId = VALID_REALMS.has(save.realm) ? save.realm : 'sunlit_courtyard';
    const cleanSave = sanitizeSavePayload(save);

    try {
      const docRef = doc(db, 'saves', uid);
      if (!this.hasCreatedCloudSave) {
        const existing = await getDoc(docRef);
        if (existing.exists()) {
          this.hasCreatedCloudSave = true;
        }
      }

      if (this.hasCreatedCloudSave) {
        await setDoc(
          docRef,
          {
            schemaVersion: 2,
            displayName,
            realm,
            saveData: cleanSave,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } else {
        await setDoc(docRef, {
          ownerId: uid,
          schemaVersion: 2,
          displayName,
          realm,
          saveData: cleanSave,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        this.hasCreatedCloudSave = true;
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }

  public async deleteCloudSave(): Promise<void> {
    const u = this.user;
    if (!u || !u.emailVerified) return;
    const path = `saves/${u.uid}`;
    try {
      await deleteDoc(doc(db, 'saves', u.uid));
      this.hasCreatedCloudSave = false;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }

  public subscribeToRealm(realm: RealmId): void {
    if (!this.authReady || !this.user) {
      this.activeSubscribedRealm = realm;
      return;
    }
    if (this.activeSubscribedRealm === realm && this.presenceUnsub) return;

    this.unsubscribePresence();
    this.activeSubscribedRealm = realm;
    const path = 'presence';
    const q = query(
      collection(db, path),
      where('realm', '==', realm),
      limit(20)
    );

    this.presenceUnsub = onSnapshot(
      q,
      (snap) => {
        const now = Date.now();
        const myUid = this.user?.uid;
        const list: RemotePlayerState[] = [];
        snap.forEach((docSnap) => {
          if (docSnap.id === myUid) return;
          const d = docSnap.data() as Record<string, unknown>;
          const upd = d.updatedAt as { toMillis?: () => number } | undefined;
          const updatedAtMs = upd && typeof upd.toMillis === 'function' ? upd.toMillis() : now;
          // Hide stale disconnected presence older than 2 minutes
          if (now - updatedAtMs > 120_000) return;

          list.push({
            uid: String(d.uid || docSnap.id),
            displayName: String(d.displayName || 'Spellweaver'),
            school: (d.school as SchoolId) || 'ember',
            robeColor: String(d.robeColor || '#2b47a8'),
            hatStyle: (d.hatStyle as RemotePlayerState['hatStyle']) || 'pointed',
            weaponStyle: (d.weaponStyle as RemotePlayerState['weaponStyle']) || 'staff',
            skinColor: String(d.skinColor || '#f2c9a6'),
            hairColor: String(d.hairColor || '#3b2416'),
            level: Number(d.level || 1),
            realm: (d.realm as RealmId) || realm,
            x: Number(d.x || 0),
            y: Number(d.y || 0),
            z: Number(d.z || 0),
            yaw: Number(d.yaw || 0),
            moveSpeed: Number(d.moveSpeed || 0),
            mountId: (d.mountId as '' | MountId) || '',
            inBattle: Boolean(d.inBattle),
            battleEnemyName: String(d.battleEnemyName || ''),
            battleEnemyTemplateId: String(d.battleEnemyTemplateId || ''),
            battleRound: Number(d.battleRound || 0),
            battlePlayerHp: Number(d.battlePlayerHp || 0),
            battlePlayerMaxHp: Number(d.battlePlayerMaxHp || 1),
            battleEnemyHp: Number(d.battleEnemyHp || 0),
            battleEnemyMaxHp: Number(d.battleEnemyMaxHp || 0),
            lastSpellName: String(d.lastSpellName || ''),
            lastSpellSchool: (d.lastSpellSchool as '' | SchoolId) || '',
            lastSpellSeq: Number(d.lastSpellSeq || 0),
            petName: String(d.petName || 'Spark'),
            petLevel: Number(d.petLevel || 1),
            battlesWon: Number(d.battlesWon || 0),
            equippedGear: sanitizeEquippedGear(d.equippedGear),
            deckCardIds: sanitizeDeckCards(d.deckCardIds),
            updatedAtMs,
          });
        });
        this.remotePlayers = list;
        this.onRemotePlayersCb(list);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, path);
        } catch {
          // Keep game playable if listener fails transiently
        }
      }
    );
  }

  public unsubscribePresence(): void {
    if (this.presenceUnsub) {
      this.presenceUnsub();
      this.presenceUnsub = null;
    }
    this.activeSubscribedRealm = null;
  }

  public publishPresence(input: LocalPresenceInput, force = false): void {
    const u = this.user;
    if (!u || !u.emailVerified || this.writeInFlight) return;

    const now = Date.now();
    // Respect quota efficiency: throttle continuous position updates to >= 1200ms unless forced (realm switch / battle / spell)
    if (!force && now - this.lastWriteMs < 1200) return;

    const payload = {
      uid: u.uid,
      displayName: (input.customization.name || 'Spellweaver').trim().slice(0, 20) || 'Spellweaver',
      school: input.customization.school,
      robeColor: safeHex(input.customization.robeColor, '#2b47a8'),
      hatStyle: input.customization.hatStyle,
      weaponStyle: input.customization.weaponStyle,
      skinColor: safeHex(input.customization.skinColor, '#f2c9a6'),
      hairColor: safeHex(input.customization.hairColor, '#3b2416'),
      level: clampInt(input.level, 1, 100),
      realm: VALID_REALMS.has(input.realm) ? input.realm : 'sunlit_courtyard',
      x: Math.round(clamp(input.x, -44, 44) * 100) / 100,
      y: Math.round(clamp(input.y, -4, 28) * 100) / 100,
      z: Math.round(clamp(input.z, -44, 44) * 100) / 100,
      yaw: Math.round(clamp(input.yaw, -95, 95) * 100) / 100,
      moveSpeed: Math.round(clamp(input.moveSpeed, 0, 28) * 10) / 10,
      mountId: input.mountId || '',
      inBattle: Boolean(input.inBattle),
      battleEnemyName: (input.battleEnemyName || '').slice(0, 48),
      battleEnemyTemplateId: (input.battleEnemyTemplateId || '').slice(0, 40),
      battleRound: clampInt(input.battleRound, 0, 500),
      battlePlayerHp: clampInt(input.battlePlayerHp, 0, 50000),
      battlePlayerMaxHp: clampInt(input.battlePlayerMaxHp, 1, 50000),
      battleEnemyHp: clampInt(input.battleEnemyHp, 0, 50000),
      battleEnemyMaxHp: clampInt(input.battleEnemyMaxHp, 0, 50000),
      lastSpellName: (input.lastSpellName || '').slice(0, 40),
      lastSpellSchool: input.lastSpellSchool || '',
      lastSpellSeq: clampInt(input.lastSpellSeq, 0, 1000000),
      petName: (input.petName || 'Spark').trim().slice(0, 24) || 'Spark',
      petLevel: clampInt(input.petLevel, 1, 100),
      battlesWon: clampInt(input.battlesWon, 0, 1000000),
      equippedGear: sanitizeEquippedGear(input.equippedGear),
      deckCardIds: sanitizeDeckCards(input.deckCardIds),
    };

    const sig = JSON.stringify(payload);
    // Skip no-op writes if player hasn't moved/changed (still allow heartbeat every 25s)
    if (!force && sig === this.lastSerializedSig && now - this.lastWriteMs < 25000) {
      return;
    }

    this.lastWriteMs = now;
    this.lastSerializedSig = sig;
    this.writeInFlight = true;

    const docRef = doc(db, 'presence', u.uid);
    const path = `presence/${u.uid}`;

    const writePromise = this.hasCreatedPresence
      ? setDoc(
          docRef,
          {
            displayName: payload.displayName,
            school: payload.school,
            robeColor: payload.robeColor,
            hatStyle: payload.hatStyle,
            weaponStyle: payload.weaponStyle,
            skinColor: payload.skinColor,
            hairColor: payload.hairColor,
            level: payload.level,
            realm: payload.realm,
            x: payload.x,
            y: payload.y,
            z: payload.z,
            yaw: payload.yaw,
            moveSpeed: payload.moveSpeed,
            mountId: payload.mountId,
            inBattle: payload.inBattle,
            battleEnemyName: payload.battleEnemyName,
            battleEnemyTemplateId: payload.battleEnemyTemplateId,
            battleRound: payload.battleRound,
            battlePlayerHp: payload.battlePlayerHp,
            battlePlayerMaxHp: payload.battlePlayerMaxHp,
            battleEnemyHp: payload.battleEnemyHp,
            battleEnemyMaxHp: payload.battleEnemyMaxHp,
            lastSpellName: payload.lastSpellName,
            lastSpellSchool: payload.lastSpellSchool,
            lastSpellSeq: payload.lastSpellSeq,
            petName: payload.petName,
            petLevel: payload.petLevel,
            battlesWon: payload.battlesWon,
            equippedGear: payload.equippedGear,
            deckCardIds: payload.deckCardIds,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        )
      : setDoc(docRef, {
          ...payload,
          updatedAt: serverTimestamp(),
        }).then(() => {
          this.hasCreatedPresence = true;
        });

    writePromise
      .catch((err) => {
        try {
          handleFirestoreError(err, OperationType.WRITE, path);
        } catch {
          // Avoid crashing animation loop on transient errors
        }
      })
      .finally(() => {
        this.writeInFlight = false;
      });
  }

  private removeOwnPresence(): void {
    const u = this.user;
    if (!u || !u.emailVerified || !this.hasCreatedPresence) return;
    void deleteDoc(doc(db, 'presence', u.uid)).catch(() => {});
  }

  public async removeOwnPresenceAsync(): Promise<void> {
    const u = this.user;
    if (!u || !u.emailVerified || !this.hasCreatedPresence) return;
    try {
      await deleteDoc(doc(db, 'presence', u.uid));
      this.hasCreatedPresence = false;
    } catch {
      // Ignore cleanup failure on sign out
    }
  }
}
