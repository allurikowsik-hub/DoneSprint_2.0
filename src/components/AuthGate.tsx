import { ShieldCheck, Sparkles, Timer, Lock, UserRound } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export function AuthGate() {
  const { authReady, signingIn, enteringGuest, authError, signInWithGoogle, continueAsGuest } = useAuth();
  const busy = !authReady || signingIn || enteringGuest;

  return (
    <div className="ds-auth-screen">
      <div className="ds-auth-card">
        <div className="ds-auth-brand">
          <div className="ds-logo-mark">DS</div>
          <div>
            <div className="ds-brand-title">DoneSprint</div>
            <div className="ds-brand-tagline">Stop planning. Start finishing.</div>
          </div>
        </div>

        <h1 className="ds-auth-title">Your private, verified focus workspace</h1>
        <p className="ds-auth-subtitle">
          Sign in with Google to save your profile, or try DoneSprint instantly as a guest with 25 free AI credits per day.
        </p>

        <div className="ds-auth-features">
          <div className="ds-auth-feature">
            <Timer size={16} className="ds-auth-feature-icon" />
            <span>Realistic timers &amp; mobile-ready proctored sprints</span>
          </div>
          <div className="ds-auth-feature">
            <ShieldCheck size={16} className="ds-auth-feature-icon" />
            <span>Step-by-step photo, voice, or document evidence checks</span>
          </div>
          <div className="ds-auth-feature">
            <Sparkles size={16} className="ds-auth-feature-icon" />
            <span>Protected daily AI quota (resets UTC midnight)</span>
          </div>
        </div>

        {authError && (
          <div className="ds-alert ds-alert-error" style={{ marginBottom: 14, textAlign: 'left' }}>
            {authError}
          </div>
        )}

        <button
          type="button"
          className="ds-google-btn"
          disabled={busy}
          onClick={() => void signInWithGoogle()}
        >
          <GoogleLogo />
          <span>{!authReady ? 'Checking session…' : signingIn ? 'Opening Google Sign-In…' : 'Continue with Google'}</span>
        </button>

        <div className="ds-auth-divider" aria-hidden="true">
          <span>or</span>
        </div>

        <button
          type="button"
          className="ds-guest-btn"
          disabled={busy}
          onClick={() => void continueAsGuest()}
        >
          <UserRound size={16} />
          <span>{enteringGuest ? 'Starting guest session…' : 'Try as Guest (25 AI credits/day)'}</span>
        </button>

        <div className="ds-auth-footnote">
          <Lock size={12} style={{ verticalAlign: -2, marginRight: 5 }} />
          Guest sessions stay temporary and isolated with limited credits. Server API credentials are never exposed to the browser.
        </div>
      </div>
    </div>
  );
}
