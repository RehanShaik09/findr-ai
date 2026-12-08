# FINDR AI — Staging Deployment & Two-Account Live Test Plan

This guide provides a reproducible, honest verification plan for staging and pre-production validation using **two independent Google accounts** (**Account A — Lost Item Owner** and **Account B — Verified Finder**), clearly distinguishing automated, simulated, live automated, and manual browser tests.

---

## 1. Test Classification Matrix

| Layer | Execution Method | What It Verifies | Auth / External Services |
| --- | --- | --- | --- |
| **Automated Unit & Security Tests** | `npm test` (CI & local) | Scoring weights (35/30/20/15), geohash bounds, coordinate coarsening, AES-256-GCM sealing, separated Match/Conversation/Recovery lifecycles, input/magic-byte validation, `firestore.rules` lint (`npm run lint:rules`), `firestore.indexes.json` + `firebase.json` validation | Pure Node.js (`node:test`) |
| **Simulated Multi-Account API & Browser E2E** | `tests/production-readiness.test.ts`, `tests/workflow.test.ts`, `tests/cloudinary.test.ts`, Playwright Preview Role Switcher | Complete Account A / Account B / Account C authorization boundaries, CORS allowlist, `DELETE /api/uploads/images` owner-prefix guard, mocked Cloudinary upload/rollback, full Owner <-> Finder UI workflow | Injected test auth middleware / mocked Cloudinary uploader / local Preview state |
| **Live Automated Integration Tests** | `GET /health` on running server, `tests/workflow.test.ts` (`[LIVE GEMINI]`), `tests/production-readiness.test.ts` (`/api/agents/orchestrate`), `tests/cloudinary.test.ts` (when `CLOUDINARY_*` present in test shell) | Real Gemini AI semantic matching & advisory chat verification, live Express secret loading (`geminiConfigured`, `cloudinaryConfigured`, `verificationSecretConfigured`, `appUrlConfigured`), live Cloudinary upload + retrieval + deletion round-trip | Real `GEMINI_API_KEY`; real `CLOUDINARY_*` (requires credentials in test runner shell or live authenticated browser session) |
| **Live Manual Two-Account Browser QA** | Two independent browser profiles (Normal + Incognito) with two real verified Google accounts | Real Google OAuth popup sign-in, real Firebase ID token verification on `/api/uploads/images`, real Cloudinary upload + image rendering + Firestore `images[]` metadata persistence, real cross-device Firestore snapshots, real `firestore.rules` enforcement in Cloud Firestore | Live Firebase Auth, live Cloud Firestore, live Cloudinary, live Gemini |

---

## 2. Pre-Test Staging Checklist

Before executing the two-account walkthrough, verify:

1. **Server Health & Secrets (`GET <STAGING_URL>/health`)**:
   - Confirm HTTP `200` with:
     - `"status": "ok"`
     - `"geminiConfigured": true`
     - `"cloudinaryConfigured": true`
     - `"verificationSecretConfigured": true`
     - `"appUrlConfigured": true`
   - Confirm **zero** raw secret values appear in the response body or browser DevTools.
2. **Crawler & Metadata Endpoints**:
   - Check `GET <STAGING_URL>/robots.txt` and `GET <STAGING_URL>/sitemap.xml` — confirm they reference `<STAGING_URL>` (not `your-findr-domain.example`) and disallow `/dashboard`, `/messages`, `/notifications`, `/api/`.
   - Check `GET <STAGING_URL>/manifest.webmanifest` and `GET <STAGING_URL>/favicon.ico` return HTTP `200`.
3. **Firebase Console & CLI Setup**:
   - Deploy composite indexes:
     ```bash
     firebase login
     firebase deploy --only firestore:indexes --project acquired-shore-vt3g1
     ```
   - In **Firebase Console -> Authentication -> Settings -> Authorized domains**, confirm your staging/production host domain is listed (e.g., Cloud Run / AI Studio shared URL or custom domain).

---

## 3. Reproducible Two-Account Live Walkthrough

Open **Window 1 (Normal profile)** for **Account A (Lost Item Owner)** and **Window 2 (Incognito profile)** for **Account B (Verified Finder)**.

### Phase A — Authentication & Session Isolation
1. In **Window 1**, click **Sign In** and authenticate with **Google Account A** (verified email).
2. In **Window 2**, click **Sign In** and authenticate with **Google Account B** (distinct verified email).
3. **Verify**:
   - Both sessions enter the live workspace (no preview banner; Account A and Account B see only their own reports/notifications).
   - Inspect DevTools Network tab: no `CLOUDINARY_*`, `GEMINI_API_KEY`, or `VERIFICATION_SECRET` values appear in any JS bundle or response.

