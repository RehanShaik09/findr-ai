# FINDR AI — Known Limitations & Production Readiness Checklist

This document candidly lists current technical limitations, external environment dependencies, and planned extensions so evaluators and operators have an accurate picture of what is production-ready today versus what requires deployment configuration or future iteration.

## 1. External Service & Environment Dependencies

1. **Live Cloudinary Credentials (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`)**
   - Server-side upload handling (`POST /api/uploads/images`), magic-byte validation, file count/size caps, and SSRF protection are fully implemented and tested with a mocked Cloudinary uploader (`TC-IMG-001`–`TC-IMG-007`).
   - When Cloudinary environment variables are not configured, the upload endpoint returns HTTP `503` cleanly. Live round-trip Cloudinary upload + delete in `tests/cloudinary.test.ts` is automatically skipped until real credentials are supplied.
2. **Live Gemini API Key (`GEMINI_API_KEY`)**
   - Stage 2 semantic matching and chat verification assist both include deterministic offline fallbacks when `GEMINI_API_KEY` is absent or temporarily unavailable (`TC-AI-011`, `TC-VER-002`).
   - Vision extraction (`POST /api/agents/vision`) and legacy rubric generation/evaluation (`POST /api/agents/verify/questions`, `/evaluate`) require an active `GEMINI_API_KEY` and return HTTP `502` cleanly without leaking secrets when unavailable (`TC-VER-007`).
   - Note: Live Gemini verification assist was executed and passed (`[LIVE GEMINI]` in `tests/workflow.test.ts`, ~1.45s).
3. **Verification Encryption Secret (`VERIFICATION_SECRET`)**
   - `server/security.ts` derives the AES-256-GCM key from `process.env.VERIFICATION_SECRET`. In local development without this env var, an ephemeral per-process 32-byte key is generated—meaning sealed rubrics created prior to a server restart cannot be unsealed until a persistent `VERIFICATION_SECRET` (16+ random chars) is configured in production.
4. **Production Domain Placeholders in Static SEO Source Files**
   - `public/robots.txt` and `public/sitemap.xml` retain `https://your-findr-domain.example` as neutral repository fallbacks because no fixed custom production domain is hardcoded in source.
   - At runtime, Express (`server.ts`) dynamically serves `GET /robots.txt` and `GET /sitemap.xml` by substituting `process.env.APP_URL` whenever `APP_URL` is configured, while enforcing an `APP_URL`-aware CORS allowlist on `/api/*`.

## 2. Partially Implemented / Adapter-Ready Capabilities

1. **Global Location Engine (`src/lib/locationProvider.ts`, `src/shared/geo.ts`, `src/lib/firestoreService.ts`)**
   - **Implemented**: Clean `LocationProvider` interface, real global address lookup and reverse geocoding via OpenStreetMap Nominatim (zero API key required, 3s timeout, automatic fallback to curated public hubs), browser Geolocation API (`Use My Location`) with GPS accuracy assessment, dynamic region-centered map pin picker, configurable `500m / 2km / 10km` search radius, Base32 geohash indexing with Firestore geohash range queries (`fetchNearbyOpenOppositeReports`), `firestore.indexes.json` composite index definitions, and precision-6 privacy coarsening (~600m–1.2km).
   - **Optional Future Upgrade**: Visual map tile rendering (Leaflet/OpenStreetMap tiles or Google Maps Places SDK) if rich street-tile pan/zoom is desired later.
2. **Firebase Cloud Messaging (FCM) Background Web Push (`src/lib/fcmService.ts`)**
   - **Implemented**: Owner-only `users/{uid}/devices/{deviceId}` schema and deployed `firestore.rules`, schema-aligned client token registration helper (`registerUserFcmToken`), and zero-PII push payload formatter (`buildFcmPushPayload`).
   - **Planned**: Registering a dedicated `firebase-messaging-sw.js` service worker with `VITE_FIREBASE_VAPID_KEY` and adding a server-side Cloud Function / Admin SDK worker to fan out push notifications when Firestore notification documents are created.
3. **In-Memory Express Rate Limiting (`server.ts`)**
   - **Implemented**: 4-tier `express-rate-limit` middleware protecting general API, AI agent endpoints, uploads, and messaging.
   - **Limitation**: Uses default in-memory store, which is per-instance. Multi-instance horizontal scaling should attach a shared Redis/Memorystore backing store.
4. **Transitive Dependency Security (`@grpc/grpc-js`) — RESOLVED**
   - Resolved via `"overrides": { "@grpc/grpc-js": "^1.14.7" }` in `package.json`, eliminating the 2 transitive advisories previously reported in `@grpc/grpc-js@1.9.16`. `bun audit` now reports `0 vulnerabilities` across 509 packages.

## 3. Testing Scope Boundaries

1. **Firebase Auth Popup, Composite Indexes & Local Firestore Emulator**
   - Automated tests verify Express auth/role enforcement, owner-scoped Cloudinary image upload/delete (`POST` & `DELETE /api/uploads/images`), API CORS allowlist, dynamic `APP_URL` SEO routes, two-account lifecycle flows, live Gemini inference, upgraded location engine logic, `firestore.rules` syntax/semantics (`npm run lint:rules`), and `firebase.json` + `firestore.indexes.json` integrity (10 composite indexes).
   - The local Firebase Firestore Emulator requires a Java JDK runtime, which is not installed in this container image, so live rules execution against the Firestore Emulator could not run locally. Hardened `firestore.rules` have been statically linted (0 errors) and deployed to the provisioned Firebase project; `firebase.json` is configured for `database: ai-studio-93c9e51b-ad78-4240-a4cb-6d7be199a019` so operators can run `firebase deploy --only firestore:indexes --project acquired-shore-vt3g1` once authenticated with Firebase CLI.
   - Interactive Google Sign-In OAuth popups, live authenticated browser Cloudinary uploads, and live multi-device Firestore snapshot sync require two live browser sessions with real verified Google accounts (see `docs/STAGING_TWO_ACCOUNT_TEST_PLAN.md`).
2. **Preview Sandbox Mode vs Live Mode**
   - Unauthenticated users who explore the workspace run in an isolated local preview state (`App.tsx`) with zero writes to Firestore; full cross-account matching, Cloudinary uploads, and persistent chat activate once authenticated with a verified Firebase account.

---

## Related Documentation
- [Master Test Cases](./TEST_CASES.md)
- [AI Evaluation](./AI_EVALUATION.md)
- [Deployment Guide](../docs/DEPLOYMENT_GUIDE.md)
- [Security Architecture](../docs/SECURITY_ARCHITECTURE.md)
