import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from '../server';
import type { AuthenticatedRequest } from '../server/security';
import { sealPrivateRubric } from '../server/security';
import { encodeGeohash } from '../src/shared/geo';

function makeAuthStub() {
  return (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const uid = authHeader.slice('Bearer '.length).trim();
    (req as AuthenticatedRequest).user = {
      uid,
      email: `${uid}@e2e.test`,
      emailVerified: true,
    };
    next();
  };
}

async function withServer(run: (baseUrl: string) => Promise<void>) {
  const app = createApp({ authMiddleware: makeAuthStub() });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function postJson(baseUrl: string, path: string, body: unknown, uid: string) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${uid}`,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, json };
}

// ============================================================================
// TC-VER-001 .. TC-VER-007 & TC-REC-001 .. TC-REC-007 — Full End-to-End Lifecycle
// ============================================================================

test('TC-VER-001..007: Ownership verification actions, advisory AI guard, rejection, and escalation', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
  await withServer(async (baseUrl) => {
    const baseBody = {
      matchId: 'match_ver_1',
      lostOwnerUid: 'u_owner',
      foundOwnerUid: 'u_finder',
      itemTitle: 'Vintage Leather Satchel',
      currentStatus: 'Ownership Verification',
    };

    // TC-VER-001: Finder can request more information
    const moreInfo = await postJson(
      baseUrl,
      '/api/conversations/verify-action',
      { ...baseBody, action: 'request_more_info', note: 'Describe the inner zipper tag.' },
      'u_finder',
    );
    assert.equal(moreInfo.status, 200);
    assert.equal(moreInfo.json.recoveryStatus, 'Ownership Verification');
    assert.equal(moreInfo.json.notifications[0].type, 'more_info_requested');

    // TC-VER-002: AI chat-assist is strictly advisory (aiCannotApproveHandover: true)
    const sealedRubric = sealPrivateRubric({
      privateCharacteristics: 'Blue silk pocket with transit card inside',
      questions: ['What is inside the hidden pocket?'],
    });
    const assist = await postJson(
      baseUrl,
      '/api/agents/verify/chat-assist',
      {
        matchId: 'match_ver_1',
        foundOwnerUid: 'u_finder',
        itemName: 'Vintage Leather Satchel',
        sealedRubric,
        conversationMessages: [
          { senderRole: 'finder', text: 'What is inside the inner pocket?' },
          { senderRole: 'owner', text: 'There is a blue silk pocket holding my transit card.' },
        ],
      },
      'u_finder',
    );
    assert.equal(assist.status, 200);
    assert.equal(assist.json.aiCannotApproveHandover, true);

    // TC-VER-003: Owner cannot call AI chat-assist (Finder-only)
    const ownerAssist = await postJson(
      baseUrl,
      '/api/agents/verify/chat-assist',
      {
        matchId: 'match_ver_1',
        foundOwnerUid: 'u_finder',
        itemName: 'Vintage Leather Satchel',
        conversationMessages: [{ senderRole: 'owner', text: 'Hello' }],
      },
      'u_owner',
    );
    assert.equal(ownerAssist.status, 403);

    // TC-VER-004: Finder confirms ownership -> Match: Confirmed Match, Recovery: Ownership Verified
    const confirmed = await postJson(
      baseUrl,
      '/api/conversations/verify-action',
      { ...baseBody, action: 'ownership_confirmed' },
      'u_finder',
    );
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.json.matchStatus, 'Confirmed Match');
    assert.equal(confirmed.json.recoveryLifecycleStatus, 'Ownership Verified');
    assert.equal(confirmed.json.recoveryStatus, 'Ownership Confirmed');
    assert.equal(confirmed.json.verificationStatus, 'verified');

    // TC-VER-005: Finder can reject ownership -> Match Rejected
    const rejected = await postJson(
      baseUrl,
      '/api/conversations/verify-action',
      { ...baseBody, matchId: 'match_ver_2', action: 'ownership_not_verified' },
      'u_finder',
    );
    assert.equal(rejected.status, 200);
    assert.equal(rejected.json.matchStatus, 'Rejected');
    assert.equal(rejected.json.recoveryStatus, 'Match Rejected');
    assert.equal(rejected.json.verificationStatus, 'rejected');

    // TC-VER-006: Finder can escalate case for human review
    const escalated = await postJson(
      baseUrl,
      '/api/conversations/verify-action',
      { ...baseBody, matchId: 'match_ver_3', action: 'escalate_human_review' },
      'u_finder',
    );
    assert.equal(escalated.status, 200);
    assert.equal(escalated.json.escalatedForHumanReview, true);
    assert.equal(escalated.json.recoveryStatus, 'Ownership Verification');

    // TC-VER-007: Legacy /api/agents/verify/questions fails cleanly (502, zero secret leakage) when Gemini is unavailable
    // (Live Gemini verification is independently executed by [LIVE GEMINI] in tests/workflow.test.ts)
    const qRes = await postJson(
      baseUrl,
      '/api/agents/verify/questions',
      {
        matchId: 'match_ver_4',
        itemName: 'Satchel',
        category: 'Bags & Luggage',
        privateCharacteristics: 'Blue silk pocket with brass initials R.K.',
      },
      'u_finder',
    );
    assert.equal(qRes.status, 502);
    assert.equal(typeof qRes.json.error, 'string');
    assert.equal(JSON.stringify(qRes.json).includes('R.K.'), false);

    // Tampered rubric submitted to /api/agents/verify/evaluate is rejected without leaking secrets
    const badEval = await postJson(
      baseUrl,
      '/api/agents/verify/evaluate',
      {
        matchId: 'match_ver_4',
        sealedRubric: 'A'.repeat(48),
        submittedAnswers: ['Blue silk pocket'],
        participants: ['u_owner', 'u_finder'],
      },
      'u_owner',
    );
    assert.equal(badEval.status, 502);
    assert.equal(typeof badEval.json.error, 'string');
  });
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('TC-REC-001..007: End-to-End Lost+Found -> Match -> Contact -> Accept -> Verify -> Meeting -> Dual Handover -> Terminal Lock', async () => {
  await withServer(async (baseUrl) => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY; // Deterministic offline E2E run
    try {
      // Step 1: Orchestrate Lost vs Found reports with geohash coordinates
      const lostReport = {
        id: 'rep_lost_e2e',
        type: 'lost',
        reporterUid: 'u_owner',
        reporterName: 'Owner Name',
        itemName: 'Espresso Leather Folio Briefcase',
        description: 'Dark brown espresso leather folio briefcase with brushed brass buckle.',
        category: 'Bags & Luggage',
        location: 'Zurich Main Station Platform 4',
        locationName: 'Zurich Main Station Platform 4',
        locationType: 'transit',
        latitude: 47.378,
        longitude: 8.54,
        geohash: encodeGeohash(47.378, 8.54, 6),
        occurredAt: '2026-04-02T09:00:00.000Z',
        imageUrl: '',
        hasPrivateCharacteristics: true,
        status: 'open',
      };
      const foundReport = {
        id: 'rep_found_e2e',
        type: 'found',
        reporterUid: 'u_finder',
        reporterName: 'Finder Name',
        itemName: 'Dark Brown Leather Folio Briefcase',
        description: 'Espresso brown leather folio briefcase with brass clasp found on bench.',
        category: 'Bags & Luggage',
        location: 'Zurich Main Station Platform 4 Bench',
        locationName: 'Zurich Main Station Platform 4 Bench',
        locationType: 'transit',
        latitude: 47.378,
        longitude: 8.541,
        geohash: encodeGeohash(47.378, 8.541, 6),
        occurredAt: '2026-04-02T10:00:00.000Z',
        imageUrl: '',
        hasPrivateCharacteristics: true,
        status: 'open',
      };

      const orch = await postJson(
        baseUrl,
        '/api/agents/orchestrate',
        { report: lostReport, oppositeReports: [foundReport] },
        'u_owner',
      );
      assert.equal(orch.status, 200);
      assert.equal(orch.json.matches.length, 1);
      const matchId = orch.json.matches[0].matchId as string;
      assert.equal(matchId, 'match_rep_lost_e2e_rep_found_e2e');
      assert.equal(orch.json.notifications.length, 2);

      // Step 2: Owner requests contact -> ContactRequest: Pending, Conversation: Not Started
      const contact = await postJson(
        baseUrl,
        '/api/contact-requests',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentStatus: 'Potential Match',
        },
        'u_owner',
      );
      assert.equal(contact.status, 200);
      assert.equal(contact.json.matchStatus, 'Potential Match');
      assert.equal(contact.json.contactRequestStatus, 'Pending');
      assert.equal(contact.json.conversationStatus, 'Not Started');

      // Step 3: Finder accepts -> ContactRequest: Accepted, Conversation: Active (created ONLY now)
      const accept = await postJson(
        baseUrl,
        '/api/contact-requests/respond',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentRecoveryStatus: 'Contact Requested',
          currentContactRequestStatus: 'Pending',
          currentConversationStatus: 'Not Started',
          action: 'accept',
        },
        'u_finder',
      );
      assert.equal(accept.status, 200);
      assert.equal(accept.json.contactRequestStatus, 'Accepted');
      assert.equal(accept.json.conversationStatus, 'Active');
      assert.equal(accept.json.conversationCreated, true);

      // TC-REC-001: Meeting proposal blocked before Ownership Confirmed
      const earlyMeeting = await postJson(
        baseUrl,
        '/api/meetings/action',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentRecoveryStatus: 'Conversation Active',
          action: 'propose',
          location: 'Station Lost & Found Desk',
          scheduledDate: '2026-04-03',
          scheduledTime: '15:00',
        },
        'u_owner',
      );
      assert.equal(earlyMeeting.status, 400);

      // Step 4: Finder confirms ownership
      const verified = await postJson(
        baseUrl,
        '/api/conversations/verify-action',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentStatus: 'Conversation Active',
          action: 'ownership_confirmed',
        },
        'u_finder',
      );
      assert.equal(verified.status, 200);
      assert.equal(verified.json.recoveryLifecycleStatus, 'Ownership Verified');

      // TC-REC-002: Post-verification meeting propose -> accept -> confirm
      const propose = await postJson(
        baseUrl,
        '/api/meetings/action',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentRecoveryStatus: 'Ownership Confirmed',
          action: 'propose',
          location: 'Zurich Main Station Lost & Found Counter',
          scheduledDate: '2026-04-03',
          scheduledTime: '15:00',
        },
        'u_owner',
      );
      assert.equal(propose.status, 200);
      assert.equal(propose.json.conversationStatus, 'Active');
      assert.equal(propose.json.recoveryStatus, 'Meeting Proposed');

      // TC-REC-003: Meeting decline & reschedule cycle works cleanly
      const declineMtg = await postJson(
        baseUrl,
        '/api/meetings/action',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentRecoveryStatus: 'Meeting Proposed',
          action: 'decline',
          existingProposal: propose.json.proposal,
        },
        'u_finder',
      );
      assert.equal(declineMtg.status, 200);
      assert.equal(declineMtg.json.proposal.status, 'declined');

      const reschedule = await postJson(
        baseUrl,
        '/api/meetings/action',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentRecoveryStatus: 'Ownership Confirmed',
          action: 'reschedule',
          existingProposal: declineMtg.json.proposal,
          location: 'Zurich Main Station Main Hall Information Desk',
          scheduledDate: '2026-04-03',
          scheduledTime: '16:30',
        },
        'u_finder',
      );
      assert.equal(reschedule.status, 200);

      const acceptMtg = await postJson(
        baseUrl,
        '/api/meetings/action',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentRecoveryStatus: 'Meeting Proposed',
          action: 'accept',
          existingProposal: reschedule.json.proposal,
        },
        'u_owner',
      );
      assert.equal(acceptMtg.status, 200);
      assert.equal(acceptMtg.json.conversationStatus, 'Active');
      assert.equal(acceptMtg.json.recoveryStatus, 'Meeting Confirmed');

      const confirmMtg = await postJson(
        baseUrl,
        '/api/meetings/action',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentRecoveryStatus: 'Meeting Confirmed',
          action: 'confirm',
          existingProposal: acceptMtg.json.proposal,
        },
        'u_finder',
      );
      assert.equal(confirmMtg.status, 200);
      assert.equal(confirmMtg.json.recoveryStatus, 'Awaiting Handover');
      assert.equal(confirmMtg.json.recoveryLifecycleStatus, 'Handover Arranged');

      // TC-REC-004: Single-party Finder confirmation does NOT mark Successfully Recovered yet
      const finderConfirm = await postJson(
        baseUrl,
        '/api/recovery/confirm-handover',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          confirmationRole: 'finder',
          currentRecoveryStatus: 'Awaiting Handover',
          finderHandoverConfirmed: false,
          ownerReceiptConfirmed: false,
        },
        'u_finder',
      );
      assert.equal(finderConfirm.status, 200);
      assert.equal(finderConfirm.json.completed, false);
      assert.equal(finderConfirm.json.finderHandoverConfirmed, true);
      assert.equal(finderConfirm.json.ownerReceiptConfirmed, false);
      assert.equal(finderConfirm.json.recoveryStatus, 'Awaiting Handover');

      // TC-REC-005: Repeated confirmation from same party cannot bypass dual-confirmation gate
      const dupFinder = await postJson(
        baseUrl,
        '/api/recovery/confirm-handover',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          confirmationRole: 'finder',
          currentRecoveryStatus: 'Awaiting Handover',
          finderHandoverConfirmed: true,
          ownerReceiptConfirmed: false,
        },
        'u_finder',
      );
      assert.equal(dupFinder.status, 200);
      assert.equal(dupFinder.json.completed, false);
      assert.equal(dupFinder.json.ownerReceiptConfirmed, false);
      assert.equal(dupFinder.json.recoveryStatus, 'Awaiting Handover');

      // TC-REC-006: Second confirmation (Owner receipt) completes dual-confirmed recovery
      const ownerConfirm = await postJson(
        baseUrl,
        '/api/recovery/confirm-handover',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          confirmationRole: 'owner',
          currentRecoveryStatus: 'Awaiting Handover',
          finderHandoverConfirmed: true,
          ownerReceiptConfirmed: false,
        },
        'u_owner',
      );
      assert.equal(ownerConfirm.status, 200);
      assert.equal(ownerConfirm.json.completed, true);
      assert.equal(ownerConfirm.json.recoveryStatus, 'Successfully Recovered');
      assert.equal(ownerConfirm.json.recoveryLifecycleStatus, 'Successfully Recovered');
      assert.equal(ownerConfirm.json.notifications.length, 2);

      // TC-REC-007: Terminal lock prevents further mutations or messages after Successfully Recovered
      const postTerminalMsg = await postJson(
        baseUrl,
        '/api/conversations/message',
        {
          matchId,
          lostOwnerUid: 'u_owner',
          foundOwnerUid: 'u_finder',
          itemTitle: lostReport.itemName,
          currentStatus: 'Successfully Recovered',
          conversationStatus: 'Closed',
          kind: 'chat',
          text: 'Late message after recovery',
        },
        'u_owner',
      );
      assert.equal(postTerminalMsg.status, 400);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
