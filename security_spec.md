# Security Specification & Payload-First Verification (`comments`, `site_config`, `visitor_sessions`, `activity_logs`)

## 1. Data Invariants
1. **Admin RBAC**: Only verified Google accounts with lowercase email in `['kangbas9411@gmail.com', 'tomyabdy@gmail.com', 'niladonat2@gmail.com']` (or an `/admins/{uid}` record) have admin privileges to modify `/site_config/portal`, read all `/visitor_sessions`, or read/delete `/activity_logs`.
2. **PII Isolation**: Visitor emails in `/visitor_sessions/{sessionUid}` are strictly restricted to `sessionUid == request.auth.uid || isAdmin()`, and `list` queries on `/visitor_sessions` and `/activity_logs` are strictly restricted to `isAdmin()`.
3. **No Email Spoofing on Writes**: Every visitor session and activity log write mandates `request.auth.token.email_verified == true`, `uid == request.auth.uid`, and `email.lower() == request.auth.token.email.lower()`.
4. **Public Layout Config (`site_config/portal`)**: Contains zero PII; `get` is restricted specifically to `configId == 'portal'`, `list` is denied (`false`), and writes are strictly `isAdmin()` with bounded strings, bounded `gridColumns` (1..4), and bounded `rooms` array (`size() <= 15`).
5. **Temporal & Schema Integrity**: All `createdAt`, `firstEnteredAt` (on create), `lastSeenAt`, and `updatedAt` timestamps must strictly equal `request.time`. On `/visitor_sessions/{sessionUid}` updates, `uid` and `firstEnteredAt` are immutable and `loginCount` can only remain unchanged or increment by `1`.
6. **Immutable Comments & Logs**: Updates to `/comments` and `/activity_logs` are denied (`allow update: if false`).

## 2. The "Dirty Dozen" Adversarial Payloads (Expected: `PERMISSION_DENIED`)
1. Unauthenticated `create` on `/comments`, `/visitor_sessions`, `/activity_logs`, or `/site_config/portal`.
2. Unverified email `create` (`request.auth.token.email_verified == false`).
3. Identity spoofing (`uid` or `authorId` set to another user's UID, or `email` set to a different email than `request.auth.token.email`).
4. Non-admin attempting `write` on `/site_config/portal` or `list` on `/visitor_sessions` / `/activity_logs`.
5. Non-admin attempting `get` on `/visitor_sessions/{otherUid}` (PII leak test).
6. Shadow field injection (`isAdmin: true` or `extra: 1`) on any collection.
7. Non-portal config ID (`allow get` on `/site_config/secrets` or `allow list` on `/site_config`).
8. Invalid `gridColumns` (`0` or `10`) or oversized `rooms` array (`16+` entries) in `/site_config/portal`.
9. Tampering with immutable `firstEnteredAt` or jumping `loginCount` by `+100` on `/visitor_sessions` update.
10. Client-forged `createdAt`, `lastSeenAt`, or `updatedAt` not equal to `request.time`.
11. Poisoned document ID (`commentId`, `sessionUid`, or `logId` containing `/` or >128 chars).
12. Unauthorized `update` on `/comments` or `/activity_logs`, or unauthorized `delete` by non-admin.
