import { z } from 'zod';
import {
  calculateDistanceMeters,
  coarsenCoordinatesForPrivacy,
  formatApproximateDistance,
  isValidCoordinates,
  PROGRESSIVE_SEARCH_RADII,
  SEARCH_RADII_METERS,
} from './geo';
import {
  CONTACT_REQUEST_STATUSES,
  CONVERSATION_LIFECYCLE_STATUSES,
  MATCH_LIFECYCLE_STATUSES,
  RECOVERY_LIFECYCLE_STATUSES,
  REPORT_CATEGORIES,
  RECOVERY_STATUSES,
  SAFETY_REPORT_REASONS,
  type AgentLog,
  type AgentLogStatus,
  type AgentName,
  type ConfidenceLabel,
  type ContactRequestResponseAction,
  type ContactRequestStatus,
  type ConversationLifecycleStatus,
  type FinderVerificationAction,
  type ItemReport,
  type LocationType,
  type MatchLifecycleStatus,
  type MatchRecord,
  type MatchScoreBreakdown,
  type MeetingActionType,
  type MeetingProposal,
  type NotificationItem,
  type NotificationType,
  type ParticipantRole,
  type RecoveryLifecycleStatus,
  type RecoveryStatus,
  type ReportCategory,
  type ReportFormInput,
  type SafetyReportReason,
  type VerificationStatus,
  type VisualFeatures,
} from './types';

// Exact scoring weights defined by specification:
// Visual 35%, Description 30%, Location 20%, Temporal 15%
export const MATCH_WEIGHTS = {
  visual: 0.35,
  description: 0.3,
  location: 0.2,
  temporal: 0.15,
} as const;

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
] as const;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_IMAGES_PER_REPORT = 4;
export const MAX_CHAT_MESSAGE_LENGTH = 1000;
export const MAX_SHARED_CONTACT_LENGTH = 160;

export const SAFE_MEETING_SUGGESTIONS: readonly string[] = [
  'Campus Security & Lost Property Desk',
  'Main Library Information Counter',
  'Student Union Front Reception',
  'Transit Station Concourse Lost Property Desk',
  'Main Building Ground Floor Security Lobby',
] as const;

export const FINDER_QUESTION_PROMPTS: readonly string[] = [
  'Can you describe any distinct sticker, scratch, engraving, or marking not shown in the listing?',
  'What item or accessory was inside or attached when you last had it?',
  'Can you confirm a specific brand/model detail, wallpaper, or interior color?',
  'Roughly what time and exact spot did you realize it was missing?',
] as const;

export function normalizeImageMimeType(
  mimeType: string,
): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  const lower = mimeType.trim().toLowerCase();
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'image/jpeg';
  if (lower === 'image/png') return 'image/png';
  if (lower === 'image/webp') return 'image/webp';
  return null;
}

export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function sanitizeText(input: string, maxLength: number): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeChatMessage(input: string): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_CHAT_MESSAGE_LENGTH);
}

/**
 * Generates deterministic notification IDs for deduplicated events (e.g., match_found,
 * contact_requested, ownership_confirmed, recovery_completed) so duplicate notifications
 * are prevented across retries and reloads.
 */
export function buildDeterministicNotificationId(params: {
  type: NotificationType;
  matchId: string;
  recipientUid: string;
  eventKey?: string;
}): string {
  const cleanMatch = params.matchId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const cleanUid = params.recipientUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28);
  const cleanEvent = params.eventKey
    ? `_${params.eventKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20)}`
    : '';
  return `ntf_${params.type}_${cleanMatch}_${cleanUid}${cleanEvent}`.slice(0, 124);
}

/**
 * Resolves a participant's role inside a match without ever exposing real names, emails, or UIDs.
 */
export function getParticipantRole(
  uid: string,
  match: Pick<MatchRecord, 'lostOwnerUid' | 'foundOwnerUid'>,
): ParticipantRole | null {
  if (uid === match.lostOwnerUid) return 'owner';
  if (uid === match.foundOwnerUid) return 'finder';
  return null;
}

export function getAnonymousRoleLabel(role: ParticipantRole, isSelf = false): string {
  if (role === 'owner') {
    return isSelf ? 'You (Lost Item Owner)' : 'Lost Item Owner';
  }
  return isSelf ? 'You (Verified Finder)' : 'Verified Finder';
}

export function getCounterpartAnonymousLabel(
  viewerUid: string,
  match: Pick<MatchRecord, 'lostOwnerUid' | 'foundOwnerUid'>,
): string {
  const role = getParticipantRole(viewerUid, match);
  if (role === 'owner') return 'Verified Finder';
  if (role === 'finder') return 'Lost Item Owner';
  return 'Match Participant';
}

export function isRecoveredStatus(status: RecoveryStatus): boolean {
  return status === 'Successfully Recovered' || status === 'Recovered';
}

export function isRejectedOrCancelledStatus(status: RecoveryStatus): boolean {
  return status === 'Match Rejected' || status === 'Cancelled' || status === 'Rejected';
}

export function isTerminalRecoveryStatus(status: RecoveryStatus): boolean {
  return isRecoveredStatus(status) || isRejectedOrCancelledStatus(status);
}

export function isOwnershipConfirmedStatus(status: RecoveryStatus): boolean {
  return (
    status === 'Ownership Confirmed' ||
    status === 'Meeting Proposed' ||
    status === 'Meeting Confirmed' ||
    status === 'Awaiting Handover' ||
    status === 'Successfully Recovered' ||
    status === 'Ownership Verified' ||
    status === 'Ready for Collection' ||
    status === 'Recovered'
  );
}

export const reportInputSchema = z.object({
  type: z.enum(['lost', 'found']),
  itemName: z
    .string()
    .trim()
    .min(2, 'Item name must be at least 2 characters.')
    .max(120, 'Item name cannot exceed 120 characters.'),
  description: z
    .string()
    .trim()
    .min(10, 'Description must be at least 10 characters with concrete details.')
    .max(1500, 'Description cannot exceed 1500 characters.'),
  category: z.enum(REPORT_CATEGORIES as unknown as [string, ...string[]]),
  location: z
    .string()
    .trim()
    .min(2, 'Location must be at least 2 characters.')
    .max(200, 'Location cannot exceed 200 characters.'),
  occurredAt: z
    .string()
    .trim()
    .min(4, 'Date and time are required.')
    .max(40, 'Invalid date/time format.')
    .refine((val) => !Number.isNaN(Date.parse(val)), 'Please enter a valid date and time.'),
  privateCharacteristics: z
    .string()
    .trim()
    .max(1000, 'Private identifying details cannot exceed 1000 characters.')
    .refine(
      (val) => val.length === 0 || val.length >= 5,
      'If provided, enter at least 5 characters so private verification questions can be generated.',
    )
    .optional()
    .default(''),
  imageUrl: z.string().max(1000).optional(),
});

export function validateReportInput(input: unknown): {
  success: boolean;
  data?: ReportFormInput;
  errors: Record<string, string>;
} {
  const parsed = reportInputSchema.safeParse(input);
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? 'form');
      if (!errors[key]) {
        errors[key] = issue.message;
      }
    }
    return { success: false, errors };
  }

  return {
    success: true,
    data: {
      type: parsed.data.type,
      itemName: sanitizeText(parsed.data.itemName, 120),
      description: sanitizeText(parsed.data.description, 1500),
      category: parsed.data.category as ReportFormInput['category'],
      location: sanitizeText(parsed.data.location, 200),
      occurredAt: parsed.data.occurredAt,
      privateCharacteristics: sanitizeText(parsed.data.privateCharacteristics ?? '', 1000),
      imageUrl: parsed.data.imageUrl ?? '',
    },
    errors: {},
  };
}

export function validateImageFileMeta(file: {
  type: string;
  size: number;
  name?: string;
}): { valid: boolean; error?: string } {
  const normalizedMime = normalizeImageMimeType(file.type || '');
  if (!normalizedMime) {
    return {
      valid: false,
      error: 'Unsupported image format. Please upload a JPEG, JPG, PNG, or WebP photograph.',
    };
  }
  if (file.size <= 0) {
    return { valid: false, error: 'Image file appears to be empty.' };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return {
      valid: false,
      error: 'Image exceeds the 5 MB upload limit. Please select a smaller photograph.',
    };
  }
  return { valid: true };
}

export function validateImageFilesBatch(
  files: Array<{ type: string; size: number; name?: string }>,
): { valid: boolean; error?: string } {
  if (files.length === 0) {
    return { valid: false, error: 'Please select at least one photograph to upload.' };
  }
  if (files.length > MAX_IMAGES_PER_REPORT) {
    return {
      valid: false,
      error: `You can upload a maximum of ${MAX_IMAGES_PER_REPORT} photographs per report.`,
    };
  }
  for (const file of files) {
    const check = validateImageFileMeta(file);
    if (!check.valid) return check;
  }
  return { valid: true };
}

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function getConfidenceLabel(overallScore: number): ConfidenceLabel {
  if (overallScore >= 75) return 'High Match Confidence';
  if (overallScore >= 50) return 'Moderate Match Confidence';
  return 'Low Match Confidence';
}

export function calculateWeightedMatchScore(components: {
  visualScore: number;
  descriptionScore: number;
  locationScore: number;
  temporalScore: number;
}): MatchScoreBreakdown {
  const visualScore = clampScore(components.visualScore);
  const descriptionScore = clampScore(components.descriptionScore);
  const locationScore = clampScore(components.locationScore);
  const temporalScore = clampScore(components.temporalScore);

  const overallScore = clampScore(
    visualScore * MATCH_WEIGHTS.visual +
      descriptionScore * MATCH_WEIGHTS.description +
      locationScore * MATCH_WEIGHTS.location +
      temporalScore * MATCH_WEIGHTS.temporal,
  );

  return {
    visualScore,
    descriptionScore,
    locationScore,
    temporalScore,
    overallScore,
    confidenceLabel: getConfidenceLabel(overallScore),
  };
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'near',
  'from',
  'that',
  'this',
  'have',
  'been',
  'was',
  'were',
  'into',
  'onto',
  'left',
  'lost',
  'found',
  'item',
  'around',
  'inside',
  'outside',
  'very',
]);

