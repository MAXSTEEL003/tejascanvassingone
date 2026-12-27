import { AdminBackupReminder } from '../components/AdminBackupReminder';
import { 
  Search, 
  Bell, 
  Settings, 
  ArrowRight, 
  Moon, 
  Sun, 
  Menu,
  ExternalLink,
  ShieldCheck,
  User,
  Sliders,
  Download,
  Sparkles,
  LogOut
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../lib/utils';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import React, { useEffect, useState, useRef } from 'react';
import { getVerifiedUserRole, performSecureLogout } from '../lib/auth';
import { useTheme } from '../hooks/useTheme';

export default function Navbar({ 
  onSearchClick, 
  isSidebarCollapsed = false,
  onToggleSidebar
}: { 
  onSearchClick?: () => void;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();

  const { isDark, toggleTheme } = useTheme();

  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isSettingsMenuOpen, setIsSettingsMenuOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const updatesTrigger = useRef<HTMLButtonElement>(null);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setIsNotifOpen(false);
      }
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setIsSettingsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const [role, setRole] = useState(() => {
    try {
      return getVerifiedUserRole() || 'merchant';
    } catch {
      return 'merchant';
    }
  });

  const [userName, setUserName] = useState(() => {
    try {
      const r = getVerifiedUserRole() || 'merchant';
      const stored = localStorage.getItem('userName');
      const cleanStored = stored && stored.includes('@') ? stored.split('@')[0].toUpperCase() : stored;
      return cleanStored || (r === 'admin' ? 'Tejas Canvassing' : r === 'merchant' ? 'Wholesale Merchant' : 'Procurement Staff');
    } catch {
      return 'Wholesale Merchant';
    }
  });

  useEffect(() => {
    const handleSync = () => {
      try {
        const r = getVerifiedUserRole() || 'merchant';
        setRole(r);
        const stored = localStorage.getItem('userName');
        const cleanStored = stored && stored.includes('@') ? stored.split('@')[0].toUpperCase() : stored;
        setUserName(cleanStored || (r === 'admin' ? 'Tejas Canvassing' : r === 'merchant' ? 'Wholesale Merchant' : 'Procurement Staff'));
      } catch {}
    };
    window.addEventListener('storage', handleSync);
    window.addEventListener('role-changed', handleSync);
    window.addEventListener('profile-updated', handleSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('role-changed', handleSync);
      window.removeEventListener('profile-updated', handleSync);
    };
  }, []);

  const initials = userName.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'TC';
  const roleLabel = role === 'admin' ? 'Global Procurement' : role === 'employee' ? 'Warehouse Staff' : 'Merchant Buyer';
  const showSearch = role === 'admin';
  const isAdminSide = role === 'admin' || role === 'employee' || [
    '/admin', '/dashboard', '/payments', '/inventory', '/arrival-entry', 
    '/patti', '/ledger', '/placed-orders', '/pending-loadings', 
    '/users', '/analytics', '/schedule', '/settings'
  ].some(p => location.pathname.startsWith(p));

  const isMac = typeof window !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent);


  return (
    <>
      <header className={cn(
        "fixed top-0 right-0 z-40 bg-white/75 dark:bg-[#0c0d0e]/85 backdrop-blur-2xl border-b border-slate-200/80 dark:border-white/10 shadow-[0_4px_24px_rgba(0,0,0,0.03)] dark:shadow-none transition-all duration-300 left-0 w-full md:w-auto admin-font font-sf",
        "pt-[env(safe-area-inset-top,0px)]",
        isSidebarCollapsed ? "md:left-20" : "md:left-64"
      )}>
        <div className="flex h-16 w-full items-center justify-between px-3 md:px-6">
          <div className="mr-2 flex min-w-0 max-w-sm flex-1 items-center gap-2">
          {/* Mobile hamburger navigation bar toggle */}
          <button
            onClick={onToggleSidebar}
            className="md:hidden p-2 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10 rounded-lg transition-colors shrink-0 cursor-pointer"
            title="Toggle Menu"
          >
            <Menu className="w-5 h-5 text-slate-800 dark:text-on-surface" />
          </button>

          {showSearch && (
            <button
              type="button"
              onClick={onSearchClick}
              aria-haspopup="dialog"
              aria-keyshortcuts="Control+K Meta+K"
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-100 px-3 text-left text-sm font-medium text-slate-700 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10 dark:focus-visible:outline-red-400"
            >
              <Search className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">Search workspace</span>
              <kbd className="hidden shrink-0 rounded border border-outline-variant px-1.5 py-0.5 text-xs font-normal text-secondary lg:block" aria-hidden="true">{isMac ? '⌘' : 'Ctrl'} K</kbd>
            </button>
          )}

        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-3">
          {/* Grain Journey Scroll Link - Hidden for Admin Side */}
          {!isAdminSide && (
            <button
              onClick={() => {
                if (window.location.pathname === '/about') {
                  const el = document.getElementById('grain-journey');
                  if (el) {
                    el.scrollIntoView({ behavior: 'smooth' });
                    return;
                  }
                }
                navigate('/about');
              }}
              className="px-2.5 py-1.5 text-amber-700 dark:text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/20 rounded-xl transition-all cursor-pointer flex items-center gap-1.5 text-xs font-bold shadow-2xs"
              title="Experience Grain Journey on About Page"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
              <span className="hidden sm:inline">Grain Journey</span>
            </button>
          )}

          {/* PWA Download / Add to Home Screen Button */}
          <button
            onClick={() => window.dispatchEvent(new Event('open-pwa-install-modal'))}
            className="btn-tactile hidden items-center gap-1.5 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-500/20 sm:flex dark:text-emerald-400"
            title="Download App / Add to Home Screen"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Install App</span>
          </button>

          {/* Dark / Light Mode Toggle */}
          <button 
            onClick={toggleTheme}
            className="btn-tactile p-2 text-secondary hover:bg-surface-container rounded-lg transition-colors cursor-pointer"
            title={isDark ? "Switch to Light Mode" : "Switch to Night Mode"}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            aria-pressed={isDark}
          >
            {isDark ? <Sun className="w-5 h-5 text-primary" /> : <Moon className="w-5 h-5" />}
          </button>

          {role === 'admin' && (
            <div className="relative" ref={notifRef} onKeyDown={event => {
              if (event.key === 'Escape' && isNotifOpen) {
                event.stopPropagation();
                setIsNotifOpen(false);
                updatesTrigger.current?.focus();
              }
            }}>
              <button
                ref={updatesTrigger}
                type="button"
                aria-label="Order updates"
                aria-expanded={isNotifOpen}
                aria-controls="admin-order-updates"
                onClick={() => {
                  setIsNotifOpen(!isNotifOpen);
                  setIsSettingsMenuOpen(false);
                }}
                className="grid size-11 place-items-center rounded-lg text-secondary hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 dark:focus-visible:outline-red-400"
              >
                <Bell className="size-5" aria-hidden="true" />
              </button>
              <section
                id="admin-order-updates"
                aria-labelledby="admin-order-updates-title"
                hidden={!isNotifOpen}
                className="fixed inset-x-3 top-[calc(4rem+env(safe-area-inset-top,0px))] z-50 rounded-2xl border border-outline-variant bg-surface-container-high p-4 text-on-surface shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80"
              >
                <h2 id="admin-order-updates-title" className="text-sm font-bold">Order updates</h2>
                <div className="mt-2 space-y-1">
                  <Link to="/miller-updates" onClick={() => setIsNotifOpen(false)} className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-sm font-semibold hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-red-600">
                    Miller updates <ArrowRight className="size-4" aria-hidden="true" />
                  </Link>
                  <Link to="/settings" onClick={() => setIsNotifOpen(false)} className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-sm font-semibold hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-red-600">
                    PO notification history <ArrowRight className="size-4" aria-hidden="true" />
                  </Link>
                </div>
              </section>
            </div>
          )}

          {/* Settings Button & Quick Menu */}
          <div className="relative" ref={settingsRef}>
            <button 
              onClick={() => {
                setIsSettingsMenuOpen(!isSettingsMenuOpen);
                setIsNotifOpen(false);
              }}
              className={cn(
                "p-2 rounded-lg transition-all cursor-pointer relative",
                isSettingsMenuOpen || location.pathname === '/settings'
                  ? "bg-primary/10 text-primary ring-2 ring-primary/20" 
                  : "text-secondary hover:bg-surface-container hover:text-on-surface"
              )}
              title="Settings & System Preferences"
            >
              <Settings className="w-5 h-5" />
            </button>

            {/* Quick Settings Dropdown */}
            <AnimatePresence>
              {isSettingsMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 8, scale: 0.96 }}
                  transition={{ duration: 0.15 }}
                  className="absolute right-0 mt-2 w-72 bg-surface-container-high border border-outline-variant rounded-2xl shadow-2xl z-50 overflow-hidden text-on-surface font-sans"
                >
                  <div className="p-4 border-b border-outline-variant/50 bg-surface-container flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="p-1.5 bg-primary/10 text-primary rounded-lg">
                        <Settings className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="text-xs font-black uppercase tracking-wider text-on-surface">Quick Settings</h4>
                        <p className="text-[10px] text-secondary">System configuration</p>
                      </div>
                    </div>
                  </div>

                  <div className="p-2 space-y-1">
                    {role !== 'employee' && (
                      <>
                        <button
                          onClick={() => {
                            setIsSettingsMenuOpen(false);
                            navigate('/settings');
                          }}
                          className="w-full px-3 py-2.5 text-left text-xs font-bold rounded-xl hover:bg-surface-container flex items-center justify-between transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5">
                            <Sliders className="w-4 h-4 text-primary" />
                            PO & Notification Settings
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-secondary" />
                        </button>

                        <button
                          onClick={() => {
                            setIsSettingsMenuOpen(false);
                            navigate('/users');
                          }}
                          className="w-full px-3 py-2.5 text-left text-xs font-bold rounded-xl hover:bg-surface-container flex items-center justify-between transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5">
                            <User className="w-4 h-4 text-emerald-500" />
                            Stakeholders & Buyers
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-secondary" />
                        </button>

                        <button
                          onClick={() => {
                            setIsSettingsMenuOpen(false);
                            navigate('/patti');
                          }}
                          className="w-full px-3 py-2.5 text-left text-xs font-bold rounded-xl hover:bg-surface-container flex items-center justify-between transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5">
                            <ShieldCheck className="w-4 h-4 text-teal-500" />
                            Patti Ledger & Print Setup
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-secondary" />
                        </button>
                      </>
                    )}

                    {role === 'employee' && (
                      <button
                        onClick={() => {
                          setIsSettingsMenuOpen(false);
                          navigate('/employee/profile');
                        }}
                        className="w-full px-3 py-2.5 text-left text-xs font-bold rounded-xl hover:bg-surface-container flex items-center justify-between transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5">
                          <User className="w-4 h-4 text-emerald-500" />
                          Operations Staff Profile
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-secondary" />
                      </button>
                    )}

                    <button
                      onClick={() => {
                        toggleTheme();
                        setIsSettingsMenuOpen(false);
                      }}
                      className="w-full px-3 py-2.5 text-left text-xs font-bold rounded-xl hover:bg-surface-container flex items-center justify-between transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-blue-500" />}
                        Theme: {isDark ? 'Dark Mode' : 'Light Mode'}
                      </span>
                      <span className="text-[10px] text-secondary uppercase font-semibold">Toggle</span>
                    </button>
                  </div>

                  <div className="p-2.5 bg-surface-container border-t border-outline-variant/50 space-y-1.5">
                    {role !== 'employee' && (
                      <button
                        onClick={() => {
                          setIsSettingsMenuOpen(false);
                          navigate('/settings');
                        }}
                        className="w-full py-2 bg-primary text-on-primary text-xs font-bold rounded-xl hover:opacity-90 transition-opacity flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                      >
                        Open Full Settings
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        setIsSettingsMenuOpen(false);
                        await performSecureLogout();
                        navigate(role === 'employee' ? '/login?portal=employee' : '/login?portal=admin');
                      }}
                      className="w-full py-2 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer border border-rose-500/20"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="mx-1 hidden h-8 w-px bg-outline-variant sm:block" />

          <Link
            to={role === 'employee' ? '/employee/profile' : role === 'merchant' ? '/profile' : role === 'admin' ? '/settings?tab=profile' : '/settings'}
            aria-label="Account settings"
            className="flex min-h-11 min-w-11 items-center justify-center gap-3 rounded-xl p-1 hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 dark:focus-visible:outline-red-400"
          >
            <div className="hidden text-right sm:block">
              <p className="text-sm font-bold text-on-surface">{userName}</p>
              <p className="text-[10px] font-semibold uppercase text-secondary">{roleLabel}</p>
            </div>
            <span aria-hidden="true" className="relative grid size-8 shrink-0 place-items-center rounded-full border border-outline-variant bg-surface-container text-xs font-bold text-on-surface">
              {initials}
              {role === 'admin' && <AdminBackupReminder indicator />}
            </span>
          </Link>
        </div>
        </div>
      </header>
    </>
  );
}
