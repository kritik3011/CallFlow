import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  CalendarClock,
  Crown,
  Disc,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Moon,
  Phone,
  PhoneCall,
  Radio,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  getRoleDashboardPath,
  isEmployeeUserRole,
  useAuth,
  type UserRoleType,
} from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { usePhone } from '../context/PhoneContext';
import { api } from '../api/client';

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles?: UserRoleType[];
}

interface DueReminderItem {
  id: string;
  scheduledAt: string;
  notes?: string | null;
  lead?: { id: string; name: string; normalizedPhone: string } | null;
}

export function Layout() {
  const { user, logout } = useAuth();
  const { darkMode, toggleDarkMode } = useTheme();
  const { connectedDevice, openPairModal } = usePhone();
  const location = useLocation();
  const navigate = useNavigate();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [dueReminders, setDueReminders] = useState<DueReminderItem[]>([]);

  useEffect(() => {
    let active = true;
    api
      .get<{ data: DueReminderItem[] }>('/followups/due-reminders')
      .then((res) => {
        if (active && Array.isArray(res.data?.data)) {
          setDueReminders(res.data.data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [location.pathname]);

  const role = user?.role ?? 'EMPLOYEE';
  const dashboardPath = getRoleDashboardPath(user);

  const navItems: NavItem[] = [
    {
      to: dashboardPath,
      label:
        role === 'CEO'
          ? 'Executive Panel'
          : role === 'ADMIN'
            ? 'Admin Panel'
            : role === 'MANAGER'
              ? 'Manager Panel'
              : 'My Dashboard',
      icon: role === 'CEO' ? Crown : role === 'ADMIN' ? ShieldCheck : LayoutDashboard,
    },
    ...(isEmployeeUserRole(role)
      ? [
          {
            to: '/workspace',
            label: 'My Leads & Dialer',
            icon: ListChecks,
          },
        ]
      : []),
    { to: '/leads', label: 'Leads', icon: Users },
    ...(role !== 'CEO'
      ? [{ to: '/import', label: 'Import Excel', icon: FileSpreadsheet }]
      : []),
    ...(role === 'ADMIN' || role === 'MANAGER'
      ? [{ to: '/import-history', label: 'Import History', icon: History }]
      : []),
    ...(role !== 'CEO'
      ? [
          { to: '/calling', label: 'Calling Queue', icon: PhoneCall },
          { to: '/auto-dialer', label: 'Auto Dialer', icon: Radio },
        ]
      : []),
    { to: '/call-history', label: 'Call History', icon: Phone },
    { to: '/recordings', label: 'Call Recordings', icon: Disc },
    ...(role !== 'CEO'
      ? [{ to: '/follow-ups', label: 'Follow-ups', icon: CalendarClock }]
      : []),
    { to: '/analytics', label: 'Analytics & Reports', icon: BarChart3 },
    ...(!isEmployeeUserRole(role)
      ? [{ to: '/team', label: role === 'ADMIN' ? 'Users, Teams & RBAC' : 'Team & Hierarchy', icon: UserCheck }]
      : []),
    { to: '/settings', label: 'Settings', icon: Settings },
  ];

  const currentNav = navItems.find((item) => location.pathname === item.to);
  const pageTitle = currentNav?.label ?? 'CallFlow CRM';

  const roleBadgeClass =
    role === 'CEO'
      ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
      : role === 'ADMIN'
        ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-300'
        : role === 'MANAGER'
          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
          : 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300';

  const renderSidebarLinks = (onSelect?: () => void) => (
    <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
      {navItems.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={onSelect}
            className={({ isActive }) =>
              `flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                isActive
                  ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`
            }
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span className="truncate">{item.label}</span>
          </NavLink>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="h-16 px-4 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm">
            <PhoneCall className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm tracking-tight truncate">CallFlow CRM</div>
            <div className="text-[11px] text-slate-500 truncate">Enterprise Calling Suite</div>
          </div>
        </div>

        {renderSidebarLinks()}

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold truncate">{user?.name}</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${roleBadgeClass}`}>
                {role}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 truncate mt-0.5">{user?.email}</div>
            {user?.isSuperAdmin && (
              <div className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 mt-1">
                Super Admin Authorized
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => logout()}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[80vw] bg-white dark:bg-slate-900 flex flex-col h-full border-r border-slate-200 dark:border-slate-800">
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="font-bold text-sm">CallFlow CRM</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded-lg text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderSidebarLinks(() => setMobileMenuOpen(false))}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 px-4 lg:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-xl border border-slate-200 dark:border-slate-700"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="font-bold text-base truncate">{pageTitle}</h1>
          </div>

          <div className="flex items-center gap-2 relative">
            {role !== 'CEO' && (
              <button
                type="button"
                onClick={openPairModal}
                className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                  connectedDevice
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>{connectedDevice ? `Phone: ${connectedDevice.deviceName}` : 'Pair Android'}</span>
              </button>
            )}

            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotificationsOpen((v) => !v);
                  setProfileOpen(false);
                }}
                className="relative p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                title="Due Follow-up Notifications"
              >
                <Bell className="w-4 h-4" />
                {dueReminders.length > 0 && (
                  <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                    {Math.min(9, dueReminders.length)}
                  </span>
                )}
              </button>
              {notificationsOpen && (
                <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-3 z-40">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold">Follow-up Reminders</span>
                    <button
                      type="button"
                      onClick={() => {
                        setNotificationsOpen(false);
                        navigate('/follow-ups');
                      }}
                      className="text-[11px] font-semibold text-indigo-600 hover:underline"
                    >
                      View All
                    </button>
                  </div>
                  {dueReminders.length === 0 ? (
                    <div className="text-xs text-slate-400 py-4 text-center">
                      No due follow-up reminders.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-56 overflow-y-auto">
                      {dueReminders.slice(0, 6).map((item) => (
                        <div
                          key={item.id}
                          className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 text-xs"
                        >
                          <div className="font-semibold">{item.lead?.name ?? 'Follow-up Due'}</div>
                          <div className="text-[11px] text-slate-500">
                            {new Date(item.scheduledAt).toLocaleString()}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleDarkMode}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Toggle theme"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            {/* Profile Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((v) => !v);
                  setNotificationsOpen(false);
                }}
                className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold"
              >
                <span className="max-w-[100px] truncate hidden sm:inline">{user?.name}</span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${roleBadgeClass}`}>
                  {role}
                </span>
              </button>
              {profileOpen && (
                <div className="absolute right-0 mt-2 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-3 z-40 space-y-2 text-xs">
                  <div className="pb-2 border-b border-slate-100 dark:border-slate-800">
                    <div className="font-bold">{user?.name}</div>
                    <div className="text-[11px] text-slate-400 truncate">{user?.email}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      navigate(dashboardPath);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 font-medium"
                  >
                    Go to My Dashboard
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      navigate('/settings');
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 font-medium"
                  >
                    Account Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => logout()}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 font-semibold"
                  >
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
