# FINDR AI — AI & Architecture Evaluation Report

This report evaluates FINDR AI's multi-agent architecture, matching quality controls, privacy/safety invariants, cost efficiency, and observed verification evidence. Every claim distinguishes between **Implemented & Tested**, **Implemented (Requires Live Credentials)**, **Adapter-Ready**, and **Planned**.

---

## 1. Feature-to-Evidence Implementation Status Matrix

| Capability | Status | Evidence & Codebase Location |
| --- | --- | --- |
| **Stage 1 Deterministic Prefilter** (opposite type, self-exclusion, category, progressive `500m`/`2km`/`10km` radius, time window, shortlist cap) | **Implemented & Tested** | `prefilterCandidateReports` in `src/shared/engine.ts`; `TC-AI-001`–`TC-AI-005`, `TC-AI-009` (all PASS) |
| **Stage 2 Gemini Semantic & Visual Matching + Heuristic Fallback** (35/30/20/15 weights, deterministic `matchId`, missing-photo `visualScore <= 45`) | **Implemented & Tested** | `runMatchingAgent` in `server/agents/orchestrator.ts`, `computeHeuristicMatch` in `src/shared/engine.ts`; `TC-AI-006`–`TC-AI-012` (all PASS) |
| **Gemini Vision Feature Extraction** (Cloudinary URL fetch + structured visual attribute extraction) | **Implemented (Requires Live Credentials)** | `runVisionAgent` in `server/agents/orchestrator.ts`, `fetchCloudinaryImageAsBase64` in `server/cloudinary.ts`; SSRF URL validation unit-tested (`tests/cloudinary.test.ts`), live fetch skipped without `CLOUDINARY_*` |
| **Advisory Chat Verification Assist** (compares owner chat answers against AES-256-GCM sealed secret without leaking secrets or auto-approving) | **Implemented & Tested (Offline + Live Gemini)** | `runChatVerificationAssistAgent` in `server/agents/orchestrator.ts`; `TC-VER-002` (offline PASS) + `[LIVE GEMINI]` in `tests/workflow.test.ts` (PASS in 1.45s) |
| **Legacy Verification Question Generation & Rubric Evaluation** (`/api/agents/verify/questions`, `/evaluate`) | **Implemented (Requires Live Gemini)** | `runVerificationQuestionsAgent` / `runVerificationEvaluationAgent` in `server/agents/orchestrator.ts`; failure safety & tamper rejection verified in `TC-VER-007` & `TC-SEC-003` |
| **Separated Match / Conversation / Recovery State Machines** | **Implemented & Tested** | `src/shared/engine.ts`, `server.ts`, `src/lib/firestoreService.ts`, deployed `firestore.rules`; `TC-MSG-001`–`TC-MSG-011`, `TC-REC-001`–`TC-REC-007` |
| **Geohash Indexing & Privacy Coordinate Coarsening** | **Implemented & Tested** | `src/shared/geo.ts`, `src/lib/locationProvider.ts`, `src/components/ReportFormView.tsx`; `TC-LOC-001`–`TC-LOC-007` |
| **Deduplicated Persistent Notifications & Zero-PII FCM Payloads** | **Implemented & Tested** | `runNotificationAgent`, `buildDeterministicNotificationId`, `buildFcmPushPayload`; `TC-NOT-001`–`TC-NOT-008` |
| **External Map Tiles / Places Autocomplete** | **Adapter-Ready / Planned** | `LocationProvider` abstraction in `src/lib/locationProvider.ts`; curated hubs + interactive pin picker active today |
| **Server-Side FCM Background Push Worker** | **Planned** | Client token schema (`users/{uid}/devices/{deviceId}`) & payload builder complete; Cloud Function push dispatcher planned |

---

## 2. Two-Stage Matching Efficiency & Latency Profile

To prevent unnecessary LLM spend and latency spikes as report volume grows, FINDR AI separates candidate retrieval from semantic reasoning:

1. **Stage 1 (Zero-LLM Deterministic Prefilter — `< 1ms`)**:
   - Eliminates same-type reports (`lost` vs `lost`), same-user self-reports (`candidate.reporterUid === sourceReport.reporterUid`), already-matched pairs (`existingMatchIds`), incompatible categories, out-of-window timestamps, and geographically distant items using progressive radii (`500m` → `2km` → `10km`).
   - Shortlists at most `maxShortlist` (default `8`) highest-affinity candidates.
   - **Short-Circuit Guarantee**: If `shortlisted.length === 0`, Gemini is **never invoked** (`prefilterStats.skippedGemini === true`, verified by `TC-AI-009`).
