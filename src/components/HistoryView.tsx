import { useState } from 'react';
import { Download, Calendar, RotateCcw, Search, Receipt, ShieldCheck } from 'lucide-react';
import type { SprintHistoryRecord, WorkspaceSnapshot } from '../shared/models.ts';
import { formatMmSs, friendlyStatus, friendlyToolTitle } from '../shared/presenters.ts';
import { api } from '../api.ts';
import { SprintReceiptModal, type SprintReceiptData } from './SprintReceiptModal.tsx';

interface HistoryViewProps {
  snapshot: WorkspaceSnapshot;
  busy: boolean;
  onResumeTask: (taskId: string) => Promise<void>;
  onOpenCompletionReport: (taskId: string) => void;
}

export function HistoryView({ snapshot, busy, onResumeTask, onOpenCompletionReport }: HistoryViewProps) {
  const { tasks, sprint_history, artifacts } = snapshot;
  const [query, setQuery] = useState('');
  const [activeReceipt, setActiveReceipt] = useState<SprintReceiptData | null>(null);

  const openReceipt = (s: SprintHistoryRecord) => {
    setActiveReceipt({
      taskName: s.task_name,
      blocker: s.detected_blocker,
      actualDurationSec: s.actual_duration_sec,
      plannedDurationSec: s.planned_duration_sec,
      stepsVerified: s.steps_verified || 0,
      stepsSelfChecked: s.steps_self_checked || 0,
      stepsTotal: s.steps_total,
      verificationMode: s.verification_mode || 'strict',
      outcome: s.outcome,
      createdAt: s.created_at,
      proctorEnabled: s.proctor_enabled,
      integrityScore: s.integrity_score,
      proctorViolations: s.proctor_violations,
      proctorFlagged: s.proctor_flagged,
    });
  };

  const q = query.trim().toLowerCase();
  const filteredTasks = tasks.filter(
    (t) => !q || t.task_text.toLowerCase().includes(q) || (t.analysis_summary?.detected_blocker || '').toLowerCase().includes(q)
  );
  const filteredSprints = sprint_history.filter(
    (s) => !q || s.task_name.toLowerCase().includes(q) || s.outcome.toLowerCase().includes(q)
  );

  return (
    <div>
      <div className="ds-page-header">
        <h2 className="ds-page-title">7. History &amp; Saved Deliverables</h2>
        <p className="ds-page-desc">Resume saved tasks at their exact workflow stage or re-download verified files.</p>
      </div>

      <div className="ds-card" style={{ padding: '12px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Search size={15} color="#8FA69B" />
          <input
            className="ds-input"
            style={{ border: 'none', background: 'transparent', padding: '4px 2px' }}
            placeholder="Search tasks, blockers, or sprint outcomes..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      <div className="ds-card">
        <h3 className="ds-card-title">Tasks ({filteredTasks.length})</h3>
        {filteredTasks.length === 0 ? (
          <div className="ds-muted">No tasks recorded yet.</div>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {filteredTasks.map((t) => {
              const st = friendlyStatus(t.workflow_completed ? 'COMPLETED' : t.contract_status);
              return (
                <div
                  key={t.task_id}
                  style={{
                    background: 'rgba(20, 27, 24, 0.84)',
                    border: '1px solid rgba(237, 243, 240, 0.12)',
                    borderRadius: 12,
                    padding: '12px 14px',
                  }}
                >
                  <div className="ds-spacer-between">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.92rem', color: '#EDF3F0' }}>{t.task_text}</div>
                      <div className="ds-muted" style={{ fontSize: '0.78rem', marginTop: 3 }}>
                        Blocker: {t.analysis_summary?.detected_blocker || 'Not analyzed'} · Updated{' '}
                        {new Date(t.updated_at).toLocaleString()}
                      </div>
                    </div>
                    <div className="ds-row">
                      <span className="ds-badge" style={{ color: st.color, background: st.bg }}>
                        {st.label}
                      </span>
                      <button
                        type="button"
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        onClick={() => onOpenCompletionReport(t.task_id)}
                      >
                        <ShieldCheck size={13} /> Report
                      </button>
                      <button
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        disabled={busy}
                        onClick={() => onResumeTask(t.task_id)}
                      >
                        <RotateCcw size={13} /> Resume
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="ds-card">
        <h3 className="ds-card-title">Generated Deliverables ({artifacts.length})</h3>
        {artifacts.length === 0 ? (
          <div className="ds-muted">No verified files saved yet.</div>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {artifacts.map((art) => (
              <div
                key={art.id}
                className="ds-spacer-between"
                style={{
                  background: 'rgba(20, 27, 24, 0.84)',
                  border: '1px solid rgba(52,211,153,0.22)',
                  borderRadius: 12,
                  padding: '10px 14px',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{friendlyToolTitle(art.tool_name)}</div>
                  <div className="ds-muted" style={{ fontSize: '0.77rem' }}>
                    {art.filename} · {new Date(art.created_at).toLocaleString()}
                  </div>
                </div>
                <div className="ds-row">
                  <button
                    className="ds-btn ds-btn-primary ds-btn-sm"
                    onClick={() => api.downloadArtifact(art.id, art.filename, 'md')}
                  >
                    <Download size={13} /> .md
                  </button>
                  {art.companion_ics_filename && (
                    <button
                      className="ds-btn ds-btn-success ds-btn-sm"
                      onClick={() => api.downloadArtifact(art.id, art.companion_ics_filename!, 'ics')}
                    >
                      <Calendar size={13} /> .ics
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="ds-card">
        <h3 className="ds-card-title">Completed Focus Sprints ({filteredSprints.length})</h3>
        {filteredSprints.length === 0 ? (
          <div className="ds-muted">No focus sprints logged yet.</div>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {filteredSprints.map((s) => (
              <div
                key={s.sprint_id}
                style={{
                  background: 'rgba(20, 27, 24, 0.84)',
                  border: '1px solid rgba(237, 243, 240, 0.12)',
                  borderRadius: 12,
                  padding: '12px 14px',
                }}
              >
                <div className="ds-spacer-between">
                  <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{s.task_name}</div>
                  <div className="ds-row" style={{ gap: 6 }}>
                    <span className="ds-badge">{s.outcome}</span>
                    <button
                      type="button"
                      className="ds-btn ds-btn-secondary ds-btn-sm"
                      onClick={() => openReceipt(s)}
                    >
                      <Receipt size={13} /> Receipt
                    </button>
                  </div>
                </div>
                <div className="ds-muted ds-tabular" style={{ fontSize: '0.79rem', marginTop: 4 }}>
                  Focused {formatMmSs(s.actual_duration_sec)} / {formatMmSs(s.planned_duration_sec)} · Steps:{' '}
                  {s.steps_completed}/{s.steps_total} ({s.steps_verified || 0} verified, {s.steps_self_checked || 0} self-checked) ·{' '}
                  {s.verification_mode === 'flexible' ? 'Flexible' : 'Strict Proof'} · {s.source.toUpperCase()}
                  {s.proctor_enabled && (
                    <>
                      {' '}
                      ·{' '}
                      <span style={{ color: (s.integrity_score ?? 100) >= 80 ? '#2DD48A' : '#FCD34D', fontWeight: 600 }}>
                        Proctored {s.integrity_score ?? 100}% ({s.proctor_violations ?? 0} warn)
                      </span>
                    </>
                  )}
                </div>
                {s.reflection && (
                  <div className="ds-card-body" style={{ fontSize: '0.83rem', marginTop: 6 }}>
                    &ldquo;{s.reflection}&rdquo;
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {activeReceipt && (
        <SprintReceiptModal receipt={activeReceipt} onClose={() => setActiveReceipt(null)} />
      )}
    </div>
  );
}
