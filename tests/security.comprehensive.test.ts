import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from '../server';
import {
  sealPrivateRubric,
  unsealPrivateRubric,
  type AuthenticatedRequest,
} from '../server/security';
import { createSanitizedAgentLog, sanitizeReportForViewer } from '../src/shared/engine';
import type { ItemReport } from '../src/shared/types';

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
      email: `${uid}@private.example`,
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

test('TC-SEC-001: all protected /api/* routes reject unauthenticated requests with 401', async () => {
  await withServer(async (baseUrl) => {
    const routes = [
      '/api/uploads/images',
      '/api/agents/vision',
      '/api/agents/orchestrate',
      '/api/conversations/contact',
      '/api/conversations/respond',
      '/api/conversations/message',
      '/api/conversations/verify-action',
      '/api/agents/verify/chat-assist',
      '/api/meetings/action',
      '/api/recovery/confirm-handover',
      '/api/agents/verify/questions',
      '/api/agents/verify/evaluate',
      '/api/agents/recovery/transition',
    ];
    for (const route of routes) {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(res.status, 401, `Expected 401 on unauthenticated ${route}, got ${res.status}`);
    }
  });
});

test('TC-SEC-002: non-participants are blocked with 403 across messaging, meetings, verification, and recovery routes', async () => {
  await withServer(async (baseUrl) => {
    const postAsIntruder = (route: string, body: unknown) =>
      fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer user_intruder',
        },
        body: JSON.stringify(body),
      });

    const r1 = await postAsIntruder('/api/meetings/action', {
      matchId: 'match_sec_1',
      lostOwnerUid: 'user_owner',
      foundOwnerUid: 'user_finder',
      itemTitle: 'Laptop',
      currentRecoveryStatus: 'Ownership Confirmed',
      action: 'propose',
      location: 'Public Lobby',
      scheduledDate: '2026-04-12',
      scheduledTime: '14:00',
    });
    assert.equal(r1.status, 403);

    const r2 = await postAsIntruder('/api/recovery/confirm-handover', {
      matchId: 'match_sec_1',
      lostOwnerUid: 'user_owner',
      foundOwnerUid: 'user_finder',
      itemTitle: 'Laptop',
      confirmationRole: 'finder',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: false,
      ownerReceiptConfirmed: false,
    });
    assert.equal(r2.status, 403);

    const r3 = await postAsIntruder('/api/agents/recovery/transition', {
      matchId: 'match_sec_1',
      participants: ['user_owner', 'user_finder'],
      currentStatus: 'Ownership Confirmed',
      nextStatus: 'Awaiting Handover',
      verificationStatus: 'verified',
    });
    assert.equal(r3.status, 403);
  });
});

test('TC-SEC-003: AES-256-GCM rubric sealing round-trips and rejects tampered ciphertext', () => {
  const secret = {
    privateCharacteristics: 'Engraved serial 9981-ZX inside battery compartment',
    questions: ['What engraving appears inside the battery cover?'],
  };
  const sealed = sealPrivateRubric(secret);
  assert.ok(sealed.length >= 40);
  assert.equal(sealed.includes('9981-ZX'), false);

  const unsealed = unsealPrivateRubric(sealed);
  assert.ok(unsealed !== null);
  assert.equal(unsealed?.privateCharacteristics, secret.privateCharacteristics);

  const tampered = `${sealed.slice(0, -4)}AAAA`;
  assert.equal(unsealPrivateRubric(tampered), null);
});

test('TC-SEC-004: agent logs and public report views redact private proof and emails', () => {
  const secretPhrase = 'SERIAL-4092-HIDDEN';
  const log = createSanitizedAgentLog({
    id: 'log_sec_1',
    ownerUid: 'u_owner',
    agent: 'VERIFICATION_AGENT',
    action: 'evaluate',
    status: 'completed',
    summary: `Checked owner alice@example.com answer matching ${secretPhrase}`,
    relatedId: 'match_sec_1',
    durationMs: 42,
    sensitiveStringsToRedact: [secretPhrase],
  });
  assert.equal(log.summary.includes(secretPhrase), false);
  assert.equal(log.summary.includes('alice@example.com'), false);

  const rawReport: ItemReport = {
    id: 'rep_lost_sec',
    type: 'lost',
    reporterUid: 'u_owner',
    reporterName: 'Alice Personal',
    itemName: 'Camera',
    description: 'Black compact rangefinder camera with leather strap.',
    category: 'Electronics',
    location: 'Central Station',
    latitude: 47.377945,
    longitude: 8.540287,
    occurredAt: '2026-04-01T10:00:00.000Z',
    imageUrl: '',
    hasPrivateCharacteristics: true,
    status: 'open',
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
  };
  const viewerCopy = sanitizeReportForViewer(rawReport, 'u_stranger');
  assert.equal(viewerCopy.reporterName, 'Lost Item Owner');
  assert.notEqual(viewerCopy.latitude, 47.377945);
  assert.ok(Math.abs((viewerCopy.latitude ?? 0) - 47.377945) < 0.01);
});

