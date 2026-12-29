import crypto from 'node:crypto';
import type {
  ActiveSprint,
  AgentPlan,
  ArtifactFile,
  ChecklistItem,
  InsightsSummary,
  RecoveryPreferences,
  SprintHistoryRecord,
  StageInfo,
  WorkflowStageKey,
  WorkflowTaskState,
  WorkspaceSnapshot,
} from './types-helper.js';
import { BLOCKER_PLAYBOOK, STAGE_DEFINITIONS } from '../src/shared/models.js';
import { getSarvamModels, getUsage, isSarvamConfigured } from './sarvam.js';
import { getQuotaStatus } from './quota.js';
import { hashStepInput } from './generators.js';
import type { StoredMemoryEntry } from './memory.js';
import { computeTaskCompletionState, ensureTaskTrackingArrays } from './completion.js';
import {
  DEFAULT_RECOVERY_PREFERENCES,
  buildRecoveryCandidate,
  ensureTaskRecoveryFields,
} from './recovery.js';
import {
  loadPersistedWorkspaces,
  schedulePersistWorkspaces,
  type PersistedWorkspacePayload,
} from './persistence.js';

interface UserWorkspace {
  email: string;
  provider: 'local_dev' | 'workspace';
  activeTaskId: string | null;
  tasks: Map<string, WorkflowTaskState>;
  plans: Map<string, AgentPlan>;
  artifacts: Map<string, ArtifactFile>;
  activeSprint: ActiveSprint | null;
  sprintHistory: SprintHistoryRecord[];
  memories: StoredMemoryEntry[];
  defaultSprintMinutes: number;
  showDevDiagnostics: boolean;
  recoveryPreferences: RecoveryPreferences;
}

const workspaces = new Map<string, UserWorkspace>();

function serializeWorkspaces(): Record<string, PersistedWorkspacePayload> {
  const out: Record<string, PersistedWorkspacePayload> = {};
  for (const [uid, ws] of workspaces.entries()) {
    if (uid.startsWith('test_')) continue;
    out[uid] = {
      email: ws.email,
      provider: ws.provider,
      activeTaskId: ws.activeTaskId,
      tasks: Array.from(ws.tasks.entries()),
      plans: Array.from(ws.plans.entries()),
      artifacts: Array.from(ws.artifacts.entries()),
      activeSprint: ws.activeSprint,
      sprintHistory: ws.sprintHistory,
      memories: ws.memories,
      defaultSprintMinutes: ws.defaultSprintMinutes,
      showDevDiagnostics: ws.showDevDiagnostics,
      recoveryPreferences: ws.recoveryPreferences,
    };
  }
  return out;
}

export function persistWorkspaces(): void {
  schedulePersistWorkspaces(serializeWorkspaces);
}

