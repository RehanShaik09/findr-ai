import { useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, signInWithGoogle, signOutUser } from './lib/firebase';
import {
  appendConversationMessage,
  blockConversationParticipantDoc,
  cancelConversationAndMatch,
  createContactRequestDoc,
  ensureUserProfile,
  fetchNearbyOpenOppositeReports,
  markConversationRead,
  markNotificationRead,
  persistAgentLogs,
  persistContactRequestResponse,
  persistDualHandoverConfirmation,
  persistFinderVerificationDecision,
  persistMeetingProposalUpdate,
  persistNotifications,
  saveMatchRecord,
  saveReportAtomic,
  saveSafetyReportDoc,
  shareOptionalContactInConversation,
  subscribeConversationThread,
  subscribeWorkspaceData,
  updateMatchRecoveryState,
  updateReportVisualFeatures,
} from './lib/firestoreService';
import {
  orchestrateNewReport,
  requestBlockConversation,
  requestChatVerificationAssist,
  requestDualHandoverConfirmation,
  requestFinderVerificationAction,
  requestInitiateContact,
  requestMeetingAction,
  requestRecoveryTransition,
  requestRespondContactRequest,
  requestSendChatMessage,
  requestSubmitSafetyReport,
  uploadReportImages,
} from './lib/api';
import {
  COUNTERPART_UID,
  createPreviewSeedState,
  PREVIEW_UID,
} from './lib/demoSeed';
import {
  buildDeterministicNotificationId,
  computeHeuristicMatch,
  computeTokenOverlapScore,
  createSanitizedAgentLog,
  getParticipantRole,
  isOwnershipConfirmedStatus,
  isRecoveredStatus,
  isRejectedOrCancelledStatus,
  isTerminalRecoveryStatus,
  resolveContactRequestStatus,
  resolveConversationLifecycleStatus,
  resolveMatchLifecycleStatus,
  sanitizeChatMessage,
  sanitizeSafetyReportReason,
  validateContactRequestResponse,
  validateContactRequestTransition,
  validateFinderVerificationAction,
  validateHandoverConfirmation,
  validateMeetingAction,
  validateRecoveryTransition,
} from './shared/engine';
import type {
  AgentLog,
  AppView,
  ChatMessage,
  ContactRequestRecord,
  ContactRequestResponseAction,
  ConversationRecord,
  FinderVerificationAction,
  ItemReport,
  MatchRecord,
  MeetingActionType,
  MeetingProposal,
  MessageKind,
  NotificationItem,
  ParticipantRole,
  RecoveryStatus,
  ReportImageMetadata,
  SafetyReportReason,
  SafetyReportRecord,
  VerificationRecord,
} from './shared/types';
import { LandingPage } from './components/LandingPage';
import { WorkspaceShell } from './components/WorkspaceShell';
import { DashboardView } from './components/DashboardView';
import {
  FoundReportView,
  LostReportView,
  type SubmittedReportPayload,
} from './components/ReportFormView';
import { MatchesView } from './components/MatchesView';
import { MessagesView } from './components/MessagesView';
import { RecoveryView } from './components/RecoveryView';

function createClientId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function getInitialView(): AppView {
  const params = new URLSearchParams(window.location.search);
  if (params.get('autostart') === '1') return 'dashboard';
  const viewParam = params.get('view');
  // Gracefully redirect legacy deep links from removed admin pages
  if (viewParam === 'verification') return 'messages';
  if (viewParam === 'agents') return 'dashboard';
  if (viewParam === 'recoveries') return 'recovery';
  const validViews: AppView[] = [
    'landing',
    'dashboard',
    'report-lost',
    'report-found',
    'matches',
    'messages',
    'recovery',
  ];
  if (viewParam && validViews.includes(viewParam as AppView)) {
    return viewParam as AppView;
  }
  return 'landing';
}

