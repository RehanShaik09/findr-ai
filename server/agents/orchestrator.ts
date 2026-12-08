import crypto from 'node:crypto';
import { ThinkingLevel, Type } from '@google/genai';
import { generateStructuredJson } from '../gemini';
import { fetchCloudinaryImageAsBase64 } from '../cloudinary';
import { sealPrivateRubric, unsealPrivateRubric, validateBase64Image } from '../security';
import {
  buildDeterministicMatchId,
  buildDeterministicNotificationId,
  calculateWeightedMatchScore,
  computeHeuristicMatch,
  computeTokenOverlapScore,
  createSanitizedAgentLog,
  getAnonymousRoleLabel,
  getParticipantRole,
  normalizeVisualFeatures,
  prefilterCandidateReports,
  resolveContactRequestStatus,
  resolveConversationLifecycleStatus,
  resolveMatchLifecycleStatus,
  resolveRecoveryLifecycleStatus,
  sanitizeChatMessage,
  sanitizeSafetyReportReason,
  sanitizeText,
  validateContactRequestResponse,
  validateContactRequestTransition,
  validateConversationTransition,
  validateFinderVerificationAction,
  validateHandoverConfirmation,
  validateMeetingAction,
  validateRecoveryTransition,
} from '../../src/shared/engine';
import type {
  AgentLog,
  ContactRequestRecord,
  ContactRequestResponseAction,
  ContactRequestStatus,
  ConversationLifecycleStatus,
  FinderVerificationAction,
  ItemReport,
  MatchLifecycleStatus,
  MatchScoreBreakdown,
  MeetingActionType,
  MeetingProposal,
  MessageKind,
  NotificationItem,
  NotificationType,
  ParticipantRole,
  RecoveryLifecycleStatus,
  RecoveryStatus,
  SafetyReportReason,
  SafetyReportRecord,
  VerificationStatus,
  VisualFeatures,
} from '../../src/shared/types';

export class WorkflowError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'WorkflowError';
    this.statusCode = statusCode;
  }
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

// ============================================================================
// 1. VISION AGENT
// ============================================================================
export async function runVisionAgent(params: {
  ownerUid: string;
  reportId: string;
  imageUrls?: string[];
  imageBase64?: string;
  mimeType?: string;
  itemName?: string;
}): Promise<{ visualFeatures: VisualFeatures; log: AgentLog }> {
  const startedAt = Date.now();
  const inlineParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];

  if (params.imageUrls && params.imageUrls.length > 0) {
    for (const url of params.imageUrls.slice(0, 4)) {
      const fetched = await fetchCloudinaryImageAsBase64(url);
      inlineParts.push({
        inlineData: {
          mimeType: fetched.mimeType,
          data: fetched.base64,
        },
      });
    }
  } else if (params.imageBase64 && params.mimeType) {
    const validation = validateBase64Image(params.imageBase64, params.mimeType);
    if (!validation.valid || !validation.cleanedBase64 || !validation.normalizedMimeType) {
      throw new Error(validation.error ?? 'Invalid image upload.');
    }
    inlineParts.push({
      inlineData: {
        mimeType: validation.normalizedMimeType,
        data: validation.cleanedBase64,
      },
    });
  } else {
    throw new Error(
      'At least one valid Cloudinary photograph URL or image payload is required for Vision analysis.',
    );
  }

  const raw = await generateStructuredJson<Partial<VisualFeatures>>({
    systemInstruction:
      'You are FINDR AI Vision Agent. Inspect the provided photograph(s) of a lost or found personal belonging and extract objective, visible physical attributes. If the photograph is blurry, dark, or does not clearly depict a personal item, set clarity to "unclear" and honestly report what is visible without guessing or fabricating brand names.',
    contents: {
      parts: [
        ...inlineParts,
        {
          text: `Analyze ${
            inlineParts.length === 1 ? 'this photograph' : `these ${inlineParts.length} photographs`
          } for a Lost & Found report${
            params.itemName ? ` labeled "${sanitizeText(params.itemName, 120)}"` : ''
          }. Extract category, primary color, secondary colors, shape, brand (or "Unknown" if not visibly marked), up to 8 visible physical characteristics, image clarity, and a concise 1-2 sentence objective summary.`,
        },
      ],
    },
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        category: { type: Type.STRING },
        primaryColor: { type: Type.STRING },
        secondaryColors: { type: Type.ARRAY, items: { type: Type.STRING } },
        shape: { type: Type.STRING },
        brand: { type: Type.STRING },
        visibleCharacteristics: { type: Type.ARRAY, items: { type: Type.STRING } },
        clarity: { type: Type.STRING, enum: ['clear', 'partial', 'unclear'] },
        summary: { type: Type.STRING },
      },
      required: [
        'category',
        'primaryColor',
        'secondaryColors',
        'shape',
        'brand',
        'visibleCharacteristics',
        'clarity',
        'summary',
      ],
    },
    thinkingLevel: ThinkingLevel.LOW,
  });

  const visualFeatures = normalizeVisualFeatures(raw);
  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.ownerUid,
    agent: 'VISION_AGENT',
    action: 'extract_visual_features',
    status: 'completed',
    summary: `Analyzed ${inlineParts.length} photograph(s) and extracted visual profile (${visualFeatures.clarity} clarity, ${visualFeatures.primaryColor} ${visualFeatures.category}).`,
    relatedId: params.reportId,
    durationMs: Date.now() - startedAt,
  });

  return { visualFeatures, log };
}

// ============================================================================
// 2. MATCHING AGENT (Two-Stage: Cheap Geo/Category Prefilter -> Gemini Scoring)
// ============================================================================
export interface CandidateMatchResult {
  matchId: string;
  candidateReportId: string;
  lostReportId: string;
  foundReportId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  breakdown: MatchScoreBreakdown;
  matchingCharacteristics: string[];
  locationCompatibility: string;
  timeCompatibility: string;
  distanceMeters?: number;
  searchRadiusMeters?: number;
  matchStatus: MatchLifecycleStatus;
  recoveryLifecycleStatus: RecoveryLifecycleStatus;
  explanation: string;
}

export interface MatchingPrefilterStats {
  totalOppositeReports: number;
  shortlistedCount: number;
  effectiveRadiusMeters: number;
  excludedByRadius: number;
  excludedByCategory: number;
  excludedByTimeline: number;
  excludedAsDuplicate: number;
  skippedGemini: boolean;
  usedFallbackScoring: boolean;
}

