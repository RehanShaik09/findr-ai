import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from '../server';
import type { AuthenticatedRequest } from '../server/security';
import {
  ALLOWED_CONTACT_REQUEST_TRANSITIONS,
  ALLOWED_CONVERSATION_TRANSITIONS,
  ALLOWED_MATCH_TRANSITIONS,
  resolveContactRequestStatus,
  resolveConversationLifecycleStatus,
  resolveMatchLifecycleStatus,
  validateContactRequestResponse,
  validateContactRequestTransition,
  validateConversationTransition,
  validateMatchTransition,
} from '../src/shared/engine';
import type {
  ContactRequestStatus,
  ConversationLifecycleStatus,
  MatchLifecycleStatus,
  MeetingProposal,
} from '../src/shared/types';

/**
 * Comprehensive Two-Account Contact Request, Private Messaging, Safety, & Recovery Test Suite.
 *
 * Explicitly verifies the root-cause fix for:
 *   "Invalid match transition from 'Ownership Confirmed' to 'Contact Requested'."
 *
 * Covers all 13 required verification scenarios using separate authenticated accounts:
 *   - ACCOUNT_OWNER  (Lost Item Owner)
 *   - ACCOUNT_FINDER (Verified Finder)
 *   - ACCOUNT_INTRUDER (Unauthorized 3rd party)
 */

const ACCOUNT_OWNER = 'test_user_owner_01';
const ACCOUNT_FINDER = 'test_user_finder_02';
const ACCOUNT_INTRUDER = 'test_user_intruder_03';

function createMultiAccountAuthMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const uid = req.header('x-test-uid');
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const emailVerified = req.header('x-test-verified') !== 'false';
    (req as AuthenticatedRequest).user = {
      uid,
      email: `${uid}@private.example.test`,
      name: `Real Private Name ${uid}`,
      emailVerified,
    };
    next();
  };
}

