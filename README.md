# FINDR AI — The Lost & Found Detective

![FINDR AI animated banner](https://raw.githubusercontent.com/RehanShaik09/findr-ai/main/assets/readme-banner.svg?v=20261226)

[![FINDR AI CI](https://github.com/RehanShaik09/findr-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/RehanShaik09/findr-ai/actions/workflows/ci.yml)

<div align="center">

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&weight=500&size=18&duration=2600&pause=900&color=5EEAD4&center=true&vCenter=true&width=760&lines=Lost+something%3F+Let+AI+help+you+find+it.;Multimodal+matching.+Privacy-first+recovery.;AI+assists.+Humans+verify.+People+reconnect." alt="FINDR AI typing animation" />

</div>


<div align="center">

### A privacy-first, AI-assisted Lost & Found recovery platform

[![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-Express-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Firebase](https://img.shields.io/badge/Database-Firebase-FFCA28?logo=firebase&logoColor=222)](https://firebase.google.com/)
[![Gemini](https://img.shields.io/badge/AI-Google_Gemini-8E75B2?logo=googlegemini&logoColor=white)](https://ai.google.dev/)

</div>

FINDR AI is designed to reconnect lost belongings with found-item submissions through image understanding, location-aware candidate discovery, and a guided recovery workflow. It combines deterministic matching logic with multimodal AI while keeping private ownership evidence away from public reports.

**The key principle:** AI can help people discover a possible match, but people remain responsible for verifying ownership and confirming the physical handover.

---

## Project at a glance

| Area | What FINDR AI does |
| --- | --- |
| Reporting | Guides people through lost-item and found-item submissions with optional photos |
| Discovery | Narrows possible matches using category, time, location, and text signals |
| Image intelligence | Uses Gemini to extract and compare visible item characteristics |
| Privacy | Separates public report information from private ownership clues |
| Communication | Lets owners and finders communicate through role-based conversations |
| Verification | Supports finder-led ownership checks and human review |
| Recovery | Coordinates a proposed meeting and requires both parties to confirm handover |

### The recovery journey

1. **Report:** someone submits a lost item or a found item, with photos and relevant details.
2. **Discover:** deterministic filters shortlist plausible opposite-type reports.
3. **Compare:** Gemini analyses shortlisted candidates and contributes to an explainable match score; heuristic matching remains available as a fallback.
4. **Connect privately:** the owner can request contact without exposing either person's personal contact details publicly.
5. **Verify:** the finder asks questions based on private item characteristics and makes the ownership decision.
6. **Return:** after verification, the parties can coordinate a meeting. The recovery is complete only after both sides confirm the handover.

---

## Core Value Proposition

Traditional Lost & Found systems rely on fragmented physical desks, unsearchable text boards, or public social posts that expose personal contact information and invite fraudulent claims. **FINDR AI** solves this by:

- **Separating public discovery from private ownership proof**: Distinguishing traits are stored in an owner-isolated Firestore subcollection (`reports/{id}/private/secret`) and never rendered in public feeds or AI logs.
- **Combining deterministic prefiltering with multimodal AI**: Cheap geographic, categorical, temporal, and lexical filters narrow candidate pairs before invoking Google Gemini (`@google/genai`), preventing wasted token spend and ensuring conservative degradation when photos or AI APIs are unavailable.
- **Protecting personal identities end-to-end**: Lost Item Owners and Verified Finders communicate via anonymous roles inside real-time Firestore threads (`conversations/{id}/messages`) until the Finder explicitly confirms ownership and participants choose to arrange a public handover.
- **Requiring human-in-the-loop verification and dual handover confirmation**: AI never approves an ownership claim or closes a recovery automatically. Both the Verified Finder and Lost Item Owner must confirm physical handover before an item is marked `Successfully Recovered`.

---

## Key Features

- **Compact Public Entry & Streamlined 6-Section Workspace**: Single-screen public homepage (`Report Lost`, `Report Found`, `Track Status`) backed by a focused workspace (`Dashboard`, `Report Lost`, `Report Found`, `Matches`, `Messages`, `Recoveries`).
- **3-Step Guided Reporting with Multi-Photo Cloudinary Upload**: Authenticated server-side uploads (`POST /api/uploads/images`) accepting up to 4 images (`JPEG`, `JPG`, `PNG`, `WebP`, max 5 MB each) with magic-byte validation and dedicated `findr-ai/` folder storage.
- **Geohash Location Indexing & Privacy Coarsening**: Base32 geohash encoding, Haversine distance evaluation, progressive search radii (`500m` venue → `2km` nearby → `10km` city-wide), approximate public coordinates (~300m coarsening), and a pluggable `LocationProvider` interface ready for Google Maps integration.
- **Two-Stage AI Matching Engine**: Stage 1 deterministic prefilter + Stage 2 Gemini multimodal comparison (`35%` Visual, `30%` Description, `20%` Location, `15%` Temporal) with deterministic duplicate prevention (`match_{lostId}_{foundId}`) and heuristic fallback if Gemini is unavailable.
- **Three Separated Lifecycle State Machines**: Independent state transitions for **Match**, **Conversation**, and **Recovery** lifecycles—allowing owners to request private contact on a potential match without being blocked by prior ownership verification.
- **Private Real-Time Messaging & Ownership Verification**: Owner initiates contact (`Pending`) → Finder accepts (`Active`) or declines (`Closed`) → real-time Firestore messaging with read receipts, optional Gemini advisory check, and 4 Finder verification actions (`Ownership Confirmed`, `Request More Information`, `Ownership Not Verified`, `Escalate for Human Review`).
- **Post-Verification Public Meeting Coordination & Dual Handover**: Meeting proposals (`propose`, `accept`, `decline`, `reschedule`, `confirm`) unlock strictly after `Ownership Confirmed`, followed by separate Finder handover confirmation and Owner receipt confirmation.
- **Deduplicated Notifications & FCM Readiness**: Deterministic notification IDs prevent duplicates across both parties, with client-side FCM device-token storage (`users/{uid}/devices/{deviceId}`) prepared for push dispatch.

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| **Frontend** | React 19, TypeScript, Tailwind CSS v4, Vite 8, `lucide-react`, `motion` |
| **Backend API** | Express 4, Node.js, `tsx`, Zod v4, `helmet`, `express-rate-limit`, `multer` |
| **Authentication & Database** | Firebase Authentication (Google Sign-In, verified email check) & Cloud Firestore with ESLint-validated `firestore.rules` |
| **AI & Vision** | Google Gemini via `@google/genai` (`gemini-2.5-flash`, server-side only) |
| **Image Storage** | Cloudinary Node.js SDK (`cloudinary` v2, authenticated server-side uploads) |
| **Cryptography** | Node.js `crypto` AES-256-GCM authenticated encryption for sealed verification rubrics |
| **Testing & Validation** | Node built-in test runner (`node:test` + `node:assert/strict`) executed via `tsx`, TypeScript (`tsc --noEmit`), `@firebase/eslint-plugin-security-rules` |
| **Container & Hosting** | Multi-stage `Dockerfile` targeting Google Cloud Run |

---

## High-Level Architecture Overview

```mermaid
flowchart LR
  U[Browser SPA<br/>React + Vite + Tailwind] -->|Firebase Auth & Real-Time Listeners| FB[(Cloud Firestore<br/>& Firebase Auth)]
  U -->|Bearer Firebase ID Token| API[Express Backend<br/>server.ts]
  API -->|Verify ID Token| FA[Firebase Admin SDK]
  API -->|Magic-Byte Check & Upload| CL[(Cloudinary<br/>findr-ai/)]
  API -->|Two-Stage Prefilter + Vision/Match/Verify| GM[Google Gemini API<br/>@google/genai]
```

See [docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md) for full component, data-flow, and lifecycle diagrams.

---

## Local Setup Instructions

1. **Install dependencies** (requires Node.js 20+):
   ```bash
   npm install
   ```
2. **Configure environment variables**:
   Copy `.env.example` to `.env` and fill in your server-side credentials:
   ```bash
   cp .env.example .env
   ```
3. **Verify Firebase client configuration**:
   Ensure `firebase-applet-config.json` contains your Firebase Web App credentials and Firestore `firestoreDatabaseId`.
4. **Lint Firestore Security Rules**:
   ```bash
   npm run lint:rules
   ```

---

## Environment Variables Reference

All secrets live server-side in `.env` (or Cloud Run secret mounts) and are **never** exposed to frontend bundles:

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | For live Gemini AI calls | Server-side Google Gemini API key used by Vision, Matching, and Verification agents. Without it, matching degrades cleanly to deterministic heuristics. |
| `CLOUDINARY_CLOUD_NAME` | For live image uploads | Cloudinary cloud identifier for `POST /api/uploads/images`. |
| `CLOUDINARY_API_KEY` | For live image uploads | Cloudinary server-side API key. |
| `CLOUDINARY_API_SECRET` | For live image uploads | Cloudinary server-side signing secret. |
| `VERIFICATION_SECRET` | Recommended in production | 32+ character secret used to derive the AES-256-GCM key for sealing verification rubrics across restarts. |
| `APP_URL` | Recommended in production | Public deployment URL for links, sitemap configuration, and environment references. |
| `PORT` | Optional | Listening port (defaults to `3000` in development, `8080` in production). |

---

## Running the Application

- **Development server** (Express + Vite middleware on port `3000`):
  ```bash
  npm run dev
  ```
- **Production build & start**:
  ```bash
  npm run build
  npm start
  ```
- **Health check**:
  ```bash
  curl http://localhost:3000/health
  ```
- **Preview Sandbox Mode**: Opening the app without signing in runs a deterministic local sandbox (with Owner/Finder role switcher) so reviewers can inspect workflows immediately without credentials. Signing in with Google activates live Firebase Auth, Cloud Firestore persistence, Cloudinary uploads, and server-side Gemini orchestration.

---

## Running Tests

All automated tests use Node's built-in `node:test` runner via `tsx`:

| Command | Scope |
| --- | --- |
| `npm test` | Runs the complete automated test suite (`tests/*.test.ts`) |
| `npm run test:unit` | Pure logic, state machines, geohash/radius math, validation, prefiltering, and visual scoring caps |
| `npm run test:integration` | Express HTTP API routes, Cloudinary upload validation, end-to-end contact/chat/meeting/handover API orchestration |
| `npm run test:security` | Auth token enforcement, cross-user access checks, PII leakage prevention, AES-256-GCM rubric sealing, and `firestore.rules` assertions |
| `npm run test:e2e` | Multi-step lifecycle workflow simulations from Lost/Found submission through dual-confirmed recovery |
| `npm run test:coverage` | Executes tests with Node's native `--experimental-test-coverage` reporter |
| `npm run typecheck` | TypeScript strict type verification (`tsc --noEmit`) |
| `npm run lint` | TypeScript check (`tsc --noEmit`) |
| `npm run lint:rules` | Firebase Security Rules linting (`eslint firestore.rules`) |
| `npm run build` | Production Vite client bundle (`vite build`) |

---

## Security & Privacy Highlights

- **Verified Firebase ID Tokens**: Every `/api/*` endpoint verifies `Authorization: Bearer <idToken>` via Firebase Admin SDK (`server/security.ts`) and enforces `emailVerified !== false`.
- **Private Proof Vault**: Distinguishing item details and exact coordinates are isolated in `reports/{reportId}/private/secret` with `allow read, write: if isOwner(reporterUid)`.
- **Coarsened Public Coordinates**: Public `reports/{reportId}` records store only coarsened coordinates (~300m) and geohashes—never exact street addresses or home pins.
- **Anonymous Role Chat**: Conversations display `Lost Item Owner` and `Verified Finder`; emails, real names, and phone numbers are never shared automatically. Optional contact notes unlock strictly after `Ownership Confirmed`.
- **AES-256-GCM Verification Rubrics**: Server-sealed rubrics (`server/security.ts`) prevent clients from reading private verification criteria while maintaining tamper detection via GCM authentication tags.
- **Server-Side Rate Limiting & Headers**: `helmet` (with production CSP), `express-rate-limit` tiers (`api`, `ai`, `upload`, `chat`), Zod schema validation, and image magic-byte inspection protect all endpoints.

See [docs/SECURITY_ARCHITECTURE.md](docs/SECURITY_ARCHITECTURE.md) for the complete security model.

---

## AI Architecture Summary

FINDR AI orchestrates five logical backend agents (`server/agents/orchestrator.ts`):

1. **Vision Agent (`runVisionAgent`)**: Extracts structured attributes (`category`, `primaryColor`, `secondaryColors`, `shape`, `brand`, `visibleCharacteristics`, `clarity`, `summary`) from uploaded Cloudinary image URLs using Gemini `gemini-2.5-flash`.
2. **Matching Agent (`runMatchingAgent`)**: Runs a deterministic Stage 1 prefilter (opposite type, geographic radius, category compatibility, timeline sanity, lexical/attribute overlap, duplicate suppression) and invokes Gemini only on shortlisted candidates, combining scores with explicit weights (`35%` Visual / `30%` Description / `20%` Location / `15%` Temporal). Falls back cleanly to heuristics if Gemini fails or is unconfigured.
3. **Verification Agent (`runVerificationQuestionsAgent`, `runVerificationEvaluationAgent`, `runChatVerificationAssistAgent`)**: Generates private challenge questions from isolated traits, seals rubrics with AES-256-GCM, and offers advisory-only chat analysis (`aiCannotApproveHandover: true`).
4. **Notification Agent (`runNotificationAgent`)**: Generates privacy-safe, deterministically deduplicated notifications for both parties.
5. **Recovery & Workflow Agents**: Enforce separated Match, Conversation, and Recovery lifecycles across contact requests, chat messaging, Finder verification decisions, public meeting proposals, and dual physical handover confirmation.

See [docs/AI_MATCHING_ENGINE.md](docs/AI_MATCHING_ENGINE.md).

---

## Deployment Overview

FINDR AI is container-ready for **Google Cloud Run** via the included multi-stage `Dockerfile`:

- Stage 1 builds the Vite frontend (`dist/`).
- Stage 2 runs Express (`tsx server.ts`) serving both `/api/*` and static `dist/` assets on `PORT` (default `8080`).
- Cloud Firestore rules are deployed from `firestore.rules` (validated by `npm run lint:rules`).

See [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) for step-by-step setup and production checklists.

---

## Documentation Index

- [Project Overview](docs/PROJECT_OVERVIEW.md)
- [System Architecture](docs/SYSTEM_ARCHITECTURE.md)
- [Database Schema](docs/DATABASE_SCHEMA.md)
- [API Documentation](docs/API_DOCUMENTATION.md)
- [AI Matching Engine](docs/AI_MATCHING_ENGINE.md)
- [Security Architecture](docs/SECURITY_ARCHITECTURE.md)
- [User Workflows](docs/USER_WORKFLOWS.md)
- [Deployment Guide](docs/DEPLOYMENT_GUIDE.md)

---

## Evaluation & Testing Index

- [Test Cases & Executed Results](evaluation/TEST_CASES.md)
- [Acceptance Criteria](evaluation/ACCEPTANCE_CRITERIA.md)
- [Requirements Traceability Matrix](evaluation/REQUIREMENTS_TRACEABILITY.md)
- [AI Evaluation & Feature Evidence](evaluation/AI_EVALUATION.md)
- [Known Limitations](evaluation/KNOWN_LIMITATIONS.md)

---

## Known Limitations

- **Live external services require runtime credentials**: Live Google Sign-In, Cloud Firestore reads/writes, Cloudinary uploads, and live Gemini API calls require configured Firebase/Cloudinary/Gemini credentials; offline test suites execute deterministically with stubbed middleware/uploaders and heuristic fallback paths.
- **Google Maps Places & interactive map tiles**: The `LocationProvider` abstraction (`src/lib/locationProvider.ts`) and pin-drop coordinate grid are implemented; live Google Maps Places Autocomplete / Maps JS tiles are marked **Planned** pending a Maps API key.
- **FCM push delivery worker**: Client-side token registration (`src/lib/fcmService.ts`) and Firestore `users/{uid}/devices/{deviceId}` rules are implemented; background Cloud Functions push fan-out is **Planned**.

See [evaluation/KNOWN_LIMITATIONS.md](evaluation/KNOWN_LIMITATIONS.md) for the complete list.

---

## License & Project Status

- **Status**: Hackathon prototype with the core reporting, matching, messaging, verification, and recovery workflows implemented and covered by automated tests. Live external integrations require the corresponding Firebase, Cloudinary, and Gemini credentials; review the Known Limitations document before treating it as a production service.
- **License**: Proprietary / Hackathon Evaluation Project (no public open-source license file currently attached; add a `LICENSE` file before public redistribution).
