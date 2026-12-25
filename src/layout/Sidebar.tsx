import { fetchOperations } from '../lib/auth';
import React, { useState, useEffect } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { performSecureLogout, getVerifiedUserRole, ENABLE_MILLER_PORTAL } from '../lib/auth';
import { 
  ShoppingCart, 
  Package, 
  ClipboardList,
  Users, 
  User,
  HelpCircle, 
  LogOut,
  Calendar,
  Warehouse,
  BarChart3,
  CreditCard,
  Bell, 
  Calculator, 
  FileSpreadsheet, 
  BookOpen, 
  BookOpenCheck,
  Clock, 
  ChevronDown,
  ChevronLeft, 
  ChevronRight, 
  Download,
  Building2,
  MessageSquare
} from 'lucide-react';
import { cn } from '../lib/utils';

const navGroups = [
  { id: 'orders', label: 'Orders & logistics' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'management', label: 'Management' },
] as const;

const navItems = [
  { icon: ShoppingCart, label: 'Dashboard', path: '/admin', group: null, roles: ['admin', 'officer'] },
  { icon: Package, label: 'Placed Orders', path: '/placed-orders', group: 'orders', roles: ['admin', 'officer'] },
  { icon: ClipboardList, label: 'Offline Orders', path: '/offline-orders', group: 'orders', roles: ['admin', 'officer'] },
  { icon: Clock, label: 'Pending Loadings', path: '/pending-loadings', group: 'orders', roles: ['admin', 'officer'] },
  { icon: FileSpreadsheet, label: 'Arrival Entry', path: '/arrival-entry', group: 'orders', roles: ['admin', 'officer'] },
  { icon: MessageSquare, label: 'Miller Updates', path: '/miller-updates', group: 'orders', roles: ['admin', 'officer'] },
  { icon: CreditCard, label: 'Payments', path: '/payments', group: 'accounts', roles: ['admin', 'officer'] },
  { icon: BookOpen, label: 'Ledger', path: '/ledger', group: 'accounts', roles: ['admin', 'officer'] },
  { icon: Calculator, label: 'Patti Ledger', path: '/patti', group: 'accounts', roles: ['admin', 'officer'] },
  { icon: BookOpenCheck, label: 'Patti Book', path: '/patti-book', group: 'accounts', roles: ['admin', 'officer'] },
  { icon: Warehouse, label: 'Inventory', path: '/inventory', group: 'management', roles: ['admin', 'officer', 'employee'] },
  { icon: Calendar, label: 'Schedule', path: '/schedule', group: 'management', roles: ['admin', 'officer', 'employee'] },
  { icon: BarChart3, label: 'Analytics', path: '/analytics', group: 'management', roles: ['admin', 'officer'] },
  { icon: Users, label: 'Users', path: '/users', group: 'management', roles: ['admin', 'officer'] },
  { icon: Bell, label: 'Settings', path: '/settings', group: 'management', roles: ['admin', 'officer'] },
  { icon: Building2, label: 'Miller Portal', path: '/miller', group: null, roles: ['miller'] },
  { icon: User, label: 'Profile', path: '/employee/profile', group: null, roles: ['employee'] },
];

type NavItem = typeof navItems[number];
type NavGroupId = typeof navGroups[number]['id'];

interface SidebarProps {
  isCollapsed: boolean;
  setIsCollapsed: (collapsed: boolean) => void;
}

