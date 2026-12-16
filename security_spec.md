# ParkGuard Firestore Security Specification

## 1. Data Invariants

1. **Zero Unauthenticated Access**: Every collection is denied by default (`/{document=**}`). All read and write operations require an authenticated, email-verified Google user (`request.auth != null && request.auth.token.email_verified == true`).
2. **PII Isolation**: `users/{userId}` contains private email and Stripe customer identifiers. Only the owning user (`request.auth.uid == userId`) or a verified admin (`isAdmin()`) may read it. Non-admins cannot list `users`.
3. **Anti-Privilege-Escalation**: A non-admin creating or updating `users/{userId}` can never set `role: "admin"`. Only verified admins (bootstrapped owner email with `email_verified == true` or existing document in `admins/{uid}`) can grant admin roles or modify `lotSettings`.
4. **Owner-Scoped Queries**: Every `allow list` rule enforces `isAdmin() || resource.data.ownerUid == request.auth.uid`. Client-side query filtering is never trusted.
5. **Temporal Integrity & Immutability**: `createdAt` must equal `request.time` on create and remain immutable on update. `updatedAt` must equal `request.time` on every write. `ownerUid` and `uid` remain immutable after creation.
6. **Terminal State Locking**: Once a `parkingSession` is `completed` and `paid`, or a `monthlyInvoice` is `paid`, non-admins are locked out of modifying it.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Privilege Escalation on Create (`users/{uid}`)**: Non-admin attempts `{ role: "admin", ... }` during signup.
2. **Privilege Escalation on Update (`users/{uid}`)**: Non-admin attempts `update({ role: "admin" })`.
3. **Ghost / Shadow Field Injection (`vehicles/{id}`)**: Owner injects `{ isFreeForever: true }` alongside valid vehicle fields.
4. **Cross-User PII Read (`users/{otherUid}`)**: Driver A tries to `get` Driver B's profile document.
5. **Blanket User Scraping (`users`)**: Driver A tries to `list` the entire `users` collection.
6. **Identity Spoofing on Vehicle Create (`vehicles/{id}`)**: Driver A tries to create a vehicle with `ownerUid: "driver-b"`.
7. **Unverified Admin Email Spoof (`lotSettings/default`)**: Attacker with matching email claim but `email_verified: false` tries to update hourly rates.
8. **ID Poisoning (`vehicles/{1.5KB-invalid-id}`)**: Attacker supplies document ID containing spaces, slashes, or >128 chars.
9. **Value Poisoning (`vehicles/{id}`)**: Driver updates `plateNumber` with a 500-character junk string or non-alphanumeric payload.
10. **Session Forgery (`parkingSessions/{id}`)**: Non-admin driver tries to create a pre-completed or pre-paid session (`status: "completed", paymentStatus: "paid"`).
11. **Terminal State Tampering (`monthlyInvoices/{id}`)**: Driver tries to alter `amountDueInr` on a `paid` invoice.
12. **Client-Foraged Timestamp (`parkingSessions/{id}`)**: Caller supplies a backdated `createdAt` or `updatedAt` that does not match `request.time`.
