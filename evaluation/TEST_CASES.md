# FINDR AI — Master Test Case Catalog & Execution Report

This catalog maps all **83 structured test case IDs** (`TC-AUTH-001` through `TC-SEC-008`) plus legacy regression suites to executable, reproducible Node.js tests (`tsx --test`) and documents actual observed execution results.

> **Truthfulness Policy:** Every `PASS` below reflects an actual local execution of the automated test suite. Tests requiring live third-party credentials absent from the test shell are explicitly marked `SKIPPED (Requires Live Credentials)` or listed in the Manual / Live-Credential Verification section.

## 1. Latest Observed Execution Summary

| Command | Executed Scope | Passed | Failed | Skipped | Duration |
| --- | --- | ---: | ---: | ---: | ---: |
| `npm run typecheck` | TypeScript strict check (`tsc --noEmit`) | Pass | 0 | 0 | ~2s |
| `npm run lint:rules` | `firestore.rules` static audit (`@firebase/eslint-plugin-security-rules`) | Pass | 0 | 0 | ~1s |
| `npm run test:unit` | `tests/engine.test.ts`, `tests/unit.comprehensive.test.ts` | 50 | 0 | 0 | 1.63s |
| `npm run test:integration` | `tests/api.test.ts`, `tests/cloudinary.test.ts`, `tests/integration.comprehensive.test.ts` | 10 | 0 | 1 | 3.48s |
| `npm run test:security` | `tests/security.comprehensive.test.ts` | 8 | 0 | 0 | 1.78s |
| `npm run test:e2e` | `tests/workflow.test.ts`, `tests/e2e.comprehensive.test.ts` | 8 | 0 | 0 | 3.93s |
| **`npm run test:coverage`** | **All 77 automated test cases combined** | **76** | **0** | **1** | **19.29s** |

### Measured Code Coverage (`npm run test:coverage`)

| File | Line % | Branch % | Function % | Notes |
| --- | ---: | ---: | ---: | --- |
| `server.ts` | 80.62% | 56.03% | 73.08% | Uncovered lines are mainly production Vite static middleware and live Admin SDK bootstrap paths. |
| `server/agents/orchestrator.ts` | 86.19% | 72.04% | 70.37% | Vision live-fetch lines require live Cloudinary + Gemini credentials. |
| `server/cloudinary.ts` | 51.92% | 78.85% | 50.00% | Magic-byte, SSRF, and size checks covered; live Cloudinary SDK upload/delete branches skipped without secrets. |
| `server/gemini.ts` | 91.14% | 57.14% | 100.00% | Verified via `[LIVE GEMINI]` in `tests/workflow.test.ts` and offline fallback paths. |
| `server/security.ts` | 88.57% | 60.98% | 100.00% | AES-256-GCM seal/unseal, tamper rejection, and base64 validation covered. |
| `src/shared/engine.ts` | 79.49% | 71.27% | 91.07% | Scoring, prefilter, lifecycle guards, notifications, and FCM payloads covered. |
| `src/shared/geo.ts` | 95.89% | 79.17% | 100.00% | Geohash encode/decode, neighbor bounds, Haversine distance, and coarsening covered. |
| `src/lib/locationProvider.ts` | 91.90% | 58.82% | 61.54% | Curated place search, reverse geocoding, and coordinate coarsening covered. |
| **All Files Combined** | **85.57%** | **73.57%** | **89.44%** | Generated via Node built-in `--experimental-test-coverage`. |

---

## 2. Automated Test Case Matrix (All 83 Test IDs)

