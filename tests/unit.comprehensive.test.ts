import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeterministicMatchId,
  buildDeterministicNotificationId,
  buildFcmPushPayload,
  calculateWeightedMatchScore,
  computeHeuristicMatch,
  evaluateCategoryCompatibility,
  evaluateGeographicLocationCompatibility,
  prefilterCandidateReports,
  sanitizeLocationType,
  sanitizeReportForViewer,
  validateReportInput,
} from '../src/shared/engine';
import {
  calculateDistanceMeters,
  coarsenCoordinatesForPrivacy,
  decodeGeohash,
  encodeGeohash,
  formatApproximateDistance,
  getGeohashQueryBounds,
  getGeohashSearchCells,
  isWithinRadiusMeters,
  SEARCH_RADII_METERS,
} from '../src/shared/geo';
import { buildSelectedLocation, createLocationProvider } from '../src/lib/locationProvider';
import { runMatchingAgent, runNotificationAgent } from '../server/agents/orchestrator';
import type { ItemReport, NotificationItem } from '../src/shared/types';

function makeReport(overrides: Partial<ItemReport> = {}): ItemReport {
  return {
    id: overrides.id ?? 'rep_lost_100',
    type: overrides.type ?? 'lost',
    reporterUid: overrides.reporterUid ?? 'user_owner_1',
    reporterName: overrides.reporterName ?? 'Alex Owner',
    itemName: overrides.itemName ?? 'Matte Black Over-Ear Headphones',
    description:
      overrides.description ??
      'Matte black wireless over-ear headphones inside a dark grey fabric case with silver hinge.',
    category: overrides.category ?? 'Electronics',
    location: overrides.location ?? 'Zurich Main Station Platform 7',
    locationName: overrides.locationName ?? 'Zurich Main Station Platform 7',
    locationType: overrides.locationType ?? 'transit',
    latitude: overrides.latitude ?? 47.378,
    longitude: overrides.longitude ?? 8.54,
    geohash: overrides.geohash ?? encodeGeohash(47.378, 8.54, 6),
    occurredAt: overrides.occurredAt ?? '2026-04-01T10:00:00.000Z',
    reportedAt: overrides.reportedAt ?? '2026-04-01T10:30:00.000Z',
    imageUrl: overrides.imageUrl ?? '',
    hasPrivateCharacteristics: overrides.hasPrivateCharacteristics ?? true,
    status: overrides.status ?? 'open',
    createdAt: overrides.createdAt ?? '2026-04-01T10:30:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-04-01T10:30:00.000Z',
    ...overrides,
  };
}

function makeNotif(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: overrides.id ?? 'ntf_test_1',
    recipientUid: overrides.recipientUid ?? 'u_owner',
    senderUid: overrides.senderUid ?? 'u_finder',
    type: overrides.type ?? 'match_found',
    title: overrides.title ?? 'Potential Match (82%)',
    message: overrides.message ?? 'Inspect match to initiate private contact.',
    relatedMatchId: overrides.relatedMatchId ?? 'match_99',
    read: overrides.read ?? false,
    createdAt: overrides.createdAt ?? '2026-04-01T11:00:00.000Z',
  };
}

// ============================================================================
// TC-REP-001 .. TC-REP-009 — Reporting & Data Sanitization
// ============================================================================

test('TC-REP-001: accepts valid lost report payload with optional private proof', () => {
  const res = validateReportInput({
    type: 'lost',
    itemName: 'Silver Chronometer Watch',
    description: 'Brushed steel watch with dark navy leather strap and minor clasp scuff.',
    category: 'Watches & Jewelry',
    location: 'Zurich Main Station Platform 7',
    occurredAt: '2026-04-01T10:00:00.000Z',
    privateCharacteristics: 'Engraved initials R.K. on inner caseback.',
  });
  assert.equal(res.success, true);
  assert.equal(res.data?.type, 'lost');
});

test('TC-REP-002: accepts valid found report payload without private characteristics', () => {
  const res = validateReportInput({
    type: 'found',
    itemName: 'Navy Leather Cardholder',
    description: 'Compact navy blue leather cardholder found near espresso counter.',
    category: 'Accessories',
    location: 'Odeon Corner Cafe',
    occurredAt: '2026-04-01T12:00:00.000Z',
    privateCharacteristics: '',
  });
  assert.equal(res.success, true);
  assert.equal(res.data?.privateCharacteristics, '');
});

