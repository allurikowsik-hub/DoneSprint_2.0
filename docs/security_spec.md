# DoneSprint Security Specification

## Access Control Invariants
1. **Default Deny**: All paths not explicitly matched are denied for both reads and writes.
2. **Verified Authentication**: Every allowed operation requires `request.auth != null` and `request.auth.token.email_verified == true`.
3. **Strict Owner Isolation (PII)**:
   - `/users/{userId}` can only be read (`get`) and written (`create`/`update`) when `request.auth.uid == userId`.
   - `list` and `delete` are denied on `/users/{userId}` so no user can enumerate accounts or email addresses.
   - `/users/{userId}/dailyUsage/{dateKey}` can only be read (`get`/`list`) and written (`create`/`update`) when `request.auth.uid == userId`. `delete` is denied.
4. **Authoritative Server Enforcement**:
   - The client-side Firestore `dailyUsage` document is only a UI mirror of the user's quota.
   - Real quota enforcement happens strictly on the Express server (`/server/quota.ts`) using verified Firebase ID tokens (`verifyIdToken`) and persists per-`uid` UTC daily counts server-side.
   - `SARVAM_API_KEY` is never exposed to or accepted from the browser.
5. **Schema & Bounds Validation**:
   - Strict `hasAll` and `hasOnly` key checks on all `create` operations.
   - `affectedKeys().hasOnly(...)` on all `update` operations to guarantee immutability of `uid`, `email`, `createdAt`, `userId`, and `dateKey`.
   - `request.time` enforced for `createdAt`, `updatedAt`, and `lastSignInAt`.
   - String length and integer range bounds enforced on all fields.

## Dirty Dozen Adversarial Checks
1. Unauthenticated read of `/users/alice` → DENIED.
2. Authenticated `bob` reading `/users/alice` → DENIED.
3. Authenticated `bob` listing `/users` → DENIED.
4. Unverified email token writing `/users/alice` → DENIED.
5. `alice` updating `uid` or `email` or `createdAt` on `/users/alice` → DENIED.
6. `alice` injecting extra field `isAdmin: true` on `/users/alice` → DENIED.
7. `alice` setting `photoURL` longer than 500 chars → DENIED.
8. `alice` forging `createdAt` to past timestamp instead of `request.time` → DENIED.
9. `bob` reading `/users/alice/dailyUsage/2026-12-28` → DENIED.
10. `alice` writing invalid date key `not-a-date` under `/users/alice/dailyUsage/not-a-date` → DENIED.
11. `alice` writing negative `used` or `remaining` or `used + remaining != limit` mismatch → DENIED.
12. `alice` deleting `/users/alice/dailyUsage/2026-12-28` → DENIED.
