import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { InsightsSummary } from '../shared/models.ts';
import { api } from '../api.ts';

export function InsightsView() {
  const [insights, setInsights] = useState<InsightsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getInsights();
      setInsights(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load insights.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div>
      <div className="ds-spacer-between ds-page-header">
        <div>
          <h2 className="ds-page-title">Productivity Insights</h2>
          <p className="ds-page-desc">Analytics grounded directly in your recorded tasks, deliverables, and sprints.</p>
        </div>
        <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={load} disabled={loading}>
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {error && <div className="ds-alert ds-alert-error">{error}</div>}
      {loading && !insights && <div className="ds-card ds-muted">Computing execution analytics…</div>}

      {insights && (
        <>
          <div className="ds-grid-4">
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">Tasks Completed</div>
              <div className="ds-kpi-value">
                {insights.completed_tasks}/{insights.total_tasks}
              </div>
              <div className="ds-kpi-foot">Archived workflows</div>
            </div>
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">Focus Minutes</div>
              <div className="ds-kpi-value">{insights.total_actual_minutes}</div>
              <div className="ds-kpi-foot">vs {insights.total_planned_minutes} planned min</div>
            </div>
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">Step Completion</div>
              <div className="ds-kpi-value ds-tabular">{insights.avg_step_completion_pct}%</div>
              <div className="ds-kpi-foot ds-tabular">
                {insights.total_steps_verified || 0} verified · {insights.total_steps_self_checked || 0} self-checked
              </div>
            </div>
            <div className="ds-kpi-card">
              <div className="ds-kpi-label">Verified Files</div>
              <div className="ds-kpi-value ds-tabular">
                {insights.verified_deliverables}/{insights.total_deliverables}
              </div>
              <div className="ds-kpi-foot">Passed structural checks</div>
            </div>
          </div>

          <div className="ds-card" style={{ marginBottom: 14 }}>
            <h3 className="ds-card-title">Focus Integrity &amp; Proof Quality</h3>
            <div className="ds-grid-4" style={{ marginBottom: 0 }}>
              <div className="ds-kpi-card">
                <div className="ds-kpi-label">Avg Proctored Integrity</div>
                <div
                  className="ds-kpi-value ds-tabular"
                  style={{
                    color:
                      insights.avg_integrity_score === null
                        ? '#8FA69B'
                        : insights.avg_integrity_score >= 80
                          ? '#2DD48A'
                          : '#FCD34D',
                  }}
                >
                  {insights.avg_integrity_score === null ? '—' : `${insights.avg_integrity_score}%`}
                </div>
                <div className="ds-kpi-foot">
                  {insights.proctored_sprints} proctored sprint{insights.proctored_sprints === 1 ? '' : 's'}
                </div>
              </div>
              <div className="ds-kpi-card">
                <div className="ds-kpi-label">Focus Warnings</div>
                <div className="ds-kpi-value ds-tabular">{insights.total_proctor_warnings}</div>
                <div className="ds-kpi-foot">Real logged infractions</div>
              </div>
              <div className="ds-kpi-card">
                <div className="ds-kpi-label">Proof-Verified Rate</div>
                <div className="ds-kpi-value ds-tabular" style={{ color: '#2DD48A' }}>
                  {insights.total_steps_verified + insights.total_steps_self_checked > 0
                    ? `${insights.proof_verification_rate}%`
                    : '—'}
                </div>
                <div className="ds-kpi-foot">vs self-checked steps</div>
              </div>
              <div className="ds-kpi-card">
                <div className="ds-kpi-label">Screen Guide Checks</div>
                <div className="ds-kpi-value ds-tabular" style={{ color: '#FF733E' }}>
                  {insights.total_screen_guide_checks}
                </div>
                <div className="ds-kpi-foot">Open-computer sessions</div>
              </div>
            </div>
          </div>

          <div className="ds-grid-2">
            <div className="ds-card">
              <h3 className="ds-card-title">Blocker Distribution</h3>
              {insights.blocker_breakdown.length === 0 ? (
                <div className="ds-muted">No blocker diagnoses logged yet.</div>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  {insights.blocker_breakdown.map((b) => {
                    const max = Math.max(1, ...insights.blocker_breakdown.map((x) => x.count));
                    const pct = Math.round((b.count / max) * 100);
                    return (
                      <div key={b.blocker}>
                        <div className="ds-spacer-between" style={{ fontSize: '0.83rem', marginBottom: 4 }}>
                          <span style={{ color: '#CAD6D0' }}>{b.blocker}</span>
                          <span style={{ color: '#8FA69B', fontFamily: 'JetBrains Mono, monospace' }}>{b.count}</span>
                        </div>
                        <div className="ds-progress-track">
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              background: b.color,
                              borderRadius: 999,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="ds-card">
              <h3 className="ds-card-title">Grounded Execution Report</h3>
              <p className="ds-card-body" style={{ marginTop: 0 }}>
                {insights.ai_report.executive_summary}
              </p>
              <div className="ds-label">Patterns Observed</div>
              <ul style={{ margin: '0 0 12px 0', paddingLeft: 18, color: '#A8BBB2', fontSize: '0.85rem', lineHeight: 1.55 }}>
                {insights.ai_report.patterns_detected.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
              <div className="ds-label">Recommended Next Experiment</div>
              <div className="ds-card-body" style={{ color: '#2DD48A' }}>
                {insights.ai_report.recommended_next_experiment}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