export async function runMatchingAgent(params: {
  ownerUid: string;
  sourceReport: ItemReport;
  oppositeReports: ItemReport[];
  existingMatchIds?: string[];
  maxRadiusMeters?: number;
  allowProgressiveRadiusExpansion?: boolean;
}): Promise<{
  matches: CandidateMatchResult[];
  prefilterStats: MatchingPrefilterStats;
  log: AgentLog;
}> {
  const startedAt = Date.now();
  const prefilter = prefilterCandidateReports({
    sourceReport: params.sourceReport,
    oppositeReports: params.oppositeReports,
    existingMatchIds: params.existingMatchIds,
    maxRadiusMeters: params.maxRadiusMeters,
    allowProgressiveRadiusExpansion: params.allowProgressiveRadiusExpansion,
    maxShortlist: 6,
  });

  // Cost & reliability optimization: skip Gemini completely when zero candidates pass prefilter
  if (prefilter.shortlisted.length === 0) {
    const prefilterStats: MatchingPrefilterStats = {
      totalOppositeReports: params.oppositeReports.length,
      shortlistedCount: 0,
      effectiveRadiusMeters: prefilter.effectiveRadiusMeters,
      excludedByRadius: prefilter.excludedByRadius,
      excludedByCategory: prefilter.excludedByCategory,
      excludedByTimeline: prefilter.excludedByTimeline,
      excludedAsDuplicate: prefilter.excludedAsDuplicate,
      skippedGemini: true,
      usedFallbackScoring: false,
    };

    const log = createSanitizedAgentLog({
      id: makeId('log'),
      ownerUid: params.ownerUid,
      agent: 'MATCHING_AGENT',
      action: 'prefilter_skip_gemini',
      status: 'completed',
      summary: `Prefiltered ${params.oppositeReports.length} opposite report(s); 0 shortlisted within ${prefilter.effectiveRadiusMeters}m. Skipped Gemini inference.`,
      relatedId: params.sourceReport.id,
      durationMs: Date.now() - startedAt,
    });
    return { matches: [], prefilterStats, log };
  }

  let usedFallbackScoring = false;
  let evalById = new Map<
    string,
    {
      candidateReportId: string;
      visualSimilarity: number;
      descriptionSimilarity: number;
      matchingCharacteristics: string[];
      explanation: string;
    }
  >();

  try {
    const aiEvaluations = await generateStructuredJson<
      Array<{
        candidateReportId: string;
        visualSimilarity: number;
        descriptionSimilarity: number;
        matchingCharacteristics: string[];
        explanation: string;
      }>
    >({
      systemInstruction:
        'You are FINDR AI Matching Agent. Compare a newly submitted Lost or Found report against shortlisted opposite-type candidates. Score visualSimilarity (0-100) and descriptionSimilarity (0-100) conservatively and honestly. If neither report has visualFeatures (no photos), keep visualSimilarity <= 45. Never claim ownership is verified based on similarity alone and never include personal names, emails, or exact coordinates. If items are clearly different objects, score below 20.',
      contents: JSON.stringify({
        sourceReport: {
          id: params.sourceReport.id,
          type: params.sourceReport.type,
          itemName: params.sourceReport.itemName,
          category: params.sourceReport.category,
          description: params.sourceReport.description,
          location: params.sourceReport.locationName || params.sourceReport.location,
          locationType: params.sourceReport.locationType ?? 'venue',
          occurredAt: params.sourceReport.occurredAt,
          visualFeatures: params.sourceReport.visualFeatures ?? null,
        },
        candidates: prefilter.shortlisted.map((item) => ({
          candidateReportId: item.candidate.id,
          type: item.candidate.type,
          itemName: item.candidate.itemName,
          category: item.candidate.category,
          description: item.candidate.description,
          location: item.candidate.locationName || item.candidate.location,
          locationType: item.candidate.locationType ?? 'venue',
          occurredAt: item.candidate.occurredAt,
          visualFeatures: item.candidate.visualFeatures ?? null,
          groundedLocationScore: item.locationScore,
          groundedTemporalScore: item.temporalScore,
        })),
      }),
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            candidateReportId: { type: Type.STRING },
            visualSimilarity: { type: Type.NUMBER },
            descriptionSimilarity: { type: Type.NUMBER },
            matchingCharacteristics: { type: Type.ARRAY, items: { type: Type.STRING } },
            explanation: { type: Type.STRING },
          },
          required: [
            'candidateReportId',
            'visualSimilarity',
            'descriptionSimilarity',
            'matchingCharacteristics',
            'explanation',
          ],
        },
      },
      thinkingLevel: ThinkingLevel.LOW,
    });
    evalById = new Map(aiEvaluations.map((e) => [e.candidateReportId, e]));
  } catch {
    // Graceful degradation when Gemini API is unavailable or rate-limited (TC-AI-011)
    usedFallbackScoring = true;
  }

  const results: CandidateMatchResult[] = [];

  for (const item of prefilter.shortlisted) {
    const { candidate, lost, found } = item;
    const matchId = buildDeterministicMatchId(lost.id, found.id);
    const hasVisualMetadata = Boolean(lost.visualFeatures || found.visualFeatures);

    let breakdown: MatchScoreBreakdown;
    let matchingCharacteristics: string[];
    let explanation: string;

    const aiEval = !usedFallbackScoring ? evalById.get(candidate.id) : undefined;
    if (aiEval) {
      const cappedVisual = hasVisualMetadata
        ? aiEval.visualSimilarity
        : Math.min(45, aiEval.visualSimilarity);
      breakdown = calculateWeightedMatchScore({
        visualScore: cappedVisual,
        descriptionScore: aiEval.descriptionSimilarity,
        locationScore: item.locationScore,
        temporalScore: item.temporalScore,
      });
      matchingCharacteristics = aiEval.matchingCharacteristics
        .map((c) => sanitizeText(c, 120))
        .filter(Boolean)
        .slice(0, 8);
      explanation = sanitizeText(aiEval.explanation, 1400);
    } else {
      const heuristic = computeHeuristicMatch(lost, found);
      breakdown = heuristic.breakdown;
      matchingCharacteristics = heuristic.matchingCharacteristics;
      explanation = `${heuristic.explanation} (Computed via resilient fallback scoring.)`;
    }

    if (breakdown.overallScore < 45) continue;

    results.push({
      matchId,
      candidateReportId: candidate.id,
      lostReportId: lost.id,
      foundReportId: found.id,
      lostOwnerUid: lost.reporterUid,
      foundOwnerUid: found.reporterUid,
      breakdown,
      matchingCharacteristics,
      locationCompatibility: item.locationSummary,
      timeCompatibility: item.temporalSummary,
      distanceMeters: item.distanceMeters,
      searchRadiusMeters: item.searchRadiusMeters,
      matchStatus: 'Potential Match',
      recoveryLifecycleStatus: 'Pending Verification',
      explanation,
    });
  }

  results.sort((a, b) => b.breakdown.overallScore - a.breakdown.overallScore);
  const topMatches = results.slice(0, 5);

  const prefilterStats: MatchingPrefilterStats = {
    totalOppositeReports: params.oppositeReports.length,
    shortlistedCount: prefilter.shortlisted.length,
    effectiveRadiusMeters: prefilter.effectiveRadiusMeters,
    excludedByRadius: prefilter.excludedByRadius,
    excludedByCategory: prefilter.excludedByCategory,
    excludedByTimeline: prefilter.excludedByTimeline,
    excludedAsDuplicate: prefilter.excludedAsDuplicate,
    skippedGemini: false,
    usedFallbackScoring,
  };

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.ownerUid,
    agent: 'MATCHING_AGENT',
    action: usedFallbackScoring ? 'rank_weighted_matches_fallback' : 'rank_weighted_matches',
    status: 'completed',
    summary: `Prefiltered ${params.oppositeReports.length} report(s) to ${prefilter.shortlisted.length} shortlisted candidate(s) within ${prefilter.effectiveRadiusMeters}m; ranked ${topMatches.length} potential match(es)${usedFallbackScoring ? ' via resilient fallback' : ''}.`,
    relatedId: params.sourceReport.id,
    durationMs: Date.now() - startedAt,
  });

  return { matches: topMatches, prefilterStats, log };
}

// ============================================================================
// 3. VERIFICATION AGENT (Challenge Questions + Chat-Assisted Private Check)
// ============================================================================
export async function runVerificationQuestionsAgent(params: {
  ownerUid: string;
  matchId: string;
  itemName: string;
  category: string;
  privateCharacteristics: string;
}): Promise<{
  questions: string[];
  sealedRubric: string;
  log: AgentLog;
}> {
  const startedAt = Date.now();
  const cleanSecret = sanitizeText(params.privateCharacteristics, 1000);
  if (cleanSecret.length < 5) {
    throw new Error('Private identifying characteristics are required to generate ownership questions.');
  }

  const aiResult = await generateStructuredJson<{ questions: string[] }>({
    systemInstruction:
      'You are FINDR AI Verification Agent. Generate 2 to 3 targeted ownership verification questions based on the private identifying characteristics provided. CRITICAL SECURITY RULE: NEVER reveal, hint at, or quote the private answer, serial number, engraving, or hidden detail inside the questions.',
    contents: JSON.stringify({
      itemName: sanitizeText(params.itemName, 120),
      category: sanitizeText(params.category, 80),
      privateIdentifyingCharacteristics: cleanSecret,
    }),
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        questions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: ['questions'],
    },
    thinkingLevel: ThinkingLevel.LOW,
  });

  const questions = (aiResult.questions ?? [])
    .map((q) => sanitizeText(q, 240))
    .filter((q) => q.length >= 8)
    .slice(0, 3);

  if (questions.length === 0) {
    throw new Error('Verification Agent could not derive safe ownership questions from the provided details.');
  }

  const sealedRubric = sealPrivateRubric({
    privateCharacteristics: cleanSecret,
    questions,
  });

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.ownerUid,
    agent: 'VERIFICATION_AGENT',
    action: 'generate_ownership_questions',
    status: 'completed',
    summary: `Generated ${questions.length} private ownership challenge question(s) and sealed rubric with AES-256-GCM.`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
    sensitiveStringsToRedact: [cleanSecret],
  });

  return { questions, sealedRubric, log };
}

