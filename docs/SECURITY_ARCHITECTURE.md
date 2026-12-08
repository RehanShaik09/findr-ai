# FINDR AI — Security Architecture

FINDR AI follows a **defense-in-depth, privacy-by-default** architecture enforced simultaneously at the HTTP API layer (`server.ts`, `server/security.ts`), image ingestion layer (`server/cloudinary.ts`), database layer (`firestore.rules`), and shared domain layer (`src/shared/engine.ts`).

## 1. Threat Model & Mitigations

| Threat | Mitigation Implemented |
| --- | --- |
| **Unauthenticated / forged API calls** | `verifyFirebaseToken` validates `Authorization: Bearer <idToken>` via Firebase Admin SDK; unverified emails (`emailVerified === false`) receive `403`. |
| **Fraudulent ownership claims via public details** | Distinguishing proof is stored in `reports/{reportId}/private/secret` with `allow read, write: if isOwner(reporterUid)`. Never returned in public lists, match explanations, or agent logs. |
| **PII / contact harvesting** | Conversations use anonymous labels (`Lost Item Owner`, `Verified Finder`). Emails, phone numbers, and real identities are never auto-shared. Optional contact notes unlock in `firestore.rules` strictly after `Ownership Confirmed`. |
| **Exact address / home pin exposure** | `coarsenCoordinatesForPrivacy` snaps public report coordinates to the center of a precision-6 geohash cell (~600m–1.2km area); exact pins remain in the owner-only `/private/secret` subcollection. |
| **Malicious file uploads / polyglots** | `POST /api/uploads/images` enforces `multer` limits (max 4 files, max 5 MB each) and `validateImageBufferContent` inspects raw magic bytes (`FF D8 FF`, `89 50 4E 47`, `RIFF....WEBP`)—rejecting spoofed extensions, SVG/HTML, and oversized files. |
| **Tampering with verification rubrics** | `sealPrivateRubric` encrypts private traits with **AES-256-GCM** (random 12-byte IV + 16-byte GCM authentication tag); `unsealPrivateRubric` rejects tampered ciphertext or wrong keys. |
| **Cross-user conversation / match access** | Both Express routes (`req.user.uid` checks) and `firestore.rules` (`request.auth.uid in existing().participants`) block non-participants from reading or mutating matches, conversations, messages, meetings, or recoveries. |
| **Privilege escalation on verification or handover** | Only `foundOwnerUid` can accept/decline contact requests or confirm ownership; only `lostOwnerUid` can initiate contact or confirm owner receipt; dual confirmation is enforced by both API and `firestore.rules` before `Successfully Recovered`. |
| **Prompt injection & secret leakage in logs** | `createSanitizedAgentLog` redacts sensitive strings and email addresses from all `agentLogs` entries before persistence. |
| **Abuse & scraping** | `helmet` security headers (production CSP), 4-tier `express-rate-limit` policies, and `public/robots.txt` disallowing `/dashboard`, `/workspace`, `/messages`, `/notifications`, `/api/`, and private routes. |

## 2. Cryptographic Controls (`server/security.ts`)

- **Functions**: `sealPrivateRubric` and `unsealPrivateRubric` in `server/security.ts`.
- **Cipher**: `aes-256-gcm` via Node.js built-in `crypto`.
- **Key Derivation**: `SHA-256(process.env.VERIFICATION_SECRET)` (in production, set a dedicated 16+ character `VERIFICATION_SECRET`; development falls back to an ephemeral 32-byte random key per process).
- **Wire Format**: Base64 encoding of `[12-byte IV || 16-byte GCM authTag || ciphertext]`.
- **Tamper Detection**: Any mutation to IV, tag, or ciphertext fails GCM tag verification and `unsealPrivateRubric` safely returns `null`.

## 3. Cloud Firestore Security Rules (`firestore.rules`)

`firestore.rules` is validated via `@firebase/eslint-plugin-security-rules` (`npm run lint:rules`) and deployed to Cloud Firestore. Key enforced invariants:

- **Default Deny**: `match /{document=**} { allow read, write: if false; }`
- **Private Secret Isolation**: `reports/{reportId}/private/secret` readable and writable strictly by `reporterUid`.
- **Action-Scoped Match Updates**: Separate `allow update` predicates for verification updates, Finder verification actions, owner contact initiation, Finder accept/decline, meeting proposals, dual handover confirmation, and cancellation—preventing arbitrary field tampering.
- **Conversation & Message Integrity**:
  - Conversations start as `pending` (`Pending`), transition via Finder accept/decline, and lock optional contact fields until ownership is confirmed.
  - Messages are immutable (`allow delete: if false`; updates limited strictly to `deliveryStatus` and `readBy` read receipts).
  - Meeting proposals cannot be created until the parent match's ownership is confirmed (`isMatchOwnershipConfirmed`).
- **Recovery Terminal Lock**: `recoveries/{recoveryId}` rejects all updates once `status == 'Successfully Recovered'`, and requires both `finderHandoverConfirmed == true` and `ownerReceiptConfirmed == true` to enter `Successfully Recovered`.
- **Device Tokens**: `users/{userId}/devices/{deviceId}` restricted strictly to `isOwner(userId)`.

## 4. Credential Hygiene

- `GEMINI_API_KEY`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, and `VERIFICATION_SECRET` exist **only** in server runtime environment variables.
- Frontend code (`src/`) never imports Cloudinary SDK, Gemini SDK, or server secrets.
- `firebase-applet-config.json` contains only standard public Firebase Web App identifiers governed by Cloud Firestore Security Rules.
