import { WorkspaceNames } from "@/components/ui/rotating-words";
import { NAV_GROUPS, workspaceNames } from '../components/navigation.js';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { firstAllowedManagerPath } from '../auth/permissions.js';
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { ManagerVerification } from "@/components/ui/manager-verification";
import { ArrowRight } from 'lucide-react';

export default function Login({ company, monogram }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [error, setError] = useState('');
  // Block a second submit even before React commits the disabled button.
  const signingIn = useRef(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (signingIn.current) return;
    signingIn.current = true;
    setError('');
    setLoading(true);
    try {
      const data = await api.login(email, password, mfaCode);
      if (data.user?.role !== 'admin') {
        setError('Access denied. Manager accounts only.');
        return;
      }
      navigate(firstAllowedManagerPath(data.user), { replace: true });
    } catch (err) {
      setError(err.message || 'Invalid credentials');
    } finally {
      signingIn.current = false;
      setMfaCode('');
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
          <FloatingLabelInput label="Email address" name="email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} readOnly={loading} required />
          <FloatingLabelInput label="Password" name="password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} readOnly={loading} required />
          <ManagerVerification value={mfaCode} onChange={setMfaCode} pending={loading} />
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
