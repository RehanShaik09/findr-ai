# FINDR AI — System Architecture

## 1. End-to-End Component Architecture

FINDR AI uses a unified full-stack TypeScript architecture served by Express (`server.ts`):

- **Development**: Express mounts Vite's middleware server on port `3000` so `/api/*` and the React SPA share one origin with zero CORS friction.
- **Production**: Express serves the compiled static bundle from `dist/` alongside `/api/*` and `/health` on `PORT` (default `8080` for Cloud Run).

```mermaid
flowchart TB
  subgraph Client["Frontend SPA (React 19 + Vite + Tailwind)"]
    LP[LandingPage]
    WS[WorkspaceShell<br/>6 Nav Sections]
    RF[ReportFormView<br/>3-Step Form + Pin Picker]
    MV[MatchesView]
    MSG[MessagesView<br/>Pending Accept/Decline + Chat + Meetings]
    RV[RecoveryView<br/>Dual Confirmation]
    FS[firestoreService.ts]
    API_C[api.ts]
    LP_P[locationProvider.ts]
    FCM_C[fcmService.ts]
  end

  subgraph Server["Express Backend (server.ts)"]
    SEC[security.ts<br/>Firebase Admin Token Verify<br/>AES-256-GCM Rubric Seal]
    CLD[cloudinary.ts<br/>Magic-Byte Validator + SDK Upload]
    ORCH[agents/orchestrator.ts<br/>Vision, Matching, Verification,<br/>Notification, Recovery Agents]
    SH[src/shared/<br/>engine.ts · geo.ts · types.ts]
  end

  subgraph External["Cloud & External Services"]
    AUTH[Firebase Authentication]
    DB[(Cloud Firestore<br/>firestore.rules)]
    CL_API[(Cloudinary<br/>findr-ai/)]
    GEMINI[Google Gemini API<br/>gemini-2.5-flash]
  end

  Client --> AUTH
  FS <-->|Real-Time onSnapshot & Atomic Batches| DB
  API_C -->|HTTPS + Bearer Firebase ID Token| Server
  SEC --> AUTH
  CLD --> CL_API
  ORCH --> GEMINI
  ORCH --> SH
  Client --> SH
```

## 2. Separated Lifecycle Architecture

To eliminate workflow coupling (such as blocking contact initiation until verification succeeded), FINDR AI separates state transitions into **three independent lifecycles** validated in `src/shared/engine.ts`, `server/agents/orchestrator.ts`, and `firestore.rules`:

```mermaid
stateDiagram-v2
  direction LR
  state "A. Match Lifecycle" as M {
    [*] --> PotentialMatch: Potential Match
    PotentialMatch --> ContactAvailable: Contact Available
    PotentialMatch --> ContactRequested: Owner initiates contact
    ContactAvailable --> ContactRequested: Owner initiates contact
    ContactRequested --> ConversationActive: Finder accepts
    ContactRequested --> Rejected: Finder declines
    ConversationActive --> OwnershipConfirmed: Finder confirms ownership
    ConversationActive --> Rejected: Ownership not verified
    PotentialMatch --> Cancelled: Cancelled
    ContactRequested --> Cancelled: Cancelled
    ConversationActive --> Cancelled: Cancelled
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state "B. Conversation Lifecycle" as C {
    [*] --> Pending: Owner sends request
    Pending --> Accepted: Finder accepts
    Pending --> Active: Finder accepts (fast-path)
    Pending --> Closed: Finder declines
    Accepted --> Active: Messaging begins
    Active --> MeetingProposed: Proposal sent (post-verification)
    MeetingProposed --> MeetingConfirmed: Both agree
    MeetingProposed --> Active: Declined / Reschedule
    MeetingConfirmed --> Closed: Recovery complete / Cancelled
    Active --> Closed: Rejected / Cancelled
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state "C. Recovery Lifecycle" as R {
    [*] --> PendingVerification: Pending Verification
    PendingVerification --> OwnershipVerified: Finder confirms ownership
    OwnershipVerified --> HandoverArranged: Meeting confirmed
    HandoverArranged --> SuccessfullyRecovered: Both Finder & Owner confirm handover
  }
```

