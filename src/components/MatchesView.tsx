import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CameraOff,
  Clock,
  Lock,
  MapPin,
  MessageSquare,
  X,
} from 'lucide-react';
import {
  getFriendlyConfidenceInfo,
  getParticipantRole,
  isOwnershipConfirmedStatus,
  isRejectedOrCancelledStatus,
  resolveContactRequestStatus,
} from '../shared/engine';
import type {
  ContactRequestRecord,
  ContactRequestResponseAction,
  ConversationRecord,
  ItemReport,
  MatchRecord,
} from '../shared/types';
import { CardListSkeleton } from './Skeletons';

interface MatchesViewProps {
  currentUserUid: string;
  reports: ItemReport[];
  matches: MatchRecord[];
  contactRequests?: ContactRequestRecord[];
  conversations: ConversationRecord[];
  loading?: boolean;
  onContactFinder: (matchId: string) => Promise<void>;
  onRespondContactRequest?: (
    matchId: string,
    action: ContactRequestResponseAction,
  ) => Promise<void>;
  onOpenConversation: (matchId: string) => void;
  onOpenRecovery: (matchId: string) => void;
  onRejectMatch?: (matchId: string) => Promise<void>;
  onNavigateToReport: (type: 'lost' | 'found') => void;
}

type MatchFilter = 'all' | 'potential' | 'confirmed' | 'closed';

function isClosedMatch(m: MatchRecord): boolean {
  return isRejectedOrCancelledStatus(m.recoveryStatus) || m.verificationStatus === 'rejected';
}

function isConfirmedMatch(m: MatchRecord): boolean {
  return (
    !isClosedMatch(m) &&
    (m.verificationStatus === 'verified' || isOwnershipConfirmedStatus(m.recoveryStatus))
  );
}

function isPotentialMatch(m: MatchRecord): boolean {
  return !isClosedMatch(m) && !isConfirmedMatch(m);
}