### A. Authentication & Role Authorization (`TC-AUTH-001` – `TC-AUTH-007`)
Executed via `npm run test:integration` (`tests/integration.comprehensive.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-AUTH-001` | `GET /health` responds `200` publicly without auth headers and includes security headers. | PASS |
| `TC-AUTH-002` | Protected endpoints reject missing `Authorization` header with HTTP `401`. | PASS |
| `TC-AUTH-003` | Protected endpoints reject malformed/invalid bearer tokens with HTTP `401`. | PASS |
| `TC-AUTH-004` | Authenticated users with `emailVerified === false` receive HTTP `403` on protected mutations. | PASS |
| `TC-AUTH-005` | Authenticated users with verified email succeed on participant-authorized actions. | PASS |
| `TC-AUTH-006` | Only `lostOwnerUid` may initiate contact requests; Finder attempting owner-only initiation gets `403`. | PASS |
| `TC-AUTH-007` | Only `foundOwnerUid` may accept/decline contact requests or execute Finder verification decisions (`403` for Owner). | PASS |

### B. Lost & Found Reporting Validation (`TC-REP-001` – `TC-REP-009`)
Executed via `npm run test:unit` (`tests/unit.comprehensive.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-REP-001` | Valid Lost item report passes schema validation with normalized fields. | PASS |
| `TC-REP-002` | Valid Found item report passes schema validation with normalized fields. | PASS |
| `TC-REP-003` | Rejects missing/short item name (`< 2` chars) or overly short description (`< 10` chars). | PASS |
| `TC-REP-004` | Rejects unsupported item category outside `REPORT_CATEGORIES`. | PASS |
| `TC-REP-005` | Rejects invalid or missing `location` / `occurredAt` timestamps. | PASS |
| `TC-REP-006` | Strips control characters and enforces max lengths via `sanitizeText`. | PASS |
| `TC-REP-007` | Keeps private identifying characteristics out of public report projections (`hasPrivateCharacteristics` flag only). | PASS |
| `TC-REP-008` | Accepts optional structured geo fields (`locationType`, `latitude`, `longitude`, `geohash`) when valid. | PASS |
| `TC-REP-009` | Rejects out-of-range coordinates (`lat > 90`, `lng < -180`) or invalid `locationType`. | PASS |

### C. Cloudinary Image Upload & Content Validation (`TC-IMG-001` – `TC-IMG-007`)
Executed via `npm run test:integration` (`tests/integration.comprehensive.test.ts`, `tests/cloudinary.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-IMG-001` | Accepts valid JPEG binary upload and returns `{ secure_url, public_id, format, width, height }` (mocked Cloudinary uploader). | PASS |
| `TC-IMG-002` | Accepts valid PNG and WebP binary uploads. | PASS |
| `TC-IMG-003` | Accepts up to 4 valid images in a single multipart request. | PASS |
| `TC-IMG-004` | Rejects more than 4 images per report (`400`). | PASS |
| `TC-IMG-005` | Rejects files exceeding 5 MB (`413` / `400`). | PASS |
| `TC-IMG-006` | Rejects spoofed file extensions (e.g., HTML/SVG/text renamed to `.jpg`) via magic-byte inspection (`400`). | PASS |
| `TC-IMG-007` | Returns HTTP `503` cleanly when `CLOUDINARY_*` environment variables are absent. | PASS |
| *Live Cloudinary* | `[LIVE CLOUDINARY INTEGRATION]` in `tests/cloudinary.test.ts`: real Cloudinary upload, `secure_url` fetch, and cleanup. | **SKIPPED** (No `CLOUDINARY_*` secrets in test shell) |

### D. Location, Geohash Indexing & Privacy Coarsening (`TC-LOC-001` – `TC-LOC-007`)
Executed via `npm run test:unit` (`tests/unit.comprehensive.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-LOC-001` | `encodeGeohash` and `decodeGeohash` round-trip accurately within precision tolerances. | PASS |
| `TC-LOC-002` | `getGeohashSearchCells` returns center cell + 8 surrounding neighbor cells for boundary-safe queries. | PASS |
| `TC-LOC-003` | `getGeohashQueryBounds` scales precision appropriately for `500m`, `2000m`, and `10000m` search radii. | PASS |
| `TC-LOC-004` | `calculateDistanceMeters` accurately computes Haversine great-circle distance and `isWithinRadiusMeters` gates thresholds. | PASS |
| `TC-LOC-005` | `coarsenCoordinatesForPrivacy` snaps exact GPS points to precision-6 geohash cell center so raw home/office coordinates are not exposed publicly. | PASS |
| `TC-LOC-006` | `createLocationProvider().searchPlaces()` resolves curated hubs and `reverseGeocode()` returns human-readable venue labels. | PASS |
| `TC-LOC-007` | `buildSelectedLocation` separates coarsened public coordinates from exact private coordinates and computes geohash. | PASS |

### E. Two-Stage AI Matching Engine & Scoring (`TC-AI-001` – `TC-AI-012`)
Executed via `npm run test:unit` (`tests/unit.comprehensive.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-AI-001` | Stage 1 prefilter enforces opposite report type, excludes same-user self-reports (`reporterUid`), and excludes already-matched IDs. | PASS |
| `TC-AI-002` | Stage 1 prefilter filters mismatched categories while keeping compatible categories. | PASS |
| `TC-AI-003` | Stage 1 prefilter expands progressive spatial radii (`500m` → `2km` → `10km`) and excludes distant candidates. | PASS |
| `TC-AI-004` | Stage 1 prefilter rejects candidates outside the configurable time window (`maxTimeDeltaDays`). | PASS |
| `TC-AI-005` | Stage 1 prefilter caps shortlisted candidates to `maxShortlist` ranked by spatial/temporal/text proximity. | PASS |
| `TC-AI-006` | Weighted overall score applies exact weights: Visual `35%`, Description `30%`, Location `20%`, Temporal `15%`. | PASS |
| `TC-AI-007` | Confidence labels map cleanly across `High Confidence`, `Likely Match`, `Possible Match`, and `Low`. | PASS |
| `TC-AI-008` | `computeHeuristicMatch` scores strong matching lost/found pairs >= 55 with clear human-readable explanation. | PASS |
| `TC-AI-009` | `runMatchingAgent` skips Gemini completely (`skippedGemini: true`) when Stage 1 prefilter yields 0 shortlisted candidates. | PASS |
| `TC-AI-010` | `runMatchingAgent` generates deterministic `matchId` (`match_<lostId>_<foundId>`) and separated lifecycle statuses (`matchStatus`, `recoveryLifecycleStatus`). | PASS |
| `TC-AI-011` | `runMatchingAgent` gracefully degrades to deterministic heuristic scoring when `GEMINI_API_KEY` is unavailable. | PASS |
| `TC-AI-012` | Missing-photo reports strictly cap `visualScore <= 45` to prevent false confidence inflation. | PASS |

### F. Contact Requests, Separated Lifecycles & Private Messaging (`TC-MSG-001` – `TC-MSG-011`)
Executed via `npm run test:integration` (`tests/integration.comprehensive.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-MSG-001` | Lost Item Owner can initiate contact from `Potential Match` / legacy `Verification Pending` without prior verification (fixes historical transition bug). | PASS |
| `TC-MSG-002` | Initiating contact sets `matchStatus: 'Contact Requested'` and `conversationStatus: 'Pending'`. | PASS |
| `TC-MSG-003` | Repeated contact initiation is idempotent and preserves existing conversation state. | PASS |
| `TC-MSG-004` | Finder can `accept` a `Pending` contact request → `conversationStatus: 'Active'`, `matchStatus: 'Conversation Active'`. | PASS |
| `TC-MSG-005` | Finder can `decline` a `Pending` contact request → `conversationStatus: 'Closed'`, `matchStatus: 'Rejected'`. | PASS |
| `TC-MSG-006` | Chat messages are rejected while conversation is `Pending` (prior to Finder acceptance) or `Closed`. | PASS |
| `TC-MSG-007` | Participants can exchange anonymous messages (`Lost Item Owner` / `Verified Finder`) once conversation is `Active`. | PASS |
| `TC-MSG-008` | Message payloads sanitize control characters, enforce length limits, and strip disallowed PII fields. | PASS |
| `TC-MSG-009` | Non-participants attempting to send messages receive HTTP `403`. | PASS |
| `TC-MSG-010` | Meeting proposals (`propose`, `accept`, `reschedule`, `confirm`) are blocked prior to `Ownership Confirmed` (`409`). | PASS |
| `TC-MSG-011` | Meeting proposals succeed after `Ownership Confirmed` and advance `conversationStatus` to `Meeting Proposed` / `Meeting Confirmed`. | PASS |

### G. Notifications, Deduplication & FCM Readiness (`TC-NOT-001` – `TC-NOT-008`)
Executed via `npm run test:unit` (`tests/unit.comprehensive.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-NOT-001` | Match notification creates distinct notification documents for both Owner and Finder. | PASS |
| `TC-NOT-002` | `buildDeterministicNotificationId` produces identical IDs (`ntf_*`) for repeated triggers of the same event & recipient. | PASS |
| `TC-NOT-003` | `runNotificationAgent` deduplicates duplicate `recipientUids` within a single dispatch call. | PASS |
| `TC-NOT-004` | Supports `contact_accepted` and `contact_declined` event types with distinct deterministic IDs. | PASS |
| `TC-NOT-005` | Notification titles (<= 120 chars) and bodies (<= 360 chars) are strictly bounded. | PASS |
| `TC-NOT-006` | Handover notifications distinguish Finder vs Owner confirmation roles via `eventKey`. | PASS |
| `TC-NOT-007` | `buildFcmPushPayload` generates zero-PII payloads (strips emails) with workspace deep-link `route`. | PASS |
| `TC-NOT-008` | `buildFcmPushPayload` routes chat/meeting notifications to `view=messages` and handover/recovery events to `view=recovery`. | PASS |

### H. Ownership Verification & Advisory AI Guardrails (`TC-VER-001` – `TC-VER-007`)
Executed via `npm run test:e2e` (`tests/e2e.comprehensive.test.ts`, `tests/workflow.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-VER-001` | Finder can request additional ownership proof (`request_more_info`) during active conversation. | PASS |
| `TC-VER-002` | Advisory AI verification assist (`/api/conversations/verify-assist`) returns `aiCannotApproveHandover: true` and never leaks sealed private traits. | PASS |
| `TC-VER-003` | Finder confirming ownership (`confirm_ownership`) sets `matchStatus: 'Ownership Confirmed'`, `verificationStatus: 'verified'`. | PASS |
| `TC-VER-004` | Owner attempting to self-confirm ownership is rejected (`403`). | PASS |
| `TC-VER-005` | Finder rejecting ownership (`reject_ownership`) transitions match to terminal `Rejected` / `Match Rejected`. | PASS |
| `TC-VER-006` | Finder can escalate uncertain claims (`escalate_human_review`) while keeping status in `Ownership Verification`. | PASS |
| `TC-VER-007` | Legacy `/api/agents/verify/questions` and `/evaluate` fail safely (`502`, zero secret leakage) when Gemini is unavailable or rubric is tampered; live Gemini advisory safety independently verified in `tests/workflow.test.ts` (`[LIVE GEMINI]` PASS in 1.45s). | PASS |

### I. End-to-End Recovery Lifecycle & Dual Confirmation (`TC-REC-001` – `TC-REC-007`)
Executed via `npm run test:e2e` (`tests/e2e.comprehensive.test.ts`, `tests/workflow.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-REC-001` | Complete end-to-end flow: Lost + Found → Match → Contact Requested → Finder Accept → Chat → Ownership Confirmed. | PASS |
| `TC-REC-002` | Meeting proposed, accepted, and confirmed post-verification advances recovery to `Awaiting Handover`. | PASS |
| `TC-REC-003` | Single-party confirmation (Finder only) records `finderHandoverConfirmed: true` while keeping `completed: false` (`Awaiting Handover`). | PASS |
| `TC-REC-004` | Second-party confirmation (Owner receipt) completes recovery (`Successfully Recovered`, `recoveryLifecycleStatus: 'Recovered'`, `completed: true`). | PASS |
| `TC-REC-005` | Duplicate confirmation by the same party is idempotent and cannot bypass dual confirmation (`completed` remains `false`). | PASS |
| `TC-REC-006` | Once `Successfully Recovered`, subsequent chat messages and state mutations are locked (`409`). | PASS |
| `TC-REC-007` | Cancellation or Match Rejection locks match and conversation against further chat or handover confirmations. | PASS |

### J. Security, Privacy & Crawler Protections (`TC-SEC-001` – `TC-SEC-008`)
Executed via `npm run test:security` (`tests/security.comprehensive.test.ts`).

| Test ID | Verification Objective | Status |
| --- | --- | --- |
| `TC-SEC-001` | All protected `/api/*` endpoints reject unauthenticated calls with `401`. | PASS |
| `TC-SEC-002` | Non-participants receive `403` across messaging, meetings, verification, and recovery routes. | PASS |
| `TC-SEC-003` | AES-256-GCM `sealPrivateRubric` / `unsealPrivateRubric` round-trips cleanly and returns `null` on tampered ciphertext. | PASS |
| `TC-SEC-004` | `createSanitizedAgentLog` redacts private proof strings and emails; `coarsenCoordinatesForPrivacy` protects exact GPS points. | PASS |
| `TC-SEC-005` | Static scan of `src/` confirms zero references to server-only secrets (`CLOUDINARY_API_SECRET`, `GEMINI_API_KEY`, `VERIFICATION_SECRET`) or `cloudinary` Node SDK. | PASS |
| `TC-SEC-006` | `firestore.rules` enforces default deny, `/private/` isolation, `/devices/{deviceId}` owner scope, `isVerifiedEmail()`, `existing().status != 'Successfully Recovered'`, and dual-confirmation guards. | PASS |
| `TC-SEC-007` | `public/robots.txt` disallows `/dashboard`, `/workspace`, `/messages`, `/notifications`, `/api/`, `/account`, and `public/sitemap.xml` excludes all private routes. | PASS |
| `TC-SEC-008` | Role escalation blocked: Lost Item Owner cannot invoke Finder verification confirmation or Finder handover confirmation (`403`). | PASS |

---

## 3. Manual / Live-Credential Verification Checklist

The following end-to-end checks depend on live browser sessions or external third-party credentials and are tracked separately from automated CI:

| Check | Requirement | Current Status |
| --- | --- | --- |
| Live Google Sign-In OAuth Popup | Valid Firebase Auth domain + user browser session | **NOT EXECUTED** (Requires interactive OAuth credentials) |
| Live Cloudinary Image Upload & Cleanup | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` set in shell | **SKIPPED IN TEST SHELL** (`tests/cloudinary.test.ts` auto-executes when secrets are provided) |
| Live Two-Browser Firestore Realtime Sync | Two signed-in verified accounts against deployed Firestore | **NOT EXECUTED** (`firestore.rules` deployed and linted; client subscriptions verified structurally) |
| Live Web Push (FCM) Delivery | `VITE_FIREBASE_VAPID_KEY` + server push worker | **PLANNED** (Client device token storage & payload builder implemented; server FCM dispatch worker planned) |
| Live Browser UI & SEO Asset Audit | Running local dev server on `http://localhost:3000` | Verified via Playwright CLI (`robots.txt`, `sitemap.xml`, `manifest.webmanifest`, desktop/mobile homepage, Step 2 location picker) |

---

## Related Documentation
- [Acceptance Criteria](./ACCEPTANCE_CRITERIA.md)
- [Requirements Traceability](./REQUIREMENTS_TRACEABILITY.md)
- [AI Evaluation](./AI_EVALUATION.md)
- [Known Limitations](./KNOWN_LIMITATIONS.md)