test('TC-REP-003: rejects report with missing or too-short item name', () => {
  const res = validateReportInput({
    type: 'lost',
    itemName: 'A',
    description: 'Detailed description with more than ten characters.',
    category: 'Electronics',
    location: 'Central Station',
    occurredAt: '2026-04-01T10:00:00.000Z',
    privateCharacteristics: '',
  });
  assert.equal(res.success, false);
  assert.ok(res.errors.itemName);
});

test('TC-REP-004: rejects report with too-short public description', () => {
  const res = validateReportInput({
    type: 'lost',
    itemName: 'Black Backpack',
    description: 'Too short',
    category: 'Bags & Luggage',
    location: 'Central Station',
    occurredAt: '2026-04-01T10:00:00.000Z',
    privateCharacteristics: '',
  });
  assert.equal(res.success, false);
  assert.ok(res.errors.description);
});

test('TC-REP-005: rejects report with invalid location or invalid timestamp', () => {
  const res = validateReportInput({
    type: 'found',
    itemName: 'Reading Glasses',
    description: 'Tortoiseshell frame glasses in hard charcoal case.',
    category: 'Accessories',
    location: 'X',
    occurredAt: 'not-a-date',
    privateCharacteristics: '',
  });
  assert.equal(res.success, false);
  assert.ok(res.errors.location);
  assert.ok(res.errors.occurredAt);
});

test('TC-REP-006: rejects partial private characteristics shorter than 5 characters', () => {
  const res = validateReportInput({
    type: 'lost',
    itemName: 'House Keys',
    description: 'Three brass keys on an orange silicone loop.',
    category: 'Documents & Keys',
    location: 'University Library',
    occurredAt: '2026-04-01T11:00:00.000Z',
    privateCharacteristics: 'abc',
  });
  assert.equal(res.success, false);
  assert.ok(res.errors.privateCharacteristics);
});

test('TC-REP-007: sanitizes unknown locationType safely to venue default', () => {
  assert.equal(sanitizeLocationType('transit'), 'transit');
  assert.equal(sanitizeLocationType('campus'), 'campus');
  assert.equal(sanitizeLocationType('unknown-invalid'), 'venue');
  assert.equal(sanitizeLocationType(undefined), 'venue');
});

test('TC-REP-008: sanitizeReportForViewer hides reporterName from non-owners and coarsens coords', () => {
  const report = makeReport({
    reporterUid: 'owner_abc',
    reporterName: 'Jane Private Name',
    latitude: 47.3781234,
    longitude: 8.5409876,
  });
  const forOther = sanitizeReportForViewer(report, 'other_user_xyz');
  assert.equal(forOther.reporterName, 'Lost Item Owner');
  assert.notEqual(forOther.latitude, 47.3781234);
  assert.ok(forOther.geohash && forOther.geohash.length === 6);

  const forOwner = sanitizeReportForViewer(report, 'owner_abc');
  assert.equal(forOwner.reporterName, 'Jane Private Name');
});

test('TC-REP-009: buildDeterministicMatchId always orders lost and found IDs consistently', () => {
  const idA = buildDeterministicMatchId('rep_lost_1', 'rep_found_2');
  const idB = buildDeterministicMatchId('rep_lost_1', 'rep_found_2');
  assert.equal(idA, idB);
  assert.equal(idA, 'match_rep_lost_1_rep_found_2');
});

// ============================================================================
// TC-LOC-001 .. TC-LOC-007 — Geohash, Progressive Radii & Location Provider
// ============================================================================

test('TC-LOC-001: encodes and decodes Base32 geohash within expected precision bounds', () => {
  const hash = encodeGeohash(47.3779, 8.5402, 6);
  assert.equal(hash.length, 6);
  const decoded = decodeGeohash(hash);
  assert.ok(Math.abs(decoded.latitude - 47.3779) < 0.01);
  assert.ok(Math.abs(decoded.longitude - 8.5402) < 0.01);
});

