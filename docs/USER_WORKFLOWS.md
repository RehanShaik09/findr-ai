# FINDR AI — User Workflows

This document traces the real user journeys implemented in the FINDR AI web application and backend API.

## 1. Public Entry & Workspace Navigation

1. **Homepage (`/`)**: Compact single-screen layout offering:
   - **I Lost Something** → opens `Report Lost`
   - **I Found Something** → opens `Report Found`
   - **Already submitted a report? Track its status.** → opens `Recoveries`
   - Header **Sign In** (Google Auth) or **Open Workspace** → opens `Dashboard`
   - Footer **Privacy Policy** & **Terms** modals
2. **Workspace Shell (6 Sections)**:
   - `Dashboard` · `Report Lost` · `Report Found` · `Matches` · `Messages` · `Recoveries`
   - Unauthenticated visitors can test flows in **Preview Sandbox Mode** (including an Owner / Finder role toggle). Signed-in users persist directly to Cloud Firestore and Cloudinary.

---

## 2. Reporting a Lost or Found Item (3-Step Form)

1. **Step 1 — Item Basics**: Enter item name (`>= 2` chars), select category, and write a public description (`>= 10` chars) covering observable color, material, brand, and wear.
2. **Step 2 — Photos, Place & Time**:
   - Attach up to **4 photographs** (`JPEG`, `JPG`, `PNG`, `WebP`, max `5 MB` each) with live thumbnail previews and upload progress bar.
   - Enter location text, choose a `locationType` (`venue`, `transit`, `campus`, `outdoor`, `neighborhood`, `other`), and optionally select a quick hub preset or drop an approximate map pin (coarsened to ~300m geohash publicly).
   - Set approximate date and time.
3. **Step 3 — Private Proof & Review**:
   - Optionally enter private distinguishing characteristics (`>= 5` chars), stored in `reports/{id}/private/secret` and never displayed publicly.
   - Review summary and submit → uploads images via `POST /api/uploads/images`, writes report atomically to Firestore, and calls `POST /api/agents/orchestrate` to run Vision + two-stage Matching + deduplicated notifications for both users.

---

## 3. Match Discovery & Owner-Initiated Contact

```mermaid
sequenceDiagram
  actor Owner as Lost Item Owner
  actor Finder as Verified Finder
  participant App as FINDR AI

  App-->>Owner: Match Notification (score + brief explanation, zero PII)
  App-->>Finder: Match Notification (score + brief explanation, zero PII)
  Owner->>App: Inspect Match -> Click "Contact Finder"
  Note over App: Match: Potential Match -> Contact Requested<br/>Conversation: Pending
  App-->>Finder: Notification: "Contact requested"
  alt Finder Accepts
    Finder->>App: Click "Accept Request" in Messages
    Note over App: Match: Conversation Active<br/>Conversation: Active
    App-->>Owner: Notification: "Contact request accepted"
  else Finder Declines
    Finder->>App: Click "Decline" in Messages
    Note over App: Match: Rejected<br/>Conversation: Closed
    App-->>Owner: Notification: "Contact request declined"
  end
```

---

## 4. Private Chat & Finder-Led Ownership Verification

1. Once accepted, both users exchange real-time messages in **Messages** using anonymous role labels (`Lost Item Owner` and `Verified Finder`) with timestamps and `Delivered` / `Read` status indicators.
2. The **Verified Finder** can use quick ownership question prompts or click **AI Private Check (Advisory)** (`POST /api/agents/verify/chat-assist`), which compares owner answers against sealed proof and returns an advisory assessment (`aiCannotApproveHandover: true`).
3. Only the **Verified Finder** can execute verification actions (`POST /api/conversations/verify-action`):
   - **Ownership Confirmed** → Match becomes `Ownership Confirmed`, Recovery becomes `Ownership Verified`, and Meeting Coordination + optional contact sharing unlock.
   - **Request More Information** → posts system prompt and notifies Owner.
   - **Ownership Not Verified** → closes conversation (`Closed`) and marks match `Match Rejected`.
   - **Escalate for Human Review** → flags conversation as escalated and pauses handover coordination.

---

## 5. Meeting Coordination & Dual-Confirmed Physical Recovery

1. **Public Meeting Proposal** (`POST /api/meetings/action`, unlocked strictly after `Ownership Confirmed`):
   - Either participant proposes a public venue (e.g., transit lost-and-found desk, campus security), date, and time.
   - The counterpart can `accept`, `decline`, or `reschedule`.
   - Final `confirm` moves Conversation to `Meeting Confirmed` and Recovery to `Handover Arranged` (`Awaiting Handover`).
2. **Optional Voluntary Contact Sharing**: Only after `Ownership Confirmed` can either participant optionally share a short contact note inside the private thread.
3. **Dual Physical Handover Confirmation** (`POST /api/recovery/confirm-handover`):
   - In **Recoveries**, the Verified Finder clicks **Confirm Item Handed Over** (`finderHandoverConfirmed = true`).
   - The Lost Item Owner clicks **Confirm Item Received** (`ownerReceiptConfirmed = true`).
   - Only when **both** confirmations are recorded does the Recovery transition to terminal **`Successfully Recovered`**, closing the conversation and notifying both users.