export function tokenizeText(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
  return new Set(tokens);
}

export function computeTokenOverlapScore(a: string, b: string): number {
  const setA = tokenizeText(a);
  const setB = tokenizeText(b);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }

  const union = setA.size + setB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const containment = intersection / Math.min(setA.size, setB.size);
  return clampScore((jaccard * 0.55 + containment * 0.45) * 100);
}

export function evaluateLocationCompatibility(
  lostLocation: string,
  foundLocation: string,
): { score: number; summary: string } {
  const normLost = lostLocation.trim().toLowerCase();
  const normFound = foundLocation.trim().toLowerCase();

  if (!normLost || !normFound) {
    return { score: 0, summary: 'Insufficient location metadata to determine proximity.' };
  }

  if (normLost === normFound) {
    return { score: 98, summary: `Exact location match at ${foundLocation}.` };
  }

  const overlap = computeTokenOverlapScore(lostLocation, foundLocation);
  if (overlap >= 60) {
    return {
      score: Math.min(92, Math.max(76, overlap + 15)),
      summary: `Strong location overlap between "${lostLocation}" and "${foundLocation}".`,
    };
  }
  if (overlap >= 25) {
    return {
      score: Math.max(48, overlap + 20),
      summary: `Partial area alignment between "${lostLocation}" and "${foundLocation}".`,
    };
  }
  return {
    score: Math.max(12, overlap),
    summary: `Distinct reported locations ("${lostLocation}" vs. "${foundLocation}"); transit transfer possible.`,
  };
}

export function evaluateTemporalCompatibility(
  lostOccurredAt: string,
  foundOccurredAt: string,
): { score: number; summary: string } {
  const lostMs = Date.parse(lostOccurredAt);
  const foundMs = Date.parse(foundOccurredAt);

  if (Number.isNaN(lostMs) || Number.isNaN(foundMs)) {
    return { score: 40, summary: 'Approximate timestamps could not be parsed cleanly.' };
  }

  const diffHours = (foundMs - lostMs) / (1000 * 60 * 60);

  if (diffHours < -6) {
    const absHours = Math.round(Math.abs(diffHours));
    return {
      score: absHours > 72 ? 5 : 22,
      summary: `Found timestamp precedes reported loss time by ~${absHours}h; check clock or recall accuracy.`,
    };
  }

  if (diffHours < 0) {
    return {
      score: 86,
      summary: `Timestamps align within ${Math.round(Math.abs(diffHours))}h recall margin.`,
    };
  }

  if (diffHours <= 6) {
    return {
      score: 96,
      summary: `Found within ${Math.max(1, Math.round(diffHours))}h after reported loss.`,
    };
  }
  if (diffHours <= 24) {
    return {
      score: 88,
      summary: `Found within ${Math.round(diffHours)}h (same 24-hour window) after reported loss.`,
    };
  }
  if (diffHours <= 72) {
    return {
      score: 72,
      summary: `Found ${Math.round(diffHours / 24)} day(s) after reported loss.`,
    };
  }
  if (diffHours <= 168) {
    return {
      score: 52,
      summary: `Found within the same week (${Math.round(diffHours / 24)} days later).`,
    };
  }
  return {
    score: 25,
    summary: `Found ${Math.round(diffHours / 24)} days after reported loss.`,
  };
}

export function evaluateVisualCompatibility(
  lostReport: Pick<ItemReport, 'category' | 'itemName' | 'description' | 'visualFeatures'>,
  foundReport: Pick<ItemReport, 'category' | 'itemName' | 'description' | 'visualFeatures'>,
): { score: number; matchedTraits: string[] } {
  const matchedTraits: string[] = [];
  let score = 0;

  if (lostReport.category === foundReport.category) {
    score += 32;
    matchedTraits.push(`Category: ${lostReport.category}`);
  }

  const vfA = lostReport.visualFeatures;
  const vfB = foundReport.visualFeatures;

  if (vfA && vfB) {
    if (
      vfA.primaryColor &&
      vfB.primaryColor &&
      (vfA.primaryColor.toLowerCase().includes(vfB.primaryColor.toLowerCase()) ||
        vfB.primaryColor.toLowerCase().includes(vfA.primaryColor.toLowerCase()))
    ) {
      score += 24;
      matchedTraits.push(`Primary finish: ${vfB.primaryColor}`);
    }

    if (
      vfA.brand &&
      vfB.brand &&
      vfA.brand.toLowerCase() !== 'unknown' &&
      vfB.brand.toLowerCase() !== 'unknown' &&
      (vfA.brand.toLowerCase().includes(vfB.brand.toLowerCase()) ||
        vfB.brand.toLowerCase().includes(vfA.brand.toLowerCase()))
    ) {
      score += 22;
      matchedTraits.push(`Maker / Brand: ${vfB.brand}`);
    }

    if (
      vfA.shape &&
      vfB.shape &&
      computeTokenOverlapScore(vfA.shape, vfB.shape) >= 30
    ) {
      score += 10;
      matchedTraits.push(`Form factor: ${vfB.shape}`);
    }

    const traitsOverlap = computeTokenOverlapScore(
      [...vfA.visibleCharacteristics, vfA.summary].join(' '),
      [...vfB.visibleCharacteristics, vfB.summary].join(' '),
    );
    score += Math.round(traitsOverlap * 0.22);
    if (traitsOverlap >= 30) {
      matchedTraits.push('Visible wear & surface traits aligned');
    }
  } else {
    // Missing photographs on one or both reports: keep visual score conservative
    // so text alone never produces false high visual confidence (TC-AI-012).
    const textVisualOverlap = computeTokenOverlapScore(
      `${lostReport.itemName} ${lostReport.description}`,
      `${foundReport.itemName} ${foundReport.description}`,
    );
    score = Math.min(45, score + Math.round(textVisualOverlap * 0.25));
    if (textVisualOverlap >= 35) {
      matchedTraits.push('Visual attributes described consistently (no photo confirmation)');
    }
  }

  return {
    score: clampScore(score),
    matchedTraits: matchedTraits.slice(0, 6),
  };
}

/**
 * Generates a deterministic match ID for any (lostReportId, foundReportId) pair
 * to guarantee duplicate matches can never be created for the same pair.
 */
export function buildDeterministicMatchId(
  lostReportId: string,
  foundReportId: string,
): string {
  const cleanLost = lostReportId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 52);
  const cleanFound = foundReportId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 52);
  return `match_${cleanLost}_${cleanFound}`.slice(0, 120);
}

/**
 * Evaluates location compatibility combining geohash/Haversine geographic proximity
 * (when coordinates are present) with textual venue overlap, without ever exposing
 * exact private coordinates in the human-readable summary.
 */
export function evaluateGeographicLocationCompatibility(
  lostReport: Pick<ItemReport, 'location' | 'locationName' | 'latitude' | 'longitude' | 'geohash'>,
  foundReport: Pick<ItemReport, 'location' | 'locationName' | 'latitude' | 'longitude' | 'geohash'>,
): { score: number; distanceMeters?: number; summary: string } {
  const lostLabel = lostReport.locationName || lostReport.location;
  const foundLabel = foundReport.locationName || foundReport.location;
  const textLoc = evaluateLocationCompatibility(lostLabel, foundLabel);

  const hasCoords =
    isValidCoordinates(lostReport.latitude, lostReport.longitude) &&
    isValidCoordinates(foundReport.latitude, foundReport.longitude);

  if (!hasCoords) {
    return textLoc;
  }

  const distanceMeters = calculateDistanceMeters(
    { latitude: lostReport.latitude!, longitude: lostReport.longitude! },
    { latitude: foundReport.latitude!, longitude: foundReport.longitude! },
  );

  let geoScore = 15;
  if (distanceMeters <= SEARCH_RADII_METERS.venue) {
    geoScore = 96;
  } else if (distanceMeters <= SEARCH_RADII_METERS.nearby) {
    geoScore = 82;
  } else if (distanceMeters <= SEARCH_RADII_METERS.city) {
    geoScore = 62;
  } else if (distanceMeters <= 25_000) {
    geoScore = 34;
  } else {
    geoScore = 10;
  }

  const blendedScore = clampScore(geoScore * 0.7 + textLoc.score * 0.3);
  const approxDistance = formatApproximateDistance(distanceMeters);
  return {
    score: blendedScore,
    distanceMeters,
    summary: `${approxDistance} between reported areas ("${lostLabel}" and "${foundLabel}").`,
  };
}

const RELATED_CATEGORY_GROUPS: ReadonlyArray<ReadonlySet<ReportCategory>> = [
  new Set<ReportCategory>(['Electronics', 'Audio & Wearables', 'Cameras & Optics']),
  new Set<ReportCategory>(['Watches & Jewelry', 'Accessories']),
  new Set<ReportCategory>(['Bags & Luggage', 'Accessories']),
  new Set<ReportCategory>(['Documents & Keys', 'Accessories']),
];

export function evaluateCategoryCompatibility(
  categoryA: ReportCategory,
  categoryB: ReportCategory,
): { compatible: boolean; score: number } {
  if (categoryA === categoryB) return { compatible: true, score: 100 };
  if (categoryA === 'Other' || categoryB === 'Other') return { compatible: true, score: 50 };
  for (const group of RELATED_CATEGORY_GROUPS) {
    if (group.has(categoryA) && group.has(categoryB)) {
      return { compatible: true, score: 65 };
    }
  }
  return { compatible: false, score: 0 };
}

