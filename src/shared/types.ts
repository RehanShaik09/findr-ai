export type ReportType = 'lost' | 'found';

export type ReportCategory =
  | 'Electronics'
  | 'Watches & Jewelry'
  | 'Bags & Luggage'
  | 'Cameras & Optics'
  | 'Documents & Keys'
  | 'Audio & Wearables'
  | 'Accessories'
  | 'Other';

export const REPORT_CATEGORIES: readonly ReportCategory[] = [
  'Electronics',
  'Watches & Jewelry',
  'Bags & Luggage',
  'Cameras & Optics',
  'Documents & Keys',
  'Audio & Wearables',
  'Accessories',
  'Other',
] as const;

export type LocationType =
  | 'venue'
  | 'transit'
  | 'campus'
  | 'outdoor'
  | 'neighborhood'
  | 'other';

export type ReportStatus = 'open' | 'matched' | 'recovered' | 'closed';

export type ConfidenceLabel =
  | 'High Match Confidence'
  | 'Moderate Match Confidence'
  | 'Low Match Confidence';

export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected';

// ============================================================================
// SEPARATED, INDEPENDENT LIFECYCLES
// ============================================================================

/** A. Match Lifecycle — represents match validity only (never mixed with contact requests) */
export type MatchLifecycleStatus =
  | 'Potential Match'
  | 'Confirmed Match'
  | 'Rejected'
  | 'Closed';

export const MATCH_LIFECYCLE_STATUSES: readonly MatchLifecycleStatus[] = [
  'Potential Match',
  'Confirmed Match',
  'Rejected',
  'Closed',
] as const;

/** B. Contact Request Lifecycle — independent owner-to-finder contact request flow */
export type ContactRequestStatus =
  | 'Not Requested'
  | 'Pending'
  | 'Accepted'
  | 'Declined'
  | 'Cancelled';

export const CONTACT_REQUEST_STATUSES: readonly ContactRequestStatus[] = [
  'Not Requested',
  'Pending',
  'Accepted',
  'Declined',
  'Cancelled',
] as const;

/** C. Conversation Lifecycle — created ONLY after a contact request is Accepted */
export type ConversationLifecycleStatus =
  | 'Not Started'
  | 'Active'
  | 'Completed'
  | 'Archived';

export const CONVERSATION_LIFECYCLE_STATUSES: readonly ConversationLifecycleStatus[] = [
  'Not Started',
  'Active',
  'Completed',
  'Archived',
] as const;

/** D. Recovery Lifecycle — independent ownership verification & dual-handover completion */
export type RecoveryLifecycleStatus =
  | 'Pending Verification'
  | 'Ownership Verified'
  | 'Handover Arranged'
  | 'Successfully Recovered';

export const RECOVERY_LIFECYCLE_STATUSES: readonly RecoveryLifecycleStatus[] = [
  'Pending Verification',
  'Ownership Verified',
  'Handover Arranged',
  'Successfully Recovered',
] as const;

/**
 * Combined UI timeline projection status (preserved for backward compatibility
 * with existing Firestore records, UI timelines, and API callers).
 */
export type RecoveryStatus =
  | 'Potential Match'
  | 'Contact Requested'
  | 'Conversation Active'
  | 'Ownership Verification'
  | 'Ownership Confirmed'
  | 'Meeting Proposed'
  | 'Meeting Confirmed'
  | 'Awaiting Handover'
  | 'Successfully Recovered'
  | 'Match Rejected'
  | 'Cancelled'
  // Legacy compatibility statuses preserved for existing records
  | 'Verification Pending'
  | 'Ownership Verified'
  | 'Ready for Collection'
  | 'Recovered'
  | 'Rejected';

export const PRIMARY_RECOVERY_STATUSES = [
  'Potential Match',
  'Contact Requested',
  'Conversation Active',
  'Ownership Verification',
  'Ownership Confirmed',
  'Meeting Proposed',
  'Meeting Confirmed',
  'Awaiting Handover',
  'Successfully Recovered',
  'Match Rejected',
  'Cancelled',
] as const;

export const RECOVERY_STATUSES: readonly RecoveryStatus[] = [
  ...PRIMARY_RECOVERY_STATUSES,
  'Verification Pending',
  'Ownership Verified',
  'Ready for Collection',
  'Recovered',
  'Rejected',
] as const;

export type FinderVerificationAction =
  | 'ownership_confirmed'
  | 'request_more_info'
  | 'ownership_not_verified'
  | 'escalate_human_review';

export type ContactRequestResponseAction = 'accept' | 'decline' | 'cancel';

export type SafetyReportReason =
  | 'harassment'
  | 'spam'
  | 'scam_or_fraud'
  | 'inappropriate_content'
  | 'safety_concern'
  | 'other';