// Hydrate previously persisted workspaces once at startup
for (const [uid, payload] of loadPersistedWorkspaces().entries()) {
  workspaces.set(uid, {
    email: payload.email || 'workspace@donesprint.local',
    provider: payload.provider || 'local_dev',
    activeTaskId: payload.activeTaskId || null,
    tasks: new Map(Array.isArray(payload.tasks) ? payload.tasks : []),
    plans: new Map(Array.isArray(payload.plans) ? payload.plans : []),
    artifacts: new Map(Array.isArray(payload.artifacts) ? payload.artifacts : []),
    activeSprint: payload.activeSprint || null,
    sprintHistory: Array.isArray(payload.sprintHistory) ? payload.sprintHistory : [],
    memories: Array.isArray(payload.memories) ? payload.memories : [],
    defaultSprintMinutes: payload.defaultSprintMinutes || 15,
    showDevDiagnostics: Boolean(payload.showDevDiagnostics),
    recoveryPreferences: {
      ...DEFAULT_RECOVERY_PREFERENCES,
      ...(payload.recoveryPreferences || {}),
    },
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

export function getOrCreateWorkspace(userId: string, email = 'workspace@donesprint.local'): UserWorkspace {
  let ws = workspaces.get(userId);
  if (!ws) {
    ws = {
      email,
      provider: 'local_dev',
      activeTaskId: null,
      tasks: new Map(),
      plans: new Map(),
      artifacts: new Map(),
      activeSprint: null,
      sprintHistory: [],
      memories: [],
      defaultSprintMinutes: Math.max(5, Math.min(60, Number(process.env.DEFAULT_SPRINT_MINUTES || 15) || 15)),
      showDevDiagnostics: false,
      recoveryPreferences: { ...DEFAULT_RECOVERY_PREFERENCES },
    };
    workspaces.set(userId, ws);
  }
  return ws;
}

export function resetWorkspace(userId: string): UserWorkspace {
  const existing = workspaces.get(userId);
  const email = existing?.email || 'workspace@donesprint.local';
  workspaces.delete(userId);
  const next = getOrCreateWorkspace(userId, email);
  persistWorkspaces();
  return next;
}

export function reconcileTask(ws: UserWorkspace, task: WorkflowTaskState | null): WorkflowTaskState | null {
  if (!task) return null;
  ensureTaskTrackingArrays(task);
  ensureTaskRecoveryFields(task);

  if (!task.task_submitted || task.task_text.trim().length < 5) {
    task.task_submitted = false;
    task.analysis_confirmed = false;
    task.plan_exists = false;
    task.approvals_complete = false;
    task.execution_completed = false;
    task.workflow_completed = false;
    task.current_stage = 'task_intake';
    task.contract_status = 'planned';
    task.completion_phase = 'PLANNED';
    task.final_outcome_status = 'in_progress';
    return task;
  }

  if (!task.analysis_summary || !task.analysis_confirmed) {
    task.analysis_confirmed = false;
    task.plan_exists = false;
    task.approvals_complete = false;
    task.execution_completed = false;
    task.workflow_completed = false;
    task.current_stage = 'task_analysis';
    task.contract_status = 'planned';
    task.completion_phase = 'PLANNED';
    task.final_outcome_status = 'in_progress';
    return task;
  }

  if (!task.plan_id || task.plan_analysis_version !== task.analysis_version || !ws.plans.has(task.plan_id)) {
    task.plan_exists = false;
    task.plan_id = null;
    task.approvals_complete = false;
    task.execution_completed = false;
    task.execution_status = 'not_started';
    task.workflow_completed = false;
    task.current_stage = 'action_center';
    task.contract_status = 'planned';
    task.completion_phase = 'PLANNED';
    task.final_outcome_status = 'in_progress';
    return task;
  }

  const plan = ws.plans.get(task.plan_id)!;
  let invalidatedAny = false;

  for (const step of plan.steps) {
    const curHash = hashStepInput(step.tool_name, step.arguments);
    step.input_hash = curHash;
    if (step.status === 'approved' && step.approved_hash && step.approved_hash !== curHash) {
      step.status = 'proposed';
      step.approved_hash = null;
      invalidatedAny = true;
    }
    if (step.status === 'verified' && (!step.verification || !step.verification.verified)) {
      step.status = 'failed';
      step.verified_at = null;
      step.error = 'Verification evidence missing.';
    } else if (step.status === 'verified' && step.artifact_id) {
      const art = ws.artifacts.get(step.artifact_id);
      if (!art || !art.content || art.content.trim().length === 0) {
        step.status = 'failed';
        step.verified_at = null;
        step.error = 'Generated deliverable file is missing or empty.';
      }
    }
  }

  const allDecided = plan.steps.length > 0 && plan.steps.every((s) => !s.requires_approval || s.status !== 'proposed');
  const anyApprovedWaiting = plan.steps.some((s) => s.status === 'approved');
  const anyRejectedAll = plan.steps.length > 0 && plan.steps.every((s) => s.status === 'rejected');
  const anyTerminal = plan.steps.some((s) => s.status === 'verified' || s.status === 'failed' || s.status === 'skipped');
  const allVerified = plan.steps.length > 0 && plan.steps.every((s) => s.status === 'verified' || s.status === 'rejected' || s.status === 'skipped');
  const execDone = allDecided && !anyApprovedWaiting && (anyTerminal || anyRejectedAll);

  const openUserChecklist = task.checklist_items.some((i) => i.actor_type === 'user' && i.status !== 'completed');

  if (anyRejectedAll) {
    plan.status = 'rejected_all';
    task.execution_status = 'rejected_all';
    task.contract_status = 'failed';
  } else if (!allDecided) {
    plan.status = 'awaiting_approval';
    task.execution_status = 'awaiting_approval';
    task.contract_status = 'ready_for_approval';
  } else if (anyApprovedWaiting) {
    plan.status = 'ready_to_execute';
    task.execution_status = 'awaiting_execution';
    task.contract_status = 'executing';
  } else if (execDone && allVerified && plan.steps.some((s) => s.status === 'verified')) {
    if (openUserChecklist) {
      plan.status = 'requires_user_action';
      task.execution_status = 'requires_user_action';
      task.contract_status = 'requires_user_action';
    } else {
      plan.status = 'verified_completed';
      task.execution_status = 'verified_completed';
      task.contract_status = 'verified_completed';
    }
  } else if (execDone) {
    plan.status = 'partially_completed';
    task.execution_status = 'partially_completed';
    task.contract_status = 'partially_completed';
  }

  task.plan_exists = true;
  task.approvals_complete = allDecided && !invalidatedAny;
  task.execution_completed = execDone;

  if (invalidatedAny) {
    task.stale_notice = 'Action inputs changed, so affected approvals were revoked. Please re-approve before executing.';
  }

  if (!allDecided) {
    task.current_stage = 'approval';
  } else if (anyApprovedWaiting || !execDone) {
    task.current_stage = 'execution';
  } else if (task.workflow_completed) {
    task.current_stage = 'history';
  } else {
    task.current_stage = 'focus_sprint';
  }

  const completionState = computeTaskCompletionState(task, plan, ws.artifacts);
  task.completion_phase = completionState.phase;
  task.final_outcome_status = completionState.finalStatus;

  return task;
}

export function evaluateStageLock(stage: WorkflowStageKey, task: WorkflowTaskState | null): { unlocked: boolean; reason: string } {
  if (stage === 'task_intake') return { unlocked: true, reason: '' };
  if (!task || !task.task_submitted || task.task_text.trim().length < 5) {
    return { unlocked: false, reason: 'Please submit your task first.' };
  }
  if (stage === 'task_analysis') return { unlocked: true, reason: '' };
  if (!task.analysis_summary || !task.analysis_confirmed) {
    return { unlocked: false, reason: 'Complete and confirm Task Analysis to continue.' };
  }
  if (stage === 'action_center') return { unlocked: true, reason: '' };
  if (!task.plan_exists || task.plan_analysis_version !== task.analysis_version) {
    return { unlocked: false, reason: 'Create a valid execution plan in AI Action Center to continue.' };
  }
  if (stage === 'approval') return { unlocked: true, reason: '' };
  if (!task.approvals_complete) {
    return { unlocked: false, reason: 'Complete all pending approval decisions first.' };
  }
  if (stage === 'execution') return { unlocked: true, reason: '' };
  if (!task.execution_completed) {
    return { unlocked: false, reason: 'Execute and verify your approved actions before moving to Focus Sprint or History.' };
  }
  return { unlocked: true, reason: '' };
}

function isStageCompleted(stage: WorkflowStageKey, task: WorkflowTaskState | null): boolean {
  if (!task) return false;
  switch (stage) {
    case 'task_intake':
      return task.task_submitted && task.task_text.trim().length >= 5;
    case 'task_analysis':
      return Boolean(task.task_submitted && task.analysis_summary && task.analysis_confirmed);
    case 'action_center':
      return Boolean(task.analysis_confirmed && task.plan_exists && task.plan_analysis_version === task.analysis_version);
    case 'approval':
      return Boolean(isStageCompleted('action_center', task) && task.approvals_complete);
    case 'execution':
      return Boolean(isStageCompleted('approval', task) && task.execution_completed);
    case 'focus_sprint':
      return Boolean(isStageCompleted('execution', task) && task.workflow_completed);
    case 'history':
      return task.workflow_completed;
  }
}

export function buildStages(task: WorkflowTaskState | null): StageInfo[] {
  const currentStage: WorkflowStageKey = task ? task.current_stage : 'task_intake';
  return STAGE_DEFINITIONS.map((def) => {
    const lock = evaluateStageLock(def.stage, task);
    const done = isStageCompleted(def.stage, task);
    const status: StageInfo['status'] = !lock.unlocked
      ? 'locked'
      : def.stage === currentStage
        ? 'current'
        : done
          ? 'completed'
          : 'available';
    return {
      stage: def.stage,
      stepNum: def.stepNum,
      label: def.label,
      page: def.page,
      subtab: def.subtab,
      status,
      unlocked: lock.unlocked,
      lock_reason: lock.reason,
    };
  });
}

export function buildSnapshot(userId: string, ipHash?: string): WorkspaceSnapshot {
  const ws = getOrCreateWorkspace(userId);
  const rawActive = ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null;
  const activeTask = reconcileTask(ws, rawActive);
  const activePlan = activeTask?.plan_id ? ws.plans.get(activeTask.plan_id) || null : null;
  const usage = getUsage(userId);

  const allTasks = Array.from(ws.tasks.values()).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const recoveryCandidates = allTasks.map((t) => {
    const tPlan = t.plan_id ? ws.plans.get(t.plan_id) || null : null;
    return buildRecoveryCandidate(
      t,
      tPlan,
      ws.artifacts,
      ws.sprintHistory,
      ws.activeSprint,
      ws.recoveryPreferences
    );
  });
  const recoveryAttentionCount = recoveryCandidates.filter(
    (c) => c.recovery_status === 'needs_attention' || c.recovery_status === 'recovering'
  ).length;

  const hydratedSprint = (() => {
    const sp = ws.activeSprint;
    if (!sp || !activeTask || sp.task_id !== activeTask.task_id) return null;
    if (!sp.is_recovery_sprint && !activeTask.execution_completed) return null;
    if (sp.deliverables && sp.deliverables.length > 0) return sp;
    if (!activePlan) return sp;
    const docs: Array<{ artifact_id: string; filename: string; title: string; content_markdown: string }> = [];
    const seen = new Set<string>();
    for (const st of activePlan.steps) {
      const art = st.artifact_id ? ws.artifacts.get(st.artifact_id) : undefined;
      const md = st.content_markdown || art?.content || '';
      const fn = st.filename || art?.filename || '';
      const key = st.artifact_id || fn || st.step_id;
      if (md.trim() && !seen.has(key)) {
        seen.add(key);
        docs.push({
          artifact_id: st.artifact_id || st.step_id,
          filename: fn || `${st.step_id}.md`,
          title: art?.title || st.title,
          content_markdown: md,
        });
      }
    }
    return docs.length > 0 ? { ...sp, deliverables: docs } : sp;
  })();

  persistWorkspaces();

  return {
    user: {
      email: ws.email,
      provider: ws.provider,
      is_guest: userId.startsWith('guest_'),
    },
    active_task: activeTask,
    active_plan: activePlan,
    active_sprint: hydratedSprint,
    stages: buildStages(activeTask),
    tasks: allTasks,
    artifacts: Array.from(ws.artifacts.values()).sort((a, b) => b.created_at.localeCompare(a.created_at)),
    sprint_history: [...ws.sprintHistory].sort((a, b) => b.created_at.localeCompare(a.created_at)),
    default_sprint_minutes: ws.defaultSprintMinutes,
    show_dev_diagnostics: ws.showDevDiagnostics,
    api_status: {
      configured: isSarvamConfigured(),
      mode: isSarvamConfigured() ? 'sarvam' : 'local_fallback',
      models: getSarvamModels(),
      api_calls_count: usage.calls,
      total_tokens: usage.tokens,
    },
    quota: getQuotaStatus(userId, isSarvamConfigured(), ipHash),
    recovery_preferences: ws.recoveryPreferences,
    recovery_candidates: recoveryCandidates,
    recovery_attention_count: recoveryAttentionCount,
  };
}

export function ensureChecklistForTask(task: WorkflowTaskState, plan: AgentPlan): void {
  if (task.checklist_items.length > 0) return;
  const now = nowIso();
  const items: ChecklistItem[] = [];
  for (const step of plan.steps) {
    items.push({
      item_id: `agent_${step.step_id}`,
      title: `AI: ${step.title}`,
      actor_type: 'agent',
      status: step.status === 'verified' ? 'completed' : 'pending',
      evidence: step.verification?.summary || '',
      updated_at: now,
    });
  }
  const userSteps = (task.analysis_summary?.action_steps || []).slice(-2);
  if (userSteps.length === 0) {
    items.push({
      item_id: 'user_practice_1',
      title: `Complete the core hands-on step for "${task.task_text.slice(0, 72)}"`,
      actor_type: 'user',
      status: 'pending',
      evidence: '',
      updated_at: now,
    });
  } else {
    userSteps.forEach((txt, idx) => {
      items.push({
        item_id: `user_${idx + 1}`,
        title: txt,
        actor_type: 'user',
        status: 'pending',
        evidence: '',
        updated_at: now,
      });
    });
  }
  task.checklist_items = items;
}

export function computeInsightsStats(ws: UserWorkspace): Omit<InsightsSummary, 'ai_report'> {
  const tasks = Array.from(ws.tasks.values());
  const sprints = ws.sprintHistory;
  const plans = Array.from(ws.plans.values());

  const completedTasks = tasks.filter((t) => t.workflow_completed).length;
  const completedSprints = sprints.filter((s) => s.outcome === 'Completed the planned action').length;
  const partialSprints = sprints.filter((s) => s.outcome === 'Made partial progress').length;
  const stuckSprints = sprints.filter((s) => s.outcome === 'Got stuck' || s.outcome === 'Need more time').length;

  const totalPlannedMinutes = Math.round(sprints.reduce((acc, s) => acc + s.planned_duration_sec, 0) / 60);
  const totalActualMinutes = Math.round(sprints.reduce((acc, s) => acc + s.actual_duration_sec, 0) / 60);
  const avgStepPct = sprints.length > 0
    ? Math.round(sprints.reduce((acc, s) => acc + (s.steps_total > 0 ? (s.steps_completed / s.steps_total) * 100 : 0), 0) / sprints.length)
    : 0;

  let totalDeliverables = 0;
  let verifiedDeliverables = 0;
  for (const p of plans) {
    for (const s of p.steps) {
      if (s.status === 'verified' || s.status === 'failed') {
        totalDeliverables += 1;
        if (s.status === 'verified') verifiedDeliverables += 1;
      }
    }
  }

  const blockerCounts = new Map<string, number>();
  for (const t of tasks) {
    const b = t.analysis_summary?.detected_blocker;
    if (b) blockerCounts.set(b, (blockerCounts.get(b) || 0) + 1);
  }
  for (const s of sprints) {
    if (s.detected_blocker) blockerCounts.set(s.detected_blocker, (blockerCounts.get(s.detected_blocker) || 0) + 1);
  }

  const blockerBreakdown = Array.from(blockerCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([blocker, count]) => ({
      blocker,
      count,
      color: (BLOCKER_PLAYBOOK as Record<string, { color: string }>)[blocker]?.color || '#94A3B8',
    }));

  const sourceMap = new Map<string, { count: number; completed: number }>();
  for (const s of sprints) {
    const cur = sourceMap.get(s.source) || { count: 0, completed: 0 };
    cur.count += 1;
    if (s.outcome === 'Completed the planned action') cur.completed += 1;
    sourceMap.set(s.source, cur);
  }

  const totalStepsVerified = sprints.reduce((acc, s) => acc + (s.steps_verified || 0), 0);
  const totalStepsSelfChecked = sprints.reduce((acc, s) => acc + (s.steps_self_checked || 0), 0);
  const completedStepsTotal = totalStepsVerified + totalStepsSelfChecked;
  const proofVerificationRate =
    completedStepsTotal > 0 ? Math.round((totalStepsVerified / completedStepsTotal) * 100) : 0;

  const proctoredSprintsList = sprints.filter((s) => s.proctor_enabled && typeof s.integrity_score === 'number');
  const avgIntegrityScore =
    proctoredSprintsList.length > 0
      ? Math.round(
          proctoredSprintsList.reduce((acc, s) => acc + (s.integrity_score ?? 0), 0) /
            proctoredSprintsList.length
        )
      : null;
  const totalProctorWarnings = proctoredSprintsList.reduce(
    (acc, s) => acc + (s.proctor_violations ?? 0),
    0
  );
  const totalScreenGuideChecks = sprints.reduce(
    (acc, s) => acc + (s.screen_guide_checks ?? 0),
    0
  );

  return {
    total_tasks: tasks.length,
    completed_tasks: completedTasks,
    total_sprints: sprints.length,
    completed_sprints: completedSprints,
    partial_sprints: partialSprints,
    stuck_sprints: stuckSprints,
    total_planned_minutes: totalPlannedMinutes,
    total_actual_minutes: totalActualMinutes,
    avg_step_completion_pct: avgStepPct,
    total_steps_verified: totalStepsVerified,
    total_steps_self_checked: totalStepsSelfChecked,
    proof_verification_rate: proofVerificationRate,
    proctored_sprints: proctoredSprintsList.length,
    avg_integrity_score: avgIntegrityScore,
    total_proctor_warnings: totalProctorWarnings,
    total_screen_guide_checks: totalScreenGuideChecks,
    verified_deliverables: verifiedDeliverables,
    total_deliverables: totalDeliverables,
    blocker_breakdown: blockerBreakdown,
    source_breakdown: Array.from(sourceMap.entries()).map(([source, v]) => ({ source, ...v })),
  };
}
