# FINDR AI — Requirements Traceability Matrix (RTM)

This matrix maps every core product, architectural, AI, security, and documentation requirement to its concrete implementation files, automated test IDs, and current verification status.

| Req ID | Requirement Summary | Implementation Files | Test IDs / Checks | Status |
| --- | --- | --- | --- | --- |
| `REQ-01` | Firebase Auth (Email/Password + Google) & verified-email gate on mutations | `src/lib/firebase.ts`, `src/components/AuthModal.tsx`, `server.ts`, `firestore.rules` | `TC-AUTH-001..005`, `TC-SEC-001`, `npm run lint:rules` | Verified (Automated API + Rules) |
| `REQ-02` | Compact single-screen public homepage with Lost & Found CTAs | `src/components/LandingPage.tsx`, `src/App.tsx` | Playwright desktop (`1440x900`) & mobile (`390x844`) visual check | Verified |
| `REQ-03` | Simplified 6-section workspace navigation (`Dashboard`, `Report Lost`, `Report Found`, `Matches`, `Messages`, `Recoveries`) | `src/components/WorkspaceShell.tsx`, `src/App.tsx` | `npm run typecheck`, `npm run build` | Verified |
| `REQ-04` | Multi-step Lost & Found reporting with private identifying proof isolation | `src/components/ReportFormView.tsx`, `src/shared/engine.ts`, `src/lib/firestoreService.ts`, `firestore.rules` | `TC-REP-001..009`, `TC-SEC-004`, `TC-SEC-006` | Verified |
| `REQ-05` | Server-side authenticated Cloudinary uploads (JPEG/PNG/WebP, <=5MB, <=4 files, magic bytes) | `server/cloudinary.ts`, `server.ts`, `src/lib/api.ts`, `src/components/ReportFormView.tsx` | `TC-IMG-001..007`, `TC-SEC-005`, `tests/cloudinary.test.ts` | Verified (Mocked); Live upload skipped without shell secrets |
| `REQ-06` | Geohash spatial indexing, progressive radii (`500m`/`2km`/`10km`), privacy coarsening, pin-drop picker | `src/shared/geo.ts`, `src/lib/locationProvider.ts`, `src/components/ReportFormView.tsx`, `firestore.rules` | `TC-LOC-001..007`, `TC-SEC-004` | Verified |
| `REQ-07` | Two-stage AI matching (zero-LLM Stage 1 prefilter → Stage 2 Gemini structured scoring + heuristic fallback) | `src/shared/engine.ts`, `server/agents/orchestrator.ts`, `server/gemini.ts`, `server.ts` | `TC-AI-001..012`, `tests/engine.test.ts` | Verified |
| `REQ-08` | Separated Match, Conversation, and Recovery lifecycles (eliminating `Verification Pending -> Contact Requested` error) | `src/shared/types.ts`, `src/shared/engine.ts`, `server.ts`, `src/lib/firestoreService.ts`, `firestore.rules`, `src/App.tsx` | `TC-MSG-001..011`, `TC-REC-001..007` | Verified |
| `REQ-09` | Private anonymous messaging with Finder `Accept` / `Decline` consent gate | `src/components/MessagesView.tsx`, `server/agents/orchestrator.ts`, `server.ts`, `src/lib/firestoreService.ts`, `firestore.rules` | `TC-MSG-002..009`, `TC-AUTH-006..007` | Verified |
| `REQ-10` | In-chat ownership verification + advisory Gemini assist + AES-256-GCM sealed rubrics | `server/security.ts`, `server/agents/orchestrator.ts`, `server.ts`, `src/components/MessagesView.tsx` | `TC-VER-001..007`, `TC-SEC-003`, `[LIVE GEMINI]` in `tests/workflow.test.ts` | Verified |
| `REQ-11` | Meeting coordination gated on `Ownership Confirmed` + dual handover confirmation + terminal lock | `src/shared/engine.ts`, `server/agents/orchestrator.ts`, `server.ts`, `src/components/RecoveryView.tsx`, `firestore.rules` | `TC-MSG-010..011`, `TC-REC-001..007`, `TC-SEC-006`, `TC-SEC-008` | Verified |
| `REQ-12` | Deduplicated persistent notifications & FCM push readiness (`users/{uid}/devices/{deviceId}`) | `src/shared/engine.ts`, `src/lib/fcmService.ts`, `server/agents/orchestrator.ts`, `firestore.rules` | `TC-NOT-001..008`, `TC-SEC-006` | Verified (In-app + Payload + Schema); Server push worker planned |
| `REQ-13` | Search engine, crawler, Open Graph, manifest & Schema.org configuration | `public/robots.txt`, `public/sitemap.xml`, `public/manifest.webmanifest`, `index.html` | `TC-SEC-007`, Playwright HTTP 200 verification | Verified |
| `REQ-14` | Production documentation, evaluation reports & CI workflow | `README.md`, `docs/*.md`, `evaluation/*.md`, `.github/workflows/ci.yml`, `package.json` | Internal link check, `npm run typecheck`, `npm test`, `npm run build` | Verified |

---

## Related Documentation
- [Master Test Cases](./TEST_CASES.md)
- [Acceptance Criteria](./ACCEPTANCE_CRITERIA.md)
- [AI Evaluation](./AI_EVALUATION.md)
- [Known Limitations](./KNOWN_LIMITATIONS.md)
- [Project Overview](../docs/PROJECT_OVERVIEW.md)
