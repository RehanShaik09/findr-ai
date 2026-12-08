import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from '../server';
import type { AuthenticatedRequest } from '../server/security';
import { validateCloudinaryImageUrl } from '../server/cloudinary';

function makeHeaderAuthMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token || token === 'invalid') {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }
    const emailVerified = token !== 'unverified_user';
    (req as AuthenticatedRequest).user = {
      uid: token,
      email: `${token}@example.test`,
      emailVerified,
    };
    next();
  };
}

// Valid 1x1 PNG binary buffer (passes magic-byte check)
const VALID_PNG_BUFFER = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex',
);
const VALID_JPEG_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const VALID_WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

async function withTestServer(
  run: (baseUrl: string) => Promise<void>,
  opts: { failUpload?: boolean; unconfiguredUpload?: boolean } = {},
) {
  const app = createApp({
    authMiddleware: makeHeaderAuthMiddleware(),
    cloudinaryUploader: async ({ uid, reportId }) => {
      if (opts.unconfiguredUpload) {
        throw new Error('Cloudinary storage is not configured on the server.');
      }
      if (opts.failUpload) {
        throw new Error('Upstream Cloudinary upload failed.');
      }
      const suffix = Math.random().toString(36).slice(2, 8);
      const pid = `findr-ai/${uid}/${reportId || 'general'}/${suffix}`;
      return {
        secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${pid}.png`,
        public_id: pid,
        format: 'png',
        width: 800,
        height: 600,
      };
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function postJson(baseUrl: string, path: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, json };
}

// ============================================================================
// TC-AUTH-001 .. TC-AUTH-007 — Authentication & Authorization Enforcement
// ============================================================================

test('TC-AUTH-001..007: health public, token/email verification, and role-based endpoint enforcement', async () => {
  await withTestServer(async (baseUrl) => {
    // TC-AUTH-001: Public health endpoint
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const hJson = (await health.json()) as { status: string; service: string };
    assert.equal(hJson.status, 'ok');
    assert.equal(hJson.service, 'findr-ai');

    // TC-AUTH-002: Missing Authorization header -> 401
    const noAuth = await postJson(baseUrl, '/api/conversations/contact', {});
    assert.equal(noAuth.status, 401);

    // TC-AUTH-003: Invalid/malformed Bearer token -> 401
    const badAuth = await postJson(baseUrl, '/api/conversations/contact', {}, 'invalid');
    assert.equal(badAuth.status, 401);

    // TC-AUTH-004: Unverified email rejected -> 403
    const unverified = await postJson(
      baseUrl,
      '/api/conversations/contact',
      {
        matchId: 'match_auth_1',
        lostOwnerUid: 'unverified_user',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Blue Wallet',
        currentStatus: 'Potential Match',
      },
      'unverified_user',
    );
    assert.equal(unverified.status, 403);

    // TC-AUTH-005: Finder blocked from owner-only contact initiation -> 403
    const wrongRoleContact = await postJson(
      baseUrl,
      '/api/conversations/contact',
      {
        matchId: 'match_auth_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Blue Wallet',
        currentStatus: 'Potential Match',
      },
      'user_finder',
    );
    assert.equal(wrongRoleContact.status, 403);

    // TC-AUTH-006: Owner blocked from finder-only accept/decline -> 403
    const wrongRoleRespond = await postJson(
      baseUrl,
      '/api/conversations/respond',
      {
        matchId: 'match_auth_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Blue Wallet',
        currentRecoveryStatus: 'Contact Requested',
        currentConversationStatus: 'Pending',
        action: 'accept',
      },
      'user_owner',
    );
    assert.equal(wrongRoleRespond.status, 403);

    // TC-AUTH-007: Non-participant blocked from sending chat messages -> 403
    const intruder = await postJson(
      baseUrl,
      '/api/conversations/message',
      {
        matchId: 'match_auth_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Blue Wallet',
        currentStatus: 'Conversation Active',
        conversationStatus: 'Active',
        kind: 'chat',
        text: 'Intruder attempt',
      },
      'user_intruder',
    );
    assert.equal(intruder.status, 403);
  });
});

// ============================================================================
// TC-IMG-001 .. TC-IMG-007 — Authenticated Cloudinary Image Upload Validation
// ============================================================================

test('TC-IMG-001..006: accepts JPEG/PNG/WebP up to 4 images, rejects >4, >5MB, and spoofed files', async () => {
  await withTestServer(async (baseUrl) => {
    // TC-IMG-001: Valid PNG + JPEG + WebP upload
    const formOk = new FormData();
    formOk.append('reportId', 'rep_lost_img1');
    formOk.append('images', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'photo1.png');
    formOk.append('images', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'photo2.jpg');
    formOk.append('images', new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }), 'photo3.webp');
    const resOk = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { Authorization: 'Bearer user_owner' },
      body: formOk,
    });
    assert.equal(resOk.status, 201);
    const okJson = (await resOk.json()) as { count: number; images: Array<{ secure_url: string; public_id: string }> };
    assert.equal(okJson.count, 3);
    assert.ok(okJson.images[0].public_id.startsWith('findr-ai/'));

    // TC-IMG-002: Exactly 4 images accepted
    const form4 = new FormData();
    for (let i = 0; i < 4; i++) {
      form4.append('images', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), `p${i}.png`);
    }
    const res4 = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { Authorization: 'Bearer user_owner' },
      body: form4,
    });
    assert.equal(res4.status, 201);

    // TC-IMG-003: 5 images rejected with 400
    const form5 = new FormData();
    for (let i = 0; i < 5; i++) {
      form5.append('images', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), `p${i}.png`);
    }
    const res5 = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { Authorization: 'Bearer user_owner' },
      body: form5,
    });
    assert.equal(res5.status, 400);

    // TC-IMG-004: >5 MB image rejected with 400
    const bigBuf = Buffer.alloc(5 * 1024 * 1024 + 512, 0);
    VALID_PNG_BUFFER.copy(bigBuf, 0);
    const formBig = new FormData();
    formBig.append('images', new Blob([bigBuf], { type: 'image/png' }), 'huge.png');
    const resBig = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { Authorization: 'Bearer user_owner' },
      body: formBig,
    });
    assert.equal(resBig.status, 400);

    // TC-IMG-005: Spoofed HTML/script disguised as .png rejected with 400
    const formSpoof = new FormData();
    formSpoof.append(
      'images',
      new Blob([Buffer.from('<svg onload=alert(1)></svg>')], { type: 'image/png' }),
      'fake.png',
    );
    const resSpoof = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { Authorization: 'Bearer user_owner' },
      body: formSpoof,
    });
    assert.equal(resSpoof.status, 400);

    // TC-IMG-006: Cloudinary URL validator rejects non-HTTPS or non-Cloudinary origins
    assert.equal(
      validateCloudinaryImageUrl('https://res.cloudinary.com/demo/image/upload/v1/findr-ai/a.png').valid,
      true,
    );
    assert.equal(validateCloudinaryImageUrl('http://evil.example.com/a.png').valid, false);
    assert.equal(validateCloudinaryImageUrl('https://evil.example.com/a.png').valid, false);
  });
});

test('TC-IMG-007: returns 503 when Cloudinary credentials are not configured', async () => {
  await withTestServer(
    async (baseUrl) => {
      const form = new FormData();
      form.append('images', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'ok.png');
      const res = await fetch(`${baseUrl}/api/uploads/images`, {
        method: 'POST',
        headers: { Authorization: 'Bearer user_owner' },
        body: form,
      });
      assert.equal(res.status, 503);
    },
    { unconfiguredUpload: true },
  );
});

// ============================================================================
// TC-MSG-001 .. TC-MSG-011 — Separated Lifecycles & Private Messaging Workflow
// ============================================================================

test('TC-MSG-001..011: Contact request from Verification Pending, Pending->Accept/Decline, messaging guards', async () => {
  await withTestServer(async (baseUrl) => {
    // TC-MSG-001: Contact request succeeds from legacy "Verification Pending" without mutating MatchStatus
    const contactFromLegacy = await postJson(
      baseUrl,
      '/api/conversations/contact',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentStatus: 'Verification Pending',
      },
      'user_owner',
    );
    assert.equal(contactFromLegacy.status, 200);
    assert.equal(contactFromLegacy.json.matchStatus, 'Potential Match');
    assert.equal(contactFromLegacy.json.contactRequestStatus, 'Pending');
    assert.equal(contactFromLegacy.json.conversationStatus, 'Not Started');
    assert.equal(contactFromLegacy.json.recoveryLifecycleStatus, 'Pending Verification');

    // TC-MSG-002: Duplicate contact request rejected with HTTP 409 Conflict
    const dupContact = await postJson(
      baseUrl,
      '/api/conversations/contact',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentStatus: 'Contact Requested',
        currentMatchStatus: 'Potential Match',
        currentContactRequestStatus: 'Pending',
        hasConversation: false,
      },
      'user_owner',
    );
    assert.equal(dupContact.status, 409);

    // TC-MSG-003: Messaging is blocked while ContactRequest is Pending / Conversation is Not Started
    const ownerWhilePending = await postJson(
      baseUrl,
      '/api/conversations/message',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentStatus: 'Contact Requested',
        contactRequestStatus: 'Pending',
        conversationStatus: 'Not Started',
        kind: 'chat',
        text: 'Are you there?',
      },
      'user_owner',
    );
    assert.equal(ownerWhilePending.status, 400);

    // TC-MSG-004: Finder accepts Pending contact request -> Conversation created as Active
    const accepted = await postJson(
      baseUrl,
      '/api/conversations/respond',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentRecoveryStatus: 'Contact Requested',
        currentMatchStatus: 'Potential Match',
        currentContactRequestStatus: 'Pending',
        currentConversationStatus: 'Not Started',
        action: 'accept',
      },
      'user_finder',
    );
    assert.equal(accepted.status, 200);
    assert.equal(accepted.json.contactRequestStatus, 'Accepted');
    assert.equal(accepted.json.conversationStatus, 'Active');
    assert.equal(accepted.json.conversationCreated, true);
    assert.equal(accepted.json.matchStatus, 'Potential Match');
    assert.equal(accepted.json.notifications[0].type, 'contact_accepted');

    // TC-MSG-005: Finder can decline a Pending contact request -> Declined & Conversation stays Not Started
    const declined = await postJson(
      baseUrl,
      '/api/conversations/respond',
      {
        matchId: 'match_msg_decline',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Other Watch',
        currentRecoveryStatus: 'Contact Requested',
        currentMatchStatus: 'Potential Match',
        currentContactRequestStatus: 'Pending',
        currentConversationStatus: 'Not Started',
        action: 'decline',
      },
      'user_finder',
    );
    assert.equal(declined.status, 200);
    assert.equal(declined.json.contactRequestStatus, 'Declined');
    assert.equal(declined.json.conversationStatus, 'Not Started');
    assert.equal(declined.json.conversationCreated, false);
    assert.equal(declined.json.matchStatus, 'Rejected');
    assert.equal(declined.json.notifications[0].type, 'contact_declined');

    // TC-MSG-006: Finder sends ownership question in Active conversation
    const finderQ = await postJson(
      baseUrl,
      '/api/conversations/message',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentStatus: 'Conversation Active',
        conversationStatus: 'Active',
        kind: 'ownership_question',
        text: 'What initials are engraved on the inner caseback?',
      },
      'user_finder',
    );
    assert.equal(finderQ.status, 200);
    assert.equal(finderQ.json.message.senderRole, 'finder');
    assert.equal(finderQ.json.nextRecoveryStatus, 'Ownership Verification');
    assert.equal(finderQ.json.notifications[0].type, 'ownership_question_received');

    // TC-MSG-007: Owner replies with ownership detail
    const ownerReply = await postJson(
      baseUrl,
      '/api/conversations/message',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentStatus: 'Ownership Verification',
        conversationStatus: 'Active',
        kind: 'ownership_response',
        text: 'The engraving says R.K. 2023 inside the back plate.',
      },
      'user_owner',
    );
    assert.equal(ownerReply.status, 200);
    assert.equal(ownerReply.json.message.senderRole, 'owner');
    assert.equal(ownerReply.json.notifications[0].type, 'ownership_info_submitted');

    // TC-MSG-008: Closed conversation rejects new messages
    const msgClosed = await postJson(
      baseUrl,
      '/api/conversations/message',
      {
        matchId: 'match_msg_decline',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Other Watch',
        currentStatus: 'Match Rejected',
        conversationStatus: 'Closed',
        kind: 'chat',
        text: 'Trying to message closed thread',
      },
      'user_owner',
    );
    assert.equal(msgClosed.status, 400);

    // TC-MSG-009: Empty/whitespace-only message rejected
    const msgEmpty = await postJson(
      baseUrl,
      '/api/conversations/message',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentStatus: 'Conversation Active',
        conversationStatus: 'Active',
        kind: 'chat',
        text: '   ',
      },
      'user_owner',
    );
    assert.equal(msgEmpty.status, 400);

    // TC-MSG-010: Oversized message (>1000 chars) rejected by Zod schema
    const msgLong = await postJson(
      baseUrl,
      '/api/conversations/message',
      {
        matchId: 'match_msg_1',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Titanium Mechanical Watch',
        currentStatus: 'Conversation Active',
        conversationStatus: 'Active',
        kind: 'chat',
        text: 'A'.repeat(1200),
      },
      'user_owner',
    );
    assert.equal(msgLong.status, 400);

    // TC-MSG-011: Zero PII in contact/message API responses (no email addresses exposed)
    const serialized = JSON.stringify({ contactFromLegacy: contactFromLegacy.json, finderQ: finderQ.json, ownerReply: ownerReply.json });
    assert.equal(serialized.includes('@example.test'), false);
  });
});
