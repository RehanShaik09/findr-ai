import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server';
import { runNotificationAgent, runRecoveryTransitionAgent } from '../server/agents/orchestrator';

test('Express API serves /health with security headers and enforces Firebase auth on protected agent routes', async () => {
  const app = createApp();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Health endpoint for Cloud Run
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    const healthJson = (await healthRes.json()) as { status: string; service: string };
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.service, 'findr-ai');

    // 2. Protected routes must reject unauthenticated requests with 401
    const protectedEndpoints = [
      '/api/uploads/images',
      '/api/agents/vision',
      '/api/agents/orchestrate',
      '/api/agents/verify/questions',
      '/api/agents/verify/evaluate',
      '/api/agents/recovery/transition',
    ];

    for (const endpoint of protectedEndpoints) {
      const unauthRes = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(unauthRes.status, 401, `Expected 401 on unauthenticated ${endpoint}`);
    }

    // 3. Invalid bearer token must be rejected with 401
    const badTokenRes = await fetch(`${baseUrl}/api/agents/recovery/transition`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid.jwt.token.value.here',
      },
      body: JSON.stringify({}),
    });
    assert.equal(badTokenRes.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Notification Agent and Recovery Agent execute real backend operations with sanitized logs', () => {
  const notifResult = runNotificationAgent({
    ownerUid: 'user_lost',
    senderUid: 'user_lost',
    recipientUids: ['user_lost', 'user_found', 'user_lost'],
    type: 'match_found',
    title: 'Potential Match Ranked',
    message: 'New weighted match ready for review.',
    relatedMatchId: 'match_001',
  });

  assert.equal(notifResult.notifications.length, 2); // Deduplicated recipients
  assert.equal(notifResult.log.agent, 'NOTIFICATION_AGENT');
  assert.equal(notifResult.log.status, 'completed');

  const recoveryResult = runRecoveryTransitionAgent({
    ownerUid: 'user_found',
    matchId: 'match_001',
    participants: ['user_lost', 'user_found'],
    currentStatus: 'Ready for Collection',
    nextStatus: 'Recovered',
    verificationStatus: 'verified',
    humanConfirmedBy: 'Station Desk Lead',
    collectionNotes: 'ID checked and signed off at North Desk.',
  });

  assert.equal(recoveryResult.recoveryStatus, 'Recovered');
  assert.equal(recoveryResult.humanConfirmedBy, 'Station Desk Lead');
  assert.equal(recoveryResult.logs.length, 2);
  assert.equal(recoveryResult.logs[0].agent, 'RECOVERY_AGENT');

  assert.throws(() => {
    runRecoveryTransitionAgent({
      ownerUid: 'user_found',
      matchId: 'match_001',
      participants: ['user_lost', 'user_found'],
      currentStatus: 'Ready for Collection',
      nextStatus: 'Recovered',
      verificationStatus: 'verified',
      humanConfirmedBy: '',
    });
  }, /human confirmation/i);
});

test('firestore.rules enforces default deny, private secret isolation, email verification, and terminal handover lock', () => {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.ok(rulesText.includes("match /{document=**} {\n      allow read, write: if false;"));
  assert.ok(rulesText.includes('request.auth.token.email_verified == true'));
  assert.ok(rulesText.includes('match /private/{secretDocId}'));
  assert.ok(rulesText.includes("existing().recoveryStatus != 'Recovered'"));
  assert.ok(rulesText.includes("incoming().recoveryStatus == 'Successfully Recovered'"));
  assert.ok(rulesText.includes('existing().ownerReceiptConfirmed == true'));
  assert.ok(rulesText.includes('existing().finderHandoverConfirmed == true'));
  assert.ok(rulesText.includes('affectedKeys().hasOnly'));
  assert.ok(rulesText.includes('isValidReportImage'));
  assert.ok(rulesText.includes('imgs.size() <= 4'));
  assert.ok(rulesText.includes("'secure_url', 'public_id', 'format', 'width', 'height'"));
});