test('TC-LOC-002: computes Haversine distance accurately for same-point and nearby coordinates', () => {
  assert.equal(
    calculateDistanceMeters({ latitude: 47.3779, longitude: 8.5402 }, { latitude: 47.3779, longitude: 8.5402 }),
    0,
  );
  const dist = calculateDistanceMeters(
    { latitude: 47.3779, longitude: 8.5402 },
    { latitude: 47.3769, longitude: 8.5417 },
  );
  assert.ok(dist > 100 && dist < 250, `Expected ~158m, got ${dist}m`);
  const within = isWithinRadiusMeters(
    { latitude: 47.3779, longitude: 8.5402 },
    { latitude: 47.3769, longitude: 8.5417 },
    SEARCH_RADII_METERS.venue,
  );
  assert.equal(within.within, true);
});

test('TC-LOC-003: progressive search radii score venue <=500m highest and far distances lowest', () => {
  assert.equal(SEARCH_RADII_METERS.venue, 500);
  assert.equal(SEARCH_RADII_METERS.nearby, 2000);
  assert.equal(SEARCH_RADII_METERS.city, 10000);

  const venue = evaluateGeographicLocationCompatibility(
    makeReport({ latitude: 47.378, longitude: 8.54 }),
    makeReport({ type: 'found', latitude: 47.379, longitude: 8.541 }),
  );
  assert.ok((venue.distanceMeters ?? 9999) <= 500);
  assert.ok(venue.score >= 85);

  const farAway = evaluateGeographicLocationCompatibility(
    makeReport({ latitude: 47.378, longitude: 8.54 }),
    makeReport({ type: 'found', latitude: 46.948, longitude: 7.447 }), // Bern (~95 km away)
  );
  assert.ok((farAway.distanceMeters ?? 0) > 10000);
  assert.ok(farAway.score < 40);
});

test('TC-LOC-004: coarsenCoordinatesForPrivacy snaps to precision-6 geohash center and formats labels', () => {
  const coarsened = coarsenCoordinatesForPrivacy(47.377942, 8.540289);
  assert.equal(coarsened.geohash.length, 6);
  assert.notEqual(coarsened.latitude, 47.377942);
  assert.ok(formatApproximateDistance(350).includes('500'));
  assert.ok(formatApproximateDistance(1400).includes('1.4'));
});

test('TC-LOC-005: getGeohashSearchCells and getGeohashQueryBounds produce 9 neighbor cells and valid ranges', () => {
  const center = encodeGeohash(47.3779, 8.5402, 5);
  const cells = getGeohashSearchCells(center);
  assert.equal(cells.length, 9);
  const bounds = getGeohashQueryBounds(47.3779, 8.5402, 2000);
  assert.equal(bounds.length, 9);
  for (const [start, end] of bounds) {
    assert.ok(end > start);
  }
});

test('TC-LOC-006: BuiltInLocationProvider searches presets, reverse-geocodes, and builds privacy-coarsened selection', async () => {
  const provider = createLocationProvider();
  const presets = await provider.searchPlaces('Zurich');
  assert.ok(presets.length >= 1);
  const rev = await provider.reverseGeocode(47.3779, 8.5402);
  assert.ok(rev.locationName.length > 0);
  const selected = buildSelectedLocation({
    locationName: rev.locationName,
    locationType: 'transit',
    latitude: 47.37794,
    longitude: 8.54027,
  });
  assert.equal(selected.exactLatitude, 47.37794);
  assert.equal(selected.geohash.length, 6);
  assert.notEqual(selected.latitude, 47.37794);
});

test('TC-LOC-007: gracefully falls back to text location matching when coordinates are omitted', () => {
  const compat = evaluateGeographicLocationCompatibility(
    makeReport({ latitude: undefined, longitude: undefined, geohash: undefined, location: 'Airport Terminal 2 Gate B' }),
    makeReport({
      type: 'found',
      latitude: undefined,
      longitude: undefined,
      geohash: undefined,
      location: 'Airport Terminal 2 Security',
    }),
  );
  assert.equal(compat.distanceMeters, undefined);
  assert.ok(compat.score > 20);
});

// ============================================================================
// TC-AI-001 .. TC-AI-012 — Two-Stage Prefilter, Scoring, Fallbacks & Caps
// ============================================================================