export async function runVerificationEvaluationAgent(params: {
  ownerUid: string;
  matchId: string;
  sealedRubric: string;
  submittedAnswers: string[];
}): Promise<{
  verdict: 'pending' | 'verified' | 'rejected';
  rationale: string;
  requiresHumanConfirmation: true;
  log: AgentLog;
}> {
  const startedAt = Date.now();
  const unsealed = unsealPrivateRubric(params.sealedRubric);
  if (!unsealed) {
    throw new Error(
      'Unable to unseal the verification rubric. Regenerate verification questions from the item owner session.',
    );
  }

  const cleanAnswers = params.submittedAnswers.map((a) => sanitizeText(a, 500)).slice(0, 5);

  if (cleanAnswers.length === 0 || cleanAnswers.every((a) => a.length < 2)) {
    throw new Error('Please answer the ownership verification questions before submitting.');
  }

  const aiResult = await generateStructuredJson<{
    verdict: 'pending' | 'verified' | 'rejected';
    rationale: string;
  }>({
    systemInstruction:
      'You are FINDR AI Verification Agent. Evaluate whether the claimant answers match the hidden private identifying details. Return "verified" only if the claimant accurately demonstrates knowledge of the private details, "pending" if partially accurate or ambiguous requiring manual follow-up, or "rejected" if clearly inconsistent or fabricated. CRITICAL SECURITY RULE: NEVER reveal or quote the hidden private details in the rationale.',
    contents: JSON.stringify({
      questionsAsked: unsealed.questions,
      claimantAnswers: cleanAnswers,
      privateGroundTruth: unsealed.privateCharacteristics,
    }),
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        verdict: { type: Type.STRING, enum: ['pending', 'verified', 'rejected'] },
        rationale: { type: Type.STRING },
      },
      required: ['verdict', 'rationale'],
    },
    thinkingLevel: ThinkingLevel.LOW,
  });

  const verdict: 'pending' | 'verified' | 'rejected' =
    aiResult.verdict === 'verified' || aiResult.verdict === 'rejected'
      ? aiResult.verdict
      : 'pending';

  let rationale = sanitizeText(aiResult.rationale, 900);
  const overlapWithSecret = computeTokenOverlapScore(rationale, unsealed.privateCharacteristics);
  if (overlapWithSecret > 75) {
    rationale =
      verdict === 'verified'
        ? 'Claimant responses align with the private identifying record. Explicit Finder confirmation is still required prior to handover.'
        : verdict === 'rejected'
        ? 'Claimant responses did not match the private identifying record.'
        : 'Claimant responses were partially consistent and require follow-up questions from the Finder.';
  }

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.ownerUid,
    agent: 'VERIFICATION_AGENT',
    action: 'evaluate_claimant_answers',
    status: 'completed',
    summary: `Evaluated ownership submission; returned verdict "${verdict}" (human confirmation required before handover).`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
    sensitiveStringsToRedact: [unsealed.privateCharacteristics, ...cleanAnswers],
  });

  return {
    verdict,
    rationale,
    requiresHumanConfirmation: true,
    log,
  };
}

/**
 * Gemini-assisted privacy-preserving chat verification helper.
 * Compares the Lost Item Owner's conversation messages against the AES-256-GCM sealed
 * private identifying record WITHOUT ever exposing the private record, quoting secret answers,
 * or auto-approving handover. Only the Verified Finder can confirm ownership.
 */
export async function runChatVerificationAssistAgent(params: {
  ownerUid: string;
  matchId: string;
  itemName: string;
  sealedRubric?: string;
  conversationMessages: Array<{ senderRole: ParticipantRole; text: string }>;
}): Promise<{
  assessment: 'consistent' | 'needs_more_info' | 'inconsistent';
  rationale: string;
  suggestedFollowUpQuestion: string;
  aiCannotApproveHandover: true;
  log: AgentLog;
}> {
  const startedAt = Date.now();
  const sanitizedMsgs = params.conversationMessages
    .slice(-16)
    .map((m) => ({
      role: m.senderRole === 'owner' ? 'Lost Item Owner' : 'Verified Finder',
      text: sanitizeChatMessage(m.text),
    }))
    .filter((m) => m.text.length > 0);

  if (sanitizedMsgs.length === 0) {
    throw new Error('Exchange at least one message before running an AI verification check.');
  }

  const unsealed = params.sealedRubric ? unsealPrivateRubric(params.sealedRubric) : null;
  const privateGroundTruth = unsealed?.privateCharacteristics ?? '';

  let assessment: 'consistent' | 'needs_more_info' | 'inconsistent' = 'needs_more_info';
  let rationale =
    'More specific identifying detail is needed from the Lost Item Owner before confirming ownership.';
  let suggestedFollowUpQuestion =
    'Could you describe a distinct personal detail or hidden marking on the item that is not visible in the listing?';
  let usedFallback = false;

  try {
    const aiResult = await generateStructuredJson<{
      assessment: 'consistent' | 'needs_more_info' | 'inconsistent';
      rationale: string;
      suggestedFollowUpQuestion: string;
    }>({
      systemInstruction:
        'You are FINDR AI Verification Assistant supporting a human Finder during a private Lost & Found conversation. Analyze whether the Lost Item Owner responses in the chat are consistent with the item and (when present) the encrypted private identifying details. CRITICAL PRIVACY & SAFETY RULES: (1) NEVER reveal, quote, or hint at any private ground-truth answer, engraving, serial number, or hidden detail in your rationale or suggested follow-up question. (2) NEVER claim AI approves ownership or handover—state clearly that the Finder makes the final decision.',
      contents: JSON.stringify({
        itemName: sanitizeText(params.itemName, 120),
        hasPrivateGroundTruth: Boolean(privateGroundTruth),
        privateGroundTruth: privateGroundTruth || undefined,
        conversationTranscript: sanitizedMsgs,
      }),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          assessment: {
            type: Type.STRING,
            enum: ['consistent', 'needs_more_info', 'inconsistent'],
          },
          rationale: { type: Type.STRING },
          suggestedFollowUpQuestion: { type: Type.STRING },
        },
        required: ['assessment', 'rationale', 'suggestedFollowUpQuestion'],
      },
      thinkingLevel: ThinkingLevel.LOW,
    });

    assessment =
      aiResult.assessment === 'consistent' || aiResult.assessment === 'inconsistent'
        ? aiResult.assessment
        : 'needs_more_info';
    rationale = sanitizeText(aiResult.rationale, 600);
    suggestedFollowUpQuestion = sanitizeText(aiResult.suggestedFollowUpQuestion, 240);
  } catch {
    usedFallback = true;
    const ownerText = sanitizedMsgs
      .filter((m) => m.role === 'Lost Item Owner')
      .map((m) => m.text)
      .join(' ');
    const overlap = privateGroundTruth ? computeTokenOverlapScore(ownerText, privateGroundTruth) : 0;
    assessment =
      !privateGroundTruth || ownerText.length < 15
        ? 'needs_more_info'
        : overlap >= 35
        ? 'consistent'
        : overlap >= 15
        ? 'needs_more_info'
        : 'inconsistent';
    rationale =
      assessment === 'consistent'
        ? 'Owner chat details align with the sealed record (fallback heuristic check). Only the Verified Finder can confirm ownership.'
        : assessment === 'inconsistent'
        ? 'Owner chat details did not align with the sealed identifying record (fallback heuristic check). Ask another clarifying question or decline.'
        : 'Not enough specific private ownership details have been provided yet (fallback heuristic check). Only the Verified Finder can confirm ownership.';
  }

  // Defense-in-depth non-disclosure filter against sealed ground truth
  if (privateGroundTruth) {
    if (computeTokenOverlapScore(rationale, privateGroundTruth) > 60) {
      rationale =
        assessment === 'consistent'
          ? 'The owner’s conversation responses align with the protected record. Only you as the Verified Finder can decide whether to confirm ownership.'
          : assessment === 'inconsistent'
          ? 'The conversation responses do not align with the protected identifying details. Consider asking another clarifying question or declining.'
          : 'More specific identifying detail is needed from the Lost Item Owner before confirming ownership.';
    }
    if (computeTokenOverlapScore(suggestedFollowUpQuestion, privateGroundTruth) > 55) {
      suggestedFollowUpQuestion =
        'Could you describe a distinct personal detail or hidden marking on the item that is not visible in the listing?';
    }
  }

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.ownerUid,
    agent: 'VERIFICATION_AGENT',
    action: 'assist_chat_verification',
    status: 'completed',
    summary: `Analyzed ${sanitizedMsgs.length} private chat message(s); returned advisory assessment "${assessment}"${usedFallback ? ' via resilient fallback' : ''} (Finder decision required).`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
    sensitiveStringsToRedact: privateGroundTruth ? [privateGroundTruth] : undefined,
  });

  return {
    assessment,
    rationale,
    suggestedFollowUpQuestion,
    aiCannotApproveHandover: true,
    log,
  };
}

