import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Response } from 'express';
import { createApp } from '../server';
import type { AuthenticatedRequest } from '../server/security';
import { buildUserDevicePayload } from '../src/lib/fcmService';
import {
  BuiltInLocationProvider,
  buildSelectedLocation,
  classifyLocationAccuracy,
  computeGridPinCoordinates,
} from '../src/lib/locationProvider';
import {
  calculateDistanceMeters,
  encodeGeohash,
  getGeohashQueryBounds,
  SEARCH_RADII_METERS,
} from '../src/shared/geo';
import type { ItemReport } from '../src/shared/types';

function createHeaderBasedAuthGuard() {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const uid = req.header('x-test-uid');
    if (!uid) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const emailVerified = req.header('x-test-verified') !== 'false';
    req.user = {
      uid,
      email: `${uid}@example.test`,
      emailVerified,
      name: uid,
    };
    next();
  };
}

function makeReport(overrides: Partial<ItemReport>): ItemReport {
  const now = new Date().toISOString();
  return {
    id: 'rep_default',
    type: 'lost',
    reporterUid: 'account_a_owner',
    reporterName: 'Account A',
    itemName: 'Matte Black 35mm Rangefinder Camera',
    description:
      'Matte black mechanical 35mm film camera with subtle brass corner wear and braided charcoal rope wrist strap.',
    category: 'Cameras & Optics',
    location: 'Rajiv Gandhi International Airport, Hyderabad, Gate 14',
    locationName: 'Rajiv Gandhi International Airport, Hyderabad',
    locationType: 'transit',
    latitude: 17.2403,
    longitude: 78.4294,
    geohash: encodeGeohash(17.2403, 78.4294, 6),
    occurredAt: now,
    reportedAt: now,
    imageUrl: '',
    hasPrivateCharacteristics: true,
    status: 'open',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('Stage 3 & 5: Complete Two-Account (Account A + Account B) end-to-end lifecycle & security boundaries via Express API', async () => {
  const app = createApp({ authMiddleware: createHeaderBasedAuthGuard() });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const postAs = async (uid: string, route: string, body: unknown) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-uid': uid,
        },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as Record<string, unknown>;
      return { status: res.status, json };
    };

    // Health check reports live configuration status without exposing secrets
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(typeof health.cloudinaryConfigured, 'boolean');
    assert.equal(typeof health.verificationSecretConfigured, 'boolean');

    // Step 1: Account A submits Lost report, Account B has matching Found report
    const lostReport = makeReport({
      id: 'rep_lost_prod_01',
      type: 'lost',
      reporterUid: 'account_a_owner',
      occurredAt: '2026-12-07T10:00:00.000Z',
    });
    const foundReport = makeReport({
      id: 'rep_found_prod_02',
      type: 'found',
      reporterUid: 'account_b_finder',
      itemName: 'Black Manual 35mm Film Camera with Rope Strap',
      description:
        'Found near security lounge Gate 14: matte black 35mm film camera with brass patina along top edge and dark braided wrist cord.',
      occurredAt: '2026-12-07T11:30:00.000Z',
    });

    // Security PoC 1: Account C cannot spoof Account A's reporterUid on /api/agents/orchestrate
    const spoofedOrch = await postAs('account_c_attacker', '/api/agents/orchestrate', {
      report: lostReport,
      oppositeReports: [foundReport],
      maxRadiusMeters: SEARCH_RADII_METERS.nearby,
    });
    assert.equal(spoofedOrch.status, 403);

    // Step 2: Account A runs AI orchestration against Account B's found report
    const orch = await postAs('account_a_owner', '/api/agents/orchestrate', {
      report: lostReport,
      oppositeReports: [foundReport],
      maxRadiusMeters: SEARCH_RADII_METERS.nearby,
    });
    assert.equal(orch.status, 200);
    const matches = orch.json.matches as Array<{ matchId: string; breakdown: { overallScore: number } }>;
    const notifications = orch.json.notifications as Array<{ recipientUid: string; type: string }>;
    assert.ok(matches.length >= 1, 'Expected at least 1 ranked match between Account A and Account B');
    const matchId = matches[0].matchId;
    assert.ok(matches[0].breakdown.overallScore >= 55);
    assert.ok(notifications.some((n) => n.recipientUid === 'account_a_owner'));
    assert.ok(notifications.some((n) => n.recipientUid === 'account_b_finder'));

    // Security PoC 2: Self-match (lostOwnerUid === foundOwnerUid) rejected across workflow routes
    const selfContact = await postAs('account_a_owner', '/api/conversations/contact', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_a_owner',
      itemTitle: lostReport.itemName,
      currentStatus: 'Potential Match',
    });
    assert.equal(selfContact.status, 400);

    // Step 3: Account B (Finder) cannot initiate contact; Account A (Owner) initiates contact
    const finderContactAttempt = await postAs('account_b_finder', '/api/conversations/contact', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Potential Match',
    });
    assert.equal(finderContactAttempt.status, 403);

    const ownerContact = await postAs('account_a_owner', '/api/conversations/contact', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Potential Match',
      initialMessage: 'Hello, I believe this is my matte black film camera left at Gate 14.',
    });
    assert.equal(ownerContact.status, 200);
    assert.equal(ownerContact.json.recoveryStatus, 'Contact Requested');
    assert.equal(ownerContact.json.contactRequestStatus, 'Pending');
    assert.equal(ownerContact.json.conversationStatus, 'Not Started');

    // Step 4: Account A cannot self-accept; Account B accepts the contact request
    const ownerSelfAccept = await postAs('account_a_owner', '/api/conversations/respond', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentRecoveryStatus: 'Contact Requested',
      currentConversationStatus: 'Pending',
      action: 'accept',
    });
    assert.equal(ownerSelfAccept.status, 403);

    const finderAccept = await postAs('account_b_finder', '/api/conversations/respond', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentRecoveryStatus: 'Contact Requested',
      currentConversationStatus: 'Pending',
      action: 'accept',
    });
    assert.equal(finderAccept.status, 200);
    assert.equal(finderAccept.json.recoveryStatus, 'Conversation Active');
    assert.equal(finderAccept.json.conversationStatus, 'Active');

    // Step 5: Account C blocked from chatting; Account B asks question; Account A replies
    const attackerMsg = await postAs('account_c_attacker', '/api/conversations/message', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Conversation Active',
      conversationStatus: 'Active',
      kind: 'chat',
      text: 'Trying to access private chat',
    });
    assert.equal(attackerMsg.status, 403);

    const finderQuestion = await postAs('account_b_finder', '/api/conversations/message', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Conversation Active',
      conversationStatus: 'Active',
      kind: 'ownership_question',
      text: 'What film roll is currently loaded and what initials are inside the baseplate?',
    });
    assert.equal(finderQuestion.status, 200);
    assert.equal(finderQuestion.json.nextRecoveryStatus, 'Ownership Verification');

    const ownerReply = await postAs('account_a_owner', '/api/conversations/message', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Ownership Verification',
      conversationStatus: 'Active',
      kind: 'ownership_response',
      text: 'Ilford HP5 400 is loaded and my initials R.K. are engraved inside the baseplate.',
    });
    assert.equal(ownerReply.status, 200);

    // Step 6: Account A cannot confirm own ownership; Account B confirms ownership
    const ownerSelfVerify = await postAs('account_a_owner', '/api/conversations/verify-action', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Ownership Verification',
      action: 'ownership_confirmed',
    });
    assert.equal(ownerSelfVerify.status, 403);

    const finderConfirmOwnership = await postAs('account_b_finder', '/api/conversations/verify-action', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Ownership Verification',
      action: 'ownership_confirmed',
    });
    assert.equal(finderConfirmOwnership.status, 200);
    assert.equal(finderConfirmOwnership.json.recoveryStatus, 'Ownership Confirmed');

    // Step 7: Meeting coordination (Propose -> Accept -> Confirm)
    const proposeMeeting = await postAs('account_b_finder', '/api/meetings/action', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentRecoveryStatus: 'Ownership Confirmed',
      action: 'propose',
      location: 'Airport Information Desk, Terminal Departures',
      scheduledDate: '2026-12-08',
      scheduledTime: '15:00',
      notes: 'Public staffed counter near Gate 14.',
    });
    assert.equal(proposeMeeting.status, 200);
    assert.equal(proposeMeeting.json.recoveryStatus, 'Meeting Proposed');

    const proposed = proposeMeeting.json.proposal as Record<string, unknown>;
    const acceptMeeting = await postAs('account_a_owner', '/api/meetings/action', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentRecoveryStatus: 'Meeting Proposed',
      action: 'accept',
      existingProposal: proposed,
    });
    assert.equal(acceptMeeting.status, 200);
    assert.equal(acceptMeeting.json.recoveryStatus, 'Meeting Confirmed');

    const accepted = acceptMeeting.json.proposal as Record<string, unknown>;
    const confirmMeeting = await postAs('account_b_finder', '/api/meetings/action', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentRecoveryStatus: 'Meeting Confirmed',
      action: 'confirm',
      existingProposal: accepted,
    });
    assert.equal(confirmMeeting.status, 200);
    assert.equal(confirmMeeting.json.recoveryStatus, 'Awaiting Handover');

    // Step 8: Dual handover confirmation (Finder + Owner required)
    const finderHandover = await postAs('account_b_finder', '/api/recovery/confirm-handover', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      confirmationRole: 'finder',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: false,
      ownerReceiptConfirmed: false,
    });
    assert.equal(finderHandover.status, 200);
    assert.equal(finderHandover.json.recoveryStatus, 'Awaiting Handover');
    assert.equal(finderHandover.json.completed, false);

    // Account B cannot spoof Owner receipt confirmation
    const finderSpoofOwner = await postAs('account_b_finder', '/api/recovery/confirm-handover', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      confirmationRole: 'owner',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: true,
      ownerReceiptConfirmed: false,
    });
    assert.equal(finderSpoofOwner.status, 403);

    // Account A confirms receipt -> Successfully Recovered
    const ownerReceipt = await postAs('account_a_owner', '/api/recovery/confirm-handover', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      confirmationRole: 'owner',
      currentRecoveryStatus: 'Awaiting Handover',
      finderHandoverConfirmed: true,
      ownerReceiptConfirmed: false,
    });
    assert.equal(ownerReceipt.status, 200);
    assert.equal(ownerReceipt.json.recoveryStatus, 'Successfully Recovered');
    assert.equal(ownerReceipt.json.completed, true);

    // Terminal lock: further chat messages rejected once Successfully Recovered
    const postRecoveryMsg = await postAs('account_a_owner', '/api/conversations/message', {
      matchId,
      lostOwnerUid: 'account_a_owner',
      foundOwnerUid: 'account_b_finder',
      itemTitle: lostReport.itemName,
      currentStatus: 'Successfully Recovered',
      conversationStatus: 'Closed',
      kind: 'chat',
      text: 'Late message after close',
    });
    assert.equal(postRecoveryMsg.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Stage 4: Upgraded global Location Engine removes hardcoded Zurich grid, handles accuracy, and builds geohash bounds', async () => {
  // Dynamic pin mapping centers on Hyderabad, London, or San Francisco — not Zurich
  const hydCenter = { latitude: 17.2403, longitude: 78.4294 };
  const hydPin = computeGridPinCoordinates(hydCenter, 0.5, 0.5);
  assert.ok(calculateDistanceMeters(hydCenter, hydPin) < 50);

  const londonCenter = { latitude: 51.5319, longitude: -0.1263 };
  const londonPin = computeGridPinCoordinates(londonCenter, 0.25, 0.75);
  assert.ok(londonPin.latitude < londonCenter.latitude);
  assert.ok(londonPin.longitude < londonCenter.longitude);
  assert.ok(calculateDistanceMeters(londonCenter, londonPin) < 5000);

  // Accuracy classification
  assert.equal(classifyLocationAccuracy(18).tier, 'high');
  assert.equal(classifyLocationAccuracy(250).tier, 'moderate');
  assert.equal(classifyLocationAccuracy(1200).tier, 'approximate');
  assert.ok(classifyLocationAccuracy(3500).warning);

  // Privacy coarsening never exposes exact coordinates in public fields
  const selected = buildSelectedLocation({
    locationName: 'HITEC City Metro, Hyderabad',
    locationType: 'transit',
    latitude: 17.448612,
    longitude: 78.383245,
    accuracyMeters: 22,
  });
  assert.equal(selected.geohash.length, 6);
  assert.equal(selected.accuracyMeters, 22);
  assert.notEqual(selected.latitude, selected.exactLatitude);

  // Offline/curated fallback search + reverse geocode
  const provider = new BuiltInLocationProvider({ enableRemoteLookup: false });
  const hydResults = await provider.searchPlaces('Hyderabad');
  assert.ok(hydResults.length >= 2);
  const rev = await provider.reverseGeocode(17.4486, 78.3832);
  assert.equal(rev.geohash.length, 6);

  // Geohash bounds cover 9 cells for all configurable radii (500m / 2km / 10km)
  for (const radius of [
    SEARCH_RADII_METERS.venue,
    SEARCH_RADII_METERS.nearby,
    SEARCH_RADII_METERS.city,
  ]) {
    const bounds = getGeohashQueryBounds(17.4486, 78.3832, radius);
    assert.equal(bounds.length, 9);
    for (const [start, end] of bounds) {
      assert.ok(end.endsWith('~'));
      assert.ok(start < end);
    }
  }
});

