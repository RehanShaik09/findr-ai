import React, { useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Lock,
  MapPin,
  MessageSquare,
  PackageCheck,
  XCircle,
} from 'lucide-react';
import {
  buildRecoveryTimeline,
  getFriendlyConfidenceInfo,
  getParticipantRole,
  isRecoveredStatus,
  isRejectedOrCancelledStatus,
} from '../shared/engine';
import type {
  ItemReport,
  MatchRecord,
  ParticipantRole,
  VerificationRecord,
} from '../shared/types';
import { CardListSkeleton } from './Skeletons';

interface RecoveryViewProps {
  currentUserUid: string;
  reports: ItemReport[];
  matches: MatchRecord[];
  verifications: VerificationRecord[];
  selectedMatchId: string | null;
  loading?: boolean;
  onConfirmDualHandover: (params: {
    matchId: string;
    confirmationRole: ParticipantRole;
  }) => Promise<void>;
  onOpenConversation: (matchId: string) => void;
}

type RecoveryFilter = 'all' | 'active' | 'completed' | 'closed';

export const RecoveryView: React.FC<RecoveryViewProps> = ({
  currentUserUid,
  reports,
  matches,
  verifications,
  selectedMatchId,
  loading = false,
  onConfirmDualHandover,
  onOpenConversation,
}) => {
  const reportById = new Map(reports.map((r) => [r.id, r]));
  const verificationByMatch = new Map(verifications.map((v) => [v.matchId, v]));

  const [filter, setFilter] = useState<RecoveryFilter>('all');
  const [handoverAckByMatch, setHandoverAckByMatch] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorByMatch, setErrorByMatch] = useState<Record<string, string>>({});

  const activeCount = matches.filter(
    (m) => !isRecoveredStatus(m.recoveryStatus) && !isRejectedOrCancelledStatus(m.recoveryStatus),
  ).length;
  const completedCount = matches.filter((m) => isRecoveredStatus(m.recoveryStatus)).length;
  const closedCount = matches.filter((m) => isRejectedOrCancelledStatus(m.recoveryStatus)).length;

  const sortedMatches = [...matches]
    .filter((m) => {
      if (filter === 'active') {
        return !isRecoveredStatus(m.recoveryStatus) && !isRejectedOrCancelledStatus(m.recoveryStatus);
      }
      if (filter === 'completed') return isRecoveredStatus(m.recoveryStatus);
      if (filter === 'closed') return isRejectedOrCancelledStatus(m.recoveryStatus);
      return true;
    })
    .sort((a, b) => {
      if (a.id === selectedMatchId) return -1;
      if (b.id === selectedMatchId) return 1;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });

  const handleDualConfirm = async (match: MatchRecord, role: ParticipantRole) => {
    setErrorByMatch((prev) => ({ ...prev, [match.id]: '' }));
    if (!handoverAckByMatch[`${match.id}_${role}`]) {
      setErrorByMatch((prev) => ({
        ...prev,
        [match.id]:
          role === 'finder'
            ? 'Please check the physical handover box before confirming.'
            : 'Please check the item receipt box before confirming.',
      }));
      return;
    }

    setBusyId(`${match.id}_${role}`);
    try {
      await onConfirmDualHandover({
        matchId: match.id,
        confirmationRole: role,
      });
    } catch (err) {
      setErrorByMatch((prev) => ({
        ...prev,
        [match.id]: err instanceof Error ? err.message : 'Unable to record handover confirmation.',
      }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-8 animate-editorial-in">
      {/* Header & Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-[#E5E3DE] pb-6">
        <div className="space-y-1.5">
          <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] text-[#191919]">
            Recoveries
          </h2>
          <p className="text-sm text-[#777777] max-w-2xl leading-relaxed">
            Active and completed item returns. Both the Verified Finder and Lost Item Owner must
            confirm physical handover before a recovery is completed.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Filter recoveries"
          className="inline-flex flex-wrap border border-[#E5E3DE] bg-white p-1 self-start"
        >
          {(
            [
              ['all', 'All', matches.length],
              ['active', 'Active', activeCount],
              ['completed', 'Recovered', completedCount],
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

      {loading ? (
        <CardListSkeleton count={2} label="Loading recoveries" />
      ) : sortedMatches.length === 0 ? (
        <div className="border border-[#E5E3DE] bg-white p-8 sm:p-10 space-y-3">
          <h3 className="font-display text-xl font-semibold text-[#191919]">
            {filter === 'completed'
              ? 'No completed recoveries yet.'
              : filter === 'closed'
              ? 'No closed recoveries.'
              : 'No active recoveries yet.'}
          </h3>
          <p className="text-sm text-[#777777] max-w-lg leading-relaxed">
            {filter === 'completed'
              ? 'Items move here once both the Verified Finder and Lost Item Owner confirm physical handover.'
              : 'When a lost report matches a found item, its recovery progress and handover confirmations appear here.'}
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {sortedMatches.map((match) => {
            const lost = reportById.get(match.lostReportId);
            const found = reportById.get(match.foundReportId);
            const ver = verificationByMatch.get(match.id);
            const conf = getFriendlyConfidenceInfo(match.overallScore);
            const viewerRole = getParticipantRole(currentUserUid, match);
            const finderConfirmed = Boolean(match.finderHandoverConfirmed);
            const ownerConfirmed = Boolean(match.ownerReceiptConfirmed);

            const timeline = buildRecoveryTimeline({
              recoveryStatus: match.recoveryStatus,
              verificationStatus: match.verificationStatus,
              humanConfirmedBy: match.humanConfirmedBy,
              hasHumanVerificationConfirmation: ver?.humanConfirmed,
              finderHandoverConfirmed: finderConfirmed,
              ownerReceiptConfirmed: ownerConfirmed,
            });

            const isTerminal = timeline.isCompleted || timeline.isRejected;
            const readyForDualHandover =
              !isTerminal &&
              (match.recoveryStatus === 'Meeting Confirmed' ||
                match.recoveryStatus === 'Awaiting Handover' ||
                match.recoveryStatus === 'Ready for Collection');

            const pendingConfirmationsCount =
              (finderConfirmed ? 0 : 1) + (ownerConfirmed ? 0 : 1);

            return (
              <article
                key={match.id}
                className="border border-[#E5E3DE] bg-white overflow-hidden"
              >
                {/* Header */}
                <div className="px-6 py-5 bg-[#F7F6F2] border-b border-[#E5E3DE] flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-xs text-[#777777]">
                      {conf.label} ({match.overallScore}%) &middot;{' '}
                      {viewerRole === 'owner'
                        ? 'Your role: Lost Item Owner'
                        : viewerRole === 'finder'
                        ? 'Your role: Verified Finder'
                        : 'Participant'}
                    </p>
                    <h3 className="font-display text-xl font-semibold text-[#191919]">
                      {lost?.itemName || found?.itemName || 'Matched Item'}
                    </h3>
                  </div>

                  <div className="sm:text-right space-y-0.5">
                    <span
                      className={`inline-flex items-center gap-1.5 text-sm font-semibold ${
                        timeline.isCompleted
                          ? 'text-[#1F6E4A]'
                          : timeline.isRejected
                          ? 'text-[#A82828]'
                          : 'text-[#C66A42]'
                      }`}
                    >
                      {timeline.isCompleted ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : timeline.isRejected ? (
                        <XCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                      )}
                      <span>{match.recoveryStatus}</span>
                    </span>
                    <p className="text-xs text-[#777777]">
                      {timeline.isCompleted
                        ? 'Confirmed by Finder & Owner'
                        : readyForDualHandover
                        ? `${pendingConfirmationsCount} confirmation${pendingConfirmationsCount === 1 ? '' : 's'} remaining`
                        : timeline.responsibleParty}
                    </p>
                  </div>
                </div>

                <div className="p-6 space-y-6">
                  {/* Compact 6-Step Progress Bar */}
                  <ol className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                    {timeline.stages.map((stage, idx) => (
                      <li
                        key={stage.key}
                        className={`p-3 border transition-colors ${
                          stage.state === 'completed'
                            ? 'border-[#1F6E4A]/35 bg-[#1F6E4A]/[0.04]'
                            : stage.state === 'current'
                            ? 'border-[#C66A42] bg-[#C66A42]/[0.05]'
                            : stage.state === 'halted'
                            ? 'border-[#A82828]/40 bg-red-50/40'
                            : 'border-[#E5E3DE] bg-[#F7F6F2]/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-mono-tech text-[11px] text-[#777777] tabular-nums">
                            0{idx + 1}
                          </span>
                          {stage.state === 'completed' ? (
                            <Check className="w-3.5 h-3.5 text-[#1F6E4A]" aria-hidden="true" />
                          ) : stage.state === 'current' ? (
                            <Clock className="w-3.5 h-3.5 text-[#C66A42]" aria-hidden="true" />
                          ) : null}
                        </div>
                        <p className="text-xs font-medium text-[#191919] leading-snug">
                          {stage.label}
                        </p>
                      </li>
                    ))}
                  </ol>

                  {/* Agreed Meeting Details */}
                  {match.agreedMeetingLocation ? (
                    <div className="border-y border-[#E5E3DE] py-4 flex flex-wrap items-center justify-between gap-4">
                      <div className="space-y-1">
                        <p className="text-xs text-[#777777]">Agreed Public Meeting</p>
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-[#191919]">
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            <MapPin className="w-4 h-4 text-[#C66A42]" aria-hidden="true" />
                            <span>{match.agreedMeetingLocation}</span>
                          </span>
                          {match.agreedMeetingDateTime ? (
                            <span className="inline-flex items-center gap-1.5 font-mono-tech text-xs text-[#575550] tabular-nums">
                              <Calendar className="w-3.5 h-3.5 text-[#C66A42]" aria-hidden="true" />
                              <span>{match.agreedMeetingDateTime}</span>
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {!isTerminal ? (
                        <button
                          type="button"
                          onClick={() => onOpenConversation(match.id)}
                          className="inline-flex items-center gap-2 px-3.5 py-2 border border-[#E5E3DE] bg-white text-xs font-medium text-[#191919] hover:border-[#191919] transition-colors cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Open Conversation</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Next Step Prompt (when not yet at handover) */}
                  {!readyForDualHandover && !timeline.isCompleted ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-[#E5E3DE] bg-[#F7F6F2] p-4">
                      <div className="space-y-0.5">
                        <p className="text-sm font-medium text-[#191919]">
                          {timeline.nextActionTitle}
                        </p>
                        <p className="text-xs text-[#777777] leading-relaxed">
                          {timeline.nextActionDetail}
                        </p>
                      </div>
                      {!isTerminal ? (
                        <button
                          type="button"
                          onClick={() => onOpenConversation(match.id)}
                          className="inline-flex items-center gap-2 px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Open Conversation</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {errorByMatch[match.id] ? (
                    <div
                      role="alert"
                      className="border border-[#A82828] bg-white p-3.5 text-xs text-[#7F1D1D]"
                    >
                      {errorByMatch[match.id]}
                    </div>
                  ) : null}

                  {/* Dual Handover Confirmation Section */}
                  {readyForDualHandover || timeline.isCompleted ? (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="font-display text-base font-semibold text-[#191919]">
                            Dual Handover Confirmation (
                            {Number(finderConfirmed) + Number(ownerConfirmed)} / 2)
                          </h4>
                          <p className="text-xs text-[#777777]">
                            Both confirmations are required before marking this item Successfully
                            Recovered.
                          </p>
                        </div>
                        <span className="inline-flex items-center gap-1.5 text-xs text-[#777777]">
                          <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Role verified</span>
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {/* Finder Handover Confirmation */}
                        <div
                          className={`border p-5 space-y-3 ${
                            finderConfirmed
                              ? 'border-[#1F6E4A]/45 bg-[#1F6E4A]/[0.04]'
                              : 'border-[#E5E3DE] bg-white'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#191919]">
                              Finder Handover Confirmation
                            </span>
                            {finderConfirmed ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1F6E4A]">
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Confirmed</span>
                              </span>
                            ) : (
                              <span className="text-xs text-[#777777]">Pending</span>
                            )}
                          </div>

                          {finderConfirmed ? (
                            <p className="text-xs text-[#575550] tabular-nums">
                              Confirmed{' '}
                              {match.finderHandoverConfirmedAt
                                ? new Date(match.finderHandoverConfirmedAt).toLocaleString()
                                : ''}
                            </p>
                          ) : viewerRole === 'finder' && !isTerminal ? (
                            <div className="space-y-3 pt-1">
                              <label
                                htmlFor={`ack-finder-${match.id}`}
                                className="flex items-start gap-2.5 text-xs text-[#191919] cursor-pointer"
                              >
                                <input
                                  id={`ack-finder-${match.id}`}
                                  type="checkbox"
                                  checked={Boolean(handoverAckByMatch[`${match.id}_finder`])}
                                  onChange={(e) =>
                                    setHandoverAckByMatch((prev) => ({
                                      ...prev,
                                      [`${match.id}_finder`]: e.target.checked,
                                    }))
                                  }
                                  className="mt-0.5 w-4 h-4 accent-[#191919]"
                                />
                                <span>
                                  I confirm I physically handed this item over to the owner.
                                </span>
                              </label>
                              <button
                                type="button"
                                disabled={Boolean(busyId)}
                                onClick={() => handleDualConfirm(match, 'finder')}
                                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#1F6E4A] transition-colors cursor-pointer disabled:opacity-50"
                              >
                                <PackageCheck className="w-4 h-4" aria-hidden="true" />
                                <span>
                                  {busyId === `${match.id}_finder`
                                    ? 'Recording...'
                                    : 'Confirm Item Handed Over'}
                                </span>
                              </button>
                            </div>
                          ) : (
                            <p className="text-xs text-[#777777]">
                              Waiting for Verified Finder to confirm physical handover.
                            </p>
                          )}
                        </div>

                        {/* Owner Receipt Confirmation */}
                        <div
                          className={`border p-5 space-y-3 ${
                            ownerConfirmed
                              ? 'border-[#1F6E4A]/45 bg-[#1F6E4A]/[0.04]'
                              : 'border-[#E5E3DE] bg-white'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#191919]">
                              Owner Receipt Confirmation
                            </span>
                            {ownerConfirmed ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1F6E4A]">
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Confirmed</span>
                              </span>
                            ) : (
                              <span className="text-xs text-[#777777]">Pending</span>
                            )}
                          </div>

                          {ownerConfirmed ? (
                            <p className="text-xs text-[#575550] tabular-nums">
                              Confirmed{' '}
                              {match.ownerReceiptConfirmedAt
                                ? new Date(match.ownerReceiptConfirmedAt).toLocaleString()
                                : ''}
                            </p>
                          ) : viewerRole === 'owner' && !isTerminal ? (
                            <div className="space-y-3 pt-1">
                              <label
                                htmlFor={`ack-owner-${match.id}`}
                                className="flex items-start gap-2.5 text-xs text-[#191919] cursor-pointer"
                              >
                                <input
                                  id={`ack-owner-${match.id}`}
                                  type="checkbox"
                                  checked={Boolean(handoverAckByMatch[`${match.id}_owner`])}
                                  onChange={(e) =>
                                    setHandoverAckByMatch((prev) => ({
                                      ...prev,
                                      [`${match.id}_owner`]: e.target.checked,
                                    }))
                                  }
                                  className="mt-0.5 w-4 h-4 accent-[#191919]"
                                />
                                <span>
                                  I confirm I have physically received my item from the finder.
                                </span>
                              </label>
                              <button
                                type="button"
                                disabled={Boolean(busyId)}
                                onClick={() => handleDualConfirm(match, 'owner')}
                                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#1F6E4A] transition-colors cursor-pointer disabled:opacity-50"
                              >
                                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                                <span>
                                  {busyId === `${match.id}_owner`
                                    ? 'Recording...'
                                    : 'Confirm Item Received'}
                                </span>
                              </button>
                            </div>
                          ) : (
                            <p className="text-xs text-[#777777]">
                              Waiting for Lost Item Owner to confirm item receipt.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