export const SAFETY_REPORT_REASONS: readonly SafetyReportReason[] = [
  'harassment',
  'spam',
  'scam_or_fraud',
  'inappropriate_content',
  'safety_concern',
  'other',
] as const;

export type ParticipantRole = 'owner' | 'finder';

export type MessageKind =
  | 'chat'
  | 'ownership_question'
  | 'ownership_response'
  | 'system';

export type MessageDeliveryStatus =
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'queued';

export type MeetingProposalStatus =
  | 'proposed'
  | 'accepted'
  | 'declined'
  | 'rescheduled'
  | 'confirmed'
  | 'cancelled';

export type MeetingActionType =
  | 'propose'
  | 'accept'
  | 'decline'
  | 'reschedule'
  | 'confirm';

export type AgentName =
  | 'VISION_AGENT'
  | 'MATCHING_AGENT'
  | 'VERIFICATION_AGENT'
  | 'NOTIFICATION_AGENT'
  | 'RECOVERY_AGENT';

export type AgentLogStatus = 'started' | 'completed' | 'failed';

export type NotificationType =
  | 'match_found'
  | 'contact_requested'
  | 'contact_accepted'
  | 'contact_declined'
  | 'contact_cancelled'
  | 'conversation_blocked'
  | 'new_message'
  | 'ownership_question_received'
  | 'ownership_info_submitted'
  | 'ownership_confirmed'
  | 'more_info_requested'
  | 'ownership_rejected'
  | 'meeting_proposed'
  | 'meeting_accepted'
  | 'meeting_confirmed'
  | 'meeting_rescheduled'
  | 'handover_confirmed'
  | 'recovery_completed'
  // Legacy compatibility notification types
  | 'verification_requested'
  | 'verification_updated'
  | 'recovery_updated';

export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  'match_found',
  'contact_requested',
  'contact_accepted',
  'contact_declined',
  'contact_cancelled',
  'conversation_blocked',
  'new_message',
  'ownership_question_received',
  'ownership_info_submitted',
  'ownership_confirmed',
  'more_info_requested',
  'ownership_rejected',
  'meeting_proposed',
  'meeting_accepted',
  'meeting_confirmed',
  'meeting_rescheduled',
  'handover_confirmed',
  'recovery_completed',
  'verification_requested',
  'verification_updated',
  'recovery_updated',
] as const;

export interface VisualFeatures {
  category: string;
  primaryColor: string;
  secondaryColors: string[];
  shape: string;
  brand: string;
  visibleCharacteristics: string[];
  clarity: 'clear' | 'partial' | 'unclear';
  summary: string;
}

export interface ReportImageMetadata {
  secure_url: string;
  public_id: string;
  format: string;
  width: number;
  height: number;
}

