import { useState } from 'react';
import { Save, RotateCcw, AlertTriangle, X, LogOut, ShieldCheck } from 'lucide-react';
import type { QuotaStatus, WorkspaceSnapshot } from '../shared/models.ts';

interface SettingsViewProps {
  snapshot: WorkspaceSnapshot;
  busy: boolean;
  quota?: QuotaStatus | null;
  userDisplayName?: string;
  isGuest?: boolean;
  onUpgradeWithGoogle?: () => void;
  onSignOut: () => void;
  onSaveSettings: (payload: { default_sprint_minutes?: number; show_dev_diagnostics?: boolean }) => Promise<void>;
  onResetWorkspace: () => Promise<void>;
}

export function SettingsView({
  snapshot,
  busy,
  quota,
  userDisplayName,
  isGuest = false,
  onUpgradeWithGoogle,
  onSignOut,
  onSaveSettings,
  onResetWorkspace,
}: SettingsViewProps) {
  const [defaultMins, setDefaultMins] = useState(snapshot.default_sprint_minutes);
  const [devMode, setDevMode] = useState(snapshot.show_dev_diagnostics);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const { api_status } = snapshot;

  return (
    <div>
      <div className="ds-page-header">
        <h2 className="ds-page-title">Settings</h2>
        <p className="ds-page-desc">Preferences, assistant status, and workspace controls.</p>
      </div>

      <div className="ds-grid-2">
        <div className="ds-card">
          <h3 className="ds-card-title">Focus Sprint Defaults</h3>
          <div style={{ marginBottom: 14 }}>
            <label className="ds-label">Default Sprint Duration (minutes)</label>
            <input
              type="number"
              className="ds-input"
              min={5}
              max={60}
              value={defaultMins}
              onChange={(e) => setDefaultMins(Math.max(5, Math.min(60, Number(e.target.value) || 15)))}
            />
          </div>

          <label className="ds-row" style={{ fontSize: '0.85rem', color: '#A8BBB2', cursor: 'pointer', marginBottom: 14 }}>
            <input
              type="checkbox"
              checked={devMode}
              onChange={(e) => setDevMode(e.target.checked)}
            />
            Show technical diagnostics &amp; model details
          </label>

          <button
            className="ds-btn ds-btn-primary"
            disabled={busy}
            onClick={() =>
              onSaveSettings({
                default_sprint_minutes: defaultMins,
                show_dev_diagnostics: devMode,
              })
            }
          >
            <Save size={14} /> Save Preferences
          </button>
        </div>

        <div className="ds-card">
          <h3 className="ds-card-title">Assistant Status</h3>
          <div className="ds-status-row" style={{ marginBottom: 10 }}>
            <span
              className="ds-dot"
              style={{ background: api_status.configured ? '#2DD48A' : '#38BDF8' }}
            />
            <span className="ds-status-text">
              {api_status.configured
                ? 'Sarvam AI connected — all products use your single SARVAM_API_KEY with default models'
                : 'Built-in local planner active (add only SARVAM_API_KEY to enable all Sarvam products automatically)'}
            </span>
          </div>

          {quota && (
            <div style={{ marginTop: 14, padding: 12, borderRadius: 12, background: 'rgba(13, 17, 16, 0.65)', border: '1px solid rgba(237, 243, 240, 0.1)' }}>
              <div className="ds-spacer-between" style={{ marginBottom: 6 }}>
                <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#EDF3F0' }}>Daily AI Quota</span>
                <span style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: '0.78rem', color: quota.enforced && quota.remaining <= 0 ? '#FCA5A5' : '#2DD48A' }}>
                  {quota.enforced
                    ? `${quota.remaining} left of ${quota.limit}`
                    : `Ready (${quota.limit}/day when AI key active)`}
                </span>
              </div>
              <div className="ds-quota-track" style={{ height: 7 }}>
                <div
                  className={`ds-quota-fill${quota.enforced && quota.remaining <= 0 ? ' exhausted' : quota.enforced && quota.remaining <= 5 ? ' low' : ''}`}
                  style={{ width: `${Math.min(100, quota.limit > 0 ? Math.round((quota.used / quota.limit) * 100) : 0)}%` }}
                />
              </div>
              <div className="ds-muted" style={{ fontSize: '0.74rem', marginTop: 6 }}>
                {quota.enforced
                  ? `Used ${quota.used} today · Resets at ${quota.reset_at.slice(11, 16)} UTC`
                  : 'Built-in local mode does not consume your daily allowance.'}
              </div>
            </div>
          )}

          {devMode && (
            <div className="ds-markdown-preview" style={{ marginTop: 10 }}>
              {`Reasoning: ${api_status.models.reasoning}\nProof Vision: ${api_status.models.proof_vision}\nSpeech-to-Text: ${api_status.models.speech}\nText-to-Speech: ${api_status.models.tts}\nTranslation: ${api_status.models.translation}\nDocument AI: ${api_status.models.document}\nEmbeddings: ${api_status.models.embedding}\nDecisions (Prism): ${api_status.models.decision}\nSession API calls: ${api_status.api_calls_count}\nSession tokens: ${api_status.total_tokens}`}
            </div>
          )}

          <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid rgba(237, 243, 240, 0.12)' }}>
            <div className="ds-label">{isGuest ? 'Guest Session' : 'Signed-In Account'}</div>
            <div className="ds-row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '0.86rem', fontWeight: 600, color: '#EDF3F0', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldCheck size={14} color={isGuest ? '#38BDF8' : '#2DD48A'} />
                  <span>{userDisplayName || snapshot.user.email}</span>
                </div>
                <div className="ds-muted" style={{ fontSize: '0.76rem' }}>
                  {isGuest
                    ? 'Temporary guest mode (25 daily AI credits) — sign in to save your profile'
                    : userDisplayName
                      ? snapshot.user.email
                      : 'Verified Google account'}
                </div>
              </div>
              <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {isGuest && onUpgradeWithGoogle && (
                  <button
                    type="button"
                    className="ds-btn ds-btn-primary ds-btn-sm"
                    onClick={onUpgradeWithGoogle}
                  >
                    Sign in with Google
                  </button>
                )}
                <button
                  type="button"
                  className="ds-btn ds-btn-secondary ds-btn-sm"
                  onClick={onSignOut}
                >
                  <LogOut size={13} /> {isGuest ? 'Exit Guest' : 'Sign Out'}
                </button>
              </div>
            </div>
          </div>

          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid rgba(237, 243, 240, 0.12)' }}>
            <div className="ds-label">Workspace Data</div>
            <div className="ds-muted" style={{ marginBottom: 10 }}>
              Clear all in-memory tasks, plans, generated files, and sprints for your current session.
            </div>
            <button
              type="button"
              className="ds-btn ds-btn-danger ds-btn-sm"
              disabled={busy}
              onClick={() => setShowResetConfirm(true)}
            >
              <RotateCcw size={13} /> Clear Workspace Session
            </button>
          </div>
        </div>
      </div>

      {showResetConfirm && (
        <div className="ds-modal-backdrop" onClick={() => setShowResetConfirm(false)}>
          <div className="ds-modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#FCA5A5' }}>
                <AlertTriangle size={18} />
                <h3 className="ds-card-title" style={{ margin: 0, color: '#FCA5A5' }}>
                  Clear Workspace Session?
                </h3>
              </div>
              <button
                type="button"
                className="ds-icon-btn"
                aria-label="Close confirmation"
                onClick={() => setShowResetConfirm(false)}
              >
                <X size={16} />
              </button>
            </div>
            <p className="ds-card-body" style={{ marginTop: 0 }}>
              This permanently removes your current session data: <strong>{snapshot.tasks.length}</strong> task
              {snapshot.tasks.length === 1 ? '' : 's'}, <strong>{snapshot.artifacts.length}</strong> deliverable
              {snapshot.artifacts.length === 1 ? '' : 's'}, and <strong>{snapshot.sprint_history.length}</strong>{' '}
              completed sprint{snapshot.sprint_history.length === 1 ? '' : 's'}. This cannot be undone.
            </p>
            <div className="ds-row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button
                type="button"
                className="ds-btn ds-btn-secondary ds-btn-sm"
                onClick={() => setShowResetConfirm(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="ds-btn ds-btn-danger ds-btn-sm"
                disabled={busy}
                onClick={async () => {
                  setShowResetConfirm(false);
                  await onResetWorkspace();
                }}
              >
                <RotateCcw size={13} /> Yes, Clear Everything
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
