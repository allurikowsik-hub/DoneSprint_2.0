import { useEffect, useState } from 'react';
import { ArrowLeft, Menu } from 'lucide-react';
import type { ActionCenterSubtab, PageKey, StageInfo, WorkspaceSnapshot } from './shared/models.ts';
import { api } from './api.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { TaskIntakeView } from './components/TaskIntakeView.tsx';
import { TaskAnalysisView } from './components/TaskAnalysisView.tsx';
import { ActionCenterView } from './components/ActionCenterView.tsx';
import { FocusSprintView } from './components/FocusSprintView.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { InsightsView } from './components/InsightsView.tsx';
import { ProofOfCompletionView } from './components/ProofOfCompletionView.tsx';
import { RecoveryCenterView } from './components/RecoveryCenterView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { FeatureCards3DLayer } from './components/FeatureCards3DLayer.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import { useAuth } from './context/AuthContext.tsx';

const SECONDARY_PAGES: ReadonlySet<PageKey> = new Set([
  'Settings',
  'Proof of Completion',
  'Recovery Center',
  'Productivity Insights',
  'Sprint History',
]);

interface NavEntry {
  page: PageKey;
  subtab: ActionCenterSubtab;
}

export default function App() {
  const { authReady, user, isGuest, guestUser, quota: authQuota, signInWithGoogle, signOutUser } = useAuth();
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [currentPage, setCurrentPage] = useState<PageKey>('Overview');
  const [currentSubtab, setCurrentSubtab] = useState<ActionCenterSubtab>('plan');
  const [navHistory, setNavHistory] = useState<NavEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState('');
  const [reportTaskId, setReportTaskId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const navigateTo = (page: PageKey, subtab?: ActionCenterSubtab | null) => {
    setErrorBanner('');
    if (page !== currentPage) {
      setNavHistory((prev) => [...prev.slice(-19), { page: currentPage, subtab: currentSubtab }]);
    }
    setCurrentPage(page);
    if (subtab) {
      setCurrentSubtab(subtab);
    }
    setSidebarOpen(false);
  };

  const goBack = () => {
    setErrorBanner('');
    setSidebarOpen(false);
    if (navHistory.length > 0) {
      const prev = navHistory[navHistory.length - 1];
      setNavHistory((hist) => hist.slice(0, -1));
      setCurrentPage(prev.page);
      setCurrentSubtab(prev.subtab);
      return;
    }
    setCurrentPage('Overview');
    setCurrentSubtab('plan');
  };

  useEffect(() => {
    if (!authReady) return;
    if (!user && !isGuest) {
      setSnapshot(null);
      setSidebarOpen(false);
      setErrorBanner('');
      return;
    }
    let cancelled = false;
    setSnapshot(null);
    setErrorBanner('');
    api
      .getWorkspace()
      .then((snap) => {
        if (!cancelled) setSnapshot(snap);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(err instanceof Error ? err.message : 'Could not load workspace.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, isGuest, guestUser?.uid]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  const runAction = async (
    fn: () => Promise<WorkspaceSnapshot>,
    after?: (snap: WorkspaceSnapshot) => void
  ) => {
    setBusy(true);
    setErrorBanner('');
    try {
      const next = await fn();
      setSnapshot(next);
      after?.(next);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Action failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleNavigateStage = (stage: StageInfo) => {
    if (!stage.unlocked) {
      setErrorBanner(stage.lock_reason);
      setSidebarOpen(false);
      return;
    }
    navigateTo(stage.page, stage.subtab);
  };

  if (!authReady || ((!user || !user.emailVerified) && !isGuest)) {
    return <AuthGate />;
  }

  if (!snapshot) {
    return (
      <div className="ds-auth-screen">
        <div className="ds-auth-card" style={{ maxWidth: 420, textAlign: 'center' }}>
          <div className="ds-logo-mark" style={{ margin: '0 auto 12px auto' }}>
            DS
          </div>
          <div className="ds-card-title">Loading your workspace…</div>
          {errorBanner && <div className="ds-alert ds-alert-error" style={{ marginTop: 12 }}>{errorBanner}</div>}
          {errorBanner && (
            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-btn-sm"
              style={{ marginTop: 12 }}
              onClick={() => void signOutUser()}
            >
              Sign out &amp; retry
            </button>
          )}
        </div>
      </div>
    );
  }

  const activeQuota = authQuota || snapshot.quota || null;

  const curStageInfo =
    snapshot.stages.find((s) => s.stage === (snapshot.active_task?.current_stage || 'task_intake')) ||
    snapshot.stages[0];

  const prevNavEntry = navHistory.length > 0 ? navHistory[navHistory.length - 1] : null;
  const showBackButton = SECONDARY_PAGES.has(currentPage);
  const backTargetLabel = prevNavEntry ? prevNavEntry.page : 'Overview';

  return (
    <div className="ds-app-shell">
      <header className="ds-topbar">
        <div className="ds-topbar-left">
          <button
            type="button"
            className="ds-menu-btn"
            aria-label={sidebarOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={sidebarOpen}
            aria-controls="ds-nav-drawer"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <Menu size={20} />
            {(snapshot.recovery_attention_count > 0 ||
              (snapshot.active_sprint && !snapshot.active_sprint.finalized)) && (
              <span className="ds-menu-btn-dot" aria-hidden="true" />
            )}
          </button>
          {showBackButton && (
            <button
              type="button"
              className="ds-menu-btn"
              aria-label={`Back to ${backTargetLabel}`}
              title={`Back to ${backTargetLabel}`}
              onClick={goBack}
            >
              <ArrowLeft size={18} />
            </button>
          )}
          <button
            type="button"
            className="ds-topbar-brand"
            onClick={() => navigateTo('Overview')}
          >
            <span className="ds-logo-mark ds-logo-mark-sm">DS</span>
            <span className="ds-topbar-title">DoneSprint</span>
          </button>
        </div>
        <div className="ds-topbar-right">
          {activeQuota && (
            <button
              type="button"
              className={`ds-quota-pill${activeQuota.enforced && activeQuota.remaining <= 0 ? ' exhausted' : activeQuota.enforced && activeQuota.remaining <= 5 ? ' low' : ''}`}
              title={
                currentPage === 'Settings'
                  ? `Back to ${backTargetLabel}`
                  : activeQuota.enforced
                    ? `${activeQuota.remaining} of ${activeQuota.limit} daily AI requests remaining${isGuest ? ' (Guest mode)' : ''}`
                    : 'Local mode active — server daily quota will apply when AI key is enabled'
              }
              onClick={() => {
                if (currentPage === 'Settings') {
                  goBack();
                } else {
                  navigateTo('Settings');
                }
              }}
            >
              {activeQuota.enforced
                ? `${isGuest ? 'Guest · ' : ''}${activeQuota.remaining}/${activeQuota.limit} AI`
                : isGuest
                  ? 'Guest · Local'
                  : 'Local Mode'}
            </button>
          )}
          <span className="ds-topbar-stage" title="Current workflow stage">
            {currentPage === 'Overview'
              ? curStageInfo?.label || '1. Task Intake'
              : currentPage}
          </span>
        </div>
      </header>

      {sidebarOpen && (
        <div
          className="ds-sidebar-backdrop"
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <Sidebar
        snapshot={snapshot}
        currentPage={currentPage}
        currentSubtab={currentSubtab}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onNavigateStage={handleNavigateStage}
        onNavigatePage={(page) => navigateTo(page)}
        onSignOut={() => {
          setSidebarOpen(false);
          setNavHistory([]);
          setCurrentPage('Overview');
          setCurrentSubtab('plan');
          void signOutUser();
        }}
        displayName={isGuest ? 'Guest Account' : user?.displayName || undefined}
        isGuest={isGuest}
        onUpgradeWithGoogle={() => void signInWithGoogle()}
        quota={activeQuota}
      />

      <main className="ds-main">
        <FeatureCards3DLayer />
        <div className="ds-main-inner">
          {errorBanner && <div className="ds-alert ds-alert-warning">{errorBanner}</div>}

          {currentPage === 'Overview' && (
            <TaskIntakeView
              snapshot={snapshot}
              busy={busy}
              onSubmitTask={(payload) =>
                runAction(() => api.submitTask(payload), () => {
                  navigateTo('Task Analysis');
                })
              }
              onStartNewTask={() =>
                runAction(() => api.startNewTask(), () => {
                  setNavHistory([]);
                  setCurrentPage('Overview');
                  setCurrentSubtab('plan');
                })
              }
              onContinueToAnalysis={() => navigateTo('Task Analysis')}
            />
          )}

          {currentPage === 'Task Analysis' && (
            <TaskAnalysisView
              snapshot={snapshot}
              busy={busy}
              onEditAnalysis={(payload) => runAction(() => api.editAnalysis(payload))}
              onConfirmAnalysis={() =>
                runAction(() => api.confirmAnalysis(), () => {
                  navigateTo('AI Action Center', 'plan');
                })
              }
              onGoToActionCenter={() => {
                navigateTo('AI Action Center', 'plan');
              }}
            />
          )}

          {currentPage === 'AI Action Center' && (
            <ActionCenterView
              snapshot={snapshot}
              subtab={currentSubtab}
              busy={busy}
              onChangeSubtab={setCurrentSubtab}
              onGeneratePlan={() =>
                runAction(() => api.generatePlan(), () => {
                  setCurrentSubtab('approval');
                })
              }
              onUpdateStepArgs={(stepId, args) => runAction(() => api.updateStepArgs(stepId, args))}
              onApprove={(payload) =>
                runAction(() => api.approveSteps(payload), (next) => {
                  if (next.active_task?.approvals_complete) {
                    setCurrentSubtab('execution');
                  }
                })
              }
              onExecutePlan={() => runAction(() => api.executePlan())}
              onUpdateChecklist={(itemId, status, evidence) =>
                runAction(() => api.updateChecklistItem(itemId, { status, evidence }))
              }
              onRunPrismCheck={() => runAction(() => api.runPrismCheck())}
              onRetryStep={async (stepId) => {
                setBusy(true);
                setErrorBanner('');
                try {
                  const res = await api.retryPlanStep(stepId);
                  setSnapshot(res.snapshot);
                } catch (err) {
                  setErrorBanner(err instanceof Error ? err.message : 'Retry failed.');
                } finally {
                  setBusy(false);
                }
              }}
              onOpenCompletionReport={() => {
                if (snapshot.active_task) setReportTaskId(snapshot.active_task.task_id);
                navigateTo('Proof of Completion');
              }}
              onGoToSprint={() => navigateTo('Focus Sprint')}
            />
          )}

          {currentPage === 'Focus Sprint' && (
            <FocusSprintView
              snapshot={snapshot}
              busy={busy}
              onCreateSprint={(payload) => runAction(() => api.createSprint(payload))}
              onTimerAction={(action) => runAction(() => api.sprintTimerAction(action))}
              onToggleStep={(stepId, is_completed) => runAction(() => api.toggleSprintStep(stepId, is_completed))}
              onVerifyStep={async (stepId, payload) => {
                setBusy(true);
                setErrorBanner('');
                try {
                  const next = await api.verifySprintStep(stepId, payload);
                  setSnapshot(next);
                } finally {
                  setBusy(false);
                }
              }}
              onCreateMicroStep={async (stepId) => {
                setBusy(true);
                setErrorBanner('');
                try {
                  const res = await api.createMicroStep(stepId);
                  setSnapshot(res.snapshot);
                  return res.micro_step_id;
                } finally {
                  setBusy(false);
                }
              }}
              onSendCoach={(msg, activeStepId) => runAction(() => api.sendCoachMessage(msg, activeStepId))}
              onProctorEvent={async (payload) => {
                try {
                  const next = await api.reportProctorEvent(payload);
                  setSnapshot(next);
                } catch {
                  // Do not disrupt active sprint UI on transient telemetry error
                }
              }}
              onAnalyzeScreenGuide={async (payload) => {
                const res = await api.analyzeScreenGuide(payload);
                setSnapshot(res.snapshot);
                return res.suggestion;
              }}
              onFinalizeSprint={(payload) =>
                runAction(() => api.finalizeSprint(payload), () => {
                  navigateTo('Sprint History');
                })
              }
              onInterruptSprint={async (payload) => {
                const res = await api.interruptSprint(payload);
                setSnapshot(res.snapshot);
                return res.recommendations;
              }}
              onOpenRecoveryCenter={() => navigateTo('Recovery Center')}
              onSnapshotUpdate={(next) => setSnapshot(next)}
            />
          )}

          {currentPage === 'Sprint History' && (
            <HistoryView
              snapshot={snapshot}
              busy={busy}
              onResumeTask={(taskId) =>
                runAction(() => api.resumeTask(taskId), (next) => {
                  const stage = next.active_task?.current_stage || 'task_intake';
                  const info = next.stages.find((s) => s.stage === stage);
                  if (info) {
                    navigateTo(info.page, info.subtab);
                  }
                })
              }
              onOpenCompletionReport={(taskId) => {
                setReportTaskId(taskId);
                navigateTo('Proof of Completion');
              }}
            />
          )}

          {currentPage === 'Proof of Completion' && (
            <ProofOfCompletionView
              snapshot={snapshot}
              selectedTaskId={reportTaskId}
              onSelectTask={(taskId) => setReportTaskId(taskId)}
              onSnapshotUpdate={(next) => setSnapshot(next)}
              onUpdateChecklist={(itemId, status, evidence) =>
                runAction(() => api.updateChecklistItem(itemId, { status, evidence }))
              }
              onOpenRecoveryCenter={() => navigateTo('Recovery Center')}
            />
          )}

          {currentPage === 'Recovery Center' && (
            <RecoveryCenterView
              snapshot={snapshot}
              busy={busy}
              onSnapshotUpdate={(next) => setSnapshot(next)}
              onOpenCompletionReport={(taskId) => {
                setReportTaskId(taskId);
                navigateTo('Proof of Completion');
              }}
              onResumeTask={(taskId) =>
                runAction(() => api.resumeTask(taskId), (next) => {
                  const stage = next.active_task?.current_stage || 'task_intake';
                  const info = next.stages.find((s) => s.stage === stage);
                  if (info) {
                    navigateTo(info.page, info.subtab);
                  }
                })
              }
              onGoToSprint={() => navigateTo('Focus Sprint')}
            />
          )}

          {currentPage === 'Productivity Insights' && <InsightsView />}

          {currentPage === 'Settings' && (
            <SettingsView
              snapshot={snapshot}
              busy={busy}
              quota={activeQuota}
              userDisplayName={isGuest ? 'Guest Account' : user?.displayName || undefined}
              isGuest={isGuest}
              onUpgradeWithGoogle={() => void signInWithGoogle()}
              onSignOut={() => void signOutUser()}
              onSaveSettings={(payload) => runAction(() => api.updateSettings(payload))}
              onResetWorkspace={() =>
                runAction(() => api.resetWorkspace(), () => {
                  setNavHistory([]);
                  setCurrentPage('Overview');
                  setCurrentSubtab('plan');
                })
              }
            />
          )}
        </div>
      </main>
    </div>
  );
}
