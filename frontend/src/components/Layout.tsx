import { useEffect } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BarChart3,
  CalendarClock,
  FileAudio,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  LogOut,
  Moon,
  Phone,
  PhoneCall,
  PhoneForwarded,
  Settings,
  Smartphone,
  Sun,
  Users,
  UserCheck,
} from 'lucide-react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { usePhone } from '../context/PhoneContext';

const navItems = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/leads', label: 'Leads', icon: UserCheck },
  { to: '/import', label: 'Import Excel', icon: FileSpreadsheet },
  { to: '/import-history', label: 'Import History', icon: History },
  { to: '/calling', label: 'Calling', icon: PhoneCall },
  { to: '/auto-dialer', label: 'Progressive Auto Dialer', icon: PhoneForwarded },
  { to: '/call-history', label: 'Call History', icon: Phone },
  { to: '/recordings', label: 'Call Recordings', icon: FileAudio },
  { to: '/follow-ups', label: 'Follow-ups', icon: CalendarClock },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/team', label: 'Team', icon: Users },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function Layout() {
  const { user, logout } = useAuth();
  const { darkMode, toggleDarkMode } = useTheme();
  const { connectedDevice, openPairModal } = usePhone();
  const location = useLocation();

  useEffect(() => {
    if (!user) return;
    const checkDueReminders = async () => {
      try {
        const res = await api.get('/followups/due-reminders');
        const items: Array<{ lead?: { name?: string; normalizedPhone?: string }; scheduledAt: string }> =
          res.data.data ?? [];
        for (const item of items) {
          const title = `Follow-up Due: ${item.lead?.name ?? 'Lead'}`;
          const body = `${item.lead?.normalizedPhone ?? ''} scheduled at ${new Date(item.scheduledAt).toLocaleTimeString()}`;
          if (window.electronAPI?.showNotification) {
            window.electronAPI.showNotification(title, body);
          } else if ('Notification' in window && Notification.permission === 'granted') {
            new Notification(title, { body });
          }
        }
      } catch {
        // ignore background polling errors
      }
    };
    checkDueReminders();
    const timer = window.setInterval(checkDueReminders, 60_000);
    return () => window.clearInterval(timer);
  }, [user]);

  const visibleNavItems = navItems
    .filter((item) => {
      if (user?.role === 'SALESPERSON' && item.to === '/team') {
        return false;
      }
      return true;
    })
    .map((item) => {
      if (user?.role === 'SALESPERSON' && item.to === '/') {
        return { ...item, label: 'My Workspace' };
      }
      return item;
    });

  const currentNav = visibleNavItems.find((n) => (n.end ? location.pathname === n.to : location.pathname.startsWith(n.to)));

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Sidebar */}
      <aside className="w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col">
        <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800">
          <div className="w-9 h-9 rounded-xl bg-brand-600 text-white flex items-center justify-center shadow-sm">
            <PhoneCall className="w-5 h-5" />
          </div>
          <div>
            <div className="font-bold text-base tracking-tight leading-none">CallFlow CRM</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Sales Calling Suite</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-indigo-300'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`
                }
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
              </NavLink>
            );
          })}
        </nav>

        {/* Phone status widget */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={openPairModal}
            className="w-full text-left rounded-lg bg-slate-100 dark:bg-slate-800/80 hover:bg-slate-200/80 dark:hover:bg-slate-800 p-3 flex items-center gap-3 transition-colors"
          >
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                connectedDevice
                  ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-100 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400'
              }`}
            >
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold truncate">
                {connectedDevice ? connectedDevice.deviceName : 'Android Phone'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {connectedDevice ? 'Connected · Click to manage' : 'Disconnected · Click to pair'}
              </div>
            </div>
          </button>
        </div>

        {/* User Footer */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">{user?.name}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {user?.role} · {user?.email}
            </div>
          </div>
          <button
            onClick={logout}
            title="Log out"
            className="p-2 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
          <h1 className="text-lg font-semibold tracking-tight">{currentNav?.label ?? 'CallFlow CRM'}</h1>
          <div className="flex items-center gap-3">
            <Link
              to="/recordings"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <FileAudio className="w-3.5 h-3.5 text-brand-600 dark:text-indigo-400" />
              <span>Call Recordings</span>
            </Link>
            <button
              onClick={toggleDarkMode}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkMode ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
