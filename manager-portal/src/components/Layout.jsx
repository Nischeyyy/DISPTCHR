import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, Users, MapPin, Calendar, Briefcase,
  ArrowLeftRight, Clock, FileText, AlertTriangle, DollarSign,
  Megaphone, ShieldCheck, Radio, LogOut, Menu, X, Bird,
  ChevronDown, PhoneCall, QrCode
} from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { hasNewSos, isActiveSos } from '../domain/sosAlerts.js';
import { api } from '../api/client.js';
import { hasManagerPermission, MANAGER_PERMISSIONS } from '../auth/permissions.js';

function playAlarm() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const times = [0, 0.35, 0.7];
    times.forEach(t => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'square';
      osc.frequency.setValueAtTime(880, ctx.currentTime + t);
      osc.frequency.setValueAtTime(660, ctx.currentTime + t + 0.15);
      gain.gain.setValueAtTime(0.18, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.28);
      osc.start(ctx.currentTime + t);
      osc.stop(ctx.currentTime + t + 0.3);
    });
  } catch (_) {}
}

const NAV_GROUPS = [
  {
    label: null,
    items: [
      { to: 'dashboard',   icon: LayoutDashboard, label: 'Dashboard', permission: MANAGER_PERMISSIONS.dashboard },
      { to: 'sos',         icon: AlertTriangle,   label: 'SOS Alerts', isSos: true, permission: MANAGER_PERMISSIONS.sos },
      { to: 'live',        icon: Radio,           label: 'Live Locations', permission: MANAGER_PERMISSIONS.live },
    ]
  },
  {
    label: 'Operations',
    items: [
      { to: 'guards',      icon: Users,           label: 'Guards', permission: MANAGER_PERMISSIONS.guards },
      { to: 'badge-verify', icon: QrCode,          label: 'Verify Employee ID', permission: MANAGER_PERMISSIONS['badge-verify'] },
      { to: 'sites',       icon: MapPin,          label: 'Sites', permission: MANAGER_PERMISSIONS.sites },
      { to: 'shifts',      icon: Calendar,        label: 'Shifts', permission: MANAGER_PERMISSIONS.shifts },
      { to: 'open-shifts', icon: Briefcase,       label: 'Open Shifts', permission: MANAGER_PERMISSIONS['open-shifts'] },
      { to: 'swaps',       icon: ArrowLeftRight,  label: 'Shift Swaps', permission: MANAGER_PERMISSIONS.swaps },
      { to: 'timeclock',   icon: Clock,           label: 'Timeclock', permission: MANAGER_PERMISSIONS.timeclock },
    ]
  },
  {
    label: 'Management',
    items: [
      { to: 'incidents',   icon: FileText,        label: 'Incidents', permission: MANAGER_PERMISSIONS.incidents },
      { to: 'payroll',     icon: DollarSign,      label: 'Payroll', permission: MANAGER_PERMISSIONS.payroll },
    ]
  },
  {
    label: 'Admin',
    items: [
      { to: 'announcements', icon: Megaphone,     label: 'Announcements', permission: MANAGER_PERMISSIONS.announcements },
      { to: 'compliance',  icon: ShieldCheck,     label: 'Compliance', permission: MANAGER_PERMISSIONS.compliance },
    ]
  }
];

function NavItem({ item, sosCount, onClick }) {
  const Icon = item.icon;
  const showBadge = item.isSos && sosCount > 0;
  return (
    <NavLink
      to={item.to}
      onClick={onClick}
      className={({ isActive }) =>
        `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${
          isActive
            ? 'bg-gray-900 text-white'
            : item.isSos && sosCount > 0
              ? 'text-red-700 bg-red-50 hover:bg-red-100'
              : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100'
        }`
      }
    >
      <Icon size={18} className={showBadge ? 'animate-pulse' : ''} />
      <span>{item.label}</span>
      {showBadge && (
        <span className="ml-auto min-w-[20px] h-5 px-1 rounded-full bg-red-600 text-white text-xs font-bold flex items-center justify-center animate-pulse">
          {sosCount}
        </span>
      )}
    </NavLink>
  );
}