### Phase B — Authenticated Cloudinary Upload, Location Engine & Firestore Persistence
4. In **Window 2 (Account B — Finder)**, open **Report Found**:
   - **Step 1**: Enter a clear title (e.g., `Matte Black 35mm Film Camera`) and public description (do not include hidden proof).
   - **Step 2**: Upload 1–2 real JPEG/PNG/WebP photographs (<= 5 MB each). Verify image preview and progress indicator reach 100%.
   - Click **Use My Location** (or search an address / drop a map pin), select **Nearby area (2 km)** search radius, and confirm a precision-6 geohash zone appears.
   - **Step 3**: Enter a private distinguishing detail (e.g., `Initials R.K. engraved inside baseplate`) and submit.
5. **Verify Live Cloudinary + Firestore**:
   - DevTools Network shows `POST /api/uploads/images` with `Authorization: Bearer <Firebase ID Token>` returning HTTP `201` with `{ secure_url, public_id, format, width, height }` under `findr-ai/reports/<uid_B>/...`.
   - In Firestore (`reports/{foundReportId}`):
     - `imageUrl` equals `images[0].secure_url` (`https://res.cloudinary.com/...`).
     - `images` array contains `{ secure_url, public_id, format, width, height }`.
     - `latitude`/`longitude` are coarsened to the precision-6 geohash center; exact coordinates and private proof exist ONLY in `reports/{foundReportId}/private/secret`.
   - Confirm Account A **cannot** read `reports/{foundReportId}/private/secret` (`PERMISSION_DENIED`).

### Phase C — AI Matching & Dual Notifications
6. In **Window 1 (Account A — Owner)**, open **Report Lost**:
   - Enter a matching lost camera description, optional photo, same nearby area/location, and matching private detail; submit.
7. **Verify**:
   - `POST /api/agents/orchestrate` returns HTTP `200` with a ranked match (`overallScore`, weighted breakdown, explanation).
   - **Both** Account A and Account B receive a persistent `match_found` notification in real time (zero email/phone/name exposed).

### Phase D — Contact Request, Finder Consent & Anonymous Chat
8. In **Window 1 (Account A — Owner)**, open **Matches** and click **Contact Finder**.
   - **Verify**: Match moves to `Contact Requested`, conversation is created atomically with opening message in `Pending` state, and Account A sees *"Waiting for the Verified Finder to accept..."* (cannot spam additional messages yet).
9. In **Window 2 (Account B — Finder)**, open **Messages**, inspect the pending request, and click **Accept Request**.
   - **Verify**: Match moves to `Conversation Active`, conversation moves to `Active`, and both users see anonymous role labels (`Lost Item Owner` / `Verified Finder`).
10. Exchange ownership verification messages in real time between Window 2 and Window 1. Optionally click **AI Private Check (Advisory)** as Account B and confirm it returns advisory feedback without approving handover.

### Phase E — Finder-Only Ownership Verification & Public Meeting Coordination
11. Confirm **Account A** has NO button to confirm ownership.
12. In **Window 2 (Account B — Finder)**, click **Ownership Confirmed**.
    - **Verify**: Status moves to `Ownership Confirmed`, unlocking Meeting Coordination and optional contact sharing for both accounts.
13. In **Window 2**, propose a public meeting location, date, and time (**Propose Meeting** -> `Meeting Proposed`).
14. In **Window 1 (Account A)**, click **Accept Meeting** (`Meeting Confirmed`), then click **Confirm Final Arrangement (Awaiting Handover)** (`Awaiting Handover`).

### Phase F — Dual Physical Handover Confirmation & Terminal Lock
15. In **Window 1 (Account A)**, open **Recoveries**, check the owner receipt confirmation box, and click **Confirm Item Received**.
    - **Verify**: Confirmation count shows `1 / 2`; status stays `Awaiting Handover` (single party cannot complete recovery alone).
16. In **Window 2 (Account B)**, open **Recoveries**, check the finder handover box, and click **Confirm Item Handed Over**.
    - **Verify**:
      - Confirmation count reaches `2 / 2` (`Confirmed by Finder & Owner`).
      - Match and Recovery statuses transition to **`Successfully Recovered`**.
      - Conversation automatically closes (`read-only`), and Account B's report status updates to `recovered`.
      - Further message sends or status edits are rejected.
