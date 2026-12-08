# FINDR AI — Database Schema

FINDR AI uses a **single Cloud Firestore database** structured into clear top-level collections and privacy-isolated subcollections. All schemas are formally defined in `firebase-blueprint.json` and enforced on the server by `firestore.rules`.

## 1. Collection Map

| Collection Path | Purpose | Read Scope |
| --- | --- | --- |
| `users/{userId}` | Minimal authenticated user profile (`uid`, `displayName`, `photoURL`) | Owner (`uid == userId`) |
| `users/{userId}/devices/{deviceId}` | FCM device registration tokens for push notifications | Owner (`uid == userId`) |
| `reports/{reportId}` | Public-safe Lost & Found reports (coarsened coords, geohash, Cloudinary metadata, visual features) | Reporter or authenticated users for `open`/`matched` reports |
| `reports/{reportId}/private/secret` | Private distinguishing proof & exact coordinates (never exposed publicly) | Reporter ONLY (`uid == reporterUid`) |
| `matches/{matchId}` | AI-ranked Lost ↔ Found candidate matches with weighted scores & lifecycle statuses | Participants ONLY (`uid in participants`) |
| `conversations/{conversationId}` | Privacy-first anonymous chat container (keyed by `matchId`) | Participants ONLY |
| `conversations/{conversationId}/messages/{messageId}` | Real-time chat, ownership questions/replies, and system audit messages | Participants ONLY |
| `conversations/{conversationId}/meetings/{meetingId}` | Post-verification public handover meeting proposals & dual acceptance state | Participants ONLY |
| `recoveries/{recoveryId}` | Dedicated Recovery lifecycle record (keyed by `matchId`) tracking verification, handover arrangement, and dual physical confirmation | Participants ONLY |
| `notifications/{notificationId}` | Persistent user notifications (deterministic `ntf_*` IDs prevent duplicates) | Recipient ONLY (`uid == recipientUid`) |
| `verifications/{verificationId}` | Legacy/preserved AES-256-GCM sealed ownership challenge records | Participants ONLY |
| `agentLogs/{logId}` | Internal sanitized AI orchestration logs (zero PII / zero private traits) | Owner (`uid == ownerUid`) |

---

## 2. Entity Definitions

### `users/{userId}`
- `uid` (`string`, required): Firebase Auth UID matching document ID.
- `displayName` (`string`, max 120): Display label.
- `photoURL` (`string`, max 500): Profile avatar URL.
- `createdAt` (`timestamp`, required, immutable).

### `users/{userId}/devices/{deviceId}`
- `deviceId` (`string`): Device identifier matching document ID (`dev_*`).
- `token` (`string`, 20–512 chars): Registered FCM push notification token.
- `platform` (`enum`): `'web' | 'ios' | 'android'`.
- `updatedAt` (`timestamp`, required, validated against `request.time`).

Composite indexes for `reports`, `matches`, `conversations`, `notifications`, and `agentLogs` (including `reports` `status + type + geohash` for nearby search) are declared in `firestore.indexes.json`.

### `reports/{reportId}`
- `id` (`string`): Matches document ID (`rep_lost_*` / `rep_found_*`).
- `type` (`enum`): `'lost' | 'found'` (immutable).
- `reporterUid` (`string`): Owner UID (immutable).
- `reporterName` (`string`, max 120): Display label.
- `itemName` (`string`, 2–120 chars), `description` (`string`, 10–1500 chars).
- `category` (`enum`): `'Electronics' | 'Watches & Jewelry' | 'Bags & Luggage' | 'Cameras & Optics' | 'Documents & Keys' | 'Audio & Wearables' | 'Accessories' | 'Other'`.
- `location` (`string`, 2–200 chars), `locationName` (`string`, optional).
- `locationType` (`enum`, optional): `'venue' | 'transit' | 'campus' | 'outdoor' | 'neighborhood' | 'other'`.
- `latitude` (`number`, `-90..90`, optional): **Privacy-coarsened** (snapped to precision-6 geohash cell center, ~600m–1.2km area).
- `longitude` (`number`, `-180..180`, optional): **Privacy-coarsened** (snapped to precision-6 geohash cell center, ~600m–1.2km area).
- `geohash` (`string`, 4–12 Base32 chars, optional): Spatial index token derived from coarsened coordinates.
- `occurredAt` (`string`, ISO-8601), `reportedAt` (`string`, optional).
- `imageUrl` (`string`), `images` (`ReportImageMetadata[]`, max 4): `{ secure_url, public_id, format, width, height }`.
- `visualFeatures` (`object`, optional): Gemini Vision extraction output.
- `hasPrivateCharacteristics` (`boolean`).
- `status` (`enum`): `'open' | 'matched' | 'recovered' | 'closed'`.
- `createdAt`, `updatedAt` (`timestamp`).

### `reports/{reportId}/private/secret`
- `reportId` (`string`), `reporterUid` (`string`).
- `privateCharacteristics` (`string`, 5–1000 chars): Hidden distinguishing proof.
- `exactLatitude`, `exactLongitude` (`number`, optional): Exact user pin kept strictly private.
- `createdAt` (`timestamp`).