// ============================================================================
// 4. NOTIFICATION AGENT (With Duplicate Prevention & Zero PII Exposure)
// ============================================================================
export function runNotificationAgent(params: {
  ownerUid: string;
  senderUid: string;
  recipientUids: string[];
  type: NotificationType;
  title: string;
  message: string;
  relatedMatchId: string;
  deterministic?: boolean;
  eventKey?: string;
}): { notifications: NotificationItem[]; log: AgentLog } {
  const startedAt = Date.now();
  const uniqueRecipients = Array.from(new Set(params.recipientUids.filter(Boolean)));
  const now = new Date().toISOString();

  const notifications: NotificationItem[] = uniqueRecipients.map((recipientUid) => ({
    id: params.deterministic
      ? buildDeterministicNotificationId({
          type: params.type,
          matchId: params.relatedMatchId,
          recipientUid,
          eventKey: params.eventKey,
        })
      : makeId('notif'),
    recipientUid,
    senderUid: params.senderUid,
    type: params.type,
    title: sanitizeText(params.title, 120),
    message: sanitizeText(params.message, 360),
    relatedMatchId: sanitizeText(params.relatedMatchId, 128),
    read: false,
    createdAt: now,
  }));

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.ownerUid,
    agent: 'NOTIFICATION_AGENT',
    action: `dispatch_${params.type}`,
    status: 'completed',
    summary: `Prepared ${notifications.length} privacy-safe notification(s) for ${params.type.replace(/_/g, ' ')}.`,
    relatedId: params.relatedMatchId,
    durationMs: Date.now() - startedAt,
  });

  return { notifications, log };
}

// ============================================================================
// 5. PRIVACY-FIRST CONTACT REQUEST, CONVERSATION, SAFETY & RECOVERY AGENTS
// ============================================================================
export function runContactInitiationAgent(params: {
  actorUid: string;
  matchId: string;
  lostReportId?: string;
  foundReportId?: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentStatus: RecoveryStatus;
  currentMatchStatus?: string;
  currentContactRequestStatus?: string;
  hasConversation?: boolean;
  initialMessage?: string;
}): {
  contactRequestId: string;
  conversationId: string;
  contactRequest: ContactRequestRecord;
  matchStatus: MatchLifecycleStatus;
  contactRequestStatus: ContactRequestStatus;
  conversationStatus: ConversationLifecycleStatus;
  recoveryLifecycleStatus: RecoveryLifecycleStatus;
  recoveryStatus: RecoveryStatus;
  openingMessage: {
    id: string;
    senderUid: string;
    senderRole: ParticipantRole;
    kind: MessageKind;
    text: string;
  };
  notifications: NotificationItem[];
  logs: AgentLog[];
} {
  const startedAt = Date.now();
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });

  if (actorRole !== 'owner') {
    throw new WorkflowError(
      'Only the Lost Item Owner may initiate contact with the Verified Finder.',
      403,
    );
  }

  // Strictly separated lifecycles: Contact Request transitions NEVER mutate MatchStatus into "Contact Requested".
  // Both "Potential Match" AND "Confirmed Match" (including legacy "Ownership Confirmed" records) allow
  // initiating a Contact Request when no request or conversation exists yet.
  const effectiveMatchStatus = resolveMatchLifecycleStatus({
    matchStatus: params.currentMatchStatus,
    recoveryStatus: params.currentStatus,
    hasConversation: params.hasConversation ?? false,
  });

  const effectiveContactRequestStatus = resolveContactRequestStatus({
    contactRequestStatus: params.currentContactRequestStatus,
    hasConversation: params.hasConversation ?? false,
    recoveryStatus: params.currentStatus,
  });

  const requestCheck = validateContactRequestTransition({
    currentContactRequestStatus: effectiveContactRequestStatus,
    nextContactRequestStatus: 'Pending',
    matchStatus: effectiveMatchStatus,
    actorRole: 'owner',
    hasConversation: params.hasConversation ?? false,
  });
  if (!requestCheck.allowed) {
    throw new WorkflowError(
      requestCheck.reason ?? 'Unable to create contact request for this match.',
      requestCheck.duplicate ? 409 : 400,
    );
  }

  const cleanTitle = sanitizeText(params.itemTitle, 120);
  const openingText = sanitizeChatMessage(
    params.initialMessage ||
      `Hello, I believe the "${cleanTitle}" you found may be mine. I am ready to answer any ownership verification questions you have.`,
  );

  const nowIso = new Date().toISOString();
  const contactRequest: ContactRequestRecord = {
    id: params.matchId,
    matchId: params.matchId,
    lostReportId: params.lostReportId ?? '',
    foundReportId: params.foundReportId ?? '',
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
    participants: [params.lostOwnerUid, params.foundOwnerUid],
    itemTitle: cleanTitle,
    status: 'Pending',
    initialMessage: openingText,
    requestedByUid: params.actorUid,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const notif = runNotificationAgent({
    ownerUid: params.actorUid,
    senderUid: params.actorUid,
    recipientUids: [params.foundOwnerUid],
    type: 'contact_requested',
    title: 'New contact request from Lost Item Owner',
    message: `A Lost Item Owner requested private contact regarding "${cleanTitle}". Accept or decline in Messages before opening a conversation.`,
    relatedMatchId: params.matchId,
    deterministic: true,
  });

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.actorUid,
    agent: 'RECOVERY_AGENT',
    action: 'create_contact_request',
    status: 'completed',
    summary: `Lost Item Owner created Contact Request ("Pending"); match remains "${effectiveMatchStatus}", conversation remains "Not Started".`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  const nextRecoveryLifecycleStatus = resolveRecoveryLifecycleStatus({
    recoveryStatus: params.currentStatus,
  });
  // Never regress a match that is already Ownership Confirmed / later in the timeline
  const nextRecoveryStatus: RecoveryStatus =
    effectiveMatchStatus === 'Confirmed Match' ? params.currentStatus : 'Contact Requested';

  return {
    contactRequestId: params.matchId,
    conversationId: params.matchId,
    contactRequest,
    matchStatus: effectiveMatchStatus,
    contactRequestStatus: 'Pending',
    conversationStatus: 'Not Started',
    recoveryLifecycleStatus: nextRecoveryLifecycleStatus,
    recoveryStatus: nextRecoveryStatus,
    openingMessage: {
      id: makeId('msg'),
      senderUid: params.actorUid,
      senderRole: 'owner',
      kind: 'chat',
      text: openingText,
    },
    notifications: notif.notifications,
    logs: [log, notif.log],
  };
}