test('TC-AI-001: prefilter excludes same-type reports and self-reported items', () => {
  const source = makeReport({ id: 'rep_lost_1', type: 'lost', reporterUid: 'u_owner' });
  const sameType = makeReport({ id: 'rep_lost_2', type: 'lost', reporterUid: 'u_other' });
  const selfFound = makeReport({ id: 'rep_found_self', type: 'found', reporterUid: 'u_owner' });
  const validFound = makeReport({ id: 'rep_found_ok', type: 'found', reporterUid: 'u_finder' });

  const { shortlisted } = prefilterCandidateReports({
    sourceReport: source,
    oppositeReports: [sameType, selfFound, validFound],
  });
  assert.equal(shortlisted.length, 1);
  assert.equal(shortlisted[0].candidate.id, 'rep_found_ok');
});

test('TC-AI-002: prefilter prevents duplicate matches using existingMatchIds', () => {
  const source = makeReport({ id: 'rep_lost_1', type: 'lost', reporterUid: 'u_owner' });
  const found = makeReport({ id: 'rep_found_1', type: 'found', reporterUid: 'u_finder' });
  const dupId = buildDeterministicMatchId(source.id, found.id);

  const { shortlisted } = prefilterCandidateReports({
    sourceReport: source,
    oppositeReports: [found],
    existingMatchIds: new Set([dupId]),
  });
  assert.equal(shortlisted.length, 0);
});

test('TC-AI-003: prefilter filters out candidates beyond configured max geographic radius', () => {
  const source = makeReport({ id: 'rep_lost_1', latitude: 47.378, longitude: 8.54 });
  const farFound = makeReport({
    id: 'rep_found_far',
    type: 'found',
    reporterUid: 'u_finder',
    latitude: 46.2044, // Geneva (~224 km away)
    longitude: 6.1432,
  });

  const { shortlisted } = prefilterCandidateReports({
    sourceReport: source,
    oppositeReports: [farFound],
    maxRadiusMeters: 10000,
  });
  assert.equal(shortlisted.length, 0);
});

test('TC-AI-004: prefilter rejects impossible timeline (found >48h before item was lost)', () => {
  const source = makeReport({
    id: 'rep_lost_1',
    occurredAt: '2026-04-10T10:00:00.000Z',
  });
  const tooOldFound = makeReport({
    id: 'rep_found_old',
    type: 'found',
    reporterUid: 'u_finder',
    occurredAt: '2026-04-05T10:00:00.000Z',
  });

  const { shortlisted } = prefilterCandidateReports({
    sourceReport: source,
    oppositeReports: [tooOldFound],
  });
  assert.equal(shortlisted.length, 0);
});

test('TC-AI-005: evaluateCategoryCompatibility matches exact category, accepts Other, rejects unrelated', () => {
  assert.equal(evaluateCategoryCompatibility('Electronics', 'Electronics').compatible, true);
  assert.equal(evaluateCategoryCompatibility('Electronics', 'Other').compatible, true);
  assert.equal(evaluateCategoryCompatibility('Electronics', 'Documents & Keys').compatible, false);
});

test('TC-AI-006: prefilter rejects incompatible categories when text does not overlap', () => {
  const source = makeReport({
    id: 'rep_lost_1',
    category: 'Electronics',
    itemName: 'Silver Laptop Charger',
    description: 'USB-C 96W white power adapter brick.',
  });
  const incompatible = makeReport({
    id: 'rep_found_2',
    type: 'found',
    reporterUid: 'u_finder',
    category: 'Documents & Keys',
    itemName: 'Green Passport Holder',
    description: 'Stitched leather folder with brass key ring.',
  });
  const { shortlisted } = prefilterCandidateReports({
    sourceReport: source,
    oppositeReports: [incompatible],
  });
  assert.equal(shortlisted.length, 0);
});

test('TC-AI-007: weighted score formula enforces exact 35/30/20/15 weights and confidence bands', () => {
  const high = calculateWeightedMatchScore({
    visualScore: 90,
    descriptionScore: 80,
    locationScore: 80,
    temporalScore: 80,
  });
  assert.equal(high.overallScore, Math.round(90 * 0.35 + 80 * 0.3 + 80 * 0.2 + 80 * 0.15));
  assert.equal(high.confidenceLabel, 'High Match Confidence');

  const mod = calculateWeightedMatchScore({
    visualScore: 60,
    descriptionScore: 60,
    locationScore: 60,
    temporalScore: 60,
  });
  assert.equal(mod.confidenceLabel, 'Moderate Match Confidence');

  const low = calculateWeightedMatchScore({
    visualScore: 30,
    descriptionScore: 30,
    locationScore: 30,
    temporalScore: 30,
  });
  assert.equal(low.confidenceLabel, 'Low Match Confidence');
});

