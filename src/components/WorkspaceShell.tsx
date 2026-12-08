import React, { useState } from 'react';
import {
  Bell,
  CheckCheck,
  FilePlus2,
  FileSearch,
  LayoutGrid,
  LogOut,
  Menu,
  MessageSquare,
  PackageCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type { AppView, NotificationItem } from '../shared/types';

interface WorkspaceShellProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  isSignedIn: boolean;
  userName?: string | null;
  userEmail?: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  notifications: NotificationItem[];
  onMarkNotificationRead: (id: string) => void;
  onOpenNotification: (notification: NotificationItem) => void;
  pendingMatchesCount: number;
  unreadMessagesCount: number;
  pendingRecoveriesCount: number;
  previewRole?: 'owner' | 'finder';
  onSwitchPreviewRole?: (role: 'owner' | 'finder') => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: AppView;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutGrid },
  { id: 'report-lost', label: 'Report Lost', icon: FileSearch },
  { id: 'report-found', label: 'Report Found', icon: FilePlus2 },
  { id: 'matches', label: 'Matches', icon: Sparkles },
  { id: 'messages', label: 'Messages', icon: MessageSquare },
  { id: 'recovery', label: 'Recoveries', icon: PackageCheck },
];

const VIEW_TITLES: Record<AppView, string> = {
  landing: 'FINDR',
  dashboard: 'Dashboard',
  'report-lost': 'Report Lost',
  'report-found': 'Report Found',
  matches: 'Matches',
  messages: 'Messages',
  recovery: 'Recoveries',
};