export function runContactRequestResponseAgent(params: {
  actorUid: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentMatchStatus?: string;
  currentContactRequestStatus?: string;
  currentRecoveryStatus: RecoveryStatus;
  currentConversationStatus?: string;
  action: ContactRequestResponseAction;
}): {
  action: ContactRequestResponseAction;
  matchStatus: MatchLifecycleStatus;
  contactRequestStatus: ContactRequestStatus;
  conversationStatus: ConversationLifecycleStatus;
  conversationCreated: boolean;
  recoveryStatus: RecoveryStatus;
  systemMessageText: string;
  notifications: NotificationItem[];
  logs: AgentLog[];
} {
  const startedAt = Date.now();
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });

  const currentMatchStatus = resolveMatchLifecycleStatus({
    matchStatus: params.currentMatchStatus,
    recoveryStatus: params.currentRecoveryStatus,
    hasConversation: false,
  });
  const currentContactRequestStatus = resolveContactRequestStatus({
    contactRequestStatus: params.currentContactRequestStatus,
    recoveryStatus: params.currentRecoveryStatus,
  });
  const currentConversationStatus = resolveConversationLifecycleStatus({
    conversationStatus: params.currentConversationStatus,
    hasConversation: false,
    recoveryStatus: params.currentRecoveryStatus,
  });

  const check = validateContactRequestResponse({
    actorRole,
    currentMatchStatus,
    currentContactRequestStatus,
    currentConversationStatus,
    action: params.action,
  });

  if (
    !check.allowed ||
    !check.nextMatchStatus ||
    !check.nextContactRequestStatus ||
    !check.nextConversationStatus ||
    !check.nextRecoveryStatus
  ) {
    const isAuthFailure =
      !actorRole ||
      (params.action === 'cancel' && actorRole !== 'owner') ||
      (params.action !== 'cancel' && actorRole !== 'finder');
    throw new WorkflowError(
      check.reason ?? 'Unable to respond to contact request.',
      isAuthFailure ? 403 : 400,
    );
  }

  const cleanTitle = sanitizeText(params.itemTitle, 120);
  const isAccept = params.action === 'accept';
  const isCancel = params.action === 'cancel';

  const systemMessageText = isAccept
    ? 'Verified Finder accepted the contact request. Private conversation is now active for ownership verification.'
    : isCancel
    ? 'Lost Item Owner cancelled the pending contact request.'
    : 'Verified Finder declined the contact request. No private conversation was opened.';

  const recipientUid = isCancel ? params.foundOwnerUid : params.lostOwnerUid;
  const notifType: NotificationType = isAccept
    ? 'contact_accepted'
    : isCancel
    ? 'contact_cancelled'
    : 'contact_declined';
  const notifTitle = isAccept
    ? 'Contact request accepted'
    : isCancel
    ? 'Contact request cancelled'
    : 'Contact request declined';
  const notifMessage = isAccept
    ? `Verified Finder accepted your contact request for "${cleanTitle}". A private conversation is now active in Messages.`
    : isCancel
    ? `Lost Item Owner cancelled their pending contact request for "${cleanTitle}".`
    : `Verified Finder declined the contact request for "${cleanTitle}". Your original lost report remains active for other matches.`;

  const notif = runNotificationAgent({
    ownerUid: params.actorUid,
    senderUid: params.actorUid,
    recipientUids: [recipientUid],
    type: notifType,
    title: notifTitle,
    message: notifMessage,
    relatedMatchId: params.matchId,
    deterministic: true,
  });

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.actorUid,
    agent: 'RECOVERY_AGENT',
    action: isAccept
      ? 'finder_accept_contact_request'
      : isCancel
      ? 'owner_cancel_contact_request'
      : 'finder_decline_contact_request',
    status: 'completed',
    summary: `Contact request -> "${check.nextContactRequestStatus}", match -> "${check.nextMatchStatus}", conversation -> "${check.nextConversationStatus}".`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  return {
    action: params.action,
    matchStatus: check.nextMatchStatus,
    contactRequestStatus: check.nextContactRequestStatus,
    conversationStatus: check.nextConversationStatus,
    conversationCreated: isAccept,
    recoveryStatus: check.nextRecoveryStatus,
    systemMessageText,
    notifications: notif.notifications,
    logs: [log, notif.log],
  };
}

export function runChatMessageValidationAgent(params: {
  actorUid: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentStatus: RecoveryStatus;
  conversationStatus?: string;
  contactRequestStatus?: string;
  blockedByUid?: string;
  kind: MessageKind;
  text: string;
}): {
  message: {
    id: string;
    conversationId: string;
    matchId: string;
    senderUid: string;
    senderRole: ParticipantRole;
    kind: MessageKind;
    text: string;
    createdAt: string;
  };
  nextMatchStatus: MatchLifecycleStatus;
  nextConversationStatus: ConversationLifecycleStatus;
  nextRecoveryStatus: RecoveryStatus;
  notifications: NotificationItem[];
  log: AgentLog;
} {
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });
  if (!actorRole) {
    throw new WorkflowError(
      'Unauthorized: only participants of this match may send messages.',
      403,
    );
  }

  if (params.blockedByUid) {
    throw new WorkflowError(
      'This conversation has been blocked and archived. No further messages may be sent.',
      403,
    );
  }

  const effectiveConversationStatus = resolveConversationLifecycleStatus({
    conversationStatus: params.conversationStatus,
    hasConversation:
      params.conversationStatus !== 'Not Started' &&
      params.conversationStatus !== 'Pending',
    blockedByUid: params.blockedByUid,
    recoveryStatus: params.currentStatus,
  });

  if (
    effectiveConversationStatus === 'Completed' ||
    effectiveConversationStatus === 'Archived' ||
    params.currentStatus === 'Match Rejected' ||
    params.currentStatus === 'Cancelled' ||
    params.currentStatus === 'Rejected' ||
    params.currentStatus === 'Successfully Recovered' ||
    params.currentStatus === 'Recovered'
  ) {
    throw new WorkflowError(
      `This conversation is closed ("${effectiveConversationStatus}") and read-only.`,
      400,
    );
  }

  if (
    effectiveConversationStatus === 'Not Started' ||
    params.contactRequestStatus === 'Pending' ||
    params.contactRequestStatus === 'Declined' ||
    params.contactRequestStatus === 'Cancelled'
  ) {
    throw new WorkflowError(
      'Private messaging unlocks only after the Verified Finder accepts the contact request.',
      400,
    );
  }

  const cleanText = sanitizeChatMessage(params.text);
  if (cleanText.length < 1) {
    throw new WorkflowError('Message cannot be empty.', 400);
  }

  let nextRecoveryStatus: RecoveryStatus = params.currentStatus;
  if (params.currentStatus === 'Contact Requested') {
    nextRecoveryStatus =
      params.kind === 'ownership_question' ? 'Ownership Verification' : 'Conversation Active';
  } else if (
    params.currentStatus === 'Conversation Active' &&
    (params.kind === 'ownership_question' || params.kind === 'ownership_response')
  ) {
    nextRecoveryStatus = 'Ownership Verification';
  }

  const nextMatchStatus = resolveMatchLifecycleStatus({
    recoveryStatus: nextRecoveryStatus,
    hasConversation: true,
  });
  const nextConversationStatus: ConversationLifecycleStatus = 'Active';

  const recipientUid = actorRole === 'owner' ? params.foundOwnerUid : params.lostOwnerUid;
  const senderLabel = getAnonymousRoleLabel(actorRole, false);
  const cleanTitle = sanitizeText(params.itemTitle, 100);

  let notifType: NotificationType = 'new_message';
  let notifTitle = `New message from ${senderLabel}`;
  let notifMessage = `${senderLabel} sent a private message regarding "${cleanTitle}". Open Messages to reply.`;

  if (params.kind === 'ownership_question' && actorRole === 'finder') {
    notifType = 'ownership_question_received';
    notifTitle = 'Ownership verification question received';
    notifMessage = `Verified Finder asked an ownership question regarding "${cleanTitle}". Open Messages to respond privately.`;
  } else if (params.kind === 'ownership_response' && actorRole === 'owner') {
    notifType = 'ownership_info_submitted';
    notifTitle = 'Ownership details submitted by Lost Item Owner';
    notifMessage = `Lost Item Owner responded with ownership details for "${cleanTitle}". Review in Messages.`;
  }

  const notif = runNotificationAgent({
    ownerUid: params.actorUid,
    senderUid: params.actorUid,
    recipientUids: [recipientUid],
    type: notifType,
    title: notifTitle,
    message: notifMessage,
    relatedMatchId: params.matchId,
  });

  const nowIso = new Date().toISOString();
  return {
    message: {
      id: makeId('msg'),
      conversationId: params.matchId,
      matchId: params.matchId,
      senderUid: params.actorUid,
      senderRole: actorRole,
      kind: params.kind,
      text: cleanText,
      createdAt: nowIso,
    },
    nextMatchStatus,
    nextConversationStatus,
    nextRecoveryStatus,
    notifications: notif.notifications,
    log: notif.log,
  };
}