test('TC-AI-008: heuristic match scores strong Lost/Found pair above publication threshold (>=45)', () => {
  const lost = makeReport({ id: 'rep_lost_a', reporterUid: 'u_owner' });
  const found = makeReport({
    id: 'rep_found_a',
    type: 'found',
    reporterUid: 'u_finder',
    occurredAt: '2026-04-01T11:15:00.000Z',
  });
  const res = computeHeuristicMatch(lost, found);
  assert.ok(res.breakdown.overallScore >= 55);
  assert.ok(res.explanation.length > 20);
});

test('TC-AI-009: runMatchingAgent skips Gemini entirely when Stage 1 prefilter yields 0 candidates', async () => {
  const source = makeReport({ id: 'rep_lost_skip', reporterUid: 'u_owner' });
  const res = await runMatchingAgent({
    ownerUid: 'u_owner',
    sourceReport: source,
    oppositeReports: [],
  });
  assert.equal(res.matches.length, 0);
  assert.equal(res.prefilterStats.shortlistedCount, 0);
  assert.equal(res.prefilterStats.skippedGemini, true);
});

test('TC-AI-010: runMatchingAgent produces deterministic matchId and separated lifecycle statuses', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const lost = makeReport({ id: 'rep_lost_det', reporterUid: 'u_owner' });
    const found = makeReport({
      id: 'rep_found_det',
      type: 'found',
      reporterUid: 'u_finder',
      occurredAt: '2026-04-01T11:30:00.000Z',
    });
    const res = await runMatchingAgent({
      ownerUid: 'u_owner',
      sourceReport: lost,
      oppositeReports: [found],
    });
    assert.equal(res.matches.length, 1);
    assert.equal(res.matches[0].matchId, 'match_rep_lost_det_rep_found_det');
    assert.equal(res.matches[0].matchStatus, 'Potential Match');
    assert.equal(res.matches[0].recoveryLifecycleStatus, 'Pending Verification');
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('TC-AI-011: runMatchingAgent gracefully degrades to heuristic fallback when Gemini key is absent/unavailable', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const lost = makeReport({ id: 'rep_lost_fb', reporterUid: 'u_owner' });
    const found = makeReport({
      id: 'rep_found_fb',
      type: 'found',
      reporterUid: 'u_finder',
      occurredAt: '2026-04-01T11:00:00.000Z',
    });
    const res = await runMatchingAgent({
      ownerUid: 'u_owner',
      sourceReport: lost,
      oppositeReports: [found],
    });
    assert.equal(res.matches.length, 1);
    assert.ok(res.matches[0].breakdown.overallScore >= 45);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('TC-AI-012: missing-photo reports strictly cap visualScore at <=45', () => {
  const lostNoPhoto = makeReport({ id: 'rep_lost_np', imageUrl: '', visualFeatures: undefined });
  const foundNoPhoto = makeReport({
    id: 'rep_found_np',
    type: 'found',
    reporterUid: 'u_finder',
    imageUrl: '',
    visualFeatures: undefined,
    occurredAt: '2026-04-01T10:45:00.000Z',
  });
  const res = computeHeuristicMatch(lostNoPhoto, foundNoPhoto);
  assert.ok(
    res.breakdown.visualScore <= 45,
    `Expected visualScore <= 45 when photos missing, got ${res.breakdown.visualScore}`,
  );
});

// ============================================================================
// TC-NOT-001 .. TC-NOT-008 — Notifications, Deduplication & FCM Readiness
// ============================================================================

test('TC-NOT-001: match notification creates distinct records for BOTH Lost Item Owner and Verified Finder', () => {
  const res = runNotificationAgent({
    ownerUid: 'u_owner',
    senderUid: 'u_owner',
    recipientUids: ['u_owner', 'u_finder'],
    type: 'match_found',
    title: 'Potential Match (78% confidence)',
    message: 'A found item aligns with your lost report.',
    relatedMatchId: 'match_1',
    deterministic: true,
  });
  assert.equal(res.notifications.length, 2);
  const recipients = new Set(res.notifications.map((n) => n.recipientUid));
  assert.equal(recipients.has('u_owner'), true);
  assert.equal(recipients.has('u_finder'), true);
});

test('TC-NOT-002: deterministic notification IDs deduplicate repeated triggers for the same event & recipient', () => {
  const id1 = buildDeterministicNotificationId({
    type: 'match_found',
    matchId: 'match_1',
    recipientUid: 'u_owner',
  });
  const id2 = buildDeterministicNotificationId({
    type: 'match_found',
    matchId: 'match_1',
    recipientUid: 'u_owner',
  });
  assert.equal(id1, id2);
  assert.ok(id1.startsWith('ntf_'));
});

test('TC-NOT-003: runNotificationAgent deduplicates duplicate recipient UIDs in a single call', () => {
  const res = runNotificationAgent({
    ownerUid: 'u_owner',
    senderUid: 'u_owner',
    recipientUids: ['u_finder', 'u_finder'],
    type: 'contact_requested',
    title: 'Contact requested',
    message: 'Lost Item Owner requested private contact.',
    relatedMatchId: 'match_2',
    deterministic: true,
  });
  assert.equal(res.notifications.length, 1);
});

test('TC-NOT-004: notification agent supports contact_accepted and contact_declined event types', () => {
  const acc = runNotificationAgent({
    ownerUid: 'u_finder',
    senderUid: 'u_finder',
    recipientUids: ['u_owner'],
    type: 'contact_accepted',
    title: 'Contact request accepted',
    message: 'Verified Finder accepted your contact request.',
    relatedMatchId: 'match_3',
    deterministic: true,
  });
  const dec = runNotificationAgent({
    ownerUid: 'u_finder',
    senderUid: 'u_finder',
    recipientUids: ['u_owner'],
    type: 'contact_declined',
    title: 'Contact request declined',
    message: 'Verified Finder declined your contact request.',
    relatedMatchId: 'match_3',
    deterministic: true,
  });
  assert.equal(acc.notifications[0].type, 'contact_accepted');
  assert.equal(dec.notifications[0].type, 'contact_declined');
  assert.notEqual(acc.notifications[0].id, dec.notifications[0].id);
});

test('TC-NOT-005: notification titles and bodies are safely bounded', () => {
  const res = runNotificationAgent({
    ownerUid: 'u_owner',
    senderUid: 'u_owner',
    recipientUids: ['u_finder'],
    type: 'new_message',
    title: 'X'.repeat(200),
    message: 'Y'.repeat(500),
    relatedMatchId: 'match_4',
  });
  assert.ok(res.notifications[0].title.length <= 120);
  assert.ok(res.notifications[0].message.length <= 360);
});

test('TC-NOT-006: deterministic notification ID distinguishes separate handover confirmation roles via eventKey', () => {
  const finderKey = buildDeterministicNotificationId({
    type: 'handover_confirmed',
    matchId: 'match_5',
    recipientUid: 'u_owner',
    eventKey: 'finder',
  });
  const ownerKey = buildDeterministicNotificationId({
    type: 'handover_confirmed',
    matchId: 'match_5',
    recipientUid: 'u_finder',
    eventKey: 'owner',
  });
  assert.notEqual(finderKey, ownerKey);
});

test('TC-NOT-007: buildFcmPushPayload creates zero-PII push notification payloads with deep-link route', () => {
  const payload = buildFcmPushPayload(makeNotif({ type: 'match_found', relatedMatchId: 'match_99' }));
  assert.equal(payload.data.type, 'match_found');
  assert.equal(payload.data.relatedMatchId, 'match_99');
  assert.ok(payload.data.route.includes('view=matches'));
  assert.equal(JSON.stringify(payload).includes('@'), false);
});

test('TC-NOT-008: FCM push payload routes message/meeting events to Messages and recovery events to Recoveries', () => {
  const msgPush = buildFcmPushPayload(makeNotif({ type: 'new_message', relatedMatchId: 'match_100' }));
  const recPush = buildFcmPushPayload(makeNotif({ type: 'recovery_completed', relatedMatchId: 'match_100' }));
  assert.ok(msgPush.data.route.includes('view=messages'));
  assert.ok(recPush.data.route.includes('view=recovery'));
});