export interface PrefilteredCandidate {
  candidate: ItemReport;
  lost: ItemReport;
  found: ItemReport;
  matchId: string;
  locationScore: number;
  locationSummary: string;
  distanceMeters?: number;
  searchRadiusMeters?: number;
  temporalScore: number;
  temporalSummary: string;
  categoryScore: number;
  cheapPreScore: number;
}

/**
 * Two-stage matching prefilter: runs inexpensive geographic, category, temporal,
 * and lexical filtering BEFORE invoking Gemini so AI is never called unnecessarily.
 * Supports progressive configurable search radii (500m -> 2km -> 10km) as initial
 * search settings rather than hard walls, plus duplicate match prevention.
 */
export function prefilterCandidateReports(params: {
  sourceReport: ItemReport;
  oppositeReports: ItemReport[];
  existingMatchIds?: Iterable<string>;
  maxRadiusMeters?: number;
  allowProgressiveRadiusExpansion?: boolean;
  maxShortlist?: number;
  minPreScore?: number;
}): {
  shortlisted: PrefilteredCandidate[];
  effectiveRadiusMeters: number;
  excludedByRadius: number;
  excludedByCategory: number;
  excludedByTimeline: number;
  excludedAsDuplicate: number;
} {
  const existingSet = new Set(params.existingMatchIds ?? []);
  const maxShortlist = Math.max(1, Math.min(12, params.maxShortlist ?? 6));
  const minPreScore = params.minPreScore ?? 22;
  const sourceHasCoords = isValidCoordinates(
    params.sourceReport.latitude,
    params.sourceReport.longitude,
  );

  const radiiToTry =
    typeof params.maxRadiusMeters === 'number' && params.maxRadiusMeters > 0
      ? [params.maxRadiusMeters]
      : params.allowProgressiveRadiusExpansion === false
      ? [SEARCH_RADII_METERS.city]
      : [...PROGRESSIVE_SEARCH_RADII];

  let excludedByRadius = 0;
  let excludedByCategory = 0;
  let excludedByTimeline = 0;
  let excludedAsDuplicate = 0;
  let effectiveRadiusMeters = radiiToTry[radiiToTry.length - 1];
  let shortlisted: PrefilteredCandidate[] = [];

  for (const radiusMeters of radiiToTry) {
    effectiveRadiusMeters = radiusMeters;
    excludedByRadius = 0;
    excludedByCategory = 0;
    excludedByTimeline = 0;
    excludedAsDuplicate = 0;
    const roundCandidates: PrefilteredCandidate[] = [];

    for (const candidate of params.oppositeReports) {
      if (
        candidate.type === params.sourceReport.type ||
        candidate.id === params.sourceReport.id ||
        candidate.reporterUid === params.sourceReport.reporterUid
      ) {
        continue;
      }
      if (candidate.status === 'recovered' || candidate.status === 'closed') {
        continue;
      }

      const lost = params.sourceReport.type === 'lost' ? params.sourceReport : candidate;
      const found = params.sourceReport.type === 'found' ? params.sourceReport : candidate;
      const matchId = buildDeterministicMatchId(lost.id, found.id);

      if (existingSet.has(matchId)) {
        excludedAsDuplicate += 1;
        continue;
      }

      const catCheck = evaluateCategoryCompatibility(lost.category, found.category);
      if (!catCheck.compatible) {
        excludedByCategory += 1;
        continue;
      }

      const geoLoc = evaluateGeographicLocationCompatibility(lost, found);
      if (sourceHasCoords && typeof geoLoc.distanceMeters === 'number') {
        if (geoLoc.distanceMeters > radiusMeters) {
          excludedByRadius += 1;
          continue;
        }
      }

      const temporal = evaluateTemporalCompatibility(lost.occurredAt, found.occurredAt);
      if (temporal.score <= 10) {
        excludedByTimeline += 1;
        continue;
      }

      const textScore = computeTokenOverlapScore(
        `${lost.itemName} ${lost.description}`,
        `${found.itemName} ${found.description}`,
      );
      const cheapPreScore = clampScore(
        catCheck.score * 0.25 +
          textScore * 0.35 +
          geoLoc.score * 0.25 +
          temporal.score * 0.15,
      );

      if (cheapPreScore < minPreScore) continue;

      roundCandidates.push({
        candidate,
        lost,
        found,
        matchId,
        locationScore: geoLoc.score,
        locationSummary: geoLoc.summary,
        distanceMeters: geoLoc.distanceMeters,
        searchRadiusMeters: radiusMeters,
        temporalScore: temporal.score,
        temporalSummary: temporal.summary,
        categoryScore: catCheck.score,
        cheapPreScore,
      });
    }

    roundCandidates.sort((a, b) => b.cheapPreScore - a.cheapPreScore);
    shortlisted = roundCandidates.slice(0, maxShortlist);
    if (shortlisted.length > 0) {
      break;
    }
  }

  return {
    shortlisted,
    effectiveRadiusMeters,
    excludedByRadius,
    excludedByCategory,
    excludedByTimeline,
    excludedAsDuplicate,
  };
}

/**
 * Strips personally identifiable details and coarsens exact coordinates when a report
 * is viewed by another user (never exposes email, phone, real name, or exact GPS pin).
 */
export function sanitizeReportForViewer(
  report: ItemReport,
  viewerUid: string | null,
): ItemReport {
  const isOwner = Boolean(viewerUid && viewerUid === report.reporterUid);
  const baseSafeDescription = report.description
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[private]')
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[private]');

  if (isOwner) {
    return report;
  }

  const coarsened =
    isValidCoordinates(report.latitude, report.longitude)
      ? coarsenCoordinatesForPrivacy(report.latitude!, report.longitude!)
      : null;

  return {
    ...report,
    reporterName: report.type === 'lost' ? 'Lost Item Owner' : 'Verified Finder',
    description: baseSafeDescription,
    latitude: coarsened ? coarsened.latitude : undefined,
    longitude: coarsened ? coarsened.longitude : undefined,
    geohash: coarsened ? coarsened.geohash : report.geohash,
  };
}

export function computeHeuristicMatch(
  lostReport: ItemReport,
  foundReport: ItemReport,
): {
  breakdown: MatchScoreBreakdown;
  matchingCharacteristics: string[];
  locationCompatibility: string;
  timeCompatibility: string;
  distanceMeters?: number;
  explanation: string;
} {
  const visual = evaluateVisualCompatibility(lostReport, foundReport);
  const descriptionScore = computeTokenOverlapScore(
    `${lostReport.itemName} ${lostReport.description}`,
    `${foundReport.itemName} ${foundReport.description}`,
  );
  const loc = evaluateGeographicLocationCompatibility(lostReport, foundReport);
  const temporal = evaluateTemporalCompatibility(lostReport.occurredAt, foundReport.occurredAt);

  const breakdown = calculateWeightedMatchScore({
    visualScore: visual.score,
    descriptionScore,
    locationScore: loc.score,
    temporalScore: temporal.score,
  });

  const matchingCharacteristics = [...visual.matchedTraits];
  if (descriptionScore >= 40) {
    matchingCharacteristics.push('Consistent descriptive terminology');
  }
  if (loc.score >= 65) {
    matchingCharacteristics.push(`Compatible location (${foundReport.locationName || foundReport.location})`);
  }
  if (temporal.score >= 70) {
    matchingCharacteristics.push('Plausible recovery timeline');
  }

  const explanation =
    `Weighted similarity scored ${breakdown.overallScore}% (${breakdown.confidenceLabel}) across visual traits (${breakdown.visualScore}%), ` +
    `description alignment (${breakdown.descriptionScore}%), location compatibility (${breakdown.locationScore}%), and timing (${breakdown.temporalScore}%). ` +
    `Similarity alone never establishes ownership—private verification and human confirmation are required before handover.`;

  return {
    breakdown,
    matchingCharacteristics: matchingCharacteristics.slice(0, 8),
    locationCompatibility: loc.summary,
    timeCompatibility: temporal.summary,
    distanceMeters: loc.distanceMeters,
    explanation,
  };
}

// ============================================================================
// SEPARATED LIFECYCLE STATE MACHINES (MATCH, CONTACT REQUEST, CONVERSATION, RECOVERY)
// ============================================================================

/** A. Match Lifecycle — represents match validity only (never mixed with contact requests) */
export const ALLOWED_MATCH_TRANSITIONS: Readonly<
  Record<MatchLifecycleStatus, readonly MatchLifecycleStatus[]>
> = {
  'Potential Match': ['Confirmed Match', 'Rejected', 'Closed'],
  'Confirmed Match': ['Closed'],
  Rejected: [],
  Closed: [],
};

/** B. Contact Request Lifecycle — independent owner-to-finder contact request workflow */
export const ALLOWED_CONTACT_REQUEST_TRANSITIONS: Readonly<
  Record<ContactRequestStatus, readonly ContactRequestStatus[]>
> = {
  'Not Requested': ['Pending'],
  Pending: ['Accepted', 'Declined', 'Cancelled'],
  Accepted: [],
  Declined: [],
  Cancelled: [],
};

/** C. Conversation Lifecycle — private conversation created ONLY after request acceptance */
export const ALLOWED_CONVERSATION_TRANSITIONS: Readonly<
  Record<ConversationLifecycleStatus, readonly ConversationLifecycleStatus[]>
> = {
  'Not Started': ['Active'],
  Active: ['Completed', 'Archived'],
  Completed: ['Archived'],
  Archived: [],
};

/** D. Recovery Lifecycle — independent ownership verification & dual-handover completion */
export const ALLOWED_RECOVERY_LIFECYCLE_TRANSITIONS: Readonly<
  Record<RecoveryLifecycleStatus, readonly RecoveryLifecycleStatus[]>
> = {
  'Pending Verification': ['Ownership Verified'],
  'Ownership Verified': ['Handover Arranged'],
  'Handover Arranged': ['Successfully Recovered'],
  'Successfully Recovered': [],
};

