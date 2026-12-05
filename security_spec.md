# Security Specification & Payload-First Verification (`comments`)

## 1. Data Invariants
1. **No PII Exposure**: Public `/comments/{commentId}` documents never store `email`, `phone`, or private credentials.
2. **Author Identity Integrity**: On `create`, `authorId` must strictly equal `request.auth.uid`, and the caller must have `request.auth.token.email_verified == true`.
3. **Strict Schema & Size Bounds**: Every document must contain only `['authorId', 'authorName', 'roomTag', 'message', 'status', 'createdAt']`, with `authorName` 1..60 chars, `message` 2..600 chars, `roomTag` in `['Umum', 'Kamar 01', 'Kamar 02', 'Kamar 03', 'Kamar 04', 'Kamar 05', 'Kamar 06', 'Kamar 07', 'Kamar 08', 'Kamar 09']`, and `status == 'published'`.
4. **Temporal Integrity**: `createdAt` must strictly equal `request.time`.
5. **Immutable Published Comments**: Updates to comments are denied (`allow update: if false`), and `delete` is restricted strictly to the original `authorId` or the verified bootstrapped admin (`niladonat2@gmail.com`).
6. **Secure List & Get Queries**: Both `get` and `list` verify `status == 'published'` directly in rules so unpublished or malformed records can never be listed or fetched.

## 2. The "Dirty Dozen" Adversarial Payloads (Expected: `PERMISSION_DENIED`)
1. Unauthenticated `create` (`request.auth == null`).
2. Unverified email `create` (`request.auth.token.email_verified == false`).
3. Identity spoofing `create` (`authorId` set to another user's UID).
4. Shadow field injection (`extra: true` or `isAdmin: true` added to payload).
5. Missing required field (`message` omitted).
6. Oversized `authorName` (`61+` chars) or empty `authorName` (`""`).
7. Oversized `message` (`601+` chars) or too-short `message` (`"a"`).
8. Disallowed `roomTag` (`"AdminRoom"`).
9. Disallowed `status` (`"hidden"` or `"pending"`).
10. Client-forged `createdAt` timestamp (not equal to `request.time`).
11. Poisoned document ID (`commentId` containing invalid characters or >128 chars).
12. Unauthorized `delete` or `update` by a non-author / non-verified admin.
