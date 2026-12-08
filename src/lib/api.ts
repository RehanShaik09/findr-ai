import { auth } from './firebase';
import { validateImageFilesBatch } from '../shared/engine';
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
  ParticipantRole,
  RecoveryLifecycleStatus,
  RecoveryStatus,
  ReportImageMetadata,
  SafetyReportReason,
  SafetyReportRecord,
  VerificationStatus,
  VisualFeatures,
} from '../shared/types';

async function getBearerToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google to run live backend uploads and AI agents.');
  }
  return user.getIdToken();
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await getBearerToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function postApi<T>(endpoint: string, body: unknown): Promise<T> {
  const headers = await getAuthHeaders();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  const payload = await response.json().catch(() => ({ error: 'Invalid server response.' }));
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed with status ${response.status}.`);
  }
  return payload as T;
}

export async function uploadReportImages(params: {
  files: File[];
  reportId: string;
  onProgress?: (percent: number) => void;
}): Promise<ReportImageMetadata[]> {
  const batchCheck = validateImageFilesBatch(params.files);
  if (!batchCheck.valid) {
    throw new Error(batchCheck.error || 'Selected photographs failed validation.');
  }

  const token = await getBearerToken();
  const formData = new FormData();
  formData.append('reportId', params.reportId);
  for (const file of params.files) {
    formData.append('images', file, file.name);
  }

  return new Promise<ReportImageMetadata[]>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/uploads/images', true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const percent = Math.min(95, Math.max(5, Math.round((event.loaded / event.total) * 95)));
        params.onProgress?.(percent);
      }
    };

    xhr.onload = () => {
      let payload: { images?: ReportImageMetadata[]; error?: string } = {};
      try {
        payload = JSON.parse(xhr.responseText || '{}') as {
          images?: ReportImageMetadata[];
          error?: string;
        };
      } catch {
        payload = {};
      }

      if (xhr.status >= 200 && xhr.status < 300 && Array.isArray(payload.images)) {
        params.onProgress?.(100);
        resolve(payload.images);
        return;
      }

      if (xhr.status === 401) {
        reject(new Error('Your sign-in session expired. Please sign in again to upload photographs.'));
        return;
      }
      if (xhr.status === 403) {
        reject(new Error(payload.error || 'A verified email account is required to upload photographs.'));
        return;
      }
      if (xhr.status === 413) {
        reject(new Error('Photographs exceed the maximum upload size (5 MB per image).'));
        return;
      }
      if (xhr.status === 429) {
        reject(
          new Error(payload.error || 'Too many upload attempts. Please wait a few minutes and try again.'),
        );
        return;
      }

      reject(
        new Error(
          payload.error || `Photograph upload failed (HTTP ${xhr.status}). Please retry.`,
        ),
      );
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading photographs. Check your connection and retry.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Photograph upload timed out. Please retry with a stable connection.'));
    };

    xhr.timeout = 60_000;
    params.onProgress?.(5);
    xhr.send(formData);
  });
}

export async function deleteUploadedImage(
  publicId: string,
): Promise<{ deleted: boolean; publicId: string; result: string }> {
  const headers = await getAuthHeaders();
  const response = await fetch('/api/uploads/images', {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ publicId }),
  });

  const payload = await response.json().catch(() => ({ error: 'Invalid server response.' }));
  if (!response.ok) {
    throw new Error(payload?.error || `Failed to delete photograph (HTTP ${response.status}).`);
  }
  return payload as { deleted: boolean; publicId: string; result: string };
}

export interface OrchestrateResponse {
  visualFeatures: VisualFeatures | null;
  matches: Array<{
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
  }>;
  prefilterStats?: {
    totalOppositeReports: number;
    shortlistedCount: number;
    effectiveRadiusMeters: number;
    excludedByRadius: number;
    excludedByCategory: number;
    excludedByTimeline: number;
    excludedAsDuplicate: number;
    skippedGemini: boolean;
    usedFallbackScoring: boolean;
  };
  notifications: NotificationItem[];
  logs: AgentLog[];
}

export function analyzeItemImage(params: {
  reportId: string;
  imageUrls?: string[];
  imageBase64?: string;
  mimeType?: 'image/jpeg' | 'image/jpg' | 'image/png' | 'image/webp';
  itemName?: string;
}) {
  return postApi<{ visualFeatures: VisualFeatures; log: AgentLog }>('/api/agents/vision', params);
}

export function orchestrateNewReport(params: {
  report: ItemReport;
  oppositeReports: ItemReport[];
  existingMatchIds?: string[];
  maxRadiusMeters?: number;
  imageUrls?: string[];
  imageBase64?: string;
  mimeType?: 'image/jpeg' | 'image/jpg' | 'image/png' | 'image/webp';
}) {
  return postApi<OrchestrateResponse>('/api/agents/orchestrate', params);
}

export function generateVerificationQuestions(params: {
  matchId: string;
  itemName: string;
  category: string;
  privateCharacteristics: string;
}) {
  return postApi<{
    questions: string[];
    sealedRubric: string;
    log: AgentLog;
  }>('/api/agents/verify/questions', params);
}

export function evaluateVerificationAnswers(params: {
  matchId: string;
  sealedRubric: string;
  submittedAnswers: string[];
  participants: [string, string];
}) {
  return postApi<{
    verdict: 'pending' | 'verified' | 'rejected';
    rationale: string;
    requiresHumanConfirmation: true;
    notifications: NotificationItem[];
    logs: AgentLog[];
  }>('/api/agents/verify/evaluate', params);
}

export function requestRecoveryTransition(params: {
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
}) {
  return postApi<{
    recoveryStatus: RecoveryStatus;
    humanConfirmedBy: string;
    collectionNotes: string;
    notifications: NotificationItem[];
    logs: AgentLog[];
  }>('/api/agents/recovery/transition', params);
}

// --- Privacy-First Contact Requests, Messaging, Safety, Verification, Meeting & Dual-Confirmation APIs ---

export function requestInitiateContact(params: {
  matchId: string;
  lostReportId?: string;
  foundReportId?: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentStatus: RecoveryStatus;
  currentMatchStatus?: MatchLifecycleStatus;
  currentContactRequestStatus?: ContactRequestStatus;
  hasConversation?: boolean;
  initialMessage?: string;
}) {
  return postApi<{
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
  }>('/api/contact-requests', params);
}

export function requestRespondContactRequest(params: {
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentRecoveryStatus: RecoveryStatus;
  currentMatchStatus?: MatchLifecycleStatus;
  currentContactRequestStatus?: ContactRequestStatus;
  currentConversationStatus?: ConversationLifecycleStatus;
  action: ContactRequestResponseAction;
}) {
  return postApi<{
    action: ContactRequestResponseAction;
    matchStatus: MatchLifecycleStatus;
    contactRequestStatus: ContactRequestStatus;
    conversationStatus: ConversationLifecycleStatus;
    conversationCreated: boolean;
    recoveryStatus: RecoveryStatus;
    systemMessageText: string;
    notifications: NotificationItem[];
    logs: AgentLog[];
  }>('/api/contact-requests/respond', params);
}

export function requestSendChatMessage(params: {
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentStatus: RecoveryStatus;
  conversationStatus?: ConversationLifecycleStatus;
  contactRequestStatus?: ContactRequestStatus;
  blockedByUid?: string;
  kind: MessageKind;
  text: string;
}) {
  return postApi<{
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
  }>('/api/conversations/message', params);
}

export function requestBlockConversation(params: {
  conversationId: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentConversationStatus?: ConversationLifecycleStatus;
}) {
  return postApi<{
    conversationId: string;
    blockedByUid: string;
    blockedAt: string;
    conversationStatus: ConversationLifecycleStatus;
    systemMessageText: string;
    notifications: NotificationItem[];
    logs: AgentLog[];
  }>('/api/conversations/block', params);
}

export function requestSubmitSafetyReport(params: {
  conversationId: string;
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  reason: SafetyReportReason;
  details: string;
}) {
  return postApi<{
    safetyReport: SafetyReportRecord;
    log: AgentLog;
  }>('/api/conversations/report', params);
}

export function requestFinderVerificationAction(params: {
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentStatus: RecoveryStatus;
  action: FinderVerificationAction;
  note?: string;
}) {
  return postApi<{
    action: FinderVerificationAction;
    matchStatus?: MatchLifecycleStatus;
    conversationStatus?: ConversationLifecycleStatus;
    recoveryLifecycleStatus?: RecoveryLifecycleStatus;
    recoveryStatus: RecoveryStatus;
    verificationStatus: VerificationStatus;
    escalatedForHumanReview: boolean;
    systemMessageText: string;
    notifications: NotificationItem[];
    logs: AgentLog[];
  }>('/api/conversations/verify-action', params);
}

export function requestChatVerificationAssist(params: {
  matchId: string;
  foundOwnerUid: string;
  itemName: string;
  sealedRubric?: string;
  conversationMessages: Array<{ senderRole: ParticipantRole; text: string }>;
}) {
  return postApi<{
    assessment: 'consistent' | 'needs_more_info' | 'inconsistent';
    rationale: string;
    suggestedFollowUpQuestion: string;
    aiCannotApproveHandover: true;
    log: AgentLog;
  }>('/api/agents/verify/chat-assist', params);
}

export function requestMeetingAction(params: {
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  currentRecoveryStatus: RecoveryStatus;
  action: MeetingActionType;
  existingProposal?: Pick<
    MeetingProposal,
    | 'id'
    | 'proposedByUid'
    | 'status'
    | 'ownerAccepted'
    | 'finderAccepted'
    | 'location'
    | 'scheduledDate'
    | 'scheduledTime'
    | 'notes'
  > | null;
  location?: string;
  scheduledDate?: string;
  scheduledTime?: string;
  notes?: string;
}) {
  return postApi<{
    proposal: MeetingProposal;
    recoveryStatus: RecoveryStatus;
    recoveryLifecycleStatus?: RecoveryLifecycleStatus;
    conversationStatus?: ConversationLifecycleStatus;
    systemMessageText: string;
    notifications: NotificationItem[];
    logs: AgentLog[];
  }>('/api/meetings/action', params);
}

export function requestDualHandoverConfirmation(params: {
  matchId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  itemTitle: string;
  confirmationRole: ParticipantRole;
  currentRecoveryStatus: RecoveryStatus;
  finderHandoverConfirmed: boolean;
  ownerReceiptConfirmed: boolean;
}) {
  return postApi<{
    finderHandoverConfirmed: boolean;
    ownerReceiptConfirmed: boolean;
    matchStatus?: MatchLifecycleStatus;
    conversationStatus?: ConversationLifecycleStatus;
    recoveryStatus: RecoveryStatus;
    recoveryLifecycleStatus?: RecoveryLifecycleStatus;
    completed: boolean;
    systemMessageText: string;
    notifications: NotificationItem[];
    logs: AgentLog[];
  }>('/api/recovery/confirm-handover', params);
}