export function runConversationBlockAgent(params: {
  actorUid: string;
  conversationId: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentConversationStatus?: string;
}): {
  conversationId: string;
  blockedByUid: string;
  blockedAt: string;
  conversationStatus: ConversationLifecycleStatus;
  systemMessageText: string;
  notifications: NotificationItem[];
  logs: AgentLog[];
} {
  const startedAt = Date.now();
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });
  if (!actorRole) {
    throw new WorkflowError('Unauthorized: only conversation participants may block a thread.', 403);
  }

  const currentConversationStatus = resolveConversationLifecycleStatus({
    conversationStatus: params.currentConversationStatus,
    hasConversation: true,
  });
  if (currentConversationStatus !== 'Archived') {
    const convCheck = validateConversationTransition({
      currentConversationStatus,
      nextConversationStatus: 'Archived',
      actorRole,
    });
    if (!convCheck.allowed) {
      throw new WorkflowError(convCheck.reason ?? 'Unable to archive conversation.', 400);
    }
  }

  const blockedAt = new Date().toISOString();
  const counterpartUid = actorRole === 'owner' ? params.foundOwnerUid : params.lostOwnerUid;
  const cleanTitle = sanitizeText(params.itemTitle, 100);
  const systemMessageText =
    'A participant blocked this conversation. Messaging is now permanently disabled and the conversation has been archived.';

  const notif = runNotificationAgent({
    ownerUid: params.actorUid,
    senderUid: params.actorUid,
    recipientUids: [counterpartUid],
    type: 'conversation_blocked',
    title: 'Conversation closed for safety',
    message: `The private conversation regarding "${cleanTitle}" has been archived and messaging is disabled.`,
    relatedMatchId: params.matchId,
    deterministic: true,
  });

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.actorUid,
    agent: 'RECOVERY_AGENT',
    action: 'block_conversation_participant',
    status: 'completed',
    summary: `Participant blocked counterpart; conversation archived and messaging locked.`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  return {
    conversationId: params.conversationId,
    blockedByUid: params.actorUid,
    blockedAt,
    conversationStatus: 'Archived',
    systemMessageText,
    notifications: notif.notifications,
    logs: [log, notif.log],
  };
}

export function runSafetyReportAgent(params: {
  actorUid: string;
  conversationId: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  reason: string;
  details: string;
}): {
  safetyReport: SafetyReportRecord;
  log: AgentLog;
} {
  const startedAt = Date.now();
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });
  if (!actorRole) {
    throw new WorkflowError('Unauthorized: only conversation participants may submit a safety report.', 403);
  }

  const cleanReason: SafetyReportReason | null = sanitizeSafetyReportReason(params.reason);
  if (!cleanReason) {
    throw new WorkflowError('Please select a valid safety report category.', 400);
  }

  const cleanDetails = sanitizeText(params.details, 500);
  if (cleanDetails.length < 5) {
    throw new WorkflowError('Please include a brief explanation (at least 5 characters).', 400);
  }

  const reportedUid = actorRole === 'owner' ? params.foundOwnerUid : params.lostOwnerUid;
  const safetyReport: SafetyReportRecord = {
    id: makeId('srep'),
    conversationId: params.conversationId,
    matchId: params.matchId,
    reporterUid: params.actorUid,
    reportedUid,
    reporterRole: actorRole,
    reason: cleanReason,
    details: cleanDetails,
    createdAt: new Date().toISOString(),
  };

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.actorUid,
    agent: 'RECOVERY_AGENT',
    action: 'submit_safety_report',
    status: 'completed',
    summary: `Participant filed a confidential safety report (${cleanReason}) for moderation review.`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  return { safetyReport, log };
}

export function runFinderVerificationActionAgent(params: {
  actorUid: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentStatus: RecoveryStatus;
  action: FinderVerificationAction;
  note?: string;
}): {
  action: FinderVerificationAction;
  matchStatus: MatchLifecycleStatus;
  conversationStatus: ConversationLifecycleStatus;
  recoveryLifecycleStatus: RecoveryLifecycleStatus;
  recoveryStatus: RecoveryStatus;
  verificationStatus: VerificationStatus;
  escalatedForHumanReview: boolean;
  systemMessageText: string;
  notifications: NotificationItem[];
  logs: AgentLog[];
} {
  const startedAt = Date.now();
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });

  const check = validateFinderVerificationAction({
    actorRole,
    currentStatus: params.currentStatus,
    action: params.action,
  });

  if (!check.allowed || !check.nextStatus || !check.nextVerificationStatus) {
    throw new WorkflowError(
      check.reason ?? 'Finder verification action denied.',
      actorRole !== 'finder' ? 403 : 400,
    );
  }

  const cleanTitle = sanitizeText(params.itemTitle, 100);
  const cleanNote = sanitizeText(params.note ?? '', 240);

  let notifType: NotificationType = 'ownership_confirmed';
  let notifTitle = 'Ownership Confirmed by Verified Finder';
  let notifMessage = `Verified Finder confirmed ownership for "${cleanTitle}". Meeting coordination is now unlocked in Messages.`;
  let systemMessageText =
    'Verified Finder confirmed ownership. Meeting coordination is now unlocked so both participants can agree on a public handover.';

  if (params.action === 'request_more_info') {
    notifType = 'more_info_requested';
    notifTitle = 'Verified Finder requested more information';
    notifMessage = cleanNote
      ? `Verified Finder asked for additional ownership details regarding "${cleanTitle}".`
      : `Verified Finder requested more ownership information for "${cleanTitle}" in Messages.`;
    systemMessageText = cleanNote
      ? `Verified Finder requested more ownership information: "${cleanNote}"`
      : 'Verified Finder requested additional ownership details before making a decision.';
  } else if (params.action === 'ownership_not_verified') {
    notifType = 'ownership_rejected';
    notifTitle = 'Ownership could not be verified';
    notifMessage = `Verified Finder marked ownership as not verified for "${cleanTitle}". This match has been closed while your original report stays protected.`;
    systemMessageText =
      'Verified Finder marked ownership as not verified. This match is now closed as Match Rejected.';
  } else if (params.action === 'escalate_human_review') {
    notifType = 'verification_updated';
    notifTitle = 'Case escalated for human review';
    notifMessage = `Verified Finder escalated "${cleanTitle}" for secondary human review before proceeding with handover.`;
    systemMessageText =
      'Verified Finder escalated this conversation for human review. Meeting coordination remains paused until review is completed.';
  }

  const notif = runNotificationAgent({
    ownerUid: params.actorUid,
    senderUid: params.actorUid,
    recipientUids: [params.lostOwnerUid],
    type: notifType,
    title: notifTitle,
    message: notifMessage,
    relatedMatchId: params.matchId,
    deterministic: params.action === 'ownership_confirmed' || params.action === 'ownership_not_verified',
  });

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.actorUid,
    agent: 'VERIFICATION_AGENT',
    action: `finder_${params.action}`,
    status: 'completed',
    summary: `Verified Finder recorded "${params.action}"; match status set to "${check.nextStatus}".`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  const nextMatchStatus = resolveMatchLifecycleStatus({
    recoveryStatus: check.nextStatus,
    hasConversation: true,
  });
  const nextRecoveryLifecycleStatus = resolveRecoveryLifecycleStatus({
    recoveryStatus: check.nextStatus,
  });
  const nextConversationStatus: ConversationLifecycleStatus =
    params.action === 'ownership_not_verified' ? 'Archived' : 'Active';

  return {
    action: params.action,
    matchStatus: nextMatchStatus,
    conversationStatus: nextConversationStatus,
    recoveryLifecycleStatus: nextRecoveryLifecycleStatus,
    recoveryStatus: check.nextStatus,
    verificationStatus: check.nextVerificationStatus,
    escalatedForHumanReview: params.action === 'escalate_human_review',
    systemMessageText,
    notifications: notif.notifications,
    logs: [log, notif.log],
  };
}

