import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRecoveryTimeline,
  calculateWeightedMatchScore,
  computeHeuristicMatch,
  createSanitizedAgentLog,
  evaluateLocationCompatibility,
  evaluateTemporalCompatibility,
  getFriendlyConfidenceInfo,
  getSubScoreLabel,
  normalizeVisualFeatures,
  validateImageFileMeta,
  validateRecoveryTransition,
  validateReportInput,
} from '../src/shared/engine';
import { sealPrivateRubric, unsealPrivateRubric, validateBase64Image } from '../server/security';
import type { ItemReport } from '../src/shared/types';

test('report validation accepts complete valid lost report and sanitizes whitespace', () => {
  const result = validateReportInput({
    type: 'lost',
    itemName: '  Leica M6  Rangefinder  ',
    category: 'Cameras & Optics',
    description: 'Matte black 35mm film camera with subtle brass patina on top plate.',
    location: 'Zurich Main Station Platform 7',
    occurredAt: '2026-12-07T14:15:00.000Z',
    privateCharacteristics: 'Engraved initials R.K. inside the baseplate.',
  });

  assert.equal(result.success, true);
  assert.equal(result.data?.itemName, 'Leica M6 Rangefinder');
  assert.deepEqual(result.errors, {});
});

test('report validation rejects empty or malformed required fields without silently substituting defaults', () => {
  const result = validateReportInput({
    type: 'found',
    itemName: 'A',
    category: 'Electronics',
    description: 'Too short',
    location: '',
    occurredAt: 'not-a-date',
    privateCharacteristics: 'abc',
  });

  assert.equal(result.success, false);
  assert.ok(result.errors.itemName);
  assert.ok(result.errors.description);
  assert.ok(result.errors.location);
  assert.ok(result.errors.occurredAt);
  assert.ok(result.errors.privateCharacteristics);
});

test('image upload validation restricts MIME types and 5 MB limit', () => {
  assert.equal(validateImageFileMeta({ type: 'image/jpeg', size: 1024 * 500 }).valid, true);
  assert.equal(validateImageFileMeta({ type: 'image/png', size: 1024 * 1200 }).valid, true);
  assert.equal(validateImageFileMeta({ type: 'image/webp', size: 1024 * 800 }).valid, true);

  assert.equal(validateImageFileMeta({ type: 'image/svg+xml', size: 1024 }).valid, false);
  assert.equal(validateImageFileMeta({ type: 'application/pdf', size: 1024 }).valid, false);
  assert.equal(validateImageFileMeta({ type: 'image/jpeg', size: 6 * 1024 * 1024 }).valid, false);
  assert.equal(validateImageFileMeta({ type: 'image/png', size: 0 }).valid, false);
});

test('image metadata extraction normalizes unclear and unbounded payloads safely', () => {
  const features = normalizeVisualFeatures({
    category: 'Cameras & Optics',
    primaryColor: 'Matte Black',
    secondaryColors: ['Brass', 'Grey', 'Silver', 'Bronze', 'Red', 'ExtraColorShouldBeTrimmed'],
    shape: 'Rectangular rangefinder',
    brand: 'Leica',
    visibleCharacteristics: Array.from({ length: 15 }, (_, i) => `Trait ${i + 1}`),
    clarity: 'unclear',
    summary: 'Low-light frame with limited detail.',
  });

  assert.equal(features.clarity, 'unclear');
  assert.equal(features.secondaryColors.length, 5);
  assert.equal(features.visibleCharacteristics.length, 10);
  assert.equal(features.primaryColor, 'Matte Black');
});

test('weighted match scoring enforces exact 35/30/20/15 weights and clamps out-of-range inputs', () => {
  // 80*0.35 (28) + 90*0.30 (27) + 100*0.20 (20) + 60*0.15 (9) = 84
  const score = calculateWeightedMatchScore({
    visualScore: 80,
    descriptionScore: 90,
    locationScore: 100,
    temporalScore: 60,
  });

  assert.equal(score.overallScore, 84);
  assert.equal(score.confidenceLabel, 'High Match Confidence');

  const clamped = calculateWeightedMatchScore({
    visualScore: 140,
    descriptionScore: -20,
    locationScore: 50,
    temporalScore: 50,
  });
  assert.equal(clamped.visualScore, 100);
  assert.equal(clamped.descriptionScore, 0);
  // 100*0.35 + 0*0.30 + 50*0.20 + 50*0.15 = 35 + 0 + 10 + 7.5 = 52.5 -> 53
  assert.equal(clamped.overallScore, 53);
  assert.equal(clamped.confidenceLabel, 'Moderate Match Confidence');
});

