import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { AppView } from '../shared/types';

interface LandingPageProps {
  isSignedIn: boolean;
  userName?: string | null;
  onSignIn: () => void;
  onNavigate: (view: AppView) => void;
  authBusy?: boolean;
}

type LegalModalType = 'privacy' | 'terms' | null;

export const LandingPage: React.FC<LandingPageProps> = ({
  isSignedIn,
  onSignIn,
  onNavigate,
  authBusy = false,
}) => {
  const [legalModal, setLegalModal] = useState<LegalModalType>(null);

  useEffect(() => {
    if (!legalModal) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLegalModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [legalModal]);

  return (
    <div className="min-h-screen bg-[#F7F6F2] text-[#191919] flex flex-col">
      {/* Minimal Header */}
      <header className="border-b border-[#E5E3DE] bg-[#F7F6F2]">
        <div className="max-w-[1160px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-6">
          <button
            type="button"
            onClick={() => onNavigate('landing')}
            className="font-display text-lg font-semibold tracking-[-0.04em] text-[#191919] hover:text-[#C66A42] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            FINDR
          </button>

          <div className="flex items-center gap-5 shrink-0">
            {isSignedIn ? (
              <button
                type="button"
                onClick={() => onNavigate('dashboard')}
                className="px-4 py-2 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Open Workspace
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('dashboard')}
                  className="text-sm text-[#777777] hover:text-[#191919] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Open Workspace
                </button>
                <button
                  type="button"
                  onClick={onSignIn}
                  disabled={authBusy}
                  className="px-4 py-2 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  {authBusy ? 'Signing In...' : 'Sign In'}
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Single-Screen Centered Hero */}
      <main className="flex-1 flex items-center justify-center px-5 sm:px-8 py-12 sm:py-16">
        <div className="w-full max-w-[820px] mx-auto text-center animate-editorial-in">
          <h1 className="font-display text-[clamp(2.25rem,4.2vw,3.35rem)] font-semibold leading-[1.08] tracking-[-0.03em] text-[#191919] text-balance max-w-2xl mx-auto">
            Lost something? Let&apos;s help you find it.
          </h1>

          <p className="mt-4 text-base sm:text-lg text-[#777777] leading-relaxed max-w-xl mx-auto">
            Report a missing item or something you&apos;ve found. FINDR helps reconnect belongings
            with their owners.
          </p>

          {/* Two Side-by-Side Action Cards (Stacked on Mobile) */}
          <div className="mt-10 sm:mt-12 grid grid-cols-1 md:grid-cols-2 gap-6 text-left">
            {/* Card 1: I Lost Something */}
            <div className="group bg-white border border-[#E5E3DE] p-7 sm:p-8 flex flex-col justify-between gap-7 transition-colors duration-200 hover:border-[#191919]/45">
              <div className="space-y-2.5">
                <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#191919]">
                  I Lost Something
                </h2>
                <p className="text-sm text-[#777777] leading-relaxed">
                  Report an item you&apos;ve lost and let FINDR search for potential matches.
                </p>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => onNavigate('report-lost')}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors duration-200 whitespace-nowrap cursor-pointer"
                >
                  <span>Report Lost</span>
                  <span
                    aria-hidden="true"
                    className="transition-transform duration-200 group-hover:translate-x-0.5"
                  >
                    &rarr;
                  </span>
                </button>
              </div>
            </div>

            {/* Card 2: I Found Something */}
            <div className="group bg-white border border-[#E5E3DE] p-7 sm:p-8 flex flex-col justify-between gap-7 transition-colors duration-200 hover:border-[#191919]/45">
              <div className="space-y-2.5">
                <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#191919]">
                  I Found Something
                </h2>
                <p className="text-sm text-[#777777] leading-relaxed">
                  Register an item you&apos;ve found and help return it to its rightful owner.
                </p>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => onNavigate('report-found')}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 bg-white border border-[#191919] text-[#191919] text-sm font-medium hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors duration-200 whitespace-nowrap cursor-pointer"
                >
                  <span>Report Found</span>
                  <span
                    aria-hidden="true"
                    className="transition-transform duration-200 group-hover:translate-x-0.5"
                  >
                    &rarr;
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Track Existing Report Link */}
          <p className="mt-8 text-sm text-[#777777]">
            Already submitted a report?{' '}
            <button
              type="button"
              onClick={() => onNavigate('recovery')}
              className="font-medium text-[#191919] underline underline-offset-4 decoration-[#C66A42] hover:text-[#C66A42] transition-colors duration-200 cursor-pointer"
            >
              Track its status.
            </button>
          </p>
        </div>
      </main>

      {/* Minimal Footer */}
      <footer className="border-t border-[#E5E3DE] bg-[#F7F6F2]">
        <div className="max-w-[1160px] mx-auto px-5 sm:px-8 py-5 flex flex-wrap items-center justify-between gap-4 text-xs text-[#777777]">
          <span className="font-display text-sm font-semibold tracking-[-0.03em] text-[#191919]">
            FINDR
          </span>

          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setLegalModal('privacy')}
              className="hover:text-[#191919] transition-colors duration-200 cursor-pointer"
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => setLegalModal('terms')}
              className="hover:text-[#191919] transition-colors duration-200 cursor-pointer"
            >
              Terms
            </button>
          </div>
        </div>
      </footer>

      {/* Privacy Policy / Terms Modal */}
      {legalModal && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="legal-modal-title"
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setLegalModal(null);
                }
              }}
              className="fixed inset-0 z-50 bg-[#191919]/45 p-4 flex items-center justify-center"
            >
              <div className="bg-white border border-[#E5E3DE] max-w-lg w-full p-6 sm:p-7 space-y-4">
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#E5E3DE]">
                  <h2
                    id="legal-modal-title"
                    className="font-display text-lg font-semibold tracking-[-0.02em] text-[#191919]"
                  >
                    {legalModal === 'privacy' ? 'Privacy Policy' : 'Terms of Use'}
                  </h2>
                  <button
                    type="button"
                    aria-label="Close dialog"
                    onClick={() => setLegalModal(null)}
                    className="w-8 h-8 border border-[#E5E3DE] flex items-center justify-center text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {legalModal === 'privacy' ? (
                  <div className="space-y-3 text-sm text-[#777777] leading-relaxed">
                    <p>
                      FINDR uses item descriptions, uploaded photographs, locations, and timestamps
                      solely to identify potential lost-and-found matches.
                    </p>
                    <p>
                      Optional private identifying details are encrypted and kept isolated from
                      public views. Your name, email address, and personal contact details are never
                      automatically disclosed during matching or private in-app messaging.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 text-sm text-[#777777] leading-relaxed">
                    <p>
                      Use FINDR in good faith to report genuinely lost or found belongings. Do not
                      submit false ownership claims or sensitive identity documents in public
                      descriptions.
                    </p>
                    <p>
                      Ownership is verified privately between participants before arranging a
                      handover in a safe public location, and both the finder and owner confirm
                      completion to close a recovery.
                    </p>
                  </div>
                )}

                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setLegalModal(null)}
                    className="px-4 py-2 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
};