export function runMeetingCoordinationAgent(params: {
  actorUid: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentRecoveryStatus: RecoveryStatus;
  action: MeetingActionType;
  existingProposal?: Pick<
    MeetingProposal,
    'id' | 'proposedByUid' | 'status' | 'ownerAccepted' | 'finderAccepted' | 'location' | 'scheduledDate' | 'scheduledTime' | 'notes'
  > | null;
  location?: string;
  scheduledDate?: string;
  scheduledTime?: string;
  notes?: string;
}): {
  proposal: MeetingProposal;
  conversationStatus: ConversationLifecycleStatus;
  recoveryLifecycleStatus: RecoveryLifecycleStatus;
  recoveryStatus: RecoveryStatus;
  systemMessageText: string;
  notifications: NotificationItem[];
  logs: AgentLog[];
} {
  const startedAt = Date.now();
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });

  const check = validateMeetingAction({
    action: params.action,
    actorUid: params.actorUid,
    actorRole,
    currentRecoveryStatus: params.currentRecoveryStatus,
    existingProposal: params.existingProposal,
    location: params.location,
    scheduledDate: params.scheduledDate,
    scheduledTime: params.scheduledTime,
  });

  if (!check.allowed || !check.nextProposalStatus || !check.nextRecoveryStatus || !actorRole) {
    throw new WorkflowError(check.reason ?? 'Meeting coordination action denied.', !actorRole ? 403 : 400);
  }

  const nowIso = new Date().toISOString();
  const actorLabel = getAnonymousRoleLabel(actorRole, false);
  const counterpartUid = actorRole === 'owner' ? params.foundOwnerUid : params.lostOwnerUid;
  const cleanTitle = sanitizeText(params.itemTitle, 100);

  const location = sanitizeText(
    params.location ?? params.existingProposal?.location ?? '',
    200,
  );
  const scheduledDate = sanitizeText(
    params.scheduledDate ?? params.existingProposal?.scheduledDate ?? '',
    20,
  );
  const scheduledTime = sanitizeText(
    params.scheduledTime ?? params.existingProposal?.scheduledTime ?? '',
    10,
  );
  const notes = sanitizeText(params.notes ?? params.existingProposal?.notes ?? '', 300);

  const proposal: MeetingProposal = {
    id:
      params.action === 'propose' || params.action === 'reschedule'
        ? makeId('mtg')
        : params.existingProposal?.id || makeId('mtg'),
    conversationId: params.matchId,
    matchId: params.matchId,
    proposedByUid:
      params.action === 'propose' || params.action === 'reschedule'
        ? params.actorUid
        : params.existingProposal?.proposedByUid || params.actorUid,
    proposedByRole:
      params.action === 'propose' || params.action === 'reschedule'
        ? actorRole
        : params.existingProposal?.proposedByUid === params.lostOwnerUid
        ? 'owner'
        : 'finder',
    location,
    scheduledDate,
    scheduledTime,
    notes,
    status: check.nextProposalStatus,
    ownerAccepted: Boolean(check.ownerAccepted),
    finderAccepted: Boolean(check.finderAccepted),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  let notifType: NotificationType = 'meeting_proposed';
  let notifTitle = 'Meeting proposal received';
  let notifMessage = `${actorLabel} proposed meeting at ${location} on ${scheduledDate} at ${scheduledTime} for "${cleanTitle}".`;
  let systemMessageText = `${actorLabel} proposed a handover meeting at ${location} (${scheduledDate} at ${scheduledTime}). Both participants must agree to confirm.`;

  if (params.action === 'reschedule') {
    notifType = 'meeting_rescheduled';
    notifTitle = 'Handover meeting rescheduled';
    notifMessage = `${actorLabel} suggested a rescheduled meeting at ${location} on ${scheduledDate} at ${scheduledTime} for "${cleanTitle}".`;
    systemMessageText = `${actorLabel} proposed rescheduling the meeting to ${location} (${scheduledDate} at ${scheduledTime}).`;
  } else if (params.action === 'accept') {
    notifType = 'meeting_accepted';
    notifTitle = 'Handover meeting confirmed by both participants';
    notifMessage = `Both participants agreed to meet at ${location} on ${scheduledDate} at ${scheduledTime} for "${cleanTitle}".`;
    systemMessageText = `${actorLabel} accepted the meeting at ${location} (${scheduledDate} at ${scheduledTime}). Status is now Meeting Confirmed.`;
  } else if (params.action === 'decline') {
    notifType = 'meeting_rescheduled';
    notifTitle = 'Meeting proposal declined';
    notifMessage = `${actorLabel} declined the proposed meeting time for "${cleanTitle}". Suggest a new time in Messages.`;
    systemMessageText = `${actorLabel} declined the proposed meeting. Please propose another public location or time.`;
  } else if (params.action === 'confirm') {
    notifType = 'meeting_accepted';
    notifTitle = 'Handover scheduled — Awaiting Handover';
    notifMessage = `Final meeting arrangement confirmed at ${location} (${scheduledDate} ${scheduledTime}). Both users must confirm after physical handover.`;
    systemMessageText = `Final handover arrangement locked for ${location} (${scheduledDate} at ${scheduledTime}). Status is now Awaiting Handover.`;
  }

  const notif = runNotificationAgent({
    ownerUid: params.actorUid,
    senderUid: params.actorUid,
    recipientUids:
      params.action === 'accept' || params.action === 'confirm'
        ? [params.lostOwnerUid, params.foundOwnerUid]
        : [counterpartUid],
    type: notifType,
    title: notifTitle,
    message: notifMessage,
    relatedMatchId: params.matchId,
  });

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.actorUid,
    agent: 'RECOVERY_AGENT',
    action: `meeting_${params.action}`,
    status: 'completed',
    summary: `${actorLabel} executed meeting "${params.action}"; status is now "${check.nextRecoveryStatus}".`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  const nextConversationStatus: ConversationLifecycleStatus = 'Active';
  const nextRecoveryLifecycleStatus = resolveRecoveryLifecycleStatus({
    recoveryStatus: check.nextRecoveryStatus,
  });

  return {
    proposal,
    conversationStatus: nextConversationStatus,
    recoveryLifecycleStatus: nextRecoveryLifecycleStatus,
    recoveryStatus: check.nextRecoveryStatus,
    systemMessageText,
    notifications: notif.notifications,
    logs: [log, notif.log],
  };
}

