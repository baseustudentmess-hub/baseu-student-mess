import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Menu,
  X,
  ArrowLeftRight,
} from 'lucide-react';
import { motionTokens } from '../tokens';
import { StatusBadge } from './StatusBadge';
import type { UserRole } from '../../types/portal';

export interface NavItem<T extends string = string> {
  id: T;
  label: string;
  mobileLabel?: string;
  icon: React.ReactNode;
  badgeCount?: number;
  phaseNote?: string;
}

export const UniversityWordmark: React.FC<{
  compact?: boolean;
  dark?: boolean;
}> = ({ compact = false, dark = false }) => {
  return (
    <div className="flex items-center gap-3 min-w-0">
      <div
        className={[
          'w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border font-editorial font-semibold text-base tracking-tight',
          dark
            ? 'bg-white/10 border-white/15 text-[#C8AD7F]'
            : 'bg-[#142238] border-[#142238] text-[#C8AD7F]',
        ].join(' ')}
        aria-hidden="true"
      >
        B
      </div>
      {!compact && (
        <div className="min-w-0">
          <p
            className={[
              'text-xs font-semibold tracking-[0.06em] uppercase truncate',
              dark ? 'text-white/95' : 'text-[#142238]',
            ].join(' ')}
          >
            BASE University
          </p>
          <p
            className={[
              'text-[11px] truncate',
              dark ? 'text-white/60' : 'text-[#5F6B78]',
            ].join(' ')}
          >
            Mess &amp; Dining Ledger
          </p>
        </div>
      )}
    </div>
  );
};

interface SidebarProps<T extends string> {
  items: NavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  role: UserRole;
  userName: string;
  userIdentifier: string;
  onLogout: () => void;
  onSwitchView?: () => void;
}

export function DesktopSidebar<T extends string>({
  items,
  activeId,
  onSelect,
  collapsed,
  onToggleCollapse,
  role,
  userName,
  userIdentifier,
  onLogout,
  onSwitchView,
}: SidebarProps<T>) {
  return (
    <aside
      aria-label="Primary navigation"
      className={[
        'hidden md:flex flex-col shrink-0 bg-white border-r border-[#142238]/10 transition-[width] duration-200 ease-out h-screen sticky top-0 z-30',
        collapsed ? 'w-[76px]' : 'w-[260px]',
      ].join(' ')}
    >
      {/* Top Brand + Collapse toggle */}
      <div className="h-16 px-4 flex items-center justify-between border-b border-[#142238]/8">
        <UniversityWordmark compact={collapsed} />
        <button
          type="button"
          onClick={onToggleCollapse}
          className="p-1.5 rounded-lg text-[#5F6B78] hover:text-[#142238] hover:bg-[#F7F7F3] transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#142238]/30"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? (
            <ChevronRight className="w-4 h-4" />
          ) : (
            <ChevronLeft className="w-4 h-4" />
          )}
        </button>
      </div>

      {/* Role tag */}
      {!collapsed && (
        <div className="px-4 pt-4 pb-2 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-[0.09em] text-[#5F6B78]">
            {role === 'admin'
              ? 'Operations Console'
              : role === 'staff'
              ? 'Mess Counter'
              : role === 'teacher'
              ? 'Faculty Portal'
              : 'Resident Portal'}
          </span>
          <StatusBadge
            tone={role === 'admin' || role === 'staff' ? 'compulsory' : 'approved'}
            label={
              role === 'admin'
                ? 'Admin'
                : role === 'staff'
                ? 'Staff'
                : role === 'teacher'
                ? 'Faculty'
                : 'Verified'
            }
          />
        </div>
      )}

      {/* Navigation items */}
      <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto">
        {items.map((item) => {
          const isActive = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-current={isActive ? 'page' : undefined}
              title={collapsed ? item.label : undefined}
              className={[
                'relative w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-[#142238]/30',
                collapsed ? 'justify-center' : 'justify-start',
                isActive
                  ? 'text-[#142238]'
                  : 'text-[#5F6B78] hover:text-[#202A36] hover:bg-[#F7F7F3]/80',
              ].join(' ')}
            >
              {isActive && (
                <motion.span
                  layoutId={`sidebar-active-${role}`}
                  transition={motionTokens.springSnappy}
                  className="absolute inset-0 rounded-xl bg-[#F7F7F3] border border-[#142238]/10"
                />
              )}
              <span
                className={[
                  'relative z-10 shrink-0',
                  isActive ? 'text-[#142238]' : 'text-[#5F6B78]',
                ].join(' ')}
              >
                {item.icon}
              </span>
              {!collapsed && (
                <span className="relative z-10 flex-1 text-left truncate">
                  {item.label}
                </span>
              )}
              {!collapsed &&
                typeof item.badgeCount === 'number' &&
                item.badgeCount > 0 && (
                  <span className="relative z-10 tabular-nums text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#142238] text-white">
                    {item.badgeCount}
                  </span>
                )}
            </button>
          );
        })}
      </nav>

      {/* Bottom profile & sign out */}
      <div className="p-3 border-t border-[#142238]/8 space-y-2">
        {onSwitchView && (
          <button
            type="button"
            onClick={onSwitchView}
            title={
              role === 'student'
                ? 'Switch to Admin Operations View'
                : 'Switch to Student Portal View'
            }
            className={[
              'w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-[#34465D] bg-[#F7F7F3] hover:bg-[#EFEFE8] border border-[#142238]/8 transition-colors cursor-pointer',
              collapsed ? 'justify-center' : 'justify-start',
            ].join(' ')}
          >
            <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
            {!collapsed && (
              <span className="truncate">
                {role === 'student' ? 'Preview Admin View' : 'Preview Student View'}
              </span>
            )}
          </button>
        )}

        <div
          className={[
            'flex items-center gap-2.5 px-2.5 py-2 rounded-xl',
            collapsed ? 'justify-center' : 'justify-between',
          ].join(' ')}
        >
          {!collapsed && (
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#202A36] truncate">
                {userName}
              </p>
              <p className="text-[11px] text-[#5F6B78] tabular-nums truncate">
                {userIdentifier}
              </p>
            </div>
          )}
          <button
            type="button"
            onClick={onLogout}
            className="p-2 rounded-lg text-[#5F6B78] hover:text-[#9E342D] hover:bg-[#FDF2F1] transition-colors cursor-pointer shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9E342D]/30"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}