export default function Sidebar({ isCollapsed, setIsCollapsed }: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsedGroups, setCollapsedGroups] = useState<NavGroupId[]>([]);
  const [role, setRole] = useState(() => {
    try {
      return getVerifiedUserRole() || 'merchant';
    } catch {
      return 'merchant';
    }
  });

  const [unreadUpdates, setUnreadUpdates] = useState<number>(() => {
    try {
      const stored = localStorage.getItem('miller_updates_unread_count');
      if (stored !== null) return parseInt(stored, 10) || 0;
      const updates = localStorage.getItem('miller_updates');
      if (updates) {
        const parsed = JSON.parse(updates);
        return Array.isArray(parsed) ? parsed.filter((u: any) => !u.read).length : 0;
      }
      return 0;
    } catch {
      return 0;
    }
  });

  useEffect(() => {
    const updateUnread = () => {
      try {
        const stored = localStorage.getItem('miller_updates_unread_count');
        if (stored !== null) {
          setUnreadUpdates(parseInt(stored, 10) || 0);
          return;
        }
        const updates = localStorage.getItem('miller_updates');
        if (updates) {
          const parsed = JSON.parse(updates);
          if (Array.isArray(parsed)) {
            setUnreadUpdates(parsed.filter((u: any) => !u.read).length);
          }
        }
      } catch {}
    };

    const fetchBackendUnread = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await fetchOperations('/api/integration/miller-updates');
        if (res.ok) {
          const data = await res.json();
          if (data && typeof data.unreadCount === 'number') {
            setUnreadUpdates(data.unreadCount);
            localStorage.setItem('miller_updates_unread_count', String(data.unreadCount));
            if (Array.isArray(data.updates)) {
              localStorage.setItem('miller_updates', JSON.stringify(data.updates));
            }
          }
        }
      } catch {}
    };

    updateUnread();
    const initialTimer = setTimeout(fetchBackendUnread, 1800);

    const interval = setInterval(fetchBackendUnread, 30000);
    window.addEventListener('storage', updateUnread);
    window.addEventListener('miller-updates-changed', updateUnread);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
      window.removeEventListener('storage', updateUnread);
      window.removeEventListener('miller-updates-changed', updateUnread);
    };
  }, []);

  useEffect(() => {
    const handleSync = () => {
      try {
        setRole(getVerifiedUserRole() || 'merchant');
      } catch {}
    };
    window.addEventListener('storage', handleSync);
    window.addEventListener('role-changed', handleSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('role-changed', handleSync);
    };
  }, []);

  const filteredNavItems = navItems
    .filter(item => item.roles.includes(role))
    .filter(item => ENABLE_MILLER_PORTAL || item.path !== '/miller')
    .map(item => {
    if (role === 'employee') {
      if (item.path === '/inventory') return { ...item, label: 'Brand Rates' };
      if (item.path === '/schedule') return { ...item, label: 'Assigned Work' };
    }
    return item;
  });

  const currentPath = location.pathname.replace(/\/+$/, '');
  const activePath = currentPath === '/dashboard' || currentPath === '/admintejas1679'
    ? '/admin'
    : currentPath.startsWith('/order/') ? '/placed-orders' : currentPath;
  const showGroups = role === 'admin';
  const activeGroup = filteredNavItems.find(item => item.path === activePath)?.group;

  const renderNavItem = (item: NavItem) => (
    <NavLink
      key={item.path}
      to={item.path}
      title={isCollapsed ? item.label : undefined}
      aria-label={isCollapsed ? item.label : undefined}
      className={({ isActive }) => cn(
        'btn-tactile relative flex items-center gap-3 rounded-xl border text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 dark:focus-visible:outline-red-400',
        isCollapsed ? 'justify-center px-0 py-3' : 'px-3.5 py-2',
        isActive || item.path === activePath
          ? 'border-red-500/25 bg-red-500/10 text-red-700 dark:text-red-400'
          : 'border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-secondary dark:hover:bg-white/5 dark:hover:text-on-surface'
      )}
    >
      <item.icon className="size-5 shrink-0" aria-hidden="true" />
      {!isCollapsed && <span>{item.label}</span>}
      {item.path === '/miller-updates' && unreadUpdates > 0 && (
        isCollapsed ? (
          <span className="absolute right-2 top-2 size-2.5 rounded-full bg-red-600 ring-2 ring-white dark:ring-neutral-900" />
        ) : (
          <span className="ml-auto rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            {unreadUpdates > 99 ? '99+' : unreadUpdates}
          </span>
        )
      )}
    </NavLink>
  );

  const handleLogout = async () => {
    try {
      await performSecureLogout();
    } catch (err) {
      console.error('Logout error:', err);
    }
    navigate(role === 'employee' ? '/login?portal=employee' : (role === 'miller' && ENABLE_MILLER_PORTAL) ? '/login?portal=miller' : '/login?portal=admin');
  };

  return (
    <aside className={cn(
      "border-r border-slate-200/80 dark:border-white/10 bg-white/75 dark:bg-[#0c0d0e]/90 backdrop-blur-2xl shadow-[4px_0_24px_rgba(0,0,0,0.02)] flex flex-col h-full py-4 fixed left-0 top-0 bottom-0 transition-all duration-300 admin-font font-sf",
      "z-50 md:translate-x-0",
      "max-md:z-[60] max-md:w-64",
      isCollapsed ? "max-md:invisible max-md:-translate-x-full w-20" : "max-md:translate-x-0 w-64"
    )}>
      {/* Floating Collapse Toggle */}
      <button
        onClick={() => setIsCollapsed(!isCollapsed)}
        className="absolute top-6 -right-3 w-6 h-6 rounded-full bg-white dark:bg-surface-container-high border border-slate-200 dark:border-outline-variant shadow-md hidden md:flex items-center justify-center text-slate-500 hover:text-red-600 dark:text-secondary dark:hover:text-primary transition-all hover:scale-110 z-50 cursor-pointer"
        title={isCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
      >
        {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
      </button>

      <div 
        className={cn(
          "mb-8 flex items-center gap-3 transition-all duration-300 cursor-pointer overflow-hidden",
          isCollapsed ? "px-5 justify-center" : "px-6"
        )} 
        onClick={() => {
          const r = localStorage.getItem('userRole');
          if (r === 'merchant') navigate('/store');
          else if (r === 'employee') navigate('/employee/dashboard');
          else navigate('/admin');
        }}
      >
        <div className="w-10 h-10 rounded-xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 flex items-center justify-center shrink-0 p-1 shadow-sm">
          <img src="/logo.png" alt="Tejas Canvassing" className="w-full h-full object-contain" />
        </div>
        {!isCollapsed && (
          <div className="whitespace-nowrap transition-all duration-300">
            <h2 className="text-base font-bold text-slate-900 dark:text-white tracking-tight leading-tight">Tejas Canvassing</h2>
            <p className="text-[10px] uppercase tracking-widest text-red-600 dark:text-red-400 font-bold">MGMT</p>
          </div>
        )}
      </div>

      <nav aria-label="Workspace navigation" className="flex-1 space-y-2 overflow-y-auto px-3">
        {filteredNavItems.filter(item => !showGroups || item.group === null).map(renderNavItem)}
        {showGroups && navGroups.map(group => {
          const isCurrent = activeGroup === group.id;
          const isOpen = isCollapsed || isCurrent || !collapsedGroups.includes(group.id);
          const groupId = 'sidebar-' + group.id;
          return (
            <div key={group.id} className="space-y-1 border-t border-slate-200 pt-2 dark:border-white/10">
              {!isCollapsed && (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={groupId}
                  aria-disabled={isCurrent || undefined}
                  onClick={() => {
                    if (isCurrent) return;
                    setCollapsedGroups(groups => groups.includes(group.id)
                      ? groups.filter(id => id !== group.id)
                      : [...groups, group.id]
                    );
                  }}
                  className={cn(
                    'flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-sm font-semibold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-600 dark:focus-visible:outline-red-400',
                    isCurrent ? 'text-slate-950 dark:text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-secondary dark:hover:bg-white/5'
                  )}
                >
                  {group.label}
                  <ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', isOpen && 'rotate-180')} aria-hidden="true" />
                </button>
              )}
              <div id={groupId} hidden={!isOpen} className="space-y-1">
                {filteredNavItems.filter(item => item.group === group.id).map(renderNavItem)}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="px-3 mt-auto pt-4 border-t border-slate-200/80 dark:border-white/10 space-y-1.5">
        <button
          onClick={() => window.dispatchEvent(new Event('open-pwa-install-modal'))}
          title={isCollapsed ? "Download App" : undefined}
          className={cn(
            "btn-tactile w-full flex items-center text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 rounded-xl transition-all cursor-pointer font-bold",
            isCollapsed ? "justify-center px-0 py-3" : "gap-3 px-3.5 py-2.5"
          )}
        >
          <Download className="w-5 h-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          {!isCollapsed && <span className="text-xs font-bold whitespace-nowrap">Download App</span>}
        </button>

        <a
          href="tel:+919916416995"
          aria-label="Call the Broker Desk"
          title={isCollapsed ? "Call the Broker Desk" : undefined}
          className={cn(
            "btn-tactile w-full flex items-center text-secondary hover:bg-surface-container rounded-lg transition-all cursor-pointer",
            isCollapsed ? "justify-center px-0 py-3" : "gap-3 px-4 py-3"
          )}
        >
          <HelpCircle className="w-5 h-5 shrink-0" />
          {!isCollapsed && <span className="text-sm font-medium whitespace-nowrap">Broker Desk</span>}
        </a>
        <button 
          onClick={handleLogout}
          title={isCollapsed ? "Logout" : undefined}
          className={cn(
            "btn-tactile w-full flex items-center text-secondary hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 rounded-lg transition-all cursor-pointer",
            isCollapsed ? "justify-center px-0 py-3" : "gap-3 px-4 py-3"
          )}
        >
          <LogOut className="w-5 h-5 shrink-0" />
          {!isCollapsed && <span className="text-sm font-medium whitespace-nowrap">Logout</span>}
        </button>
      </div>
    </aside>
  );
}
