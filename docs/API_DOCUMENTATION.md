# FINDR AI — API Documentation

All API endpoints are implemented in `server.ts`. Except for `GET /health`, every endpoint requires:

- `Authorization: Bearer <Firebase ID Token>` verified via Firebase Admin SDK (`server/security.ts`).
- A verified email claim (`emailVerified !== false`; returns `403` otherwise).
- JSON payloads validated with strict Zod schemas (returning `400` with flattened field errors on invalid input).

## Rate Limits

| Tier | Window | Max Requests | Applied Routes |
| --- | --- | --- | --- |
| General API | 15 min | 240 | All `/api/*` |
| AI Agents | 15 min | 40 | `/api/agents/vision`, `/api/agents/orchestrate`, `/api/agents/verify/*` |
| Image Uploads | 15 min | 40 | `/api/uploads/images` |
| Messaging & Meetings | 5 min | 80 | `/api/conversations/*`, `/api/meetings/action` |

---

## Endpoints Reference

### 1. `GET /health`
Public liveness check for local development and Cloud Run.
- **Auth**: None
- **Response `200`**:
  ```json
  {
    "status": "ok",
    "service": "findr-ai",
    "environment": "development",
    "cloudinaryConfigured": false,
    "timestamp": "2026-01-01T00:00:00.000Z"
  }
  ```

### 2. `POST /api/uploads/images`
Authenticated server-side Cloudinary image upload (`multipart/form-data`, field name `images`, max 4 files, max 5 MB each, optional `reportId`).
- **Validation**: Inspects actual image magic bytes (`JPEG`, `PNG`, `WebP`)—rejecting spoofed extensions, SVGs, or non-image payloads with `400`.
- **Response `201`**:
  ```json
  {
    "images": [
      {
        "secure_url": "https://res.cloudinary.com/.../findr-ai/uid/reportId/img.jpg",
        "public_id": "findr-ai/uid/reportId/img",
        "format": "jpg",
        "width": 1200,
        "height": 900
      }
    ],
    "count": 1
  }
  ```
- **Errors**: `400` (missing file, >4 files, >5 MB, invalid content), `401`/`403`, `503` (Cloudinary credentials not configured), `502` (upstream upload failure with automatic cleanup of partial uploads).

### 3. `POST /api/agents/vision`
Runs the Gemini Vision Agent on Cloudinary image URLs (`imageUrls`) or `imageBase64` + `mimeType`.
- **Body**: `{ reportId, imageUrls?, imageBase64?, mimeType?, itemName? }`
- **Response `200`**: `{ visualFeatures, log }`

### 4. `POST /api/agents/orchestrate`
Runs the full report ingestion pipeline: optional Vision extraction (non-fatal if Vision fails) → Stage 1 deterministic prefilter → Stage 2 Gemini/heuristic matching → deterministic deduplicated notifications for both Lost Item Owner and Verified Finder.
- **Body**: `{ report, oppositeReports, existingMatchIds?, maxRadiusMeters?, imageUrls?, imageBase64?, mimeType? }`
- **Response `200`**:
  ```json
  {
    "visualFeatures": null,
    "matches": [],
    "prefilterStats": {
      "totalCandidates": 5,
      "shortlisted": 2,
      "skippedGemini": false,
      "radiusUsedMeters": 2000
    },
    "notifications": [],
    "logs": []
  }
  ```

### 5. `POST /api/conversations/contact`
Lost Item Owner initiates private contact on a potential match (`Potential Match`, `Contact Available`, or legacy `Verification Pending` → `matchStatus: "Contact Requested"`, `conversationStatus: "Pending"`).
- **Authorization**: Caller UID must equal `lostOwnerUid` (`403` otherwise).
- **Body**: `{ matchId, lostOwnerUid, foundOwnerUid, itemTitle, currentStatus, currentMatchStatus?, hasConversation?, initialMessage? }`
- **Response `200`**: `{ conversationId, matchStatus, conversationStatus, recoveryLifecycleStatus, recoveryStatus, openingMessage, notifications, logs }`