### `matches/{matchId}`
- Deterministic ID: `match_{lostReportId}_{foundReportId}` (prevents duplicate matches).
- `lostReportId`, `foundReportId`, `lostOwnerUid`, `foundOwnerUid` (`string`, immutable).
- `participants` (`[lostOwnerUid, foundOwnerUid]`, immutable).
- Scores (`0..100`): `visualScore`, `descriptionScore`, `locationScore`, `temporalScore`, `overallScore`.
- `matchingCharacteristics` (`string[]`), `locationCompatibility` (`string`), `timeCompatibility` (`string`), `explanation` (`string`), `confidenceLabel` (`string`).
- Geographic metadata: `distanceMeters` (`number`, optional), `searchRadiusMeters` (`number`, optional).
- Lifecycle fields:
  - `matchStatus`: `'Potential Match' | 'Contact Available' | 'Contact Requested' | 'Conversation Active' | 'Ownership Confirmed' | 'Rejected' | 'Cancelled'`
  - `recoveryLifecycleStatus`: `'Pending Verification' | 'Ownership Verified' | 'Handover Arranged' | 'Successfully Recovered'`
  - `recoveryStatus` (legacy synchronized field) & `verificationStatus` (`'unverified' | 'pending' | 'verified' | 'rejected'`).
- Handover fields: `conversationId`, `finderVerificationAction`, `escalatedForHumanReview`, `agreedMeetingLocation`, `agreedMeetingDateTime`, `finderHandoverConfirmed`, `finderHandoverConfirmedAt`, `ownerReceiptConfirmed`, `ownerReceiptConfirmedAt`.

### `conversations/{conversationId}` (keyed by `matchId`)
- `id`, `matchId`, `lostReportId`, `foundReportId`, `lostOwnerUid`, `foundOwnerUid`, `participants`, `itemTitle`.
- `status`: `'pending' | 'active' | 'escalated' | 'closed' | 'cancelled'`.
- `conversationStatus`: `'Pending' | 'Accepted' | 'Active' | 'Meeting Proposed' | 'Meeting Confirmed' | 'Closed'`.
- `lastMessagePreview`, `lastMessageAt`, `lastMessageSenderUid`, `unreadCountByOwner`, `unreadCountByFinder`.
- Optional post-verification contact notes: `ownerSharedContact`, `finderSharedContact` (writable only when `match.recoveryStatus` is in ownership-confirmed states).

### `conversations/{conversationId}/messages/{messageId}`
- `id`, `conversationId`, `matchId`, `senderUid`, `senderRole` (`'owner' | 'finder'`), `kind` (`'chat' | 'ownership_question' | 'ownership_response' | 'system'`), `text` (1–1000 chars), `deliveryStatus` (`'sent' | 'delivered' | 'read'`), `readBy` (`string[]`), `createdAt`.
- Messages are append-only (only `deliveryStatus` and `readBy` can be updated for read receipts; deletes are denied).

### `conversations/{conversationId}/meetings/{meetingId}`
- `id`, `conversationId`, `matchId`, `proposedByUid`, `proposedByRole`, `location`, `scheduledDate`, `scheduledTime`, `notes`, `status` (`'proposed' | 'accepted' | 'declined' | 'rescheduled' | 'confirmed' | 'cancelled'`), `ownerAccepted`, `finderAccepted`, `createdAt`, `updatedAt`.
- Creation is blocked in `firestore.rules` until the parent match's ownership is confirmed.

### `recoveries/{recoveryId}` (keyed by `matchId`)
- `id`, `matchId`, `lostReportId`, `foundReportId`, `lostOwnerUid`, `foundOwnerUid`, `participants`.
- `status`: `'Pending Verification' | 'Ownership Verified' | 'Handover Arranged' | 'Successfully Recovered'`.
- `ownershipVerifiedAt`, `meetingLocation`, `meetingDateTime`, `finderHandoverConfirmed`, `finderHandoverConfirmedAt`, `ownerReceiptConfirmed`, `ownerReceiptConfirmedAt`, `createdAt`, `updatedAt`.
- Terminal lock: `firestore.rules` blocks any update once `status == 'Successfully Recovered'`.

### `notifications/{notificationId}`
- `id`, `recipientUid`, `senderUid`, `type` (`'match_found' | 'contact_requested' | 'contact_accepted' | 'contact_declined' | 'new_message' | 'ownership_question_received' | 'ownership_info_submitted' | 'ownership_confirmed' | 'more_info_requested' | 'ownership_rejected' | 'meeting_proposed' | 'meeting_accepted' | 'meeting_confirmed' | 'meeting_rescheduled' | 'handover_confirmed' | 'recovery_completed' | 'verification_updated' | 'recovery_updated'`), `title`, `message`, `relatedMatchId`, `read` (`boolean`), `createdAt`.
- Deterministic IDs (`ntf_*`) prevent duplicate alerts for the same event/recipient.
