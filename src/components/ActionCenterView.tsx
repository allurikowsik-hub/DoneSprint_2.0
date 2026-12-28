import { useState } from 'react';
import {
  Sparkles,
  Check,
  X,
  Play,
  Download,
  Calendar,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Gauge,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { ActionCenterSubtab, AgentPlanStep, WorkspaceSnapshot } from '../shared/models.ts';
import { friendlyArgumentLabel, friendlyFileType, friendlyStatus, friendlyToolTitle } from '../shared/presenters.ts';
import { api } from '../api.ts';

interface ActionCenterViewProps {
  snapshot: WorkspaceSnapshot;
  subtab: ActionCenterSubtab;
  busy: boolean;
  onChangeSubtab: (tab: ActionCenterSubtab) => void;
  onGeneratePlan: () => Promise<void>;
  onUpdateStepArgs: (stepId: string, args: Record<string, unknown>) => Promise<void>;
  onApprove: (payload: { step_id?: string; decision: 'approve' | 'reject' | 'approve_all' | 'reject_all' }) => Promise<void>;
  onExecutePlan: () => Promise<void>;
  onUpdateChecklist: (itemId: string, status: 'pending' | 'in_progress' | 'completed' | 'blocked', evidence: string) => Promise<void>;
  onRunPrismCheck: () => Promise<void>;
  onRetryStep: (stepId: string) => Promise<void>;
  onOpenCompletionReport: () => void;
  onGoToSprint: () => void;
}

export function ActionCenterView({
  snapshot,
  subtab,
  busy,
  onChangeSubtab,
  onGeneratePlan,
  onUpdateStepArgs,
  onApprove,
  onExecutePlan,
  onUpdateChecklist,
  onRunPrismCheck,
  onRetryStep,
  onOpenCompletionReport,
  onGoToSprint,
}: ActionCenterViewProps) {
  const { active_task: task, active_plan: plan } = snapshot;
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [draftArgs, setDraftArgs] = useState<Record<string, string>>({});
  const [previewOpen, setPreviewOpen] = useState<Record<string, boolean>>({});
  const [checksOpen, setChecksOpen] = useState<Record<string, boolean>>({});
  const [evidenceDraft, setEvidenceDraft] = useState<Record<string, string>>({});

  if (!task || !task.analysis_confirmed) {
    return (
      <div className="ds-card">
        <div className="ds-card-title">Stage Locked</div>
        <div className="ds-card-body">Complete and confirm Stage 2: Task Analysis to unlock the AI Action Center.</div>
      </div>
    );
  }

  const startEditStep = (step: AgentPlanStep) => {
    const asStrings: Record<string, string> = {};
    for (const [k, v] of Object.entries(step.arguments)) {
      asStrings[k] = Array.isArray(v) ? v.join(', ') : String(v);
    }
    setDraftArgs(asStrings);
    setEditingStepId(step.step_id);
  };

  const statusInfo = friendlyStatus(task.contract_status);
  const approvalUnlocked = Boolean(task.plan_exists && plan);
  const executionUnlocked = Boolean(task.approvals_complete && plan);

  return (
    <div>
      <div className="ds-spacer-between ds-page-header">
        <div>
          <h2 className="ds-page-title">AI Action Center</h2>
          <p className="ds-page-desc">
            Stages 3–5: Build an execution plan, explicitly approve every step, then run and verify deliverables.
          </p>
        </div>
        <span
          className="ds-badge"
          style={{ color: statusInfo.color, background: statusInfo.bg, borderColor: `${statusInfo.color}55` }}
        >
          {statusInfo.label}
        </span>
      </div>

      {task.stale_notice && <div className="ds-alert ds-alert-warning">{task.stale_notice}</div>}

      <div className="ds-tabs">
        <button className={`ds-tab${subtab === 'plan' ? ' active' : ''}`} onClick={() => onChangeSubtab('plan')}>
          3. Plan
        </button>
        <button
          className={`ds-tab${subtab === 'approval' ? ' active' : ''}`}
          disabled={!approvalUnlocked}
          onClick={() => onChangeSubtab('approval')}
        >
          4. Approval
        </button>
        <button
          className={`ds-tab${subtab === 'execution' ? ' active' : ''}`}
          disabled={!executionUnlocked}
          onClick={() => onChangeSubtab('execution')}
        >
          5. Execution &amp; Verification
        </button>
      </div>

      {subtab === 'plan' && (
        <div>
          <div className="ds-card">
            <h3 className="ds-card-title">Goal &amp; Plan Builder</h3>
            <p className="ds-card-body" style={{ marginTop: 0 }}>
              <strong>Active Task:</strong> {task.task_text}
            </p>
            <p className="ds-muted" style={{ marginBottom: 14 }}>
              DoneSprint designs a minimal 1–3 step plan using safe deliverable tools. Nothing runs or saves until you
              approve it in Stage 4.
            </p>
            <div className="ds-row">
              <button className="ds-btn ds-btn-primary" onClick={onGeneratePlan} disabled={busy}>
                <Sparkles size={15} /> {plan ? 'Regenerate Execution Plan' : 'Generate Execution Plan'}
              </button>
              {plan && (
                <button className="ds-btn ds-btn-secondary" onClick={() => onChangeSubtab('approval')}>
                  Review in Stage 4: Approval <ArrowRight size={14} />
                </button>
              )}
            </div>
          </div>

          {plan && (
            <div className="ds-card">
              <h3 className="ds-card-title">Current Plan Overview</h3>
              <p className="ds-card-body" style={{ marginTop: 0 }}>
                {plan.summary}
              </p>
              <div style={{ display: 'grid', gap: 10 }}>
                {plan.steps.map((step, idx) => {
                  const st = friendlyStatus(step.status);
                  return (
                    <div
                      key={step.step_id}
                      style={{
                        background: 'rgba(20, 27, 24, 0.84)',
                        border: '1px solid rgba(237, 243, 240, 0.12)',
                        borderRadius: 12,
                        padding: '12px 14px',
                      }}
                    >
                      <div className="ds-spacer-between">
                        <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                          Step {idx + 1}: {step.title}
                        </div>
                        <span className="ds-badge" style={{ color: st.color, background: st.bg }}>
                          {st.label}
                        </span>
                      </div>
                      <div className="ds-muted" style={{ marginTop: 4 }}>
                        {friendlyToolTitle(step.tool_name)} · {step.rationale}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {subtab === 'approval' && plan && (
        <div>
          <div className="ds-card">
            <div className="ds-spacer-between">
              <div>
                <h3 className="ds-card-title" style={{ marginBottom: 2 }}>
                  Review &amp; Approve Step Inputs
                </h3>
                <div className="ds-muted">Editing any step input revokes its prior approval so you stay in control.</div>
              </div>
              <div className="ds-row">
                <button
                  className="ds-btn ds-btn-success ds-btn-sm"
                  disabled={busy}
                  onClick={() => onApprove({ decision: 'approve_all' })}
                >
                  <Check size={14} /> Approve All
                </button>
                <button
                  className="ds-btn ds-btn-danger ds-btn-sm"
                  disabled={busy}
                  onClick={() => onApprove({ decision: 'reject_all' })}
                >
                  <X size={14} /> Reject All
                </button>
              </div>
            </div>
          </div>

          {plan.steps.map((step, idx) => {
            const st = friendlyStatus(step.status);
            const isEditing = editingStepId === step.step_id;
            return (
              <div key={step.step_id} className="ds-card">
                <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>
                      Step {idx + 1}: {step.title}
                    </div>
                    <div className="ds-muted">{friendlyToolTitle(step.tool_name)}</div>
                  </div>
                  <span className="ds-badge" style={{ color: st.color, background: st.bg }}>
                    {st.label}
                  </span>
                </div>

                <p className="ds-card-body" style={{ marginTop: 0 }}>
                  {step.rationale}
                </p>

                {!isEditing ? (
                  <div
                    style={{
                      background: 'rgba(243, 234, 219, 0.86)',
                      borderRadius: 10,
                      padding: '10px 12px',
                      marginBottom: 12,
                      fontSize: '0.83rem',
                    }}
                  >
                    {Object.entries(step.arguments).map(([k, v]) => (
                      <div key={k} style={{ marginBottom: 4 }}>
                        <strong style={{ color: '#8FA69B' }}>{friendlyArgumentLabel(k)}:</strong>{' '}
                        <span style={{ color: '#CAD6D0' }}>{String(v)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ display: 'grid', gap: 10, marginBottom: 12 }}>
                    {Object.entries(draftArgs).map(([k, v]) => (
                      <div key={k}>
                        <label className="ds-label">{friendlyArgumentLabel(k)}</label>
                        <input
                          className="ds-input"
                          value={v}
                          onChange={(e) => setDraftArgs((prev) => ({ ...prev, [k]: e.target.value }))}
                        />
                      </div>
                    ))}
                    <div className="ds-row">
                      <button
                        className="ds-btn ds-btn-primary ds-btn-sm"
                        disabled={busy}
                        onClick={async () => {
                          const typedArgs: Record<string, unknown> = {};
                          for (const [k, origVal] of Object.entries(step.arguments)) {
                            if (typeof origVal === 'number') {
                              typedArgs[k] = Number(draftArgs[k]) || origVal;
                            } else if (typeof origVal === 'boolean') {
                              typedArgs[k] = draftArgs[k] === 'true';
                            } else {
                              typedArgs[k] = draftArgs[k];
                            }
                          }
                          await onUpdateStepArgs(step.step_id, typedArgs);
                          setEditingStepId(null);
                        }}
                      >
                        Save Inputs (Requires Re-Approval)
                      </button>
                      <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => setEditingStepId(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {step.status !== 'verified' && !isEditing && (
                  <div className="ds-row">
                    <button
                      className="ds-btn ds-btn-success ds-btn-sm"
                      disabled={busy}
                      onClick={() => onApprove({ step_id: step.step_id, decision: 'approve' })}
                    >
                      <Check size={14} /> Approve Step
                    </button>
                    <button
                      className="ds-btn ds-btn-danger ds-btn-sm"
                      disabled={busy}
                      onClick={() => onApprove({ step_id: step.step_id, decision: 'reject' })}
                    >
                      <X size={14} /> Reject
                    </button>
                    <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => startEditStep(step)}>
                      Edit Inputs
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          {task.approvals_complete && (
            <div className="ds-card">
              <div className="ds-spacer-between">
                <div style={{ color: '#2DD48A', fontWeight: 600 }}>
                  All approval decisions recorded — Stage 5 is unlocked.
                </div>
                <button className="ds-btn ds-btn-primary" onClick={() => onChangeSubtab('execution')}>
                  Continue to Execution &amp; Verification <ArrowRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {subtab === 'execution' && plan && (
        <div>
          <div className="ds-card">
            <div className="ds-spacer-between">
              <div>
                <h3 className="ds-card-title" style={{ marginBottom: 2 }}>
                  Execute Approved Steps &amp; Verify Outputs
                </h3>
                <div className="ds-muted">
                  Every generated file runs structural integrity checks (headings, balanced code blocks, no placeholders,
                  valid calendar events).
                </div>
              </div>
              <button
                className="ds-btn ds-btn-primary"
                disabled={busy || !plan.steps.some((s) => s.status === 'approved')}
                onClick={onExecutePlan}
              >
                <Play size={14} /> {busy ? 'Running & Verifying…' : 'Execute & Verify'}
              </button>
            </div>
          </div>

          {plan.steps.map((step, idx) => {
            const st = friendlyStatus(step.status);
            const isOpen = Boolean(previewOpen[step.step_id]);
            return (
              <div key={step.step_id} className="ds-card">
                <div className="ds-spacer-between">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>
                      Step {idx + 1}: {step.title}
                    </div>
                    <div className="ds-muted">{friendlyToolTitle(step.tool_name)}</div>
                  </div>
                  <span className="ds-badge" style={{ color: st.color, background: st.bg }}>
                    {st.label}
                  </span>
                </div>

                {step.error && (
                  <div className="ds-alert ds-alert-warning" style={{ marginTop: 10, marginBottom: 0 }}>
                    <div className="ds-spacer-between">
                      <span>{step.error}</span>
                      {step.status === 'failed' && (
                        <button
                          type="button"
                          className="ds-btn ds-btn-primary ds-btn-sm"
                          disabled={busy}
                          onClick={() => onRetryStep(step.step_id)}
                        >
                          <RotateCcw size={13} /> Retry Action
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {step.verification && (() => {
                  const checks = step.verification.checks || [];
                  const passedCount = checks.filter((c) => c.passed).length;
                  const failedCount = checks.length - passedCount;
                  const isChecksExpanded = Boolean(checksOpen[step.step_id]);
                  return (
                    <div style={{ marginTop: 12 }}>
                      <div
                        style={{
                          fontSize: '0.84rem',
                          fontWeight: 600,
                          color: step.verification.verified ? '#2DD48A' : '#FCD34D',
                          marginBottom: checks.length > 0 ? 8 : 0,
                        }}
                      >
                        {step.verification.verified ? (
                          <CheckCircle2 size={15} style={{ verticalAlign: -3, marginRight: 5 }} />
                        ) : (
                          <AlertTriangle size={15} style={{ verticalAlign: -3, marginRight: 5 }} />
                        )}
                        {step.verification.summary}
                      </div>

                      {checks.length > 0 && (
                        <>
                          <button
                            type="button"
                            className="ds-btn ds-btn-secondary ds-btn-sm"
                            aria-expanded={isChecksExpanded}
                            onClick={() =>
                              setChecksOpen((prev) => ({
                                ...prev,
                                [step.step_id]: !prev[step.step_id],
                              }))
                            }
                            style={{
                              width: '100%',
                              justifyContent: 'space-between',
                              minHeight: 38,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <span
                                style={{
                                  color: failedCount > 0 ? '#FCA5A5' : '#2DD48A',
                                  fontWeight: 700,
                                }}
                              >
                                {passedCount}/{checks.length} Checks Passed
                              </span>
                              {failedCount > 0 && (
                                <span style={{ color: '#FCD34D', fontSize: '0.72rem' }}>
                                  ({failedCount} failed)
                                </span>
                              )}
                            </span>
                            {isChecksExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                          </button>

                          {isChecksExpanded && (
                            <div style={{ marginTop: 6 }}>
                              {checks.map((chk) => (
                                <div key={chk.name} className="ds-check-row">
                                  <span style={{ color: chk.passed ? '#2DD48A' : '#FCA5A5', fontWeight: 700 }}>
                                    {chk.passed ? 'PASS' : 'FAIL'}
                                  </span>
                                  <span style={{ color: '#A8BBB2' }}>{chk.detail}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })()}

                {step.artifact_id && step.filename && (
                  <div className="ds-deliverable-card">
                    <div className="ds-spacer-between">
                      <div>
                        <div className="ds-deliverable-title">{friendlyToolTitle(step.tool_name)}</div>
                        <div className="ds-deliverable-desc">
                          {friendlyFileType(step.filename)} · {step.filename}
                        </div>
                      </div>
                      <div className="ds-row">
                        <button
                          className="ds-btn ds-btn-secondary ds-btn-sm"
                          onClick={() =>
                            setPreviewOpen((prev) => ({ ...prev, [step.step_id]: !prev[step.step_id] }))
                          }
                        >
                          {isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          {isOpen ? 'Hide Preview' : 'Preview'}
                        </button>
                        <button
                          className="ds-btn ds-btn-primary ds-btn-sm"
                          onClick={() => api.downloadArtifact(step.artifact_id!, step.filename!, 'md')}
                        >
                          <Download size={13} /> Download .md
                        </button>
                        {step.companion_ics_filename && (
                          <button
                            className="ds-btn ds-btn-success ds-btn-sm"
                            onClick={() =>
                              api.downloadArtifact(step.artifact_id!, step.companion_ics_filename!, 'ics')
                            }
                          >
                            <Calendar size={13} /> Download .ics
                          </button>
                        )}
                      </div>
                    </div>
                    {isOpen && step.content_markdown && (
                      <div className="ds-markdown-preview">{step.content_markdown}</div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {task.checklist_items.length > 0 && (
            <div className="ds-card">
              <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
                <div>
                  <h3 className="ds-card-title" style={{ marginBottom: 2 }}>
                    Execution &amp; User Accountability Checklist
                  </h3>
                  <div className="ds-muted">
                    Task status stays &ldquo;Your attention is needed&rdquo; until you confirm your own action items.
                  </div>
                </div>
                <span className="ds-badge" style={{ color: statusInfo.color, background: statusInfo.bg }}>
                  {statusInfo.label}
                </span>
              </div>

              <div style={{ display: 'grid', gap: 10 }}>
                {task.checklist_items.map((item) => {
                  const done = item.status === 'completed';
                  return (
                    <div
                      key={item.item_id}
                      style={{
                        background: 'rgba(20, 27, 24, 0.84)',
                        border: `1px solid ${done ? 'rgba(52,211,153,0.35)' : 'rgba(237, 243, 240, 0.12)'}`,
                        borderRadius: 12,
                        padding: '10px 14px',
                      }}
                    >
                      <div className="ds-spacer-between">
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            cursor: item.actor_type === 'user' ? 'pointer' : 'default',
                            color: done ? '#2DD48A' : '#CAD6D0',
                            fontSize: '0.88rem',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={done}
                            disabled={item.actor_type === 'agent' || busy}
                            onChange={(e) =>
                              onUpdateChecklist(
                                item.item_id,
                                e.target.checked ? 'completed' : 'pending',
                                evidenceDraft[item.item_id] ?? item.evidence
                              )
                            }
                          />
                          <span style={{ textDecoration: done ? 'line-through' : 'none' }}>{item.title}</span>
                        </label>
                        <span className="ds-badge">
                          {item.actor_type === 'agent' ? 'Agent Verified' : 'User Action'}
                        </span>
                      </div>
                      {item.actor_type === 'user' && (
                        <input
                          className="ds-input"
                          style={{ marginTop: 8, fontSize: '0.8rem', padding: '0.4rem 0.65rem' }}
                          placeholder="Optional evidence note (e.g., practiced Q1–Q3 aloud for 10 min)"
                          value={evidenceDraft[item.item_id] ?? item.evidence}
                          onChange={(e) =>
                            setEvidenceDraft((prev) => ({ ...prev, [item.item_id]: e.target.value }))
                          }
                          onBlur={() => {
                            if (evidenceDraft[item.item_id] !== undefined) {
                              void onUpdateChecklist(item.item_id, item.status, evidenceDraft[item.item_id]);
                            }
                          }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {task.execution_completed && (
            <div className="ds-card">
              <div className="ds-spacer-between">
                <div>
                  <h3 className="ds-card-title" style={{ marginBottom: 2, display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Gauge size={15} color="#FF733E" /> Advisory Readiness Check (Prism)
                  </h3>
                  <div className="ds-muted">
                    Calibrated decision estimate checking whether verified deliverables and user actions cover your goal.
                  </div>
                </div>
                <button
                  type="button"
                  className="ds-btn ds-btn-secondary ds-btn-sm"
                  disabled={busy}
                  onClick={onRunPrismCheck}
                >
                  <Gauge size={13} /> {task.prism_check ? 'Re-run Check' : 'Run Readiness Check'}
                </button>
              </div>
              {task.prism_check && (
                <div className="ds-verdict" style={{ marginTop: 12 }}>
                  <div className="ds-spacer-between">
                    <span
                      className={`ds-status-label ${
                        task.prism_check.readiness_label === 'Ready to finish'
                          ? 'ds-status-verified'
                          : task.prism_check.readiness_label === 'Needs user action'
                            ? 'ds-status-partial'
                            : 'ds-status-fail'
                      }`}
                    >
                      {task.prism_check.readiness_label} · {task.prism_check.readiness_score}%
                    </span>
                    <span className="ds-meta-line">
                      {task.prism_check.model_used} · {new Date(task.prism_check.checked_at).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="ds-progress-track" style={{ marginTop: 8 }}>
                    <div className="ds-progress-fill" style={{ width: `${task.prism_check.readiness_score}%` }} />
                  </div>
                  <div className="ds-verdict-copy" style={{ marginTop: 6 }}>
                    {task.prism_check.summary}
                  </div>
                  <div className="ds-meta-line" style={{ marginTop: 4, color: '#CAD6D0' }}>
                    Recommended next move: <strong>{task.prism_check.recommended_action}</strong>
                  </div>
                </div>
              )}
            </div>
          )}

          {task.execution_completed && (
            <div className="ds-card">
              <div className="ds-spacer-between">
                <div style={{ color: '#FF733E', fontWeight: 600 }}>
                  Stage 6: Focus Sprint is unlocked. Ready to start your 15-minute execution block?
                </div>
                <div className="ds-row">
                  <button type="button" className="ds-btn ds-btn-secondary" onClick={onOpenCompletionReport}>
                    <ShieldCheck size={15} /> Completion Report
                  </button>
                  <button className="ds-btn ds-btn-primary" onClick={onGoToSprint}>
                    Launch Focus Sprint <ArrowRight size={15} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
