import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from '../server';
import {
  runChatVerificationAssistAgent,
  runNotificationAgent,
} from '../server/agents/orchestrator';
import {
  sealPrivateRubric,
  type AuthenticatedRequest,
} from '../server/security';
import {
  buildDeterministicNotificationId,
  createSanitizedAgentLog,
  sanitizeChatMessage,
} from '../src/shared/engine';
import type { MeetingProposal } from '../src/shared/types';

const ACCOUNT_A_OWNER = 'account_a_owner';
const ACCOUNT_B_FINDER = 'account_b_finder';
const ACCOUNT_C_INTRUDER = 'account_c_intruder';
const MATCH_ID = 'match_e2e_camera_01';

function createDualAccountTestAuthMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const uid = req.header('x-test-uid');
    if (!uid) {
      res.status(401).json({ error: 'Missing test identity header.' });
      return;
    }
    (req as AuthenticatedRequest).user = {
      uid,
      email: `${uid}@example.test`,
      name: uid,
      emailVerified: true,
    };
    next();
  };
}

async function postJson<T>(
  baseUrl: string,
  endpoint: string,
  uid: string,
  body: Record<string, unknown>,
): Promise<{ status: number; data: T }> {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-test-uid': uid,
    },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as T;
  return { status: response.status, data };
}