/**
 * Derives the authoritative MatchLifecycleStatus even for legacy Firestore records
 * (e.g., maps legacy "Ownership Confirmed" -> "Confirmed Match", "Verification Pending" /
 * "Contact Requested" / "Conversation Active" -> "Potential Match", "Cancelled" -> "Closed").
 */
export function resolveMatchLifecycleStatus(params: {
  matchStatus?: string;
  recoveryStatus: RecoveryStatus;
  hasConversation?: boolean;
}): MatchLifecycleStatus {
  if (
    params.matchStatus &&
    (MATCH_LIFECYCLE_STATUSES as readonly string[]).includes(params.matchStatus)
  ) {
    return params.matchStatus as MatchLifecycleStatus;
  }

  // Normalize legacy matchStatus strings stored before lifecycle separation
  if (params.matchStatus === 'Ownership Confirmed') {
    return 'Confirmed Match';
  }
  if (params.matchStatus === 'Cancelled') {
    return 'Closed';
  }
  if (
    params.matchStatus === 'Contact Available' ||
    params.matchStatus === 'Contact Requested' ||
    params.matchStatus === 'Conversation Active'
  ) {
    return 'Potential Match';
  }

  switch (params.recoveryStatus) {
    case 'Successfully Recovered':
    case 'Recovered':
    case 'Cancelled':
      return 'Closed';
    case 'Match Rejected':
    case 'Rejected':
      return 'Rejected';
    case 'Ownership Confirmed':
    case 'Ownership Verified':
    case 'Meeting Proposed':
    case 'Meeting Confirmed':
    case 'Awaiting Handover':
    case 'Ready for Collection':
      return 'Confirmed Match';
    case 'Potential Match':
    case 'Verification Pending':
    case 'Contact Requested':
    case 'Conversation Active':
    case 'Ownership Verification':
    default:
      return 'Potential Match';
  }
}

/**
 * Derives the authoritative ContactRequestStatus cleanly from explicit status,
 * contactRequest record, legacy conversation status, or legacy recoveryStatus.
 */
export function resolveContactRequestStatus(params: {
  contactRequestStatus?: string;
  hasConversation?: boolean;
  conversationLegacyStatus?: string;
  recoveryStatus?: RecoveryStatus;
}): ContactRequestStatus {
  if (
    params.contactRequestStatus &&
    (CONTACT_REQUEST_STATUSES as readonly string[]).includes(params.contactRequestStatus)
  ) {
    return params.contactRequestStatus as ContactRequestStatus;
  }
  if (params.contactRequestStatus === 'pending') return 'Pending';
  if (params.contactRequestStatus === 'accepted') return 'Accepted';
  if (params.contactRequestStatus === 'declined') return 'Declined';
  if (params.contactRequestStatus === 'cancelled') return 'Cancelled';

  if (params.hasConversation) {
    if (params.conversationLegacyStatus === 'pending') return 'Pending';
    if (params.conversationLegacyStatus === 'cancelled') return 'Declined';
    return 'Accepted';
  }

  if (params.recoveryStatus === 'Contact Requested') {
    return 'Pending';
  }
  if (
    params.recoveryStatus === 'Conversation Active' ||
    params.recoveryStatus === 'Ownership Verification'
  ) {
    return 'Accepted';
  }
  // Note: A legacy "Ownership Confirmed" match WITHOUT a conversation has contactRequestStatus = "Not Requested"
  // so the Lost Item Owner can validly request contact without colliding with MatchStatus!
  return 'Not Requested';
}

/**
 * Derives the authoritative ConversationLifecycleStatus cleanly from explicit status,
 * legacy conversation status, block state, or match recovery state.
 */
export function resolveConversationLifecycleStatus(params: {
  conversationStatus?: string;
  conversationLegacyStatus?: string;
  hasConversation?: boolean;
  blockedByUid?: string;
  recoveryStatus?: RecoveryStatus;
}): ConversationLifecycleStatus {
  if (params.blockedByUid) {
    return 'Archived';
  }
  if (
    params.conversationStatus &&
    (CONVERSATION_LIFECYCLE_STATUSES as readonly string[]).includes(params.conversationStatus)
  ) {
    return params.conversationStatus as ConversationLifecycleStatus;
  }

  // Normalize legacy conversation lifecycle values
  if (params.conversationStatus === 'Pending') return 'Not Started';
  if (
    params.conversationStatus === 'Accepted' ||
    params.conversationStatus === 'Meeting Proposed' ||
    params.conversationStatus === 'Meeting Confirmed'
  ) {
    return 'Active';
  }
  if (params.conversationStatus === 'Closed') {
    return params.recoveryStatus && isRecoveredStatus(params.recoveryStatus)
      ? 'Completed'
      : 'Archived';
  }

  if (params.hasConversation === false) {
    return 'Not Started';
  }

  if (params.conversationLegacyStatus === 'pending') return 'Not Started';
  if (params.conversationLegacyStatus === 'closed') {
    return params.recoveryStatus && isRecoveredStatus(params.recoveryStatus)
      ? 'Completed'
      : 'Archived';
  }
  if (params.conversationLegacyStatus === 'cancelled') return 'Archived';
  if (
    params.conversationLegacyStatus === 'active' ||
    params.conversationLegacyStatus === 'escalated'
  ) {
    return 'Active';
  }

  return params.hasConversation ? 'Active' : 'Not Started';
}

export function resolveRecoveryLifecycleStatus(params: {
  recoveryLifecycleStatus?: RecoveryLifecycleStatus;
  recoveryStatus: RecoveryStatus;
}): RecoveryLifecycleStatus {
  if (
    params.recoveryLifecycleStatus &&
    RECOVERY_LIFECYCLE_STATUSES.includes(params.recoveryLifecycleStatus)
  ) {
    return params.recoveryLifecycleStatus;
  }
  if (isRecoveredStatus(params.recoveryStatus)) return 'Successfully Recovered';
  if (
    params.recoveryStatus === 'Meeting Confirmed' ||
    params.recoveryStatus === 'Awaiting Handover' ||
    params.recoveryStatus === 'Ready for Collection'
  ) {
    return 'Handover Arranged';
  }
  if (isOwnershipConfirmedStatus(params.recoveryStatus)) {
    return 'Ownership Verified';
  }
  return 'Pending Verification';
}

export function validateMatchTransition(params: {
  currentMatchStatus: MatchLifecycleStatus;
  nextMatchStatus: MatchLifecycleStatus;
  actorRole?: ParticipantRole | null;
}): { allowed: boolean; reason?: string } {
  if (
    !MATCH_LIFECYCLE_STATUSES.includes(params.currentMatchStatus) ||
    !MATCH_LIFECYCLE_STATUSES.includes(params.nextMatchStatus)
  ) {
    return { allowed: false, reason: 'Unknown match lifecycle status.' };
  }
  if (params.currentMatchStatus === params.nextMatchStatus) {
    return { allowed: false, reason: `Match is already in "${params.currentMatchStatus}" status.` };
  }
  const allowedTargets = ALLOWED_MATCH_TRANSITIONS[params.currentMatchStatus];
  if (!allowedTargets.includes(params.nextMatchStatus)) {
    return {
      allowed: false,
      reason: `Invalid match transition from "${params.currentMatchStatus}" to "${params.nextMatchStatus}".`,
    };
  }
  if (params.nextMatchStatus === 'Confirmed Match' && params.actorRole && params.actorRole !== 'finder') {
    return {
      allowed: false,
      reason: 'Only the Verified Finder may confirm ownership on a match.',
    };
  }
  return { allowed: true };
}

/**
 * Validates independent Contact Request transitions.
 * Contact requests NEVER mutate MatchLifecycleStatus into a contact state;
 * both "Potential Match" and "Confirmed Match" permit an owner to initiate
 * a contact request when none is active yet.
 */
export function validateContactRequestTransition(params: {
  currentContactRequestStatus: ContactRequestStatus;
  nextContactRequestStatus: ContactRequestStatus;
  matchStatus: MatchLifecycleStatus;
  actorRole?: ParticipantRole | null;
  hasConversation?: boolean;
}): { allowed: boolean; duplicate?: boolean; reason?: string } {
  if (
    !CONTACT_REQUEST_STATUSES.includes(params.currentContactRequestStatus) ||
    !CONTACT_REQUEST_STATUSES.includes(params.nextContactRequestStatus)
  ) {
    return { allowed: false, reason: 'Unknown contact request status.' };
  }

  if (params.nextContactRequestStatus === 'Pending') {
    if (params.actorRole && params.actorRole !== 'owner') {
      return {
        allowed: false,
        reason: 'Only the Lost Item Owner may send a contact request to the finder.',
      };
    }
    if (params.matchStatus === 'Rejected' || params.matchStatus === 'Closed') {
      return {
        allowed: false,
        reason: `Cannot request contact because this match is "${params.matchStatus}".`,
      };
    }
    if (
      params.currentContactRequestStatus === 'Pending' ||
      params.currentContactRequestStatus === 'Accepted' ||
      params.hasConversation
    ) {
      return {
        allowed: false,
        duplicate: true,
        reason:
          params.currentContactRequestStatus === 'Accepted' || params.hasConversation
            ? 'A private conversation is already active for this match.'
            : 'A contact request is already pending for this match.',
      };
    }
  }

  if (params.currentContactRequestStatus === params.nextContactRequestStatus) {
    return {
      allowed: false,
      duplicate: params.currentContactRequestStatus === 'Pending',
      reason: `Contact request is already in "${params.currentContactRequestStatus}" status.`,
    };
  }

  const allowedTargets = ALLOWED_CONTACT_REQUEST_TRANSITIONS[params.currentContactRequestStatus];
  if (!allowedTargets.includes(params.nextContactRequestStatus)) {
    return {
      allowed: false,
      reason: `Invalid contact request transition from "${params.currentContactRequestStatus}" to "${params.nextContactRequestStatus}".`,
    };
  }

  if (
    (params.nextContactRequestStatus === 'Accepted' ||
      params.nextContactRequestStatus === 'Declined') &&
    params.actorRole &&
    params.actorRole !== 'finder'
  ) {
    return {
      allowed: false,
      reason: 'Only the Verified Finder may accept or decline a pending contact request.',
    };
  }

  if (
    params.nextContactRequestStatus === 'Cancelled' &&
    params.actorRole &&
    params.actorRole !== 'owner'
  ) {
    return {
      allowed: false,
      reason: 'Only the Lost Item Owner may cancel their pending contact request.',
    };
  }

  return { allowed: true };
}