export default function Layout({ initialUser, company }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sosAlerts, setSosAlerts] = useState([]);
  const [sosBannerDismissed, setSosBannerDismissed] = useState(false);
  const [user, setUser] = useState(initialUser);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const previousSos = useRef(new Set());
  const [sosUnavailable, setSosUnavailable] = useState(false);
  const canUseSos = hasManagerPermission(user, MANAGER_PERMISSIONS.sos);
  const visibleNavGroups = NAV_GROUPS
    .map(group => ({ ...group, items: group.items.filter(item => hasManagerPermission(user, item.permission)) }))
    .filter(group => group.items.length > 0);
  const currentRouteKey = location.pathname.split('/').filter(Boolean)[0] || 'dashboard';
  const currentPermission = MANAGER_PERMISSIONS[currentRouteKey];
  const canViewCurrentPage = !currentPermission || hasManagerPermission(user, currentPermission);

  const sosCount = sosAlerts.length;
  useEffect(() => {
    if (hasNewSos(previousSos.current, sosAlerts)) {
      setSosBannerDismissed(false);
      playAlarm();
    }
    previousSos.current = new Set(sosAlerts.map(alert => alert.id));
  }, [sosAlerts]);

  useEffect(() => {
    if (!canUseSos) {
      setSosAlerts([]);
      setSosUnavailable(false);
      return;
    }
    let cancelled = false;
    let timer;
    async function poll() {
      try {
        const data = await api.sosActive();
        if (cancelled) return;
        setSosAlerts(data.alerts.filter(isActiveSos));
        setSosUnavailable(false);
      } catch {
        if (!cancelled) setSosUnavailable(true);
      }
      if (!cancelled) timer = setTimeout(poll, 4000);
    }
    poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [canUseSos]);

  useEffect(() => {
    let active = true;
    let checking = false;
    async function syncAccess() {
      if (checking) return;
      checking = true;
      try {
        const currentUser = await api.me();
        if (!active) return;
        if (currentUser.id !== initialUser.id) {
          // A different manager signed in from another tab. Discard the old page.
          window.location.replace('/manager/');
          return;
        }
        setUser(currentUser);
      } catch {
        // A 401 redirects in the API client. Retry transient network failures.
      } finally {
        checking = false;
      }
    }
    window.addEventListener('focus', syncAccess);
    window.addEventListener('pageshow', syncAccess);
    const timer = setInterval(syncAccess, 15000);
    return () => {
      active = false;
      window.removeEventListener('focus', syncAccess);
      window.removeEventListener('pageshow', syncAccess);
      clearInterval(timer);
    };
  }, [initialUser.id]);

  async function logout() {
    try {
      await api.logout();
      navigate('/', { replace: true });
    } catch {
      setLogoutFailed(true);
    }
  }

  let currentPageTitle = 'Dashboard';
  for (const group of visibleNavGroups) {
    const found = group.items.find(item => item.to === currentRouteKey);
    if (found) { currentPageTitle = found.label; break; }
  }

  const onSosPage = location.pathname.includes('sos');
  const showBanner = canUseSos && sosCount > 0 && !sosBannerDismissed && !onSosPage;

  const sidebar = (
    <div className="flex flex-col h-full bg-white">
      {/* Logo */}
      <div className="flex items-center gap-3 px-4 py-5 border-b border-gray-100">
        <div className="w-8 h-8 bg-gray-900 rounded-lg flex items-center justify-center">
          <Bird size={18} className="text-white" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-bold text-gray-900 text-sm leading-tight break-words">{company}</p>
          <p className="text-xs text-gray-400">Manager Portal</p>
        </div>
        <ChevronDown size={14} className="text-gray-300" />
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto p-3 space-y-6">
        {visibleNavGroups.map((group, i) => (
          <div key={i} className="space-y-1">
            {group.label && (
              <p className="px-3 text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2">
                {group.label}
              </p>
            )}
            {group.items.map(item => (
              <NavItem
                key={item.to}
                item={item}
                sosCount={sosCount}
                onClick={() => setSidebarOpen(false)}
              />
            ))}
          </div>
        ))}
      </nav>

      {/* User */}
      <div className="p-3 border-t border-gray-100">
        <div className="flex items-center gap-3 px-3 py-2">
          <div className="w-8 h-8 rounded-full bg-gray-900 flex items-center justify-center text-white font-bold text-sm flex-shrink-0">
            {(user.full_name || 'A')[0].toUpperCase()}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-gray-900 truncate">{user.full_name || 'Admin'}</p>
            <p className="text-xs text-gray-400 truncate">{user.email || ''}</p>
          </div>
          <button onClick={logout} title="Sign out" className="text-gray-300 hover:text-red-500 transition-colors">
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-white">
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex flex-col w-[220px] flex-shrink-0 bg-white border-r border-gray-100 z-10">
        {sidebar}
      </aside>

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div className="fixed inset-0 bg-black/30 backdrop-blur-sm" onClick={() => setSidebarOpen(false)} />
          <aside className="relative z-50 flex flex-col w-64 bg-white shadow-xl">
            <button onClick={() => setSidebarOpen(false)} className="absolute top-4 right-4 text-gray-400 hover:text-gray-900">
              <X size={20} />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      {/* Main */}
      <div className="flex-1 flex flex-col overflow-hidden bg-white">
        {logoutFailed && <div role="alert" className="bg-red-50 p-3 text-sm text-red-900">
          Sign-out could not be confirmed. Check your connection and <button className="underline" onClick={logout}>try again</button>.
        </div>}

        {/* === GLOBAL SOS EMERGENCY BANNER === */}
        {canUseSos && sosUnavailable && (
          <div role="alert" className="px-4 py-2 bg-amber-100 text-amber-950">
            SOS updates unavailable. Alerts may be out of date. Retrying automatically.
          </div>
        )}
        {showBanner && (
          <div className="flex-shrink-0 bg-red-600 text-white px-4 py-3 flex items-center gap-3 z-30 animate-pulse">
            <PhoneCall size={20} className="flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <span className="font-bold">
                EMERGENCY — {sosCount} active SOS alert{sosCount > 1 ? 's' : ''}
              </span>
              <span className="text-red-200 text-sm ml-2 hidden sm:inline">
                {sosAlerts.map(a => a.user_name || a.user?.full_name).filter(Boolean).join(', ')}
              </span>
            </div>
            <button
              onClick={() => { navigate('sos'); setSosBannerDismissed(false); }}
              className="flex-shrink-0 bg-white text-red-700 font-bold text-sm px-4 py-1.5 rounded-lg hover:bg-red-50 transition-colors"
            >
              Respond now
            </button>
            <button
              onClick={() => setSosBannerDismissed(true)}
              className="flex-shrink-0 text-red-200 hover:text-white transition-colors"
              title="Dismiss banner"
            >
              <X size={18} />
            </button>
          </div>
        )}

        {/* Mobile top bar */}
        <header className="lg:hidden flex items-center justify-between px-4 py-3 bg-white border-b border-gray-100 flex-shrink-0">
          <div className="flex items-center gap-3">
            <button onClick={() => setSidebarOpen(true)} className="text-gray-500 hover:text-gray-900">
              <Menu size={22} />
            </button>
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 bg-gray-900 rounded flex items-center justify-center">
                <Bird size={14} className="text-white" />
              </div>
              <span className="font-semibold text-gray-900 text-sm">{company}</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {sosCount > 0 && (
              <button
                onClick={() => navigate('sos')}
                className="flex items-center gap-1.5 bg-red-600 text-white text-xs font-bold px-3 py-1.5 rounded-full animate-pulse"
              >
                <AlertTriangle size={12} />
                {sosCount} SOS
              </button>
            )}
            <div className="w-8 h-8 rounded-full bg-gray-900 flex items-center justify-center text-white font-bold text-sm">
              {(user.full_name || 'A')[0].toUpperCase()}
            </div>
          </div>
        </header>

        {/* Desktop top bar — breadcrumb only */}
        <header className="hidden lg:flex items-center justify-between px-8 py-3 bg-white border-b border-gray-100 flex-shrink-0">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-gray-400">{company}</span>
            <span className="text-gray-200">/</span>
            <span className="font-semibold text-gray-800">{currentPageTitle}</span>
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 overflow-y-auto px-4 py-6 lg:px-8 lg:py-8 bg-white">
          {canViewCurrentPage ? (
            <Outlet />
          ) : (
            <section className="max-w-2xl border border-amber-200 bg-amber-50 rounded-xl p-6">
              <h1 className="text-xl font-bold text-gray-900">Access not assigned</h1>
              <p className="text-sm text-gray-600 mt-2">
                This manager account does not have access to this area. A company director can enable it in
                Disptchr Panel under Access &amp; Roles.
              </p>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