export function runDualHandoverConfirmationAgent(params: {
  actorUid: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  confirmationRole: ParticipantRole;
  currentRecoveryStatus: RecoveryStatus;
  finderHandoverConfirmed: boolean;
  ownerReceiptConfirmed: boolean;
}): {
  finderHandoverConfirmed: boolean;
  ownerReceiptConfirmed: boolean;
  matchStatus: MatchLifecycleStatus;
  recoveryLifecycleStatus: RecoveryLifecycleStatus;
  conversationStatus: ConversationLifecycleStatus;
  recoveryStatus: RecoveryStatus;
  completed: boolean;
  systemMessageText: string;
  notifications: NotificationItem[];
  logs: AgentLog[];
} {
  const startedAt = Date.now();
  const actorRole = getParticipantRole(params.actorUid, {
    lostOwnerUid: params.lostOwnerUid,
    foundOwnerUid: params.foundOwnerUid,
  });

  const check = validateHandoverConfirmation({
    actorRole,
    confirmationRole: params.confirmationRole,
    currentRecoveryStatus: params.currentRecoveryStatus,
    finderHandoverConfirmed: params.finderHandoverConfirmed,
    ownerReceiptConfirmed: params.ownerReceiptConfirmed,
  });

  if (!check.allowed) {
    throw new WorkflowError(
      check.reason ?? 'Unauthorized handover confirmation.',
      !actorRole || actorRole !== params.confirmationRole ? 403 : 400,
    );
  }

  const completed = check.nextRecoveryStatus === 'Successfully Recovered';
  const cleanTitle = sanitizeText(params.itemTitle, 100);
  const counterpartUid =
    params.confirmationRole === 'finder' ? params.lostOwnerUid : params.foundOwnerUid;

  const notif = completed
    ? runNotificationAgent({
        ownerUid: params.actorUid,
        senderUid: params.actorUid,
        recipientUids: [params.lostOwnerUid, params.foundOwnerUid],
        type: 'recovery_completed',
        title: 'Successfully Recovered — Both Confirmations Recorded',
        message: `Both Verified Finder and Lost Item Owner confirmed the physical return of "${cleanTitle}". This case is now complete.`,
        relatedMatchId: params.matchId,
        deterministic: true,
      })
    : runNotificationAgent({
        ownerUid: params.actorUid,
        senderUid: params.actorUid,
        recipientUids: [counterpartUid],
        type: 'handover_confirmed',
        title:
          params.confirmationRole === 'finder'
            ? 'Verified Finder confirmed physical handover'
            : 'Lost Item Owner confirmed item receipt',
        message:
          params.confirmationRole === 'finder'
            ? `Verified Finder confirmed handing over "${cleanTitle}". Please confirm receipt in Recovery Tracking to complete recovery.`
            : `Lost Item Owner confirmed receiving "${cleanTitle}". Please confirm handover in Recovery Tracking to complete recovery.`,
        relatedMatchId: params.matchId,
        deterministic: true,
        eventKey: params.confirmationRole,
      });

  const systemMessageText = completed
    ? 'Both Verified Finder and Lost Item Owner confirmed physical handover. Status is now Successfully Recovered.'
    : params.confirmationRole === 'finder'
    ? 'Verified Finder confirmed physical handover (1/2). Waiting for Lost Item Owner to confirm item receipt.'
    : 'Lost Item Owner confirmed item receipt (1/2). Waiting for Verified Finder to confirm physical handover.';

  const log = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.actorUid,
    agent: 'RECOVERY_AGENT',
    action: completed ? 'complete_dual_handover_recovery' : `confirm_${params.confirmationRole}_handover`,
    status: 'completed',
    summary: completed
      ? 'Both Finder handover and Owner receipt confirmed; case permanently marked Successfully Recovered.'
      : `Recorded ${params.confirmationRole} handover confirmation (1/2); awaiting counterpart confirmation.`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  return {
    finderHandoverConfirmed: check.nextFinderConfirmed,
    ownerReceiptConfirmed: check.nextOwnerConfirmed,
    matchStatus: completed ? ('Closed' as MatchLifecycleStatus) : ('Confirmed Match' as MatchLifecycleStatus),
    recoveryLifecycleStatus: completed ? ('Successfully Recovered' as RecoveryLifecycleStatus) : ('Handover Arranged' as RecoveryLifecycleStatus),
    conversationStatus: completed ? ('Completed' as ConversationLifecycleStatus) : ('Active' as ConversationLifecycleStatus),
    recoveryStatus: check.nextRecoveryStatus,
    completed,
    systemMessageText,
    notifications: notif.notifications,
    logs: [log, notif.log],
  };
}

// ============================================================================
// 6. RECOVERY TRANSITION AGENT
// ============================================================================
export function runRecoveryTransitionAgent(params: {
  ownerUid: string;
  matchId: string;
  participants: [string, string];
  currentStatus: RecoveryStatus;
  nextStatus: RecoveryStatus;
  verificationStatus: VerificationStatus;
  humanConfirmedBy?: string;
  collectionNotes?: string;
  finderHandoverConfirmed?: boolean;
  ownerReceiptConfirmed?: boolean;
  actorRole?: ParticipantRole;
}): {
  recoveryStatus: RecoveryStatus;
  humanConfirmedBy: string;
  collectionNotes: string;
  notifications: NotificationItem[];
  logs: AgentLog[];
} {
  const startedAt = Date.now();
  const check = validateRecoveryTransition({
    currentStatus: params.currentStatus,
    nextStatus: params.nextStatus,
    verificationStatus: params.verificationStatus,
    humanConfirmedBy: params.humanConfirmedBy,
    finderHandoverConfirmed: params.finderHandoverConfirmed,
    ownerReceiptConfirmed: params.ownerReceiptConfirmed,
    actorRole: params.actorRole,
  });

  if (!check.allowed) {
    throw new Error(check.reason ?? 'Recovery transition rejected.');
  }

  const cleanNotes = sanitizeText(params.collectionNotes ?? '', 500);
  const cleanConfirmer = sanitizeText(params.humanConfirmedBy ?? '', 128);

  const recoveryLog = createSanitizedAgentLog({
    id: makeId('log'),
    ownerUid: params.ownerUid,
    agent: 'RECOVERY_AGENT',
    action: 'validate_recovery_transition',
    status: 'completed',
    summary: `Validated recovery transition "${params.currentStatus}" -> "${params.nextStatus}".`,
    relatedId: params.matchId,
    durationMs: Date.now() - startedAt,
  });

  const isCompleted =
    params.nextStatus === 'Successfully Recovered' || params.nextStatus === 'Recovered';
  const { notifications, log: notifLog } = runNotificationAgent({
    ownerUid: params.ownerUid,
    senderUid: params.ownerUid,
    recipientUids: params.participants,
    type: isCompleted ? 'recovery_completed' : 'recovery_updated',
    title: `Recovery status: ${params.nextStatus}`,
    message: isCompleted
      ? 'Physical handover confirmed. The item has been officially recorded as recovered.'
      : `Recovery case updated to "${params.nextStatus}".`,
    relatedMatchId: params.matchId,
    deterministic: isCompleted,
  });

  return {
    recoveryStatus: params.nextStatus,
    humanConfirmedBy: cleanConfirmer,
    collectionNotes: cleanNotes,
    notifications,
    logs: [recoveryLog, notifLog],
  };
}
