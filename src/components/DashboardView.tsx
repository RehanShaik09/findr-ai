import React from 'react';
import { ArrowRight, ArrowUpRight, CameraOff } from 'lucide-react';
import {
  getCounterpartAnonymousLabel,
  getFriendlyConfidenceInfo,
  getParticipantRole,
  isOwnershipConfirmedStatus,
  isRecoveredStatus,
  isRejectedOrCancelledStatus,
} from '../shared/engine';
import type {
  AppView,
  ContactRequestRecord,
  ConversationRecord,
  ItemReport,
  MatchRecord,
  NotificationItem,
} from '../shared/types';
import { DashboardSkeleton } from './Skeletons';

interface DashboardViewProps {
  currentUserUid: string;
  loading?: boolean;
  reports: ItemReport[];
  matches: MatchRecord[];
  contactRequests?: ContactRequestRecord[];
  conversations: ConversationRecord[];
  notifications: NotificationItem[];
  onNavigate: (view: AppView) => void;
  onOpenConversation: (matchId: string) => void;
  onSelectMatchForRecovery: (matchId: string) => void;
}

interface PendingActionItem {
  id: string;
  title: string;
  detail: string;
  ctaLabel: string;
  onAction: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  currentUserUid,
  loading = false,
  reports,
  matches,
  contactRequests = [],
  conversations,
  notifications,
  onNavigate,
  onOpenConversation,
  onSelectMatchForRecovery,
}) => {
  if (loading) {
    return <DashboardSkeleton />;
  }

  const reportById = new Map(reports.map((r) => [r.id, r]));
  const conversationByMatch = new Map(conversations.map((c) => [c.matchId, c]));
  const contactRequestByMatch = new Map(contactRequests.map((r) => [r.matchId, r]));

  const myLostItems = reports.filter(
    (r) => r.type === 'lost' && r.reporterUid === currentUserUid,
  );
  const myFoundItems = reports.filter(
    (r) => r.type === 'found' && r.reporterUid === currentUserUid,
  );
  const potentialMatches = matches.filter(
    (m) =>
      !isRejectedOrCancelledStatus(m.recoveryStatus) &&
      !isRecoveredStatus(m.recoveryStatus) &&
      !isOwnershipConfirmedStatus(m.recoveryStatus),
  );
  const activeConversations = conversations.filter(
    (c) => c.status === 'active' || c.status === 'escalated',
  );
  const itemsRecovered = matches.filter((m) => isRecoveredStatus(m.recoveryStatus));

  // Build focused consumer Pending Actions list
  const pendingActions: PendingActionItem[] = [];

  for (const conv of activeConversations) {
    const role = getParticipantRole(currentUserUid, conv);
    const unread = role === 'owner' ? conv.unreadCountByOwner : conv.unreadCountByFinder;
    if (unread > 0) {
      pendingActions.push({
        id: `unread_${conv.id}`,
        title: `${unread} unread message${unread === 1 ? '' : 's'} · ${conv.itemTitle}`,
        detail: `From ${getCounterpartAnonymousLabel(currentUserUid, conv)}`,
        ctaLabel: 'Reply',
        onAction: () => onOpenConversation(conv.matchId),
      });
    }
  }

  for (const match of matches) {
    if (isRecoveredStatus(match.recoveryStatus) || isRejectedOrCancelledStatus(match.recoveryStatus)) {
      continue;
    }
    const lost = reportById.get(match.lostReportId);
    const found = reportById.get(match.foundReportId);
    const itemName = lost?.itemName || found?.itemName || 'Matched Item';
    const role = getParticipantRole(currentUserUid, match);
    const existingConv = conversationByMatch.get(match.id);
    const existingReq = contactRequestByMatch.get(match.id);

    if (!existingConv && existingReq?.status === 'Pending' && role === 'finder') {
      pendingActions.push({
        id: `req_${match.id}`,
        title: `Respond to contact request · ${itemName}`,
        detail: 'Lost Item Owner requested private contact. Accept or decline in Messages.',
        ctaLabel: 'Review Request',
        onAction: () => onOpenConversation(match.id),
      });
    } else if (
      !existingConv &&
      existingReq?.status !== 'Pending' &&
      existingReq?.status !== 'Declined' &&
      role === 'owner' &&
      match.recoveryStatus === 'Potential Match'
    ) {
      pendingActions.push({
        id: `contact_${match.id}`,
        title: `Review potential match · ${itemName}`,
        detail: 'Request private contact with the Verified Finder to verify ownership.',
        ctaLabel: 'View Match',
        onAction: () => onNavigate('matches'),
      });
    } else if (
      (match.recoveryStatus === 'Meeting Confirmed' ||
        match.recoveryStatus === 'Awaiting Handover') &&
      ((role === 'finder' && !match.finderHandoverConfirmed) ||
        (role === 'owner' && !match.ownerReceiptConfirmed))
    ) {
      pendingActions.push({
        id: `handover_${match.id}`,
        title: `Confirm handover · ${itemName}`,
        detail:
          role === 'finder'
            ? 'Confirm once you have physically handed the item over.'
            : 'Confirm once you have received your item.',
        ctaLabel: 'Open Recovery',
        onAction: () => onSelectMatchForRecovery(match.id),
      });
    } else if (
      existingConv &&
      role === 'finder' &&
      (match.recoveryStatus === 'Contact Requested' ||
        match.recoveryStatus === 'Conversation Active' ||
        match.recoveryStatus === 'Ownership Verification')
    ) {
      pendingActions.push({
        id: `verify_${match.id}`,
        title: `Verify ownership in chat · ${itemName}`,
        detail: 'Ask private questions and confirm ownership before arranging a handover.',
        ctaLabel: 'Open Chat',
        onAction: () => onOpenConversation(match.id),
      });
    } else if (existingConv && match.recoveryStatus === 'Ownership Confirmed') {
      pendingActions.push({
        id: `meeting_${match.id}`,
        title: `Arrange handover meeting · ${itemName}`,
        detail: 'Ownership is confirmed. Propose or confirm a public meeting place and time.',
        ctaLabel: 'Coordinate',
        onAction: () => onOpenConversation(match.id),
      });
    }
  }

  // Recent Activity from notifications and recent conversations (zero technical telemetry)
  const recentActivity = [
    ...notifications.slice(0, 6).map((n) => ({
      id: n.id,
      title: n.title,
      detail: n.message,
      timestamp: n.createdAt,
      unread: !n.read,
      onOpen: n.relatedMatchId
        ? () => {
            if (n.type === 'match_found') onNavigate('matches');
            else if (n.type === 'handover_confirmed' || n.type === 'recovery_completed') {
              onSelectMatchForRecovery(n.relatedMatchId);
            } else {
              onOpenConversation(n.relatedMatchId);
            }
          }
        : undefined,
    })),
  ]
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, 5);

  const summaryStats = [
    { label: 'My Lost Items', value: myLostItems.length, target: () => onNavigate('report-lost'), accent: false },
    { label: 'My Found Items', value: myFoundItems.length, target: () => onNavigate('report-found'), accent: false },
    { label: 'Potential Matches', value: potentialMatches.length, target: () => onNavigate('matches'), accent: true },
    { label: 'Active Conversations', value: activeConversations.length, target: () => onNavigate('messages'), accent: false },
    { label: 'Items Recovered', value: itemsRecovered.length, target: () => onNavigate('recovery'), accent: false },
  ];

  return (
    <div className="space-y-10 animate-editorial-in">
      {/* Header & Primary Actions */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 border-b border-[#E5E3DE] pb-6">
        <div className="space-y-1.5">
          <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] text-[#191919]">
            Dashboard
          </h2>
          <p className="text-sm text-[#777777]">
            Your lost and found items, matches, private conversations, and recoveries in one place.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('report-lost')}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>I Lost Something</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('report-found')}
            className="px-4 py-2.5 border border-[#191919] bg-white text-[#191919] text-sm font-medium hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            I Found Something
          </button>
        </div>
      </div>

      {/* 5-Statistic Editorial Ledger */}
      <section
        aria-label="Overview statistics"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 border-y border-[#E5E3DE] divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DE]"
      >
        {summaryStats.map((stat) => (
          <button
            key={stat.label}
            type="button"
            onClick={stat.target}
            className="py-5 px-4 sm:px-5 text-left space-y-1 hover:bg-white/70 transition-colors cursor-pointer"
          >
            <span className="block text-xs text-[#777777]">{stat.label}</span>
            <span
              className={`block font-display text-3xl font-semibold tabular-nums tracking-[-0.02em] ${
                stat.accent && stat.value > 0 ? 'text-[#C66A42]' : 'text-[#191919]'
              }`}
            >
              {stat.value}
            </span>
          </button>
        ))}
      </section>

      {/* Main Editorial Grid: Pending Actions + Recent Potential Matches */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        {/* Pending Actions */}
        <section className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E3DE] pb-3">
            <h3 className="font-display text-lg font-semibold text-[#191919]">Pending Actions</h3>
            <span className="text-xs text-[#777777] tabular-nums">{pendingActions.length}</span>
          </div>

          {pendingActions.length === 0 ? (
            <div className="py-4 space-y-1.5">
              <p className="text-sm font-medium text-[#191919]">You&apos;re all caught up.</p>
              <p className="text-xs text-[#777777] leading-relaxed">
                New matches, unread messages, meeting proposals, and handover confirmations will
                appear here automatically.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#E5E3DE]">
              {pendingActions.slice(0, 5).map((item) => (
                <li
                  key={item.id}
                  className="py-4 flex items-center justify-between gap-4"
                >
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-sm font-medium text-[#191919] truncate">{item.title}</p>
                    <p className="text-xs text-[#777777] leading-relaxed">{item.detail}</p>
                  </div>
                  <button
                    type="button"
                    onClick={item.onAction}
                    className="px-3.5 py-2 border border-[#191919] bg-white text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {item.ctaLabel}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Recent Potential Matches */}
        <section className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E3DE] pb-3">
            <h3 className="font-display text-lg font-semibold text-[#191919]">
              Recent Potential Matches
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('matches')}
              className="text-xs font-medium text-[#777777] hover:text-[#191919] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>All Matches</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          {potentialMatches.length === 0 ? (
            <div className="py-4 space-y-2">
              <p className="text-sm font-medium text-[#191919]">No potential matches yet.</p>
              <p className="text-xs text-[#777777] leading-relaxed">
                When a lost report aligns with a found submission, the match will appear here for
                you to review privately.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#E5E3DE]">
              {potentialMatches.slice(0, 4).map((match) => {
                const lost = reportById.get(match.lostReportId);
                const found = reportById.get(match.foundReportId);
                const conf = getFriendlyConfidenceInfo(match.overallScore);
                const previewPhoto = lost?.imageUrl || found?.imageUrl;
                const existingConv = conversationByMatch.get(match.id);
                return (
                  <li
                    key={match.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="w-16 h-16 shrink-0 border border-[#E5E3DE] bg-[#EFECE6] overflow-hidden flex items-center justify-center">
                        {previewPhoto ? (
                          <img
                            src={previewPhoto}
                            alt={lost?.itemName || found?.itemName || 'Matched item'}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <CameraOff className="w-4 h-4 text-[#777777]" aria-hidden="true" />
                        )}
                      </div>
                      <div className="space-y-1 min-w-0">
                        <p className="text-xs text-[#C66A42] font-medium">
                          {conf.label}{' '}
                          <span className="text-[#777777] font-normal tabular-nums">
                            &middot; {match.overallScore}% &middot; {match.recoveryStatus}
                          </span>
                        </p>
                        <p className="text-sm font-semibold text-[#191919] truncate">
                          {lost?.itemName || found?.itemName || 'Matched Item'}
                        </p>
                        <p className="text-xs text-[#777777] truncate">
                          {match.locationCompatibility}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {existingConv ? (
                        <button
                          type="button"
                          onClick={() => onOpenConversation(match.id)}
                          className="px-3.5 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Open Chat
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onNavigate('matches')}
                          className="px-3.5 py-2 border border-[#191919] bg-white text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          View Details
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Bottom Row: Recent Activity + My Reports */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start border-t border-[#E5E3DE] pt-8">
        {/* Recent Activity */}
        <section className="lg:col-span-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E3DE] pb-3">
            <h3 className="font-display text-lg font-semibold text-[#191919]">Recent Activity</h3>
            <button
              type="button"
              onClick={() => onNavigate('messages')}
              className="text-xs font-medium text-[#777777] hover:text-[#191919] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Messages</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          {recentActivity.length === 0 ? (
            <p className="py-3 text-xs text-[#777777]">
              Activity from matches, conversations, and handover confirmations will appear here.
            </p>
          ) : (
            <ul className="divide-y divide-[#E5E3DE]">
              {recentActivity.map((event) => (
                <li
                  key={event.id}
                  className="py-3.5 flex items-start justify-between gap-4"
                >
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-sm font-medium text-[#191919]">{event.title}</p>
                    <p className="text-xs text-[#777777] leading-relaxed">{event.detail}</p>
                  </div>
                  <div className="text-right shrink-0 space-y-1">
                    <span className="block text-[11px] text-[#777777] tabular-nums">
                      {new Date(event.timestamp).toLocaleDateString([], {
                        month: 'short',
                        day: 'numeric',
                      })}
                    </span>
                    {event.onOpen ? (
                      <button
                        type="button"
                        onClick={event.onOpen}
                        className="text-xs font-medium text-[#C66A42] hover:underline cursor-pointer"
                      >
                        Open
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* My Reported Items */}
        <section className="lg:col-span-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E3DE] pb-3">
            <h3 className="font-display text-lg font-semibold text-[#191919]">
              My Reported Items
            </h3>
            <span className="text-xs text-[#777777] tabular-nums">
              {myLostItems.length} lost &middot; {myFoundItems.length} found
            </span>
          </div>

          {myLostItems.length === 0 && myFoundItems.length === 0 ? (
            <div className="py-3 space-y-2">
              <p className="text-sm font-medium text-[#191919]">No reports submitted yet.</p>
              <p className="text-xs text-[#777777] leading-relaxed">
                Report a lost or found item above to begin matching immediately.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#E5E3DE]">
              {[...myLostItems, ...myFoundItems]
                .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
                .slice(0, 6)
                .map((report) => (
                  <li
                    key={report.id}
                    className="py-3.5 flex items-center justify-between gap-4"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-xs text-[#777777]">
                        <span
                          className={
                            report.type === 'lost'
                              ? 'text-[#C66A42] font-medium'
                              : 'text-[#1F6E4A] font-medium'
                          }
                        >
                          {report.type === 'lost' ? 'Lost' : 'Found'}
                        </span>{' '}
                        &middot; {report.category} &middot;{' '}
                        <span className="tabular-nums">
                          {new Date(report.createdAt).toLocaleDateString([], {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </span>
                      </p>
                      <p className="text-sm font-medium text-[#191919] truncate">
                        {report.itemName}
                      </p>
                      <p className="text-xs text-[#777777] truncate">{report.location}</p>
                    </div>
                    <span className="text-xs text-[#575550] capitalize shrink-0">
                      {report.status}
                    </span>
                  </li>
                ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
};