async function withTestServer(run: (baseUrl: string) => Promise<void>) {
  const app = createApp({ authMiddleware: createMultiAccountAuthMiddleware() });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function postAs<T = Record<string, unknown>>(
  baseUrl: string,
  route: string,
  uid: string | null,
  body: unknown,
  verified = true,
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (uid) {
    headers['x-test-uid'] = uid;
    headers['x-test-verified'] = verified ? 'true' : 'false';
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

// ============================================================================
// 1. STATE MACHINE SEPARATION & REGRESSION TESTS (Pure Unit Tests)
// ============================================================================

test('Unit: Strictly separated Match, ContactRequest, and Conversation state machines reject invalid transitions', () => {
  // Match lifecycle: only Potential Match | Confirmed Match | Rejected | Closed
  assert.deepEqual(Object.keys(ALLOWED_MATCH_TRANSITIONS).sort(), [
    'Closed',
    'Confirmed Match',
    'Potential Match',
    'Rejected',
  ]);
  assert.equal(
    validateMatchTransition({
      currentMatchStatus: 'Potential Match',
      nextMatchStatus: 'Confirmed Match',
    }).allowed,
    true,
  );
  assert.equal(
    validateMatchTransition({
      currentMatchStatus: 'Confirmed Match',
      nextMatchStatus: 'Closed',
    }).allowed,
    true,
  );
  assert.equal(
    validateMatchTransition({
      currentMatchStatus: 'Rejected',
      nextMatchStatus: 'Confirmed Match',
    }).allowed,
    false,
  );
  assert.equal(
    validateMatchTransition({
      currentMatchStatus: 'Closed',
      nextMatchStatus: 'Potential Match',
    }).allowed,
    false,
  );

  // ContactRequest lifecycle: Not Requested | Pending | Accepted | Declined | Cancelled
  assert.deepEqual(Object.keys(ALLOWED_CONTACT_REQUEST_TRANSITIONS).sort(), [
    'Accepted',
    'Cancelled',
    'Declined',
    'Not Requested',
    'Pending',
  ]);

  // REGRESSION: Contact request MUST succeed when Match is in 'Confirmed Match' (legacy 'Ownership Confirmed')!
  const normalizedLegacy = resolveMatchLifecycleStatus({
    matchStatus: 'Ownership Confirmed',
    recoveryStatus: 'Ownership Confirmed',
    hasConversation: false,
  });
  assert.equal(normalizedLegacy, 'Confirmed Match');

  const resolvedContact = resolveContactRequestStatus({
    recoveryStatus: 'Ownership Confirmed',
    hasConversation: false,
  });
  assert.equal(resolvedContact, 'Not Requested');

  const reqFromConfirmed = validateContactRequestTransition({
    currentContactRequestStatus: resolvedContact,
    nextContactRequestStatus: 'Pending',
    matchStatus: normalizedLegacy,
    actorRole: 'owner',
    hasConversation: false,
  });
  assert.equal(reqFromConfirmed.allowed, true);

  // Duplicate contact request (Pending -> Pending or Accepted -> Pending) MUST flag duplicate=true
  const dupPending = validateContactRequestTransition({
    currentContactRequestStatus: 'Pending',
    nextContactRequestStatus: 'Pending',
    matchStatus: 'Potential Match',
    actorRole: 'owner',
    hasConversation: false,
  });
  assert.equal(dupPending.allowed, false);
  assert.equal(dupPending.duplicate, true);

  const dupAccepted = validateContactRequestTransition({
    currentContactRequestStatus: 'Accepted',
    nextContactRequestStatus: 'Pending',
    matchStatus: 'Confirmed Match',
    actorRole: 'owner',
    hasConversation: true,
  });
  assert.equal(dupAccepted.allowed, false);
  assert.equal(dupAccepted.duplicate, true);

  // Rejected or Closed matches cannot accept new contact requests
  for (const terminalMatch of ['Rejected', 'Closed'] as MatchLifecycleStatus[]) {
    const res = validateContactRequestTransition({
      currentContactRequestStatus: 'Not Requested',
      nextContactRequestStatus: 'Pending',
      matchStatus: terminalMatch,
      actorRole: 'owner',
      hasConversation: false,
    });
    assert.equal(res.allowed, false);
  }

  // Invalid contact request transitions (e.g. Declined -> Accepted, Cancelled -> Accepted)
  const invalidDeclinedToAccepted = validateContactRequestTransition({
    currentContactRequestStatus: 'Declined',
    nextContactRequestStatus: 'Accepted',
    matchStatus: 'Potential Match',
    actorRole: 'finder',
  });
  assert.equal(invalidDeclinedToAccepted.allowed, false);

  // Conversation lifecycle: Not Started | Active | Completed | Archived
  assert.deepEqual(Object.keys(ALLOWED_CONVERSATION_TRANSITIONS).sort(), [
    'Active',
    'Archived',
    'Completed',
    'Not Started',
  ]);
  assert.equal(
    validateConversationTransition({
      currentConversationStatus: 'Not Started',
      nextConversationStatus: 'Active',
      contactRequestStatus: 'Accepted',
    }).allowed,
    true,
  );
  assert.equal(
    validateConversationTransition({
      currentConversationStatus: 'Active',
      nextConversationStatus: 'Completed',
    }).allowed,
    true,
  );
  assert.equal(
    validateConversationTransition({
      currentConversationStatus: 'Active',
      nextConversationStatus: 'Archived',
    }).allowed,
    true,
  );
  assert.equal(
    validateConversationTransition({
      currentConversationStatus: 'Not Started',
      nextConversationStatus: 'Completed',
    }).allowed,
    false,
  );
  assert.equal(
    validateConversationTransition({
      currentConversationStatus: 'Completed',
      nextConversationStatus: 'Active',
    }).allowed,
    false,
  );
  assert.equal(
    validateConversationTransition({
      currentConversationStatus: 'Archived',
      nextConversationStatus: 'Active',
    }).allowed,
    false,
  );

  // Legacy conversation status normalization
  assert.equal(
    resolveConversationLifecycleStatus({ hasConversation: false }),
    'Not Started',
  );
  assert.equal(
    resolveConversationLifecycleStatus({ hasConversation: true, blockedByUid: ACCOUNT_FINDER }),
    'Archived',
  );
  assert.equal(
    resolveConversationLifecycleStatus({ hasConversation: true, conversationStatus: 'Closed' }),
    'Archived',
  );

  // Contact response role enforcement: Finder accepts/declines, Owner cancels
  assert.equal(
    validateContactRequestResponse({
      actorRole: 'owner',
      currentMatchStatus: 'Potential Match',
      currentContactRequestStatus: 'Pending',
      currentConversationStatus: 'Not Started',
      action: 'accept',
    }).allowed,
    false,
  );
  assert.equal(
    validateContactRequestResponse({
      actorRole: 'finder',
      currentMatchStatus: 'Potential Match',
      currentContactRequestStatus: 'Pending',
      currentConversationStatus: 'Not Started',
      action: 'cancel',
    }).allowed,
    false,
  );
  const ownerCancel = validateContactRequestResponse({
    actorRole: 'owner',
    currentMatchStatus: 'Potential Match',
    currentContactRequestStatus: 'Pending',
    currentConversationStatus: 'Not Started',
    action: 'cancel',
  });
  assert.equal(ownerCancel.allowed, true);
  assert.equal(ownerCancel.nextContactRequestStatus, 'Cancelled');
  assert.equal(ownerCancel.nextConversationStatus, 'Not Started');
});

// ============================================================================
// 2. REGRESSION TEST: Contact Finder on 'Ownership Confirmed' / 'Confirmed Match'
// ============================================================================

test('Regression: Contact Finder succeeds when Match is in legacy "Ownership Confirmed" without throwing Invalid match transition', async () => {
  await withTestServer(async (baseUrl) => {
    const matchId = 'match_regression_confirmed_01';
    const res = await postAs<{
      contactRequestId: string;
      matchStatus: MatchLifecycleStatus;
      contactRequestStatus: ContactRequestStatus;
      conversationStatus: ConversationLifecycleStatus;
      contactRequest: { id: string; status: string; requestedByUid: string };
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/contact-requests', ACCOUNT_OWNER, {
      matchId,
      lostReportId: 'rep_lost_reg_1',
      foundReportId: 'rep_found_reg_2',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle: 'Titanium Rangefinder Camera',
      currentStatus: 'Ownership Confirmed',
      currentMatchStatus: 'Ownership Confirmed',
      currentContactRequestStatus: 'Not Requested',
      hasConversation: false,
    });

    assert.equal(res.status, 200);
    assert.equal(res.data.contactRequestId, matchId);
    // Match status stays 'Confirmed Match' — never illegally transitioned to 'Contact Requested'
    assert.equal(res.data.matchStatus, 'Confirmed Match');
    // ContactRequest is independently 'Pending'
    assert.equal(res.data.contactRequestStatus, 'Pending');
    assert.equal(res.data.contactRequest.status, 'Pending');
    assert.equal(res.data.contactRequest.requestedByUid, ACCOUNT_OWNER);
    // Conversation is NOT created yet!
    assert.equal(res.data.conversationStatus, 'Not Started');
    // Finder receives contact_requested notification
    assert.equal(res.data.notifications.length, 1);
    assert.equal(res.data.notifications[0].recipientUid, ACCOUNT_FINDER);
    assert.equal(res.data.notifications[0].type, 'contact_requested');
  });
});

// ============================================================================
// 3. COMPLETE 13-SCENARIO TWO-ACCOUNT WORKFLOW TEST
// ============================================================================

test('Two-Account E2E: All 13 scenarios — Request, Duplicate 409, Notify, Accept/Decline/Cancel, Conversation Creation, Messaging, AuthZ, Privacy, Safety Block/Report, Meeting, Dual Handover', async () => {
  await withTestServer(async (baseUrl) => {
    const itemTitle = 'Matte Black 35mm Film Camera';
    const matchId = 'match_two_user_full_01';

    // Scenario 9 (AuthN): Unauthenticated calls rejected with 401 across all contact & safety endpoints
    for (const route of [
      '/api/contact-requests',
      '/api/contact-requests/respond',
      '/api/conversations/message',
      '/api/conversations/block',
      '/api/conversations/report',
    ]) {
      const unauth = await postAs(baseUrl, route, null, {});
      assert.equal(unauth.status, 401, `Expected 401 on ${route}`);
    }

    // Scenario 9 (Email verification): Unverified user rejected with 403
    const unverified = await postAs(
      baseUrl,
      '/api/contact-requests',
      ACCOUNT_OWNER,
      {
        matchId,
        lostOwnerUid: ACCOUNT_OWNER,
        foundOwnerUid: ACCOUNT_FINDER,
        itemTitle,
        currentStatus: 'Potential Match',
      },
      false,
    );
    assert.equal(unverified.status, 403);

    // Scenario 9 (AuthZ): Intruder & Finder cannot initiate Owner contact request -> 403
    const intruderReq = await postAs(baseUrl, '/api/contact-requests', ACCOUNT_INTRUDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Potential Match',
    });
    assert.equal(intruderReq.status, 403);

    const finderReq = await postAs(baseUrl, '/api/contact-requests', ACCOUNT_FINDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Potential Match',
    });
    assert.equal(finderReq.status, 403);

    // Scenarios 1, 2, 4: Owner clicks Contact Finder -> ContactRequest created (Pending), Conversation stays Not Started, Finder notified
    const createReq = await postAs<{
      contactRequestId: string;
      matchStatus: MatchLifecycleStatus;
      contactRequestStatus: ContactRequestStatus;
      conversationStatus: ConversationLifecycleStatus;
      notifications: Array<{ recipientUid: string; type: string; title: string; message: string }>;
    }>(baseUrl, '/api/contact-requests', ACCOUNT_OWNER, {
      matchId,
      lostReportId: 'rep_lost_01',
      foundReportId: 'rep_found_02',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Potential Match',
      currentMatchStatus: 'Potential Match',
      currentContactRequestStatus: 'Not Requested',
      initialMessage: 'I lost this camera near Platform 7 and can verify the hidden engraving.',
    });
    assert.equal(createReq.status, 200);
    assert.equal(createReq.data.matchStatus, 'Potential Match');
    assert.equal(createReq.data.contactRequestStatus, 'Pending');
    assert.equal(createReq.data.conversationStatus, 'Not Started');
    assert.equal(createReq.data.notifications[0].recipientUid, ACCOUNT_FINDER);
    assert.equal(createReq.data.notifications[0].type, 'contact_requested');

    // Scenario 3: Duplicate contact request rejected with HTTP 409 Conflict
    const dupReq = await postAs<{ error: string }>(baseUrl, '/api/contact-requests', ACCOUNT_OWNER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Contact Requested',
      currentMatchStatus: 'Potential Match',
      currentContactRequestStatus: 'Pending',
      hasConversation: false,
    });
    assert.equal(dupReq.status, 409);

    // Scenario 7 & 8 (Guard): Messaging MUST fail BEFORE Finder accepts the contact request!
    const preAcceptMsgOwner = await postAs(baseUrl, '/api/conversations/message', ACCOUNT_OWNER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Contact Requested',
      contactRequestStatus: 'Pending',
      conversationStatus: 'Not Started',
      kind: 'chat',
      text: 'Trying to chat before acceptance',
    });
    assert.equal(preAcceptMsgOwner.status, 400);

    const preAcceptMsgFinder = await postAs(baseUrl, '/api/conversations/message', ACCOUNT_FINDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Contact Requested',
      contactRequestStatus: 'Pending',
      conversationStatus: 'Not Started',
      kind: 'chat',
      text: 'Finder trying to chat before accepting',
    });
    assert.equal(preAcceptMsgFinder.status, 400);

    // Scenario 6a: Decline path (separate match) — Finder declines, NO conversation created
    const declineRes = await postAs<{
      contactRequestStatus: ContactRequestStatus;
      conversationStatus: ConversationLifecycleStatus;
      conversationCreated: boolean;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/contact-requests/respond', ACCOUNT_FINDER, {
      matchId: 'match_decline_path_01',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle: 'Other Camera',
      currentRecoveryStatus: 'Contact Requested',
      currentMatchStatus: 'Potential Match',
      currentContactRequestStatus: 'Pending',
      currentConversationStatus: 'Not Started',
      action: 'decline',
    });
    assert.equal(declineRes.status, 200);
    assert.equal(declineRes.data.contactRequestStatus, 'Declined');
    assert.equal(declineRes.data.conversationStatus, 'Not Started');
    assert.equal(declineRes.data.conversationCreated, false);
    assert.equal(declineRes.data.notifications[0].recipientUid, ACCOUNT_OWNER);
    assert.equal(declineRes.data.notifications[0].type, 'contact_declined');

    // Scenario 6b: Cancel path (separate match) — Owner cancels Pending request, NO conversation created
    const cancelRes = await postAs<{
      contactRequestStatus: ContactRequestStatus;
      conversationStatus: ConversationLifecycleStatus;
      conversationCreated: boolean;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/contact-requests/respond', ACCOUNT_OWNER, {
      matchId: 'match_cancel_path_01',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle: 'Cancelled Camera',
      currentRecoveryStatus: 'Contact Requested',
      currentMatchStatus: 'Potential Match',
      currentContactRequestStatus: 'Pending',
      currentConversationStatus: 'Not Started',
      action: 'cancel',
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.contactRequestStatus, 'Cancelled');
    assert.equal(cancelRes.data.conversationStatus, 'Not Started');
    assert.equal(cancelRes.data.conversationCreated, false);
    assert.equal(cancelRes.data.notifications[0].recipientUid, ACCOUNT_FINDER);
    assert.equal(cancelRes.data.notifications[0].type, 'contact_cancelled');

    // Scenario 5 (Role guard): Owner & Intruder CANNOT accept Pending request -> 403
    const ownerSelfAccept = await postAs(baseUrl, '/api/contact-requests/respond', ACCOUNT_OWNER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentRecoveryStatus: 'Contact Requested',
      currentContactRequestStatus: 'Pending',
      currentConversationStatus: 'Not Started',
      action: 'accept',
    });
    assert.equal(ownerSelfAccept.status, 403);

    const intruderAccept = await postAs(baseUrl, '/api/contact-requests/respond', ACCOUNT_INTRUDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentRecoveryStatus: 'Contact Requested',
      currentContactRequestStatus: 'Pending',
      currentConversationStatus: 'Not Started',
      action: 'accept',
    });
    assert.equal(intruderAccept.status, 403);

    // Scenarios 5 & 7: Finder accepts Pending request -> Conversation created ONLY NOW (Not Started -> Active)
    const acceptRes = await postAs<{
      contactRequestStatus: ContactRequestStatus;
      conversationStatus: ConversationLifecycleStatus;
      conversationCreated: boolean;
      matchStatus: MatchLifecycleStatus;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/contact-requests/respond', ACCOUNT_FINDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentRecoveryStatus: 'Contact Requested',
      currentMatchStatus: 'Potential Match',
      currentContactRequestStatus: 'Pending',
      currentConversationStatus: 'Not Started',
      action: 'accept',
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.data.contactRequestStatus, 'Accepted');
    assert.equal(acceptRes.data.conversationStatus, 'Active');
    assert.equal(acceptRes.data.conversationCreated, true);
    assert.equal(acceptRes.data.matchStatus, 'Potential Match');
    assert.equal(acceptRes.data.notifications[0].recipientUid, ACCOUNT_OWNER);
    assert.equal(acceptRes.data.notifications[0].type, 'contact_accepted');

    // Scenario 8 & 9: Real-time messaging between the two accounts (Intruder blocked with 403)
    const intruderChat = await postAs(baseUrl, '/api/conversations/message', ACCOUNT_INTRUDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Conversation Active',
      contactRequestStatus: 'Accepted',
      conversationStatus: 'Active',
      kind: 'chat',
      text: 'Unauthorized chat attempt',
    });
    assert.equal(intruderChat.status, 403);

    const finderMsg = await postAs<{
      message: { senderUid: string; senderRole: string; text: string };
      nextConversationStatus: ConversationLifecycleStatus;
      nextRecoveryStatus: string;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/message', ACCOUNT_FINDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Conversation Active',
      contactRequestStatus: 'Accepted',
      conversationStatus: 'Active',
      kind: 'ownership_question',
      text: 'What initials are engraved under the baseplate?',
    });
    assert.equal(finderMsg.status, 200);
    assert.equal(finderMsg.data.message.senderUid, ACCOUNT_FINDER);
    assert.equal(finderMsg.data.message.senderRole, 'finder');
    assert.equal(finderMsg.data.nextConversationStatus, 'Active');
    assert.equal(finderMsg.data.nextRecoveryStatus, 'Ownership Verification');

    const ownerMsg = await postAs<{
      message: { senderUid: string; senderRole: string; text: string };
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/message', ACCOUNT_OWNER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Ownership Verification',
      contactRequestStatus: 'Accepted',
      conversationStatus: 'Active',
      kind: 'ownership_response',
      text: 'Initials R.K. engraved under the baseplate with Ilford HP5 400 film inside.',
    });
    assert.equal(ownerMsg.status, 200);
    assert.equal(ownerMsg.data.message.senderUid, ACCOUNT_OWNER);
    assert.equal(ownerMsg.data.message.senderRole, 'owner');

    // Scenario 10: Identity privacy verified — zero email addresses or real names exposed in any response
    const allPayloads = JSON.stringify({ createReq, acceptRes, finderMsg, ownerMsg });
    assert.equal(allPayloads.includes('@private.example.test'), false);
    assert.equal(allPayloads.includes('Real Private Name'), false);

    // Safety Report & Block Participant (tested on separate active conversation so primary flow continues)
    const intruderSafety = await postAs(baseUrl, '/api/conversations/report', ACCOUNT_INTRUDER, {
      conversationId: 'match_safety_01',
      matchId: 'match_safety_01',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      reason: 'harassment',
      details: 'Intruder trying to file report',
    });
    assert.equal(intruderSafety.status, 403);

    const safetyReport = await postAs<{
      safetyReport: { id: string; reporterUid: string; reportedUid: string; reason: string };
    }>(baseUrl, '/api/conversations/report', ACCOUNT_FINDER, {
      conversationId: 'match_safety_01',
      matchId: 'match_safety_01',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      reason: 'scam_or_fraud',
      details: 'Claimed inconsistent details and requested off-platform transfer.',
    });
    assert.equal(safetyReport.status, 200);
    assert.equal(safetyReport.data.safetyReport.reporterUid, ACCOUNT_FINDER);
    assert.equal(safetyReport.data.safetyReport.reportedUid, ACCOUNT_OWNER);
    assert.equal(safetyReport.data.safetyReport.reason, 'scam_or_fraud');

    const blockRes = await postAs<{
      blockedByUid: string;
      conversationStatus: ConversationLifecycleStatus;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/block', ACCOUNT_FINDER, {
      conversationId: 'match_safety_01',
      matchId: 'match_safety_01',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle: 'Blocked Item',
      currentConversationStatus: 'Active',
    });
    assert.equal(blockRes.status, 200);
    assert.equal(blockRes.data.blockedByUid, ACCOUNT_FINDER);
    assert.equal(blockRes.data.conversationStatus, 'Archived');
    assert.equal(blockRes.data.notifications[0].type, 'conversation_blocked');

    // Sending message after block MUST be rejected (HTTP 403)
    const msgAfterBlock = await postAs(baseUrl, '/api/conversations/message', ACCOUNT_OWNER, {
      matchId: 'match_safety_01',
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle: 'Blocked Item',
      currentStatus: 'Conversation Active',
      contactRequestStatus: 'Accepted',
      conversationStatus: 'Archived',
      blockedByUid: ACCOUNT_FINDER,
      kind: 'chat',
      text: 'Trying to message after being blocked',
    });
    assert.equal(msgAfterBlock.status, 403);

    // Scenario 11: Meeting arrangement blocked before Ownership Confirmed, unlocked & mutually confirmed after
    const blockedEarlyMeeting = await postAs(baseUrl, '/api/meetings/action', ACCOUNT_OWNER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentRecoveryStatus: 'Ownership Verification',
      action: 'propose',
      location: 'Zurich Main Station Info Desk',
      scheduledDate: '2026-12-10',
      scheduledTime: '14:00',
    });
    assert.equal(blockedEarlyMeeting.status, 400);

    const ownershipConfirm = await postAs<{
      matchStatus: MatchLifecycleStatus;
      recoveryStatus: string;
    }>(baseUrl, '/api/conversations/verify-action', ACCOUNT_FINDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Ownership Verification',
      action: 'ownership_confirmed',
    });
    assert.equal(ownershipConfirm.status, 200);
    assert.equal(ownershipConfirm.data.matchStatus, 'Confirmed Match');
    assert.equal(ownershipConfirm.data.recoveryStatus, 'Ownership Confirmed');

    const propose = await postAs<{ proposal: MeetingProposal; recoveryStatus: string }>(
      baseUrl,
      '/api/meetings/action',
      ACCOUNT_FINDER,
      {
        matchId,
        lostOwnerUid: ACCOUNT_OWNER,
        foundOwnerUid: ACCOUNT_FINDER,
        itemTitle,
        currentRecoveryStatus: 'Ownership Confirmed',
        action: 'propose',
        location: 'Zurich Main Station, Information & Lost Property Counter',
        scheduledDate: '2026-12-10',
        scheduledTime: '15:00',
      },
    );
    assert.equal(propose.status, 200);
    assert.equal(propose.data.recoveryStatus, 'Meeting Proposed');

    const acceptMeeting = await postAs<{ proposal: MeetingProposal; recoveryStatus: string }>(
      baseUrl,
      '/api/meetings/action',
      ACCOUNT_OWNER,
      {
        matchId,
        lostOwnerUid: ACCOUNT_OWNER,
        foundOwnerUid: ACCOUNT_FINDER,
        itemTitle,
        currentRecoveryStatus: 'Meeting Proposed',
        action: 'accept',
        existingProposal: propose.data.proposal,
      },
    );
    assert.equal(acceptMeeting.status, 200);
    assert.equal(acceptMeeting.data.recoveryStatus, 'Meeting Confirmed');

    const confirmArrangement = await postAs<{ recoveryStatus: string }>(
      baseUrl,
      '/api/meetings/action',
      ACCOUNT_OWNER,
      {
        matchId,
        lostOwnerUid: ACCOUNT_OWNER,
        foundOwnerUid: ACCOUNT_FINDER,
        itemTitle,
        currentRecoveryStatus: 'Meeting Confirmed',
        action: 'confirm',
        existingProposal: acceptMeeting.data.proposal,
      },
    );
    assert.equal(confirmArrangement.status, 200);
    assert.equal(confirmArrangement.data.recoveryStatus, 'Awaiting Handover');

    // Scenario 12: Mutual recovery confirmation (Finder + Owner required -> Match: Closed, Conversation: Completed)
    const finderConfirm = await postAs<{
      completed: boolean;
      recoveryStatus: string;
      matchStatus: MatchLifecycleStatus;
      conversationStatus: ConversationLifecycleStatus;
    }>(baseUrl, '/api/recovery/confirm-handover', ACCOUNT_FINDER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      confirmationRole: 'finder',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: false,
      ownerReceiptConfirmed: false,
    });
    assert.equal(finderConfirm.status, 200);
    assert.equal(finderConfirm.data.completed, false);
    assert.equal(finderConfirm.data.matchStatus, 'Confirmed Match');
    assert.equal(finderConfirm.data.conversationStatus, 'Active');

    const ownerConfirm = await postAs<{
      completed: boolean;
      recoveryStatus: string;
      matchStatus: MatchLifecycleStatus;
      conversationStatus: ConversationLifecycleStatus;
    }>(baseUrl, '/api/recovery/confirm-handover', ACCOUNT_OWNER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      confirmationRole: 'owner',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: true,
      ownerReceiptConfirmed: false,
    });
    assert.equal(ownerConfirm.status, 200);
    assert.equal(ownerConfirm.data.completed, true);
    assert.equal(ownerConfirm.data.recoveryStatus, 'Successfully Recovered');
    assert.equal(ownerConfirm.data.matchStatus, 'Closed');
    assert.equal(ownerConfirm.data.conversationStatus, 'Completed');

    // Scenario 13: Invalid state transition after completion (Completed -> Active messaging rejected with 400)
    const msgAfterComplete = await postAs(baseUrl, '/api/conversations/message', ACCOUNT_OWNER, {
      matchId,
      lostOwnerUid: ACCOUNT_OWNER,
      foundOwnerUid: ACCOUNT_FINDER,
      itemTitle,
      currentStatus: 'Successfully Recovered',
      contactRequestStatus: 'Accepted',
      conversationStatus: 'Completed',
      kind: 'chat',
      text: 'Trying to message completed conversation',
    });
    assert.equal(msgAfterComplete.status, 400);
  });
});