test('Stage 1 & 5: FCM device schema, firestore.indexes.json, and hardened firestore.rules invariants', () => {
  // 1. FCM device payload matches firestore.rules isValidUserDevice strictly
  const validToken = 'fcm_token_example_1234567890_abcdef';
  const payload = buildUserDevicePayload({ token: validToken, platform: 'web' });
  assert.deepEqual(Object.keys(payload).sort(), ['deviceId', 'platform', 'token']);
  assert.ok(payload.token.length >= 20);
  assert.throws(() => buildUserDevicePayload({ token: 'too_short_token' }), /20/);

  // 2. firestore.indexes.json defines required composite indexes including geohash nearby index
  const indexesRaw = fs.readFileSync(path.resolve(process.cwd(), 'firestore.indexes.json'), 'utf-8');
  const indexes = JSON.parse(indexesRaw) as {
    indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string }> }>;
  };
  const hasGeohashIndex = indexes.indexes.some(
    (idx) =>
      idx.collectionGroup === 'reports' &&
      idx.fields.map((f) => f.fieldPath).join(',') === 'status,type,geohash',
  );
  assert.ok(hasGeohashIndex, 'Expected composite index on reports (status, type, geohash)');

  // 3. Hardened firestore.rules security invariants
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.ok(rulesText.includes('match /contactRequests/{requestId}'));
  assert.ok(rulesText.includes('match /safetyReports/{reportId}'));
  assert.ok(rulesText.includes('existsAfter(/databases/$(database)/documents/conversations/$(conversationId))'));
  assert.ok(rulesText.includes('getAfter(/databases/$(database)/documents/conversations/$(conversationId)).data.foundOwnerUid == request.auth.uid'));
  assert.ok(rulesText.includes('request.auth.uid == existing().responderUid'));
  assert.ok(
    rulesText.includes(
      'incoming().recipientUid in get(/databases/$(database)/documents/matches/$(incoming().relatedMatchId)).data.participants',
    ),
  );
  assert.ok(
    !rulesText.includes("incoming().recoveryStatus != 'Recovered'"),
    'Legacy single-party Recovered bypass must not exist in firestore.rules',
  );
});