2. **Stage 2 (Gemini Structured JSON Scoring + Heuristic Fallback)**:
   - Calls Gemini (`gemini-4-hydrogen` via `@google/genai` with `ThinkingLevel.LOW` and strict JSON `responseSchema`) only on the shortlisted candidates.
   - Recomputes the canonical overall score server-side using immutable weights (`0.35 * visual + 0.30 * description + 0.20 * location + 0.15 * temporal`) so the LLM cannot inflate aggregate scores arbitrarily.
   - If Gemini is unavailable, rate-limited, or returns malformed output, seamlessly falls back to `computeHeuristicMatch` (`TC-AI-011`).

---

## 3. AI Safety, Anti-Hallucination & Privacy Guardrails

| Risk | Concrete Technical Safeguard | Verification |
| --- | --- | --- |
| **False visual confidence when photos are missing** | Both heuristic and Gemini scoring pipelines enforce `visualScore <= 45` whenever either report lacks verified visual features or an image URL. | `TC-AI-012` (PASS) |
| **AI leaking private identifying proof to a fraudulent claimant** | Private proof is sealed with AES-256-GCM (`server/security.ts`), never stored on public report docs, never included in match explanations, and scrubbed via token-overlap checks (>75% overlap replaced with generic rationale) and `createSanitizedAgentLog` redaction. | `TC-SEC-003`, `TC-SEC-004`, `[LIVE GEMINI]` in `tests/workflow.test.ts` (PASS) |
| **AI auto-approving item handover** | Chat Verification Assist is hardcoded to return `aiCannotApproveHandover: true` and cannot mutate `matchStatus` or `verificationStatus`. Only `foundOwnerUid` calling `/api/conversations/verify-action` (`confirm_ownership`) can unlock meeting coordination, and both users must confirm handover. | `TC-VER-002`, `TC-VER-004`, `TC-REC-003`–`TC-REC-005`, `TC-SEC-008` (PASS) |
| **Prompt injection via chat messages or report text** | User strings are length-capped and control-character-stripped (`sanitizeText`, `sanitizeChatMessage`); structured JSON schemas constrain Gemini output enums; authorization checks always rely on server-verified Firebase UIDs and Firestore security rules—never LLM output. | `TC-REP-006`, `TC-MSG-008`, `TC-SEC-001`–`TC-SEC-002` (PASS) |
| **SSRF via crafted image URLs sent to Vision Agent** | `fetchCloudinaryImageAsBase64` permits strictly `https://res.cloudinary.com/.../image/upload/...` URLs and rejects localhost, private IPs, and non-Cloudinary domains. | `tests/cloudinary.test.ts` (PASS) |

---

## 4. Bugs Discovered & Fixed During Evaluation

Running the comprehensive 83-ID test suite uncovered and resolved real implementation defects prior to release:

1. **Same-User Self-Matching Gap (`TC-AI-001`)**: `prefilterCandidateReports` in `src/shared/engine.ts` previously did not filter out opposite-type reports filed by the same `reporterUid`. Fixed by enforcing `candidate.reporterUid === params.sourceReport.reporterUid` exclusion in Stage 1.
2. **Notification Payload Bounding (`TC-NOT-005`)**: `runNotificationAgent` previously truncated titles at 140 chars and bodies at 500 chars instead of the tighter `120` / `360` limits enforced by schema rules and push payloads. Fixed in `server/agents/orchestrator.ts`.
3. **Node Test Event-Loop Hang from Firebase Client Import**: Importing `buildFcmPushPayload` from `src/lib/fcmService.ts` pulled in `src/lib/firebase.ts`, keeping a Firestore gRPC listen stream open for ~120s in Node unit tests. Fixed by moving the pure `buildFcmPushPayload` function to `src/shared/engine.ts` and re-exporting it from `src/lib/fcmService.ts`, reducing full unit suite runtime to **1.63s**.

---

## Related Documentation
- [AI Matching Engine Technical Spec](../docs/AI_MATCHING_ENGINE.md)
- [Master Test Cases](./TEST_CASES.md)
- [Acceptance Criteria](./ACCEPTANCE_CRITERIA.md)
- [Known Limitations](./KNOWN_LIMITATIONS.md)