> **Backward Compatibility**: Legacy `recoveryStatus` on `matches/{matchId}` is updated in lockstep alongside `matchStatus`, `conversationStatus`, and `recoveryLifecycleStatus` (plus the dedicated `recoveries/{matchId}` collection) so existing views and clients continue operating seamlessly.

## 3. Two-Stage Matching Data Flow

```mermaid
sequenceDiagram
  actor User as Reporter (Owner or Finder)
  participant UI as React SPA
  participant API as Express /api
  participant CL as Cloudinary
  participant FS as Cloud Firestore
  participant GM as Gemini API

  User->>UI: Submit Lost/Found Report (photos + approx pin + private proof)
  opt Photos attached (1..4)
    UI->>API: POST /api/uploads/images (multipart + Bearer ID token)
    API->>API: Magic-byte & 5MB validation
    API->>CL: Upload to findr-ai/{uid}/{reportId}
    CL-->>API: {secure_url, public_id, format, width, height}
    API-->>UI: Uploaded metadata
  end
  UI->>FS: Atomic batch: reports/{id} (coarsened coords) + reports/{id}/private/secret (exact/proof)
  UI->>FS: Query open opposite-type reports
  UI->>API: POST /api/agents/orchestrate
  opt Photos present
    API->>GM: Vision Agent extracts structured visualFeatures
    GM-->>API: visualFeatures JSON (non-fatal on error)
  end
  API->>API: Stage 1 Prefilter (opposite type, geo radius, category, timeline, lexical, dedup)
  alt Shortlisted candidates > 0
    API->>GM: Stage 2 Matching Agent evaluates shortlisted pairs
    GM-->>API: Ranked match explanations (heuristic fallback on API error)
  else Shortlisted == 0
    API->>API: Skip Gemini (0 AI tokens spent)
  end
  API-->>UI: visualFeatures, matches, prefilterStats, deduplicated notifications, sanitized logs
  UI->>FS: Persist matches, notifications (Owner + Finder), and internal agentLogs
```

## 4. Directory Structure

```text
/
├── index.html                    # Entry HTML with SEO, OG/Twitter, Manifest, JSON-LD
├── server.ts                     # Express app factory (createApp) + dev/prod boot
├── firestore.rules               # Cloud Firestore security & state-machine rules
├── firebase-blueprint.json       # Firestore schema & collection blueprint
├── Dockerfile                    # Multi-stage Cloud Run container build
├── public/
│   ├── robots.txt                # Crawler allow/disallow policy
│   ├── sitemap.xml               # Public URL sitemap (configurable placeholder domain)
│   └── manifest.webmanifest      # Web App Manifest
├── server/
│   ├── security.ts               # Firebase ID token verification & AES-256-GCM rubric sealing
│   ├── cloudinary.ts             # Magic-byte validation & authenticated Cloudinary SDK wrapper
│   └── agents/orchestrator.ts    # Vision, Matching, Verification, Notification, Recovery agents
├── src/
│   ├── App.tsx                   # Root state, auth listener, live Firestore + preview sandbox
│   ├── components/               # LandingPage, WorkspaceShell, DashboardView, ReportFormView,
│   │                             # MatchesView, MessagesView, RecoveryView, Skeletons
│   ├── lib/                      # firebase.ts, firestoreService.ts, api.ts, locationProvider.ts,
│   │                             # fcmService.ts, demoSeed.ts
│   └── shared/                   # types.ts, engine.ts (pure logic/FSMs), geo.ts (geohash/Haversine)
├── tests/                        # Executable node:test suites (unit, integration, security, e2e)
├── docs/                         # Technical documentation suite
└── evaluation/                   # Executed test results, acceptance criteria, AI evaluation
```
