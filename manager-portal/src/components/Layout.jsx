import { Outlet, Link, useNavigate, useLocation } from 'react-router-dom';
import { AlertTriangle, LogOut, X, PhoneCall } from 'lucide-react';
import { NAV_GROUPS, workspaceNames } from './navigation.js';
import { CollapsibleSidebar, MobileSidebar } from '@/components/ui/collapsible-sidebar';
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

export default function Layout({ initialUser, company, monogram }) {
  const navigate = useNavigate();
  const location = useLocation();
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

  const stageRef = useRef(null);
  const wordmark = (
    <div className="portal-brand min-w-0">
      <span className="logoMark" aria-hidden>{monogram}</span>
      <span className="truncate" title={company}>{company}</span>
    </div>
  );
  const sidebar = {
    brand: <strong className="portal-product">Manager Portal</strong>,
    sections: visibleNavGroups.map(group => ({
      title: group.label,
      links: group.items.map(item => ({
        label: item.label, icon: item.icon, to: '/' + item.to,
        badge: item.isSos && sosCount ? String(sosCount) : undefined,
        urgent: Boolean(item.isSos && sosCount),
      })),
    })),
    linkComponent: Link,
    active: canViewCurrentPage ? currentPageTitle : undefined,
    footer: <>
      <div className="portal-user px-2 pb-2">
        <p className="truncate text-sm font-medium">{user.full_name || 'Manager'}</p>
        <p className="truncate text-xs text-muted-foreground">{user.email || ''}</p>
      </div>
      <button onClick={logout} title="Sign out" aria-label="Sign out" className="portal-signout">
        <LogOut size={18} /><span className="portal-user">Sign out</span>
      </button>
    </>,
  };
  const dashboard = canViewCurrentPage && currentRouteKey === 'dashboard';

  return (
    <div className="flex h-dvh overflow-hidden bg-white">
      <CollapsibleSidebar {...sidebar} stageRef={stageRef} className="hidden lg:flex" />
      {/* Main */}
      <div ref={stageRef} className="flex-1 flex flex-col overflow-hidden bg-white">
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
          <MobileSidebar {...sidebar} />
          {wordmark}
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

        {dashboard ? (
          <header className="hidden lg:flex min-h-16 items-center justify-center border-b border-border px-8">
            {wordmark}
          </header>
        ) : (
          <header className="hidden lg:flex items-center justify-between px-8 py-3 bg-white border-b border-gray-100 flex-shrink-0">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-gray-400">{company}</span>
              <span className="text-gray-200">/</span>
              <span className="font-semibold text-gray-800">{currentPageTitle}</span>
            </div>
          </header>
        )}

        {/* Page content */}
        <main className={dashboard ? 'flex-1 overflow-y-auto portal-home' : 'flex-1 overflow-y-auto px-4 py-6 lg:px-8 lg:py-8 bg-(--portal-canvas)'}>
          {canViewCurrentPage ? (
            <Outlet context={{ workspaces: workspaceNames(visibleNavGroups), user }} />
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
