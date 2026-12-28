import { useEffect, useState } from 'react';
import { CheckCircle2, ArrowRight, Edit3, Save, History } from 'lucide-react';
import { ALLOWED_BLOCKERS, BLOCKER_PLAYBOOK, type BlockerType, type WorkspaceSnapshot } from '../shared/models.ts';
import { friendlyToolTitle } from '../shared/presenters.ts';
import { SpeechTranslateBar } from './SpeechTranslateBar.tsx';

interface TaskAnalysisViewProps {
  snapshot: WorkspaceSnapshot;
  busy: boolean;
  onEditAnalysis: (payload: {
    task_summary?: string;
    detected_blocker?: string;
    recommended_intervention?: string;
    first_action?: string;
    success_criteria?: string;
  }) => Promise<void>;
  onConfirmAnalysis: () => Promise<void>;
  onGoToActionCenter: () => void;
}

export function TaskAnalysisView({
  snapshot,
  busy,
  onEditAnalysis,
  onConfirmAnalysis,
  onGoToActionCenter,
}: TaskAnalysisViewProps) {
  const task = snapshot.active_task;
  const analysis = task?.analysis_summary;

  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState(analysis?.task_summary || '');
  const [blocker, setBlocker] = useState<BlockerType>(analysis?.detected_blocker || 'Unknown or other');
  const [intervention, setIntervention] = useState(analysis?.recommended_intervention || '');
  const [firstAction, setFirstAction] = useState(analysis?.first_action || '');
  const [successCriteria, setSuccessCriteria] = useState(analysis?.success_criteria || '');

  useEffect(() => {
    if (analysis) {
      setSummary(analysis.task_summary);
      setBlocker(analysis.detected_blocker);
      setIntervention(analysis.recommended_intervention);
      setFirstAction(analysis.first_action);
      setSuccessCriteria(analysis.success_criteria);
    }
  }, [analysis]);

  if (!task || !analysis) {
    return (
      <div className="ds-card">
        <div className="ds-card-title">No task submitted yet</div>
        <div className="ds-card-body">Submit a task on Stage 1: Task Intake to run analysis.</div>
      </div>
    );
  }

  const blockerMeta = BLOCKER_PLAYBOOK[analysis.detected_blocker] || BLOCKER_PLAYBOOK['Unknown or other'];

  return (
    <div>
      <div className="ds-page-header">
        <h2 className="ds-page-title">2. Task Analysis &amp; Blocker Diagnosis</h2>
        <p className="ds-page-desc">
          Review what DoneSprint understood, adjust anything inaccurate, then confirm to unlock the AI Action Center.
        </p>
      </div>

      {task.stale_notice && <div className="ds-alert ds-alert-warning">{task.stale_notice}</div>}

      <div className="ds-grid-4">
        <div className="ds-kpi-card">
          <div className="ds-kpi-label">Detected Blocker</div>
          <div className="ds-kpi-value" style={{ fontSize: '1.1rem', color: blockerMeta.color }}>
            {analysis.detected_blocker}
          </div>
          <div className="ds-kpi-foot">{blockerMeta.shortTactic}</div>
        </div>
        <div className="ds-kpi-card">
          <div className="ds-kpi-label">Confidence</div>
          <div className="ds-kpi-value">{Math.round(analysis.confidence_level * 100)}%</div>
          <div className="ds-kpi-foot">Label: {analysis.confidence_label}</div>
        </div>
        <div className="ds-kpi-card">
          <div className="ds-kpi-label">Complexity</div>
          <div className="ds-kpi-value" style={{ textTransform: 'capitalize' }}>{analysis.complexity}</div>
          <div className="ds-kpi-foot">{analysis.estimated_time}</div>
        </div>
        <div className="ds-kpi-card">
          <div className="ds-kpi-label">Suggested Deliverable</div>
          <div className="ds-kpi-value" style={{ fontSize: '0.98rem' }}>
            {friendlyToolTitle(analysis.suggested_action_tool)}
          </div>
          <div className="ds-kpi-foot">Requires your approval in Stage 4</div>
        </div>
      </div>

      <div className="ds-first-action">
        <div className="ds-first-action-label">First 3-Minute Micro-Action</div>
        <div className="ds-first-action-text">{analysis.first_action}</div>
      </div>

      {!editing ? (
        <div className="ds-grid-2">
          <div className="ds-card">
            <h3 className="ds-card-title">Task Summary &amp; Diagnosis</h3>
            <p className="ds-card-body" style={{ marginTop: 0 }}>
              <strong>Summary:</strong> {analysis.task_summary}
            </p>
            <p className="ds-card-body">
              <strong>Why this blocker fits:</strong> {analysis.blocker_explanation}
            </p>
            <p className="ds-card-body">
              <strong>Recommended intervention:</strong> {analysis.recommended_intervention}
            </p>
            <p className="ds-card-body" style={{ marginBottom: 8 }}>
              <strong>Definition of done:</strong> {analysis.success_criteria}
            </p>
            <SpeechTranslateBar
              text={`Blocker: ${analysis.detected_blocker}. ${analysis.blocker_explanation} Recommended step: ${analysis.first_action}`}
            />
          </div>

          <div className="ds-card">
            <h3 className="ds-card-title">Ordered Action Steps</h3>
            <ol style={{ margin: 0, paddingLeft: 20, color: '#A8BBB2', fontSize: '0.88rem', lineHeight: 1.65 }}>
              {analysis.action_steps.map((step, i) => (
                <li key={i} style={{ marginBottom: 6 }}>
                  {step}
                </li>
              ))}
            </ol>

            {analysis.missing_information.length > 0 && (
              <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(237, 243, 240, 0.12)' }}>
                <div className="ds-label">Optional details that sharpen execution</div>
                <ul style={{ margin: 0, paddingLeft: 18, color: '#8FA69B', fontSize: '0.82rem', lineHeight: 1.55 }}>
                  {analysis.missing_information.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="ds-card">
          <h3 className="ds-card-title">Edit Task Analysis</h3>
          <div className="ds-muted" style={{ marginBottom: 12 }}>
            Saving edits clears any previous execution plan so steps always match your confirmed analysis.
          </div>
          <div style={{ display: 'grid', gap: 12 }}>
            <div>
              <label className="ds-label">Task Summary</label>
              <input className="ds-input" value={summary} onChange={(e) => setSummary(e.target.value)} />
            </div>
            <div>
              <label className="ds-label">Detected Blocker</label>
              <select
                className="ds-select"
                value={blocker}
                onChange={(e) => setBlocker(e.target.value as BlockerType)}
              >
                {ALLOWED_BLOCKERS.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="ds-label">Recommended Intervention</label>
              <textarea
                className="ds-textarea"
                value={intervention}
                onChange={(e) => setIntervention(e.target.value)}
              />
            </div>
            <div>
              <label className="ds-label">First Micro-Action</label>
              <input className="ds-input" value={firstAction} onChange={(e) => setFirstAction(e.target.value)} />
            </div>
            <div>
              <label className="ds-label">Definition of Done</label>
              <input
                className="ds-input"
                value={successCriteria}
                onChange={(e) => setSuccessCriteria(e.target.value)}
              />
            </div>
            <div className="ds-row">
              <button
                className="ds-btn ds-btn-primary"
                disabled={busy}
                onClick={async () => {
                  await onEditAnalysis({
                    task_summary: summary,
                    detected_blocker: blocker,
                    recommended_intervention: intervention,
                    first_action: firstAction,
                    success_criteria: successCriteria,
                  });
                  setEditing(false);
                }}
              >
                <Save size={14} /> Save Changes
              </button>
              <button className="ds-btn ds-btn-secondary" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {task.similar_memories && task.similar_memories.length > 0 && (
        <div className="ds-card">
          <div className="ds-spacer-between" style={{ marginBottom: 8 }}>
            <h3 className="ds-card-title" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 7 }}>
              <History size={15} color="#FF733E" /> Similar Past Task Memory
            </h3>
            <span className="ds-meta-line">
              {task.similar_memories[0].mode === 'embeddinggemma-2' ? 'embeddinggemma-2 semantic match' : 'Local keyword match'}
            </span>
          </div>
          <div>
            {task.similar_memories.map((mem) => (
              <div key={mem.task_id} className="ds-attempt-row">
                <div className="ds-spacer-between" style={{ marginBottom: 2 }}>
                  <span style={{ fontWeight: 600, color: '#CAD6D0' }}>{mem.task_text}</span>
                  <span className="ds-mono ds-meta-line">{Math.round(mem.similarity * 100)}% match</span>
                </div>
                <div className="ds-meta-line">
                  Blocker: {mem.detected_blocker} · Outcome: {mem.outcome}
                </div>
                <div style={{ color: '#A8BBB2', marginTop: 3, lineHeight: 1.45 }}>
                  Lesson: {mem.lesson}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="ds-card">
        <div className="ds-spacer-between">
          <div>
            {task.analysis_confirmed ? (
              <div style={{ color: '#2DD48A', fontWeight: 600, fontSize: '0.92rem' }}>
                <CheckCircle2 size={16} style={{ verticalAlign: -3, marginRight: 6 }} />
                Task Analysis confirmed — Stage 3: AI Action Center is unlocked.
              </div>
            ) : (
              <div style={{ color: '#CAD6D0', fontWeight: 600, fontSize: '0.92rem' }}>
                Confirm this analysis to unlock Stage 3: AI Action Center.
              </div>
            )}
          </div>
          <div className="ds-row">
            {!editing && (
              <button className="ds-btn ds-btn-secondary" onClick={() => setEditing(true)} disabled={busy}>
                <Edit3 size={14} /> Edit Analysis
              </button>
            )}
            {task.analysis_confirmed ? (
              <button className="ds-btn ds-btn-primary" onClick={onGoToActionCenter}>
                Continue to AI Action Center <ArrowRight size={15} />
              </button>
            ) : (
              <button className="ds-btn ds-btn-primary" onClick={onConfirmAnalysis} disabled={busy}>
                <CheckCircle2 size={15} /> Confirm Task Analysis
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
