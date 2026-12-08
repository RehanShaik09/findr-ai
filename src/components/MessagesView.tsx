import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Calendar,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  Flag,
  Lock,
  MapPin,
  MessageSquare,
  PackageCheck,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  FINDER_QUESTION_PROMPTS,
  getAnonymousRoleLabel,
  getCounterpartAnonymousLabel,
  getParticipantRole,
  isOwnershipConfirmedStatus,
  isTerminalRecoveryStatus,
  MAX_CHAT_MESSAGE_LENGTH,
  MAX_SHARED_CONTACT_LENGTH,
  resolveConversationLifecycleStatus,
  SAFE_MEETING_SUGGESTIONS,
} from '../shared/engine';
import {
  SAFETY_REPORT_REASONS,
  type ChatMessage,
  type ContactRequestRecord,
  type ContactRequestResponseAction,
  type ConversationRecord,
  type FinderVerificationAction,
  type MatchRecord,
  type MeetingActionType,
  type MeetingProposal,
  type MessageKind,
  type SafetyReportReason,
} from '../shared/types';
import { CardListSkeleton } from './Skeletons';

interface QueuedOfflineMessage {
  tempId: string;
  conversationId: string;
  kind: MessageKind;
  text: string;
  createdAt: string;
}

interface ChatAssistResult {
  assessment: 'consistent' | 'needs_more_info' | 'inconsistent';
  rationale: string;
  suggestedFollowUpQuestion: string;
  aiCannotApproveHandover: true;
}

interface MessagesViewProps {
  currentUserUid: string;
  contactRequests?: ContactRequestRecord[];
  conversations: ConversationRecord[];
  matches: MatchRecord[];
  selectedConversationId: string | null;
  messages: ChatMessage[];
  meetings: MeetingProposal[];
  loading?: boolean;
  threadLoading?: boolean;
  onSelectConversation: (conversationId: string) => void;
  onSendMessage: (params: {
    matchId: string;
    kind: MessageKind;
    text: string;
  }) => Promise<void>;
  onMarkConversationRead: (conversationId: string) => void;
  onFinderVerificationAction: (params: {
    matchId: string;
    action: FinderVerificationAction;
    note?: string;
  }) => Promise<void>;
  onRequestChatAssist: (matchId: string) => Promise<ChatAssistResult>;
  onMeetingAction: (params: {
    matchId: string;
    action: MeetingActionType;
    existingProposal?: MeetingProposal | null;
    location?: string;
    scheduledDate?: string;
    scheduledTime?: string;
    notes?: string;
  }) => Promise<void>;
  onShareOptionalContact: (conversationId: string, contactNote: string) => Promise<void>;
  onRespondContactRequest?: (
    matchId: string,
    action: ContactRequestResponseAction,
  ) => Promise<void>;
  onBlockConversation?: (conversationId: string) => Promise<void>;
  onSubmitSafetyReport?: (
    conversationId: string,
    reason: SafetyReportReason,
    details: string,
  ) => Promise<void>;
  onCancelConversation: (matchId: string) => Promise<void>;
  onOpenRecovery: (matchId: string) => void;
  onNavigateToMatches: () => void;
}