test('location and temporal compatibility reward plausible recovery timelines and penalize impossible ones', () => {
  const exactLoc = evaluateLocationCompatibility('Zurich Main Station', 'Zurich Main Station');
  const diffLoc = evaluateLocationCompatibility('Zurich Main Station', 'Geneva Airport Gate 4');
  assert.ok(exactLoc.score > diffLoc.score);

  const plausibleTime = evaluateTemporalCompatibility(
    '2026-12-07T10:00:00.000Z',
    '2026-12-07T12:30:00.000Z',
  );
  const impossibleTime = evaluateTemporalCompatibility(
    '2026-12-07T10:00:00.000Z',
    '2026-12-01T10:00:00.000Z',
  );
  assert.ok(plausibleTime.score >= 90);
  assert.ok(impossibleTime.score <= 25);
});

test('end-to-end heuristic matching ranks compatible lost/found pair higher than unrelated item', () => {
  const lost: ItemReport = {
    id: 'rep_lost_1',
    type: 'lost',
    reporterUid: 'u1',
    reporterName: 'Alice',
    itemName: 'Brushed Steel Mechanical Chronograph',
    description: 'Stainless steel chronograph watch with slate dial and stitched cognac leather strap.',
    category: 'Watches & Jewelry',
    location: 'Terminal B Gate 14 Lounge',
    occurredAt: '2026-12-07T09:00:00.000Z',
    imageUrl: '',
    hasPrivateCharacteristics: true,
    status: 'open',
    createdAt: '2026-12-07T09:30:00.000Z',
    updatedAt: '2026-12-07T09:30:00.000Z',
  };

  const matchingFound: ItemReport = {
    ...lost,
    id: 'rep_found_1',
    type: 'found',
    reporterUid: 'u2',
    reporterName: 'Desk',
    itemName: 'Steel Chronograph Watch Cognac Strap',
    description: 'Mechanical stainless steel chronograph with slate grey dial and cognac leather strap.',
    location: 'Terminal B Gate 14 Security Desk',
    occurredAt: '2026-12-07T10:15:00.000Z',
  };

  const unrelatedFound: ItemReport = {
    ...lost,
    id: 'rep_found_2',
    type: 'found',
    reporterUid: 'u3',
    reporterName: 'Desk',
    itemName: 'Red Canvas Umbrella',
    description: 'Compact folding red travel umbrella with wooden hook handle.',
    category: 'Accessories',
    location: 'South Bus Depot',
    occurredAt: '2026-12-01T08:00:00.000Z',
  };

  const goodMatch = computeHeuristicMatch(lost, matchingFound);
  const badMatch = computeHeuristicMatch(lost, unrelatedFound);

  assert.ok(goodMatch.breakdown.overallScore >= 70);
  assert.ok(badMatch.breakdown.overallScore < 30);
  assert.ok(goodMatch.explanation.includes('never establishes ownership'));
});

test('ownership verification rubric sealing encrypts private details and rejects tampering', () => {
  const secret = 'Engraved serial 9942-ZK inside lid';
  const questions = ['What text is engraved inside the lid?'];

  const sealed = sealPrivateRubric({ privateCharacteristics: secret, questions });
  assert.equal(sealed.includes('9942-ZK'), false);

  const unsealed = unsealPrivateRubric(sealed);
  assert.deepEqual(unsealed, { privateCharacteristics: secret, questions });

  // Tamper with ciphertext
  const tampered = sealed.slice(0, -4) + 'AAAA';
  assert.equal(unsealPrivateRubric(tampered), null);
});

test('sanitized agent logging redacts private identifying strings', () => {
  const log = createSanitizedAgentLog({
    id: 'log_1',
    ownerUid: 'u1',
    agent: 'VERIFICATION_AGENT',
    action: 'evaluate_claimant_answers',
    status: 'completed',
    summary: 'Checked submission mentioning 9942-ZK against private vault.',
    relatedId: 'match_1',
    durationMs: 120,
    sensitiveStringsToRedact: ['9942-ZK'],
  });

  assert.equal(log.summary.includes('9942-ZK'), false);
  assert.equal(log.summary.includes('[REDACTED]'), true);
});

test('recovery status state machine enforces valid progression, verification, human confirmation, and terminal locks', () => {
  // Valid initial step
  assert.equal(
    validateRecoveryTransition({
      currentStatus: 'Potential Match',
      nextStatus: 'Verification Pending',
      verificationStatus: 'unverified',
    }).allowed,
    true,
  );

  // Reject skipping straight from Potential Match -> Recovered
  assert.equal(
    validateRecoveryTransition({
      currentStatus: 'Potential Match',
      nextStatus: 'Recovered',
      verificationStatus: 'verified',
      humanConfirmedBy: 'Officer Chen',
    }).allowed,
    false,
  );

  // Reject Ownership Verified when AI/verification status is not verified
  assert.equal(
    validateRecoveryTransition({
      currentStatus: 'Verification Pending',
      nextStatus: 'Ownership Verified',
      verificationStatus: 'pending',
    }).allowed,
    false,
  );

  // Reject Recovered without explicit human confirmation
  assert.equal(
    validateRecoveryTransition({
      currentStatus: 'Ready for Collection',
      nextStatus: 'Recovered',
      verificationStatus: 'verified',
      humanConfirmedBy: '',
    }).allowed,
    false,
  );

  // Allow Recovered with verified ownership + human confirmation
  assert.equal(
    validateRecoveryTransition({
      currentStatus: 'Ready for Collection',
      nextStatus: 'Recovered',
      verificationStatus: 'verified',
      humanConfirmedBy: 'Station Desk Officer',
    }).allowed,
    true,
  );

  // Terminal state lock on Recovered and Rejected
  assert.equal(
    validateRecoveryTransition({
      currentStatus: 'Recovered',
      nextStatus: 'Ready for Collection',
      verificationStatus: 'verified',
      humanConfirmedBy: 'Station Desk Officer',
    }).allowed,
    false,
  );
  assert.equal(
    validateRecoveryTransition({
      currentStatus: 'Rejected',
      nextStatus: 'Potential Match',
      verificationStatus: 'rejected',
    }).allowed,
    false,
  );
});

