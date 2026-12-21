import LoadingState from "./components/ui/loading-state";
import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AccessDenied, api } from './api/client.js';
import Login from './pages/Login.jsx';

const Layout = lazy(() => import('./components/Layout.jsx'));
const WorkspaceDirectory = lazy(() => import('./components/WorkspaceBreadcrumb.jsx')
  .then(module => ({ default: module.WorkspaceDirectory })));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Guards = lazy(() => import('./pages/Guards.jsx'));
const BadgeVerify = lazy(() => import('./pages/BadgeVerify.jsx'));
const Sites = lazy(() => import('./pages/Sites.jsx'));
const Shifts = lazy(() => import('./pages/Shifts.jsx'));
const OpenShifts = lazy(() => import('./pages/OpenShifts.jsx'));
const ShiftSwaps = lazy(() => import('./pages/ShiftSwaps.jsx'));
const Timeclock = lazy(() => import('./pages/Timeclock.jsx'));
const Incidents = lazy(() => import('./pages/Incidents.jsx'));
const SosAlerts = lazy(() => import('./pages/SosAlerts.jsx'));
const Payroll = lazy(() => import('./pages/Payroll.jsx'));
const Announcements = lazy(() => import('./pages/Announcements.jsx'));
const Compliance = lazy(() => import('./pages/Compliance.jsx'));
const LiveLocations = lazy(() => import('./pages/LiveLocations.jsx'));

// Verify the original identity on recovery, including after another tab signs in.
function ProtectedLayout({ company, monogram }) {
  const [session, setSession] = useState({ status: 'checking' });
  const [attempt, setAttempt] = useState(0);
  const [signOut, setSignOut] = useState(null);
  async function logout() {
    setSignOut('pending');
    try {
      await api.logout();
      setSession({ status: 'denied' });
    } catch {
      setSignOut('failed');
    }
  }
  useEffect(() => {
    // Once sign-out starts, a background check must never reopen the workspace.
    if (signOut) return;
    let active = true;
    let checking = false;
    async function verify() {
      if (checking) return;
      checking = true;
      try {
        const user = await api.me();
        if (!active) return;
        setSession(previous => previous.id && previous.id !== user.id
          ? { status: 'denied' }
          : { status: 'verified', id: user.id, user });
      } catch (error) {
        if (!active) return;
        setSession(previous => error instanceof AccessDenied
          ? { status: 'denied' }
          : { status: 'unavailable', id: previous.id });
      } finally {
        checking = false;
      }
    }
    verify();
    window.addEventListener('focus', verify);
    window.addEventListener('online', verify);
    window.addEventListener('pageshow', verify);
    const timer = setInterval(verify, 15000);
    return () => {
      active = false;
      window.removeEventListener('focus', verify);
      window.removeEventListener('online', verify);
      window.removeEventListener('pageshow', verify);
      clearInterval(timer);
    };
  }, [attempt, signOut]);

  if (session.status === 'denied') return <Navigate to="/" replace />;
  if (signOut) return (
    <main className="portal-login">
      <section className="loginPanel">
        <h1>Sign out</h1>
        {signOut === 'failed' ? <>
          <p role="alert">Sign-out could not be confirmed. Check your connection before leaving this device.</p>
          <div className="loginForm"><button type="button" onClick={logout}>Retry sign-out</button></div>
        </> : <p role="status">Signing out…</p>}
      </section>
    </main>
  );
  if (session.status === 'checking') return <main className="portal-login"><LoadingState title="Verifying your session" detail="Checking access to your workspaces." /></main>;
  if (session.status === 'unavailable') return (
    <main className="portal-login">
      <section className="loginPanel" aria-labelledby="outage-title">
        <div className="loginWordmark"><span className="logoMark" aria-hidden>{monogram}</span>{company}</div>
        <h1 id="outage-title">Connection interrupted</h1>
        <p role="alert">We couldn’t verify your session. Live updates, including SOS alerts, are unavailable here.</p>
        <div className="loginForm">
          <button type="button" onClick={() => {
            setSession(previous => ({ status: 'checking', id: previous.id }));
            setAttempt(n => n + 1);
          }}>Try again</button>
          <button type="button" className="loginSecondary" onClick={logout}>Sign out</button>
        </div>
        <small>We’ll check again automatically. Unsaved changes may be lost.</small>
      </section>
    </main>
  );
  return <Layout logout={logout} user={session.user} company={company} monogram={monogram} />;
}

export default function App() {
  const [company, setCompany] = useState('Disptchr');
  const [monogram, setMonogram] = useState('DS');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/organization', { credentials: 'omit', cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!controller.signal.aborted && typeof data?.display === 'string' && data.display.trim()) {
          setCompany(data.display);
          setMonogram(data.monogram || data.display.slice(0, 2).toUpperCase());
          document.title = data.display + ' — Manager Portal';
        }
      })
      .catch(() => { /* Keep the product name when offline. */ });
    return () => controller.abort();
  }, []);
  return (
    <BrowserRouter basename="/manager">
      <Suspense fallback={<div className="min-h-screen grid place-items-center text-sm text-gray-500"><LoadingState title="Loading Manager Portal" detail="Opening your workspace." /></div>}>
      <Routes>
        {/* Public */}
        <Route path="/" element={<Login company={company} monogram={monogram} />} />

        {/* Protected — pathless layout route, children define their own paths */}
        <Route element={<ProtectedLayout company={company} monogram={monogram} />}>
          <Route path="workspaces/:groupId?" element={<WorkspaceDirectory />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="guards" element={<Guards />} />
          <Route path="badge-verify" element={<BadgeVerify />} />
          <Route path="sites" element={<Sites />} />
          <Route path="shifts" element={<Shifts />} />
          <Route path="open-shifts" element={<OpenShifts />} />
          <Route path="swaps" element={<ShiftSwaps />} />
          <Route path="timeclock" element={<Timeclock />} />
          <Route path="incidents" element={<Incidents />} />
          <Route path="sos" element={<SosAlerts />} />
          <Route path="payroll" element={<Payroll />} />
          <Route path="announcements" element={<Announcements />} />
          <Route path="compliance" element={<Compliance />} />
          <Route path="live" element={<LiveLocations />} />
        </Route>

        {/* Catch-all redirect */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
