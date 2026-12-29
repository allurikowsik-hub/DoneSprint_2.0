import { useEffect, useState } from 'react';
import { Lock, Check, BarChart3, Settings as SettingsIcon, LogOut, Zap, ShieldCheck, LifeBuoy, X } from 'lucide-react';
import type { ActionCenterSubtab, PageKey, QuotaStatus, StageInfo, WorkspaceSnapshot } from '../shared/models.ts';
import { formatMmSs } from '../shared/presenters.ts';

interface SidebarProps {
  snapshot: WorkspaceSnapshot;
  currentPage: PageKey;
  currentSubtab: ActionCenterSubtab;
  isOpen: boolean;
  onClose: () => void;
  onNavigateStage: (stage: StageInfo) => void;
  onNavigatePage: (page: PageKey) => void;
  onSignOut: () => void;
  onUpgradeWithGoogle?: () => void;
  isGuest?: boolean;
  displayName?: string;
  quota?: QuotaStatus | null;
}

export function Sidebar({
  snapshot,
  currentPage,
  currentSubtab,
  isOpen,
  onClose,
  onNavigateStage,
  onNavigatePage,
  onSignOut,
  onUpgradeWithGoogle,
  isGuest = false,
  displayName,
  quota,
}: SidebarProps) {
  const { active_task, active_sprint, stages, api_status, user } = snapshot;
  const [remainingSec, setRemainingSec] = useState(active_sprint?.planned_duration_sec ?? 0);

  useEffect(() => {
    if (!active_sprint) {
      setRemainingSec(0);
      return;
    }
    const compute = () => {
      if (active_sprint.timer_status === 'idle' || active_sprint.timer_started_epoch === null) {
        return active_sprint.planned_duration_sec;
      }
      if (active_sprint.timer_status === 'ended' || active_sprint.timer_status === 'completed_timer') {
        return active_sprint.final_remaining_sec ?? 0;
      }
      const refNow =
        active_sprint.timer_status === 'paused' && active_sprint.paused_at_epoch !== null
          ? active_sprint.paused_at_epoch
          : Date.now() / 1000;
      const elapsed = Math.max(0, refNow - active_sprint.timer_started_epoch - active_sprint.total_paused_sec);
      return Math.max(0, Math.round(active_sprint.planned_duration_sec - elapsed));
    };
    setRemainingSec(compute());
    if (active_sprint.timer_status !== 'running') return;
    const id = window.setInterval(() => setRemainingSec(compute()), 1000);
    return () => window.clearInterval(id);
  }, [active_sprint]);

  const curStageInfo = stages.find((s) => s.stage === (active_task?.current_stage || 'task_intake')) || stages[0];
  const firstLockReason = stages.find((s) => !s.unlocked)?.lock_reason || '';

  return (
    <aside
      id="ds-nav-drawer"
      className={`ds-sidebar${isOpen ? ' open' : ''}`}
      aria-label="Workflow navigation"
      aria-hidden={!isOpen}
    >
      <div className="ds-brand" style={{ justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <div className="ds-logo-mark">DS</div>
          <div style={{ minWidth: 0 }}>
            <div className="ds-brand-title">DoneSprint</div>
            <div className="ds-brand-tagline">Stop planning. Start finishing.</div>
          </div>
        </div>
        <button
          type="button"
          className="ds-icon-btn ds-sidebar-close-btn"
          onClick={onClose}
          aria-label="Close navigation menu"
        >
          <X size={18} />
        </button>
      </div>

      <div className="ds-sidebar-footer" style={{ borderColor: 'rgba(255, 115, 62, 0.36)' }}>
        <div className="ds-status-row">
          <span
            className="ds-dot"
            style={{ background: active_task?.workflow_completed ? '#2DD48A' : '#FF733E' }}
          />
          <span className="ds-status-text" style={{ fontSize: '0.76rem' }}>
            Current Stage{active_task?.workflow_completed ? ' · COMPLETED' : ''}
          </span>
        </div>
        <div style={{ fontWeight: 700, color: '#EDF3F0', fontSize: '0.86rem', marginTop: 3 }}>
          {curStageInfo?.label || '1. Task Intake'}
        </div>
        <div className="ds-status-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {active_task?.task_submitted ? active_task.task_text.slice(0, 34) : 'No active task yet'}
        </div>
      </div>

      {active_sprint && !active_sprint.finalized && (
        <div className="ds-active-pill">
          <div className="ds-active-pill-top">
            <span
              className="ds-dot"
              style={{ background: active_sprint.timer_status === 'running' ? '#2DD48A' : '#F59E0B' }}
            />
            <span>
              ACTIVE SPRINT ·{' '}
              {active_sprint.timer_status === 'running'
                ? 'RUNNING'
                : active_sprint.timer_status === 'paused'
                  ? 'PAUSED'
                  : 'READY'}
            </span>
            <span className="ds-pill-time">{formatMmSs(remainingSec)}</span>
          </div>
          <div className="ds-active-pill-task">{active_sprint.task_name}</div>
          <button
            className="ds-btn ds-btn-secondary ds-btn-sm"
            style={{ width: '100%', marginTop: 8 }}
            onClick={() => onNavigatePage('Focus Sprint')}
          >
            Jump to Active Sprint →
          </button>
        </div>
      )}

      <div className="ds-nav-section-label">WORKFLOW STAGES</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {stages.map((st) => {
          const isViewing =
            currentPage === st.page && (st.subtab === null || currentSubtab === st.subtab);
          return (
            <button
              key={st.stage}
              className={`ds-nav-btn${isViewing ? ' active' : ''}`}
              disabled={!st.unlocked}
              title={st.unlocked ? 'Unlocked — click to open' : st.lock_reason}
              onClick={() => onNavigateStage(st)}
            >
              <span style={{ width: 14, display: 'inline-flex', justifyContent: 'center', flexShrink: 0 }}>
                {st.status === 'locked' ? (
                  <Lock size={12} />
                ) : st.status === 'completed' ? (
                  <Check size={13} color="#2DD48A" />
                ) : st.status === 'current' ? (
                  <span className="ds-dot" style={{ background: '#FF733E', width: 7, height: 7 }} />
                ) : (
                  <span style={{ opacity: 0.6 }}>○</span>
                )}
              </span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {st.label}
              </span>
            </button>
          );
        })}
      </div>

      {firstLockReason && (
        <div className="ds-muted" style={{ fontSize: '0.73rem', padding: '4px 4px 0 4px', lineHeight: 1.35 }}>
          <Lock size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
          Next step required: {firstLockReason}
        </div>
      )}

      <div className="ds-nav-section-label" style={{ marginTop: 10 }}>
        COMPLETION &amp; INSIGHTS
      </div>
      <button
        className={`ds-nav-btn${currentPage === 'Proof of Completion' ? ' active' : ''}`}
        onClick={() => onNavigatePage('Proof of Completion')}
      >
        <ShieldCheck size={14} /> Proof of Completion
      </button>
      <button
        className={`ds-nav-btn${currentPage === 'Recovery Center' ? ' active' : ''}`}
        onClick={() => onNavigatePage('Recovery Center')}
      >
        <LifeBuoy size={14} /> Recovery Center
        {snapshot.recovery_attention_count > 0 && (
          <span className="ds-nav-badge">{snapshot.recovery_attention_count}</span>
        )}
      </button>
      <button
        className={`ds-nav-btn${currentPage === 'Productivity Insights' ? ' active' : ''}`}
        onClick={() => onNavigatePage('Productivity Insights')}
      >
        <BarChart3 size={14} /> Productivity Insights
      </button>
      <button
        className={`ds-nav-btn${currentPage === 'Settings' ? ' active' : ''}`}
        onClick={() => onNavigatePage('Settings')}
      >
        <SettingsIcon size={14} /> Settings
      </button>

      <div style={{ marginTop: 'auto', paddingTop: 12 }}>
        <div className="ds-sidebar-footer">
          <div className="ds-status-row">
            <span
              className="ds-dot"
              style={{ background: api_status.configured ? '#2DD48A' : '#38BDF8' }}
            />
            <span className="ds-status-text">
              {api_status.configured ? 'Assistant Ready' : 'Local Studio Mode'}
            </span>
          </div>
          <div className="ds-status-sub">
            {api_status.configured
              ? 'Sarvam AI connected'
              : 'Built-in planner active'}
          </div>
        </div>

        <div className="ds-sidebar-footer" style={{ marginTop: 8 }}>
          <div className="ds-status-text" style={{ fontSize: '0.78rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <Zap size={12} style={{ verticalAlign: -2, marginRight: 4, color: '#FF733E' }} />
            {displayName || user.email}
          </div>
          <div className="ds-status-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {isGuest ? 'Temporary trial · Limited credits' : displayName ? user.email : 'Google verified account'}
          </div>
          {quota && (
            <div className="ds-quota-sidebar">
              <div className="ds-spacer-between" style={{ fontSize: '0.72rem', color: '#A8BBB2', marginBottom: 4 }}>
                <span>{isGuest ? 'Guest AI Credits' : 'Daily AI Quota'}</span>
                <span style={{ fontFamily: 'JetBrains Mono, monospace', color: quota.enforced && quota.remaining <= 0 ? '#FCA5A5' : '#EDF3F0' }}>
                  {quota.enforced ? `${quota.used}/${quota.limit}` : `Local · 0/${quota.limit}`}
                </span>
              </div>
              <div className="ds-quota-track">
                <div
                  className={`ds-quota-fill${quota.enforced && quota.remaining <= 0 ? ' exhausted' : quota.enforced && quota.remaining <= 5 ? ' low' : ''}`}
                  style={{ width: `${Math.min(100, quota.limit > 0 ? Math.round((quota.used / quota.limit) * 100) : 0)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {isGuest && onUpgradeWithGoogle && (
          <button
            className="ds-btn ds-btn-primary ds-btn-sm"
            style={{ width: '100%', marginTop: 8 }}
            onClick={onUpgradeWithGoogle}
          >
            Sign in with Google
          </button>
        )}

        <button
          className="ds-btn ds-btn-secondary ds-btn-sm"
          style={{ width: '100%', marginTop: 8 }}
          onClick={onSignOut}
        >
          <LogOut size={13} /> {isGuest ? 'Exit Guest' : 'Sign Out'}
        </button>
      </div>
    </aside>
  );
}