### 6. `POST /api/conversations/respond`
Verified Finder accepts or declines a `Pending` contact request.
- **Authorization**: Caller UID must equal `foundOwnerUid` (`403` otherwise).
- **Body**: `{ matchId, lostOwnerUid, foundOwnerUid, itemTitle, currentRecoveryStatus, currentMatchStatus?, currentConversationStatus?, action: "accept" | "decline" }`
- **Response `200`**: `{ action, matchStatus, conversationStatus, recoveryStatus, systemMessageText, notifications, logs }`
  - `accept` → `conversationStatus: "Active"`, `matchStatus: "Conversation Active"`, `recoveryStatus: "Conversation Active"`.
  - `decline` → `conversationStatus: "Closed"`, `matchStatus: "Rejected"`, `recoveryStatus: "Match Rejected"`.

### 7. `POST /api/conversations/message`
Validates and sanitizes an anonymous private chat message.
- **Authorization**: Caller must be `lostOwnerUid` or `foundOwnerUid` (`403` otherwise).
- **Guards**: Rejects messages on terminal/closed cases (`400`) and rejects Owner follow-up messages while `conversationStatus === "Pending"` (`400`).
- **Body**: `{ matchId, lostOwnerUid, foundOwnerUid, itemTitle, currentStatus, conversationStatus?, kind, text }`
- **Response `200`**: `{ message, nextMatchStatus, nextConversationStatus, nextRecoveryStatus, notifications, log }`

### 8. `POST /api/conversations/verify-action`
Verified Finder records an ownership verification outcome inside the conversation.
- **Authorization**: Caller UID must equal `foundOwnerUid` (`403` otherwise).
- **Body**: `{ matchId, lostOwnerUid, foundOwnerUid, itemTitle, currentStatus, action: "ownership_confirmed" | "request_more_info" | "ownership_not_verified" | "escalate_human_review", note? }`
- **Response `200`**: `{ action, matchStatus, recoveryLifecycleStatus, recoveryStatus, verificationStatus, escalatedForHumanReview, systemMessageText, notifications, logs }`

### 9. `POST /api/agents/verify/chat-assist`
Optional Gemini advisory check for the Verified Finder comparing owner chat messages against a sealed rubric without revealing secrets.
- **Authorization**: Caller UID must equal `foundOwnerUid`.
- **Response `200`**: `{ assessment, rationale, suggestedFollowUpQuestion, aiCannotApproveHandover: true, log }`

### 10. `POST /api/meetings/action`
Coordinates public handover meetings (`propose`, `accept`, `decline`, `reschedule`, `confirm`).
- **Authorization**: Match participants only. Blocked with `400` if `currentRecoveryStatus` is not an ownership-confirmed state.
- **Body**: `{ matchId, lostOwnerUid, foundOwnerUid, itemTitle, currentRecoveryStatus, action, existingProposal?, location?, scheduledDate?, scheduledTime?, notes? }`
- **Response `200`**: `{ proposal, recoveryStatus, recoveryLifecycleStatus, conversationStatus, systemMessageText, notifications, logs }`

### 11. `POST /api/recovery/confirm-handover`
Records physical handover confirmation for either `finder` or `owner`. Transitions to `Successfully Recovered` **only** once both flags are `true`.
- **Authorization**: `confirmationRole: "finder"` requires `uid === foundOwnerUid`; `confirmationRole: "owner"` requires `uid === lostOwnerUid` (`403` otherwise).
- **Body**: `{ matchId, lostOwnerUid, foundOwnerUid, itemTitle, confirmationRole, currentRecoveryStatus, finderHandoverConfirmed, ownerReceiptConfirmed }`
- **Response `200`**: `{ recoveryStatus, recoveryLifecycleStatus, finderHandoverConfirmed, ownerReceiptConfirmed, completed, systemMessageText, notifications, logs }`

### 12. Preserved Verification & Legacy Recovery Routes
- `POST /api/agents/verify/questions`: Generates 2–3 private challenge questions + AES-256-GCM `sealedRubric`.
- `POST /api/agents/verify/evaluate`: Evaluates claimant answers against `sealedRubric` (participants only; always returns `requiresHumanConfirmation: true`).
- `POST /api/agents/recovery/transition`: Enforces legacy recovery status transition matrix (participants only; blocks handover/recovery without verification + dual confirmation).