export function validateConversationTransition(params: {
  currentConversationStatus: ConversationLifecycleStatus;
  nextConversationStatus: ConversationLifecycleStatus;
  actorRole?: ParticipantRole | null;
  contactRequestStatus?: ContactRequestStatus;
}): { allowed: boolean; reason?: string } {
  if (
    !CONVERSATION_LIFECYCLE_STATUSES.includes(params.currentConversationStatus) ||
    !CONVERSATION_LIFECYCLE_STATUSES.includes(params.nextConversationStatus)
  ) {
    return { allowed: false, reason: 'Unknown conversation lifecycle status.' };
  }
  if (params.currentConversationStatus === params.nextConversationStatus) {
    return {
      allowed: false,
      reason: `Conversation is already in "${params.currentConversationStatus}" status.`,
    };
  }
  const allowedTargets = ALLOWED_CONVERSATION_TRANSITIONS[params.currentConversationStatus];
  if (!allowedTargets.includes(params.nextConversationStatus)) {
    return {
      allowed: false,
      reason: `Invalid conversation transition from "${params.currentConversationStatus}" to "${params.nextConversationStatus}".`,
    };
  }
  if (params.currentConversationStatus === 'Not Started' && params.nextConversationStatus === 'Active') {
    if (params.contactRequestStatus && params.contactRequestStatus !== 'Accepted') {
      return {
        allowed: false,
        reason: 'A private conversation can only be started after the contact request is Accepted.',
      };
    }
    if (params.actorRole && params.actorRole !== 'finder') {
      return {
        allowed: false,
        reason: 'Only the Verified Finder may accept a contact request and open the conversation.',
      };
    }
  }
  return { allowed: true };
}

export function validateRecoveryLifecycleTransition(params: {
  currentRecoveryLifecycle: RecoveryLifecycleStatus;
  nextRecoveryLifecycle: RecoveryLifecycleStatus;
  actorRole?: ParticipantRole | null;
  finderHandoverConfirmed?: boolean;
  ownerReceiptConfirmed?: boolean;
}): { allowed: boolean; reason?: string } {
  if (
    !RECOVERY_LIFECYCLE_STATUSES.includes(params.currentRecoveryLifecycle) ||
    !RECOVERY_LIFECYCLE_STATUSES.includes(params.nextRecoveryLifecycle)
  ) {
    return { allowed: false, reason: 'Unknown recovery lifecycle status.' };
  }
  if (params.currentRecoveryLifecycle === params.nextRecoveryLifecycle) {
    return {
      allowed: false,
      reason: `Recovery is already in "${params.currentRecoveryLifecycle}" status.`,
    };
  }
  const allowedTargets = ALLOWED_RECOVERY_LIFECYCLE_TRANSITIONS[params.currentRecoveryLifecycle];
  if (!allowedTargets.includes(params.nextRecoveryLifecycle)) {
    return {
      allowed: false,
      reason: `Invalid recovery transition from "${params.currentRecoveryLifecycle}" to "${params.nextRecoveryLifecycle}".`,
    };
  }
  if (
    params.nextRecoveryLifecycle === 'Ownership Verified' &&
    params.actorRole &&
    params.actorRole !== 'finder'
  ) {
    return {
      allowed: false,
      reason: 'Only the Verified Finder may mark ownership verified.',
    };
  }
  if (params.nextRecoveryLifecycle === 'Successfully Recovered') {
    if (!params.finderHandoverConfirmed || !params.ownerReceiptConfirmed) {
      return {
        allowed: false,
        reason:
          'Both the Verified Finder handover confirmation and Lost Item Owner receipt confirmation are required before completing recovery.',
      };
    }
  }
  return { allowed: true };
}

export function validateContactRequestResponse(params: {
  actorRole: ParticipantRole | null;
  currentMatchStatus: MatchLifecycleStatus;
  currentContactRequestStatus: ContactRequestStatus;
  currentConversationStatus: ConversationLifecycleStatus;
  action: ContactRequestResponseAction;
}): {
  allowed: boolean;
  nextMatchStatus?: MatchLifecycleStatus;
  nextContactRequestStatus?: ContactRequestStatus;
  nextConversationStatus?: ConversationLifecycleStatus;
  nextRecoveryStatus?: RecoveryStatus;
  reason?: string;
} {
  if (!params.actorRole) {
    return {
      allowed: false,
      reason: 'Only match participants may respond to a contact request.',
    };
  }

  if (params.action === 'cancel') {
    const reqCheck = validateContactRequestTransition({
      currentContactRequestStatus: params.currentContactRequestStatus,
      nextContactRequestStatus: 'Cancelled',
      matchStatus: params.currentMatchStatus,
      actorRole: params.actorRole,
    });
    if (!reqCheck.allowed) {
      return { allowed: false, reason: reqCheck.reason };
    }
    return {
      allowed: true,
      nextMatchStatus: params.currentMatchStatus,
      nextContactRequestStatus: 'Cancelled',
      nextConversationStatus: 'Not Started',
      nextRecoveryStatus:
        params.currentMatchStatus === 'Confirmed Match'
          ? 'Ownership Confirmed'
          : 'Potential Match',
    };
  }

  if (params.action === 'accept') {
    const reqCheck = validateContactRequestTransition({
      currentContactRequestStatus: params.currentContactRequestStatus,
      nextContactRequestStatus: 'Accepted',
      matchStatus: params.currentMatchStatus,
      actorRole: params.actorRole,
    });
    if (!reqCheck.allowed) {
      return { allowed: false, reason: reqCheck.reason };
    }
    const convCheck = validateConversationTransition({
      currentConversationStatus: params.currentConversationStatus,
      nextConversationStatus: 'Active',
      actorRole: params.actorRole,
      contactRequestStatus: 'Accepted',
    });
    if (!convCheck.allowed) {
      return { allowed: false, reason: convCheck.reason };
    }
    return {
      allowed: true,
      // Preserves Confirmed Match if already verified, or Potential Match if still pending verification
      nextMatchStatus: params.currentMatchStatus,
      nextContactRequestStatus: 'Accepted',
      nextConversationStatus: 'Active',
      nextRecoveryStatus:
        params.currentMatchStatus === 'Confirmed Match'
          ? 'Ownership Confirmed'
          : 'Conversation Active',
    };
  }

  // decline (Finder only)
  const reqCheck = validateContactRequestTransition({
    currentContactRequestStatus: params.currentContactRequestStatus,
    nextContactRequestStatus: 'Declined',
    matchStatus: params.currentMatchStatus,
    actorRole: params.actorRole,
  });
  if (!reqCheck.allowed) {
    return { allowed: false, reason: reqCheck.reason };
  }
  return {
    allowed: true,
    // Keep match status valid: Potential Match can become Rejected; Confirmed Match remains Confirmed Match (or Closed)
    nextMatchStatus:
      params.currentMatchStatus === 'Potential Match' ? 'Rejected' : params.currentMatchStatus,
    nextContactRequestStatus: 'Declined',
    nextConversationStatus: 'Not Started',
    nextRecoveryStatus:
      params.currentMatchStatus === 'Potential Match'
        ? 'Match Rejected'
        : 'Ownership Confirmed',
  };
}

export function sanitizeSafetyReportReason(value: unknown): SafetyReportReason | null {
  if (typeof value === 'string' && (SAFETY_REPORT_REASONS as readonly string[]).includes(value)) {
    return value as SafetyReportReason;
  }
  return null;
}

export function sanitizeLocationType(value: unknown): LocationType {
  if (
    value === 'venue' ||
    value === 'transit' ||
    value === 'campus' ||
    value === 'outdoor' ||
    value === 'neighborhood' ||
    value === 'other'
  ) {
    return value;
  }
  return 'venue';
}

// --- Recovery Status State Machine (11 Primary Statuses + Legacy Compatibility) ---

export const ALLOWED_RECOVERY_TRANSITIONS: Readonly<
  Record<RecoveryStatus, readonly RecoveryStatus[]>
> = {
  'Potential Match': [
    'Contact Requested',
    'Verification Pending',
    'Match Rejected',
    'Cancelled',
    'Rejected',
  ],
  'Contact Requested': [
    'Conversation Active',
    'Ownership Verification',
    'Match Rejected',
    'Cancelled',
  ],
  'Conversation Active': [
    'Ownership Verification',
    'Ownership Confirmed',
    'Match Rejected',
    'Cancelled',
  ],
  'Ownership Verification': [
    'Ownership Confirmed',
    'Conversation Active',
    'Match Rejected',
    'Cancelled',
  ],
  'Ownership Confirmed': [
    'Meeting Proposed',
    'Awaiting Handover',
    'Match Rejected',
    'Cancelled',
  ],
  'Meeting Proposed': [
    'Meeting Confirmed',
    'Ownership Confirmed',
    'Match Rejected',
    'Cancelled',
  ],
  'Meeting Confirmed': [
    'Awaiting Handover',
    'Meeting Proposed',
    'Successfully Recovered',
    'Cancelled',
  ],
  'Awaiting Handover': [
    'Successfully Recovered',
    'Meeting Proposed',
    'Cancelled',
  ],
  'Successfully Recovered': [],
  'Match Rejected': [],
  Cancelled: [],
  // Legacy transitions preserved for existing records & unit tests
  'Verification Pending': [
    'Ownership Verified',
    'Ownership Confirmed',
    'Conversation Active',
    'Ownership Verification',
    'Rejected',
    'Match Rejected',
    'Cancelled',
  ],
  'Ownership Verified': [
    'Ready for Collection',
    'Meeting Proposed',
    'Awaiting Handover',
    'Rejected',
    'Match Rejected',
    'Cancelled',
  ],
  'Ready for Collection': [
    'Recovered',
    'Successfully Recovered',
    'Rejected',
    'Cancelled',
  ],
  Recovered: [],
  Rejected: [],
};

