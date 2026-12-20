import { Component } from 'react';
import { api } from '../api/client.js';

// A long-lived tab can request a workspace bundle from the previous release.
// Reload the document only on demand and never replay a submitted form.
export class PortalBoundary extends Component {
  state = { failed: false, pending: false, signOutFailed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  signOut = async () => {
    if (this.state.pending) return;
    this.setState({ pending: true, signOutFailed: false });
    try {
      await api.logout();
      window.location.replace('/manager/');
    } catch {
      this.setState({ pending: false, signOutFailed: true });
    }
  };

  render() {
    if (!this.state.failed) return this.props.children;
    const { pending, signOutFailed } = this.state;
    return (
      <main className="portal-login">
        <section className="loginPanel" aria-labelledby="portal-error">
          <h1 id="portal-error">Workspace unavailable</h1>
          <p role="alert">Live updates and SOS alerts are unavailable here. Reload to reconnect and check your last change before submitting it again.</p>
          <div className="loginForm">
            <button type="button" disabled={pending} onClick={() => window.location.reload()}>Reload workspace</button>
            <button type="button" disabled={pending} className="loginSecondary" onClick={this.signOut}>
              {pending ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
          {signOutFailed && <p role="alert">Sign-out could not be confirmed. Check your connection before leaving this device.</p>}
        </section>
      </main>
    );
  }
}