test('Staging Priorities 1–3: /health booleans, DELETE /api/uploads/images ownership, CORS allowlist, dynamic APP_URL SEO routes, and firebase.json index coverage', async () => {
  const deletedIds: string[] = [];
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://staging-verify.findr.test';

  const app = createApp({
    authMiddleware: createHeaderBasedAuthGuard(),
    cloudinaryDeleter: async (publicId: string) => {
      deletedIds.push(publicId);
      return { result: 'ok' };
    },
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. /health reports non-sensitive booleans only
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(typeof health.geminiConfigured, 'boolean');
    assert.equal(typeof health.cloudinaryConfigured, 'boolean');
    assert.equal(typeof health.verificationSecretConfigured, 'boolean');
    assert.equal(health.appUrlConfigured, true);
    const serializedHealth = JSON.stringify(health);
    assert.ok(!serializedHealth.includes('CLOUDINARY_API_SECRET'));
    assert.ok(!serializedHealth.includes('GEMINI_API_KEY'));

    // 2. Dynamic /robots.txt & /sitemap.xml substitute APP_URL without placeholder leakage
    const robotsRes = await fetch(`${baseUrl}/robots.txt`);
    assert.equal(robotsRes.status, 200);
    const robotsText = await robotsRes.text();
    assert.ok(robotsText.includes('Sitemap: https://staging-verify.findr.test/sitemap.xml'));
    assert.ok(!robotsText.includes('your-findr-domain.example'));

    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(sitemapRes.status, 200);
    const sitemapText = await sitemapRes.text();
    assert.ok(sitemapText.includes('<loc>https://staging-verify.findr.test/</loc>'));
    assert.ok(!sitemapText.includes('your-findr-domain.example'));

    // 3. Strict /api/* CORS policy rejects untrusted origins and allows configured APP_URL
    const blockedCors = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'DELETE',
      headers: {
        Origin: 'https://untrusted-attacker.example',
        'Content-Type': 'application/json',
        'x-test-uid': 'account_a_owner',
      },
      body: JSON.stringify({ publicId: 'findr-ai/reports/account_a_owner/photo1' }),
    });
    assert.equal(blockedCors.status, 403);

    const allowedPreflight = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://staging-verify.findr.test',
      },
    });
    assert.equal(allowedPreflight.status, 204);
    assert.equal(
      allowedPreflight.headers.get('access-control-allow-origin'),
      'https://staging-verify.findr.test',
    );
    assert.equal(allowedPreflight.headers.get('vary'), 'Origin');

    // 4. DELETE /api/uploads/images enforces auth + strict owner folder prefix
    const unauthDelete = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicId: 'findr-ai/reports/account_a_owner/photo1' }),
    });
    assert.equal(unauthDelete.status, 401);

    const crossUserDelete = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'x-test-uid': 'account_b_finder',
      },
      body: JSON.stringify({ publicId: 'findr-ai/reports/account_a_owner/photo1' }),
    });
    assert.equal(crossUserDelete.status, 403);
    assert.equal(deletedIds.length, 0);

    const malformedDelete = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'x-test-uid': 'account_a_owner',
      },
      body: JSON.stringify({ publicId: '../bad' }),
    });
    assert.equal(malformedDelete.status, 400);

    const ownerDelete = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'x-test-uid': 'account_a_owner',
      },
      body: JSON.stringify({ publicId: 'findr-ai/reports/account_a_owner/rep_01/photo1' }),
    });
    assert.equal(ownerDelete.status, 200);
    const deleteJson = (await ownerDelete.json()) as { deleted: boolean; result: string };
    assert.equal(deleteJson.deleted, true);
    assert.equal(deleteJson.result, 'ok');
    assert.deepEqual(deletedIds, ['findr-ai/reports/account_a_owner/rep_01/photo1']);

    // 5. firebase.json targets the provisioned named Firestore database and all 10 indexes exist
    const firebaseJson = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase.json'), 'utf-8'),
    ) as { firestore: { database: string; rules: string; indexes: string } };
    const appletConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf-8'),
    ) as { firestoreDatabaseId: string };
    assert.equal(firebaseJson.firestore.database, appletConfig.firestoreDatabaseId);
    assert.equal(firebaseJson.firestore.rules, 'firestore.rules');
    assert.equal(firebaseJson.firestore.indexes, 'firestore.indexes.json');

    const indexesJson = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firestore.indexes.json'), 'utf-8'),
    ) as { indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string }> }> };
    const collections = new Set(indexesJson.indexes.map((i) => i.collectionGroup));
    for (const requiredCollection of [
      'reports',
      'matches',
      'conversations',
      'recoveries',
      'verifications',
      'notifications',
      'agentLogs',
    ]) {
      assert.ok(
        collections.has(requiredCollection),
        `Expected composite index for collection "${requiredCollection}"`,
      );
    }
    assert.ok(indexesJson.indexes.length >= 10);
  } finally {
    if (prevAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = prevAppUrl;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