export function getAllowedNextStatuses(current: RecoveryStatus): readonly RecoveryStatus[] {
  return ALLOWED_RECOVERY_TRANSITIONS[current] ?? [];
}

export function validateRecoveryTransition(params: {
  currentStatus: RecoveryStatus;
  nextStatus: RecoveryStatus;
  verificationStatus: VerificationStatus;
  humanConfirmedBy?: string;
  finderHandoverConfirmed?: boolean;
  ownerReceiptConfirmed?: boolean;
  actorRole?: ParticipantRole;
}): { allowed: boolean; reason?: string } {
  if (
    !RECOVERY_STATUSES.includes(params.currentStatus) ||
    !RECOVERY_STATUSES.includes(params.nextStatus)
  ) {
    return { allowed: false, reason: 'Unknown recovery status value.' };
  }

  if (params.currentStatus === params.nextStatus) {
    return { allowed: false, reason: `Match is already in "${params.currentStatus}" status.` };
  }

  const allowedTargets = ALLOWED_RECOVERY_TRANSITIONS[params.currentStatus];
  if (!allowedTargets.includes(params.nextStatus)) {
    return {
      allowed: false,
      reason: `Invalid transition from "${params.currentStatus}" to "${params.nextStatus}". Allowed next states: ${
        allowedTargets.length ? allowedTargets.join(', ') : 'None (terminal state)'
      }.`,
    };
  }

  // Only the Lost Item Owner may initiate contact on a potential match
  if (
    params.currentStatus === 'Potential Match' &&
    params.nextStatus === 'Contact Requested' &&
    params.actorRole &&
    params.actorRole !== 'owner'
  ) {
    return {
      allowed: false,
      reason: 'Only the Lost Item Owner can initiate contact for a potential match.',
    };
  }

  // Only the Verified Finder can confirm ownership in the conversation workflow
  if (
    params.nextStatus === 'Ownership Confirmed' &&
    params.actorRole &&
    params.actorRole !== 'finder'
  ) {
    return {
      allowed: false,
      reason: 'Only the Verified Finder can confirm ownership before arranging a handover meeting.',
    };
  }

  if (params.nextStatus === 'Ownership Verified' && params.verificationStatus !== 'verified') {
    return {
      allowed: false,
      reason: 'Ownership verification must pass before moving to "Ownership Verified".',
    };
  }

  if (
    (params.nextStatus === 'Meeting Proposed' ||
      params.nextStatus === 'Meeting Confirmed' ||
      params.nextStatus === 'Awaiting Handover') &&
    !isOwnershipConfirmedStatus(params.currentStatus) &&
    params.verificationStatus !== 'verified'
  ) {
    return {
      allowed: false,
      reason: 'Ownership must be confirmed by the Finder before coordinating a handover meeting.',
    };
  }

  if (params.nextStatus === 'Ready for Collection' && params.verificationStatus !== 'verified') {
    return {
      allowed: false,
      reason: 'Ownership must be verified before marking ready for collection.',
    };
  }

  // New privacy-first dual-confirmation gate for "Successfully Recovered"
  if (params.nextStatus === 'Successfully Recovered') {
    if (params.verificationStatus !== 'verified' && !isOwnershipConfirmedStatus(params.currentStatus)) {
      return {
        allowed: false,
        reason: 'Ownership must be confirmed before recording a completed recovery.',
      };
    }
    if (!params.finderHandoverConfirmed || !params.ownerReceiptConfirmed) {
      return {
        allowed: false,
        reason:
          'Both confirmations are required before marking Successfully Recovered: the Finder must confirm physical handover AND the Owner must confirm item receipt.',
      };
    }
  }

  // Legacy single-reviewer confirmation gate preserved for existing Recovered records/tests
  if (params.nextStatus === 'Recovered') {
    if (params.verificationStatus !== 'verified') {
      return {
        allowed: false,
        reason: 'Cannot complete handover without verified ownership.',
      };
    }
    if (!params.humanConfirmedBy || params.humanConfirmedBy.trim().length < 2) {
      return {
        allowed: false,
        reason: 'Explicit human confirmation is mandatory before recording final handover.',
      };
    }
  }

  return { allowed: true };
}

export function validateFinderVerificationAction(params: {
  actorRole: ParticipantRole | null;
  currentStatus: RecoveryStatus;
  action: FinderVerificationAction;
}): {
  allowed: boolean;
  nextStatus?: RecoveryStatus;
  nextVerificationStatus?: VerificationStatus;
  reason?: string;
} {
  if (params.actorRole !== 'finder') {
    return {
      allowed: false,
      reason: 'Only the Verified Finder may issue an ownership verification decision.',
    };
  }

  if (isTerminalRecoveryStatus(params.currentStatus)) {
    return {
      allowed: false,
      reason: `This match is already closed ("${params.currentStatus}") and cannot be modified.`,
    };
  }

  if (params.action === 'ownership_confirmed') {
    return {
      allowed: true,
      nextStatus: 'Ownership Confirmed',
      nextVerificationStatus: 'verified',
    };
  }

  if (params.action === 'request_more_info') {
    return {
      allowed: true,
      nextStatus: 'Ownership Verification',
      nextVerificationStatus: 'pending',
    };
  }

  if (params.action === 'ownership_not_verified') {
    return {
      allowed: true,
      nextStatus: 'Match Rejected',
      nextVerificationStatus: 'rejected',
    };
  }

  // escalate_human_review
  return {
    allowed: true,
    nextStatus: 'Ownership Verification',
    nextVerificationStatus: 'pending',
  };
}

export function validateMeetingAction(params: {
  action: MeetingActionType;
  actorUid: string;
  actorRole: ParticipantRole | null;
  currentRecoveryStatus: RecoveryStatus;
  existingProposal?: Pick<
    MeetingProposal,
    'proposedByUid' | 'status' | 'ownerAccepted' | 'finderAccepted'
  > | null;
  location?: string;
  scheduledDate?: string;
  scheduledTime?: string;
}): {
  allowed: boolean;
  nextProposalStatus?: MeetingProposal['status'];
  nextRecoveryStatus?: RecoveryStatus;
  ownerAccepted?: boolean;
  finderAccepted?: boolean;
  reason?: string;
} {
  if (!params.actorRole) {
    return { allowed: false, reason: 'Only match participants may coordinate meetings.' };
  }

  if (isTerminalRecoveryStatus(params.currentRecoveryStatus)) {
    return {
      allowed: false,
      reason: `Meeting coordination is closed because the match is "${params.currentRecoveryStatus}".`,
    };
  }

  if (!isOwnershipConfirmedStatus(params.currentRecoveryStatus)) {
    return {
      allowed: false,
      reason: 'Meeting coordination unlocks only after the Verified Finder confirms ownership.',
    };
  }

  if (params.action === 'propose' || params.action === 'reschedule') {
    const cleanLocation = (params.location ?? '').trim();
    const cleanDate = (params.scheduledDate ?? '').trim();
    const cleanTime = (params.scheduledTime ?? '').trim();
    if (cleanLocation.length < 3) {
      return { allowed: false, reason: 'Please specify a public meeting location (at least 3 characters).' };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return { allowed: false, reason: 'Please choose a valid meeting date (YYYY-MM-DD).' };
    }
    if (!/^\d{2}:\d{2}$/.test(cleanTime)) {
      return { allowed: false, reason: 'Please choose a valid meeting time (HH:MM).' };
    }
    return {
      allowed: true,
      nextProposalStatus: params.action === 'reschedule' ? 'rescheduled' : 'proposed',
      nextRecoveryStatus: 'Meeting Proposed',
      ownerAccepted: params.actorRole === 'owner',
      finderAccepted: params.actorRole === 'finder',
    };
  }

  if (!params.existingProposal) {
    return { allowed: false, reason: 'No active meeting proposal was found for this action.' };
  }

  if (params.action === 'decline') {
    if (params.existingProposal.status === 'confirmed') {
      return {
        allowed: false,
        reason: 'Use reschedule to change a confirmed meeting rather than declining directly.',
      };
    }
    return {
      allowed: true,
      nextProposalStatus: 'declined',
      nextRecoveryStatus: 'Ownership Confirmed',
      ownerAccepted: false,
      finderAccepted: false,
    };
  }

  if (params.action === 'accept') {
    if (
      params.existingProposal.status !== 'proposed' &&
      params.existingProposal.status !== 'rescheduled'
    ) {
      return {
        allowed: false,
        reason: `Cannot accept a proposal in "${params.existingProposal.status}" status.`,
      };
    }
    if (params.existingProposal.proposedByUid === params.actorUid) {
      return {
        allowed: false,
        reason: 'Waiting for the other participant to review and accept your meeting proposal.',
      };
    }
    return {
      allowed: true,
      nextProposalStatus: 'confirmed',
      nextRecoveryStatus: 'Meeting Confirmed',
      ownerAccepted: true,
      finderAccepted: true,
    };
  }

  // confirm -> move confirmed meeting to Awaiting Handover
  if (
    !params.existingProposal.ownerAccepted ||
    !params.existingProposal.finderAccepted
  ) {
    return {
      allowed: false,
      reason: 'Both participants must agree on the meeting proposal before confirming handover readiness.',
    };
  }

  return {
    allowed: true,
    nextProposalStatus: 'confirmed',
    nextRecoveryStatus: 'Awaiting Handover',
    ownerAccepted: true,
    finderAccepted: true,
  };
}