test('TC-SEC-005: frontend src/ bundle never references server-side secrets or Cloudinary SDK', () => {
  const srcDir = path.resolve(process.cwd(), 'src');
  const forbidden = ['CLOUDINARY_API_SECRET', 'CLOUDINARY_API_KEY', 'GEMINI_API_KEY', 'VERIFICATION_SECRET', "from 'cloudinary'"];

  function scanDir(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(full);
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        const content = fs.readFileSync(full, 'utf8');
        for (const token of forbidden) {
          assert.equal(
            content.includes(token),
            false,
            `Forbidden server secret or SDK "${token}" found in client file ${full}`,
          );
        }
      }
    }
  }
  scanDir(srcDir);
});

test('TC-SEC-006: firestore.rules enforces default deny, private secret isolation, participants-only collections, and recovery terminal lock', () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(rules.includes('match /{document=**}'));
  assert.ok(rules.includes('allow read, write: if false;'));
  assert.ok(rules.includes('match /private/'));
  assert.ok(rules.includes('match /devices/{deviceId}'));
  assert.ok(rules.includes('match /recoveries/{recoveryId}'));
  assert.ok(rules.includes("existing().status != 'Successfully Recovered'"));
  assert.ok(rules.includes('existing().ownerReceiptConfirmed == true'));
  assert.ok(rules.includes('existing().finderHandoverConfirmed == true'));
  assert.ok(rules.includes("'Ownership Confirmed'"));
  assert.ok(rules.includes('function isVerifiedEmail()'));
  assert.ok(rules.includes('function isOwner(uid)'));
  assert.ok(rules.includes('function isTerminalMatchStatus(st)'));
});

test('TC-SEC-007: public/robots.txt blocks private routes and public/sitemap.xml excludes them', () => {
  const robots = fs.readFileSync(path.resolve(process.cwd(), 'public/robots.txt'), 'utf8');
  for (const disallowed of ['/dashboard', '/workspace', '/messages', '/notifications', '/api/', '/account']) {
    assert.ok(robots.includes(`Disallow: ${disallowed}`), `robots.txt missing Disallow: ${disallowed}`);
  }
  const sitemap = fs.readFileSync(path.resolve(process.cwd(), 'public/sitemap.xml'), 'utf8');
  assert.equal(sitemap.includes('/dashboard'), false);
  assert.equal(sitemap.includes('/messages'), false);
  assert.equal(sitemap.includes('/api/'), false);
});

test('TC-SEC-008: role escalation prevented — owner cannot confirm ownership or finder handover', async () => {
  await withServer(async (baseUrl) => {
    const ownerConfirm = await fetch(`${baseUrl}/api/conversations/verify-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer user_owner' },
      body: JSON.stringify({
        matchId: 'match_sec_2',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Watch',
        currentStatus: 'Ownership Verification',
        action: 'ownership_confirmed',
      }),
    });
    assert.equal(ownerConfirm.status, 403);

    const ownerSpoofFinderHandover = await fetch(`${baseUrl}/api/recovery/confirm-handover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer user_owner' },
      body: JSON.stringify({
        matchId: 'match_sec_2',
        lostOwnerUid: 'user_owner',
        foundOwnerUid: 'user_finder',
        itemTitle: 'Watch',
        confirmationRole: 'finder',
        currentRecoveryStatus: 'Awaiting Handover',
        finderHandoverConfirmed: false,
        ownerReceiptConfirmed: false,
      }),
    });
    assert.equal(ownerSpoofFinderHandover.status, 403);
  });
});