export const MatchesView: React.FC<MatchesViewProps> = ({
  currentUserUid,
  reports,
  matches,
  contactRequests = [],
  conversations,
  loading = false,
  onContactFinder,
  onRespondContactRequest,
  onOpenConversation,
  onOpenRecovery,
  onRejectMatch,
  onNavigateToReport,
}) => {
  const [filter, setFilter] = useState<MatchFilter>('all');
  const [inspectedMatchId, setInspectedMatchId] = useState<string | null>(null);
  const [contactBusyId, setContactBusyId] = useState<string | null>(null);
  const [respondBusyKey, setRespondBusyKey] = useState<string | null>(null);
  const [rejectBusyId, setRejectBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [actionInfo, setActionInfo] = useState('');

  const reportById = new Map(reports.map((r) => [r.id, r]));
  const conversationByMatch = new Map(conversations.map((c) => [c.matchId, c]));
  const contactRequestByMatch = new Map(contactRequests.map((r) => [r.matchId, r]));

  const potentialCount = matches.filter(isPotentialMatch).length;
  const confirmedCount = matches.filter(isConfirmedMatch).length;
  const closedCount = matches.filter(isClosedMatch).length;

  const filteredMatches = matches.filter((m) => {
    if (filter === 'potential') return isPotentialMatch(m);
    if (filter === 'confirmed') return isConfirmedMatch(m);
    if (filter === 'closed') return isClosedMatch(m);
    return true;
  });

  const inspectedMatch = inspectedMatchId
    ? matches.find((m) => m.id === inspectedMatchId) ?? null
    : null;

  const handleContact = async (matchId: string) => {
    setActionError('');
    setActionInfo('');
    setContactBusyId(matchId);
    try {
      await onContactFinder(matchId);
      setInspectedMatchId(null);
      setActionInfo(
        'Contact request sent to the Verified Finder. A private conversation will open once they accept.',
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to send contact request.');
    } finally {
      setContactBusyId(null);
    }
  };

  const handleRespondRequest = async (
    matchId: string,
    action: ContactRequestResponseAction,
  ) => {
    if (!onRespondContactRequest) return;
    setActionError('');
    setActionInfo('');
    const busyKey = `${matchId}:${action}`;
    setRespondBusyKey(busyKey);
    try {
      await onRespondContactRequest(matchId, action);
      setInspectedMatchId(null);
      if (action === 'decline') {
        setActionInfo('Contact request declined. No private conversation was opened.');
      } else if (action === 'cancel') {
        setActionInfo('Pending contact request cancelled.');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update contact request.');
    } finally {
      setRespondBusyKey(null);
    }
  };

  const handleReject = async (matchId: string) => {
    if (!onRejectMatch) return;
    setActionError('');
    setActionInfo('');
    setRejectBusyId(matchId);
    try {
      await onRejectMatch(matchId);
      setInspectedMatchId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to dismiss match.');
    } finally {
      setRejectBusyId(null);
    }
  };

  return (
    <div className="space-y-8 animate-editorial-in">
      {/* Header & Filter Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-[#E5E3DE] pb-6">
        <div className="space-y-1.5">
          <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] text-[#191919]">
            Matches
          </h2>
          <p className="text-sm text-[#777777] max-w-2xl leading-relaxed">
            Potential matches found across photos, descriptions, locations, and dates. Personal
            details stay hidden while you verify ownership in private messages.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Filter matches"
          className="inline-flex flex-wrap border border-[#E5E3DE] bg-white p-1 self-start"
        >
          {(
            [
              ['all', 'All', matches.length],
              ['potential', 'Potential', potentialCount],
              ['confirmed', 'Confirmed', confirmedCount],
              ['closed', 'Closed', closedCount],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              onClick={() => setFilter(key)}
              className={`px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-2 ${
                filter === key
                  ? 'bg-[#191919] text-[#F7F6F2]'
                  : 'text-[#575550] hover:text-[#191919]'
              }`}
            >
              <span>{label}</span>
              <span
                className={`font-mono-tech text-[11px] tabular-nums ${
                  filter === key ? 'text-[#E5E3DE]' : 'text-[#777777]'
                }`}
              >
                {count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {actionError ? (
        <div role="alert" className="border border-[#A82828] bg-white p-4 text-xs text-[#7F1D1D]">
          {actionError}
        </div>
      ) : null}

      {actionInfo ? (
        <div
          role="status"
          className="border border-[#1F6E4A]/40 bg-[#1F6E4A]/[0.05] p-4 text-xs text-[#1F6E4A]"
        >
          {actionInfo}
        </div>
      ) : null}

      {loading ? (
        <CardListSkeleton count={2} label="Loading matches" />
      ) : filteredMatches.length === 0 ? (
        <div className="border border-[#E5E3DE] bg-white p-8 sm:p-10 space-y-4">
          <h3 className="font-display text-xl font-semibold text-[#191919]">
            {filter === 'confirmed'
              ? 'No confirmed matches yet.'
              : filter === 'closed'
              ? 'No closed matches.'
              : filter === 'potential'
              ? 'No potential matches right now.'
              : 'No matches found yet.'}
          </h3>
          <p className="text-sm text-[#777777] max-w-xl leading-relaxed">
            {filter === 'confirmed'
              ? 'Matches appear here once the Verified Finder confirms ownership in Messages.'
              : filter === 'closed'
              ? 'Dismissed or cancelled matches are archived here.'
              : 'Once a lost report aligns with a found item, you will be notified and can inspect it here.'}
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            {filter !== 'all' && matches.length > 0 ? (
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="px-4 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
              >
                Show All Matches ({matches.length})
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onNavigateToReport('lost')}
                  className="px-4 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
                >
                  Report Lost Item
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateToReport('found')}
                  className="px-4 py-2.5 border border-[#191919] text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer"
                >
                  Report Found Item
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {filteredMatches.map((match) => {
            const lost = reportById.get(match.lostReportId);
            const found = reportById.get(match.foundReportId);
            const confidence = getFriendlyConfidenceInfo(match.overallScore);
            const closed = isClosedMatch(match);
            const confirmed = isConfirmedMatch(match);
            const viewerRole = getParticipantRole(currentUserUid, match);
            const existingConv = conversationByMatch.get(match.id);
            const existingReq = contactRequestByMatch.get(match.id);
            const contactStatus = resolveContactRequestStatus({
              contactRequestStatus: existingReq?.status ?? match.contactRequestStatus,
              recoveryStatus: match.recoveryStatus,
              hasConversation: Boolean(existingConv),
              conversationLegacyStatus: existingConv?.status,
            });
            const unreadInConv = existingConv
              ? viewerRole === 'owner'
                ? existingConv.unreadCountByOwner
                : viewerRole === 'finder'
                ? existingConv.unreadCountByFinder
                : 0
              : 0;

            return (
              <article
                key={match.id}
                className={`border bg-white transition-colors ${
                  closed
                    ? 'border-[#E5E3DE] opacity-80'
                    : 'border-[#E5E3DE] hover:border-[#191919]/35'
                }`}
              >
                {/* Clean Summary Metadata Line */}
                <div className="px-6 py-3.5 border-b border-[#E5E3DE] flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span
                      className={`font-medium ${
                        closed
                          ? 'text-[#777777]'
                          : confirmed
                          ? 'text-[#1F6E4A]'
                          : 'text-[#C66A42]'
                      }`}
                    >
                      {confidence.label} ({match.overallScore}%)
                    </span>
                    <span className="text-[#E5E3DE]" aria-hidden="true">
                      &middot;
                    </span>
                    <span className="text-[#191919] font-medium">{match.recoveryStatus}</span>
                  </div>
                  <span className="text-[#777777]">
                    {viewerRole === 'owner'
                      ? 'Matched with Verified Finder'
                      : viewerRole === 'finder'
                      ? 'Matched with Lost Item Owner'
                      : 'Private Match'}
                  </span>
                </div>

                {/* Photographs & Item Comparison */}
                <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#E5E3DE] border-b border-[#E5E3DE]">
                  {/* Lost Item */}
                  <div className="p-6 flex gap-4">
                    <div className="w-24 h-24 shrink-0 border border-[#E5E3DE] bg-[#F7F6F2] overflow-hidden flex items-center justify-center">
                      {lost?.imageUrl ? (
                        <img
                          src={lost.imageUrl}
                          alt={lost.itemName}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <CameraOff className="w-4 h-4 text-[#777777]" aria-hidden="true" />
                      )}
                    </div>
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <p className="text-xs text-[#777777]">
                        <span className="text-[#C66A42] font-medium">
                          {viewerRole === 'owner' ? 'Your Lost Item' : 'Lost Item'}
                        </span>{' '}
                        &middot; {lost?.category || 'Item'}
                      </p>
                      <h3 className="font-display text-lg font-semibold text-[#191919] leading-snug">
                        {lost?.itemName || 'Lost Item'}
                      </h3>
                      <p className="text-xs text-[#777777] flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span className="truncate max-w-[200px]">{lost?.location}</span>
                        </span>
                        {lost?.occurredAt ? (
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>
                              {new Date(lost.occurredAt).toLocaleDateString([], {
                                month: 'short',
                                day: 'numeric',
                              })}
                            </span>
                          </span>
                        ) : null}
                      </p>
                    </div>
                  </div>

                  {/* Found Item */}
                  <div className="p-6 flex gap-4">
                    <div className="w-24 h-24 shrink-0 border border-[#E5E3DE] bg-[#F7F6F2] overflow-hidden flex items-center justify-center">
                      {found?.imageUrl ? (
                        <img
                          src={found.imageUrl}
                          alt={found.itemName}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <CameraOff className="w-4 h-4 text-[#777777]" aria-hidden="true" />
                      )}
                    </div>
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <p className="text-xs text-[#777777]">
                        <span className="text-[#1F6E4A] font-medium">
                          {viewerRole === 'finder' ? 'Your Found Item' : 'Found Item'}
                        </span>{' '}
                        &middot; {found?.category || 'Item'}
                      </p>
                      <h3 className="font-display text-lg font-semibold text-[#191919] leading-snug">
                        {found?.itemName || 'Found Item'}
                      </h3>
                      <p className="text-xs text-[#777777] flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span className="truncate max-w-[200px]">{found?.location}</span>
                        </span>
                        {found?.occurredAt ? (
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>
                              {new Date(found.occurredAt).toLocaleDateString([], {
                                month: 'short',
                                day: 'numeric',
                              })}
                            </span>
                          </span>
                        ) : null}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Location & Date Compatibility + Short AI Explanation */}
                <div className="p-6 space-y-4">
                  <p className="text-sm text-[#191919] leading-relaxed">{match.explanation}</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-[#777777]">
                    <p>
                      <span className="font-medium text-[#191919]">Location: </span>
                      {match.locationCompatibility}
                    </p>
                    <p>
                      <span className="font-medium text-[#191919]">Timing: </span>
                      {match.timeCompatibility}
                    </p>
                  </div>

                  {/* Clean Primary Actions */}
                  <div className="pt-3 border-t border-[#E5E3DE] flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setInspectedMatchId(match.id)}
                      className="px-4 py-2 border border-[#E5E3DE] bg-white text-xs font-medium text-[#191919] hover:border-[#191919] transition-colors cursor-pointer"
                    >
                      View Details
                    </button>

                    <div className="flex flex-wrap items-center gap-3">
                      {!closed ? (
                        existingConv ? (
                          <button
                            type="button"
                            onClick={() => onOpenConversation(match.id)}
                            className="inline-flex items-center gap-2 px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {unreadInConv > 0
                                ? `Open Conversation (${unreadInConv} unread)`
                                : 'Open Conversation'}
                            </span>
                          </button>
                        ) : contactStatus === 'Pending' ? (
                          viewerRole === 'finder' && onRespondContactRequest ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={Boolean(respondBusyKey)}
                                onClick={() => handleRespondRequest(match.id, 'accept')}
                                className="px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#1F6E4A] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                {respondBusyKey === `${match.id}:accept`
                                  ? 'Accepting...'
                                  : 'Accept Request'}
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(respondBusyKey)}
                                onClick={() => handleRespondRequest(match.id, 'decline')}
                                className="px-3.5 py-2 border border-[#A82828] bg-white text-xs font-medium text-[#A82828] hover:bg-[#A82828] hover:text-white transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                {respondBusyKey === `${match.id}:decline`
                                  ? 'Declining...'
                                  : 'Decline'}
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2.5">
                              <button
                                type="button"
                                disabled
                                className="inline-flex items-center gap-2 px-4 py-2 border border-[#E5E3DE] bg-[#F7F6F2] text-[#575550] text-xs font-medium cursor-not-allowed whitespace-nowrap"
                              >
                                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Contact Request Pending</span>
                              </button>
                              {viewerRole === 'owner' && onRespondContactRequest ? (
                                <button
                                  type="button"
                                  disabled={Boolean(respondBusyKey)}
                                  onClick={() => handleRespondRequest(match.id, 'cancel')}
                                  className="px-3 py-2 border border-[#E5E3DE] bg-white text-xs text-[#777777] hover:border-[#A82828] hover:text-[#A82828] transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {respondBusyKey === `${match.id}:cancel`
                                    ? 'Cancelling...'
                                    : 'Cancel Request'}
                                </button>
                              ) : null}
                            </div>
                          )
                        ) : contactStatus === 'Declined' ? (
                          <span className="text-xs text-[#777777]">
                            Contact request declined by Verified Finder
                          </span>
                        ) : viewerRole === 'owner' ? (
                          <button
                            type="button"
                            disabled={contactBusyId === match.id}
                            onClick={() => handleContact(match.id)}
                            className="inline-flex items-center gap-2 px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {contactBusyId === match.id ? 'Sending Request...' : 'Contact Finder'}
                            </span>
                          </button>
                        ) : (
                          <span className="text-xs text-[#777777]">
                            Waiting for Lost Item Owner to request contact
                          </span>
                        )
                      ) : null}

                      {confirmed ? (
                        <button
                          type="button"
                          onClick={() => onOpenRecovery(match.id)}
                          className="px-4 py-2 border border-[#191919] text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          View Recovery
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* View Details Modal */}
      {inspectedMatch && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="match-details-title"
              onClick={(e) => {
                if (e.target === e.currentTarget) setInspectedMatchId(null);
              }}
              className="fixed inset-0 z-[60] bg-[#191919]/50 p-4 flex items-center justify-center"
            >
          {(() => {
            const lost = reportById.get(inspectedMatch.lostReportId);
            const found = reportById.get(inspectedMatch.foundReportId);
            const conf = getFriendlyConfidenceInfo(inspectedMatch.overallScore);
            const closed = isClosedMatch(inspectedMatch);
            const confirmed = isConfirmedMatch(inspectedMatch);
            const viewerRole = getParticipantRole(currentUserUid, inspectedMatch);
            const existingConv = conversationByMatch.get(inspectedMatch.id);
            const existingReq = contactRequestByMatch.get(inspectedMatch.id);
            const contactStatus = resolveContactRequestStatus({
              contactRequestStatus: existingReq?.status ?? inspectedMatch.contactRequestStatus,
              recoveryStatus: inspectedMatch.recoveryStatus,
              hasConversation: Boolean(existingConv),
              conversationLegacyStatus: existingConv?.status,
            });
            const canReject = !closed && !confirmed && Boolean(onRejectMatch);

            return (
              <div className="bg-white border border-[#E5E3DE] max-w-3xl w-full max-h-[90vh] overflow-y-auto">
                <div className="px-6 py-4 bg-[#F7F6F2] border-b border-[#E5E3DE] flex items-center justify-between gap-4 sticky top-0">
                  <div>
                    <p className="text-xs text-[#777777]">
                      {conf.label} ({inspectedMatch.overallScore}%) &middot;{' '}
                      {inspectedMatch.recoveryStatus}
                    </p>
                    <h3
                      id="match-details-title"
                      className="font-display text-lg font-semibold text-[#191919]"
                    >
                      {lost?.itemName || found?.itemName || 'Match Details'}
                    </h3>
                  </div>
                  <button
                    type="button"
                    aria-label="Close match details"
                    onClick={() => setInspectedMatchId(null)}
                    className="w-9 h-9 bg-white border border-[#E5E3DE] flex items-center justify-center text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-6 space-y-6">
                  <div className="border border-[#E5E3DE] bg-[#F7F6F2] px-4 py-3 flex items-center gap-2 text-xs text-[#575550]">
                    <Lock className="w-3.5 h-3.5 text-[#1F6E4A] shrink-0" aria-hidden="true" />
                    <span>
                      Personal identities and private identifying details remain hidden. Ownership
                      is verified directly inside Messages.
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="border border-[#E5E3DE] p-4 space-y-3">
                      <p className="text-xs font-medium text-[#C66A42]">Lost Item Report</p>
                      {lost?.imageUrl ? (
                        <img
                          src={lost.imageUrl}
                          alt={lost.itemName}
                          referrerPolicy="no-referrer"
                          className="w-full aspect-[16/10] object-cover border border-[#E5E3DE]"
                        />
                      ) : null}
                      <h4 className="font-display text-base font-semibold text-[#191919]">
                        {lost?.itemName}
                      </h4>
                      <p className="text-xs text-[#575550] leading-relaxed">{lost?.description}</p>
                      <p className="text-xs text-[#777777]">
                        Location: <span className="text-[#191919]">{lost?.location}</span>
                      </p>
                    </div>

                    <div className="border border-[#E5E3DE] p-4 space-y-3">
                      <p className="text-xs font-medium text-[#1F6E4A]">Found Item Report</p>
                      {found?.imageUrl ? (
                        <img
                          src={found.imageUrl}
                          alt={found.itemName}
                          referrerPolicy="no-referrer"
                          className="w-full aspect-[16/10] object-cover border border-[#E5E3DE]"
                        />
                      ) : null}
                      <h4 className="font-display text-base font-semibold text-[#191919]">
                        {found?.itemName}
                      </h4>
                      <p className="text-xs text-[#575550] leading-relaxed">{found?.description}</p>
                      <p className="text-xs text-[#777777]">
                        Location: <span className="text-[#191919]">{found?.location}</span>
                      </p>
                    </div>
                  </div>

                  <div className="border border-[#E5E3DE] bg-[#F7F6F2] p-5 space-y-2.5">
                    <p className="text-xs font-medium text-[#777777]">Why these items matched</p>
                    <p className="text-sm text-[#191919] leading-relaxed">
                      {inspectedMatch.explanation}
                    </p>
                    {inspectedMatch.matchingCharacteristics.length > 0 ? (
                      <p className="text-xs text-[#575550] pt-1">
                        <span className="font-medium text-[#191919]">Shared details: </span>
                        {inspectedMatch.matchingCharacteristics.join(' · ')}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E5E3DE]">
                    {canReject ? (
                      <button
                        type="button"
                        disabled={rejectBusyId === inspectedMatch.id}
                        onClick={() => handleReject(inspectedMatch.id)}
                        className="px-4 py-2 border border-[#E5E3DE] text-xs font-medium text-[#A82828] hover:border-[#A82828] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {rejectBusyId === inspectedMatch.id ? 'Dismissing...' : 'Not a Match'}
                      </button>
                    ) : (
                      <span className="text-xs text-[#777777]">{inspectedMatch.recoveryStatus}</span>
                    )}

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setInspectedMatchId(null)}
                        className="px-4 py-2 text-xs font-medium text-[#777777] hover:text-[#191919] cursor-pointer"
                      >
                        Close
                      </button>
                      {!closed ? (
                        existingConv ? (
                          <button
                            type="button"
                            onClick={() => {
                              const id = inspectedMatch.id;
                              setInspectedMatchId(null);
                              onOpenConversation(id);
                            }}
                            className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Open Conversation</span>
                          </button>
                        ) : contactStatus === 'Pending' ? (
                          viewerRole === 'finder' && onRespondContactRequest ? (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(respondBusyKey)}
                                onClick={() => handleRespondRequest(inspectedMatch.id, 'accept')}
                                className="px-5 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#1F6E4A] transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {respondBusyKey === `${inspectedMatch.id}:accept`
                                  ? 'Accepting...'
                                  : 'Accept Request'}
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(respondBusyKey)}
                                onClick={() => handleRespondRequest(inspectedMatch.id, 'decline')}
                                className="px-4 py-2.5 border border-[#A82828] bg-white text-xs font-medium text-[#A82828] hover:bg-[#A82828] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                              >
                                Decline
                              </button>
                            </>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-4 py-2 border border-[#E5E3DE] bg-[#F7F6F2] text-xs text-[#575550]">
                              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Contact Request Pending</span>
                            </span>
                          )
                        ) : contactStatus === 'Declined' ? (
                          <span className="text-xs text-[#777777]">Contact Declined</span>
                        ) : viewerRole === 'owner' ? (
                          <button
                            type="button"
                            disabled={contactBusyId === inspectedMatch.id}
                            onClick={() => handleContact(inspectedMatch.id)}
                            className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {contactBusyId === inspectedMatch.id
                                ? 'Sending Request...'
                                : 'Contact Finder'}
                            </span>
                          </button>
                        ) : confirmed ? (
                          <button
                            type="button"
                            onClick={() => {
                              const id = inspectedMatch.id;
                              setInspectedMatchId(null);
                              onOpenRecovery(id);
                            }}
                            className="px-5 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
                          >
                            View Recovery
                          </button>
                        ) : null
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
            </div>,
            document.body
          )
        : null}
    </div>
  );
};
