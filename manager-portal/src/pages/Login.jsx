import { WorkspaceNames } from "@/components/ui/rotating-words";
import { NAV_GROUPS, workspaceNames } from '../components/navigation.js';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { firstAllowedManagerPath } from '../auth/permissions.js';
import { ArrowRight, Lock, Mail, ShieldCheck } from 'lucide-react';

export default function Login({ company, monogram }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await api.login(email, password, mfaCode);
      if (data.user?.role !== 'admin') {
        setError('Access denied. Manager accounts only.');
        setLoading(false);
        return;
      }
      navigate(firstAllowedManagerPath(data.user), { replace: true });
    } catch (err) {
      setError(err.message || 'Invalid credentials');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="portal-login">
      <section className="loginPanel" aria-labelledby="manager-login-title">
        <div className="loginWordmark">
          <span className="logoMark" aria-hidden>{monogram}</span>
          <h2 aria-label={company}>{company}</h2>
        </div>
        <h1 id="manager-login-title">Manager Portal</h1>
        <p>Manager access</p>
        <WorkspaceNames names={workspaceNames(NAV_GROUPS)} />
        <form onSubmit={handleSubmit} className="loginForm">
          <label>
            <span>Email address</span>
            <span className="portal-field"><Mail size={16} aria-hidden />
              <input name="email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required />
            </span>
          </label>
          <label>
            <span>Password</span>
            <span className="portal-field"><Lock size={16} aria-hidden />
              <input name="password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
            </span>
          </label>
          <label>
            <span>Authenticator or recovery code</span>
            <span className="portal-field"><ShieldCheck size={16} aria-hidden />
              <input name="secondFactor" value={mfaCode} onChange={e => setMfaCode(e.target.value)}
                autoComplete="one-time-code" minLength={6} maxLength={32} required />
            </span>
          </label>
          <button type="submit" disabled={loading}>
            {loading ? 'Signing in…' : 'Sign in'}<ArrowRight size={17} aria-hidden />
          </button>
          {error && <p role="alert">{error}</p>}
        </form>
        <small>Forgot your password or lost your authenticator? Ask a director to reset your access in Ds Panel.</small>
      </section>
    </main>
  );
}
