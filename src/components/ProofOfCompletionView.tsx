import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  FileText,
  Download,
  Calendar,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  RotateCcw,
  Copy,
  Check,
  ClipboardCheck,
  History as HistoryIcon,
  LifeBuoy,
} from 'lucide-react';
import type {
  CompletionReport,
  EvidenceItem,
  FinalOutcomeStatus,
  WorkspaceSnapshot,
} from '../shared/models.ts';
import { friendlyFileType, friendlyToolTitle } from '../shared/presenters.ts';
import { api } from '../api.ts';

interface ProofOfCompletionViewProps {
  snapshot: WorkspaceSnapshot;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onSnapshotUpdate: (next: WorkspaceSnapshot) => void;
  onUpdateChecklist: (
    itemId: string,
    status: 'pending' | 'in_progress' | 'completed' | 'blocked',
    evidence: string
  ) => Promise<void>;
  onOpenRecoveryCenter?: () => void;
}

type EvidenceFilter = 'all' | 'system_verified' | 'user_confirmed' | 'failed';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function outcomeBadge(status: FinalOutcomeStatus): { label: string; color: string; bg: string } {
  switch (status) {
    case 'verified_completed':
      return { label: 'Verified Complete', color: '#2DD48A', bg: 'rgba(45, 212, 138, 0.14)' };
    case 'needs_user_confirmation':
      return { label: 'Needs Your Confirmation', color: '#FCD34D', bg: 'rgba(245, 158, 11, 0.14)' };
    case 'partially_completed':
      return { label: 'Partially Completed', color: '#F59E0B', bg: 'rgba(245, 158, 11, 0.14)' };
    case 'failed':
      return { label: 'Needs Attention (Failed)', color: '#FCA5A5', bg: 'rgba(239, 68, 68, 0.14)' };
    default:
      return { label: 'In Progress', color: '#FF733E', bg: 'rgba(255, 115, 62, 0.14)' };
  }
}

function friendlyEvidenceType(type: EvidenceItem['type']): string {
  switch (type) {
    case 'generated_file':
      return 'Generated File';
    case 'tool_execution':
      return 'Action Run';
    case 'output_validation':
      return 'Output Check';
    case 'user_confirmation':
      return 'User Confirmation';
    case 'retry_attempt':
      return 'Retry Attempt';
  }
}