/**
 * Student Mobile Bottom Navigation (exclusively for Student views on <md screens).
 */
export function MobileBottomNav<T extends string>({
  items,
  activeId,
  onSelect,
}: {
  items: NavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
}) {
  return (
    <nav
      aria-label="Student mobile navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#142238]/10 px-2 pb-[env(safe-area-inset-bottom)]"
    >
      <div
        className="grid h-16"
        style={{
          gridTemplateColumns: `repeat(${Math.max(items.length, 1)}, minmax(0, 1fr))`,
        }}
      >
        {items.map((item) => {
          const isActive = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={[
                'relative flex flex-col items-center justify-center gap-1 px-1 text-[10px] font-medium transition-colors cursor-pointer focus:outline-none',
                isActive ? 'text-[#142238]' : 'text-[#5F6B78]',
              ].join(' ')}
            >
              <span
                className={[
                  'relative p-1.5 rounded-lg transition-colors',
                  isActive ? 'bg-[#142238] text-white' : 'text-[#5F6B78]',
                ].join(' ')}
              >
                {item.icon}
                {typeof item.badgeCount === 'number' &&
                  item.badgeCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#C8AD7F] ring-2 ring-white" />
                  )}
              </span>
              <span className="truncate max-w-full">
                {item.mobileLabel ?? item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/**
 * Admin Mobile Slide-Over Menu (distinct from student bottom navigation).
 */
export function AdminMobileDrawer<T extends string>({
  open,
  onClose,
  items,
  activeId,
  onSelect,
  userName,
  userIdentifier,
  onLogout,
  onSwitchView,
}: {
  open: boolean;
  onClose: () => void;
  items: NavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  userName: string;
  userIdentifier: string;
  onLogout: () => void;
  onSwitchView?: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div
          className="md:hidden fixed inset-0 z-50 flex"
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation menu"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionTokens.durationFast }}
            onClick={onClose}
            className="fixed inset-0 bg-[#142238]/45"
          />

          <motion.aside
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{
              duration: motionTokens.durationBase,
              ease: motionTokens.easeOut,
            }}
            className="relative z-10 w-72 max-w-[82vw] bg-white h-full flex flex-col border-r border-[#142238]/10 shadow-2xl"
          >
            <div className="h-16 px-4 flex items-center justify-between border-b border-[#142238]/8">
              <UniversityWordmark />
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-lg text-[#5F6B78] hover:text-[#142238] cursor-pointer"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-4 pt-4 pb-2 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-[0.09em] text-[#5F6B78]">
                Operations Console
              </span>
              <StatusBadge tone="compulsory" label="Admin" />
            </div>

            <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto">
              {items.map((item) => {
                const isActive = item.id === activeId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => {
                      onSelect(item.id);
                      onClose();
                    }}
                    className={[
                      'w-full flex items-center justify-between px-3 py-3 rounded-xl text-sm font-medium transition-colors cursor-pointer',
                      isActive
                        ? 'bg-[#F7F7F3] text-[#142238] border border-[#142238]/10'
                        : 'text-[#5F6B78] hover:text-[#202A36]',
                    ].join(' ')}
                  >
                    <span className="flex items-center gap-3">
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                    {typeof item.badgeCount === 'number' &&
                      item.badgeCount > 0 && (
                        <span className="tabular-nums text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#142238] text-white">
                          {item.badgeCount}
                        </span>
                      )}
                  </button>
                );
              })}
            </nav>

            <div className="p-4 border-t border-[#142238]/8 space-y-3">
              {onSwitchView && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSwitchView();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-[#34465D] bg-[#F7F7F3] border border-[#142238]/10 cursor-pointer"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  <span>Preview Student View</span>
                </button>
              )}

              <div className="flex items-center justify-between pt-1">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#202A36] truncate">
                    {userName}
                  </p>
                  <p className="text-[11px] text-[#5F6B78] tabular-nums truncate">
                    {userIdentifier}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-[#9E342D] bg-[#FDF2F1] cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign out
                </button>
              </div>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

interface TopHeaderProps {
  title: string;
  subtitle?: string;
  breadcrumb?: string;
  role: UserRole;
  userName?: string;
  userEmail?: string;
  userIdentifier?: string;
  onOpenMobileMenu?: () => void;
  onSwitchView?: () => void;
  onLogout: () => void;
  rightSlot?: React.ReactNode;
}

export const PortalHeader: React.FC<TopHeaderProps> = ({
  title,
  subtitle,
  breadcrumb,
  role,
  userName,
  userEmail,
  userIdentifier,
  onOpenMobileMenu,
  onSwitchView,
  onLogout,
  rightSlot,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [menuOpen]);

  const initials = (userName ?? (role === 'admin' ? 'Admin' : 'Student'))
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <header className="sticky top-0 z-20 bg-[#F7F7F3]/90 backdrop-blur-md border-b border-[#142238]/8">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {(role === 'admin' || role === 'staff') && onOpenMobileMenu && (
            <button
              type="button"
              onClick={onOpenMobileMenu}
              className="md:hidden p-2 -ml-2 rounded-lg text-[#142238] hover:bg-white border border-transparent hover:border-[#142238]/10 cursor-pointer"
              aria-label="Open admin menu"
            >
              <Menu className="w-5 h-5" />
            </button>
          )}
          {role === 'student' && (
            <div className="md:hidden shrink-0 hidden min-[420px]:block">
              <UniversityWordmark compact />
            </div>
          )}
          <div className="min-w-0">
            {breadcrumb && (
              <p className="hidden sm:block text-[10px] font-semibold uppercase tracking-[0.08em] text-[#5F6B78] leading-none mb-1">
                {breadcrumb}
              </p>
            )}
            <h1 className="text-[15px] sm:text-lg font-semibold text-[#142238] tracking-[-0.015em] truncate leading-tight">
              {title}
            </h1>
            {subtitle && (
              <p className="text-xs text-[#5F6B78] truncate hidden lg:block">
                {subtitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          {rightSlot}
          {onSwitchView && (
            <button
              type="button"
              onClick={onSwitchView}
              className="md:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#34465D] bg-white border border-[#142238]/12 cursor-pointer"
              title={
                role === 'student'
                  ? 'Switch to Admin View'
                  : 'Switch to Student View'
              }
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>{role === 'student' ? 'Admin' : 'Student'}</span>
            </button>
          )}

          {/* Account Menu Dropdown */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label="Account menu"
              className="inline-flex items-center gap-2 h-9 pl-1.5 pr-2.5 rounded-xl bg-white border border-[#142238]/12 hover:border-[#142238]/25 text-xs font-medium text-[#142238] transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#142238]/30"
            >
              <span className="w-6 h-6 rounded-lg bg-[#142238] text-[#C8AD7F] font-semibold text-[11px] flex items-center justify-center shrink-0">
                {initials || 'B'}
              </span>
              <span className="hidden sm:inline max-w-[120px] truncate">
                {userName ?? (role === 'admin' ? 'Admin' : 'Resident')}
              </span>
              <ChevronDown
                className={[
                  'w-3.5 h-3.5 text-[#5F6B78] transition-transform duration-150',
                  menuOpen ? 'rotate-180' : '',
                ].join(' ')}
              />
            </button>

            <AnimatePresence>
              {menuOpen && (
                <motion.div
                  role="menu"
                  initial={{ opacity: 0, y: 6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{
                    duration: motionTokens.durationFast,
                    ease: motionTokens.easeOut,
                  }}
                  className="absolute right-0 mt-2 w-64 rounded-2xl bg-white border border-[#142238]/12 shadow-[0_14px_34px_rgba(20,34,56,0.12)] py-2 z-50"
                >
                  <div className="px-4 py-2.5 border-b border-[#142238]/8 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#142238] truncate">
                        {userName}
                      </p>
                      <StatusBadge
                        tone={role === 'admin' ? 'compulsory' : 'approved'}
                        label={role === 'admin' ? 'Admin' : 'Student'}
                      />
                    </div>
                    {userIdentifier && (
                      <p className="text-[11px] text-[#5F6B78] tabular-nums">
                        {userIdentifier}
                      </p>
                    )}
                    {userEmail && (
                      <p className="text-[11px] text-[#5F6B78] truncate">
                        {userEmail}
                      </p>
                    )}
                  </div>

                  <div className="px-2 pt-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onLogout();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-[#9E342D] hover:bg-[#FDF2F1] transition-colors cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign out of portal</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </header>
  );
};
