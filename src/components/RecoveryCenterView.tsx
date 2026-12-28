import { useState } from 'react';
import {
  Sparkles,
  Play,
  RotateCcw,
  CalendarClock,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  BellOff,
  Bell,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  History as HistoryIcon,
  SlidersHorizontal,
  Edit3,
  Layers,
  Loader2,
  ArrowRight,
  Check,
  X,
} from 'lucide-react';
import {
  INTERRUPTION_REASONS,
  type InterruptionReason,
  type RecoveryCandidate,
  type RecoveryRecommendation,
  type RecoveryStatus,
  type WorkspaceSnapshot,
} from '../shared/models.ts';
import { api } from '../api.ts';

interface RecoveryCenterViewProps {
  snapshot: WorkspaceSnapshot;
  busy: boolean;
  onSnapshotUpdate: (next: WorkspaceSnapshot) => void;
  onOpenCompletionReport: (taskId: string) => void;
  onResumeTask: (taskId: string) => Promise<void>;
  onGoToSprint: () => void;
}

type FilterKey = 'attention' | 'interrupted' | 'failed' | 'partial' | 'deadline' | 'all';

interface BreakdownDraft {
  summary: string;
  priority_next_action: string;
  steps: Array<{ title: string; estimated_minutes: number | null; why: string }>;
  preserved_verified_count: number;
  source: 'sarvam' | 'local';
}

function statusMeta(status: RecoveryStatus): { label: string; color: string; bg: string } {
  switch (status) {
    case 'needs_attention':
      return { label: 'Ready to Recover', color: '#FCD34D', bg: 'rgba(245, 158, 11, 0.14)' };
    case 'recovering':
      return { label: 'Recovery In Progress', color: '#FF733E', bg: 'rgba(255, 115, 62, 0.14)' };
    case 'recovered':
      return { label: 'Recovered', color: '#2DD48A', bg: 'rgba(45, 212, 138, 0.14)' };
    case 'dismissed':
      return { label: 'Snoozed / Muted', color: '#8FA69B', bg: 'rgba(237, 243, 240, 0.10)' };
    default:
      return { label: 'On Track', color: '#2DD48A', bg: 'rgba(45, 212, 138, 0.14)' };
  }
}

function formatDateLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function RecoveryCenterView({
  snapshot,
  busy,
  onSnapshotUpdate,
  onOpenCompletionReport,
  onResumeTask,
  onGoToSprint,
}: RecoveryCenterViewProps) {
  const candidates = snapshot.recovery_candidates || [];
  const prefs = snapshot.recovery_preferences;

  const [filter, setFilter] = useState<FilterKey>('attention');
  const [showPrefs, setShowPrefs] = useState(false);
  const [actionBusy, setActionBusy] = useState('');
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});
  const [editingDeadline, setEditingDeadline] = useState<Record<string, boolean>>({});
  const [deadlineDraft, setDeadlineDraft] = useState<Record<string, { due: string; mins: string }>>({});
  const [postponeOpen, setPostponeOpen] = useState<Record<string, boolean>>({});
  const [postponeDraft, setPostponeDraft] = useState<Record<string, { reason: InterruptionReason; note: string; due: string }>>({});
  const [modifyRecId, setModifyRecId] = useState<string | null>(null);
  const [modifyDraft, setModifyDraft] = useState<{ text: string; mins: number; note: string }>({
    text: '',
    mins: 10,
    note: '',
  });
  const [breakdowns, setBreakdowns] = useState<Record<string, BreakdownDraft>>({});
  const [sprintDurations, setSprintDurations] = useState<Record<string, number>>({});

  // Reminder prefs local state
  const [prefEnabled, setPrefEnabled] = useState(prefs.enabled);
  const [prefDeadlineHrs, setPrefDeadlineHrs] = useState(prefs.deadline_warning_hours);
  const [prefAbandonedHrs, setPrefAbandonedHrs] = useState(prefs.abandoned_after_hours);
  const [prefSnoozeHrs, setPrefSnoozeHrs] = useState(prefs.dismiss_snooze_hours);

  const attentionCount = candidates.filter(
    (c) => c.recovery_status === 'needs_attention' || c.recovery_status === 'recovering'
  ).length;
  const interruptedCount = candidates.filter((c) => c.signals.some((s) => s.type === 'interrupted_sprint')).length;
  const failedCount = candidates.filter((c) => c.signals.some((s) => s.type === 'failed_action')).length;
  const partialCount = candidates.filter((c) => c.signals.some((s) => s.type === 'partially_completed')).length;
  const deadlineCount = candidates.filter((c) =>
    c.signals.some((s) => s.type === 'deadline_overdue' || s.type === 'deadline_approaching')
  ).length;

  const filtered = candidates.filter((c) => {
    switch (filter) {
      case 'attention':
        return c.recovery_status === 'needs_attention' || c.recovery_status === 'recovering';
      case 'interrupted':
        return c.signals.some((s) => s.type === 'interrupted_sprint');
      case 'failed':
        return c.signals.some((s) => s.type === 'failed_action');
      case 'partial':
        return c.signals.some((s) => s.type === 'partially_completed');
      case 'deadline':
        return c.signals.some((s) => s.type === 'deadline_overdue' || s.type === 'deadline_approaching');
      default:
        return true;
    }
  });

  const run = async (key: string, fn: () => Promise<void>) => {
    setActionBusy(key);
    setBanner(null);
    try {
      await fn();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Action failed. Please try again.' });
    } finally {
      setActionBusy('');
    }
  };

  const handleLaunchRecoverySprint = async (cand: RecoveryCandidate, objective: string, mins: number, recId?: string) => {
    await run(`sprint:${cand.task_id}:${recId || 'main'}`, async () => {
      const next = await api.createSprint({
        task_id: cand.task_id,
        task_name: cand.task_text.slice(0, 120),
        duration_minutes: Math.max(5, Math.min(60, mins)),
        source: 'manual',
        verification_mode: 'flexible',
        manual_steps: [
          objective,
          'Save a quick note or proof of the progress you made',
        ],
        is_recovery_sprint: true,
        recovery_objective: objective,
        recovery_recommendation_id: recId,
      });
      onSnapshotUpdate(next);
      onGoToSprint();
    });
  };

  const handleRetryFailedStep = async (cand: RecoveryCandidate, stepId: string) => {
    await run(`retry:${stepId}`, async () => {
      const res = await api.retryPlanStep(stepId, cand.task_id);
      onSnapshotUpdate(res.snapshot);
      setBanner({
        kind: 'ok',
        text: 'Retried the failed action with fresh Milestone 26 checks while preserving previous failure history.',
      });
    });
  };

  const handleAcceptRecommendation = async (cand: RecoveryCandidate, rec: RecoveryRecommendation) => {
    await run(`accept:${rec.id}`, async () => {
      const next = await api.decideRecoveryRecommendation(cand.task_id, rec.id, {
        decision: 'accept',
      });
      onSnapshotUpdate(next);
      if (rec.type === 'retry_failed_action' && rec.target_step_id) {
        const res = await api.retryPlanStep(rec.target_step_id, cand.task_id);
        onSnapshotUpdate(res.snapshot);
        setBanner({ kind: 'ok', text: 'Accepted and retried the failed step. Check Proof of Completion for verification status.' });
      } else if (rec.type === 'review_previous_results') {
        onOpenCompletionReport(cand.task_id);
      } else if (rec.type === 'request_ai_help') {
        const br = await api.runAdaptiveBreakdown(cand.task_id, { note: rec.smallest_next_action });
        onSnapshotUpdate(br.snapshot);
        if (br.breakdown) {
          setBreakdowns((prev) => ({ ...prev, [cand.task_id]: br.breakdown! }));
        }
        setBanner({ kind: 'ok', text: 'Generated a gentler step-by-step breakdown below for your review.' });
      } else if (rec.type === 'reschedule_remaining') {
        setDeadlineDraft((prev) => ({
          ...prev,
          [cand.task_id]: {
            due: formatDateLocalInput(cand.due_at),
            mins: String(cand.planned_duration_minutes || ''),
          },
        }));
        setEditingDeadline((prev) => ({ ...prev, [cand.task_id]: true }));
        setBanner({ kind: 'ok', text: 'Accepted — pick your new target date below whenever you are ready.' });
      } else {
        setBanner({
          kind: 'ok',
          text: `Accepted "${rec.title}". Click "Start Recovery Sprint" when you're ready to begin.`,
        });
      }
    });
  };

  return (
    <div>
      <div className="ds-page-header">
        <div className="ds-spacer-between" style={{ alignItems: 'flex-start' }}>
          <div>
            <h2 className="ds-page-title">Intelligent Recovery Center</h2>
            <p className="ds-page-desc">
              Pick up where you left off without pressure. Every verified step and saved deliverable stays intact.
            </p>
          </div>
          <button
            type="button"
            className="ds-btn ds-btn-secondary ds-btn-sm"
            onClick={() => setShowPrefs((v) => !v)}
          >
            <SlidersHorizontal size={14} /> Reminder Settings
          </button>
        </div>
      </div>

      {banner && (
        <div className={`ds-alert ${banner.kind === 'err' ? 'ds-alert-error' : 'ds-alert-success'}`}>
          <div className="ds-spacer-between">
            <span>{banner.text}</span>
            <button type="button" className="ds-icon-btn" onClick={() => setBanner(null)} aria-label="Dismiss message">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {showPrefs && (
        <div className="ds-card" style={{ borderColor: 'rgba(129,140,248,0.38)' }}>
          <h3 className="ds-card-title">Recovery Reminder Preferences</h3>
          <p className="ds-muted" style={{ marginTop: 0, fontSize: '0.8rem' }}>
            DoneSprint never treats short breaks as abandoned tasks. Configure when gentle reminders appear.
          </p>
          <div className="ds-grid-2" style={{ gap: 12 }}>
            <label className="ds-row" style={{ fontSize: '0.85rem', color: '#CAD6D0', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={prefEnabled}
                onChange={(e) => setPrefEnabled(e.target.checked)}
              />
              Enable gentle recovery detection
            </label>
            <div>
              <label className="ds-label">Deadline warning window (hours before due)</label>
              <input
                type="number"
                className="ds-input"
                min={1}
                max={168}
                value={prefDeadlineHrs}
                onChange={(e) => setPrefDeadlineHrs(Math.max(1, Math.min(168, Number(e.target.value) || 24)))}
              />
            </div>
            <div>
              <label className="ds-label">Mark inactive as stalled after (hours)</label>
              <input
                type="number"
                className="ds-input"
                min={2}
                max={336}
                value={prefAbandonedHrs}
                onChange={(e) => setPrefAbandonedHrs(Math.max(2, Math.min(336, Number(e.target.value) || 24)))}
              />
            </div>
            <div>
              <label className="ds-label">Snooze duration when dismissed (hours)</label>
              <input
                type="number"
                className="ds-input"
                min={1}
                max={168}
                value={prefSnoozeHrs}
                onChange={(e) => setPrefSnoozeHrs(Math.max(1, Math.min(168, Number(e.target.value) || 12)))}
              />
            </div>
          </div>
          <div className="ds-row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="ds-btn ds-btn-primary ds-btn-sm"
              disabled={actionBusy === 'prefs'}
              onClick={() =>
                void run('prefs', async () => {
                  const next = await api.updateRecoveryPreferences({
                    enabled: prefEnabled,
                    deadline_warning_hours: prefDeadlineHrs,
                    abandoned_after_hours: prefAbandonedHrs,
                    dismiss_snooze_hours: prefSnoozeHrs,
                  });
                  onSnapshotUpdate(next);
                  setShowPrefs(false);
                  setBanner({ kind: 'ok', text: 'Recovery reminder preferences saved.' });
                })
              }
            >
              <Check size={14} /> Save Preferences
            </button>
          </div>
        </div>
      )}

      {/* Summary KPI strip (clickable filters) */}
      <div className="ds-rcv-stats">
        <button
          type="button"
          className={`ds-rcv-stat ${filter === 'attention' ? 'active' : ''}`}
          onClick={() => setFilter('attention')}
        >
          <span className="ds-rcv-stat-num" style={{ color: '#FCD34D' }}>{attentionCount}</span>
          <span className="ds-rcv-stat-label">Needs Attention</span>
        </button>
        <button
          type="button"
          className={`ds-rcv-stat ${filter === 'interrupted' ? 'active' : ''}`}
          onClick={() => setFilter('interrupted')}
        >
          <span className="ds-rcv-stat-num" style={{ color: '#FB7185' }}>{interruptedCount}</span>
          <span className="ds-rcv-stat-label">Interrupted</span>
        </button>
        <button
          type="button"
          className={`ds-rcv-stat ${filter === 'failed' ? 'active' : ''}`}
          onClick={() => setFilter('failed')}
        >
          <span className="ds-rcv-stat-num" style={{ color: '#FCA5A5' }}>{failedCount}</span>
          <span className="ds-rcv-stat-label">Failed Actions</span>
        </button>
        <button
          type="button"
          className={`ds-rcv-stat ${filter === 'partial' ? 'active' : ''}`}
          onClick={() => setFilter('partial')}
        >
          <span className="ds-rcv-stat-num" style={{ color: '#FF733E' }}>{partialCount}</span>
          <span className="ds-rcv-stat-label">Partially Done</span>
        </button>
      </div>

      {/* Filter pills */}
      <div className="ds-row" style={{ marginBottom: 14, flexWrap: 'wrap', gap: 6 }}>
        {([
          ['attention', `Needs Attention (${attentionCount})`],
          ['interrupted', `Interrupted (${interruptedCount})`],
          ['failed', `Failed (${failedCount})`],
          ['partial', `Partially Done (${partialCount})`],
          ['deadline', `Deadlines (${deadlineCount})`],
          ['all', `All Tasks (${candidates.length})`],
        ] as Array<[FilterKey, string]>).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`ds-btn ds-btn-sm ${filter === key ? 'ds-btn-primary' : 'ds-btn-secondary'}`}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Empty state */}
      {filtered.length === 0 ? (
        <div className="ds-card" style={{ textAlign: 'center', padding: '32px 20px' }}>
          <CheckCircle2 size={32} color="#2DD48A" style={{ marginBottom: 8 }} />
          <div className="ds-card-title" style={{ marginBottom: 4 }}>
            {filter === 'attention' ? 'All caught up — nothing urgent needs recovery' : 'No tasks in this category'}
          </div>
          <p className="ds-muted" style={{ maxWidth: 480, margin: '0 auto 12px auto' }}>
            {candidates.length === 0
              ? 'When you start tasks, focus sprints, or hit unexpected interruptions, DoneSprint will surface gentle recovery options right here.'
              : 'You can view every tracked task (including snoozed or completed ones) under "All Tasks".'}
          </p>
          {candidates.length > 0 && filter !== 'all' && (
            <button type="button" className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => setFilter('all')}>
              View All Tasks ({candidates.length})
            </button>
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          {filtered.map((cand) => {
            const st = statusMeta(cand.recovery_status);
            const sprintMin = sprintDurations[cand.task_id] ?? 10;
            const breakdown = breakdowns[cand.task_id];
            const isHistOpen = Boolean(expandedHistory[cand.task_id]);
            const isEditingDue = Boolean(editingDeadline[cand.task_id]);
            const isPostponing = Boolean(postponeOpen[cand.task_id]);

            return (
              <div key={cand.task_id} className="ds-card ds-rcv-card">
                {/* Header */}
                <div className="ds-spacer-between" style={{ alignItems: 'flex-start', gap: 12 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                      <span className="ds-badge" style={{ color: st.color, background: st.bg, borderColor: `${st.color}44` }}>
                        {st.label}
                      </span>
                      <span className="ds-badge" style={{ color: '#A8BBB2', background: 'rgba(26, 35, 32, 0.90)' }}>
                        {cand.completion_phase}
                      </span>
                      {cand.due_at && (
                        <span className="ds-muted" style={{ fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <CalendarClock size={12} /> Due {new Date(cand.due_at).toLocaleString()}
                        </span>
                      )}
                      {cand.postpone_count > 0 && (
                        <span className="ds-muted" style={{ fontSize: '0.75rem' }}>
                          · Postponed {cand.postpone_count}×
                        </span>
                      )}
                    </div>
                    <h3 className="ds-card-title" style={{ marginBottom: 4, fontSize: '1.02rem' }}>
                      {cand.task_text}
                    </h3>
                    <div className="ds-muted" style={{ fontSize: '0.79rem' }}>
                      <strong style={{ color: '#2DD48A' }}>{cand.verified_actions_count}</strong> verified ·{' '}
                      <strong style={{ color: cand.failed_actions_count > 0 ? '#FCA5A5' : '#8FA69B' }}>
                        {cand.failed_actions_count}
                      </strong>{' '}
                      failed · <strong>{cand.pending_actions_count}</strong> pending ·{' '}
                      <strong>{cand.deliverables_count}</strong> saved file{cand.deliverables_count === 1 ? '' : 's'}
                      {cand.focused_minutes > 0 ? ` · ${cand.focused_minutes} min focused` : ''}
                    </div>
                  </div>

                  {/* Quick reminder controls */}
                  <div className="ds-row" style={{ gap: 6 }}>
                    {cand.reminders_muted ? (
                      <button
                        type="button"
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        title="Re-enable reminders"
                        onClick={() =>
                          void run(`dismiss:${cand.task_id}`, async () => {
                            onSnapshotUpdate(await api.dismissRecovery(cand.task_id, 'unmute'));
                          })
                        }
                      >
                        <Bell size={13} /> Unmute
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="ds-btn ds-btn-secondary ds-btn-sm"
                          title={`Snooze for ${prefs.dismiss_snooze_hours}h`}
                          onClick={() =>
                            void run(`dismiss:${cand.task_id}`, async () => {
                              onSnapshotUpdate(await api.dismissRecovery(cand.task_id, 'snooze'));
                              setBanner({ kind: 'ok', text: `Snoozed reminders for ${prefs.dismiss_snooze_hours} hours.` });
                            })
                          }
                        >
                          <Clock size={13} /> Snooze
                        </button>
                        <button
                          type="button"
                          className="ds-btn ds-btn-secondary ds-btn-sm"
                          title="Mute reminders for this task"
                          onClick={() =>
                            void run(`mute:${cand.task_id}`, async () => {
                              onSnapshotUpdate(await api.dismissRecovery(cand.task_id, 'mute'));
                            })
                          }
                        >
                          <BellOff size={13} />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Detected Signals */}
                {cand.signals.length > 0 && (
                  <div className="ds-rcv-signals">
                    {cand.signals.map((sig, idx) => (
                      <div key={`${sig.type}-${idx}`} className={`ds-rcv-signal sev-${sig.severity}`}>
                        <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '0.8rem' }}>{sig.title}</div>
                          <div style={{ fontSize: '0.75rem', opacity: 0.88 }}>{sig.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Latest Interruption context */}
                {cand.latest_interruption && (
                  <div className="ds-rcv-interrupt-box">
                    <div style={{ fontSize: '0.75rem', color: '#FCA5A5', fontWeight: 600 }}>
                      Last session paused · {new Date(cand.latest_interruption.created_at).toLocaleString()}
                    </div>
                    <div style={{ fontSize: '0.81rem', color: '#CAD6D0', marginTop: 2 }}>
                      Progress saved: <strong>{cand.latest_interruption.steps_completed}/{cand.latest_interruption.steps_total}</strong> steps
                      ({cand.latest_interruption.steps_verified} verified)
                      {cand.latest_interruption.reason ? ` · Reason: ${INTERRUPTION_REASONS.find((r) => r.value === cand.latest_interruption!.reason)?.label || 'Other'}` : ''}
                    </div>
                    {cand.latest_interruption.note && (
                      <div className="ds-muted" style={{ fontSize: '0.76rem', marginTop: 2 }}>
                        &ldquo;{cand.latest_interruption.note}&rdquo;
                      </div>
                    )}
                  </div>
                )}

                {/* Smallest Meaningful Next Action callout */}
                <div className="ds-rcv-next-action">
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div className="ds-label" style={{ marginBottom: 2, color: '#2DD48A' }}>
                      Smallest Meaningful Next Action
                    </div>
                    <div style={{ fontSize: '0.88rem', color: '#EDF3F0', fontWeight: 600 }}>
                      {cand.recovery_next_action ||
                        cand.recommendations[0]?.smallest_next_action ||
                        cand.latest_interruption?.next_step_text ||
                        'Ask the Recovery Agent for a gentle next step based on your saved progress.'}
                    </div>
                  </div>
                  <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <select
                      className="ds-select"
                      style={{ width: 92, padding: '6px 8px', fontSize: '0.79rem' }}
                      value={sprintMin}
                      onChange={(e) =>
                        setSprintDurations((prev) => ({ ...prev, [cand.task_id]: Number(e.target.value) || 10 }))
                      }
                      aria-label="Recovery sprint duration"
                    >
                      <option value={5}>5 min</option>
                      <option value={10}>10 min</option>
                      <option value={15}>15 min</option>
                      <option value={25}>25 min</option>
                    </select>
                    <button
                      type="button"
                      className="ds-btn ds-btn-primary ds-btn-sm"
                      disabled={busy || actionBusy === `sprint:${cand.task_id}:main`}
                      onClick={() =>
                        void handleLaunchRecoverySprint(
                          cand,
                          cand.recovery_next_action ||
                            cand.recommendations[0]?.smallest_next_action ||
                            `Complete the next tiny step on: ${cand.task_text.slice(0, 80)}`,
                          sprintMin
                        )
                      }
                    >
                      <Play size={13} /> Resume in Sprint
                    </button>
                  </div>
                </div>

                {/* Primary Recovery Actions Bar */}
                <div className="ds-row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    disabled={actionBusy === `analyze:${cand.task_id}`}
                    onClick={() =>
                      void run(`analyze:${cand.task_id}`, async () => {
                        const res = await api.analyzeRecovery(cand.task_id);
                        onSnapshotUpdate(res.snapshot);
                        setBanner({ kind: 'ok', text: 'Updated recovery recommendations using your latest task progress.' });
                      })
                    }
                  >
                    {actionBusy === `analyze:${cand.task_id}` ? (
                      <Loader2 size={13} className="ds-spin" />
                    ) : (
                      <Sparkles size={13} />
                    )}
                    Ask Recovery Agent
                  </button>

                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    disabled={actionBusy === `break:${cand.task_id}`}
                    onClick={() =>
                      void run(`break:${cand.task_id}`, async () => {
                        const res = await api.runAdaptiveBreakdown(cand.task_id);
                        onSnapshotUpdate(res.snapshot);
                        if (res.breakdown) {
                          setBreakdowns((prev) => ({ ...prev, [cand.task_id]: res.breakdown! }));
                        }
                      })
                    }
                  >
                    {actionBusy === `break:${cand.task_id}` ? (
                      <Loader2 size={13} className="ds-spin" />
                    ) : (
                      <Layers size={13} />
                    )}
                    Break Down Remaining
                  </button>

                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    onClick={() => {
                      setDeadlineDraft((prev) => ({
                        ...prev,
                        [cand.task_id]: {
                          due: formatDateLocalInput(cand.due_at),
                          mins: String(cand.planned_duration_minutes || ''),
                        },
                      }));
                      setEditingDeadline((prev) => ({ ...prev, [cand.task_id]: !prev[cand.task_id] }));
                    }}
                  >
                    <CalendarClock size={13} /> Deadline
                  </button>

                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    onClick={() => {
                      setPostponeDraft((prev) => ({
                        ...prev,
                        [cand.task_id]: prev[cand.task_id] || {
                          reason: 'lack_of_time',
                          note: '',
                          due: formatDateLocalInput(cand.due_at),
                        },
                      }));
                      setPostponeOpen((prev) => ({ ...prev, [cand.task_id]: !prev[cand.task_id] }));
                    }}
                  >
                    <Clock size={13} /> Postpone
                  </button>

                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    onClick={() => onOpenCompletionReport(cand.task_id)}
                  >
                    <ShieldCheck size={13} /> Proof of Completion
                  </button>

                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    disabled={busy}
                    onClick={() => void onResumeTask(cand.task_id)}
                  >
                    <ArrowRight size={13} /> Open Workflow
                  </button>
                </div>

                {/* Inline Deadline Editor */}
                {isEditingDue && (
                  <div className="ds-rcv-inline-panel">
                    <div className="ds-grid-2" style={{ gap: 10 }}>
                      <div>
                        <label className="ds-label">Target deadline (optional)</label>
                        <input
                          type="datetime-local"
                          className="ds-input"
                          value={deadlineDraft[cand.task_id]?.due || ''}
                          onChange={(e) =>
                            setDeadlineDraft((prev) => ({
                              ...prev,
                              [cand.task_id]: { ...(prev[cand.task_id] || { mins: '' }), due: e.target.value },
                            }))
                          }
                        />
                      </div>
                      <div>
                        <label className="ds-label">Planned duration (minutes, optional)</label>
                        <input
                          type="number"
                          className="ds-input"
                          min={5}
                          max={1440}
                          placeholder="e.g., 45"
                          value={deadlineDraft[cand.task_id]?.mins || ''}
                          onChange={(e) =>
                            setDeadlineDraft((prev) => ({
                              ...prev,
                              [cand.task_id]: { ...(prev[cand.task_id] || { due: '' }), mins: e.target.value },
                            }))
                          }
                        />
                      </div>
                    </div>
                    <div className="ds-row" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="ds-btn ds-btn-primary ds-btn-sm"
                        disabled={actionBusy === `due:${cand.task_id}`}
                        onClick={() =>
                          void run(`due:${cand.task_id}`, async () => {
                            const d = deadlineDraft[cand.task_id];
                            const next = await api.updateTaskDeadline(cand.task_id, {
                              due_at: d?.due ? new Date(d.due).toISOString() : null,
                              planned_duration_minutes: d?.mins ? Number(d.mins) : null,
                            });
                            onSnapshotUpdate(next);
                            setEditingDeadline((prev) => ({ ...prev, [cand.task_id]: false }));
                          })
                        }
                      >
                        <Check size={13} /> Save Deadline
                      </button>
                      <button
                        type="button"
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        onClick={() => setEditingDeadline((prev) => ({ ...prev, [cand.task_id]: false }))}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Postpone Panel */}
                {isPostponing && (
                  <div className="ds-rcv-inline-panel">
                    <div className="ds-label">Postpone consciously (never changes deadlines without your input)</div>
                    <div className="ds-grid-2" style={{ gap: 10, marginTop: 6 }}>
                      <div>
                        <label className="ds-label">Why are you postponing? (optional)</label>
                        <select
                          className="ds-select"
                          value={postponeDraft[cand.task_id]?.reason || 'lack_of_time'}
                          onChange={(e) =>
                            setPostponeDraft((prev) => ({
                              ...prev,
                              [cand.task_id]: {
                                ...(prev[cand.task_id] || { note: '', due: '' }),
                                reason: e.target.value as InterruptionReason,
                              },
                            }))
                          }
                        >
                          {INTERRUPTION_REASONS.map((r) => (
                            <option key={r.value} value={r.value}>{r.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="ds-label">New target date (optional)</label>
                        <input
                          type="datetime-local"
                          className="ds-input"
                          value={postponeDraft[cand.task_id]?.due || ''}
                          onChange={(e) =>
                            setPostponeDraft((prev) => ({
                              ...prev,
                              [cand.task_id]: {
                                ...(prev[cand.task_id] || { reason: 'lack_of_time', note: '' }),
                                due: e.target.value,
                              },
                            }))
                          }
                        />
                      </div>
                    </div>
                    <input
                      className="ds-input"
                      style={{ marginTop: 8 }}
                      placeholder="Short optional note..."
                      value={postponeDraft[cand.task_id]?.note || ''}
                      onChange={(e) =>
                        setPostponeDraft((prev) => ({
                          ...prev,
                          [cand.task_id]: {
                            ...(prev[cand.task_id] || { reason: 'lack_of_time', due: '' }),
                            note: e.target.value,
                          },
                        }))
                      }
                    />
                    <div className="ds-row" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="ds-btn ds-btn-primary ds-btn-sm"
                        disabled={actionBusy === `postpone:${cand.task_id}`}
                        onClick={() =>
                          void run(`postpone:${cand.task_id}`, async () => {
                            const d = postponeDraft[cand.task_id];
                            const next = await api.postponeTask(cand.task_id, {
                              reason: d?.reason || null,
                              note: d?.note || '',
                              new_due_at: d?.due ? new Date(d.due).toISOString() : undefined,
                            });
                            onSnapshotUpdate(next);
                            setPostponeOpen((prev) => ({ ...prev, [cand.task_id]: false }));
                          })
                        }
                      >
                        Record Postpone
                      </button>
                      <button
                        type="button"
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        onClick={() => setPostponeOpen((prev) => ({ ...prev, [cand.task_id]: false }))}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Adaptive Breakdown Preview (user must approve to apply) */}
                {breakdown && (
                  <div className="ds-rcv-inline-panel" style={{ borderColor: 'rgba(52,211,153,0.35)' }}>
                    <div className="ds-spacer-between" style={{ marginBottom: 6 }}>
                      <strong style={{ color: '#2DD48A', fontSize: '0.86rem' }}>
                        Adaptive Breakdown (Preserves {breakdown.preserved_verified_count} Verified Item{breakdown.preserved_verified_count === 1 ? '' : 's'})
                      </strong>
                      <button
                        type="button"
                        className="ds-icon-btn"
                        onClick={() =>
                          setBreakdowns((prev) => {
                            const copy = { ...prev };
                            delete copy[cand.task_id];
                            return copy;
                          })
                        }
                      >
                        <X size={14} />
                      </button>
                    </div>
                    <p className="ds-muted" style={{ fontSize: '0.79rem', margin: '0 0 8px 0' }}>{breakdown.summary}</p>
                    <div style={{ display: 'grid', gap: 6 }}>
                      {breakdown.steps.map((s, i) => (
                        <div key={i} className="ds-rcv-break-step">
                          <span className="ds-mono" style={{ color: '#2DD48A', fontSize: '0.76rem' }}>{i + 1}.</span>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: '0.83rem', color: '#EDF3F0', fontWeight: 600 }}>
                              {s.title}
                              {s.estimated_minutes ? (
                                <span className="ds-muted" style={{ fontWeight: 400 }}> · ~{s.estimated_minutes} min</span>
                              ) : null}
                            </div>
                            <div className="ds-muted" style={{ fontSize: '0.75rem' }}>{s.why}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="ds-row" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="ds-btn ds-btn-success ds-btn-sm"
                        disabled={actionBusy === `apply-br:${cand.task_id}`}
                        onClick={() =>
                          void run(`apply-br:${cand.task_id}`, async () => {
                            const res = await api.runAdaptiveBreakdown(cand.task_id, {
                              apply_steps: breakdown.steps.map((s) => s.title),
                            });
                            onSnapshotUpdate(res.snapshot);
                            setBreakdowns((prev) => {
                              const copy = { ...prev };
                              delete copy[cand.task_id];
                              return copy;
                            });
                            setBanner({
                              kind: 'ok',
                              text: 'Added smaller recovery steps to your checklist without touching verified work.',
                            });
                          })
                        }
                      >
                        <Check size={13} /> Add Steps to My Checklist
                      </button>
                      <button
                        type="button"
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        onClick={() =>
                          void handleLaunchRecoverySprint(
                            cand,
                            breakdown.priority_next_action,
                            breakdown.steps[0]?.estimated_minutes
                              ? Math.max(5, breakdown.steps[0].estimated_minutes)
                              : 10
                          )
                        }
                      >
                        <Play size={13} /> Focus on Step 1
                      </button>
                    </div>
                  </div>
                )}

                {/* Smart Recovery Recommendations */}
                {cand.recommendations.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <div className="ds-label" style={{ marginBottom: 8 }}>
                      Smart Recovery Suggestions ({cand.recommendations.length})
                    </div>
                    <div style={{ display: 'grid', gap: 8 }}>
                      {cand.recommendations.map((rec) => {
                        const isModifying = modifyRecId === rec.id;
                        return (
                          <div
                            key={rec.id}
                            className={`ds-rcv-rec status-${rec.status}`}
                          >
                            <div className="ds-spacer-between" style={{ alignItems: 'flex-start', gap: 8 }}>
                              <div style={{ flex: 1 }}>
                                <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                  <strong style={{ fontSize: '0.86rem', color: '#EDF3F0' }}>{rec.title}</strong>
                                  {rec.estimated_minutes && (
                                    <span className="ds-muted" style={{ fontSize: '0.73rem' }}>~{rec.estimated_minutes} min</span>
                                  )}
                                  {rec.status !== 'pending' && (
                                    <span
                                      className="ds-badge"
                                      style={{
                                        fontSize: '0.67rem',
                                        color:
                                          rec.status === 'rejected'
                                            ? '#FCA5A5'
                                            : '#2DD48A',
                                        background:
                                          rec.status === 'rejected'
                                            ? 'rgba(239, 68, 68, 0.14)'
                                            : 'rgba(45, 212, 138, 0.14)',
                                      }}
                                    >
                                      {rec.status}
                                    </span>
                                  )}
                                </div>
                                <div className="ds-muted" style={{ fontSize: '0.79rem', marginTop: 3 }}>{rec.description}</div>
                                <div style={{ fontSize: '0.78rem', color: '#FF733E', marginTop: 4 }}>
                                  Next action: {rec.smallest_next_action}
                                </div>
                                {rec.rationale && (
                                  <div className="ds-muted" style={{ fontSize: '0.73rem', marginTop: 2 }}>
                                    Why: {rec.rationale}
                                  </div>
                                )}
                              </div>
                            </div>

                            {isModifying && (
                              <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(237, 243, 240, 0.10)' }}>
                                <input
                                  className="ds-input"
                                  value={modifyDraft.text}
                                  onChange={(e) => setModifyDraft((prev) => ({ ...prev, text: e.target.value }))}
                                  placeholder="Edit the next action..."
                                />
                                <div className="ds-row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
                                  <select
                                    className="ds-select"
                                    style={{ width: 96, padding: '5px 8px', fontSize: '0.77rem' }}
                                    value={modifyDraft.mins}
                                    onChange={(e) =>
                                      setModifyDraft((prev) => ({ ...prev, mins: Number(e.target.value) || 10 }))
                                    }
                                  >
                                    <option value={5}>5 min</option>
                                    <option value={10}>10 min</option>
                                    <option value={15}>15 min</option>
                                    <option value={25}>25 min</option>
                                    <option value={45}>45 min</option>
                                  </select>
                                  <input
                                    className="ds-input"
                                    style={{ flex: 1, minWidth: 150, padding: '5px 8px', fontSize: '0.77rem' }}
                                    value={modifyDraft.note}
                                    onChange={(e) => setModifyDraft((prev) => ({ ...prev, note: e.target.value }))}
                                    placeholder="Optional note..."
                                  />
                                  <button
                                    type="button"
                                    className="ds-btn ds-btn-primary ds-btn-sm"
                                    onClick={() =>
                                      void run(`mod:${rec.id}`, async () => {
                                        const next = await api.decideRecoveryRecommendation(cand.task_id, rec.id, {
                                          decision: 'modify',
                                          modified_next_action: modifyDraft.text,
                                          modified_duration_min: modifyDraft.mins,
                                          user_note: modifyDraft.note,
                                        });
                                        onSnapshotUpdate(next);
                                        setModifyRecId(null);
                                      })
                                    }
                                  >
                                    Save Plan
                                  </button>
                                  <button
                                    type="button"
                                    className="ds-btn ds-btn-secondary ds-btn-sm"
                                    onClick={() => setModifyRecId(null)}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}

                            {!isModifying && (
                              <div className="ds-row" style={{ marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
                                {rec.status === 'pending' && (
                                  <>
                                    <button
                                      type="button"
                                      className="ds-btn ds-btn-primary ds-btn-sm"
                                      disabled={actionBusy === `accept:${rec.id}`}
                                      onClick={() => void handleAcceptRecommendation(cand, rec)}
                                    >
                                      <Check size={12} /> Accept
                                    </button>
                                    <button
                                      type="button"
                                      className="ds-btn ds-btn-secondary ds-btn-sm"
                                      onClick={() => {
                                        setModifyRecId(rec.id);
                                        setModifyDraft({
                                          text: rec.smallest_next_action,
                                          mins: rec.suggested_duration_min || 10,
                                          note: '',
                                        });
                                      }}
                                    >
                                      <Edit3 size={12} /> Modify
                                    </button>
                                    <button
                                      type="button"
                                      className="ds-btn ds-btn-secondary ds-btn-sm"
                                      onClick={() =>
                                        void run(`rej:${rec.id}`, async () => {
                                          onSnapshotUpdate(
                                            await api.decideRecoveryRecommendation(cand.task_id, rec.id, {
                                              decision: 'reject',
                                            })
                                          );
                                        })
                                      }
                                    >
                                      <XCircle size={12} /> Reject
                                    </button>
                                  </>
                                )}
                                {(rec.status === 'accepted' || rec.status === 'modified') && (
                                  <>
                                    {rec.type === 'retry_failed_action' && rec.target_step_id ? (
                                      <button
                                        type="button"
                                        className="ds-btn ds-btn-primary ds-btn-sm"
                                        disabled={actionBusy === `retry:${rec.target_step_id}`}
                                        onClick={() => void handleRetryFailedStep(cand, rec.target_step_id!)}
                                      >
                                        <RotateCcw size={12} /> Retry Failed Action
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        className="ds-btn ds-btn-primary ds-btn-sm"
                                        onClick={() =>
                                          void handleLaunchRecoverySprint(
                                            cand,
                                            rec.smallest_next_action,
                                            rec.suggested_duration_min || sprintMin,
                                            rec.id
                                          )
                                        }
                                      >
                                        <Play size={12} /> Start {rec.suggested_duration_min || sprintMin}-min Sprint
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Collapsible Chronological Recovery History */}
                <button
                  type="button"
                  className="ds-attempt-toggle"
                  onClick={() => setExpandedHistory((prev) => ({ ...prev, [cand.task_id]: !prev[cand.task_id] }))}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <HistoryIcon size={13} /> Recovery History ({cand.history.length})
                  </span>
                  {isHistOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {isHistOpen && (
                  <div className="ds-rcv-timeline">
                    {cand.history.length === 0 ? (
                      <div className="ds-muted" style={{ fontSize: '0.78rem', padding: '6px 0' }}>
                        No recovery events recorded yet. Events are logged automatically when interruptions, retries, or decisions occur.
                      </div>
                    ) : (
                      cand.history.map((ev) => (
                        <div key={ev.id} className="ds-rcv-timeline-row">
                          <span className="ds-rcv-timeline-dot" />
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: '0.8rem', color: '#CAD6D0', fontWeight: 500 }}>{ev.summary}</div>
                            {ev.detail && <div className="ds-muted" style={{ fontSize: '0.73rem' }}>{ev.detail}</div>}
                            <div className="ds-muted" style={{ fontSize: '0.7rem', marginTop: 2 }}>
                              {new Date(ev.timestamp).toLocaleString()}
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