function mergeDeduplicatedNotifications(
  incoming: NotificationItem[],
  existing: NotificationItem[],
): NotificationItem[] {
  const seen = new Set(existing.map((n) => n.id));
  const fresh: NotificationItem[] = [];
  for (const n of incoming) {
    if (!seen.has(n.id)) {
      seen.add(n.id);
      fresh.push(n);
    }
  }
  return [...fresh, ...existing];
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authNotice, setAuthNotice] = useState('');

  const [activeView, setActiveView] = useState<AppView>(getInitialView);
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);

  // Live Firestore state (when signed in)
  const [liveDataLoaded, setLiveDataLoaded] = useState(false);
  const [liveReports, setLiveReports] = useState<ItemReport[]>([]);
  const [liveMatches, setLiveMatches] = useState<MatchRecord[]>([]);
  const [liveContactRequests, setLiveContactRequests] = useState<ContactRequestRecord[]>([]);
  const [liveConversations, setLiveConversations] = useState<ConversationRecord[]>([]);
  const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
  const [liveMeetings, setLiveMeetings] = useState<MeetingProposal[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [liveVerifications, setLiveVerifications] = useState<VerificationRecord[]>([]);
  const [liveNotifications, setLiveNotifications] = useState<NotificationItem[]>([]);

  // Deterministic preview sandbox state (when unauthenticated)
  const [previewState, setPreviewState] = useState(() => createPreviewSeedState());
  const [previewRole, setPreviewRole] = useState<'owner' | 'finder'>('owner');

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeView]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setLiveDataLoaded(false);
        return;
      }
      try {
        await ensureUserProfile({
          uid: nextUser.uid,
          displayName: nextUser.displayName,
          photoURL: nextUser.photoURL,
        });
      } catch (err) {
        console.error('Failed to sync user profile:', err);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authReady || !user?.uid) return;
    setLiveDataLoaded(false);
    const unsubscribe = subscribeWorkspaceData(user.uid, {
      onReports: setLiveReports,
      onMatches: setLiveMatches,
      onContactRequests: setLiveContactRequests,
      onConversations: setLiveConversations,
      onVerifications: setLiveVerifications,
      onNotifications: setLiveNotifications,
      onAgentLogs: () => {
        // Agent logs continue persisting internally in Firestore without a user-facing console
      },
      onInitialSyncComplete: () => setLiveDataLoaded(true),
    });
    return unsubscribe;
  }, [authReady, user?.uid]);

  useEffect(() => {
    if (!user?.uid || !selectedConversationId) {
      setLiveMessages([]);
      setLiveMeetings([]);
      setThreadLoading(false);
      return;
    }
    setThreadLoading(true);
    let synced = false;
    const unsubscribe = subscribeConversationThread(selectedConversationId, {
      onMessages: (msgs) => {
        setLiveMessages(msgs);
        if (!synced) {
          synced = true;
          setThreadLoading(false);
        }
      },
      onMeetings: setLiveMeetings,
    });
    return unsubscribe;
  }, [user?.uid, selectedConversationId]);

  const isSignedIn = Boolean(user);
  const workspaceLoading = isSignedIn && !liveDataLoaded;
  const currentUserUid = user?.uid ?? (previewRole === 'owner' ? PREVIEW_UID : COUNTERPART_UID);
  const reports = isSignedIn ? liveReports : previewState.reports;
  const matches = isSignedIn ? liveMatches : previewState.matches;
  const contactRequests = isSignedIn ? liveContactRequests : previewState.contactRequests;
  const conversations = isSignedIn ? liveConversations : previewState.conversations;
  const verifications = isSignedIn ? liveVerifications : previewState.verifications;
  const notifications = isSignedIn
    ? liveNotifications
    : previewState.notifications.filter((n) => n.recipientUid === currentUserUid);

  const activeMessages = isSignedIn
    ? liveMessages
    : selectedConversationId
    ? previewState.messagesByConversation[selectedConversationId] || []
    : [];

  const activeMeetings = isSignedIn
    ? liveMeetings
    : selectedConversationId
    ? previewState.meetingsByConversation[selectedConversationId] || []
    : [];

  useEffect(() => {
    if (activeView === 'messages' && !selectedConversationId && conversations.length > 0) {
      setSelectedConversationId(conversations[0].id);
    }
  }, [activeView, selectedConversationId, conversations]);

  const handleSignIn = async () => {
    setAuthNotice('');
    setAuthBusy(true);
    try {
      await signInWithGoogle();
      setActiveView((prev) => (prev === 'landing' ? 'dashboard' : prev));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in was cancelled.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthNotice(msg);
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    setLiveReports([]);
    setLiveMatches([]);
    setLiveContactRequests([]);
    setLiveConversations([]);
    setLiveMessages([]);
    setLiveMeetings([]);
    setLiveVerifications([]);
    setLiveNotifications([]);
    setSelectedConversationId(null);
    setSelectedMatchId(null);
    setActiveView('landing');
  };

  // --- Workflow 1: Report Submission + Multi-Agent Orchestration (internal logging preserved) ---
  const handleSubmitReport = async (
    payload: SubmittedReportPayload,
  ): Promise<{
    reportId: string;
    matchesFound: number;
    visualSummary?: string;
    uploadedImagesCount?: number;
  }> => {
    const reportId = createClientId(`rep_${payload.type}`);
    const nowIso = new Date().toISOString();
    const filesToUpload =
      payload.imageFiles.length > 0
        ? payload.imageFiles
        : payload.imageFile
        ? [payload.imageFile]
        : [];

    if (user) {
      let uploadedImages: ReportImageMetadata[] = [];
      if (filesToUpload.length > 0) {
        uploadedImages = await uploadReportImages({
          files: filesToUpload,
          reportId,
          onProgress: (percent) => {
            payload.onUploadProgress?.({
              stage: `Uploading ${filesToUpload.length} photograph${filesToUpload.length === 1 ? '' : 's'}...`,
              percent,
            });
          },
        });
      }

      payload.onUploadProgress?.({
        stage: 'Saving report...',
        percent: 96,
      });

      const primaryImageUrl = uploadedImages[0]?.secure_url ?? '';
      const hasPrivateDetails = payload.privateCharacteristics.trim().length >= 5;
      const newReport: ItemReport = {
        id: reportId,
        type: payload.type,
        reporterUid: user.uid,
        reporterName: user.displayName || 'FINDR Member',
        itemName: payload.itemName,
        description: payload.description,
        category: payload.category,
        location: payload.location,
        locationName: payload.locationName || payload.location,
        locationType: payload.locationType ?? 'venue',
        latitude: payload.latitude,
        longitude: payload.longitude,
        geohash: payload.geohash,
        occurredAt: payload.occurredAt,
        reportedAt: nowIso,
        imageUrl: primaryImageUrl,
        images: uploadedImages.length > 0 ? uploadedImages : undefined,
        hasPrivateCharacteristics: hasPrivateDetails,
        status: 'open',
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      await saveReportAtomic({
        report: newReport,
        privateCharacteristics: payload.privateCharacteristics,
        exactCoordinates: payload.exactCoordinates,
      });

      payload.onUploadProgress?.({
        stage: 'Checking for potential matches...',
        percent: 98,
      });

      const oppositeType = payload.type === 'lost' ? 'found' : 'lost';
      try {
        const oppositeReports = await fetchNearbyOpenOppositeReports({
          targetType: oppositeType,
          latitude: payload.latitude,
          longitude: payload.longitude,
          radiusMeters: payload.searchRadiusMeters,
        });

        const orchestrated = await orchestrateNewReport({
          report: newReport,
          oppositeReports,
          existingMatchIds: matches.map((m) => m.id),
          maxRadiusMeters: payload.searchRadiusMeters,
          imageUrls:
            uploadedImages.length > 0 ? uploadedImages.map((img) => img.secure_url) : undefined,
        });

        if (orchestrated.visualFeatures) {
          await updateReportVisualFeatures(
            reportId,
            orchestrated.visualFeatures,
            orchestrated.matches.length > 0 ? 'matched' : 'open',
          );
        }

        for (const m of orchestrated.matches) {
          const matchId = m.matchId || `match_${m.lostReportId}_${m.foundReportId}`.slice(0, 120);
          await saveMatchRecord({
            id: matchId,
            lostReportId: m.lostReportId,
            foundReportId: m.foundReportId,
            lostOwnerUid: m.lostOwnerUid,
            foundOwnerUid: m.foundOwnerUid,
            participants: [m.lostOwnerUid, m.foundOwnerUid],
            visualScore: m.breakdown.visualScore,
            descriptionScore: m.breakdown.descriptionScore,
            locationScore: m.breakdown.locationScore,
            temporalScore: m.breakdown.temporalScore,
            overallScore: m.breakdown.overallScore,
            matchingCharacteristics: m.matchingCharacteristics,
            locationCompatibility: m.locationCompatibility,
            timeCompatibility: m.timeCompatibility,
            explanation: m.explanation,
            confidenceLabel: m.breakdown.confidenceLabel,
            distanceMeters: m.distanceMeters,
            searchRadiusMeters: m.searchRadiusMeters,
            matchStatus: m.matchStatus ?? 'Potential Match',
            recoveryLifecycleStatus: m.recoveryLifecycleStatus ?? 'Pending Verification',
            verificationStatus: 'unverified',
            recoveryStatus: 'Potential Match',
            humanConfirmedBy: '',
            collectionNotes: '',
            finderHandoverConfirmed: false,
            ownerReceiptConfirmed: false,
          });
        }

        await persistNotifications(orchestrated.notifications);
        await persistAgentLogs(orchestrated.logs);

        payload.onUploadProgress?.({ stage: 'Report submitted successfully.', percent: 100 });

        return {
          reportId,
          matchesFound: orchestrated.matches.length,
          visualSummary: orchestrated.visualFeatures?.summary,
          uploadedImagesCount: uploadedImages.length,
        };
      } catch (orchErr) {
        console.warn('Report saved, but automated matching encountered a temporary error:', orchErr);
        payload.onUploadProgress?.({
          stage: 'Report saved. Matching will retry on new opposite reports.',
          percent: 100,
        });
        return {
          reportId,
          matchesFound: 0,
          visualSummary: undefined,
          uploadedImagesCount: uploadedImages.length,
        };
      }
    }

    // Preview Sandbox Mode
    payload.onUploadProgress?.({ stage: 'Saving preview report...', percent: 100 });
    const hasPrivateDetails = payload.privateCharacteristics.trim().length >= 5;
    const newReport: ItemReport = {
      id: reportId,
      type: payload.type,
      reporterUid: currentUserUid,
      reporterName: payload.type === 'lost' ? 'Lost Item Owner' : 'Verified Finder',
      itemName: payload.itemName,
      description: payload.description,
      category: payload.category,
      location: payload.location,
      locationName: payload.locationName || payload.location,
      locationType: payload.locationType ?? 'venue',
      latitude: payload.latitude,
      longitude: payload.longitude,
      geohash: payload.geohash,
      occurredAt: payload.occurredAt,
      reportedAt: nowIso,
      imageUrl: payload.imagePreviewDataUrl || '',
      hasPrivateCharacteristics: hasPrivateDetails,
      status: 'open',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const oppositeReports = previewState.reports.filter(
      (r) => r.type !== payload.type && r.reporterUid !== currentUserUid,
    );
    const createdMatches: MatchRecord[] = [];
    const createdNotifs: NotificationItem[] = [];

    for (const candidate of oppositeReports) {
      const lost = payload.type === 'lost' ? newReport : candidate;
      const found = payload.type === 'found' ? newReport : candidate;
      const computed = computeHeuristicMatch(lost, found);
      if (computed.breakdown.overallScore >= 45) {
        const matchId = `match_${lost.id}_${found.id}`.slice(0, 120);
        createdMatches.push({
          id: matchId,
          lostReportId: lost.id,
          foundReportId: found.id,
          lostOwnerUid: lost.reporterUid,
          foundOwnerUid: found.reporterUid,
          participants: [lost.reporterUid, found.reporterUid],
          visualScore: computed.breakdown.visualScore,
          descriptionScore: computed.breakdown.descriptionScore,
          locationScore: computed.breakdown.locationScore,
          temporalScore: computed.breakdown.temporalScore,
          overallScore: computed.breakdown.overallScore,
          matchingCharacteristics: computed.matchingCharacteristics,
          locationCompatibility: computed.locationCompatibility,
          timeCompatibility: computed.timeCompatibility,
          explanation: computed.explanation,
          confidenceLabel: computed.breakdown.confidenceLabel,
          verificationStatus: 'unverified',
          matchStatus: 'Potential Match',
          contactRequestStatus: 'Not Requested',
          conversationStatus: 'Not Started',
          recoveryLifecycleStatus: 'Pending Verification',
          recoveryStatus: 'Potential Match',
          searchRadiusMeters: payload.searchRadiusMeters,
          humanConfirmedBy: '',
          collectionNotes: '',
          finderHandoverConfirmed: false,
          ownerReceiptConfirmed: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        createdNotifs.push(
          {
            id: buildDeterministicNotificationId({
              type: 'match_found',
              matchId,
              recipientUid: lost.reporterUid,
            }),
            recipientUid: lost.reporterUid,
            senderUid: found.reporterUid,
            type: 'match_found',
            title: `Potential match found (${computed.breakdown.overallScore}%)`,
            message: `A found item aligns with "${lost.itemName}". View Matches and select Contact Finder to verify ownership privately.`,
            relatedMatchId: matchId,
            read: false,
            createdAt: nowIso,
          },
          {
            id: buildDeterministicNotificationId({
              type: 'match_found',
              matchId,
              recipientUid: found.reporterUid,
            }),
            recipientUid: found.reporterUid,
            senderUid: lost.reporterUid,
            type: 'match_found',
            title: `Potential owner match detected (${computed.breakdown.overallScore}%)`,
            message: `A lost report aligns with "${found.itemName}". Personal identities remain hidden.`,
            relatedMatchId: matchId,
            read: false,
            createdAt: nowIso,
          },
        );
      }
    }

    const logsToAdd: AgentLog[] = [
      createSanitizedAgentLog({
        id: createClientId('log'),
        ownerUid: currentUserUid,
        agent: 'MATCHING_AGENT',
        action: 'rank_weighted_matches',
        status: 'completed',
        summary: `Evaluated ${oppositeReports.length} opposite-type report(s); ranked ${createdMatches.length} potential match(es).`,
        relatedId: reportId,
        durationMs: 145,
        sensitiveStringsToRedact: payload.privateCharacteristics.trim()
          ? [payload.privateCharacteristics]
          : undefined,
      }),
    ];

    setPreviewState((prev) => ({
      ...prev,
      reports: [
        { ...newReport, status: createdMatches.length > 0 ? 'matched' : 'open' },
        ...prev.reports,
      ],
      matches: [...createdMatches, ...prev.matches],
      notifications: mergeDeduplicatedNotifications(createdNotifs, prev.notifications),
      agentLogs: [...logsToAdd, ...prev.agentLogs],
      privateSecretsMap: {
        ...prev.privateSecretsMap,
        [reportId]: payload.privateCharacteristics,
      },
    }));

    return {
      reportId,
      matchesFound: createdMatches.length,
      uploadedImagesCount: filesToUpload.length,
    };
  };

  // --- Workflow 2: Owner-Initiated Contact Request (Conversation opens ONLY after Finder accepts) ---
  const handleContactFinder = async (matchId: string) => {
    const match = matches.find((m) => m.id === matchId);
    if (!match) throw new Error('Match record not found.');
    const lost = reports.find((r) => r.id === match.lostReportId);
    const found = reports.find((r) => r.id === match.foundReportId);
    const itemTitle = lost?.itemName || found?.itemName || 'Matched Item';
    const nowIso = new Date().toISOString();

    const existingConv = conversations.find((c) => c.matchId === matchId);
    if (existingConv) {
      setSelectedConversationId(existingConv.id);
      setActiveView('messages');
      return;
    }

    const existingReq = contactRequests.find((r) => r.matchId === matchId);
    const currentContactRequestStatus = resolveContactRequestStatus({
      contactRequestStatus: existingReq?.status ?? match.contactRequestStatus,
      recoveryStatus: match.recoveryStatus,
      hasConversation: false,
    });

    if (user) {
      const res = await requestInitiateContact({
        matchId: match.id,
        lostReportId: match.lostReportId,
        foundReportId: match.foundReportId,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        itemTitle,
        currentStatus: match.recoveryStatus,
        currentMatchStatus: match.matchStatus,
        currentContactRequestStatus,
        hasConversation: false,
      });

      await createContactRequestDoc({
        match,
        itemTitle,
        initialMessage: res.contactRequest.initialMessage,
        requestedByUid: user.uid,
        matchStatus: res.matchStatus,
        recoveryStatus: res.recoveryStatus,
      });
      await persistNotifications(res.notifications);
      await persistAgentLogs(res.logs);
      return;
    }

    if (currentUserUid !== match.lostOwnerUid) {
      throw new Error('Only the Lost Item Owner can request contact with the Verified Finder.');
    }

    const normalizedMatchStatus = resolveMatchLifecycleStatus({
      matchStatus: match.matchStatus,
      recoveryStatus: match.recoveryStatus,
      hasConversation: false,
    });
    const reqCheck = validateContactRequestTransition({
      currentContactRequestStatus,
      nextContactRequestStatus: 'Pending',
      matchStatus: normalizedMatchStatus,
      actorRole: 'owner',
      hasConversation: false,
    });
    if (!reqCheck.allowed) {
      throw new Error(reqCheck.reason || 'Cannot create contact request for this match.');
    }

    const openingText =
      'Hello — I believe this matched item belongs to me. Please accept my contact request and ask any ownership verification questions you need.';

    const newReq: ContactRequestRecord = {
      id: match.id,
      matchId: match.id,
      lostReportId: match.lostReportId,
      foundReportId: match.foundReportId,
      lostOwnerUid: match.lostOwnerUid,
      foundOwnerUid: match.foundOwnerUid,
      participants: match.participants,
      itemTitle: itemTitle.slice(0, 120),
      status: 'Pending',
      initialMessage: openingText,
      requestedByUid: currentUserUid,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const finderNotif: NotificationItem = {
      id: buildDeterministicNotificationId({
        type: 'contact_requested',
        matchId: match.id,
        recipientUid: match.foundOwnerUid,
      }),
      recipientUid: match.foundOwnerUid,
      senderUid: currentUserUid,
      type: 'contact_requested',
      title: `Contact requested · ${itemTitle}`,
      message:
        'Lost Item Owner requested private contact. Accept the request in Messages or Matches to open a private conversation.',
      relatedMatchId: match.id,
      read: false,
      createdAt: nowIso,
    };

    const log = createSanitizedAgentLog({
      id: createClientId('log'),
      ownerUid: currentUserUid,
      agent: 'RECOVERY_AGENT',
      action: 'owner_request_contact',
      status: 'completed',
      summary: `Lost Item Owner created ContactRequest "${match.id}" (Pending Finder approval; identities protected).`,
      relatedId: match.id,
      durationMs: 24,
    });

    const nextRecoveryStatus: RecoveryStatus =
      match.recoveryStatus === 'Potential Match' ? 'Contact Requested' : match.recoveryStatus;

    setPreviewState((prev) => ({
      ...prev,
      contactRequests: [
        newReq,
        ...prev.contactRequests.filter((r) => r.matchId !== match.id),
      ],
      matches: prev.matches.map((m) =>
        m.id === match.id
          ? {
              ...m,
              matchStatus: normalizedMatchStatus,
              contactRequestId: match.id,
              contactRequestStatus: 'Pending',
              conversationStatus: 'Not Started',
              recoveryStatus: nextRecoveryStatus,
              recoveryLifecycleStatus: m.recoveryLifecycleStatus ?? 'Pending Verification',
              updatedAt: nowIso,
            }
          : m,
      ),
      notifications: mergeDeduplicatedNotifications([finderNotif], prev.notifications),
      agentLogs: [log, ...prev.agentLogs],
    }));
  };

  // --- Workflow 2b: Accept / Decline (Finder) or Cancel (Owner) Contact Request ---
  const handleRespondContactRequest = async (
    matchId: string,
    action: ContactRequestResponseAction,
  ) => {
    const match = matches.find((m) => m.id === matchId);
    if (!match) throw new Error('Match record not found.');
    const existingReq = contactRequests.find((r) => r.matchId === matchId) ?? null;
    const existingConv = conversations.find((c) => c.matchId === matchId) ?? null;
    const lost = reports.find((r) => r.id === match.lostReportId);
    const found = reports.find((r) => r.id === match.foundReportId);
    const itemTitle =
      existingReq?.itemTitle ||
      existingConv?.itemTitle ||
      lost?.itemName ||
      found?.itemName ||
      'Matched Item';
    const nowIso = new Date().toISOString();

    const currentContactRequestStatus = resolveContactRequestStatus({
      contactRequestStatus: existingReq?.status ?? match.contactRequestStatus,
      recoveryStatus: match.recoveryStatus,
      hasConversation: Boolean(existingConv),
      conversationLegacyStatus: existingConv?.status,
    });
    const currentConversationStatus = resolveConversationLifecycleStatus({
      conversationStatus: existingConv?.conversationStatus ?? match.conversationStatus,
      conversationLegacyStatus: existingConv?.status,
      hasConversation: Boolean(existingConv),
      blockedByUid: existingConv?.blockedByUid,
    });

    if (user) {
      const res = await requestRespondContactRequest({
        matchId: match.id,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        itemTitle,
        currentRecoveryStatus: match.recoveryStatus,
        currentMatchStatus: match.matchStatus,
        currentContactRequestStatus,
        currentConversationStatus,
        action,
      });

      await persistContactRequestResponse({
        match,
        contactRequest: existingReq,
        itemTitle,
        action: res.action,
        actorUid: user.uid,
        matchStatus: res.matchStatus,
        contactRequestStatus: res.contactRequestStatus,
        conversationStatus: res.conversationStatus,
        recoveryStatus: res.recoveryStatus,
        systemMessage: {
          id: createClientId('msg'),
          senderUid: user.uid,
          text: res.systemMessageText,
        },
      });
      await persistNotifications(res.notifications);
      await persistAgentLogs(res.logs);
      if (action === 'accept') {
        setSelectedConversationId(match.id);
        setActiveView('messages');
      }
      return;
    }

    const actorRole = getParticipantRole(currentUserUid, match);
    if (!actorRole) throw new Error('Not a participant in this match.');

    const normalizedMatchStatus = resolveMatchLifecycleStatus({
      matchStatus: match.matchStatus,
      recoveryStatus: match.recoveryStatus,
      hasConversation: Boolean(existingConv),
    });

    const check = validateContactRequestResponse({
      actorRole,
      currentMatchStatus: normalizedMatchStatus,
      currentContactRequestStatus,
      currentConversationStatus,
      action,
    });
    if (
      !check.allowed ||
      !check.nextContactRequestStatus ||
      !check.nextConversationStatus ||
      !check.nextMatchStatus ||
      !check.nextRecoveryStatus
    ) {
      throw new Error(check.reason || 'Unable to respond to contact request.');
    }

    const systemMessageText =
      action === 'accept'
        ? 'Verified Finder accepted the contact request. Private conversation is now active for ownership verification.'
        : action === 'decline'
        ? 'Verified Finder declined the contact request. No private conversation was opened.'
        : 'Lost Item Owner cancelled the pending contact request.';

    const recipientUid = action === 'cancel' ? match.foundOwnerUid : match.lostOwnerUid;
    const notifType =
      action === 'accept'
        ? 'contact_accepted'
        : action === 'decline'
        ? 'contact_declined'
        : 'contact_cancelled';

    const counterpartNotif: NotificationItem = {
      id: buildDeterministicNotificationId({
        type: notifType,
        matchId: match.id,
        recipientUid,
      }),
      recipientUid,
      senderUid: currentUserUid,
      type: notifType,
      title:
        action === 'accept'
          ? `Contact request accepted · ${itemTitle}`
          : action === 'decline'
          ? `Contact request declined · ${itemTitle}`
          : `Contact request cancelled · ${itemTitle}`,
      message: systemMessageText,
      relatedMatchId: match.id,
      read: false,
      createdAt: nowIso,
    };

    const nextRecoveryStatus: RecoveryStatus =
      action === 'accept'
        ? isOwnershipConfirmedStatus(match.recoveryStatus)
          ? match.recoveryStatus
          : 'Conversation Active'
        : isOwnershipConfirmedStatus(match.recoveryStatus)
        ? match.recoveryStatus
        : 'Potential Match';

    if (action === 'accept') {
      const openingMsgs: ChatMessage[] = [];
      if (existingReq?.initialMessage) {
        openingMsgs.push({
          id: createClientId('msg'),
          conversationId: match.id,
          matchId: match.id,
          senderUid: match.lostOwnerUid,
          senderRole: 'owner',
          kind: 'chat',
          text: existingReq.initialMessage,
          deliveryStatus: 'read',
          readBy: [match.lostOwnerUid, currentUserUid],
          createdAt: existingReq.createdAt,
        });
      }
      openingMsgs.push({
        id: createClientId('msg'),
        conversationId: match.id,
        matchId: match.id,
        senderUid: currentUserUid,
        senderRole: 'finder',
        kind: 'system',
        text: systemMessageText,
        deliveryStatus: 'delivered',
        readBy: [currentUserUid],
        createdAt: nowIso,
      });

      const createdConv: ConversationRecord = existingConv
        ? {
            ...existingConv,
            status: 'active',
            conversationStatus: 'Active',
            lastMessagePreview: systemMessageText.slice(0, 180),
            lastMessageAt: nowIso,
            unreadCountByOwner: existingConv.unreadCountByOwner + 1,
            unreadCountByFinder: 0,
            updatedAt: nowIso,
          }
        : {
            id: match.id,
            matchId: match.id,
            contactRequestId: match.id,
            lostReportId: match.lostReportId,
            foundReportId: match.foundReportId,
            lostOwnerUid: match.lostOwnerUid,
            foundOwnerUid: match.foundOwnerUid,
            participants: match.participants,
            itemTitle: itemTitle.slice(0, 120),
            status: 'active',
            conversationStatus: 'Active',
            lastMessagePreview: systemMessageText.slice(0, 180),
            lastMessageAt: nowIso,
            lastMessageSenderUid: currentUserUid,
            unreadCountByOwner: 1,
            unreadCountByFinder: 0,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

      setPreviewState((prev) => ({
        ...prev,
        contactRequests: prev.contactRequests.map((r) =>
          r.matchId === match.id
            ? {
                ...r,
                status: 'Accepted',
                respondedByUid: currentUserUid,
                respondedAt: nowIso,
                conversationId: match.id,
                updatedAt: nowIso,
              }
            : r,
        ),
        conversations: existingConv
          ? prev.conversations.map((c) => (c.id === match.id ? createdConv : c))
          : [createdConv, ...prev.conversations],
        messagesByConversation: {
          ...prev.messagesByConversation,
          [match.id]: [...(prev.messagesByConversation[match.id] || []), ...openingMsgs],
        },
        matches: prev.matches.map((m) =>
          m.id === match.id
            ? {
                ...m,
                matchStatus: check.nextMatchStatus,
                contactRequestStatus: 'Accepted',
                conversationStatus: 'Active',
                conversationId: match.id,
                recoveryStatus: nextRecoveryStatus,
                updatedAt: nowIso,
              }
            : m,
        ),
        notifications: mergeDeduplicatedNotifications([counterpartNotif], prev.notifications),
      }));

      setSelectedConversationId(match.id);
      setActiveView('messages');
      return;
    }

    // Decline or Cancel: do NOT create a conversation
    const nextRecordStatus: ContactRequestRecord['status'] =
      action === 'decline' ? 'Declined' : 'Cancelled';
    setPreviewState((prev) => ({
      ...prev,
      contactRequests: prev.contactRequests.map((r) =>
        r.matchId === match.id
          ? {
              ...r,
              status: nextRecordStatus,
              respondedByUid: currentUserUid,
              respondedAt: nowIso,
              updatedAt: nowIso,
            }
          : r,
      ),
      matches: prev.matches.map((m) =>
        m.id === match.id
          ? {
              ...m,
              matchStatus: check.nextMatchStatus,
              contactRequestStatus: check.nextContactRequestStatus,
              conversationStatus: 'Not Started',
              recoveryStatus: nextRecoveryStatus,
              updatedAt: nowIso,
            }
          : m,
      ),
      notifications: mergeDeduplicatedNotifications([counterpartNotif], prev.notifications),
    }));
  };

  // --- Workflow 3: Private In-App Messaging ---
  const handleSendChatMessage = async (params: {
    matchId: string;
    kind: MessageKind;
    text: string;
  }) => {
    const match = matches.find((m) => m.id === params.matchId);
    const conv = conversations.find((c) => c.matchId === params.matchId);
    const req = contactRequests.find((r) => r.matchId === params.matchId);
    if (!match || !conv) throw new Error('Conversation not found.');
    const nowIso = new Date().toISOString();

    const resolvedConvStatus = resolveConversationLifecycleStatus({
      conversationStatus: conv.conversationStatus,
      conversationLegacyStatus: conv.status,
      hasConversation: true,
      blockedByUid: conv.blockedByUid,
    });
    const resolvedContactStatus = resolveContactRequestStatus({
      contactRequestStatus: req?.status ?? match.contactRequestStatus,
      recoveryStatus: match.recoveryStatus,
      hasConversation: true,
      conversationLegacyStatus: conv.status,
    });

    if (user) {
      const res = await requestSendChatMessage({
        matchId: match.id,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        itemTitle: conv.itemTitle,
        currentStatus: match.recoveryStatus,
        conversationStatus: resolvedConvStatus,
        contactRequestStatus: resolvedContactStatus,
        blockedByUid: conv.blockedByUid,
        kind: params.kind,
        text: params.text,
      });

      await appendConversationMessage({
        conversationId: conv.id,
        matchId: match.id,
        message: res.message,
        nextMatchStatus: res.nextMatchStatus,
        nextConversationStatus: res.nextConversationStatus,
        nextRecoveryStatus:
          res.nextRecoveryStatus !== match.recoveryStatus ? res.nextRecoveryStatus : undefined,
      });
      await persistNotifications(res.notifications);
      await persistAgentLogs([res.log]);
      return;
    }

    const senderRole = getParticipantRole(currentUserUid, match);
    if (!senderRole) throw new Error('Only match participants can send messages.');
    if (conv.blockedByUid) {
      throw new Error('This conversation has been archived after a participant block. Messaging is disabled.');
    }
    if (resolvedConvStatus !== 'Active') {
      throw new Error(`Messaging is disabled while conversation status is "${resolvedConvStatus}".`);
    }
    if (isTerminalRecoveryStatus(match.recoveryStatus)) {
      throw new Error(`Cannot send messages on a ${match.recoveryStatus} case.`);
    }

    const sanitized = sanitizeChatMessage(params.text);
    if (!sanitized) throw new Error('Message cannot be empty.');

    const msg: ChatMessage = {
      id: createClientId('msg'),
      conversationId: conv.id,
      matchId: match.id,
      senderUid: currentUserUid,
      senderRole,
      kind: params.kind,
      text: sanitized,
      deliveryStatus: 'delivered',
      readBy: [currentUserUid],
      createdAt: nowIso,
    };

    let nextStatus: RecoveryStatus = match.recoveryStatus;
    if (params.kind === 'ownership_question' && senderRole === 'finder') {
      if (
        match.recoveryStatus === 'Contact Requested' ||
        match.recoveryStatus === 'Conversation Active'
      ) {
        nextStatus = 'Ownership Verification';
      }
    } else if (match.recoveryStatus === 'Contact Requested') {
      nextStatus = 'Conversation Active';
    }

    const counterpartUid = senderRole === 'owner' ? match.foundOwnerUid : match.lostOwnerUid;
    const notifType =
      params.kind === 'ownership_question' && senderRole === 'finder'
        ? 'ownership_question_received'
        : params.kind === 'ownership_response' && senderRole === 'owner'
        ? 'ownership_info_submitted'
        : 'new_message';

    const notifTitle =
      notifType === 'ownership_question_received'
        ? `Ownership question · ${conv.itemTitle}`
        : notifType === 'ownership_info_submitted'
        ? `Ownership details shared · ${conv.itemTitle}`
        : `New message · ${conv.itemTitle}`;

    const notifMessage =
      notifType === 'ownership_question_received'
        ? 'Verified Finder asked an ownership verification question in Messages.'
        : notifType === 'ownership_info_submitted'
        ? 'Lost Item Owner shared ownership verification details for your review.'
        : `${senderRole === 'owner' ? 'Lost Item Owner' : 'Verified Finder'} sent a new message.`;

    const notif: NotificationItem = {
      id: createClientId('notif'),
      recipientUid: counterpartUid,
      senderUid: currentUserUid,
      type: notifType,
      title: notifTitle,
      message: notifMessage,
      relatedMatchId: match.id,
      read: false,
      createdAt: nowIso,
    };

    setPreviewState((prev) => ({
      ...prev,
      messagesByConversation: {
        ...prev.messagesByConversation,
        [conv.id]: [...(prev.messagesByConversation[conv.id] || []), msg],
      },
      conversations: prev.conversations.map((c) =>
        c.id === conv.id
          ? {
              ...c,
              lastMessagePreview: sanitized.slice(0, 180),
              lastMessageAt: nowIso,
              lastMessageSenderUid: currentUserUid,
              unreadCountByOwner: senderRole === 'finder' ? c.unreadCountByOwner + 1 : 0,
              unreadCountByFinder: senderRole === 'owner' ? c.unreadCountByFinder + 1 : 0,
              updatedAt: nowIso,
            }
          : c,
      ),
      matches: prev.matches.map((m) =>
        m.id === match.id
          ? {
              ...m,
              recoveryStatus: nextStatus,
              updatedAt: nowIso,
            }
          : m,
      ),
      notifications: [notif, ...prev.notifications],
    }));
  };

  const handleMarkConversationRead = (conversationId: string) => {
    const conv = conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    const role = getParticipantRole(currentUserUid, conv);
    if (!role) return;

    const myUnread = role === 'owner' ? conv.unreadCountByOwner : conv.unreadCountByFinder;
    const unreadMessageIds = activeMessages
      .filter(
        (m) =>
          m.conversationId === conversationId &&
          m.senderUid !== currentUserUid &&
          m.deliveryStatus !== 'read',
      )
      .map((m) => m.id);

    if (myUnread === 0 && unreadMessageIds.length === 0) return;

    if (user) {
      void markConversationRead({
        conversationId,
        viewerRole: role,
        viewerUid: user.uid,
        unreadMessageIds,
      });
      return;
    }

    setPreviewState((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              unreadCountByOwner: role === 'owner' ? 0 : c.unreadCountByOwner,
              unreadCountByFinder: role === 'finder' ? 0 : c.unreadCountByFinder,
            }
          : c,
      ),
      messagesByConversation: {
        ...prev.messagesByConversation,
        [conversationId]: (prev.messagesByConversation[conversationId] || []).map((m) =>
          m.senderUid !== currentUserUid
            ? {
                ...m,
                deliveryStatus: 'read',
                readBy: Array.from(new Set([...m.readBy, currentUserUid])),
              }
            : m,
        ),
      },
    }));
  };

  // --- Workflow 4: Finder Ownership Verification Inside Conversation ---
  const handleFinderVerificationAction = async (params: {
    matchId: string;
    action: FinderVerificationAction;
    note?: string;
  }) => {
    const match = matches.find((m) => m.id === params.matchId);
    const conv = conversations.find((c) => c.matchId === params.matchId);
    if (!match || !conv) throw new Error('Match conversation not found.');
    const nowIso = new Date().toISOString();

    if (user) {
      const res = await requestFinderVerificationAction({
        matchId: match.id,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        itemTitle: conv.itemTitle,
        currentStatus: match.recoveryStatus,
        action: params.action,
        note: params.note,
      });

      await persistFinderVerificationDecision({
        match,
        action: res.action,
        matchStatus: res.matchStatus,
        recoveryLifecycleStatus: res.recoveryLifecycleStatus,
        recoveryStatus: res.recoveryStatus,
        verificationStatus: res.verificationStatus,
        escalatedForHumanReview: res.escalatedForHumanReview,
        systemMessage: {
          id: createClientId('msg'),
          senderUid: user.uid,
          text: res.systemMessageText,
        },
      });
      await persistNotifications(res.notifications);
      await persistAgentLogs(res.logs);
      return;
    }

    const actorRole = getParticipantRole(currentUserUid, match);
    if (!actorRole) throw new Error('Not a participant in this match.');

    const check = validateFinderVerificationAction({
      actorRole,
      currentStatus: match.recoveryStatus,
      action: params.action,
    });
    if (!check.allowed || !check.nextStatus || !check.nextVerificationStatus) {
      throw new Error(check.reason || 'Finder verification action is not permitted.');
    }
    const nextRecoveryStatus = check.nextStatus;
    const nextVerificationStatus = check.nextVerificationStatus;

    const noteText = params.note ? sanitizeChatMessage(params.note).slice(0, 240) : '';
    const systemMessageText =
      params.action === 'ownership_confirmed'
        ? 'Verified Finder confirmed ownership. Meeting coordination is now unlocked.'
        : params.action === 'request_more_info'
        ? noteText
          ? `Verified Finder requested additional ownership details: ${noteText}`
          : 'Verified Finder requested additional ownership verification details.'
        : params.action === 'ownership_not_verified'
        ? 'Verified Finder could not verify ownership. Match marked as Match Rejected and conversation closed.'
        : 'Verified Finder escalated this case for human review.';

    const sysMsg: ChatMessage = {
      id: createClientId('msg'),
      conversationId: conv.id,
      matchId: match.id,
      senderUid: currentUserUid,
      senderRole: 'finder',
      kind: 'system',
      text: systemMessageText,
      deliveryStatus: 'delivered',
      readBy: [currentUserUid],
      createdAt: nowIso,
    };

    const notifType =
      params.action === 'ownership_confirmed'
        ? 'ownership_confirmed'
        : params.action === 'request_more_info'
        ? 'more_info_requested'
        : params.action === 'ownership_not_verified'
        ? 'ownership_rejected'
        : 'verification_updated';

    const ownerNotif: NotificationItem = {
      id: createClientId('notif'),
      recipientUid: match.lostOwnerUid,
      senderUid: currentUserUid,
      type: notifType,
      title:
        params.action === 'ownership_confirmed'
          ? `Ownership confirmed · ${conv.itemTitle}`
          : params.action === 'request_more_info'
          ? `More details requested · ${conv.itemTitle}`
          : params.action === 'ownership_not_verified'
          ? `Ownership not verified · ${conv.itemTitle}`
          : `Escalated for review · ${conv.itemTitle}`,
      message: systemMessageText,
      relatedMatchId: match.id,
      read: false,
      createdAt: nowIso,
    };

    const log = createSanitizedAgentLog({
      id: createClientId('log'),
      ownerUid: currentUserUid,
      agent: 'VERIFICATION_AGENT',
      action: `finder_${params.action}`,
      status: 'completed',
      summary: `Verified Finder recorded "${params.action}"; status -> "${nextRecoveryStatus}".`,
      relatedId: match.id,
      durationMs: 26,
    });

    setPreviewState((prev) => ({
      ...prev,
      messagesByConversation: {
        ...prev.messagesByConversation,
        [conv.id]: [...(prev.messagesByConversation[conv.id] || []), sysMsg],
      },
      conversations: prev.conversations.map((c) =>
        c.id === conv.id
          ? {
              ...c,
              status:
                params.action === 'ownership_not_verified'
                  ? 'closed'
                  : params.action === 'escalate_human_review'
                  ? 'escalated'
                  : c.status,
              conversationStatus:
                params.action === 'ownership_not_verified' ? 'Archived' : 'Active',
              escalatedForHumanReview: params.action === 'escalate_human_review',
              lastMessagePreview: systemMessageText.slice(0, 180),
              lastMessageAt: nowIso,
              unreadCountByOwner: c.unreadCountByOwner + 1,
              updatedAt: nowIso,
            }
          : c,
      ),
      matches: prev.matches.map((m) =>
        m.id === match.id
          ? {
              ...m,
              matchStatus:
                params.action === 'ownership_confirmed'
                  ? 'Confirmed Match'
                  : params.action === 'ownership_not_verified'
                  ? 'Rejected'
                  : m.matchStatus ?? 'Potential Match',
              recoveryStatus: nextRecoveryStatus,
              verificationStatus: nextVerificationStatus,
              finderVerificationAction: params.action,
              escalatedForHumanReview: params.action === 'escalate_human_review',
              updatedAt: nowIso,
            }
          : m,
      ),
      notifications: [ownerNotif, ...prev.notifications],
      agentLogs: [log, ...prev.agentLogs],
    }));
  };

  // --- Workflow 4b: Optional Gemini Advisory Check Inside Conversation ---
  const handleChatVerificationAssist = async (matchId: string) => {
    const match = matches.find((m) => m.id === matchId);
    const conv = conversations.find((c) => c.matchId === matchId);
    if (!match || !conv) throw new Error('Conversation not found.');

    const chatPairs = activeMessages
      .filter((m) => m.kind !== 'system')
      .slice(-20)
      .map((m) => ({ senderRole: m.senderRole, text: m.text }));

    if (user) {
      const ver = verifications.find((v) => v.matchId === match.id);
      const res = await requestChatVerificationAssist({
        matchId: match.id,
        foundOwnerUid: match.foundOwnerUid,
        itemName: conv.itemTitle,
        sealedRubric: ver?.sealedRubric,
        conversationMessages: chatPairs,
      });
      await persistAgentLogs([res.log]);
      return {
        assessment: res.assessment,
        rationale: res.rationale,
        suggestedFollowUpQuestion: res.suggestedFollowUpQuestion,
        aiCannotApproveHandover: res.aiCannotApproveHandover,
      };
    }

    if (currentUserUid !== match.foundOwnerUid) {
      throw new Error('Only the Verified Finder can request verification assistance.');
    }

    const ownerMessagesText = chatPairs
      .filter((m) => m.senderRole === 'owner')
      .map((m) => m.text)
      .join(' ');
    const secret =
      previewState.privateSecretsMap[match.foundReportId] ||
      previewState.privateSecretsMap[match.lostReportId] ||
      '';
    const overlap = secret ? computeTokenOverlapScore(ownerMessagesText, secret) : 0;

    const assessment: 'consistent' | 'needs_more_info' | 'inconsistent' =
      overlap >= 30 ? 'consistent' : 'needs_more_info';

    const rationale =
      assessment === 'consistent'
        ? 'Owner responses align with the protected record. Only you as the Verified Finder can confirm ownership.'
        : 'Not enough specific private details have been shared yet. Ask about hidden markings, accessories, or interior contents.';

    const suggestedFollowUpQuestion =
      assessment === 'consistent'
        ? 'Could you confirm one more detail about any accessories or markings inside?'
        : 'What specific detail, engraving, or contents inside the item would only the owner know?';

    const log = createSanitizedAgentLog({
      id: createClientId('log'),
      ownerUid: currentUserUid,
      agent: 'VERIFICATION_AGENT',
      action: 'chat_verification_assist',
      status: 'completed',
      summary: `Advisory verification check returned "${assessment}" (AI cannot approve handover).`,
      relatedId: match.id,
      durationMs: 185,
      sensitiveStringsToRedact: secret ? [secret] : undefined,
    });

    setPreviewState((prev) => ({
      ...prev,
      agentLogs: [log, ...prev.agentLogs],
    }));

    return {
      assessment,
      rationale,
      suggestedFollowUpQuestion,
      aiCannotApproveHandover: true as const,
    };
  };

  // --- Workflow 5: Post-Verification Meeting Coordination ---
  const handleMeetingAction = async (params: {
    matchId: string;
    action: MeetingActionType;
    existingProposal?: MeetingProposal | null;
    location?: string;
    scheduledDate?: string;
    scheduledTime?: string;
    notes?: string;
  }) => {
    const match = matches.find((m) => m.id === params.matchId);
    const conv = conversations.find((c) => c.matchId === params.matchId);
    if (!match || !conv) throw new Error('Match conversation not found.');
    const nowIso = new Date().toISOString();

    if (user) {
      const res = await requestMeetingAction({
        matchId: match.id,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        itemTitle: conv.itemTitle,
        currentRecoveryStatus: match.recoveryStatus,
        action: params.action,
        existingProposal: params.existingProposal
          ? {
              id: params.existingProposal.id,
              proposedByUid: params.existingProposal.proposedByUid,
              status: params.existingProposal.status,
              ownerAccepted: params.existingProposal.ownerAccepted,
              finderAccepted: params.existingProposal.finderAccepted,
              location: params.existingProposal.location,
              scheduledDate: params.existingProposal.scheduledDate,
              scheduledTime: params.existingProposal.scheduledTime,
              notes: params.existingProposal.notes,
            }
          : null,
        location: params.location,
        scheduledDate: params.scheduledDate,
        scheduledTime: params.scheduledTime,
        notes: params.notes,
      });

      const isNew = params.action === 'propose' || params.action === 'reschedule';
      await persistMeetingProposalUpdate({
        proposal: res.proposal,
        isNew,
        recoveryStatus: res.recoveryStatus,
        recoveryLifecycleStatus: res.recoveryLifecycleStatus,
        conversationStatus: res.conversationStatus,
        systemMessage: {
          id: createClientId('msg'),
          senderUid: user.uid,
          senderRole: getParticipantRole(user.uid, match) || 'owner',
          text: res.systemMessageText,
        },
      });
      await persistNotifications(res.notifications);
      await persistAgentLogs(res.logs);
      return;
    }

    const actorRole = getParticipantRole(currentUserUid, match);
    if (!actorRole) throw new Error('Only match participants can coordinate a handover meeting.');

    const check = validateMeetingAction({
      actorUid: currentUserUid,
      actorRole,
      currentRecoveryStatus: match.recoveryStatus,
      action: params.action,
      existingProposal: params.existingProposal ?? null,
      location: params.location,
      scheduledDate: params.scheduledDate,
      scheduledTime: params.scheduledTime,
    });
    if (!check.allowed || !check.nextRecoveryStatus || !check.nextProposalStatus) {
      throw new Error(check.reason || 'Meeting action is not permitted.');
    }
    const nextMeetingRecoveryStatus = check.nextRecoveryStatus;
    const nextProposalStatus = check.nextProposalStatus;

    const isNew = params.action === 'propose' || params.action === 'reschedule';
    const proposal: MeetingProposal = isNew
      ? {
          id: createClientId('mtg'),
          conversationId: conv.id,
          matchId: match.id,
          proposedByUid: currentUserUid,
          proposedByRole: actorRole,
          location: sanitizeChatMessage(params.location || '').slice(0, 140),
          scheduledDate: (params.scheduledDate || '').trim().slice(0, 32),
          scheduledTime: (params.scheduledTime || '').trim().slice(0, 32),
          notes: sanitizeChatMessage(params.notes || '').slice(0, 280),
          status: nextProposalStatus,
          ownerAccepted: Boolean(check.ownerAccepted),
          finderAccepted: Boolean(check.finderAccepted),
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      : {
          ...(params.existingProposal as MeetingProposal),
          status: nextProposalStatus,
          ownerAccepted: Boolean(check.ownerAccepted),
          finderAccepted: Boolean(check.finderAccepted),
          updatedAt: nowIso,
        };

    const actorLabel = actorRole === 'owner' ? 'Lost Item Owner' : 'Verified Finder';
    const systemMessageText =
      params.action === 'propose'
        ? `${actorLabel} proposed a public handover at ${proposal.location} on ${proposal.scheduledDate} at ${proposal.scheduledTime}.`
        : params.action === 'reschedule'
        ? `${actorLabel} proposed a rescheduled meeting at ${proposal.location} on ${proposal.scheduledDate} at ${proposal.scheduledTime}.`
        : params.action === 'accept'
        ? `${actorLabel} accepted the handover meeting at ${proposal.location} (${proposal.scheduledDate} ${proposal.scheduledTime}).`
        : params.action === 'decline'
        ? `${actorLabel} declined the proposed meeting time. Propose a new public location or time.`
        : `Final handover arrangement confirmed for ${proposal.location} (${proposal.scheduledDate} ${proposal.scheduledTime}). Status is now Awaiting Handover.`;

    const sysMsg: ChatMessage = {
      id: createClientId('msg'),
      conversationId: conv.id,
      matchId: match.id,
      senderUid: currentUserUid,
      senderRole: actorRole,
      kind: 'system',
      text: systemMessageText,
      deliveryStatus: 'delivered',
      readBy: [currentUserUid],
      createdAt: nowIso,
    };

    const counterpartUid = actorRole === 'owner' ? match.foundOwnerUid : match.lostOwnerUid;
    const notifType =
      params.action === 'reschedule'
        ? 'meeting_rescheduled'
        : params.action === 'accept' || params.action === 'confirm'
        ? 'meeting_accepted'
        : 'meeting_proposed';

    const notif: NotificationItem = {
      id: createClientId('notif'),
      recipientUid: counterpartUid,
      senderUid: currentUserUid,
      type: notifType,
      title:
        params.action === 'propose'
          ? `Meeting proposed · ${conv.itemTitle}`
          : params.action === 'reschedule'
          ? `Meeting rescheduled · ${conv.itemTitle}`
          : params.action === 'accept'
          ? `Meeting accepted · ${conv.itemTitle}`
          : params.action === 'confirm'
          ? `Ready for handover · ${conv.itemTitle}`
          : `Meeting update · ${conv.itemTitle}`,
      message: systemMessageText,
      relatedMatchId: match.id,
      read: false,
      createdAt: nowIso,
    };

    const log = createSanitizedAgentLog({
      id: createClientId('log'),
      ownerUid: currentUserUid,
      agent: 'RECOVERY_AGENT',
      action: `meeting_${params.action}`,
      status: 'completed',
      summary: `Meeting action "${params.action}" recorded; recovery status -> "${nextMeetingRecoveryStatus}".`,
      relatedId: match.id,
      durationMs: 24,
    });

    setPreviewState((prev) => {
      const prevMeetings = prev.meetingsByConversation[conv.id] || [];
      const updatedMeetings = isNew
        ? [proposal, ...prevMeetings]
        : prevMeetings.map((item) => (item.id === proposal.id ? proposal : item));

      return {
        ...prev,
        meetingsByConversation: {
          ...prev.meetingsByConversation,
          [conv.id]: updatedMeetings,
        },
        messagesByConversation: {
          ...prev.messagesByConversation,
          [conv.id]: [...(prev.messagesByConversation[conv.id] || []), sysMsg],
        },
        conversations: prev.conversations.map((c) =>
          c.id === conv.id
            ? {
                ...c,
                lastMessagePreview: systemMessageText.slice(0, 180),
                lastMessageAt: nowIso,
                unreadCountByOwner: actorRole === 'finder' ? c.unreadCountByOwner + 1 : 0,
                unreadCountByFinder: actorRole === 'owner' ? c.unreadCountByFinder + 1 : 0,
                updatedAt: nowIso,
              }
            : c,
        ),
        matches: prev.matches.map((m) =>
          m.id === match.id
            ? {
                ...m,
                recoveryStatus: nextMeetingRecoveryStatus,
                agreedMeetingLocation: proposal.location,
                agreedMeetingDateTime: `${proposal.scheduledDate} ${proposal.scheduledTime}`,
                updatedAt: nowIso,
              }
            : m,
        ),
        notifications: [notif, ...prev.notifications],
        agentLogs: [log, ...prev.agentLogs],
      };
    });
  };

  // --- Workflow 5b: Voluntary Post-Verification Contact Sharing ---
  const handleShareOptionalContact = async (conversationId: string, contactNote: string) => {
    const conv = conversations.find((c) => c.id === conversationId);
    const match = matches.find((m) => m.id === conversationId);
    if (!conv || !match) throw new Error('Conversation not found.');
    if (!isOwnershipConfirmedStatus(match.recoveryStatus)) {
      throw new Error('Optional contact sharing unlocks only after Ownership Confirmed.');
    }
    const role = getParticipantRole(currentUserUid, conv);
    if (!role) throw new Error('Only match participants can share contact notes.');
    const cleaned = sanitizeChatMessage(contactNote).slice(0, 160);
    if (!cleaned) throw new Error('Enter a contact note to share.');

    if (user) {
      await shareOptionalContactInConversation({
        conversationId,
        role,
        contactNote: cleaned,
      });
      return;
    }

    setPreviewState((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              ownerSharedContact: role === 'owner' ? cleaned : c.ownerSharedContact,
              finderSharedContact: role === 'finder' ? cleaned : c.finderSharedContact,
              updatedAt: new Date().toISOString(),
            }
          : c,
      ),
    }));
  };

  // --- Workflow 5c: Safety & Moderation (Block Participant & Report Inappropriate Behavior) ---
  const handleBlockConversation = async (conversationId: string) => {
    const conv = conversations.find((c) => c.id === conversationId);
    const match = matches.find((m) => m.id === conversationId);
    if (!conv || !match) throw new Error('Conversation not found.');
    const actorRole = getParticipantRole(currentUserUid, conv);
    if (!actorRole) throw new Error('Only match participants can block this conversation.');
    const nowIso = new Date().toISOString();

    if (user) {
      const res = await requestBlockConversation({
        conversationId: conv.id,
        matchId: match.id,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        itemTitle: conv.itemTitle,
        currentConversationStatus: resolveConversationLifecycleStatus({
          conversationStatus: conv.conversationStatus,
          conversationLegacyStatus: conv.status,
          hasConversation: true,
          blockedByUid: conv.blockedByUid,
        }),
      });

      await blockConversationParticipantDoc({
        conversationId: conv.id,
        matchId: match.id,
        blockedByUid: res.blockedByUid,
        blockedAt: res.blockedAt,
        actorRole,
        systemMessage: {
          id: createClientId('msg'),
          senderUid: user.uid,
          text: res.systemMessageText,
        },
      });
      await persistNotifications(res.notifications);
      await persistAgentLogs(res.logs);
      return;
    }

    const systemMessageText =
      'A participant has blocked further communication. This conversation is archived and messaging is disabled.';
    const sysMsg: ChatMessage = {
      id: createClientId('msg'),
      conversationId: conv.id,
      matchId: match.id,
      senderUid: currentUserUid,
      senderRole: actorRole,
      kind: 'system',
      text: systemMessageText,
      deliveryStatus: 'delivered',
      readBy: [currentUserUid],
      createdAt: nowIso,
    };

    const counterpartUid = actorRole === 'owner' ? match.foundOwnerUid : match.lostOwnerUid;
    const notif: NotificationItem = {
      id: buildDeterministicNotificationId({
        type: 'conversation_blocked',
        matchId: match.id,
        recipientUid: counterpartUid,
      }),
      recipientUid: counterpartUid,
      senderUid: currentUserUid,
      type: 'conversation_blocked',
      title: `Conversation archived · ${conv.itemTitle}`,
      message: 'This private conversation has been archived and messaging is disabled.',
      relatedMatchId: match.id,
      read: false,
      createdAt: nowIso,
    };

    setPreviewState((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === conv.id
          ? {
              ...c,
              status: 'closed',
              conversationStatus: 'Archived',
              blockedByUid: currentUserUid,
              blockedAt: nowIso,
              lastMessagePreview: systemMessageText.slice(0, 180),
              lastMessageAt: nowIso,
              updatedAt: nowIso,
            }
          : c,
      ),
      messagesByConversation: {
        ...prev.messagesByConversation,
        [conv.id]: [...(prev.messagesByConversation[conv.id] || []), sysMsg],
      },
      notifications: mergeDeduplicatedNotifications([notif], prev.notifications),
    }));
  };

  const handleSubmitSafetyReport = async (
    conversationId: string,
    reason: SafetyReportReason,
    details: string,
  ) => {
    const conv = conversations.find((c) => c.id === conversationId);
    const match = matches.find((m) => m.id === conversationId);
    if (!conv || !match) throw new Error('Conversation not found.');
    const actorRole = getParticipantRole(currentUserUid, conv);
    if (!actorRole) throw new Error('Only match participants can submit a safety report.');

    if (user) {
      const res = await requestSubmitSafetyReport({
        conversationId: conv.id,
        matchId: match.id,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        reason,
        details,
      });
      await saveSafetyReportDoc(res.safetyReport);
      await persistAgentLogs([res.log]);
      return;
    }

    const report: SafetyReportRecord = {
      id: createClientId('srep'),
      conversationId: conv.id,
      matchId: match.id,
      reporterUid: currentUserUid,
      reportedUid: actorRole === 'owner' ? match.foundOwnerUid : match.lostOwnerUid,
      reporterRole: actorRole,
      reason: sanitizeSafetyReportReason(reason) ?? 'other',
      details: sanitizeChatMessage(details).slice(0, 500),
      createdAt: new Date().toISOString(),
    };

    setPreviewState((prev) => ({
      ...prev,
      safetyReports: [report, ...prev.safetyReports],
    }));
  };

  // --- Workflow 5d: Cancel Conversation & Match ---
  const handleCancelConversation = async (matchId: string) => {
    const match = matches.find((m) => m.id === matchId);
    if (!match) throw new Error('Match not found.');
    if (isTerminalRecoveryStatus(match.recoveryStatus)) {
      throw new Error(`Case is already ${match.recoveryStatus}.`);
    }
    const nowIso = new Date().toISOString();

    if (user) {
      await cancelConversationAndMatch({ matchId });
      return;
    }

    setPreviewState((prev) => ({
      ...prev,
      matches: prev.matches.map((m) =>
        m.id === matchId
          ? { ...m, matchStatus: 'Closed', recoveryStatus: 'Cancelled', updatedAt: nowIso }
          : m,
      ),
      conversations: prev.conversations.map((c) =>
        c.matchId === matchId
          ? { ...c, status: 'cancelled', conversationStatus: 'Archived', updatedAt: nowIso }
          : c,
      ),
    }));
  };

  // --- Workflow 6: Dual-Confirmation Handover Completion ---
  const handleDualHandoverConfirmation = async (params: {
    matchId: string;
    confirmationRole: ParticipantRole;
  }) => {
    const match = matches.find((m) => m.id === params.matchId);
    if (!match) throw new Error('Match not found.');
    const lost = reports.find((r) => r.id === match.lostReportId);
    const found = reports.find((r) => r.id === match.foundReportId);
    const itemTitle = lost?.itemName || found?.itemName || 'Matched Item';
    const nowIso = new Date().toISOString();

    if (user) {
      const res = await requestDualHandoverConfirmation({
        matchId: match.id,
        lostOwnerUid: match.lostOwnerUid,
        foundOwnerUid: match.foundOwnerUid,
        itemTitle,
        confirmationRole: params.confirmationRole,
        currentRecoveryStatus: match.recoveryStatus,
        finderHandoverConfirmed: Boolean(match.finderHandoverConfirmed),
        ownerReceiptConfirmed: Boolean(match.ownerReceiptConfirmed),
      });

      await persistDualHandoverConfirmation({
        matchId: match.id,
        confirmationRole: params.confirmationRole,
        recoveryStatus: res.recoveryStatus,
        recoveryLifecycleStatus: res.recoveryLifecycleStatus,
        confirmedAtIso: nowIso,
        actorReportId:
          params.confirmationRole === 'finder' ? match.foundReportId : match.lostReportId,
        systemMessage: {
          id: createClientId('msg'),
          senderUid: user.uid,
          text: res.systemMessageText,
        },
      });
      await persistNotifications(res.notifications);
      await persistAgentLogs(res.logs);
      return;
    }

    const actorRole = getParticipantRole(currentUserUid, match);
    if (!actorRole) throw new Error('Only match participants can confirm physical handover.');

    const check = validateHandoverConfirmation({
      actorRole,
      confirmationRole: params.confirmationRole,
      currentRecoveryStatus: match.recoveryStatus,
      finderHandoverConfirmed: Boolean(match.finderHandoverConfirmed),
      ownerReceiptConfirmed: Boolean(match.ownerReceiptConfirmed),
    });
    if (!check.allowed) {
      throw new Error(check.reason || 'Handover confirmation is not permitted.');
    }

    const completed = check.nextFinderConfirmed && check.nextOwnerConfirmed;
    const systemMessageText = completed
      ? 'Both Verified Finder and Lost Item Owner confirmed physical handover. Item is now marked Successfully Recovered.'
      : params.confirmationRole === 'finder'
      ? 'Verified Finder confirmed physical handover. Waiting for Lost Item Owner to confirm receipt.'
      : 'Lost Item Owner confirmed receiving the item. Waiting for Verified Finder to confirm handover.';

    const notifs: NotificationItem[] = completed
      ? [
          {
            id: buildDeterministicNotificationId({
              type: 'recovery_completed',
              matchId: match.id,
              recipientUid: match.lostOwnerUid,
            }),
            recipientUid: match.lostOwnerUid,
            senderUid: currentUserUid,
            type: 'recovery_completed',
            title: `Successfully Recovered · ${itemTitle}`,
            message: 'Both parties confirmed physical handover. Recovery is complete.',
            relatedMatchId: match.id,
            read: false,
            createdAt: nowIso,
          },
          {
            id: buildDeterministicNotificationId({
              type: 'recovery_completed',
              matchId: match.id,
              recipientUid: match.foundOwnerUid,
            }),
            recipientUid: match.foundOwnerUid,
            senderUid: currentUserUid,
            type: 'recovery_completed',
            title: `Successfully Recovered · ${itemTitle}`,
            message: 'Both parties confirmed physical handover. Thank you for returning the item.',
            relatedMatchId: match.id,
            read: false,
            createdAt: nowIso,
          },
        ]
      : [
          {
            id: buildDeterministicNotificationId({
              type: 'handover_confirmed',
              matchId: match.id,
              recipientUid:
                params.confirmationRole === 'finder' ? match.lostOwnerUid : match.foundOwnerUid,
              eventKey: params.confirmationRole,
            }),
            recipientUid:
              params.confirmationRole === 'finder' ? match.lostOwnerUid : match.foundOwnerUid,
            senderUid: currentUserUid,
            type: 'handover_confirmed',
            title: `Handover confirmation needed · ${itemTitle}`,
            message: systemMessageText,
            relatedMatchId: match.id,
            read: false,
            createdAt: nowIso,
          },
        ];

    const log = createSanitizedAgentLog({
      id: createClientId('log'),
      ownerUid: currentUserUid,
      agent: 'RECOVERY_AGENT',
      action: completed ? 'dual_handover_completed' : 'single_party_handover_confirmed',
      status: 'completed',
      summary: `${params.confirmationRole} handover confirmed -> "${check.nextRecoveryStatus}" (dual confirmed: ${completed}).`,
      relatedId: match.id,
      durationMs: 22,
    });

    setPreviewState((prev) => {
      const convExists = prev.conversations.some((c) => c.matchId === match.id);
      const sysMsg: ChatMessage = {
        id: createClientId('msg'),
        conversationId: match.id,
        matchId: match.id,
        senderUid: currentUserUid,
        senderRole: params.confirmationRole,
        kind: 'system',
        text: systemMessageText,
        deliveryStatus: 'delivered',
        readBy: [currentUserUid],
        createdAt: nowIso,
      };

      return {
        ...prev,
        matches: prev.matches.map((m) =>
          m.id === match.id
            ? {
                ...m,
                finderHandoverConfirmed: check.nextFinderConfirmed,
                finderHandoverConfirmedAt:
                  params.confirmationRole === 'finder' ? nowIso : m.finderHandoverConfirmedAt,
                ownerReceiptConfirmed: check.nextOwnerConfirmed,
                ownerReceiptConfirmedAt:
                  params.confirmationRole === 'owner' ? nowIso : m.ownerReceiptConfirmedAt,
                recoveryStatus: check.nextRecoveryStatus,
                matchStatus: completed ? 'Closed' : m.matchStatus ?? 'Confirmed Match',
                conversationStatus: completed ? 'Completed' : m.conversationStatus,
                recoveryLifecycleStatus: completed ? 'Successfully Recovered' : 'Handover Arranged',
                updatedAt: nowIso,
              }
            : m,
        ),
        reports: completed
          ? prev.reports.map((r) =>
              r.id === match.lostReportId || r.id === match.foundReportId
                ? { ...r, status: 'recovered', updatedAt: nowIso }
                : r,
            )
          : prev.reports,
        conversations: convExists
          ? prev.conversations.map((c) =>
              c.matchId === match.id
                ? {
                    ...c,
                    status: completed ? 'closed' : c.status,
                    conversationStatus: completed ? 'Completed' : c.conversationStatus,
                    lastMessagePreview: systemMessageText.slice(0, 180),
                    lastMessageAt: nowIso,
                    updatedAt: nowIso,
                  }
                : c,
            )
          : prev.conversations,
        messagesByConversation: convExists
          ? {
              ...prev.messagesByConversation,
              [match.id]: [...(prev.messagesByConversation[match.id] || []), sysMsg],
            }
          : prev.messagesByConversation,
        notifications: mergeDeduplicatedNotifications(notifs, prev.notifications),
        agentLogs: [log, ...prev.agentLogs],
      };
    });
  };

  const handleRejectMatch = async (matchId: string) => {
    const match = matches.find((m) => m.id === matchId);
    if (!match) throw new Error('Match not found.');
    const nowIso = new Date().toISOString();

    if (user) {
      const result = await requestRecoveryTransition({
        matchId: match.id,
        participants: match.participants,
        currentStatus: match.recoveryStatus,
        nextStatus: 'Match Rejected',
        verificationStatus: match.verificationStatus,
        humanConfirmedBy: '',
        collectionNotes: 'Dismissed as not a match during review.',
        finderHandoverConfirmed: match.finderHandoverConfirmed,
        ownerReceiptConfirmed: match.ownerReceiptConfirmed,
        actorRole: getParticipantRole(user.uid, match) || undefined,
      });

      await updateMatchRecoveryState({
        matchId: match.id,
        recoveryStatus: result.recoveryStatus,
        humanConfirmedBy: result.humanConfirmedBy,
        collectionNotes: result.collectionNotes,
      });
      await persistNotifications(result.notifications);
      await persistAgentLogs(result.logs);
      return;
    }

    const check = validateRecoveryTransition({
      currentStatus: match.recoveryStatus,
      nextStatus: 'Match Rejected',
      verificationStatus: match.verificationStatus,
      humanConfirmedBy: '',
    });
    if (!check.allowed) {
      throw new Error(check.reason || 'Unable to dismiss match.');
    }

    setPreviewState((prev) => ({
      ...prev,
      matches: prev.matches.map((m) =>
        m.id === match.id
          ? { ...m, recoveryStatus: 'Match Rejected', updatedAt: nowIso }
          : m,
      ),
    }));
  };

  const handleMarkNotificationRead = (notificationId: string) => {
    if (user) {
      void markNotificationRead(notificationId);
      return;
    }
    setPreviewState((prev) => ({
      ...prev,
      notifications: prev.notifications.map((n) =>
        n.id === notificationId ? { ...n, read: true } : n,
      ),
    }));
  };

  const handleOpenNotification = (notification: NotificationItem) => {
    const matchId = notification.relatedMatchId;
    if (!matchId) return;
    setSelectedMatchId(matchId);

    if (notification.type === 'match_found') {
      setActiveView('matches');
      return;
    }
    if (
      notification.type === 'handover_confirmed' ||
      notification.type === 'recovery_completed' ||
      notification.type === 'recovery_updated'
    ) {
      setActiveView('recovery');
      return;
    }
    setSelectedConversationId(matchId);
    setActiveView('messages');
  };

  const handleOpenConversation = (matchId: string) => {
    setSelectedMatchId(matchId);
    setSelectedConversationId(matchId);
    setActiveView('messages');
  };

  if (activeView === 'landing') {
    return (
      <>
        {authNotice ? (
          <div
            role="alert"
            className="bg-[#191919] text-[#F7F6F2] text-xs px-6 py-2.5 flex items-center justify-between"
          >
            <span>{authNotice}</span>
            <button
              type="button"
              onClick={() => setAuthNotice('')}
              className="underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        ) : null}
        <LandingPage
          isSignedIn={isSignedIn}
          userName={user?.displayName}
          onSignIn={handleSignIn}
          onNavigate={(view) => setActiveView(view)}
          authBusy={authBusy}
        />
      </>
    );
  }

  const pendingMatchesCount = matches.filter(
    (m) =>
      !isRejectedOrCancelledStatus(m.recoveryStatus) &&
      !isRecoveredStatus(m.recoveryStatus) &&
      !isOwnershipConfirmedStatus(m.recoveryStatus),
  ).length;

  const incomingPendingRequestsCount = contactRequests.filter(
    (req) => req.status === 'Pending' && req.foundOwnerUid === currentUserUid,
  ).length;

  const unreadMessagesCount =
    incomingPendingRequestsCount +
    conversations.reduce((sum, conv) => {
      const role = getParticipantRole(currentUserUid, conv);
      if (role === 'owner') return sum + (conv.unreadCountByOwner || 0);
      if (role === 'finder') return sum + (conv.unreadCountByFinder || 0);
      return sum;
    }, 0);

  const pendingRecoveriesCount = matches.filter(
    (m) =>
      !isRecoveredStatus(m.recoveryStatus) &&
      !isRejectedOrCancelledStatus(m.recoveryStatus) &&
      isOwnershipConfirmedStatus(m.recoveryStatus),
  ).length;

  return (
    <WorkspaceShell
      activeView={activeView}
      onNavigate={(view) => setActiveView(view)}
      isSignedIn={isSignedIn}
      userName={user?.displayName}
      userEmail={user?.email}
      onSignIn={handleSignIn}
      onSignOut={handleSignOut}
      notifications={notifications}
      onMarkNotificationRead={handleMarkNotificationRead}
      onOpenNotification={handleOpenNotification}
      pendingMatchesCount={pendingMatchesCount}
      unreadMessagesCount={unreadMessagesCount}
      pendingRecoveriesCount={pendingRecoveriesCount}
      previewRole={previewRole}
      onSwitchPreviewRole={setPreviewRole}
    >
      {authNotice ? (
        <div role="alert" className="mb-6 border border-[#C66A42] bg-white p-4 text-xs text-[#191919]">
          {authNotice}
        </div>
      ) : null}

      {activeView === 'dashboard' ? (
        <DashboardView
          currentUserUid={currentUserUid}
          loading={workspaceLoading}
          reports={reports}
          matches={matches}
          contactRequests={contactRequests}
          conversations={conversations}
          notifications={notifications}
          onNavigate={setActiveView}
          onOpenConversation={handleOpenConversation}
          onSelectMatchForRecovery={(matchId) => {
            setSelectedMatchId(matchId);
            setActiveView('recovery');
          }}
        />
      ) : null}

      {activeView === 'report-lost' ? (
        <LostReportView
          key="lost"
          isSignedIn={isSignedIn}
          onSubmitReport={handleSubmitReport}
          onViewMatches={() => setActiveView('matches')}
          onViewDashboard={() => setActiveView('dashboard')}
        />
      ) : null}

      {activeView === 'report-found' ? (
        <FoundReportView
          key="found"
          isSignedIn={isSignedIn}
          onSubmitReport={handleSubmitReport}
          onViewMatches={() => setActiveView('matches')}
          onViewDashboard={() => setActiveView('dashboard')}
        />
      ) : null}

      {activeView === 'matches' ? (
        <MatchesView
          currentUserUid={currentUserUid}
          reports={reports}
          matches={matches}
          contactRequests={contactRequests}
          conversations={conversations}
          loading={workspaceLoading}
          onContactFinder={handleContactFinder}
          onRespondContactRequest={handleRespondContactRequest}
          onOpenConversation={handleOpenConversation}
          onOpenRecovery={(matchId) => {
            setSelectedMatchId(matchId);
            setActiveView('recovery');
          }}
          onRejectMatch={handleRejectMatch}
          onNavigateToReport={(type) =>
            setActiveView(type === 'lost' ? 'report-lost' : 'report-found')
          }
        />
      ) : null}

      {activeView === 'messages' ? (
        <MessagesView
          currentUserUid={currentUserUid}
          contactRequests={contactRequests}
          conversations={conversations}
          matches={matches}
          selectedConversationId={selectedConversationId}
          messages={activeMessages}
          meetings={activeMeetings}
          loading={workspaceLoading}
          threadLoading={isSignedIn && threadLoading}
          onSelectConversation={setSelectedConversationId}
          onSendMessage={handleSendChatMessage}
          onMarkConversationRead={handleMarkConversationRead}
          onFinderVerificationAction={handleFinderVerificationAction}
          onRequestChatAssist={handleChatVerificationAssist}
          onMeetingAction={handleMeetingAction}
          onShareOptionalContact={handleShareOptionalContact}
          onRespondContactRequest={handleRespondContactRequest}
          onBlockConversation={handleBlockConversation}
          onSubmitSafetyReport={handleSubmitSafetyReport}
          onCancelConversation={handleCancelConversation}
          onOpenRecovery={(matchId) => {
            setSelectedMatchId(matchId);
            setActiveView('recovery');
          }}
          onNavigateToMatches={() => setActiveView('matches')}
        />
      ) : null}

      {activeView === 'recovery' ? (
        <RecoveryView
          currentUserUid={currentUserUid}
          reports={reports}
          matches={matches}
          verifications={verifications}
          selectedMatchId={selectedMatchId}
          loading={workspaceLoading}
          onConfirmDualHandover={handleDualHandoverConfirmation}
          onOpenConversation={handleOpenConversation}
        />
      ) : null}
    </WorkspaceShell>
  );
}
