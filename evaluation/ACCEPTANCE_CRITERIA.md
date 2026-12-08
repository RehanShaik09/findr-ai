# FINDR AI — Acceptance Criteria

This document defines objective, measurable acceptance criteria for FINDR AI across functional workflows, architecture, AI safety, security, SEO, and operational quality. Each criterion maps to concrete automated verification evidence.

## 1. Core Workflow & Lifecycle Integrity

| ID | Criterion | Verification Evidence | Status |
| --- | --- | --- | --- |
| `AC-01` | **Separated Lifecycles**: Match (`matchStatus`), Conversation (`conversationStatus`), and Recovery (`recoveryLifecycleStatus`) maintain independent validated states; initiating contact from `Potential Match` or legacy `Verification Pending` succeeds without throwing `"Invalid transition from 'Verification Pending' to 'Contact Requested'"`. | `TC-MSG-001`, `TC-MSG-002`, `src/shared/engine.ts`, `firestore.rules` | **MET** |
| `AC-02` | **Finder Consent Gate**: Contact requests enter `Pending`; Finder must explicitly `Accept` before free-form messaging opens, or `Decline` to close the thread and reject the match. | `TC-MSG-004`, `TC-MSG-005`, `TC-MSG-006`, `src/components/MessagesView.tsx` | **MET** |
| `AC-03` | **Human-Controlled Verification**: AI verification assist is strictly advisory (`aiCannotApproveHandover: true`); only `foundOwnerUid` can confirm or reject ownership. | `TC-VER-002`, `TC-VER-003`, `TC-VER-004`, `TC-SEC-008`, `[LIVE GEMINI]` in `tests/workflow.test.ts` | **MET** |
| `AC-04` | **Verification-Gated Meetings**: Meeting proposals cannot be created until ownership is confirmed (`409` prior to `Ownership Confirmed`). | `TC-MSG-010`, `TC-MSG-011`, `firestore.rules` | **MET** |
| `AC-05` | **Dual Handover Confirmation & Terminal Lock**: Both Finder handover confirmation AND Owner receipt confirmation are required before transitioning to `Successfully Recovered`; terminal records cannot be mutated or messaged further. | `TC-REC-003` – `TC-REC-007`, `TC-SEC-006`, `firestore.rules` | **MET** |

## 2. Location, Geohash & Privacy

| ID | Criterion | Verification Evidence | Status |
| --- | --- | --- | --- |
| `AC-06` | **Spatial Indexing**: Reports with coordinates generate a valid Base32 geohash and support progressive radius search (`500m`, `2km`, `10km`) with 9-cell neighbor coverage. | `TC-LOC-001` – `TC-LOC-004`, `src/shared/geo.ts` | **MET** |
| `AC-07` | **Location Privacy Coarsening**: Public report coordinates snap to precision-6 geohash cell centers (~600m–1.2km area); exact pin coordinates stay inside owner-only `reports/{reportId}/private/secret`. | `TC-LOC-005`, `TC-LOC-007`, `TC-SEC-004`, `src/components/ReportFormView.tsx` | **MET** |
| `AC-08` | **Pluggable Location Provider**: Place search and reverse geocoding run behind `LocationProvider` interface (`src/lib/locationProvider.ts`) with interactive pin-drop selection in Step 2 of reporting. | `TC-LOC-006`, `TC-LOC-007`, `src/components/ReportFormView.tsx` | **MET** |

## 3. Two-Stage AI Matching & Image Ingestion

| ID | Criterion | Verification Evidence | Status |
| --- | --- | --- | --- |
| `AC-09` | **Zero-LLM Stage 1 Prefilter**: Matching skips Gemini calls entirely when Stage 1 prefilter yields 0 eligible candidates (excluding same-type, same-user, already-matched, category-mismatched, out-of-radius, or out-of-window reports). | `TC-AI-001` – `TC-AI-005`, `TC-AI-009` | **MET** |
| `AC-10` | **Deterministic Weights & Safe Fallbacks**: Exact 35/30/20/15 weights, missing-photo `visualScore <= 45` cap, deterministic `matchId`, and heuristic fallback when Gemini is unavailable. | `TC-AI-006` – `TC-AI-012` | **MET** |
| `AC-11` | **Authenticated Cloudinary Uploads**: Server-side upload route validates Firebase ID token, verified email, max 4 files, max 5 MB per file, magic bytes (JPEG/PNG/WebP), and stores `{ secure_url, public_id, format, width, height }` without exposing credentials to the browser. | `TC-IMG-001` – `TC-IMG-007`, `TC-SEC-005`, `server/cloudinary.ts` | **MET (Mocked Upload; Live Upload Pending Secrets)** |

## 4. Notifications & Security

| ID | Criterion | Verification Evidence | Status |
| --- | --- | --- | --- |
| `AC-12` | **Deduplicated Dual Notifications & FCM Readiness**: Match events notify both users with deterministic IDs (`ntf_*`), bounded lengths, zero-PII push payloads, and owner-scoped `users/{uid}/devices/{deviceId}` rules. | `TC-NOT-001` – `TC-NOT-008`, `firestore.rules` | **MET (Payload & Schema Ready; Push Worker Planned)** |
| `AC-13` | **Defense-in-Depth Security**: Default-deny `firestore.rules` passes `@firebase/eslint-plugin-security-rules` (0 errors) and is deployed; AES-256-GCM protects sealed verification rubrics; agent logs redact private strings and emails. | `npm run lint:rules`, `TC-SEC-001` – `TC-SEC-008`, `DeployRules` RPC | **MET** |

## 5. SEO, Public Homepage & Engineering Quality

| ID | Criterion | Verification Evidence | Status |
| --- | --- | --- | --- |
| `AC-14` | **Crawler & Metadata Hygiene**: `public/robots.txt`, `public/sitemap.xml`, `public/manifest.webmanifest`, Open Graph, Twitter cards, and Schema.org `WebApplication` JSON-LD are served cleanly; private routes are disallowed from indexing. | `TC-SEC-007`, `index.html`, Playwright HTTP 200 verification | **MET** |
| `AC-15` | **Compact Single-Screen Public Homepage**: Public `/` presents a clean, focused single-screen layout with header, headline, two side-by-side action cards (`I Lost Something`, `I Found Something`), and minimal footer without long marketing bloat. | `src/components/LandingPage.tsx`, Playwright desktop & mobile screenshots | **MET** |
| `AC-16` | **Reproducible Build & CI**: `npm run typecheck`, `npm run lint:rules`, `npm test`, and `npm run build` succeed cleanly and are encoded in `.github/workflows/ci.yml`. | Local execution (76 passed, 0 failed, 1 skipped) + `.github/workflows/ci.yml` | **MET** |

---

## Related Documentation
- [Master Test Cases](./TEST_CASES.md)
- [Requirements Traceability](./REQUIREMENTS_TRACEABILITY.md)
- [AI Evaluation](./AI_EVALUATION.md)
- [Known Limitations](./KNOWN_LIMITATIONS.md)