export function ProofOfCompletionView({
  snapshot,
  selectedTaskId,
  onSelectTask,
  onSnapshotUpdate,
  onUpdateChecklist,
  onOpenRecoveryCenter,
}: ProofOfCompletionViewProps) {
  const effectiveTaskId = selectedTaskId || snapshot.active_task?.task_id || snapshot.tasks[0]?.task_id || null;
  const [report, setReport] = useState<CompletionReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [evidenceFilter, setEvidenceFilter] = useState<EvidenceFilter>('all');
  const [copied, setCopied] = useState(false);
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({});

  const loadReport = async (taskId: string) => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getCompletionReport(taskId);
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load completion report.');
      setReport(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!effectiveTaskId) {
      setReport(null);
      return;
    }
    void loadReport(effectiveTaskId);
  }, [effectiveTaskId, snapshot.active_task?.updated_at]);

  if (!effectiveTaskId) {
    return (
      <div>
        <div className="ds-page-header">
          <h2 className="ds-page-title">Proof of Completion</h2>
          <p className="ds-page-desc">
            Track real evidence across every planned, executed, and verified task action.
          </p>
        </div>
        <div className="ds-card">
          <div className="ds-card-title">No tasks yet</div>
          <div className="ds-card-body">
            Submit a task in Stage 1: Task Intake to see its live execution states, evidence log, and final completion report here.
          </div>
        </div>
      </div>
    );
  }

  const handleVerifyNow = async () => {
    setActionBusy('verify');
    setError('');
    setNotice('');
    try {
      const res = await api.verifyTaskEvidence(effectiveTaskId);
      onSnapshotUpdate(res.snapshot);
      setReport(res.report);
      setNotice('Live verification check finished using stored files and checks.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not re-verify evidence.');
    } finally {
      setActionBusy('');
    }
  };

  const handleRetryStep = async (stepId: string) => {
    setActionBusy(stepId);
    setError('');
    setNotice('');
    try {
      const res = await api.retryPlanStep(stepId);
      onSnapshotUpdate(res.snapshot);
      setReport(res.report);
      setNotice('Action retried and fresh evidence recorded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed.');
    } finally {
      setActionBusy('');
    }
  };

  const handleFinalize = async (requestedStatus: 'verified_completed' | 'partially_completed' | 'failed') => {
    setActionBusy('finalize');
    setError('');
    setNotice('');
    try {
      const res = await api.finalizeTaskReport(effectiveTaskId, requestedStatus);
      onSnapshotUpdate(res.snapshot);
      setReport(res.report);
      setNotice(`Completion report finalized as "${requestedStatus.replace(/_/g, ' ')}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finalize report.');
    } finally {
      setActionBusy('');
    }
  };

  const handleCopySummary = async () => {
    if (!report) return;
    const text = [
      `Proof of Completion — ${report.original_task}`,
      `Phase: ${report.completion_phase} | Status: ${outcomeBadge(report.final_status).label}`,
      `Planned: ${report.counts.total_planned} | Executed: ${report.counts.executed} | System Verified: ${report.counts.verified_system} | User Confirmed: ${report.counts.verified_user} | Failed: ${report.counts.failed} | Pending: ${report.counts.pending}`,
      report.summary_text,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors in restricted frames
    }
  };

  const isActiveTask = snapshot.active_task?.task_id === effectiveTaskId;
  const badge = report ? outcomeBadge(report.final_status) : outcomeBadge('in_progress');
  const phaseOrder = report?.completion_phase === 'VERIFIED' ? 3 : report?.completion_phase === 'EXECUTED' ? 2 : 1;

  const filteredEvidence = (report?.evidence || []).filter((item) => {
    if (evidenceFilter === 'all') return true;
    if (evidenceFilter === 'failed') return item.status === 'failed';
    return item.source === evidenceFilter;
  });

  const canFinalizeVerified = Boolean(
    report &&
      report.completion_phase === 'VERIFIED' &&
      report.final_status === 'verified_completed'
  );

  return (
    <div>
      <div className="ds-spacer-between ds-page-header">
        <div>
          <h2 className="ds-page-title">Proof of Completion</h2>
          <p className="ds-page-desc">
            Every task separates Planned, Executed, and Verified states backed by real files, checks, and your confirmation.
          </p>
        </div>
        <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {onOpenRecoveryCenter && report && report.final_status !== 'verified_completed' && (
            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-btn-sm"
              onClick={onOpenRecoveryCenter}
            >
              <LifeBuoy size={14} /> Open Recovery Center
            </button>
          )}
          {snapshot.tasks.length > 1 && (
            <select
              className="ds-select"
              style={{ width: 'auto', minWidth: 220, maxWidth: 320 }}
              value={effectiveTaskId}
              aria-label="Select task report"
              onChange={(e) => onSelectTask(e.target.value)}
            >
              {snapshot.tasks.map((t) => (
                <option key={t.task_id} value={t.task_id}>
                  {t.task_text.slice(0, 48)}{t.task_text.length > 48 ? '…' : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {error && <div className="ds-alert ds-alert-error">{error}</div>}
      {notice && <div className="ds-alert ds-alert-success">{notice}</div>}

      {loading && !report && (
        <div className="ds-card">
          <div className="ds-muted">Loading real execution records and evidence…</div>
        </div>
      )}

      {report && (
        <>
          {/* 3-State Lifecycle Header */}
          <div className="ds-card">
            <div className="ds-spacer-between" style={{ marginBottom: 14 }}>
              <div style={{ minWidth: 0 }}>
                <div className="ds-label" style={{ marginBottom: 2 }}>Original Task</div>
                <div style={{ fontSize: '1.08rem', fontWeight: 700, color: '#EDF3F0', lineHeight: 1.4 }}>
                  {report.original_task}
                </div>
              </div>
              <span
                className="ds-badge"
                style={{ color: badge.color, background: badge.bg, borderColor: `${badge.color}55` }}
              >
                {badge.label}
              </span>
            </div>

            <div className="ds-poc-phases">
              <div className={`ds-poc-phase ${phaseOrder >= 1 ? 'reached' : ''}`}>
                <div className="ds-poc-phase-top">
                  <Clock size={14} /> <span>1. Planned</span>
                </div>
                <div className="ds-meta-line">Analysis &amp; plan created</div>
              </div>
              <div className={`ds-poc-phase ${phaseOrder >= 2 ? 'reached' : ''}`}>
                <div className="ds-poc-phase-top">
                  <ClipboardCheck size={14} /> <span>2. Executed</span>
                </div>
                <div className="ds-meta-line">Approved actions actually ran</div>
              </div>
              <div className={`ds-poc-phase ${phaseOrder >= 3 ? 'verified' : ''}`}>
                <div className="ds-poc-phase-top">
                  <ShieldCheck size={14} /> <span>3. Verified</span>
                </div>
                <div className="ds-meta-line">Checks passed &amp; confirmed</div>
              </div>
            </div>

            <div className="ds-meta-line" style={{ marginTop: 12, color: '#A8BBB2' }}>
              {report.summary_text}
            </div>
            <div className="ds-muted" style={{ marginTop: 6, fontSize: '0.78rem' }}>
              <strong>Execution plan:</strong> {report.plan_summary}
            </div>
          </div>

          {/* KPI Counts */}
          <div className="ds-grid-4">
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">Planned Actions</div>
              <div className="ds-kpi-value">{report.counts.total_planned}</div>
              <div className="ds-kpi-foot">{report.counts.executed} executed so far</div>
            </div>
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">System-Verified</div>
              <div className="ds-kpi-value" style={{ color: '#2DD48A' }}>
                {report.counts.verified_system}
              </div>
              <div className="ds-kpi-foot">Backed by file &amp; output checks</div>
            </div>
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">User-Confirmed</div>
              <div className="ds-kpi-value" style={{ color: '#FCD34D' }}>
                {report.counts.verified_user}
              </div>
              <div className="ds-kpi-foot">Explicitly checked by you</div>
            </div>
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">Failed / Pending</div>
              <div className="ds-kpi-value" style={{ color: report.counts.failed > 0 ? '#FCA5A5' : '#CAD6D0' }}>
                {report.counts.failed} / {report.counts.pending}
              </div>
              <div className="ds-kpi-foot">
                {report.counts.skipped_or_rejected > 0
                  ? `${report.counts.skipped_or_rejected} skipped or rejected`
                  : 'Never forced to complete'}
              </div>
            </div>
          </div>

          {/* Actions Breakdown */}
          <div className="ds-card">
            <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="ds-card-title" style={{ marginBottom: 2 }}>
                  Actions Breakdown ({report.actions.length})
                </h3>
                <div className="ds-muted">
                  Clear separation between system-verified outputs and actions that require your confirmation.
                </div>
              </div>
              <button
                type="button"
                className="ds-btn ds-btn-secondary ds-btn-sm"
                disabled={actionBusy === 'verify'}
                onClick={handleVerifyNow}
              >
                <RefreshCw size={13} className={actionBusy === 'verify' ? 'ds-spin' : ''} />
                {actionBusy === 'verify' ? 'Checking…' : 'Verify Evidence Now'}
              </button>
            </div>

            {report.actions.length === 0 ? (
              <div className="ds-muted">Generate an execution plan in Stage 3 to populate actions here.</div>
            ) : (
              <div style={{ display: 'grid', gap: 9 }}>
                {report.actions.map((act) => {
                  const isVerified = act.bucket === 'verified';
                  const isFailed = act.bucket === 'failed';
                  const isUserConfirmed = act.source === 'user_confirmed';
                  const color = isVerified
                    ? isUserConfirmed
                      ? '#FCD34D'
                      : '#2DD48A'
                    : isFailed
                      ? '#FCA5A5'
                      : '#8FA69B';

                  return (
                    <div key={act.id} className="ds-poc-action-row">
                      <div className="ds-spacer-between" style={{ alignItems: 'flex-start' }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            {isVerified ? (
                              isUserConfirmed ? (
                                <UserCheck size={15} color="#FCD34D" />
                              ) : (
                                <CheckCircle2 size={15} color="#2DD48A" />
                              )
                            ) : isFailed ? (
                              <XCircle size={15} color="#FCA5A5" />
                            ) : (
                              <AlertTriangle size={15} color="#8FA69B" />
                            )}
                            <span style={{ fontWeight: 600, fontSize: '0.9rem', color: '#EDF3F0' }}>
                              {act.title}
                            </span>
                            <span
                              className="ds-badge"
                              style={{ color, borderColor: `${color}55`, background: `${color}1A` }}
                            >
                              {act.status_label}
                            </span>
                          </div>
                          <div className="ds-meta-line" style={{ marginTop: 4 }}>
                            {act.actor_type === 'agent'
                              ? act.tool_name
                                ? friendlyToolTitle(act.tool_name)
                                : 'System action'
                              : 'Requires your confirmation'}
                            {act.attempt_count > 0 ? ` · ${act.attempt_count} attempt${act.attempt_count === 1 ? '' : 's'}` : ''}
                            {act.executed_at ? ` · Executed ${new Date(act.executed_at).toLocaleTimeString()}` : ''}
                            {act.verified_at ? ` · Verified ${new Date(act.verified_at).toLocaleTimeString()}` : ''}
                          </div>
                          {act.reason && (
                            <div className="ds-meta-line" style={{ color: '#FCD34D', marginTop: 4 }}>
                              Reason: {act.reason}
                            </div>
                          )}
                          {act.evidence_note && (
                            <div className="ds-meta-line" style={{ color: '#A8BBB2', marginTop: 3 }}>
                              {act.evidence_note}
                            </div>
                          )}

                          {act.actor_type === 'user' && isActiveTask && (
                            <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                              <label className="ds-row" style={{ fontSize: '0.8rem', color: '#CAD6D0', cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={isVerified}
                                  disabled={Boolean(actionBusy)}
                                  onChange={async (e) => {
                                    setActionBusy(act.id);
                                    try {
                                      await onUpdateChecklist(
                                        act.id,
                                        e.target.checked ? 'completed' : 'pending',
                                        noteDraft[act.id] ?? act.evidence_note ?? ''
                                      );
                                      await loadReport(effectiveTaskId);
                                    } finally {
                                      setActionBusy('');
                                    }
                                  }}
                                />
                                Confirm I completed this action
                              </label>
                              <input
                                className="ds-input"
                                style={{ fontSize: '0.78rem', padding: '0.35rem 0.65rem', maxWidth: 280 }}
                                placeholder="Optional note of what you did"
                                value={noteDraft[act.id] ?? act.evidence_note ?? ''}
                                onChange={(e) => setNoteDraft((prev) => ({ ...prev, [act.id]: e.target.value }))}
                              />
                            </div>
                          )}
                        </div>

                        {act.actor_type === 'agent' && act.bucket === 'failed' && isActiveTask && (
                          <button
                            type="button"
                            className="ds-btn ds-btn-primary ds-btn-sm"
                            disabled={actionBusy === act.id}
                            onClick={() => handleRetryStep(act.id)}
                          >
                            <RotateCcw size={13} className={actionBusy === act.id ? 'ds-spin' : ''} />
                            {actionBusy === act.id ? 'Retrying…' : 'Retry Action'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Deliverables */}
          <div className="ds-card">
            <h3 className="ds-card-title">Generated Deliverables ({report.deliverables.length})</h3>
            {report.deliverables.length === 0 ? (
              <div className="ds-muted">No files have been generated for this task yet.</div>
            ) : (
              <div style={{ display: 'grid', gap: 9 }}>
                {report.deliverables.map((d) => (
                  <div key={d.artifact_id} className="ds-deliverable-card" style={{ margin: 0 }}>
                    <div className="ds-spacer-between">
                      <div style={{ minWidth: 0 }}>
                        <div className="ds-deliverable-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <FileText size={15} color="#FF733E" /> {d.title}
                        </div>
                        <div className="ds-deliverable-desc">
                          {friendlyFileType(d.filename)} · {d.filename} · {formatBytes(d.size_bytes)} ·{' '}
                          <span style={{ color: d.accessible ? '#2DD48A' : '#FCA5A5', fontWeight: 600 }}>
                            {d.accessible ? 'File accessible' : 'File missing'}
                          </span>
                        </div>
                      </div>
                      <div className="ds-row">
                        <button
                          type="button"
                          className="ds-btn ds-btn-primary ds-btn-sm"
                          disabled={!d.accessible}
                          onClick={() => api.downloadArtifact(d.artifact_id, d.filename, 'md')}
                        >
                          <Download size={13} /> Download .md
                        </button>
                        {d.companion_ics_filename && (
                          <button
                            type="button"
                            className="ds-btn ds-btn-success ds-btn-sm"
                            disabled={!d.accessible}
                            onClick={() => api.downloadArtifact(d.artifact_id, d.companion_ics_filename!, 'ics')}
                          >
                            <Calendar size={13} /> Download .ics
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Evidence Collected */}
          <div className="ds-card">
            <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
              <h3 className="ds-card-title" style={{ margin: 0 }}>
                Evidence Collected ({report.evidence.length})
              </h3>
              <div className="ds-segmented" role="tablist" aria-label="Filter evidence">
                {(
                  [
                    ['all', 'All'],
                    ['system_verified', 'System'],
                    ['user_confirmed', 'User'],
                    ['failed', 'Failed'],
                  ] as Array<[EvidenceFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={evidenceFilter === key}
                    className={`ds-seg-btn ${evidenceFilter === key ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                    onClick={() => setEvidenceFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredEvidence.length === 0 ? (
              <div className="ds-muted">
                {report.evidence.length === 0
                  ? 'No evidence has been recorded yet. Execute approved actions or confirm a user item to record real evidence.'
                  : 'No evidence items match this filter.'}
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {filteredEvidence.map((ev) => (
                  <div key={ev.id} className="ds-poc-evidence-row">
                    <div className="ds-spacer-between" style={{ marginBottom: 4 }}>
                      <div className="ds-row" style={{ gap: 6 }}>
                        <span
                          className={`ds-status-label ${
                            ev.status === 'verified'
                              ? 'ds-status-verified'
                              : ev.status === 'failed'
                                ? 'ds-status-fail'
                                : ''
                          }`}
                          style={{ fontSize: '0.77rem' }}
                        >
                          {friendlyEvidenceType(ev.type)}
                        </span>
                        <span className="ds-meta-line">
                          · {ev.source === 'system_verified' ? 'System-verified' : 'User-confirmed'}
                        </span>
                      </div>
                      <span className="ds-meta-line" style={{ fontSize: '0.72rem' }}>
                        {new Date(ev.created_at).toLocaleString()}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.84rem', color: '#CAD6D0', lineHeight: 1.45 }}>{ev.description}</div>
                    <div className="ds-meta-line" style={{ marginTop: 3 }}>
                      Linked action: <strong style={{ color: '#A8BBB2' }}>{ev.action_title}</strong>
                    </div>
                    {ev.details && ev.details.length > 0 && (
                      <ul className="ds-verdict-list" style={{ color: '#A8BBB2', marginTop: 5 }}>
                        {ev.details.slice(0, 6).map((d, idx) => (
                          <li key={idx}>{d}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Execution History */}
          {report.history.length > 0 && (
            <div className="ds-card">
              <h3 className="ds-card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <HistoryIcon size={15} color="#FF733E" /> Execution &amp; Verification History
              </h3>
              <div style={{ display: 'grid', gap: 6 }}>
                {report.history.map((evt) => (
                  <div key={evt.id} className="ds-check-row" style={{ justifyContent: 'space-between' }}>
                    <span style={{ color: '#A8BBB2' }}>{evt.summary}</span>
                    <span className="ds-meta-line" style={{ whiteSpace: 'nowrap', fontSize: '0.72rem' }}>
                      {new Date(evt.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Final Completion Report Actions */}
          <div className="ds-card" style={{ borderColor: canFinalizeVerified ? 'rgba(52,211,153,0.4)' : 'rgba(237, 243, 240, 0.13)' }}>
            <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="ds-card-title" style={{ marginBottom: 2 }}>
                  Final Completion Report
                </h3>
                <div className="ds-muted">
                  {report.is_finalized
                    ? `Finalized on ${new Date(report.finalized_at || report.generated_at).toLocaleString()} as ${badge.label}.`
                    : 'Incomplete or partially verified tasks can be saved honestly without marking them Verified.'}
                </div>
              </div>
              <span className="ds-badge" style={{ color: badge.color, background: badge.bg }}>
                {badge.label}
              </span>
            </div>

            <div className="ds-row">
              <button
                type="button"
                className="ds-btn ds-btn-primary"
                disabled={actionBusy === 'finalize' || !canFinalizeVerified}
                title={
                  canFinalizeVerified
                    ? 'Finalize this task as Verified Completed'
                    : 'All actions must pass verification and user actions must be confirmed first'
                }
                onClick={() => handleFinalize('verified_completed')}
              >
                <ShieldCheck size={15} /> Finalize as Verified
              </button>

              {!canFinalizeVerified && report.completion_phase === 'EXECUTED' && (
                <button
                  type="button"
                  className="ds-btn ds-btn-secondary"
                  disabled={actionBusy === 'finalize'}
                  onClick={() =>
                    handleFinalize(report.final_status === 'failed' ? 'failed' : 'partially_completed')
                  }
                >
                  Save as {report.final_status === 'failed' ? 'Failed' : 'Partially Completed'}
                </button>
              )}

              <button
                type="button"
                className="ds-btn ds-btn-secondary"
                onClick={() => api.downloadCompletionReport(report.task_id)}
              >
                <Download size={14} /> Download Report (.md)
              </button>

              <button type="button" className="ds-btn ds-btn-secondary" onClick={handleCopySummary}>
                {copied ? <Check size={14} color="#2DD48A" /> : <Copy size={14} />}
                {copied ? 'Summary Copied' : 'Copy Summary'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