export const WorkspaceShell: React.FC<WorkspaceShellProps> = ({
  activeView,
  onNavigate,
  isSignedIn,
  userName,
  userEmail,
  onSignIn,
  onSignOut,
  notifications,
  onMarkNotificationRead,
  onOpenNotification,
  pendingMatchesCount,
  unreadMessagesCount,
  pendingRecoveriesCount,
  previewRole = 'owner',
  onSwitchPreviewRole,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const unreadNotifCount = notifications.filter((n) => !n.read).length;

  const renderNavLinks = (onSelectExtra?: () => void) => (
    <nav aria-label="Main navigation" className="space-y-1">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = activeView === item.id;
        const counter =
          item.id === 'matches' && pendingMatchesCount > 0
            ? pendingMatchesCount
            : item.id === 'messages' && unreadMessagesCount > 0
            ? unreadMessagesCount
            : item.id === 'recovery' && pendingRecoveriesCount > 0
            ? pendingRecoveriesCount
            : null;

        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              onNavigate(item.id);
              onSelectExtra?.();
            }}
            aria-current={active ? 'page' : undefined}
            className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm transition-colors duration-150 cursor-pointer whitespace-nowrap ${
              active
                ? 'bg-[#191919] text-[#F7F6F2] font-medium'
                : 'text-[#575550] hover:text-[#191919] hover:bg-[#EFECE6]/75'
            }`}
          >
            <span className="flex items-center gap-3 truncate">
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </span>
            {counter !== null ? (
              <span
                className={`font-mono-tech text-xs tabular-nums ${
                  active ? 'text-[#E5E3DE]' : 'text-[#C66A42] font-medium'
                }`}
              >
                {counter}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );

  const renderPreviewRoleSwitcher = (closeDrawer?: () => void) => {
    if (isSignedIn || !onSwitchPreviewRole) return null;
    return (
      <div className="border-t border-[#E5E3DE] pt-3 space-y-2">
        <div className="flex items-center gap-1.5 text-xs text-[#777777]">
          <Users className="w-3.5 h-3.5 text-[#C66A42]" aria-hidden="true" />
          <span>Preview as</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Switch preview account">
          <button
            type="button"
            onClick={() => {
              onSwitchPreviewRole('owner');
              closeDrawer?.();
            }}
            aria-pressed={previewRole === 'owner'}
            className={`px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              previewRole === 'owner'
                ? 'bg-[#191919] text-[#F7F6F2]'
                : 'border border-[#E5E3DE] bg-white text-[#575550] hover:text-[#191919]'
            }`}
          >
            Owner
          </button>
          <button
            type="button"
            onClick={() => {
              onSwitchPreviewRole('finder');
              closeDrawer?.();
            }}
            aria-pressed={previewRole === 'finder'}
            className={`px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              previewRole === 'finder'
                ? 'bg-[#191919] text-[#F7F6F2]'
                : 'border border-[#E5E3DE] bg-white text-[#575550] hover:text-[#191919]'
            }`}
          >
            Finder
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#F7F6F2] text-[#191919] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 border-r border-[#E5E3DE] bg-[#F7F6F2] sticky top-0 h-screen">
        <div className="h-16 px-6 border-b border-[#E5E3DE] flex items-center">
          <button
            type="button"
            onClick={() => onNavigate('landing')}
            className="font-display text-lg font-semibold tracking-[-0.04em] text-[#191919] hover:text-[#C66A42] transition-colors cursor-pointer whitespace-nowrap"
          >
            FINDR
          </button>
        </div>

        <div className="flex-1 p-4 overflow-y-auto">{renderNavLinks()}</div>

        <div className="p-4 border-t border-[#E5E3DE] space-y-3">
          {isSignedIn ? (
            <div className="space-y-3">
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-[#191919] truncate">
                  {userName || 'Signed in'}
                </p>
                <p className="text-xs text-[#777777] truncate">{userEmail || ''}</p>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 border border-[#E5E3DE] bg-white text-xs font-medium text-[#191919] hover:border-[#191919] transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <button
                type="button"
                onClick={onSignIn}
                className="w-full px-3.5 py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
              >
                Sign In with Google
              </button>
              {renderPreviewRoleSwitcher()}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Minimal Workspace Header */}
        <header className="sticky top-0 z-20 h-16 bg-[#F7F6F2]/95 backdrop-blur-sm border-b border-[#E5E3DE] px-5 lg:px-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden w-10 h-10 -ml-2 flex items-center justify-center text-[#191919] cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <button
                type="button"
                onClick={() => onNavigate('landing')}
                className="text-[#777777] hover:text-[#191919] transition-colors hidden sm:inline cursor-pointer whitespace-nowrap"
              >
                FINDR
              </button>
              <span className="text-[#777777] hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-display text-base font-semibold tracking-[-0.02em] text-[#191919] truncate">
                {VIEW_TITLES[activeView]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {!isSignedIn ? (
              <button
                type="button"
                onClick={onSignIn}
                className="hidden sm:inline-flex px-3.5 py-2 border border-[#E5E3DE] bg-white text-xs font-medium text-[#191919] hover:border-[#191919] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign In
              </button>
            ) : null}

            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                aria-label={`Notifications (${unreadNotifCount} unread)`}
                aria-expanded={notifOpen}
                onClick={() => setNotifOpen((prev) => !prev)}
                className="relative h-10 px-3 border border-[#E5E3DE] bg-white hover:border-[#191919] transition-colors inline-flex items-center gap-2 text-xs font-medium cursor-pointer"
              >
                <Bell className="w-4 h-4" aria-hidden="true" />
                <span className="font-mono-tech tabular-nums">{unreadNotifCount}</span>
              </button>

              {notifOpen ? (
                <div
                  role="region"
                  aria-label="Notifications"
                  className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-[#E5E3DE] shadow-sm z-40"
                >
                  <div className="px-4 py-3 border-b border-[#E5E3DE] flex items-center justify-between">
                    <span className="text-xs font-medium text-[#191919]">
                      Notifications{' '}
                      <span className="text-[#777777] font-normal tabular-nums">
                        ({unreadNotifCount} unread)
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label="Close notifications"
                      onClick={() => setNotifOpen(false)}
                      className="text-[#777777] hover:text-[#191919] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {notifications.length === 0 ? (
                    <div className="p-6 text-xs text-[#777777] text-center">
                      No notifications yet. Match alerts, messages, and handover updates will appear
                      here.
                    </div>
                  ) : (
                    <ul className="max-h-80 overflow-y-auto divide-y divide-[#E5E3DE]">
                      {notifications.map((n) => (
                        <li
                          key={n.id}
                          className={`p-4 space-y-1.5 ${n.read ? 'bg-white' : 'bg-[#F7F6F2]'}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-xs font-medium text-[#191919]">{n.title}</p>
                            {!n.read ? (
                              <button
                                type="button"
                                aria-label={`Mark "${n.title}" as read`}
                                onClick={() => onMarkNotificationRead(n.id)}
                                className="text-[#777777] hover:text-[#C66A42] shrink-0 cursor-pointer"
                                title="Mark read"
                              >
                                <CheckCheck className="w-3.5 h-3.5" />
                              </button>
                            ) : null}
                          </div>
                          <p className="text-xs text-[#575550] leading-relaxed">{n.message}</p>
                          <div className="flex items-center justify-between pt-1">
                            <span className="text-[11px] text-[#777777] tabular-nums">
                              {new Date(n.createdAt).toLocaleString([], {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                            {n.relatedMatchId ? (
                              <button
                                type="button"
                                onClick={() => {
                                  onMarkNotificationRead(n.id);
                                  setNotifOpen(false);
                                  onOpenNotification(n);
                                }}
                                className="text-xs font-medium text-[#C66A42] hover:underline cursor-pointer"
                              >
                                {n.type === 'match_found'
                                  ? 'View Match'
                                  : n.type === 'handover_confirmed' ||
                                    n.type === 'recovery_completed'
                                  ? 'View Recovery'
                                  : 'Open Chat'}
                              </button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 max-w-[1200px] w-full mx-auto px-5 lg:px-10 py-8 lg:py-10">
          {children}
        </main>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
          className="fixed inset-0 z-50 lg:hidden flex"
        >
          <div
            className="fixed inset-0 bg-[#191919]/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-[#F7F6F2] border-r border-[#E5E3DE] h-full flex flex-col z-10">
            <div className="h-16 px-5 border-b border-[#E5E3DE] flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onNavigate('landing');
                }}
                className="font-display text-lg font-semibold tracking-[-0.04em]"
              >
                FINDR
              </button>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
                className="w-10 h-10 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 p-4 overflow-y-auto">
              {renderNavLinks(() => setMobileMenuOpen(false))}
            </div>
            <div className="p-4 border-t border-[#E5E3DE] space-y-3">
              {isSignedIn ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onSignOut();
                  }}
                  className="w-full py-2.5 border border-[#E5E3DE] bg-white text-xs font-medium"
                >
                  Sign Out ({userName || 'Member'})
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onSignIn();
                    }}
                    className="w-full py-2.5 bg-[#191919] text-[#F7F6F2] text-xs font-medium"
                  >
                    Sign In with Google
                  </button>
                  {renderPreviewRoleSwitcher(() => setMobileMenuOpen(false))}
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