export function validateHandoverConfirmation(params: {
  actorRole: ParticipantRole | null;
  confirmationRole: ParticipantRole;
  currentRecoveryStatus: RecoveryStatus;
  finderHandoverConfirmed: boolean;
  ownerReceiptConfirmed: boolean;
}): {
  allowed: boolean;
  nextFinderConfirmed: boolean;
  nextOwnerConfirmed: boolean;
  nextRecoveryStatus: RecoveryStatus;
  reason?: string;
} {
  if (!params.actorRole) {
    return {
      allowed: false,
      nextFinderConfirmed: params.finderHandoverConfirmed,
      nextOwnerConfirmed: params.ownerReceiptConfirmed,
      nextRecoveryStatus: params.currentRecoveryStatus,
      reason: 'Only match participants may confirm physical handover or item receipt.',
    };
  }

  if (params.actorRole !== params.confirmationRole) {
    return {
      allowed: false,
      nextFinderConfirmed: params.finderHandoverConfirmed,
      nextOwnerConfirmed: params.ownerReceiptConfirmed,
      nextRecoveryStatus: params.currentRecoveryStatus,
      reason:
        params.confirmationRole === 'finder'
          ? 'Only the Verified Finder can confirm that the item was physically handed over.'
          : 'Only the Lost Item Owner can confirm that the item was received.',
    };
  }

  if (isTerminalRecoveryStatus(params.currentRecoveryStatus)) {
    return {
      allowed: false,
      nextFinderConfirmed: params.finderHandoverConfirmed,
      nextOwnerConfirmed: params.ownerReceiptConfirmed,
      nextRecoveryStatus: params.currentRecoveryStatus,
      reason: `Recovery record is already locked in "${params.currentRecoveryStatus}" status.`,
    };
  }

  if (!isOwnershipConfirmedStatus(params.currentRecoveryStatus)) {
    return {
      allowed: false,
      nextFinderConfirmed: params.finderHandoverConfirmed,
      nextOwnerConfirmed: params.ownerReceiptConfirmed,
      nextRecoveryStatus: params.currentRecoveryStatus,
      reason: 'Ownership must be confirmed and a meeting arranged before confirming physical handover.',
    };
  }

  if (
    params.currentRecoveryStatus !== 'Meeting Confirmed' &&
    params.currentRecoveryStatus !== 'Awaiting Handover' &&
    params.currentRecoveryStatus !== 'Ready for Collection'
  ) {
    return {
      allowed: false,
      nextFinderConfirmed: params.finderHandoverConfirmed,
      nextOwnerConfirmed: params.ownerReceiptConfirmed,
      nextRecoveryStatus: params.currentRecoveryStatus,
      reason: 'Confirm a handover meeting before recording physical handover or receipt.',
    };
  }

  const nextFinderConfirmed =
    params.confirmationRole === 'finder' ? true : params.finderHandoverConfirmed;
  const nextOwnerConfirmed =
    params.confirmationRole === 'owner' ? true : params.ownerReceiptConfirmed;

  const bothConfirmed = nextFinderConfirmed && nextOwnerConfirmed;

  return {
    allowed: true,
    nextFinderConfirmed,
    nextOwnerConfirmed,
    nextRecoveryStatus: bothConfirmed ? 'Successfully Recovered' : 'Awaiting Handover',
  };
}

export function normalizeVisualFeatures(
  raw: Partial<VisualFeatures> | null | undefined,
): VisualFeatures {
  const clarity =
    raw?.clarity === 'clear' || raw?.clarity === 'partial' || raw?.clarity === 'unclear'
      ? raw.clarity
      : 'partial';

  return {
    category: sanitizeText(String(raw?.category || 'Unclassified'), 80),
    primaryColor: sanitizeText(String(raw?.primaryColor || 'Unspecified'), 60),
    secondaryColors: Array.isArray(raw?.secondaryColors)
      ? raw.secondaryColors
          .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
          .map((c) => sanitizeText(c, 40))
          .slice(0, 5)
      : [],
    shape: sanitizeText(String(raw?.shape || 'Unspecified'), 80),
    brand: sanitizeText(String(raw?.brand || 'Unknown'), 80),
    visibleCharacteristics: Array.isArray(raw?.visibleCharacteristics)
      ? raw.visibleCharacteristics
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map((v) => sanitizeText(v, 100))
          .slice(0, 10)
      : [],
    clarity,
    summary: sanitizeText(
      String(raw?.summary || 'Image analyzed with limited distinguishing cues.'),
      500,
    ),
  };
}

export function createSanitizedAgentLog(params: {
  id: string;
  ownerUid: string;
  agent: AgentName;
  action: string;
  status: AgentLogStatus;
  summary: string;
  relatedId: string;
  durationMs: number;
  sensitiveStringsToRedact?: string[];
}): AgentLog {
  let cleanSummary = sanitizeText(params.summary, 400);
  // Automatically scrub email addresses and phone-like sequences from audit logs
  cleanSummary = cleanSummary
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[REDACTED_PHONE]');

  if (params.sensitiveStringsToRedact) {
    for (const secret of params.sensitiveStringsToRedact) {
      const trimmed = secret.trim();
      if (trimmed.length >= 4) {
        const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        cleanSummary = cleanSummary.replace(new RegExp(escaped, 'gi'), '[REDACTED]');
      }
    }
  }

  return {
    id: params.id,
    ownerUid: params.ownerUid,
    agent: params.agent,
    action: sanitizeText(params.action, 120),
    status: params.status,
    summary: cleanSummary,
    relatedId: sanitizeText(params.relatedId, 128),
    durationMs: Math.max(0, Math.min(120000, Math.round(params.durationMs))),
    timestamp: new Date().toISOString(),
  };
}

// --- Understandable Match Confidence & 6-Stage Recovery Timeline Helpers ---

export interface FriendlyConfidenceInfo {
  label: 'Strong Match' | 'Likely Match' | 'Possible Match';
  summary: string;
  tone: 'strong' | 'moderate' | 'low';
}

export function getFriendlyConfidenceInfo(overallScore: number): FriendlyConfidenceInfo {
  const score = clampScore(overallScore);
  if (score >= 75) {
    return {
      label: 'Strong Match',
      summary: 'Strong overlap across appearance, description, location, and timing.',
      tone: 'strong',
    };
  }
  if (score >= 55) {
    return {
      label: 'Likely Match',
      summary: 'Good alignment across several attributes; worth inspecting and verifying.',
      tone: 'moderate',
    };
  }
  return {
    label: 'Possible Match',
    summary: 'Partial overlap detected; inspect details carefully before verifying.',
    tone: 'low',
  };
}

export function getSubScoreLabel(score: number): 'Very High' | 'High' | 'Moderate' | 'Low' {
  const clamped = clampScore(score);
  if (clamped >= 80) return 'Very High';
  if (clamped >= 60) return 'High';
  if (clamped >= 40) return 'Moderate';
  return 'Low';
}

export type TimelineStepState = 'completed' | 'current' | 'upcoming' | 'halted';

export interface RecoveryTimelineStage {
  key:
    | 'report-submitted'
    | 'potential-match'
    | 'ownership-verification'
    | 'human-review'
    | 'handover-approved'
    | 'successfully-recovered';
  index: number;
  label: string;
  responsibleParty: string;
  description: string;
  state: TimelineStepState;
}

export interface RecoveryTimelineSummary {
  stages: RecoveryTimelineStage[];
  currentStageLabel: string;
  responsibleParty: string;
  nextActionTitle: string;
  nextActionDetail: string;
  isRejected: boolean;
  isCompleted: boolean;
}