export const MessagesView: React.FC<MessagesViewProps> = ({
  currentUserUid,
  contactRequests = [],
  conversations,
  matches,
  selectedConversationId,
  messages,
  meetings,
  loading = false,
  threadLoading = false,
  onSelectConversation,
  onSendMessage,
  onMarkConversationRead,
  onFinderVerificationAction,
  onRequestChatAssist,
  onMeetingAction,
  onShareOptionalContact,
  onRespondContactRequest,
  onBlockConversation,
  onSubmitSafetyReport,
  onCancelConversation,
  onOpenRecovery,
  onNavigateToMatches,
}) => {
  const [mobileShowThread, setMobileShowThread] = useState(Boolean(selectedConversationId));
  const [draftText, setDraftText] = useState('');
  const [messageKind, setMessageKind] = useState<MessageKind>('chat');
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  // Offline / reconnect resilient message queue
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflineMessage[]>([]);

  // Optional Gemini chat-assist result (advisory only)
  const [assistResult, setAssistResult] = useState<ChatAssistResult | null>(null);
  const [assistBusy, setAssistBusy] = useState(false);

  // Finder "Request More Info" inline note
  const [moreInfoNote, setMoreInfoNote] = useState('');

  // Meeting Coordination form state
  const [meetingLocation, setMeetingLocation] = useState(SAFE_MEETING_SUGGESTIONS[0]);
  const [meetingDate, setMeetingDate] = useState(() => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    return tomorrow.toISOString().slice(0, 10);
  });
  const [meetingTime, setMeetingTime] = useState('14:00');
  const [meetingNotes, setMeetingNotes] = useState('');
  const [showRescheduleForm, setShowRescheduleForm] = useState(false);

  // Voluntary opt-in contact sharing (unlocked ONLY after Ownership Confirmed)
  const [contactDraft, setContactDraft] = useState('');
  const [contactSavedBanner, setContactSavedBanner] = useState(false);

  // Safety & moderation UI state (Report & Block)
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportReason, setReportReason] = useState<SafetyReportReason>('scam_or_fraud');
  const [reportDetails, setReportDetails] = useState('');
  const [showBlockConfirm, setShowBlockConfirm] = useState(false);

  const safetyReasonLabels: Record<SafetyReportReason, string> = {
    scam_or_fraud: 'Suspicious claim or fraud',
    harassment: 'Harassment or abusive messages',
    spam: 'Spam or unsolicited messages',
    inappropriate_content: 'Inappropriate content',
    safety_concern: 'Personal safety concern',
    other: 'Other concern',
  };

  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const matchById = useMemo(() => new Map(matches.map((m) => [m.id, m])), [matches]);
  const contactRequestByMatch = useMemo(
    () => new Map(contactRequests.map((r) => [r.matchId, r])),
    [contactRequests],
  );
  const conversationByMatch = useMemo(
    () => new Map(conversations.map((c) => [c.matchId, c])),
    [conversations],
  );
  const pendingContactRequests = useMemo(
    () =>
      contactRequests.filter(
        (req) => req.status === 'Pending' && !conversationByMatch.has(req.matchId),
      ),
    [contactRequests, conversationByMatch],
  );

  const activeConversation = useMemo(() => {
    if (selectedConversationId) {
      const found = conversations.find((c) => c.id === selectedConversationId);
      if (found) return found;
    }
    return conversations[0] ?? null;
  }, [conversations, selectedConversationId]);

  const activeMatch = activeConversation ? matchById.get(activeConversation.matchId) ?? null : null;
  const activeContactRequest = activeConversation
    ? contactRequestByMatch.get(activeConversation.matchId) ?? null
    : null;
  const viewerRole = activeMatch ? getParticipantRole(currentUserUid, activeMatch) : null;
  const latestProposal = meetings[0] ?? null;

  useEffect(() => {
    if (selectedConversationId) {
      setMobileShowThread(true);
    }
  }, [selectedConversationId]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Automatically flush queued offline messages when connectivity returns
  useEffect(() => {
    if (!isOnline || offlineQueue.length === 0) return;
    let cancelled = false;
    const flush = async () => {
      const remaining: QueuedOfflineMessage[] = [];
      for (const item of offlineQueue) {
        try {
          await onSendMessage({
            matchId: item.conversationId,
            kind: item.kind,
            text: item.text,
          });
        } catch {
          remaining.push(item);
        }
      }
      if (!cancelled) {
        setOfflineQueue(remaining);
      }
    };
    void flush();
    return () => {
      cancelled = true;
    };
  }, [isOnline, offlineQueue, onSendMessage]);

  // Mark active conversation read when viewed
  useEffect(() => {
    if (!activeConversation || !viewerRole) return;
    const unreadForViewer =
      viewerRole === 'owner'
        ? activeConversation.unreadCountByOwner
        : activeConversation.unreadCountByFinder;
    if (unreadForViewer > 0) {
      onMarkConversationRead(activeConversation.id);
    }
  }, [activeConversation?.id, activeConversation?.unreadCountByOwner, activeConversation?.unreadCountByFinder, viewerRole, onMarkConversationRead]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length, activeConversation?.id]);

  // Reset per-conversation ephemeral UI state on switch
  useEffect(() => {
    setErrorMessage('');
    setInfoMessage('');
    setAssistResult(null);
    setShowRescheduleForm(false);
    setContactSavedBanner(false);
    setShowReportForm(false);
    setShowBlockConfirm(false);
    setReportDetails('');
    setMessageKind(viewerRole === 'finder' ? 'ownership_question' : 'chat');
  }, [activeConversation?.id, viewerRole]);

  const resolvedConvStatus = activeConversation
    ? resolveConversationLifecycleStatus({
        conversationStatus: activeConversation.conversationStatus,
        conversationLegacyStatus: activeConversation.status,
        hasConversation: true,
        blockedByUid: activeConversation.blockedByUid,
      })
    : 'Not Started';

  const isBlocked = Boolean(activeConversation?.blockedByUid);

  const isClosed =
    !activeConversation ||
    !activeMatch ||
    isBlocked ||
    activeConversation.status === 'closed' ||
    activeConversation.status === 'cancelled' ||
    resolvedConvStatus === 'Completed' ||
    resolvedConvStatus === 'Archived' ||
    isTerminalRecoveryStatus(activeMatch.recoveryStatus);

  const isPendingContactRequest = Boolean(
    activeConversation &&
      !isClosed &&
      (activeConversation.status === 'pending' ||
        (activeConversation.conversationStatus as string) === 'Pending'),
  );

  const ownershipConfirmed = activeMatch
    ? isOwnershipConfirmedStatus(activeMatch.recoveryStatus)
    : false;

  const isEscalated = Boolean(
    activeMatch?.escalatedForHumanReview || activeConversation?.escalatedForHumanReview,
  );

  const handleRespondRequestForMatch = async (
    matchId: string,
    action: ContactRequestResponseAction,
  ) => {
    if (!onRespondContactRequest) return;
    setErrorMessage('');
    setInfoMessage('');
    setActionBusy(`${matchId}:${action}`);
    try {
      await onRespondContactRequest(matchId, action);
      setInfoMessage(
        action === 'accept'
          ? 'Contact request accepted. Private conversation is now active for ownership verification.'
          : action === 'decline'
          ? 'Contact request declined. No private conversation was created.'
          : 'Pending contact request cancelled.',
      );
      if (action === 'accept') {
        setMobileShowThread(true);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to respond to contact request.',
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleRespondRequest = async (action: 'accept' | 'decline') => {
    if (!activeMatch) return;
    await handleRespondRequestForMatch(activeMatch.id, action);
  };

  const handleConfirmBlock = async () => {
    if (!activeConversation || !onBlockConversation) return;
    setErrorMessage('');
    setInfoMessage('');
    setActionBusy('block');
    try {
      await onBlockConversation(activeConversation.id);
      setShowBlockConfirm(false);
      setInfoMessage('Participant blocked. This conversation is archived and messaging is disabled.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to block participant.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !onSubmitSafetyReport) return;
    setErrorMessage('');
    setInfoMessage('');
    setActionBusy('safety-report');
    try {
      await onSubmitSafetyReport(activeConversation.id, reportReason, reportDetails.trim());
      setShowReportForm(false);
      setReportDetails('');
      setInfoMessage('Safety report submitted privately. Thank you for helping keep FINDR safe.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to submit safety report.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !activeMatch || isClosed) return;
    const trimmed = draftText.trim();
    if (!trimmed) return;

    setErrorMessage('');
    setInfoMessage('');

    if (!isOnline) {
      setOfflineQueue((prev) => [
        ...prev,
        {
          tempId: `queued_${Date.now().toString(36)}`,
          conversationId: activeConversation.id,
          kind: messageKind,
          text: trimmed,
          createdAt: new Date().toISOString(),
        },
      ]);
      setDraftText('');
      setInfoMessage('You appear offline. Message queued locally and will send once reconnected.');
      return;
    }

    setSending(true);
    try {
      await onSendMessage({
        matchId: activeConversation.matchId,
        kind: messageKind,
        text: trimmed,
      });
      setDraftText('');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleFinderAction = async (action: FinderVerificationAction) => {
    if (!activeMatch) return;
    setErrorMessage('');
    setInfoMessage('');
    setActionBusy(action);
    try {
      await onFinderVerificationAction({
        matchId: activeMatch.id,
        action,
        note: action === 'request_more_info' ? moreInfoNote.trim() : undefined,
      });
      if (action === 'request_more_info') setMoreInfoNote('');
      if (action === 'ownership_confirmed') {
        setInfoMessage('Ownership confirmed. Meeting coordination is now unlocked below.');
      } else if (action === 'escalate_human_review') {
        setInfoMessage('Conversation escalated for human review. Handover coordination is paused.');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to record verification decision.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleRunAssist = async () => {
    if (!activeMatch) return;
    setErrorMessage('');
    setAssistBusy(true);
    try {
      const result = await onRequestChatAssist(activeMatch.id);
      setAssistResult(result);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to run AI verification helper.');
    } finally {
      setAssistBusy(false);
    }
  };

  const handleProposeOrReschedule = async (e: React.FormEvent, isReschedule: boolean) => {
    e.preventDefault();
    if (!activeMatch) return;
    setErrorMessage('');
    setInfoMessage('');
    setActionBusy(isReschedule ? 'reschedule' : 'propose');
    try {
      await onMeetingAction({
        matchId: activeMatch.id,
        action: isReschedule ? 'reschedule' : 'propose',
        existingProposal: latestProposal,
        location: meetingLocation,
        scheduledDate: meetingDate,
        scheduledTime: meetingTime,
        notes: meetingNotes,
      });
      setMeetingNotes('');
      setShowRescheduleForm(false);
      setInfoMessage('Meeting proposal sent. Waiting for the other participant to agree.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to submit meeting proposal.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleRespondToMeeting = async (action: 'accept' | 'decline' | 'confirm') => {
    if (!activeMatch || !latestProposal) return;
    setErrorMessage('');
    setInfoMessage('');
    setActionBusy(action);
    try {
      await onMeetingAction({
        matchId: activeMatch.id,
        action,
        existingProposal: latestProposal,
      });
      if (action === 'accept') {
        setInfoMessage('Meeting confirmed by both participants. Ready to lock handover details.');
      } else if (action === 'confirm') {
        setInfoMessage('Final handover arrangement confirmed. Status is now Awaiting Handover.');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to update meeting proposal.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleSaveOptionalContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !contactDraft.trim()) return;
    setErrorMessage('');
    setActionBusy('share-contact');
    try {
      await onShareOptionalContact(activeConversation.id, contactDraft.trim());
      setContactDraft('');
      setContactSavedBanner(true);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to share contact note.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleCancel = async () => {
    if (!activeMatch) return;
    setErrorMessage('');
    setActionBusy('cancel');
    try {
      await onCancelConversation(activeMatch.id);
      setInfoMessage('Conversation and recovery request cancelled.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to cancel conversation.');
    } finally {
      setActionBusy(null);
    }
  };

  const threadMessages = useMemo(() => {
    const queuedForConv: ChatMessage[] = activeConversation
      ? offlineQueue
          .filter((q) => q.conversationId === activeConversation.id)
          .map((q) => ({
            id: q.tempId,
            conversationId: q.conversationId,
            matchId: q.conversationId,
            senderUid: currentUserUid,
            senderRole: viewerRole ?? 'owner',
            kind: q.kind,
            text: q.text,
            deliveryStatus: 'queued',
            readBy: [currentUserUid],
            createdAt: q.createdAt,
          }))
      : [];
    return [...messages, ...queuedForConv];
  }, [messages, offlineQueue, activeConversation, currentUserUid, viewerRole]);

  return (
    <div className="space-y-6 animate-editorial-in">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#E5E3DE] pb-5">
        <div className="space-y-1.5">
          <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] text-[#191919]">
            Messages
          </h2>
          <p className="text-sm text-[#777777] max-w-2xl leading-relaxed">
            Private conversations using anonymous roles (Lost Item Owner &amp; Verified Finder).
            Verify ownership in chat, then coordinate a public handover.
          </p>
        </div>

        <p className="inline-flex items-center gap-2 text-xs text-[#777777] shrink-0">
          <Lock className="w-3.5 h-3.5 text-[#1F6E4A] shrink-0" aria-hidden="true" />
          <span>Names, emails, and phone numbers stay private</span>
        </p>
      </div>

      {!isOnline ? (
        <div
          role="status"
          className="border border-[#9A5B13] bg-amber-50/70 px-4 py-3 flex items-center gap-2.5 text-xs text-[#7C470B]"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            Offline mode detected. Outgoing messages are queued safely and will transmit
            automatically when your connection returns.
          </span>
        </div>
      ) : null}

      {errorMessage && conversations.length === 0 ? (
        <div
          role="alert"
          className="border border-[#A82828] bg-red-50/70 p-3.5 text-xs text-[#7F1D1D]"
        >
          {errorMessage}
        </div>
      ) : null}

      {infoMessage && conversations.length === 0 ? (
        <div
          role="status"
          className="border border-[#1F6E4A]/40 bg-[#1F6E4A]/[0.05] p-3.5 text-xs text-[#1F6E4A]"
        >
          {infoMessage}
        </div>
      ) : null}

      {/* Pending Contact Requests (Conversations are created ONLY after Finder acceptance) */}
      {!loading && pendingContactRequests.length > 0 ? (
        <section
          aria-label="Pending contact requests"
          className="border border-[#C66A42] bg-white"
        >
          <div className="px-5 py-3 bg-[#F7F6F2] border-b border-[#E5E3DE] flex items-center justify-between gap-2">
            <span className="font-mono-tech text-[11px] tracking-wider text-[#C66A42] font-medium">
              PENDING CONTACT REQUESTS ({pendingContactRequests.length})
            </span>
            <span className="font-mono-tech text-[10px] text-[#615F59]">
              CONVERSATION OPENS UPON ACCEPTANCE
            </span>
          </div>
          <ul className="divide-y divide-[#E5E3DE]">
            {pendingContactRequests.map((req) => {
              const role =
                currentUserUid === req.lostOwnerUid
                  ? 'owner'
                  : currentUserUid === req.foundOwnerUid
                  ? 'finder'
                  : null;
              return (
                <li
                  key={req.id}
                  className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-tech">
                      <span className="text-[#C66A42] font-medium">
                        {role === 'finder'
                          ? 'FROM LOST ITEM OWNER'
                          : 'TO VERIFIED FINDER · PENDING APPROVAL'}
                      </span>
                      <span className="text-[#CFCBC4]">&middot;</span>
                      <span className="text-[#615F59]">IDENTITIES HIDDEN</span>
                    </div>
                    <h3 className="font-display text-base font-semibold text-[#191919]">
                      {req.itemTitle}
                    </h3>
                    <p className="text-xs text-[#575550] leading-relaxed max-w-2xl">
                      &ldquo;{req.initialMessage}&rdquo;
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {role === 'finder' && onRespondContactRequest ? (
                      <>
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={() => handleRespondRequestForMatch(req.matchId, 'accept')}
                          className="px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#1F6E4A] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === `${req.matchId}:accept`
                            ? 'Accepting...'
                            : 'Accept Request'}
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={() => handleRespondRequestForMatch(req.matchId, 'decline')}
                          className="px-4 py-2 border border-[#A82828] bg-white text-[#A82828] text-xs font-medium hover:bg-[#A82828] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === `${req.matchId}:decline` ? 'Declining...' : 'Decline'}
                        </button>
                      </>
                    ) : role === 'owner' && onRespondContactRequest ? (
                      <>
                        <span className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#E5E3DE] bg-[#F7F6F2] text-xs text-[#575550]">
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Awaiting Finder</span>
                        </span>
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={() => handleRespondRequestForMatch(req.matchId, 'cancel')}
                          className="px-3.5 py-2 border border-[#E5E3DE] bg-white text-xs text-[#777777] hover:border-[#A82828] hover:text-[#A82828] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === `${req.matchId}:cancel`
                            ? 'Cancelling...'
                            : 'Cancel Request'}
                        </button>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {loading ? (
        <CardListSkeleton count={2} label="Loading private conversations" />
      ) : conversations.length === 0 ? (
        <div className="border border-[#E5E3DE] bg-white p-8 sm:p-10 space-y-4">
          <h3 className="font-display text-xl font-semibold text-[#191919]">
            {pendingContactRequests.length > 0
              ? 'No active conversations yet.'
              : 'No conversations yet.'}
          </h3>
          <p className="text-sm text-[#777777] max-w-xl leading-relaxed">
            {pendingContactRequests.length > 0
              ? 'A private conversation opens automatically as soon as the Verified Finder accepts a pending contact request above.'
              : 'When a potential match appears, the Lost Item Owner can select Contact Finder to send a contact request. Once the Verified Finder accepts, a private conversation opens here.'}
          </p>
          <button
            type="button"
            onClick={onNavigateToMatches}
            className="px-4 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
          >
            View Matches
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Conversation List */}
          <section
            aria-label="Private conversations list"
            className={`lg:col-span-4 border border-[#E5E3DE] bg-white ${
              mobileShowThread ? 'hidden lg:block' : 'block'
            }`}
          >
            <div className="px-4 py-3.5 bg-[#F7F6F2] border-b border-[#E5E3DE] flex items-center justify-between">
              <span className="font-mono-tech text-[11px] tracking-wider text-[#615F59]">
                CONVERSATIONS ({conversations.length})
              </span>
              <span className="font-mono-tech text-[10px] text-[#615F59]">ANONYMOUS</span>
            </div>

            <ul className="divide-y divide-[#E5E3DE]">
              {conversations.map((conv) => {
                const match = matchById.get(conv.matchId);
                const role = match ? getParticipantRole(currentUserUid, match) : null;
                const counterpart = match
                  ? getCounterpartAnonymousLabel(currentUserUid, match)
                  : 'Match Participant';
                const unread =
                  role === 'owner'
                    ? conv.unreadCountByOwner
                    : role === 'finder'
                    ? conv.unreadCountByFinder
                    : 0;
                const isSelected = activeConversation?.id === conv.id;

                return (
                  <li key={conv.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectConversation(conv.id);
                        setMobileShowThread(true);
                      }}
                      className={`w-full text-left p-4 space-y-1.5 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#191919] text-[#F7F6F2]'
                          : 'bg-white hover:bg-[#F7F6F2] text-[#191919]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-mono-tech text-[10px] tracking-wider ${
                            isSelected ? 'text-[#E5E3DE]' : 'text-[#C66A42]'
                          }`}
                        >
                          {counterpart.toUpperCase()}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          {unread > 0 ? (
                            <span
                              aria-label={`${unread} unread messages`}
                              className={`px-1.5 py-0.5 font-mono-tech text-[10px] font-semibold tabular-nums ${
                                isSelected
                                  ? 'bg-[#C66A42] text-white'
                                  : 'bg-[#191919] text-[#F7F6F2]'
                              }`}
                            >
                              {unread}
                            </span>
                          ) : null}
                          <span
                            className={`font-mono-tech text-[10px] tabular-nums ${
                              isSelected ? 'text-[#CFCBC4]' : 'text-[#615F59]'
                            }`}
                          >
                            {new Date(conv.lastMessageAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      </div>

                      <p className="text-sm font-semibold truncate">{conv.itemTitle}</p>
                      <p
                        className={`text-xs truncate ${
                          isSelected ? 'text-[#CFCBC4]' : 'text-[#575550]'
                        }`}
                      >
                        {conv.lastMessagePreview || 'Conversation opened'}
                      </p>

                      {match ? (
                        <p
                          className={`font-mono-tech text-[10px] pt-0.5 ${
                            isSelected ? 'text-[#E5E3DE]' : 'text-[#615F59]'
                          }`}
                        >
                          Status: {match.recoveryStatus}
                        </p>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Right Column: Active Chat + Finder Verification + Meeting Coordination */}
          <section
            aria-label="Active private conversation"
            className={`lg:col-span-8 space-y-6 ${
              mobileShowThread ? 'block' : 'hidden lg:block'
            }`}
          >
            {activeConversation && activeMatch && viewerRole ? (
              <>
                {/* Main Chat Box */}
                <div className="border border-[#E5E3DE] bg-white flex flex-col">
                  {/* Anonymous Thread Header */}
                  <div className="px-5 py-4 bg-[#F7F6F2] border-b border-[#E5E3DE] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => setMobileShowThread(false)}
                        aria-label="Back to conversations list"
                        className="lg:hidden w-8 h-8 border border-[#E5E3DE] bg-white flex items-center justify-center text-[#191919] cursor-pointer"
                      >
                        <ArrowLeft className="w-4 h-4" />
                      </button>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-tech text-[11px] text-[#C66A42] font-medium">
                            CHATTING WITH{' '}
                            {getCounterpartAnonymousLabel(currentUserUid, activeMatch).toUpperCase()}
                          </span>
                          <span className="text-[#CFCBC4]">&middot;</span>
                          <span className="font-mono-tech text-[11px] text-[#575550]">
                            {getAnonymousRoleLabel(viewerRole, true)}
                          </span>
                        </div>
                        <h3 className="font-display text-lg font-semibold text-[#191919] truncate">
                          {activeConversation.itemTitle}
                        </h3>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-1 border border-[#E5E3DE] bg-white font-mono-tech text-[11px] text-[#191919]">
                        {activeMatch.recoveryStatus}
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenRecovery(activeMatch.id)}
                        className="px-3 py-1.5 border border-[#191919] bg-white text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer"
                      >
                        View Recovery
                      </button>
                      {!isClosed && onSubmitSafetyReport ? (
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={() => {
                            setShowReportForm((prev) => !prev);
                            setShowBlockConfirm(false);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E5E3DE] bg-white text-xs text-[#575550] hover:border-[#191919] hover:text-[#191919] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Flag className="w-3 h-3" aria-hidden="true" />
                          <span>Report</span>
                        </button>
                      ) : null}
                      {!isClosed && onBlockConversation ? (
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={() => {
                            setShowBlockConfirm((prev) => !prev);
                            setShowReportForm(false);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E5E3DE] bg-white text-xs text-[#A82828] hover:border-[#A82828] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Ban className="w-3 h-3" aria-hidden="true" />
                          <span>Block</span>
                        </button>
                      ) : null}
                      {!isClosed ? (
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={handleCancel}
                          className="px-3 py-1.5 border border-[#E5E3DE] bg-white text-xs text-[#A82828] hover:border-[#A82828] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* Inline Safety Report Form */}
                  {showReportForm && !isClosed && onSubmitSafetyReport ? (
                    <form
                      onSubmit={handleSubmitReport}
                      className="mx-5 mt-4 border border-[#191919] bg-[#F7F6F2] p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-mono-tech text-[11px] font-medium text-[#191919]">
                          REPORT INAPPROPRIATE BEHAVIOR
                        </p>
                        <button
                          type="button"
                          onClick={() => setShowReportForm(false)}
                          className="text-xs text-[#777777] hover:text-[#191919] cursor-pointer"
                        >
                          Close
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label
                            htmlFor="safety-report-reason"
                            className="block text-xs font-medium text-[#191919]"
                          >
                            Reason
                          </label>
                          <select
                            id="safety-report-reason"
                            value={reportReason}
                            onChange={(e) => setReportReason(e.target.value as SafetyReportReason)}
                            className="w-full px-3 py-2 bg-white border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:outline-none"
                          >
                            {SAFETY_REPORT_REASONS.map((r) => (
                              <option key={r} value={r}>
                                {safetyReasonLabels[r]}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor="safety-report-details"
                            className="block text-xs font-medium text-[#191919]"
                          >
                            Details (optional)
                          </label>
                          <input
                            id="safety-report-details"
                            type="text"
                            maxLength={400}
                            value={reportDetails}
                            onChange={(e) => setReportDetails(e.target.value)}
                            placeholder="Describe what happened without sharing personal info."
                            className="w-full px-3 py-2 bg-white border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:outline-none"
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowReportForm(false)}
                          className="px-3 py-1.5 text-xs text-[#777777] hover:text-[#191919] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={actionBusy === 'safety-report'}
                          className="px-4 py-1.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#A82828] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === 'safety-report' ? 'Submitting...' : 'Submit Safety Report'}
                        </button>
                      </div>
                    </form>
                  ) : null}

                  {/* Inline Block Confirmation */}
                  {showBlockConfirm && !isClosed && onBlockConversation ? (
                    <div
                      role="alert"
                      className="mx-5 mt-4 border border-[#A82828] bg-red-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 text-xs text-[#7F1D1D]">
                        <p className="font-semibold">Block participant and archive conversation?</p>
                        <p>
                          Messaging will be permanently disabled for both participants in this
                          thread.
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setShowBlockConfirm(false)}
                          className="px-3 py-1.5 border border-[#E5E3DE] bg-white text-xs text-[#191919] cursor-pointer"
                        >
                          Keep Chat
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy === 'block'}
                          onClick={handleConfirmBlock}
                          className="px-3.5 py-1.5 bg-[#A82828] text-white text-xs font-medium hover:bg-[#7F1D1D] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === 'block' ? 'Blocking...' : 'Confirm Block'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {errorMessage ? (
                    <div
                      role="alert"
                      className="mx-5 mt-4 border border-[#A82828] bg-red-50/70 p-3.5 text-xs text-[#7F1D1D]"
                    >
                      {errorMessage}
                    </div>
                  ) : null}

                  {infoMessage ? (
                    <div
                      role="status"
                      className="mx-5 mt-4 border border-[#1F6E4A]/40 bg-[#1F6E4A]/[0.05] p-3.5 text-xs text-[#1F6E4A]"
                    >
                      {infoMessage}
                    </div>
                  ) : null}

                  {isPendingContactRequest && viewerRole === 'finder' && onRespondContactRequest ? (
                    <div className="mx-5 mt-4 border border-[#C66A42] bg-[#F7F6F2] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <p className="font-mono-tech text-[11px] font-medium text-[#C66A42]">
                          PENDING CONTACT REQUEST
                        </p>
                        <p className="text-xs text-[#191919] leading-relaxed">
                          The Lost Item Owner requested private contact. Accept to begin ownership
                          verification in chat, or decline if this is not their item.
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={() => handleRespondRequest('accept')}
                          className="px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#1F6E4A] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === 'accept-request' ? 'Accepting...' : 'Accept Request'}
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(actionBusy)}
                          onClick={() => handleRespondRequest('decline')}
                          className="px-4 py-2 border border-[#A82828] bg-white text-[#A82828] text-xs font-medium hover:bg-[#A82828] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === 'decline-request' ? 'Declining...' : 'Decline'}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {isEscalated ? (
                    <div className="mx-5 mt-4 border border-[#9A5B13]/40 bg-amber-50/70 p-3.5 flex items-start gap-2.5 text-xs text-[#7C470B]">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        This conversation is flagged for secondary human review. Handover meeting
                        coordination remains paused until the Verified Finder confirms ownership.
                      </span>
                    </div>
                  ) : null}

                  {/* Message History */}
                  <div
                    aria-label="Message history"
                    className="p-5 space-y-4 max-h-[420px] overflow-y-auto bg-[#FAF9F6]"
                  >
                    {activeContactRequest?.initialMessage &&
                    !threadMessages.some((m) => m.text === activeContactRequest.initialMessage) ? (
                      <div className="border border-[#E5E3DE] bg-white px-4 py-3 space-y-1">
                        <span className="font-mono-tech text-[10px] tracking-wider text-[#C66A42]">
                          INITIAL CONTACT REQUEST &middot; LOST ITEM OWNER
                        </span>
                        <p className="text-xs text-[#191919] leading-relaxed">
                          {activeContactRequest.initialMessage}
                        </p>
                      </div>
                    ) : null}

                    {threadLoading ? (
                      <p className="text-xs text-[#615F59] text-center py-8">
                        Syncing encrypted message thread...
                      </p>
                    ) : threadMessages.length === 0 ? (
                      <p className="text-xs text-[#615F59] text-center py-8">
                        No messages yet. Start the anonymous verification conversation below.
                      </p>
                    ) : (
                      threadMessages.map((msg) => {
                        const isMine = msg.senderUid === currentUserUid;
                        const isSystem = msg.kind === 'system';

                        if (isSystem) {
                          return (
                            <div
                              key={msg.id}
                              className="border border-[#E5E3DE] bg-white px-4 py-2.5 text-xs text-[#575550] flex items-center justify-between gap-3"
                            >
                              <span className="leading-relaxed">{msg.text}</span>
                              <span className="font-mono-tech text-[10px] text-[#777777] shrink-0">
                                {new Date(msg.createdAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                            </div>
                          );
                        }

                        const senderLabel = getAnonymousRoleLabel(msg.senderRole, isMine);
                        return (
                          <div
                            key={msg.id}
                            className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                          >
                            <div
                              className={`max-w-[85%] sm:max-w-[75%] border p-3.5 space-y-1.5 ${
                                isMine
                                  ? 'bg-[#191919] text-[#F7F6F2] border-[#191919]'
                                  : 'bg-white text-[#191919] border-[#E5E3DE]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-4">
                                <span
                                  className={`font-mono-tech text-[10px] tracking-wider ${
                                    isMine ? 'text-[#CFCBC4]' : 'text-[#C66A42]'
                                  }`}
                                >
                                  {senderLabel.toUpperCase()}
                                  {msg.kind === 'ownership_question'
                                    ? ' · OWNERSHIP QUESTION'
                                    : msg.kind === 'ownership_response'
                                    ? ' · OWNERSHIP DETAIL'
                                    : ''}
                                </span>
                              </div>
                              <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                                {msg.text}
                              </p>
                              <div
                                className={`flex items-center justify-end gap-1.5 font-mono-tech text-[10px] ${
                                  isMine ? 'text-[#CFCBC4]' : 'text-[#777777]'
                                }`}
                              >
                                <span>
                                  {new Date(msg.createdAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                                {isMine ? (
                                  <span className="inline-flex items-center gap-0.5">
                                    {msg.deliveryStatus === 'read' ? (
                                      <>
                                        <CheckCheck className="w-3 h-3 text-[#C66A42]" aria-hidden="true" />
                                        <span>Read</span>
                                      </>
                                    ) : msg.deliveryStatus === 'queued' ? (
                                      <span>Queued</span>
                                    ) : (
                                      <>
                                        <Check className="w-3 h-3" aria-hidden="true" />
                                        <span>Delivered</span>
                                      </>
                                    )}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                    <div ref={threadEndRef} />
                  </div>

                  {/* Composer */}
                  {isBlocked ? (
                    <div className="px-5 py-4 bg-red-50/60 border-t border-[#E5E3DE] text-xs text-[#7F1D1D]">
                      This conversation is archived because a participant was blocked. Messaging is
                      permanently disabled.
                    </div>
                  ) : isClosed ? (
                    <div className="px-5 py-4 bg-[#F7F6F2] border-t border-[#E5E3DE] text-xs text-[#575550]">
                      This conversation is {resolvedConvStatus.toLowerCase()} ({activeMatch.recoveryStatus}).
                      Messages are preserved in read-only mode.
                    </div>
                  ) : isPendingContactRequest && viewerRole === 'owner' ? (
                    <div className="px-5 py-4 bg-[#F7F6F2] border-t border-[#E5E3DE] text-xs text-[#575550]">
                      Waiting for the Verified Finder to accept your contact request before sending
                      further messages. You will be notified as soon as they respond.
                    </div>
                  ) : (
                    <form
                      onSubmit={handleSend}
                      className="p-4 bg-white border-t border-[#E5E3DE] space-y-3"
                    >
                      {/* Quick ownership question helpers for Finder */}
                      {viewerRole === 'finder' && !ownershipConfirmed ? (
                        <div className="space-y-1.5">
                          <span className="font-mono-tech text-[10px] text-[#615F59]">
                            QUICK OWNERSHIP QUESTION PROMPTS
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {FINDER_QUESTION_PROMPTS.map((prompt, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => {
                                  setMessageKind('ownership_question');
                                  setDraftText(prompt);
                                }}
                                className="px-2.5 py-1 border border-[#E5E3DE] bg-[#F7F6F2] text-[11px] text-[#191919] hover:border-[#191919] transition-colors cursor-pointer text-left"
                              >
                                Prompt {idx + 1}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex border border-[#E5E3DE] bg-[#F7F6F2] p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setMessageKind('chat')}
                            className={`px-2.5 py-1 cursor-pointer transition-colors ${
                              messageKind === 'chat'
                                ? 'bg-[#191919] text-[#F7F6F2]'
                                : 'text-[#575550]'
                            }`}
                          >
                            Message
                          </button>
                          {viewerRole === 'finder' ? (
                            <button
                              type="button"
                              onClick={() => setMessageKind('ownership_question')}
                              className={`px-2.5 py-1 cursor-pointer transition-colors ${
                                messageKind === 'ownership_question'
                                  ? 'bg-[#C66A42] text-white'
                                  : 'text-[#575550]'
                              }`}
                            >
                              Ownership Question
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setMessageKind('ownership_response')}
                              className={`px-2.5 py-1 cursor-pointer transition-colors ${
                                messageKind === 'ownership_response'
                                  ? 'bg-[#1F6E4A] text-white'
                                  : 'text-[#575550]'
                              }`}
                            >
                              Ownership Detail Reply
                            </button>
                          )}
                        </div>
                        <span className="font-mono-tech text-[10px] text-[#615F59] tabular-nums">
                          {draftText.length} / {MAX_CHAT_MESSAGE_LENGTH}
                        </span>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2.5">
                        <label htmlFor="chat-message-input" className="sr-only">
                          Write a private message
                        </label>
                        <textarea
                          id="chat-message-input"
                          rows={2}
                          value={draftText}
                          onChange={(e) => setDraftText(e.target.value)}
                          maxLength={MAX_CHAT_MESSAGE_LENGTH}
                          placeholder={
                            viewerRole === 'finder'
                              ? 'Ask a private ownership question (e.g., hidden markings, accessories, contents)...'
                              : 'Reply with ownership details without sharing personal contact info yet...'
                          }
                          className="flex-1 px-3.5 py-2.5 bg-[#F7F6F2] border border-[#E5E3DE] text-sm text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none resize-none"
                        />
                        <button
                          type="submit"
                          disabled={sending || !draftText.trim()}
                          className="sm:self-end inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <Send className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{sending ? 'Sending...' : 'Send Message'}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Verified Finder Ownership Verification Controls */}
                {viewerRole === 'finder' && !ownershipConfirmed && !isClosed ? (
                  <div className="border border-[#191919] bg-white p-5 sm:p-6 space-y-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <p className="font-mono-tech text-[11px] tracking-wider text-[#C66A42]">
                          VERIFIED FINDER CONTROLS &middot; OWNERSHIP VERIFICATION
                        </p>
                        <h4 className="font-display text-lg font-semibold text-[#191919]">
                          Verify Ownership Through Conversation
                        </h4>
                        <p className="text-xs text-[#575550] leading-relaxed max-w-2xl">
                          Ask the Lost Item Owner clarifying questions in the chat above. Only you
                          can confirm ownership to unlock meeting coordination. AI never approves
                          handovers automatically.
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={assistBusy || messages.length === 0}
                        onClick={handleRunAssist}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#E5E3DE] bg-[#F7F6F2] text-xs font-medium text-[#191919] hover:border-[#191919] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-[#C66A42]" aria-hidden="true" />
                        <span>{assistBusy ? 'Analyzing...' : 'AI Private Check (Advisory)'}</span>
                      </button>
                    </div>

                    {assistResult ? (
                      <div className="border border-[#E5E3DE] bg-[#F7F6F2] p-4 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-tech text-[10px] tracking-wider text-[#615F59]">
                            GEMINI ADVISORY ANALYSIS (DOES NOT APPROVE HANDOVER)
                          </span>
                          <span
                            className={`font-semibold ${
                              assistResult.assessment === 'consistent'
                                ? 'text-[#1F6E4A]'
                                : assistResult.assessment === 'inconsistent'
                                ? 'text-[#A82828]'
                                : 'text-[#9A5B13]'
                            }`}
                          >
                            {assistResult.assessment === 'consistent'
                              ? 'Responses Consistent'
                              : assistResult.assessment === 'inconsistent'
                              ? 'Responses Inconsistent'
                              : 'Needs More Information'}
                          </span>
                        </div>
                        <p className="text-[#191919] leading-relaxed">{assistResult.rationale}</p>
                        {assistResult.suggestedFollowUpQuestion ? (
                          <div className="pt-1 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E3DE]">
                            <p className="text-[#575550]">
                              <span className="font-medium text-[#191919]">Suggested question: </span>
                              {assistResult.suggestedFollowUpQuestion}
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setMessageKind('ownership_question');
                                setDraftText(assistResult.suggestedFollowUpQuestion);
                              }}
                              className="text-[11px] font-medium text-[#C66A42] hover:underline cursor-pointer"
                            >
                              Insert in Chat
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Optional note for Request More Info */}
                    <div className="space-y-1.5">
                      <label htmlFor="finder-more-info-note" className="block text-xs font-medium text-[#191919]">
                        Optional note if requesting more information
                      </label>
                      <input
                        id="finder-more-info-note"
                        type="text"
                        value={moreInfoNote}
                        onChange={(e) => setMoreInfoNote(e.target.value)}
                        maxLength={240}
                        placeholder="e.g., Please confirm the interior compartment detail or accessory color."
                        className="w-full px-3.5 py-2 bg-[#F7F6F2] border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                      />
                    </div>

                    {/* 4 Explicit Finder Verification Actions */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        onClick={() => handleFinderAction('ownership_confirmed')}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1F6E4A] text-white text-xs font-medium hover:bg-[#175538] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {actionBusy === 'ownership_confirmed'
                            ? 'Confirming...'
                            : 'Ownership Confirmed'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        onClick={() => handleFinderAction('request_more_info')}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 border border-[#191919] bg-white text-[#191919] text-xs font-medium hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <MessageSquare className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {actionBusy === 'request_more_info'
                            ? 'Requesting...'
                            : 'Request More Information'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        onClick={() => handleFinderAction('ownership_not_verified')}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 border border-[#A82828] bg-white text-[#A82828] text-xs font-medium hover:bg-[#A82828] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {actionBusy === 'ownership_not_verified'
                            ? 'Closing...'
                            : 'Ownership Not Verified'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        onClick={() => handleFinderAction('escalate_human_review')}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 border border-[#9A5B13] bg-white text-[#9A5B13] text-xs font-medium hover:bg-[#9A5B13] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <ShieldAlert className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {actionBusy === 'escalate_human_review'
                            ? 'Escalating...'
                            : 'Escalate for Human Review'}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Meeting Coordination Panel (Unlocked ONLY after Ownership Confirmed) */}
                <div className="border border-[#E5E3DE] bg-white p-5 sm:p-6 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="font-mono-tech text-[11px] tracking-wider text-[#615F59]">
                        HANDOVER MEETING COORDINATION
                      </p>
                      <h4 className="font-display text-lg font-semibold text-[#191919]">
                        Public Handover Arrangement
                      </h4>
                    </div>
                    {ownershipConfirmed ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1F6E4A]">
                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                        <span>Unlocked</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs text-[#615F59]">
                        <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Locked until ownership confirmed</span>
                      </span>
                    )}
                  </div>

                  {!ownershipConfirmed ? (
                    <p className="text-xs text-[#575550] leading-relaxed bg-[#F7F6F2] border border-[#E5E3DE] p-4">
                      Meeting scheduling and optional contact sharing unlock only after the Verified
                      Finder confirms ownership through the conversation above.
                    </p>
                  ) : (
                    <div className="space-y-5">
                      {/* Active Meeting Proposal Summary */}
                      {latestProposal && latestProposal.status !== 'declined' ? (
                        <div className="border border-[#E5E3DE] bg-[#F7F6F2] p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono-tech text-[10px] tracking-wider text-[#C66A42]">
                              PROPOSED BY{' '}
                              {getAnonymousRoleLabel(latestProposal.proposedByRole).toUpperCase()}
                            </span>
                            <span className="font-mono-tech text-[11px] font-medium text-[#191919] uppercase">
                              {latestProposal.status}
                            </span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                            <p className="flex items-center gap-2 text-[#191919] font-medium">
                              <MapPin className="w-3.5 h-3.5 text-[#C66A42] shrink-0" aria-hidden="true" />
                              <span>{latestProposal.location}</span>
                            </p>
                            <p className="flex items-center gap-2 text-[#191919] font-mono-tech">
                              <Calendar className="w-3.5 h-3.5 text-[#C66A42] shrink-0" aria-hidden="true" />
                              <span>
                                {latestProposal.scheduledDate} at {latestProposal.scheduledTime}
                              </span>
                            </p>
                          </div>

                          {latestProposal.notes ? (
                            <p className="text-xs text-[#575550]">{latestProposal.notes}</p>
                          ) : null}

                          <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                            <span
                              className={`inline-flex items-center gap-1 ${
                                latestProposal.ownerAccepted ? 'text-[#1F6E4A] font-medium' : 'text-[#615F59]'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>
                                Lost Item Owner:{' '}
                                {latestProposal.ownerAccepted ? 'Agreed' : 'Pending'}
                              </span>
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 ${
                                latestProposal.finderAccepted ? 'text-[#1F6E4A] font-medium' : 'text-[#615F59]'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>
                                Verified Finder:{' '}
                                {latestProposal.finderAccepted ? 'Agreed' : 'Pending'}
                              </span>
                            </span>
                          </div>

                          {!isClosed ? (
                            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#E5E3DE]">
                              {(latestProposal.status === 'proposed' ||
                                latestProposal.status === 'rescheduled') &&
                              latestProposal.proposedByUid !== currentUserUid ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={Boolean(actionBusy)}
                                    onClick={() => handleRespondToMeeting('accept')}
                                    className="px-4 py-2 bg-[#1F6E4A] text-white text-xs font-medium hover:bg-[#175538] transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    {actionBusy === 'accept' ? 'Accepting...' : 'Accept Meeting'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={Boolean(actionBusy)}
                                    onClick={() => handleRespondToMeeting('decline')}
                                    className="px-3.5 py-2 border border-[#A82828] text-[#A82828] text-xs font-medium hover:bg-[#A82828] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    Decline
                                  </button>
                                </>
                              ) : latestProposal.status === 'proposed' ||
                                latestProposal.status === 'rescheduled' ? (
                                <span className="inline-flex items-center gap-1.5 text-xs text-[#575550]">
                                  <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Waiting for counterpart to accept this meeting proposal.</span>
                                </span>
                              ) : null}

                              {latestProposal.status === 'confirmed' &&
                              activeMatch.recoveryStatus === 'Meeting Confirmed' ? (
                                <button
                                  type="button"
                                  disabled={Boolean(actionBusy)}
                                  onClick={() => handleRespondToMeeting('confirm')}
                                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Confirm Final Arrangement (Awaiting Handover)</span>
                                </button>
                              ) : null}

                              {activeMatch.recoveryStatus === 'Awaiting Handover' ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenRecovery(activeMatch.id)}
                                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1F6E4A] text-white text-xs font-medium hover:bg-[#175538] transition-colors cursor-pointer"
                                >
                                  <PackageCheck className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Record Physical Handover Confirmation</span>
                                </button>
                              ) : null}

                              <button
                                type="button"
                                onClick={() => setShowRescheduleForm((prev) => !prev)}
                                className="px-3.5 py-2 border border-[#E5E3DE] bg-white text-xs text-[#191919] hover:border-[#191919] transition-colors cursor-pointer"
                              >
                                {showRescheduleForm ? 'Hide Reschedule' : 'Reschedule'}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {/* Propose or Reschedule Meeting Form */}
                      {!isClosed &&
                      (!latestProposal ||
                        latestProposal.status === 'declined' ||
                        showRescheduleForm) ? (
                        <form
                          onSubmit={(e) =>
                            handleProposeOrReschedule(
                              e,
                              Boolean(latestProposal && latestProposal.status !== 'declined'),
                            )
                          }
                          className="space-y-4 border border-[#E5E3DE] p-4"
                        >
                          <p className="font-mono-tech text-[10px] tracking-wider text-[#615F59]">
                            {latestProposal && latestProposal.status !== 'declined'
                              ? 'RESCHEDULE PUBLIC HANDOVER MEETING'
                              : 'PROPOSE PUBLIC HANDOVER MEETING'}
                          </p>

                          <div className="space-y-1.5">
                            <span className="text-[11px] text-[#575550]">
                              Recommended public handover points:
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {SAFE_MEETING_SUGGESTIONS.map((spot) => (
                                <button
                                  key={spot}
                                  type="button"
                                  onClick={() => setMeetingLocation(spot)}
                                  className={`px-2.5 py-1 border text-[11px] transition-colors cursor-pointer ${
                                    meetingLocation === spot
                                      ? 'border-[#191919] bg-[#191919] text-[#F7F6F2]'
                                      : 'border-[#E5E3DE] bg-[#F7F6F2] text-[#191919] hover:border-[#191919]'
                                  }`}
                                >
                                  {spot}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                            <div className="md:col-span-6 space-y-1">
                              <label
                                htmlFor="meeting-location-input"
                                className="block text-xs font-medium text-[#191919]"
                              >
                                Public Meeting Location
                              </label>
                              <input
                                id="meeting-location-input"
                                type="text"
                                required
                                minLength={3}
                                maxLength={200}
                                value={meetingLocation}
                                onChange={(e) => setMeetingLocation(e.target.value)}
                                className="w-full px-3 py-2 bg-[#F7F6F2] border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                              />
                            </div>

                            <div className="md:col-span-3 space-y-1">
                              <label
                                htmlFor="meeting-date-input"
                                className="block text-xs font-medium text-[#191919]"
                              >
                                Date
                              </label>
                              <input
                                id="meeting-date-input"
                                type="date"
                                required
                                value={meetingDate}
                                onChange={(e) => setMeetingDate(e.target.value)}
                                className="w-full px-3 py-2 bg-[#F7F6F2] border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                              />
                            </div>

                            <div className="md:col-span-3 space-y-1">
                              <label
                                htmlFor="meeting-time-input"
                                className="block text-xs font-medium text-[#191919]"
                              >
                                Time
                              </label>
                              <input
                                id="meeting-time-input"
                                type="time"
                                required
                                value={meetingTime}
                                onChange={(e) => setMeetingTime(e.target.value)}
                                className="w-full px-3 py-2 bg-[#F7F6F2] border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                              />
                            </div>
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="meeting-notes-input"
                              className="block text-xs font-medium text-[#191919]"
                            >
                              Handover Notes (optional)
                            </label>
                            <input
                              id="meeting-notes-input"
                              type="text"
                              maxLength={300}
                              value={meetingNotes}
                              onChange={(e) => setMeetingNotes(e.target.value)}
                              placeholder="e.g., Meet right beside the main security reception window."
                              className="w-full px-3 py-2 bg-[#F7F6F2] border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={Boolean(actionBusy)}
                            className="px-4 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {actionBusy === 'propose' || actionBusy === 'reschedule'
                              ? 'Submitting...'
                              : latestProposal && latestProposal.status !== 'declined'
                              ? 'Send Reschedule Proposal'
                              : 'Propose Handover Meeting'}
                          </button>
                        </form>
                      ) : null}

                      {/* Optional Voluntary Contact Sharing (Never Auto-Revealed) */}
                      {!isClosed ? (
                        <div className="border-t border-[#E5E3DE] pt-4 space-y-3">
                          <div className="space-y-1">
                            <p className="font-mono-tech text-[10px] tracking-wider text-[#615F59]">
                              OPTIONAL VOLUNTARY CONTACT SHARING (NEVER AUTOMATIC)
                            </p>
                            <p className="text-xs text-[#575550]">
                              You do not need to share personal contact details to complete a
                              handover. If you prefer to share a temporary meetup contact note with
                              the verified participant, submit it explicitly below.
                            </p>
                          </div>

                          {activeConversation.ownerSharedContact ? (
                            <p className="text-xs bg-[#F7F6F2] border border-[#E5E3DE] px-3 py-2 text-[#191919]">
                              <span className="font-medium">Shared by Lost Item Owner: </span>
                              {activeConversation.ownerSharedContact}
                            </p>
                          ) : null}
                          {activeConversation.finderSharedContact ? (
                            <p className="text-xs bg-[#F7F6F2] border border-[#E5E3DE] px-3 py-2 text-[#191919]">
                              <span className="font-medium">Shared by Verified Finder: </span>
                              {activeConversation.finderSharedContact}
                            </p>
                          ) : null}

                          <form onSubmit={handleSaveOptionalContact} className="flex flex-col sm:flex-row gap-2">
                            <label htmlFor="optional-contact-input" className="sr-only">
                              Optional contact note to share
                            </label>
                            <input
                              id="optional-contact-input"
                              type="text"
                              maxLength={MAX_SHARED_CONTACT_LENGTH}
                              value={contactDraft}
                              onChange={(e) => setContactDraft(e.target.value)}
                              placeholder="Optional: e.g., Wearing navy jacket by north entrance"
                              className="flex-1 px-3 py-2 bg-[#F7F6F2] border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                            />
                            <button
                              type="submit"
                              disabled={Boolean(actionBusy) || !contactDraft.trim()}
                              className="px-3.5 py-2 border border-[#191919] text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            >
                              Share Optionally
                            </button>
                          </form>
                          {contactSavedBanner ? (
                            <p className="text-[11px] text-[#1F6E4A]">
                              Optional meetup note shared with the other match participant.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="border border-[#E5E3DE] bg-white p-8 text-xs text-[#575550]">
                Select a conversation on the left to inspect messages and coordinate verification.
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
