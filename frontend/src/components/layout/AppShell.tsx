import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  ShoppingBag,
  CalendarDays,
  Users,
  Hammer,
  CalendarCheck2,
  ListChecks,
  Package,
  MonitorSpeaker,
  ReceiptIndianRupee,
  Banknote,
  Wallet,
  Bell,
  FileBarChart2,
  Settings,
  Search,
  Plus,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Download,
  MoreHorizontal,
  X,
  UserCircle2,
  KeyRound,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { GlobalSearchModal } from './GlobalSearchModal';
import { NotificationDrawer } from './NotificationDrawer';
import { QuickAddSheet } from './QuickAddSheet';
import { LoadingState } from '../ui/Primitives';

const NAV_GROUPS = [
  {
    label: 'Core',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, exact: true },
      { to: '/orders', label: 'Orders', icon: ShoppingBag },
      { to: '/calendar', label: 'Calendar', icon: CalendarDays },
    ],
  },
  {
    label: 'CRM & Crew',
    items: [
      { to: '/customers', label: 'Customers', icon: Users },
      { to: '/karigars', label: 'Karigars', icon: Hammer },
      { to: '/attendance', label: 'Attendance', icon: CalendarCheck2 },
      { to: '/tasks', label: 'Work Progress', icon: ListChecks },
    ],
  },
  {
    label: 'Inventory & Gear',
    items: [
      { to: '/materials', label: 'Materials', icon: Package },
      { to: '/equipment', label: 'Equipment', icon: MonitorSpeaker },
    ],
  },
  {
    label: 'Finance',
    items: [
      { to: '/expenses', label: 'Expenses', icon: ReceiptIndianRupee },
      { to: '/salaries', label: 'Salaries', icon: Banknote },
      { to: '/customer-payments', label: 'Customer Payments', icon: Wallet },
    ],
  },
  {
    label: 'Operations',
    items: [
      { to: '/notifications', label: 'Notifications', icon: Bell },
      { to: '/reports', label: 'Reports', icon: FileBarChart2 },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/orders': 'Orders',
  '/orders/new': 'New Order',
  '/orders/import': 'Excel / CSV Import',
  '/calendar': 'Calendar & Scheduling',
  '/customers': 'Customers',
  '/karigars': 'Karigars & Crew',
  '/attendance': 'Attendance',
  '/tasks': 'Work Progress',
  '/materials': 'Materials & Inventory',
  '/equipment': 'Equipment Inventory',
  '/expenses': 'Expenses',
  '/salaries': 'Karigar Salaries & Payouts',
  '/customer-payments': 'Customer Payments',
  '/notifications': 'Notifications & Reminders',
  '/reports': 'Reports & Exports',
  '/settings': 'Settings & Configuration',
};

export function AppShell() {
  const { admin, businessName, logoDataUrl, logout, installPromptAvailable, triggerInstallPrompt } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [collapsed, setCollapsed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await api.get('/api/notifications');
      setNotifications(data.notifications || []);
      setUnreadCount(Number(data.unreadCount || 0));
    } catch {
      // ignore polling error
    }
  }, []);

  useEffect(() => {
    loadNotifications();
    const timer = setInterval(loadNotifications, 60_000);
    return () => clearInterval(timer);
  }, [loadNotifications]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const currentTitle =
    ROUTE_TITLES[location.pathname] ||
    (location.pathname.startsWith('/orders/')
      ? 'Order Workspace'
      : location.pathname.startsWith('/customers/')
      ? 'Customer Profile'
      : location.pathname.startsWith('/karigars/')
      ? 'Karigar Profile'
      : 'Prisha Production');

  return (
    <div className="min-h-screen bg-[#171717] text-white flex">
      {/* Desktop Left Collapsible Sidebar */}
      <aside
        className={`hidden md:flex flex-col shrink-0 bg-[#111111] border-r border-[#383838] transition-all duration-200 sticky top-0 h-screen ${
          collapsed ? 'w-[68px]' : 'w-[238px]'
        }`}
      >
        <div className="h-14 px-3.5 border-b border-[#383838] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 cursor-pointer" onClick={() => navigate('/')}>
            {logoDataUrl ? (
              <img src={logoDataUrl} alt="Logo" className="w-8 h-8 rounded-lg object-cover shrink-0 border border-[#383838]" />
            ) : (
              <div className="w-8 h-8 rounded-lg bg-[#F4A261] text-[#111111] font-bold flex items-center justify-center shrink-0 text-sm">
                P
              </div>
            )}
            {!collapsed && (
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white truncate">{businessName}</div>
                <div className="text-[10px] text-[#A3A3A3] truncate">Business OS</div>
              </div>
            )}
          </div>
          <button
            onClick={() => setCollapsed(c => !c)}
            className="p-1 rounded-md text-[#A3A3A3] hover:text-white hover:bg-[#242424] shrink-0"
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-3 px-2 space-y-4">
          {NAV_GROUPS.map(group => (
            <div key={group.label}>
              {!collapsed && (
                <div className="px-2.5 mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#666666]">
                  {group.label}
                </div>
              )}
              <div className="space-y-0.5">
                {group.items.map(item => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.exact}
                    title={collapsed ? item.label : undefined}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors ${
                        isActive
                          ? 'bg-[#F4A261]/15 text-[#F4A261] border border-[#F4A261]/30'
                          : 'text-[#A3A3A3] hover:text-white hover:bg-[#1E1E1E] border border-transparent'
                      }`
                    }
                  >
                    <item.icon className="w-4 h-4 shrink-0" />
                    {!collapsed && <span className="truncate flex-1">{item.label}</span>}
                    {!collapsed && item.to === '/notifications' && unreadCount > 0 && (
                      <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-[#F4A261] text-[#111111]">
                        {unreadCount}
                      </span>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        {!collapsed && (
          <div className="p-3 border-t border-[#383838] text-[11px] text-[#737373]">
            One Business. One Account. Every Device.
          </div>
        )}
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="h-14 bg-[#111111]/95 backdrop-blur-xs border-b border-[#383838] px-3 sm:px-5 flex items-center justify-between gap-2 sticky top-0 z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Mobile Brand Mark */}
            <div className="md:hidden flex items-center gap-2" onClick={() => navigate('/')}>
              <div className="w-7 h-7 rounded-md bg-[#F4A261] text-[#111111] font-bold flex items-center justify-center text-xs">
                P
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-xs sm:text-sm min-w-0">
              <span className="hidden sm:inline text-[#737373] truncate">{businessName}</span>
              <span className="hidden sm:inline text-[#525252]">/</span>
              <span className="font-medium text-white truncate">{currentTitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Global Search Trigger */}
            <button
              onClick={() => setSearchOpen(true)}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#242424] hover:bg-[#2D2D2D] border border-[#383838] text-xs text-[#A3A3A3]"
            >
              <Search className="w-3.5 h-3.5 text-[#F4A261]" />
              <span className="hidden sm:inline">Search...</span>
              <kbd className="hidden lg:inline px-1.5 py-0.5 text-[10px] bg-[#171717] border border-[#383838] rounded text-[#737373]">
                Ctrl+K
              </kbd>
            </button>

            {/* Quick New Order (Desktop) */}
            <button
              onClick={() => navigate('/orders/new')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F4A261] hover:bg-[#e8914d] text-[#111111] text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New Order
            </button>

            {installPromptAvailable && (
              <button
                onClick={triggerInstallPrompt}
                className="hidden lg:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/30 text-[#22C55E] text-xs font-medium"
              >
                <Download className="w-3.5 h-3.5" />
                Install App
              </button>
            )}

            {/* Notification Bell */}
            <button
              onClick={() => setNotifOpen(true)}
              className="relative p-2 rounded-lg bg-[#242424] hover:bg-[#2D2D2D] border border-[#383838] text-[#A3A3A3] hover:text-white"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#F4A261] text-[#111111] text-[10px] font-bold flex items-center justify-center">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>

            {/* Admin Profile Dropdown */}
            <div className="relative">
              <button
                onClick={() => setProfileMenuOpen(o => !o)}
                className="flex items-center gap-2 pl-2 pr-2.5 py-1.5 rounded-lg bg-[#242424] hover:bg-[#2D2D2D] border border-[#383838] text-xs"
              >
                <UserCircle2 className="w-4 h-4 text-[#F4A261]" />
                <span className="hidden sm:inline font-medium text-white max-w-[110px] truncate">
                  {admin?.name || 'Admin'}
                </span>
              </button>

              {profileMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setProfileMenuOpen(false)} />
                  <div className="absolute right-0 mt-1.5 w-56 bg-[#242424] border border-[#383838] rounded-xl shadow-2xl z-50 py-1.5">
                    <div className="px-3 py-2 border-b border-[#383838]">
                      <div className="text-xs font-semibold text-white truncate">{admin?.name}</div>
                      <div className="text-[11px] text-[#A3A3A3] truncate">{admin?.email}</div>
                    </div>
                    <button
                      onClick={() => {
                        setProfileMenuOpen(false);
                        navigate('/settings?tab=security');
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs text-white hover:bg-[#2D2D2D]"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-[#F4A261]" />
                      Password & Devices
                    </button>
                    <button
                      onClick={() => {
                        setProfileMenuOpen(false);
                        navigate('/settings');
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs text-white hover:bg-[#2D2D2D]"
                    >
                      <Settings className="w-3.5 h-3.5 text-[#A3A3A3]" />
                      Business Settings
                    </button>
                    <button
                      onClick={async () => {
                        setProfileMenuOpen(false);
                        await logout();
                        navigate('/login');
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs text-[#EF4444] hover:bg-[#2D2D2D]"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 p-3 sm:p-5 pb-24 md:pb-6 max-w-[1600px] w-full mx-auto">
          <Suspense
            fallback={
              <div className="min-h-[50vh] flex items-center justify-center">
                <LoadingState label="Loading view..." />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
      </div>

      {/* Mobile Bottom Navigation (Home, Orders, Add, Reports, More) */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#111111]/95 backdrop-blur-md border-t border-[#383838] grid grid-cols-5 h-16 px-1">
        <NavLink
          to="/"
          end
          className={({ isActive }) =>
            `flex flex-col items-center justify-center gap-0.5 text-[11px] ${
              isActive ? 'text-[#F4A261] font-semibold' : 'text-[#A3A3A3]'
            }`
          }
        >
          <LayoutDashboard className="w-5 h-5" />
          <span>Home</span>
        </NavLink>

        <NavLink
          to="/orders"
          className={({ isActive }) =>
            `flex flex-col items-center justify-center gap-0.5 text-[11px] ${
              isActive ? 'text-[#F4A261] font-semibold' : 'text-[#A3A3A3]'
            }`
          }
        >
          <ShoppingBag className="w-5 h-5" />
          <span>Orders</span>
        </NavLink>

        <button
          onClick={() => setQuickAddOpen(true)}
          className="flex flex-col items-center justify-center -mt-3"
        >
          <div className="w-11 h-11 rounded-full bg-[#F4A261] text-[#111111] flex items-center justify-center shadow-lg border-4 border-[#111111]">
            <Plus className="w-5 h-5" />
          </div>
          <span className="text-[10px] text-[#F4A261] font-medium mt-0.5">Add</span>
        </button>

        <NavLink
          to="/reports"
          className={({ isActive }) =>
            `flex flex-col items-center justify-center gap-0.5 text-[11px] ${
              isActive ? 'text-[#F4A261] font-semibold' : 'text-[#A3A3A3]'
            }`
          }
        >
          <FileBarChart2 className="w-5 h-5" />
          <span>Reports</span>
        </NavLink>

        <button
          onClick={() => setMobileMoreOpen(true)}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] ${
            mobileMoreOpen ? 'text-[#F4A261]' : 'text-[#A3A3A3]'
          }`}
        >
          <MoreHorizontal className="w-5 h-5" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile "More" Drawer */}
      {mobileMoreOpen && (
        <div className="md:hidden fixed inset-0 z-50 bg-black/70 flex items-end" onClick={() => setMobileMoreOpen(false)}>
          <div
            className="w-full bg-[#1B1B1B] border-t border-[#383838] rounded-t-2xl p-4 max-h-[80vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#383838] mb-3">
              <span className="text-sm font-semibold text-white">All Modules</span>
              <button onClick={() => setMobileMoreOpen(false)} className="p-1 text-[#A3A3A3]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {NAV_GROUPS.flatMap(g => g.items).map(item => (
                <button
                  key={item.to}
                  onClick={() => {
                    setMobileMoreOpen(false);
                    navigate(item.to);
                  }}
                  className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl bg-[#242424] border border-[#383838] text-center"
                >
                  <item.icon className="w-5 h-5 text-[#F4A261]" />
                  <span className="text-[11px] text-white font-medium leading-tight">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <GlobalSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
      <NotificationDrawer
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        notifications={notifications}
        unreadCount={unreadCount}
        onRefresh={loadNotifications}
      />
      <QuickAddSheet open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
    </div>
  );
}