// ============================================================================
// 4. FIRESTORE SECURITY RULES VERIFICATION FOR NEW COLLECTIONS & INVARIANTS
// ============================================================================

test('Security Rules: contactRequests, conversations (Finder-only on accept), blocking, and safetyReports rules verified', () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

  // Dedicated contactRequests collection with owner-only create & role-scoped transitions
  assert.ok(rules.includes('match /contactRequests/{requestId}'));
  assert.ok(rules.includes('isValidContactRequest'));
  assert.ok(rules.includes('request.auth.uid == incoming().lostOwnerUid'));
  assert.ok(rules.includes("incoming().status == 'Pending'"));
  assert.ok(rules.includes("incoming().status == 'Accepted'"));
  assert.ok(rules.includes("incoming().status == 'Declined'"));
  assert.ok(rules.includes("incoming().status == 'Cancelled'"));

  // Conversations created strictly by Finder accepting a Pending contactRequest
  assert.ok(rules.includes('match /conversations/{conversationId}'));
  assert.ok(rules.includes('request.auth.uid == incoming().foundOwnerUid'));
  assert.ok(rules.includes("incoming().conversationStatus == 'Active'"));
  assert.ok(rules.includes("get(/databases/$(database)/documents/contactRequests/$(conversationId)).data.status == 'Pending'"));

  // Blocked conversations lock new messages at Firestore rules level
  assert.ok(rules.includes('blockedByUid'));
  assert.ok(rules.includes("!('blockedByUid' in get(/databases/$(database)/documents/conversations/$(conversationId)).data)"));

  // Immutable safetyReports collection (no update, admin-only delete, reporter-scoped)
  assert.ok(rules.includes('match /safetyReports/{reportId}'));
  assert.ok(rules.includes('isValidSafetyReport'));
  assert.ok(rules.includes('allow update: if false;'));
});