export function buildRecoveryTimeline(params: {
  recoveryStatus: RecoveryStatus;
  verificationStatus: VerificationStatus;
  humanConfirmedBy?: string;
  hasHumanVerificationConfirmation?: boolean;
  finderHandoverConfirmed?: boolean;
  ownerReceiptConfirmed?: boolean;
}): RecoveryTimelineSummary {
  const isRejected = isRejectedOrCancelledStatus(params.recoveryStatus);
  const isCompleted = isRecoveredStatus(params.recoveryStatus);
  const isHumanConfirmed =
    Boolean(params.hasHumanVerificationConfirmation) ||
    Boolean(params.humanConfirmedBy && params.humanConfirmedBy.trim().length > 0);

  // 6 milestone stages covering the complete privacy-first workflow + legacy states:
  // 0: Report Submitted
  // 1: Potential Match / Contact Requested
  // 2: Ownership Verification (Chat / Challenge)
  // 3: Ownership Confirmed & Meeting Coordination (Human Review)
  // 4: Meeting Confirmed / Awaiting Handover (Handover Approved)
  // 5: Successfully Recovered (Dual Confirmation)
  let activeIdx = 1;
  if (isCompleted) {
    activeIdx = 5;
  } else if (
    params.recoveryStatus === 'Meeting Confirmed' ||
    params.recoveryStatus === 'Awaiting Handover' ||
    params.recoveryStatus === 'Ready for Collection'
  ) {
    activeIdx = 4;
  } else if (
    params.recoveryStatus === 'Ownership Confirmed' ||
    params.recoveryStatus === 'Meeting Proposed' ||
    params.recoveryStatus === 'Ownership Verified'
  ) {
    activeIdx = 3;
  } else if (
    params.recoveryStatus === 'Conversation Active' ||
    params.recoveryStatus === 'Ownership Verification' ||
    params.recoveryStatus === 'Verification Pending'
  ) {
    activeIdx = params.verificationStatus === 'verified' ? 3 : 2;
  } else if (
    params.recoveryStatus === 'Potential Match' ||
    params.recoveryStatus === 'Contact Requested'
  ) {
    activeIdx = 1;
  } else if (isRejected) {
    activeIdx = params.verificationStatus === 'rejected' ? 2 : 1;
  }

  const definitions: Array<{
    key: RecoveryTimelineStage['key'];
    label: string;
    responsibleParty: string;
    description: string;
  }> = [
    {
      key: 'report-submitted',
      label: 'Report Submitted',
      responsibleParty: 'Lost Item Owner & Verified Finder',
      description: 'Both lost and found reports are logged with visual, location, and timing details.',
    },
    {
      key: 'potential-match',
      label: 'Match & Contact',
      responsibleParty: 'Lost Item Owner',
      description: 'Weighted comparison flagged a potential match; Owner initiates private contact.',
    },
    {
      key: 'ownership-verification',
      label: 'Ownership Verification',
      responsibleParty: 'Verified Finder & Lost Item Owner',
      description: 'Private in-app conversation verifies ownership without exposing personal identity.',
    },
    {
      key: 'human-review',
      label: 'Meeting Coordination',
      responsibleParty: 'Verified Finder & Lost Item Owner',
      description: 'Once ownership is confirmed, participants agree on a safe public handover time and place.',
    },
    {
      key: 'handover-approved',
      label: 'Awaiting Handover',
      responsibleParty: 'Both Participants',
      description: 'Meeting confirmed; physical handover requires dual confirmation from Finder and Owner.',
    },
    {
      key: 'successfully-recovered',
      label: 'Successfully Recovered',
      responsibleParty: 'Finder & Owner Confirmed',
      description: 'Both handover and receipt confirmed; recovery record permanently locked.',
    },
  ];

  const stages: RecoveryTimelineStage[] = definitions.map((def, idx) => {
    let state: TimelineStepState;
    if (isRejected) {
      if (idx < activeIdx) state = 'completed';
      else if (idx === activeIdx) state = 'halted';
      else state = 'upcoming';
    } else if (isCompleted) {
      state = 'completed';
    } else if (idx < activeIdx) {
      state = 'completed';
    } else if (idx === activeIdx) {
      state = 'current';
    } else {
      state = 'upcoming';
    }

    return {
      ...def,
      index: idx + 1,
      state,
    };
  });

  if (isRejected) {
    const label =
      params.recoveryStatus === 'Cancelled' ? 'Conversation Cancelled' : 'Case Closed (Rejected)';
    return {
      stages,
      currentStageLabel: label,
      responsibleParty: 'Closed — No further action',
      nextActionTitle:
        params.recoveryStatus === 'Cancelled'
          ? 'This recovery conversation was cancelled'
          : 'This match was dismissed or did not pass ownership verification',
      nextActionDetail:
        'Personal details remain protected. Your original report stays open so other valid matches can still be discovered.',
      isRejected: true,
      isCompleted: false,
    };
  }

  if (isCompleted) {
    return {
      stages,
      currentStageLabel: 'Successfully Recovered',
      responsibleParty:
        params.finderHandoverConfirmed && params.ownerReceiptConfirmed
          ? 'Confirmed by Verified Finder & Lost Item Owner'
          : 'Confirmed by Human Sign-Off',
      nextActionTitle: 'Handover completed and permanently recorded',
      nextActionDetail:
        'Both participants confirmed physical return of the item. This recovery record is now locked.',
      isRejected: false,
      isCompleted: true,
    };
  }

  if (
    params.recoveryStatus === 'Awaiting Handover' ||
    params.recoveryStatus === 'Meeting Confirmed'
  ) {
    const finderDone = Boolean(params.finderHandoverConfirmed);
    const ownerDone = Boolean(params.ownerReceiptConfirmed);
    const remainingText =
      finderDone && !ownerDone
        ? 'Verified Finder confirmed handover. Waiting for Lost Item Owner to confirm receipt.'
        : !finderDone && ownerDone
        ? 'Lost Item Owner confirmed receipt. Waiting for Verified Finder to confirm physical handover.'
        : 'Meet at the agreed public handover spot. Both Verified Finder and Lost Item Owner must confirm completion below.';

    return {
      stages,
      currentStageLabel: params.recoveryStatus,
      responsibleParty: 'Verified Finder & Lost Item Owner',
      nextActionTitle: 'Complete physical handover and record both confirmations',
      nextActionDetail: remainingText,
      isRejected: false,
      isCompleted: false,
    };
  }

  if (params.recoveryStatus === 'Ready for Collection') {
    return {
      stages,
      currentStageLabel: 'Handover Approved',
      responsibleParty: 'Verified Finder & Lost Item Owner',
      nextActionTitle: 'Complete physical handover and confirm return',
      nextActionDetail:
        'Meet at the agreed collection point. Confirm handover below once the item has been returned.',
      isRejected: false,
      isCompleted: false,
    };
  }

  if (params.recoveryStatus === 'Meeting Proposed') {
    return {
      stages,
      currentStageLabel: 'Meeting Proposed',
      responsibleParty: 'Counterpart Participant',
      nextActionTitle: 'Review and accept or reschedule the handover meeting',
      nextActionDetail:
        'Open Messages to accept, decline, or suggest an alternative public location, date, and time.',
      isRejected: false,
      isCompleted: false,
    };
  }

  if (params.recoveryStatus === 'Ownership Confirmed') {
    return {
      stages,
      currentStageLabel: 'Ownership Confirmed',
      responsibleParty: 'Verified Finder & Lost Item Owner',
      nextActionTitle: 'Propose a safe public meeting time and location',
      nextActionDetail:
        'The Verified Finder confirmed ownership. Open Messages to propose a public handover spot and schedule.',
      isRejected: false,
      isCompleted: false,
    };
  }

  if (params.recoveryStatus === 'Ownership Verified') {
    return {
      stages,
      currentStageLabel: 'Human Review',
      responsibleParty: 'Verified Finder',
      nextActionTitle: 'Coordinate meeting details and approve handover',
      nextActionDetail:
        'Ownership is verified. Open Messages to propose a public handover time and location, or update collection details below.',
      isRejected: false,
      isCompleted: false,
    };
  }

  if (params.recoveryStatus === 'Verification Pending' && params.verificationStatus === 'verified') {
    return {
      stages,
      currentStageLabel: 'Human Review',
      responsibleParty: 'Verified Finder',
      nextActionTitle: isHumanConfirmed
        ? 'Coordinate meeting details'
        : 'Complete mandatory human confirmation',
      nextActionDetail:
        'AI evaluation marked responses as verified. The Verified Finder must explicitly confirm ownership before arranging a handover meeting.',
      isRejected: false,
      isCompleted: false,
    };
  }

  if (
    params.recoveryStatus === 'Ownership Verification' ||
    params.recoveryStatus === 'Conversation Active' ||
    params.recoveryStatus === 'Verification Pending'
  ) {
    return {
      stages,
      currentStageLabel: 'Ownership Verification',
      responsibleParty: 'Verified Finder & Lost Item Owner',
      nextActionTitle: 'Verify ownership privately in Messages',
      nextActionDetail:
        'Use the private in-app conversation so the Verified Finder can ask ownership questions and confirm the item belongs to the Lost Item Owner.',
      isRejected: false,
      isCompleted: false,
    };
  }

  if (params.recoveryStatus === 'Contact Requested') {
    return {
      stages,
      currentStageLabel: 'Contact Requested',
      responsibleParty: 'Verified Finder',
      nextActionTitle: 'Respond in Messages to begin ownership verification',
      nextActionDetail:
        'The Lost Item Owner requested contact. Open Messages to ask private ownership questions without revealing personal details.',
      isRejected: false,
      isCompleted: false,
    };
  }

  return {
    stages,
    currentStageLabel: 'Potential Match',
    responsibleParty: 'Lost Item Owner',
    nextActionTitle: 'Initiate private contact with the Verified Finder',
    nextActionDetail:
      'Review the match details in Matches and click Contact Finder to open an anonymous private conversation.',
    isRejected: false,
    isCompleted: false,
  };
}

export interface FcmPushPayload {
  notification: {
    title: string;
    body: string;
  };
  data: {
    notificationId: string;
    type: NotificationType;
    relatedMatchId: string;
    route: string;
  };
}

/**
 * Formats an in-app notification into a zero-PII Firebase Cloud Messaging push payload
 * with a deep-link route into the relevant FINDR workspace view.
 */
export function buildFcmPushPayload(notification: NotificationItem): FcmPushPayload {
  const matchId = notification.relatedMatchId || '';
  const type = notification.type;

  let view = 'matches';
  if (
    type === 'contact_requested' ||
    type === 'contact_accepted' ||
    type === 'contact_declined' ||
    type === 'new_message' ||
    type === 'meeting_proposed' ||
    type === 'meeting_accepted' ||
    type === 'meeting_confirmed' ||
    type === 'meeting_rescheduled' ||
    type === 'more_info_requested' ||
    type === 'ownership_question_received' ||
    type === 'ownership_info_submitted' ||
    type === 'ownership_confirmed' ||
    type === 'ownership_rejected'
  ) {
    view = 'messages';
  } else if (
    type === 'handover_confirmed' ||
    type === 'recovery_completed' ||
    type === 'recovery_updated'
  ) {
    view = 'recovery';
  }

  const route = matchId
    ? `/?view=${view}&matchId=${encodeURIComponent(matchId)}`
    : `/?view=${view}`;

  const stripEmails = (value: string) =>
    value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]');

  return {
    notification: {
      title: stripEmails(notification.title || 'FINDR AI Update').slice(0, 120),
      body: stripEmails(notification.message || '').slice(0, 240),
    },
    data: {
      notificationId: notification.id,
      type,
      relatedMatchId: matchId,
      route,
    },
  };
}

