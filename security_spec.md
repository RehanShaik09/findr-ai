# FINDR AI Security Specification (Phase 0 — Payload-First Security TDD)

## 1. Data Invariants

1. **Identity & Ownership**: Every `ItemReport` must have `reporterUid == request.auth.uid` on create and remain immutable on update.
2. **Private Secret Isolation**: `reports/{reportId}/private/secret` must be strictly isolated to the parent report's `reporterUid` (via `get()` Master Gate) or verified Admin; no other user may read, list, or overwrite private identifying characteristics.
3. **Participant Scoped Matches & Verifications**: Only the lost-item owner, found-item owner (`request.auth.uid in participants`), or Admin may read, list, or transition a `MatchRecord` or `VerificationRecord`.
4. **Validated Recovery Transitions & Terminal Locking**: Once `recoveryStatus` reaches `'Recovered'` or `'Rejected'`, further non-admin updates are blocked. Transitioning to `'Recovered'` requires `humanConfirmedBy` to be non-empty.
5. **Temporal Integrity**: `createdAt` (on create) and `updatedAt` (on create/update) must strictly equal `request.time`.
6. **Bounded Payloads & Path Hardening**: Every document ID must match `^[a-zA-Z0-9_\-]+$` (<= 128 chars), every string must have explicit `.size()` bounds, and every array must enforce strict size limits.
7. **Sanitized Agent Logging**: `agentLogs` are append-only (`update` and `delete` denied for non-admins) and scoped to `ownerUid == request.auth.uid`.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Expected Result |
|---|--------------|-------------|-----------------|
| 1 | Identity Spoofing: create report with another user's `reporterUid` | `/reports/rep_spoof` | `PERMISSION_DENIED` |
| 2 | Shadow Field Injection: create report with ghost key `isVerified: true` | `/reports/rep_ghost` | `PERMISSION_DENIED` |
| 3 | Private Secret Theft: non-owner reads `/reports/{id}/private/secret` | `/reports/rep_1/private/secret` | `PERMISSION_DENIED` |
| 4 | Unverified Email Write: write when `email_verified == false` | `/reports/rep_unver` | `PERMISSION_DENIED` |
| 5 | ID Poisoning: create doc with 200-char or invalid-char document ID | `/reports/../../bad id!` | `PERMISSION_DENIED` |
| 6 | Timestamp Forgery: create report with backdated client `createdAt` | `/reports/rep_time` | `PERMISSION_DENIED` |
| 7 | Blanket List Scrape: list `/matches` without participant filter | `/matches` | `PERMISSION_DENIED` |
| 8 | Terminal State Reopen: update `recoveryStatus` after `'Recovered'` | `/matches/m_done` | `PERMISSION_DENIED` |
| 9 | Unconfirmed Handover: jump match directly to `'Recovered'` without `humanConfirmedBy` | `/matches/m_skip` | `PERMISSION_DENIED` |
| 10 | Value Poisoning: update `collectionNotes` with 2KB string or boolean | `/matches/m_1` | `PERMISSION_DENIED` |
| 11 | Orphaned Match Creation: create match referencing non-existent report IDs | `/matches/m_orphan` | `PERMISSION_DENIED` |
| 12 | Agent Log Tampering: mutate or delete historical `/agentLogs/{logId}` entry | `/agentLogs/log_1` | `PERMISSION_DENIED` |
