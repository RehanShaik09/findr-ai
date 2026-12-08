import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  AgentLog,
  ChatMessage,
  ContactRequestRecord,
  ContactRequestResponseAction,
  ContactRequestStatus,
  ConversationLifecycleStatus,
  ConversationRecord,
  FinderVerificationAction,
  ItemReport,
  MatchLifecycleStatus,
  MatchRecord,
  MeetingProposal,
  MessageKind,
  NotificationItem,
  ParticipantRole,
  RecoveryLifecycleStatus,
  RecoveryStatus,
  SafetyReportRecord,
  VerificationRecord,
  VerificationStatus,
  VisualFeatures,
} from '../shared/types';
import {
  coarsenCoordinatesForPrivacy,
  getGeohashQueryBounds,
  isValidCoordinates,
  SEARCH_RADII_METERS,
} from '../shared/geo';

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export async function ensureUserProfile(user: {
  uid: string;
  displayName: string | null;
  photoURL: string | null;
}) {
  const path = `users/${user.uid}`;
  try {
    const userRef = doc(db, 'users', user.uid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        displayName: (user.displayName || 'FINDR Member').slice(0, 120),
        photoURL: (user.photoURL || '').slice(0, 500),
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveReportAtomic(params: {
  report: Omit<ItemReport, 'createdAt' | 'updatedAt'>;
  privateCharacteristics: string;
  exactCoordinates?: { latitude: number; longitude: number } | null;
}): Promise<void> {
  const reportPath = `reports/${params.report.id}`;
  const trimmedSecret = params.privateCharacteristics.trim();
  const hasSecret = trimmedSecret.length >= 5;
  const images =
    Array.isArray(params.report.images) && params.report.images.length > 0
      ? params.report.images.slice(0, 4).map((img) => ({
          secure_url: img.secure_url,
          public_id: img.public_id,
          format: img.format,
          width: Math.round(img.width),
          height: Math.round(img.height),
        }))
      : undefined;

  // Always coarsen coordinates before writing to the public-safe reports collection
  const rawLat = params.exactCoordinates?.latitude ?? params.report.latitude;
  const rawLng = params.exactCoordinates?.longitude ?? params.report.longitude;
  const coarsened = isValidCoordinates(rawLat, rawLng)
    ? coarsenCoordinatesForPrivacy(rawLat!, rawLng!)
    : null;

  try {
    const batch = writeBatch(db);
    const reportRef = doc(db, 'reports', params.report.id);

    const reportPayload: Record<string, unknown> = {
      id: params.report.id,
      type: params.report.type,
      reporterUid: params.report.reporterUid,
      reporterName: params.report.reporterName,
      itemName: params.report.itemName,
      description: params.report.description,
      category: params.report.category,
      location: params.report.location,
      locationName: (params.report.locationName || params.report.location).slice(0, 200),
      locationType: params.report.locationType ?? 'venue',
      occurredAt: params.report.occurredAt,
      reportedAt: params.report.reportedAt || new Date().toISOString(),
      imageUrl: images?.[0]?.secure_url || params.report.imageUrl,
      hasPrivateCharacteristics: hasSecret,
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (coarsened) {
      reportPayload.latitude = coarsened.latitude;
      reportPayload.longitude = coarsened.longitude;
      reportPayload.geohash = coarsened.geohash;
    } else if (params.report.geohash) {
      reportPayload.geohash = params.report.geohash;
    }
    if (images) {
      reportPayload.images = images;
    }
    if (params.report.visualFeatures) {
      reportPayload.visualFeatures = params.report.visualFeatures;
    }

    batch.set(reportRef, reportPayload);
    if (hasSecret) {
      const secretRef = doc(db, 'reports', params.report.id, 'private', 'secret');
      const secretPayload: Record<string, unknown> = {
        reportId: params.report.id,
        reporterUid: params.report.reporterUid,
        privateCharacteristics: trimmedSecret,
        createdAt: serverTimestamp(),
      };
      if (isValidCoordinates(rawLat, rawLng)) {
        secretPayload.exactLatitude = rawLat;
        secretPayload.exactLongitude = rawLng;
      }
      batch.set(secretRef, secretPayload);
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, reportPath);
  }
}

export async function updateReportVisualFeatures(
  reportId: string,
  visualFeatures: VisualFeatures,
  status?: 'open' | 'matched',
): Promise<void> {
  const path = `reports/${reportId}`;
  try {
    const payload: Record<string, unknown> = {
      visualFeatures,
      updatedAt: serverTimestamp(),
    };
    if (status) payload.status = status;
    await updateDoc(doc(db, 'reports', reportId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function readOwnerPrivateSecret(reportId: string): Promise<string | null> {
  const path = `reports/${reportId}/private/secret`;
  try {
    const snap = await getDoc(doc(db, 'reports', reportId, 'private', 'secret'));
    if (!snap.exists()) return null;
    const data = snap.data() as { privateCharacteristics?: string };
    return typeof data.privateCharacteristics === 'string' ? data.privateCharacteristics : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fetchOpenOppositeReports(targetType: 'lost' | 'found'): Promise<ItemReport[]> {
  const path = 'reports';
  try {
    const q = query(
      collection(db, 'reports'),
      where('status', '==', 'open'),
      where('type', '==', targetType),
      limit(25),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        ...(data as ItemReport),
        id: d.id,
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

/**
 * Performs geohash-bounded Firestore range queries across the single global `reports`
 * collection for the configured search radius, then merges fallback open opposite reports
 * without coordinates so legacy/unpinned reports remain discoverable.
 */
export async function fetchNearbyOpenOppositeReports(params: {
  targetType: 'lost' | 'found';
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
  maxResults?: number;
}): Promise<ItemReport[]> {
  const maxResults = Math.min(25, Math.max(1, params.maxResults ?? 25));
  if (
    typeof params.latitude !== 'number' ||
    typeof params.longitude !== 'number' ||
    !isValidCoordinates(params.latitude, params.longitude)
  ) {
    return fetchOpenOppositeReports(params.targetType);
  }

  const radiusMeters = params.radiusMeters ?? SEARCH_RADII_METERS.city;
  const bounds = getGeohashQueryBounds(params.latitude, params.longitude, radiusMeters);
  const byId = new Map<string, ItemReport>();

  try {
    const snapshots = await Promise.all(
      bounds.map(([start, end]) =>
        getDocs(
          query(
            collection(db, 'reports'),
            where('status', '==', 'open'),
            where('type', '==', params.targetType),
            where('geohash', '>=', start),
            where('geohash', '<=', end),
            orderBy('geohash'),
            limit(12),
          ),
        ),
      ),
    );

    for (const snap of snapshots) {
      for (const d of snap.docs) {
        if (byId.has(d.id)) continue;
        const data = d.data();
        byId.set(d.id, {
          ...(data as ItemReport),
          id: d.id,
          createdAt: toIsoString(data.createdAt),
          updatedAt: toIsoString(data.updatedAt),
        });
      }
    }
  } catch (err) {
    // Gracefully fall back if composite index (status + type + geohash) is still building
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (!msg.includes('index') && !msg.includes('failed-precondition')) {
      handleFirestoreError(err, OperationType.LIST, 'reports');
    }
  }

  if (byId.size < maxResults) {
    const generalReports = await fetchOpenOppositeReports(params.targetType);
    for (const rep of generalReports) {
      if (byId.size >= maxResults) break;
      if (!byId.has(rep.id)) {
        byId.set(rep.id, rep);
      }
    }
  }

  return Array.from(byId.values()).slice(0, maxResults);
}

export async function saveMatchRecord(
  match: Omit<MatchRecord, 'createdAt' | 'updatedAt'>,
): Promise<void> {
  const path = `matches/${match.id}`;
  try {
    const matchRef = doc(db, 'matches', match.id);
    const existingSnap = await getDoc(matchRef);
    if (existingSnap.exists()) {
      // Prevent duplicate match overwriting existing progress
      return;
    }
    const payload: Record<string, unknown> = {
      ...match,
      matchStatus: match.matchStatus ?? 'Potential Match',
      contactRequestStatus: match.contactRequestStatus ?? 'Not Requested',
      conversationStatus: match.conversationStatus ?? 'Not Started',
      recoveryLifecycleStatus: match.recoveryLifecycleStatus ?? 'Pending Verification',
      finderHandoverConfirmed: false,
      ownerReceiptConfirmed: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.distanceMeters === undefined) delete payload.distanceMeters;
    if (payload.searchRadiusMeters === undefined) delete payload.searchRadiusMeters;
    await setDoc(matchRef, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateMatchVerificationState(params: {
  matchId: string;
  verificationStatus: VerificationStatus;
  recoveryStatus: RecoveryStatus;
}): Promise<void> {
  const path = `matches/${params.matchId}`;
  try {
    await updateDoc(doc(db, 'matches', params.matchId), {
      verificationStatus: params.verificationStatus,
      recoveryStatus: params.recoveryStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateMatchRecoveryState(params: {
  matchId: string;
  recoveryStatus: RecoveryStatus;
  humanConfirmedBy: string;
  collectionNotes: string;
}): Promise<void> {
  const path = `matches/${params.matchId}`;
  try {
    await updateDoc(doc(db, 'matches', params.matchId), {
      recoveryStatus: params.recoveryStatus,
      humanConfirmedBy: params.humanConfirmedBy,
      collectionNotes: params.collectionNotes,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// --- Separated Contact Requests, Conversations, Safety & Dual-Confirmation Writes ---

/**
 * Creates an independent ContactRequest document (`contactRequests/{matchId}`) WITHOUT creating
 * a Conversation document yet. Conversation creation occurs strictly when the Finder accepts.
 */
export async function createContactRequestDoc(params: {
  match: MatchRecord;
  itemTitle: string;
  initialMessage: string;
  requestedByUid: string;
  matchStatus: MatchLifecycleStatus;
  recoveryStatus: RecoveryStatus;
}): Promise<void> {
  const reqId = params.match.id;
  const reqRef = doc(db, 'contactRequests', reqId);
  const existingSnap = await getDoc(reqRef);
  if (existingSnap.exists()) {
    throw new Error('A contact request already exists for this match.');
  }

  try {
    const batch = writeBatch(db);
    batch.set(reqRef, {
      id: reqId,
      matchId: params.match.id,
      lostReportId: params.match.lostReportId,
      foundReportId: params.match.foundReportId,
      lostOwnerUid: params.match.lostOwnerUid,
      foundOwnerUid: params.match.foundOwnerUid,
      participants: params.match.participants,
      itemTitle: params.itemTitle.slice(0, 120),
      status: 'Pending',
      initialMessage: params.initialMessage.slice(0, 1000),
      requestedByUid: params.requestedByUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'matches', params.match.id), {
      contactRequestId: reqId,
      contactRequestStatus: 'Pending',
      conversationStatus: 'Not Started',
      matchStatus: params.matchStatus,
      recoveryStatus: params.recoveryStatus,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `contactRequests/${reqId}`);
  }
}

/**
 * Responds to a Pending ContactRequest (`accept` | `decline` by Finder, or `cancel` by Owner).
 * ONLY `accept` atomically creates the private `conversations/{matchId}` document in `Active` state.
 */
export async function persistContactRequestResponse(params: {
  match: MatchRecord;
  contactRequest?: ContactRequestRecord | null;
  itemTitle: string;
  action: ContactRequestResponseAction;
  actorUid: string;
  matchStatus: MatchLifecycleStatus;
  contactRequestStatus: ContactRequestStatus;
  conversationStatus: ConversationLifecycleStatus;
  recoveryStatus: RecoveryStatus;
  systemMessage: {
    id: string;
    senderUid: string;
    text: string;
  };
}): Promise<void> {
  const matchId = params.match.id;
  const path = `contactRequests/${matchId}`;
  try {
    const batch = writeBatch(db);
    const reqRef = doc(db, 'contactRequests', matchId);
    const reqSnap = await getDoc(reqRef);
    const convRef = doc(db, 'conversations', matchId);
    const convSnap = await getDoc(convRef);

    if (params.action === 'accept') {
      if (reqSnap.exists()) {
        batch.update(reqRef, {
          status: 'Accepted',
          respondedByUid: params.actorUid,
          conversationId: matchId,
          respondedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (!convSnap.exists()) {
        const openingPreview = (
          params.contactRequest?.initialMessage || params.systemMessage.text
        ).slice(0, 180);
        batch.set(convRef, {
          id: matchId,
          matchId,
          contactRequestId: matchId,
          lostReportId: params.match.lostReportId,
          foundReportId: params.match.foundReportId,
          lostOwnerUid: params.match.lostOwnerUid,
          foundOwnerUid: params.match.foundOwnerUid,
          participants: params.match.participants,
          itemTitle: params.itemTitle.slice(0, 120),
          status: 'active',
          conversationStatus: 'Active',
          lastMessagePreview: openingPreview,
          lastMessageAt: serverTimestamp(),
          lastMessageSenderUid: params.actorUid,
          unreadCountByOwner: 1,
          unreadCountByFinder: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        // Legacy fallback: upgrade an existing pending conversation to Active
        batch.update(convRef, {
          status: 'active',
          conversationStatus: 'Active',
          lastMessagePreview: params.systemMessage.text.slice(0, 180),
          lastMessageAt: serverTimestamp(),
          lastMessageSenderUid: params.systemMessage.senderUid,
          unreadCountByOwner: increment(1),
          unreadCountByFinder: 0,
          updatedAt: serverTimestamp(),
        });
      }

      const msgRef = doc(db, 'conversations', matchId, 'messages', params.systemMessage.id);
      batch.set(msgRef, {
        id: params.systemMessage.id,
        conversationId: matchId,
        matchId,
        senderUid: params.systemMessage.senderUid,
        senderRole: 'finder',
        kind: 'system',
        text: params.systemMessage.text,
        deliveryStatus: 'delivered',
        readBy: [params.systemMessage.senderUid],
        createdAt: serverTimestamp(),
      });

      batch.update(doc(db, 'matches', matchId), {
        contactRequestStatus: 'Accepted',
        conversationStatus: 'Active',
        conversationId: matchId,
        matchStatus: params.matchStatus,
        recoveryStatus: params.recoveryStatus,
        updatedAt: serverTimestamp(),
      });
    } else if (params.action === 'decline') {
      if (reqSnap.exists()) {
        batch.update(reqRef, {
          status: 'Declined',
          respondedByUid: params.actorUid,
          respondedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      if (convSnap.exists()) {
        batch.update(convRef, {
          status: 'closed',
          conversationStatus: 'Archived',
          lastMessagePreview: params.systemMessage.text.slice(0, 180),
          lastMessageAt: serverTimestamp(),
          lastMessageSenderUid: params.systemMessage.senderUid,
          unreadCountByOwner: increment(1),
          unreadCountByFinder: 0,
          updatedAt: serverTimestamp(),
        });
      }
      batch.update(doc(db, 'matches', matchId), {
        contactRequestStatus: 'Declined',
        conversationStatus: 'Not Started',
        matchStatus: params.matchStatus,
        recoveryStatus: params.recoveryStatus,
        updatedAt: serverTimestamp(),
      });
    } else {
      // cancel (Lost Item Owner cancels Pending request)
      if (reqSnap.exists()) {
        batch.update(reqRef, {
          status: 'Cancelled',
          respondedByUid: params.actorUid,
          respondedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      batch.update(doc(db, 'matches', matchId), {
        contactRequestStatus: 'Cancelled',
        conversationStatus: 'Not Started',
        matchStatus: params.matchStatus,
        recoveryStatus: params.recoveryStatus,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function blockConversationParticipantDoc(params: {
  conversationId: string;
  matchId: string;
  blockedByUid: string;
  blockedAt: string;
  actorRole: ParticipantRole;
  systemMessage: {
    id: string;
    senderUid: string;
    text: string;
  };
}): Promise<void> {
  const path = `conversations/${params.conversationId}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'conversations', params.conversationId), {
      status: 'closed',
      conversationStatus: 'Archived',
      blockedByUid: params.blockedByUid,
      blockedAt: params.blockedAt,
      lastMessagePreview: params.systemMessage.text.slice(0, 180),
      lastMessageAt: serverTimestamp(),
      lastMessageSenderUid: params.blockedByUid,
      updatedAt: serverTimestamp(),
    });

    const msgRef = doc(db, 'conversations', params.conversationId, 'messages', params.systemMessage.id);
    batch.set(msgRef, {
      id: params.systemMessage.id,
      conversationId: params.conversationId,
      matchId: params.matchId,
      senderUid: params.systemMessage.senderUid,
      senderRole: params.actorRole,
      kind: 'system',
      text: params.systemMessage.text,
      deliveryStatus: 'delivered',
      readBy: [params.systemMessage.senderUid],
      createdAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveSafetyReportDoc(report: SafetyReportRecord): Promise<void> {
  const path = `safetyReports/${report.id}`;
  try {
    await setDoc(doc(db, 'safetyReports', report.id), {
      id: report.id,
      conversationId: report.conversationId,
      matchId: report.matchId,
      reporterUid: report.reporterUid,
      reportedUid: report.reportedUid,
      reporterRole: report.reporterRole,
      reason: report.reason,
      details: report.details,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function appendConversationMessage(params: {
  conversationId: string;
  matchId: string;
  message: {
    id: string;
    senderUid: string;
    senderRole: ParticipantRole;
    kind: MessageKind;
    text: string;
  };
  nextMatchStatus?: MatchLifecycleStatus;
  nextConversationStatus?: ConversationLifecycleStatus;
  nextRecoveryStatus?: RecoveryStatus;
}): Promise<void> {
  const path = `conversations/${params.conversationId}/messages/${params.message.id}`;
  try {
    const batch = writeBatch(db);
    const msgRef = doc(db, 'conversations', params.conversationId, 'messages', params.message.id);
    batch.set(msgRef, {
      id: params.message.id,
      conversationId: params.conversationId,
      matchId: params.matchId,
      senderUid: params.message.senderUid,
      senderRole: params.message.senderRole,
      kind: params.message.kind,
      text: params.message.text,
      deliveryStatus: 'delivered',
      readBy: [params.message.senderUid],
      createdAt: serverTimestamp(),
    });

    const convRef = doc(db, 'conversations', params.conversationId);
    const convUpdate: Record<string, unknown> = {
      lastMessagePreview: params.message.text.slice(0, 180),
      lastMessageAt: serverTimestamp(),
      lastMessageSenderUid: params.message.senderUid,
      unreadCountByOwner: params.message.senderRole === 'finder' ? increment(1) : 0,
      unreadCountByFinder: params.message.senderRole === 'owner' ? increment(1) : 0,
      updatedAt: serverTimestamp(),
    };
    if (params.nextConversationStatus) {
      convUpdate.conversationStatus = params.nextConversationStatus;
      if (params.nextConversationStatus === 'Active') {
        convUpdate.status = 'active';
      }
    }
    batch.update(convRef, convUpdate);

    if (params.nextRecoveryStatus) {
      const matchUpdate: Record<string, unknown> = {
        recoveryStatus: params.nextRecoveryStatus,
        updatedAt: serverTimestamp(),
      };
      if (params.nextMatchStatus) {
        matchUpdate.matchStatus = params.nextMatchStatus;
      }
      batch.update(doc(db, 'matches', params.matchId), matchUpdate);
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function markConversationRead(params: {
  conversationId: string;
  viewerRole: ParticipantRole;
  viewerUid: string;
  unreadMessageIds: string[];
}): Promise<void> {
  const path = `conversations/${params.conversationId}`;
  try {
    const batch = writeBatch(db);
    const convRef = doc(db, 'conversations', params.conversationId);
    batch.update(convRef, {
      ...(params.viewerRole === 'owner'
        ? { unreadCountByOwner: 0 }
        : { unreadCountByFinder: 0 }),
      updatedAt: serverTimestamp(),
    });

    for (const msgId of params.unreadMessageIds.slice(0, 20)) {
      const msgRef = doc(db, 'conversations', params.conversationId, 'messages', msgId);
      batch.update(msgRef, {
        deliveryStatus: 'read',
        readBy: [params.viewerUid],
      });
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function persistFinderVerificationDecision(params: {
  match: MatchRecord;
  action: FinderVerificationAction;
  matchStatus?: MatchLifecycleStatus;
  recoveryLifecycleStatus?: RecoveryLifecycleStatus;
  recoveryStatus: RecoveryStatus;
  verificationStatus: VerificationStatus;
  escalatedForHumanReview: boolean;
  systemMessage: {
    id: string;
    senderUid: string;
    text: string;
  };
}): Promise<void> {
  const matchId = params.match.id;
  const path = `matches/${matchId}`;
  try {
    const batch = writeBatch(db);
    const matchUpdate: Record<string, unknown> = {
      verificationStatus: params.verificationStatus,
      recoveryStatus: params.recoveryStatus,
      finderVerificationAction: params.action,
      escalatedForHumanReview: params.escalatedForHumanReview,
      updatedAt: serverTimestamp(),
    };
    if (params.matchStatus) matchUpdate.matchStatus = params.matchStatus;
    if (params.recoveryLifecycleStatus) {
      matchUpdate.recoveryLifecycleStatus = params.recoveryLifecycleStatus;
    }
    batch.update(doc(db, 'matches', matchId), matchUpdate);

    // Sync separated Recovery lifecycle record when ownership is verified
    if (params.action === 'ownership_confirmed') {
      const recoveryRef = doc(db, 'recoveries', matchId);
      const recoverySnap = await getDoc(recoveryRef);
      const nowIso = new Date().toISOString();
      if (!recoverySnap.exists()) {
        batch.set(recoveryRef, {
          id: matchId,
          matchId,
          lostReportId: params.match.lostReportId,
          foundReportId: params.match.foundReportId,
          lostOwnerUid: params.match.lostOwnerUid,
          foundOwnerUid: params.match.foundOwnerUid,
          participants: params.match.participants,
          status: 'Ownership Verified',
          ownershipVerifiedAt: nowIso,
          finderHandoverConfirmed: false,
          ownerReceiptConfirmed: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.update(recoveryRef, {
          status: 'Ownership Verified',
          ownershipVerifiedAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      }
    }

    const msgRef = doc(db, 'conversations', matchId, 'messages', params.systemMessage.id);
    batch.set(msgRef, {
      id: params.systemMessage.id,
      conversationId: matchId,
      matchId,
      senderUid: params.systemMessage.senderUid,
      senderRole: 'finder',
      kind: 'system',
      text: params.systemMessage.text,
      deliveryStatus: 'delivered',
      readBy: [params.systemMessage.senderUid],
      createdAt: serverTimestamp(),
    });

    if (params.action === 'ownership_not_verified' || params.escalatedForHumanReview) {
      batch.update(doc(db, 'conversations', matchId), {
        status: params.action === 'ownership_not_verified' ? 'closed' : 'escalated',
        conversationStatus: params.action === 'ownership_not_verified' ? 'Archived' : 'Active',
        escalatedForHumanReview: params.escalatedForHumanReview,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function persistMeetingProposalUpdate(params: {
  proposal: MeetingProposal;
  isNew: boolean;
  recoveryStatus: RecoveryStatus;
  recoveryLifecycleStatus?: RecoveryLifecycleStatus;
  conversationStatus?: ConversationLifecycleStatus;
  systemMessage: {
    id: string;
    senderUid: string;
    senderRole: ParticipantRole;
    text: string;
  };
}): Promise<void> {
  const path = `conversations/${params.proposal.conversationId}/meetings/${params.proposal.id}`;
  try {
    const batch = writeBatch(db);
    const mtgRef = doc(
      db,
      'conversations',
      params.proposal.conversationId,
      'meetings',
      params.proposal.id,
    );

    if (params.isNew) {
      batch.set(mtgRef, {
        ...params.proposal,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(mtgRef, {
        status: params.proposal.status,
        ownerAccepted: params.proposal.ownerAccepted,
        finderAccepted: params.proposal.finderAccepted,
        updatedAt: serverTimestamp(),
      });
    }

    const matchUpdate: Record<string, unknown> = {
      recoveryStatus: params.recoveryStatus,
      agreedMeetingLocation: params.proposal.location,
      agreedMeetingDateTime: `${params.proposal.scheduledDate} ${params.proposal.scheduledTime}`,
      updatedAt: serverTimestamp(),
    };
    if (params.recoveryLifecycleStatus) {
      matchUpdate.recoveryLifecycleStatus = params.recoveryLifecycleStatus;
    }
    batch.update(doc(db, 'matches', params.proposal.matchId), matchUpdate);

    if (params.conversationStatus) {
      batch.update(doc(db, 'conversations', params.proposal.conversationId), {
        status: 'active',
        conversationStatus: params.conversationStatus,
        escalatedForHumanReview: false,
        updatedAt: serverTimestamp(),
      });
    }

    if (
      params.recoveryStatus === 'Meeting Confirmed' ||
      params.recoveryStatus === 'Awaiting Handover'
    ) {
      const recoveryRef = doc(db, 'recoveries', params.proposal.matchId);
      const recoverySnap = await getDoc(recoveryRef);
      if (recoverySnap.exists()) {
        batch.update(recoveryRef, {
          status: 'Handover Arranged',
          meetingLocation: params.proposal.location,
          meetingDateTime: `${params.proposal.scheduledDate} ${params.proposal.scheduledTime}`,
          updatedAt: serverTimestamp(),
        });
      }
    }

    const msgRef = doc(
      db,
      'conversations',
      params.proposal.conversationId,
      'messages',
      params.systemMessage.id,
    );
    batch.set(msgRef, {
      id: params.systemMessage.id,
      conversationId: params.proposal.conversationId,
      matchId: params.proposal.matchId,
      senderUid: params.systemMessage.senderUid,
      senderRole: params.systemMessage.senderRole,
      kind: 'system',
      text: params.systemMessage.text,
      deliveryStatus: 'delivered',
      readBy: [params.systemMessage.senderUid],
      createdAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function shareOptionalContactInConversation(params: {
  conversationId: string;
  role: ParticipantRole;
  contactNote: string;
}): Promise<void> {
  const path = `conversations/${params.conversationId}`;
  try {
    await updateDoc(doc(db, 'conversations', params.conversationId), {
      ...(params.role === 'owner'
        ? { ownerSharedContact: params.contactNote.slice(0, 160) }
        : { finderSharedContact: params.contactNote.slice(0, 160) }),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function cancelConversationAndMatch(params: {
  matchId: string;
}): Promise<void> {
  const path = `matches/${params.matchId}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'matches', params.matchId), {
      recoveryStatus: 'Cancelled',
      matchStatus: 'Closed',
      updatedAt: serverTimestamp(),
    });
    const convSnap = await getDoc(doc(db, 'conversations', params.matchId));
    if (convSnap.exists()) {
      batch.update(doc(db, 'conversations', params.matchId), {
        status: 'cancelled',
        conversationStatus: 'Archived',
        escalatedForHumanReview: false,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function persistDualHandoverConfirmation(params: {
  matchId: string;
  confirmationRole: ParticipantRole;
  recoveryStatus: RecoveryStatus;
  recoveryLifecycleStatus?: RecoveryLifecycleStatus;
  confirmedAtIso: string;
  actorReportId?: string;
  systemMessage?: {
    id: string;
    senderUid: string;
    text: string;
  };
}): Promise<void> {
  const path = `matches/${params.matchId}`;
  try {
    const batch = writeBatch(db);
    const nextRecoveryLifecycle: RecoveryLifecycleStatus =
      params.recoveryLifecycleStatus ??
      (params.recoveryStatus === 'Successfully Recovered'
        ? 'Successfully Recovered'
        : 'Handover Arranged');

    if (params.confirmationRole === 'finder') {
      batch.update(doc(db, 'matches', params.matchId), {
        finderHandoverConfirmed: true,
        finderHandoverConfirmedAt: params.confirmedAtIso,
        recoveryStatus: params.recoveryStatus,
        recoveryLifecycleStatus: nextRecoveryLifecycle,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(doc(db, 'matches', params.matchId), {
        ownerReceiptConfirmed: true,
        ownerReceiptConfirmedAt: params.confirmedAtIso,
        recoveryStatus: params.recoveryStatus,
        recoveryLifecycleStatus: nextRecoveryLifecycle,
        updatedAt: serverTimestamp(),
      });
    }

    const recoveryRef = doc(db, 'recoveries', params.matchId);
    const recoverySnap = await getDoc(recoveryRef);
    if (recoverySnap.exists()) {
      if (params.confirmationRole === 'finder') {
        batch.update(recoveryRef, {
          finderHandoverConfirmed: true,
          finderHandoverConfirmedAt: params.confirmedAtIso,
          status: nextRecoveryLifecycle,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.update(recoveryRef, {
          ownerReceiptConfirmed: true,
          ownerReceiptConfirmedAt: params.confirmedAtIso,
          status: nextRecoveryLifecycle,
          updatedAt: serverTimestamp(),
        });
      }
    }

    if (params.recoveryStatus === 'Successfully Recovered' && params.actorReportId) {
      const reportRef = doc(db, 'reports', params.actorReportId);
      const reportSnap = await getDoc(reportRef);
      if (reportSnap.exists()) {
        const repData = reportSnap.data() as { status?: string };
        if (repData.status !== 'recovered' && repData.status !== 'closed') {
          batch.update(reportRef, {
            status: 'recovered',
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    if (params.systemMessage) {
      const convSnap = await getDoc(doc(db, 'conversations', params.matchId));
      if (convSnap.exists()) {
        const msgRef = doc(db, 'conversations', params.matchId, 'messages', params.systemMessage.id);
        batch.set(msgRef, {
          id: params.systemMessage.id,
          conversationId: params.matchId,
          matchId: params.matchId,
          senderUid: params.systemMessage.senderUid,
          senderRole: params.confirmationRole,
          kind: 'system',
          text: params.systemMessage.text,
          deliveryStatus: 'delivered',
          readBy: [params.systemMessage.senderUid],
          createdAt: serverTimestamp(),
        });
        if (params.recoveryStatus === 'Successfully Recovered') {
          batch.update(doc(db, 'conversations', params.matchId), {
            status: 'closed',
            conversationStatus: 'Completed',
            escalatedForHumanReview: false,
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveVerificationRecord(
  record: Omit<VerificationRecord, 'createdAt' | 'updatedAt'>,
): Promise<void> {
  const path = `verifications/${record.id}`;
  try {
    await setDoc(doc(db, 'verifications', record.id), {
      ...record,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateVerificationAnswers(params: {
  verificationId: string;
  submittedAnswers: string[];
  aiVerdict: 'pending' | 'verified' | 'rejected';
  aiRationale: string;
}): Promise<void> {
  const path = `verifications/${params.verificationId}`;
  try {
    await updateDoc(doc(db, 'verifications', params.verificationId), {
      submittedAnswers: params.submittedAnswers,
      aiVerdict: params.aiVerdict,
      aiRationale: params.aiRationale,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function confirmVerificationHuman(verificationId: string): Promise<void> {
  const path = `verifications/${verificationId}`;
  try {
    await updateDoc(doc(db, 'verifications', verificationId), {
      humanConfirmed: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * Persists notifications with duplicate prevention: skips any deterministic notification ID
 * that already exists in Firestore.
 */
export async function persistNotifications(notifications: NotificationItem[]): Promise<void> {
  if (notifications.length === 0) return;
  try {
    const unique = new Map<string, NotificationItem>();
    for (const notif of notifications.slice(0, 12)) {
      if (!unique.has(notif.id)) unique.set(notif.id, notif);
    }

    const batch = writeBatch(db);
    let count = 0;
    for (const notif of unique.values()) {
      const ref = doc(db, 'notifications', notif.id);
      if (notif.id.startsWith('ntf_')) {
        // Deterministic ID: only create if it doesn't already exist
        try {
          const existing = await getDoc(ref);
          if (existing.exists()) continue;
        } catch {
          // If recipient is counterpart, getDoc may be denied by recipient-scoped read rule;
          // safe to attempt create below (security rules reject overwrite anyway).
        }
      }
      batch.set(ref, {
        id: notif.id,
        recipientUid: notif.recipientUid,
        senderUid: notif.senderUid,
        type: notif.type,
        title: notif.title,
        message: notif.message,
        relatedMatchId: notif.relatedMatchId,
        read: false,
        createdAt: serverTimestamp(),
      });
      count += 1;
    }

    if (count > 0) {
      await batch.commit();
    }
  } catch (err) {
    // Non-fatal if deterministic duplicate already exists on counterpart's inbox
    const msg = err instanceof Error ? err.message : '';
    if (!msg.includes('ALREADY_EXISTS')) {
      handleFirestoreError(err, OperationType.CREATE, 'notifications');
    }
  }
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  const path = `notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'notifications', notificationId), { read: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function persistAgentLogs(logs: AgentLog[]): Promise<void> {
  if (logs.length === 0) return;
  try {
    const batch = writeBatch(db);
    for (const entry of logs.slice(0, 12)) {
      batch.set(doc(db, 'agentLogs', entry.id), {
        id: entry.id,
        ownerUid: entry.ownerUid,
        agent: entry.agent,
        action: entry.action,
        status: entry.status,
        summary: entry.summary,
        relatedId: entry.relatedId,
        durationMs: entry.durationMs,
        timestamp: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'agentLogs');
  }
}

/**
 * Subscribes to real-time messages and meeting proposals for a single active conversation.
 */
export function subscribeConversationThread(
  conversationId: string,
  callbacks: {
    onMessages: (messages: ChatMessage[]) => void;
    onMeetings: (meetings: MeetingProposal[]) => void;
  },
): Unsubscribe {
  const unsubMessages = onSnapshot(
    query(
      collection(db, 'conversations', conversationId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(100),
    ),
    (snap) => {
      const list = snap.docs.map((d) => {
        const data = d.data();
        return {
          ...(data as ChatMessage),
          id: d.id,
          createdAt: toIsoString(data.createdAt),
        };
      });
      callbacks.onMessages(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, `conversations/${conversationId}/messages`),
  );

  const unsubMeetings = onSnapshot(
    query(
      collection(db, 'conversations', conversationId, 'meetings'),
      orderBy('createdAt', 'desc'),
      limit(15),
    ),
    (snap) => {
      const list = snap.docs.map((d) => {
        const data = d.data();
        return {
          ...(data as MeetingProposal),
          id: d.id,
          createdAt: toIsoString(data.createdAt),
          updatedAt: toIsoString(data.updatedAt),
        };
      });
      callbacks.onMeetings(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, `conversations/${conversationId}/meetings`),
  );

  return () => {
    unsubMessages();
    unsubMeetings();
  };
}

export function subscribeWorkspaceData(
  uid: string,
  callbacks: {
    onReports: (reports: ItemReport[]) => void;
    onMatches: (matches: MatchRecord[]) => void;
    onContactRequests?: (contactRequests: ContactRequestRecord[]) => void;
    onConversations: (conversations: ConversationRecord[]) => void;
    onVerifications: (verifications: VerificationRecord[]) => void;
    onNotifications: (notifications: NotificationItem[]) => void;
    onAgentLogs: (logs: AgentLog[]) => void;
    onInitialSyncComplete?: () => void;
  },
): Unsubscribe {
  let myReports: ItemReport[] = [];
  let openReports: ItemReport[] = [];
  let readyEmitted = false;

  const markReady = () => {
    if (!readyEmitted) {
      readyEmitted = true;
      callbacks.onInitialSyncComplete?.();
    }
  };

  const emitMergedReports = () => {
    const byId = new Map<string, ItemReport>();
    for (const r of [...openReports, ...myReports]) {
      byId.set(r.id, r);
    }
    const merged = Array.from(byId.values()).sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
    callbacks.onReports(merged);
    markReady();
  };

  const unsubMyReports = onSnapshot(
    query(collection(db, 'reports'), where('reporterUid', '==', uid), limit(50)),
    (snap) => {
      myReports = snap.docs.map((d) => {
        const data = d.data();
        return {
          ...(data as ItemReport),
          id: d.id,
          createdAt: toIsoString(data.createdAt),
          updatedAt: toIsoString(data.updatedAt),
        };
      });
      emitMergedReports();
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'reports'),
  );

  const unsubOpenReports = onSnapshot(
    query(collection(db, 'reports'), where('status', '==', 'open'), limit(50)),
    (snap) => {
      openReports = snap.docs.map((d) => {
        const data = d.data();
        return {
          ...(data as ItemReport),
          id: d.id,
          createdAt: toIsoString(data.createdAt),
          updatedAt: toIsoString(data.updatedAt),
        };
      });
      emitMergedReports();
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'reports'),
  );

  const unsubMatches = onSnapshot(
    query(collection(db, 'matches'), where('participants', 'array-contains', uid), limit(50)),
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            ...(data as MatchRecord),
            id: d.id,
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
          };
        })
        .sort((a, b) => b.overallScore - a.overallScore);
      callbacks.onMatches(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'matches'),
  );

  const unsubContactRequests = onSnapshot(
    query(collection(db, 'contactRequests'), where('participants', 'array-contains', uid), limit(50)),
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            ...(data as ContactRequestRecord),
            id: d.id,
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
            respondedAt: data.respondedAt ? toIsoString(data.respondedAt) : undefined,
          };
        })
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      callbacks.onContactRequests?.(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'contactRequests'),
  );

  const unsubConversations = onSnapshot(
    query(collection(db, 'conversations'), where('participants', 'array-contains', uid), limit(40)),
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            ...(data as ConversationRecord),
            id: d.id,
            lastMessageAt: toIsoString(data.lastMessageAt),
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
          };
        })
        .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt));
      callbacks.onConversations(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'conversations'),
  );

  const unsubVerifications = onSnapshot(
    query(collection(db, 'verifications'), where('participants', 'array-contains', uid), limit(50)),
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            ...(data as VerificationRecord),
            id: d.id,
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
          };
        })
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      callbacks.onVerifications(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'verifications'),
  );

  const unsubNotifications = onSnapshot(
    query(collection(db, 'notifications'), where('recipientUid', '==', uid), limit(40)),
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            ...(data as NotificationItem),
            id: d.id,
            createdAt: toIsoString(data.createdAt),
          };
        })
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      callbacks.onNotifications(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'notifications'),
  );

  const unsubLogs = onSnapshot(
    query(collection(db, 'agentLogs'), where('ownerUid', '==', uid), limit(60)),
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            ...(data as AgentLog),
            id: d.id,
            timestamp: toIsoString(data.timestamp),
          };
        })
        .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
      callbacks.onAgentLogs(list);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, 'agentLogs'),
  );

  return () => {
    unsubMyReports();
    unsubOpenReports();
    unsubMatches();
    unsubContactRequests();
    unsubConversations();
    unsubVerifications();
    unsubNotifications();
    unsubLogs();
  };
}