export interface ItemReport {
  id: string;
  type: ReportType;
  reporterUid: string;
  reporterName: string;
  itemName: string;
  description: string;
  category: ReportCategory;
  location: string;
  // Geohash & privacy-safe area location indexing fields
  locationName?: string;
  locationType?: LocationType;
  latitude?: number;
  longitude?: number;
  geohash?: string;
  reportedAt?: string;
  occurredAt: string;
  imageUrl: string;
  images?: ReportImageMetadata[];
  visualFeatures?: VisualFeatures;
  hasPrivateCharacteristics: boolean;
  status: ReportStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ReportFormInput {
  type: ReportType;
  itemName: string;
  description: string;
  category: ReportCategory;
  location: string;
  locationName?: string;
  locationType?: LocationType;
  latitude?: number;
  longitude?: number;
  geohash?: string;
  occurredAt: string;
  privateCharacteristics: string;
  imageUrl?: string;
}

export interface MatchScoreBreakdown {
  visualScore: number;
  descriptionScore: number;
  locationScore: number;
  temporalScore: number;
  overallScore: number;
  confidenceLabel: ConfidenceLabel;
}

export interface MatchRecord {
  id: string;
  lostReportId: string;
  foundReportId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  participants: [string, string];
  visualScore: number;
  descriptionScore: number;
  locationScore: number;
  temporalScore: number;
  overallScore: number;
  matchingCharacteristics: string[];
  locationCompatibility: string;
  timeCompatibility: string;
  explanation: string;
  confidenceLabel: ConfidenceLabel;
  verificationStatus: VerificationStatus;
  // Independent lifecycle fields (Match, Contact Request, Conversation, Recovery)
  matchStatus?: MatchLifecycleStatus;
  contactRequestStatus?: ContactRequestStatus;
  conversationStatus?: ConversationLifecycleStatus;
  recoveryLifecycleStatus?: RecoveryLifecycleStatus;
  // Combined timeline status projection for backward compatibility
  recoveryStatus: RecoveryStatus;
  humanConfirmedBy: string;
  collectionNotes: string;
  // Privacy-safe geographic proximity summary (no exact coordinates)
  distanceMeters?: number;
  searchRadiusMeters?: number;
  // Privacy-first communication, meeting coordination, and dual-confirmation handover fields
  contactRequestId?: string;
  conversationId?: string;
  recoveryId?: string;
  finderVerificationAction?: FinderVerificationAction;
  escalatedForHumanReview?: boolean;
  finderHandoverConfirmed?: boolean;
  finderHandoverConfirmedAt?: string;
  ownerReceiptConfirmed?: boolean;
  ownerReceiptConfirmedAt?: string;
  agreedMeetingLocation?: string;
  agreedMeetingDateTime?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ContactRequestRecord {
  id: string; // Deterministic: matches the matchId (prevents duplicate requests per match)
  matchId: string;
  lostReportId: string;
  foundReportId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  participants: [string, string];
  itemTitle: string;
  status: Exclude<ContactRequestStatus, 'Not Requested'>;
  initialMessage: string;
  requestedByUid: string;
  respondedByUid?: string;
  conversationId?: string;
  createdAt: string;
  updatedAt: string;
  respondedAt?: string;
}

export interface ConversationRecord {
  id: string; // Deterministic: matches the matchId (1 conversation per match)
  matchId: string;
  contactRequestId?: string;
  lostReportId: string;
  foundReportId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  participants: [string, string];
  itemTitle: string;
  // Legacy compact status preserved + independent ConversationLifecycleStatus
  status: 'pending' | 'active' | 'escalated' | 'closed' | 'cancelled';
  conversationStatus?: ConversationLifecycleStatus;
  contactRequestStatus?: ContactRequestStatus | 'pending' | 'accepted' | 'declined';
  contactRequestedByUid?: string;
  contactRespondedAt?: string;
  lastMessagePreview: string;
  lastMessageAt: string;
  lastMessageSenderUid: string;
  unreadCountByOwner: number;
  unreadCountByFinder: number;
  ownerSharedContact?: string;
  finderSharedContact?: string;
  escalatedForHumanReview?: boolean;
  blockedByUid?: string;
  blockedAt?: string;
  reportedByUids?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SafetyReportRecord {
  id: string;
  conversationId: string;
  matchId: string;
  reporterUid: string;
  reportedUid: string;
  reporterRole: ParticipantRole;
  reason: SafetyReportReason;
  details: string;
  createdAt: string;
}

export interface RecoveryRecord {
  id: string; // Deterministic: matches the matchId (1 recovery per match)
  matchId: string;
  lostReportId: string;
  foundReportId: string;
  lostOwnerUid: string;
  foundOwnerUid: string;
  participants: [string, string];
  itemTitle: string;
  status: RecoveryLifecycleStatus;
  ownershipVerifiedAt?: string;
  agreedMeetingLocation?: string;
  agreedMeetingDateTime?: string;
  finderHandoverConfirmed: boolean;
  finderHandoverConfirmedAt?: string;
  ownerReceiptConfirmed: boolean;
  ownerReceiptConfirmedAt?: string;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  matchId: string;
  senderUid: string;
  senderRole: ParticipantRole;
  kind: MessageKind;
  text: string;
  deliveryStatus: MessageDeliveryStatus;
  readBy: string[];
  createdAt: string;
}

export interface MeetingProposal {
  id: string;
  conversationId: string;
  matchId: string;
  proposedByUid: string;
  proposedByRole: ParticipantRole;
  location: string;
  scheduledDate: string;
  scheduledTime: string;
  notes: string;
  status: MeetingProposalStatus;
  ownerAccepted: boolean;
  finderAccepted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VerificationRecord {
  id: string;
  matchId: string;
  claimantUid: string;
  responderUid: string;
  participants: [string, string];
  questions: string[];
  sealedRubric: string;
  submittedAnswers: string[];
  aiVerdict: 'pending' | 'verified' | 'rejected';
  aiRationale: string;
  humanConfirmed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  recipientUid: string;
  senderUid: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedMatchId: string;
  read: boolean;
  fcmReady?: boolean;
  createdAt: string;
}

export interface AgentLog {
  id: string;
  ownerUid: string;
  agent: AgentName;
  action: string;
  status: AgentLogStatus;
  summary: string;
  relatedId: string;
  durationMs: number;
  timestamp: string;
}

export type AppView =
  | 'landing'
  | 'dashboard'
  | 'report-lost'
  | 'report-found'
  | 'matches'
  | 'messages'
  | 'recovery';