test('server base64 image validator accepts valid PNG magic bytes and rejects fake payloads or unsupported MIME types', () => {
  // Valid 1x1 transparent PNG
  const validPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const spoofedPngBase64 = Buffer.from('fake-png-bytes-for-test').toString('base64');

  assert.equal(validateBase64Image(`data:image/png;base64,${validPngBase64}`, 'image/png').valid, true);
  assert.equal(validateBase64Image(`data:image/png;base64,${spoofedPngBase64}`, 'image/png').valid, false);
  assert.equal(validateBase64Image('not@@@valid!!!', 'image/png').valid, false);
  assert.equal(validateBase64Image(validPngBase64, 'image/gif').valid, false);
});

test('optional private identifying characteristics allow empty input while still rejecting malformed short fragments', () => {
  const withoutPrivate = validateReportInput({
    type: 'found',
    itemName: 'Silver Over-Ear Headphones',
    category: 'Audio & Wearables',
    description: 'Brushed aluminum wireless headphones with taupe ear cushions found on table.',
    location: 'Odeon Corner Cafe',
    occurredAt: '2026-12-07T10:00:00.000Z',
    privateCharacteristics: '',
  });
  assert.equal(withoutPrivate.success, true);
  assert.equal(withoutPrivate.data?.privateCharacteristics, '');

  const tooShortPrivate = validateReportInput({
    type: 'found',
    itemName: 'Silver Over-Ear Headphones',
    category: 'Audio & Wearables',
    description: 'Brushed aluminum wireless headphones with taupe ear cushions found on table.',
    location: 'Odeon Corner Cafe',
    occurredAt: '2026-12-07T10:00:00.000Z',
    privateCharacteristics: 'ab',
  });
  assert.equal(tooShortPrivate.success, false);
  assert.ok(tooShortPrivate.errors.privateCharacteristics);
});

test('understandable confidence and sub-score labels map cleanly across tiers', () => {
  assert.equal(getFriendlyConfidenceInfo(92).label, 'Strong Match');
  assert.equal(getFriendlyConfidenceInfo(65).label, 'Likely Match');
  assert.equal(getFriendlyConfidenceInfo(45).label, 'Possible Match');
  assert.equal(getSubScoreLabel(88), 'Very High');
  assert.equal(getSubScoreLabel(65), 'High');
  assert.equal(getSubScoreLabel(45), 'Moderate');
  assert.equal(getSubScoreLabel(20), 'Low');
});

test('6-stage visual recovery timeline accurately reflects every workflow state and human review gate', () => {
  const verificationStage = buildRecoveryTimeline({
    recoveryStatus: 'Verification Pending',
    verificationStatus: 'pending',
  });
  assert.equal(verificationStage.stages.length, 6);
  assert.equal(verificationStage.currentStageLabel, 'Ownership Verification');
  assert.equal(verificationStage.stages[0].state, 'completed');
  assert.equal(verificationStage.stages[2].state, 'current');

  const humanReviewStage = buildRecoveryTimeline({
    recoveryStatus: 'Ownership Verified',
    verificationStatus: 'verified',
    humanConfirmedBy: 'Desk Officer',
  });
  assert.equal(humanReviewStage.currentStageLabel, 'Human Review');
  assert.equal(humanReviewStage.stages[3].state, 'current');

  const handoverApprovedStage = buildRecoveryTimeline({
    recoveryStatus: 'Ready for Collection',
    verificationStatus: 'verified',
    humanConfirmedBy: 'Desk Officer',
  });
  assert.equal(handoverApprovedStage.currentStageLabel, 'Handover Approved');
  assert.equal(handoverApprovedStage.stages[4].state, 'current');

  const recoveredStage = buildRecoveryTimeline({
    recoveryStatus: 'Recovered',
    verificationStatus: 'verified',
    humanConfirmedBy: 'Desk Officer',
  });
  assert.equal(recoveredStage.currentStageLabel, 'Successfully Recovered');
  assert.equal(recoveredStage.isCompleted, true);
  assert.equal(recoveredStage.stages.every((s) => s.state === 'completed'), true);
});

