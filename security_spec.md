# Spellweaver's Odyssey — Firestore Security Specification

## 1. Data Invariants
1. **Strict Ownership of Cloud Saves**: Every document under `/saves/{userId}` can only be read, created, updated, or deleted by the verified user where `request.auth.uid == userId && incoming().ownerId == request.auth.uid`.
2. **Zero PII in Multiplayer Presence**: `/presence/{userId}` never stores `email`, `phone`, `address`, or tokens. It only stores avatar visual properties, coordinates, realm, mount, and active duel telemetry.
3. **Immutable Identity Fields**: `ownerId` and `createdAt` on `/saves/{userId}`, and `uid` on `/presence/{userId}`, can never be changed on update.
4. **Verified Auth & Server Timestamps**: Write operations require `request.auth != null && request.auth.token.email_verified == true`. All `createdAt` and `updatedAt` fields must equal `request.time`.
5. **Bounded Coordinates & Strings**: World coordinates `x, y, z` are bounded within `[-45, 45]`, levels within `[1, 100]`, names within `1..20` chars, and hex colors must match `^#[0-9a-fA-F]{3,8}$`.
6. **No Shadow Fields**: Both `create` and `update` enforce strict `hasAll` / `hasOnly` and `affectedKeys().hasOnly(...)` allowlists.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Cross-user save read**: User B attempts `get /saves/{userA}` → `PERMISSION_DENIED`.
2. **Cross-user save overwrite**: User B attempts `update /saves/{userA}` → `PERMISSION_DENIED`.
3. **Spoofed ownerId on create**: User A creates `/saves/{userA}` with `ownerId: "userB"` → `PERMISSION_DENIED`.
4. **Mutating createdAt**: User A updates `/saves/{userA}` modifying `createdAt` → `PERMISSION_DENIED`.
5. **Shadow field on save**: User A creates `/saves/{userA}` with `isAdmin: true` → `PERMISSION_DENIED`.
6. **Unverified email write**: User with `email_verified: false` attempts `set /presence/{uid}` → `PERMISSION_DENIED`.
7. **Client-forged timestamp**: User sets `updatedAt` to a client `Timestamp` instead of `request.time` → `PERMISSION_DENIED`.
8. **Cross-user presence spoof**: User B writes `/presence/{userA}` → `PERMISSION_DENIED`.
9. **ID poisoning**: Client writes `/presence/{150-char-invalid-id}` → `PERMISSION_DENIED`.
10. **Coordinate overflow / DoS**: Client sets `x: 999999` in `/presence/{uid}` → `PERMISSION_DENIED`.
11. **Invalid color / XSS payload**: Client sets `robeColor: "url(javascript:alert(1))"` → `PERMISSION_DENIED`.
12. **Blanket save list scraping**: Any user runs `list /saves` → `PERMISSION_DENIED`.