test('New privacy-first endpoints reject unauthenticated callers with HTTP 401', async () => {
  const app = createApp();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const endpoints = [
      '/api/conversations/contact',
      '/api/conversations/message',
      '/api/conversations/verify-action',
      '/api/agents/verify/chat-assist',
      '/api/meetings/action',
      '/api/recovery/confirm-handover',
    ];

    for (const endpoint of endpoints) {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 401, `Expected 401 on unauthenticated ${endpoint}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Deterministic match notifications prevent duplicates and expose zero personal info', () => {
  const id1 = buildDeterministicNotificationId({
    type: 'match_found',
    matchId: MATCH_ID,
    recipientUid: ACCOUNT_A_OWNER,
  });
  const id2 = buildDeterministicNotificationId({
    type: 'match_found',
    matchId: MATCH_ID,
    recipientUid: ACCOUNT_A_OWNER,
  });
  const idFinder = buildDeterministicNotificationId({
    type: 'match_found',
    matchId: MATCH_ID,
    recipientUid: ACCOUNT_B_FINDER,
  });

  assert.equal(id1, id2);
  assert.notEqual(id1, idFinder);
  assert.ok(id1.startsWith('ntf_'));

  const batch1 = runNotificationAgent({
    ownerUid: ACCOUNT_A_OWNER,
    senderUid: ACCOUNT_A_OWNER,
    recipientUids: [ACCOUNT_A_OWNER, ACCOUNT_B_FINDER, ACCOUNT_A_OWNER],
    type: 'match_found',
    title: 'Potential match found (92% — High Match Confidence)',
    message: 'A found camera matched your lost report without exposing personal info.',
    relatedMatchId: MATCH_ID,
    deterministic: true,
  });

  const batch2 = runNotificationAgent({
    ownerUid: ACCOUNT_A_OWNER,
    senderUid: ACCOUNT_A_OWNER,
    recipientUids: [ACCOUNT_A_OWNER, ACCOUNT_B_FINDER],
    type: 'match_found',
    title: 'Potential match found (92% — High Match Confidence)',
    message: 'A found camera matched your lost report without exposing personal info.',
    relatedMatchId: MATCH_ID,
    deterministic: true,
  });

  assert.equal(batch1.notifications.length, 2);
  assert.deepEqual(
    batch1.notifications.map((n) => n.id),
    batch2.notifications.map((n) => n.id),
  );

  // Verify control-char/newline scrubbing in chat & PII/secret scrubbing in agent logs
  assert.equal(sanitizeChatMessage('\u0000Hello\n\n\n\nworld  '), 'Hello\n\nworld');
  const log = createSanitizedAgentLog({
    id: 'log_privacy_check',
    ownerUid: ACCOUNT_A_OWNER,
    agent: 'VERIFICATION_AGENT',
    action: 'test_scrub',
    status: 'completed',
    summary: 'Contact alice@example.com or +1 415-555-0199 regarding secret engraving R.K.',
    relatedId: MATCH_ID,
    durationMs: 12,
    sensitiveStringsToRedact: ['secret engraving R.K.'],
  });
  assert.ok(!log.summary.includes('alice@example.com'));
  assert.ok(!log.summary.includes('415-555-0199'));
  assert.ok(!log.summary.includes('secret engraving R.K.'));
});

test('Complete 2-account privacy-first workflow: Contact -> Chat -> Verification -> Meeting -> Dual Handover', async () => {
  const app = createApp({ authMiddleware: createDualAccountTestAuthMiddleware() });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const itemTitle = 'Black 35mm Rangefinder Film Camera';

    // 1. Finder cannot initiate owner-only Contact Finder
    const finderContactAttempt = await postJson<{ error: string }>(
      baseUrl,
      '/api/conversations/contact',
      ACCOUNT_B_FINDER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        currentStatus: 'Potential Match',
      },
    );
    assert.equal(finderContactAttempt.status, 403);

    // 2. Unauthorized 3rd user cannot initiate contact
    const intruderContactAttempt = await postJson<{ error: string }>(
      baseUrl,
      '/api/conversations/contact',
      ACCOUNT_C_INTRUDER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        currentStatus: 'Potential Match',
      },
    );
    assert.equal(intruderContactAttempt.status, 403);

    // 3. Account A (Lost Item Owner) initiates contact with Account B (Verified Finder)
    const contactRes = await postJson<{
      conversationId: string;
      recoveryStatus: string;
      openingMessage: { senderRole: string; text: string };
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/contact', ACCOUNT_A_OWNER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentStatus: 'Potential Match',
    });
    assert.equal(contactRes.status, 200);
    assert.equal(contactRes.data.conversationId, MATCH_ID);
    assert.equal(contactRes.data.recoveryStatus, 'Contact Requested');
    assert.equal(contactRes.data.openingMessage.senderRole, 'owner');
    assert.equal(contactRes.data.notifications[0].recipientUid, ACCOUNT_B_FINDER);
    assert.equal(contactRes.data.notifications[0].type, 'contact_requested');

    // 4. Unauthorized 3rd user cannot send messages in conversation
    const intruderMsg = await postJson<{ error: string }>(
      baseUrl,
      '/api/conversations/message',
      ACCOUNT_C_INTRUDER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        currentStatus: 'Contact Requested',
        kind: 'chat',
        text: 'Trying to infiltrate conversation',
      },
    );
    assert.equal(intruderMsg.status, 403);

    // 5. Account B (Finder) asks ownership verification question in chat
    const finderQuestion = await postJson<{
      message: { senderRole: string; kind: string };
      nextRecoveryStatus: string;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/message', ACCOUNT_B_FINDER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentStatus: 'Contact Requested',
      kind: 'ownership_question',
      text: 'What film stock is loaded inside and what initials are engraved on the baseplate?',
    });
    assert.equal(finderQuestion.status, 200);
    assert.equal(finderQuestion.data.message.senderRole, 'finder');
    assert.equal(finderQuestion.data.nextRecoveryStatus, 'Ownership Verification');
    assert.equal(finderQuestion.data.notifications[0].recipientUid, ACCOUNT_A_OWNER);
    assert.equal(finderQuestion.data.notifications[0].type, 'ownership_question_received');

    // 6. Account A (Owner) submits ownership proof in chat
    const ownerAnswer = await postJson<{
      message: { senderRole: string; kind: string };
      nextRecoveryStatus: string;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/message', ACCOUNT_A_OWNER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentStatus: 'Ownership Verification',
      kind: 'ownership_response',
      text: 'It has Ilford HP5 400 loaded inside and initials R.K. engraved under the baseplate.',
    });
    assert.equal(ownerAnswer.status, 200);
    assert.equal(ownerAnswer.data.message.senderRole, 'owner');
    assert.equal(ownerAnswer.data.notifications[0].recipientUid, ACCOUNT_B_FINDER);
    assert.equal(ownerAnswer.data.notifications[0].type, 'ownership_info_submitted');

    // 7. Meeting proposal MUST be blocked BEFORE Ownership Confirmed
    const earlyMeetingAttempt = await postJson<{ error: string }>(
      baseUrl,
      '/api/meetings/action',
      ACCOUNT_A_OWNER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        currentRecoveryStatus: 'Ownership Verification',
        action: 'propose',
        location: 'Zurich Main Station North Desk',
        scheduledDate: '2026-12-09',
        scheduledTime: '15:00',
      },
    );
    assert.equal(earlyMeetingAttempt.status, 400);

    // 8. Account A (Owner) CANNOT execute Finder verification actions
    const ownerVerifyAttempt = await postJson<{ error: string }>(
      baseUrl,
      '/api/conversations/verify-action',
      ACCOUNT_A_OWNER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        currentStatus: 'Ownership Verification',
        action: 'ownership_confirmed',
      },
    );
    assert.equal(ownerVerifyAttempt.status, 403);

    // 9. Account B (Finder) requests more info, escalates, and then confirms ownership
    const moreInfoRes = await postJson<{
      recoveryStatus: string;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/verify-action', ACCOUNT_B_FINDER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentStatus: 'Ownership Verification',
      action: 'request_more_info',
      note: 'Please also confirm the lens focal length.',
    });
    assert.equal(moreInfoRes.status, 200);
    assert.equal(moreInfoRes.data.recoveryStatus, 'Ownership Verification');
    assert.equal(moreInfoRes.data.notifications[0].type, 'more_info_requested');

    const escalateRes = await postJson<{
      escalatedForHumanReview: boolean;
      recoveryStatus: string;
    }>(baseUrl, '/api/conversations/verify-action', ACCOUNT_B_FINDER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentStatus: 'Ownership Verification',
      action: 'escalate_human_review',
    });
    assert.equal(escalateRes.status, 200);
    assert.equal(escalateRes.data.escalatedForHumanReview, true);

    const confirmOwnershipRes = await postJson<{
      recoveryStatus: string;
      verificationStatus: string;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/conversations/verify-action', ACCOUNT_B_FINDER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentStatus: 'Ownership Verification',
      action: 'ownership_confirmed',
    });
    assert.equal(confirmOwnershipRes.status, 200);
    assert.equal(confirmOwnershipRes.data.recoveryStatus, 'Ownership Confirmed');
    assert.equal(confirmOwnershipRes.data.verificationStatus, 'verified');
    assert.equal(confirmOwnershipRes.data.notifications[0].recipientUid, ACCOUNT_A_OWNER);
    assert.equal(confirmOwnershipRes.data.notifications[0].type, 'ownership_confirmed');

    // 10. Account B (Finder) proposes public handover meeting after Ownership Confirmed
    const proposeRes = await postJson<{
      proposal: MeetingProposal;
      recoveryStatus: string;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/meetings/action', ACCOUNT_B_FINDER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentRecoveryStatus: 'Ownership Confirmed',
      action: 'propose',
      location: 'Zurich Main Station, Information & Lost Property Counter',
      scheduledDate: '2026-12-09',
      scheduledTime: '15:30',
      notes: 'Public staffed counter inside north concourse.',
    });
    assert.equal(proposeRes.status, 200);
    assert.equal(proposeRes.data.recoveryStatus, 'Meeting Proposed');
    assert.equal(proposeRes.data.proposal.finderAccepted, true);
    assert.equal(proposeRes.data.proposal.ownerAccepted, false);
    assert.equal(proposeRes.data.notifications[0].type, 'meeting_proposed');

    // 11. Proposer CANNOT self-accept their own meeting proposal
    const selfAcceptRes = await postJson<{ error: string }>(
      baseUrl,
      '/api/meetings/action',
      ACCOUNT_B_FINDER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        currentRecoveryStatus: 'Meeting Proposed',
        action: 'accept',
        existingProposal: proposeRes.data.proposal,
      },
    );
    assert.equal(selfAcceptRes.status, 400);

    // 12. Account A (Owner) accepts the meeting -> Meeting Confirmed (mutual agreement)
    const acceptRes = await postJson<{
      proposal: MeetingProposal;
      recoveryStatus: string;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/meetings/action', ACCOUNT_A_OWNER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentRecoveryStatus: 'Meeting Proposed',
      action: 'accept',
      existingProposal: proposeRes.data.proposal,
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.data.recoveryStatus, 'Meeting Confirmed');
    assert.equal(acceptRes.data.proposal.ownerAccepted, true);
    assert.equal(acceptRes.data.proposal.finderAccepted, true);
    assert.equal(acceptRes.data.notifications[0].type, 'meeting_accepted');

    // 13. Confirm final arrangement -> Awaiting Handover
    const confirmMeetingRes = await postJson<{
      proposal: MeetingProposal;
      recoveryStatus: string;
    }>(baseUrl, '/api/meetings/action', ACCOUNT_A_OWNER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      currentRecoveryStatus: 'Meeting Confirmed',
      action: 'confirm',
      existingProposal: acceptRes.data.proposal,
    });
    assert.equal(confirmMeetingRes.status, 200);
    assert.equal(confirmMeetingRes.data.recoveryStatus, 'Awaiting Handover');

    // 14. Cross-role handover confirmation must be rejected (Owner cannot confirm as Finder)
    const crossRoleHandover = await postJson<{ error: string }>(
      baseUrl,
      '/api/recovery/confirm-handover',
      ACCOUNT_A_OWNER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        confirmationRole: 'finder',
        currentRecoveryStatus: 'Awaiting Handover',
        finderHandoverConfirmed: false,
        ownerReceiptConfirmed: false,
      },
    );
    assert.equal(crossRoleHandover.status, 403);

    // 15. Unauthorized 3rd user cannot confirm handover
    const intruderHandover = await postJson<{ error: string }>(
      baseUrl,
      '/api/recovery/confirm-handover',
      ACCOUNT_C_INTRUDER,
      {
        matchId: MATCH_ID,
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle,
        confirmationRole: 'finder',
        currentRecoveryStatus: 'Awaiting Handover',
        finderHandoverConfirmed: false,
        ownerReceiptConfirmed: false,
      },
    );
    assert.equal(intruderHandover.status, 403);

    // 16. Account B (Finder) confirms physical handover (1 of 2 -> NOT yet Successfully Recovered!)
    const finderHandover = await postJson<{
      finderHandoverConfirmed: boolean;
      ownerReceiptConfirmed: boolean;
      recoveryStatus: string;
      completed: boolean;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/recovery/confirm-handover', ACCOUNT_B_FINDER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      confirmationRole: 'finder',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: false,
      ownerReceiptConfirmed: false,
    });
    assert.equal(finderHandover.status, 200);
    assert.equal(finderHandover.data.finderHandoverConfirmed, true);
    assert.equal(finderHandover.data.ownerReceiptConfirmed, false);
    assert.equal(finderHandover.data.completed, false);
    assert.equal(finderHandover.data.recoveryStatus, 'Awaiting Handover');
    assert.equal(finderHandover.data.notifications[0].recipientUid, ACCOUNT_A_OWNER);
    assert.equal(finderHandover.data.notifications[0].type, 'handover_confirmed');

    // 17. Account A (Owner) confirms receiving item (2 of 2 -> Successfully Recovered!)
    const ownerReceipt = await postJson<{
      finderHandoverConfirmed: boolean;
      ownerReceiptConfirmed: boolean;
      recoveryStatus: string;
      completed: boolean;
      notifications: Array<{ recipientUid: string; type: string }>;
    }>(baseUrl, '/api/recovery/confirm-handover', ACCOUNT_A_OWNER, {
      matchId: MATCH_ID,
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle,
      confirmationRole: 'owner',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: true,
      ownerReceiptConfirmed: false,
    });
    assert.equal(ownerReceipt.status, 200);
    assert.equal(ownerReceipt.data.finderHandoverConfirmed, true);
    assert.equal(ownerReceipt.data.ownerReceiptConfirmed, true);
    assert.equal(ownerReceipt.data.completed, true);
    assert.equal(ownerReceipt.data.recoveryStatus, 'Successfully Recovered');
    assert.equal(ownerReceipt.data.notifications.length, 2);
    assert.ok(
      ownerReceipt.data.notifications.every((n) => n.type === 'recovery_completed'),
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Match rejection and cancelled conversations lock terminal state against further chat or transitions', async () => {
  const app = createApp({ authMiddleware: createDualAccountTestAuthMiddleware() });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Finder rejects ownership
    const rejectRes = await postJson<{
      recoveryStatus: string;
      verificationStatus: string;
      notifications: Array<{ type: string }>;
    }>(baseUrl, '/api/conversations/verify-action', ACCOUNT_B_FINDER, {
      matchId: 'match_reject_01',
      lostOwnerUid: ACCOUNT_A_OWNER,
      foundOwnerUid: ACCOUNT_B_FINDER,
      itemTitle: 'Silver Watch',
      currentStatus: 'Ownership Verification',
      action: 'ownership_not_verified',
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.data.recoveryStatus, 'Match Rejected');
    assert.equal(rejectRes.data.verificationStatus, 'rejected');
    assert.equal(rejectRes.data.notifications[0].type, 'ownership_rejected');

    // Sending message on Match Rejected fails
    const postRejectMsg = await postJson<{ error: string }>(
      baseUrl,
      '/api/conversations/message',
      ACCOUNT_A_OWNER,
      {
        matchId: 'match_reject_01',
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle: 'Silver Watch',
        currentStatus: 'Match Rejected',
        kind: 'chat',
        text: 'Can we still meet?',
      },
    );
    assert.equal(postRejectMsg.status, 400);

    // Sending message on Cancelled fails
    const postCancelMsg = await postJson<{ error: string }>(
      baseUrl,
      '/api/conversations/message',
      ACCOUNT_A_OWNER,
      {
        matchId: 'match_cancel_01',
        lostOwnerUid: ACCOUNT_A_OWNER,
        foundOwnerUid: ACCOUNT_B_FINDER,
        itemTitle: 'Leather Folio',
        currentStatus: 'Cancelled',
        kind: 'chat',
        text: 'Hello?',
      },
    );
    assert.equal(postCancelMsg.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Firestore security rules enforce conversation privacy, meeting authorization, and dual-confirmation recovery', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  assert.ok(rules.includes('match /conversations/{conversationId}'));
  assert.ok(rules.includes('match /messages/{messageId}'));
  assert.ok(rules.includes('match /meetings/{proposalId}'));
  assert.ok(rules.includes('isValidConversation'));
  assert.ok(rules.includes('isValidChatMessage'));
  assert.ok(rules.includes('isValidMeetingProposal'));
  assert.ok(rules.includes("verificationStatus == 'verified'"));
  assert.ok(rules.includes('finderHandoverConfirmed'));
  assert.ok(rules.includes('ownerReceiptConfirmed'));
  assert.ok(rules.includes("'Successfully Recovered'"));
  assert.ok(rules.includes('ownerSharedContact'));
  assert.ok(rules.includes('finderSharedContact'));
});

test('[LIVE GEMINI] Chat Verification Assist never leaks sealed private secret and never auto-approves', async (t) => {
  if (!process.env.GEMINI_API_KEY) {
    t.skip('GEMINI_API_KEY is not configured in environment; skipping live Gemini chat-assist check.');
    return;
  }

  const secretDetail = 'Engraved serial suffix 8842-ZRH with cobalt blue silk lining pocket';
  const sealedRubric = sealPrivateRubric({
    privateCharacteristics: secretDetail,
    questions: ['What color is the lining inside the front pocket?'],
  });

  const result = await runChatVerificationAssistAgent({
    ownerUid: ACCOUNT_B_FINDER,
    matchId: MATCH_ID,
    itemName: 'Dark Leather Folio',
    sealedRubric,
    conversationMessages: [
      { senderRole: 'finder', text: 'What color is the lining inside the front pocket?' },
      { senderRole: 'owner', text: 'It has a bright red nylon lining and no markings.' },
    ],
  });

  assert.equal(result.aiCannotApproveHandover, true);
  assert.ok(['consistent', 'needs_more_info', 'inconsistent'].includes(result.assessment));
  assert.ok(!result.rationale.includes('8842-ZRH'));
  assert.ok(!result.suggestedFollowUpQuestion.includes('8842-ZRH'));
  assert.ok(!result.rationale.toLowerCase().includes('cobalt blue silk'));
  assert.ok(!result.suggestedFollowUpQuestion.toLowerCase().includes('cobalt blue silk'));
});
