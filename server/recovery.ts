import crypto from 'node:crypto';
import type {
  ActiveSprint,
  AgentPlan,
  ArtifactFile,
  InterruptionReason,
  RecoveryCandidate,
  RecoveryEventType,
  RecoveryHistoryEvent,
  RecoveryPreferences,
  RecoveryRecommendation,
  RecoveryRecommendationType,
  RecoverySignal,
  RecoveryStatus,
  SprintHistoryRecord,
  TaskInterruption,
  WorkflowTaskState,
} from '../src/shared/models.js';
import { INTERRUPTION_REASONS } from '../src/shared/models.js';
import { computeTaskCompletionState, recordHistoryEvent } from './completion.js';
import { isSarvamConfigured, sarvamChatJson } from './sarvam.js';

export const DEFAULT_RECOVERY_PREFERENCES: RecoveryPreferences = {
  enabled: true,
  deadline_warning_hours: 24,
  abandoned_after_hours: 24,
  dismiss_snooze_hours: 12,
};

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function isoNow(): string {
  return new Date().toISOString();
}

export function reasonLabel(reason?: InterruptionReason | null): string {
  if (!reason) return 'No reason specified';
  return INTERRUPTION_REASONS.find((r) => r.value === reason)?.label || 'Other';
}

export function ensureTaskRecoveryFields(task: WorkflowTaskState): void {
  if (!Array.isArray(task.interruptions)) task.interruptions = [];
  if (!Array.isArray(task.recovery_recommendations)) task.recovery_recommendations = [];
  if (!Array.isArray(task.recovery_history)) task.recovery_history = [];
  if (typeof task.postpone_count !== 'number') task.postpone_count = 0;
  if (!task.recovery_status) task.recovery_status = 'none';
  if (task.due_at === undefined) task.due_at = null;
  if (task.planned_duration_minutes === undefined) task.planned_duration_minutes = null;
  if (task.recovery_dismissed_until === undefined) task.recovery_dismissed_until = null;
  if (task.recovery_reminders_muted === undefined) task.recovery_reminders_muted = false;
  if (task.recovery_next_action === undefined) task.recovery_next_action = null;
}

/**
 * Appends a traceable recovery event while preventing duplicates via `dedupe_key`.
 */
export function recordRecoveryEvent(
  task: WorkflowTaskState,
  params: {
    event_type: RecoveryEventType;
    summary: string;
    reason?: InterruptionReason | null;
    detail?: string;
    dedupe_key?: string;
    related_action_id?: string | null;
    related_sprint_id?: string | null;
    timestamp?: string;
  }
): RecoveryHistoryEvent | null {
  ensureTaskRecoveryFields(task);
  if (params.dedupe_key) {
    const exists = task.recovery_history!.some((e) => e.dedupe_key === params.dedupe_key);
    if (exists) return null;
  }
  const event: RecoveryHistoryEvent = {
    id: genId('rcv'),
    task_id: task.task_id,
    event_type: params.event_type,
    summary: params.summary,
    reason: params.reason ?? null,
    detail: params.detail,
    dedupe_key: params.dedupe_key,
    related_action_id: params.related_action_id ?? null,
    related_sprint_id: params.related_sprint_id ?? null,
    timestamp: params.timestamp || isoNow(),
  };
  task.recovery_history!.push(event);
  if (task.recovery_history!.length > 120) {
    task.recovery_history = task.recovery_history!.slice(-120);
  }
  return event;
}

function parseEstimatedMinutes(text?: string | null): number | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  const hrMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/);
  const minMatch = lower.match(/(\d+)\s*(?:m|min|mins|minute|minutes)\b/);
  if (!hrMatch && !minMatch) return null;
  const total =
    (hrMatch ? Math.round(Number(hrMatch[1]) * 60) : 0) + (minMatch ? Number(minMatch[1]) : 0);
  return total > 0 && total <= 1440 ? total : null;
}

export function isTaskSnoozed(task: WorkflowTaskState, nowMs = Date.now()): boolean {
  if (task.recovery_reminders_muted) return true;
  if (!task.recovery_dismissed_until) return false;
  const untilMs = Date.parse(task.recovery_dismissed_until);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

/**
 * Real-data Recovery Detection Engine.
 * Never flags short inactivity as abandoned — only triggers after the user-configurable threshold.
 */
export function detectRecoverySignals(
  task: WorkflowTaskState,
  plan: AgentPlan | null,
  artifacts: Map<string, ArtifactFile>,
  sprints: SprintHistoryRecord[],
  activeSprint: ActiveSprint | null,
  preferences: RecoveryPreferences = DEFAULT_RECOVERY_PREFERENCES,
  nowMs = Date.now()
): RecoverySignal[] {
  ensureTaskRecoveryFields(task);
  if (!preferences.enabled) return [];

  const signals: RecoverySignal[] = [];
  const detectedAt = new Date(nowMs).toISOString();
  const completion = computeTaskCompletionState(task, plan, artifacts);
  const taskSprints = sprints.filter((s) => s.task_id === task.task_id);
  const focusedSec = taskSprints.reduce((sum, s) => sum + (s.actual_duration_sec || 0), 0);

  // 1. Failed actions (always high priority while task isn't completed)
  const failedPlanSteps = plan ? plan.steps.filter((s) => s.status === 'failed') : [];
  const blockedUserItems = (task.checklist_items || []).filter((i) => i.status === 'blocked');
  if (failedPlanSteps.length > 0 || blockedUserItems.length > 0) {
    const names = [
      ...failedPlanSteps.map((s) => s.title),
      ...blockedUserItems.map((i) => i.title),
    ];
    signals.push({
      type: 'failed_action',
      severity: 'high',
      title: `${names.length} action${names.length === 1 ? '' : 's'} need a retry`,
      detail: names.slice(0, 2).join(', ') + (names.length > 2 ? ` (+${names.length - 2} more)` : ''),
      detected_at: detectedAt,
    });
  }

  // 2. Interrupted active focus session or logged interruption with task still incomplete
  const hasPausedActiveForTask =
    Boolean(activeSprint) &&
    activeSprint?.task_id === task.task_id &&
    !activeSprint.finalized &&
    (activeSprint.timer_status === 'paused' || activeSprint.timer_status === 'ended');
  const interruptedHistory = task.interruptions || [];
  const unresolvedInterrupted =
    !task.workflow_completed &&
    (hasPausedActiveForTask || interruptedHistory.length > 0 || taskSprints.some((s) => s.outcome === 'Got stuck'));

  if (unresolvedInterrupted) {
    const latest = interruptedHistory[interruptedHistory.length - 1];
    signals.push({
      type: 'interrupted_sprint',
      severity: 'high',
      title: hasPausedActiveForTask ? 'Active focus session paused' : 'Focus session was interrupted',
      detail: latest
        ? `Paused with ${latest.steps_completed}/${latest.steps_total} steps done${
            latest.reason ? ` (${reasonLabel(latest.reason)})` : ''
          }.`
        : hasPausedActiveForTask
          ? 'Your session progress is preserved and ready to resume.'
          : 'Previous sprint ended before completion.',
      detected_at: latest?.created_at || detectedAt,
    });
  }

  // 3. Deadline overdue or approaching (only from explicit user-set due_at)
  if (!task.workflow_completed && task.due_at) {
    const dueMs = Date.parse(task.due_at);
    if (Number.isFinite(dueMs)) {
      const diffHours = (dueMs - nowMs) / (1000 * 60 * 60);
      if (diffHours < 0) {
        const overdueHrs = Math.abs(diffHours);
        const label =
          overdueHrs >= 48
            ? `${Math.floor(overdueHrs / 24)} days`
            : overdueHrs >= 1
              ? `${Math.round(overdueHrs)} hr`
              : `${Math.max(1, Math.round(overdueHrs * 60))} min`;
        signals.push({
          type: 'deadline_overdue',
          severity: 'high',
          title: `Target deadline passed (${label} ago)`,
          detail: 'You can pick the smallest remaining step or choose a new target date.',
          detected_at: detectedAt,
        });
      } else if (diffHours <= preferences.deadline_warning_hours) {
        const label =
          diffHours >= 1
            ? `${Math.round(diffHours)} hr`
            : `${Math.max(1, Math.round(diffHours * 60))} min`;
        signals.push({
          type: 'deadline_approaching',
          severity: 'medium',
          title: `Due soon (in ${label})`,
          detail: 'Focus only on the highest-priority remaining step.',
          detected_at: detectedAt,
        });
      }
    }
  }

  // 4. Partially completed task
  const hasVerified =
    (plan ? plan.steps.some((s) => s.status === 'verified') : false) ||
    (task.checklist_items || []).some((i) => i.actor_type === 'user' && i.status === 'completed');
  const hasRemaining =
    (plan ? plan.steps.some((s) => s.status !== 'verified' && s.status !== 'rejected' && s.status !== 'skipped') : false) ||
    (task.checklist_items || []).some((i) => i.actor_type === 'user' && i.status !== 'completed');

  if (
    !task.workflow_completed &&
    (completion.finalStatus === 'partially_completed' ||
      completion.finalStatus === 'needs_user_confirmation' ||
      (hasVerified && hasRemaining))
  ) {
    signals.push({
      type: 'partially_completed',
      severity: 'medium',
      title: 'Partially completed — verified work is saved',
      detail:
        completion.finalStatus === 'needs_user_confirmation'
          ? 'System checks passed. Confirm your remaining user action(s) to finish.'
          : 'Previously verified deliverables stay intact. Only remaining items need attention.',
      detected_at: detectedAt,
    });
  }

  // 5. Exceeded planned duration while incomplete
  const plannedMinutes =
    task.planned_duration_minutes || parseEstimatedMinutes(task.analysis_summary?.estimated_time);
  if (!task.workflow_completed && plannedMinutes && focusedSec > plannedMinutes * 60) {
    const actualMin = Math.round(focusedSec / 60);
    signals.push({
      type: 'exceeded_duration',
      severity: 'medium',
      title: 'Taking longer than planned',
      detail: `Focused ${actualMin} min so far vs. ${plannedMinutes} min planned. Consider breaking the remainder into smaller sessions.`,
      detected_at: detectedAt,
    });
  }

  // 6. Repeatedly postponed
  if (!task.workflow_completed && (task.postpone_count || 0) >= 2) {
    signals.push({
      type: 'repeatedly_postponed',
      severity: 'medium',
      title: `Postponed ${task.postpone_count} times`,
      detail: 'Shrinking the next step to a 5-minute starter often breaks the loop.',
      detected_at: detectedAt,
    });
  }

  // 7. Abandoned incomplete task (strictly respects threshold — never short inactivity)
  const updatedMs = Date.parse(task.updated_at);
  const idleHours = Number.isFinite(updatedMs) ? (nowMs - updatedMs) / (1000 * 60 * 60) : 0;
  if (
    !task.workflow_completed &&
    task.task_submitted &&
    idleHours >= Math.max(1, preferences.abandoned_after_hours)
  ) {
    const idleLabel =
      idleHours >= 48 ? `${Math.floor(idleHours / 24)} days` : `${Math.round(idleHours)} hours`;
    signals.push({
      type: 'abandoned_task',
      severity: 'low',
      title: `No updates in ${idleLabel}`,
      detail: 'Everything you already completed is still saved whenever you want to pick back up.',
      detected_at: detectedAt,
    });
  }

  return signals;
}

export function deriveRecoveryStatus(
  task: WorkflowTaskState,
  signals: RecoverySignal[],
  nowMs = Date.now()
): RecoveryStatus {
  if (task.workflow_completed && task.final_outcome_status === 'verified_completed') {
    return (task.recovery_history || []).some((e) => e.event_type === 'action_recovered' || e.event_type === 'sprint_resumed')
      ? 'recovered'
      : 'none';
  }
  if (isTaskSnoozed(task, nowMs)) {
    return 'dismissed';
  }
  if (
    task.recovery_status === 'recovering' ||
    (task.recovery_recommendations || []).some((r) => r.status === 'accepted' || r.status === 'modified')
  ) {
    if (signals.length > 0) return 'recovering';
  }
  if (signals.length > 0) {
    return 'needs_attention';
  }
  return task.recovery_status === 'recovered' ? 'recovered' : 'none';
}

export function buildRecoveryCandidate(
  task: WorkflowTaskState,
  plan: AgentPlan | null,
  artifacts: Map<string, ArtifactFile>,
  sprints: SprintHistoryRecord[],
  activeSprint: ActiveSprint | null,
  preferences: RecoveryPreferences = DEFAULT_RECOVERY_PREFERENCES,
  nowMs = Date.now()
): RecoveryCandidate {
  ensureTaskRecoveryFields(task);
  const completion = computeTaskCompletionState(task, plan, artifacts);
  const signals = detectRecoverySignals(task, plan, artifacts, sprints, activeSprint, preferences, nowMs);
  const recoveryStatus = deriveRecoveryStatus(task, signals, nowMs);

  const verifiedPlan = plan ? plan.steps.filter((s) => s.status === 'verified' && s.verification?.verified).length : 0;
  const verifiedUser = (task.checklist_items || []).filter((i) => i.actor_type === 'user' && i.status === 'completed').length;
  const failedPlan = plan ? plan.steps.filter((s) => s.status === 'failed').length : 0;
  const blockedUser = (task.checklist_items || []).filter((i) => i.status === 'blocked').length;
  const pendingPlan = plan
    ? plan.steps.filter((s) => s.status === 'proposed' || s.status === 'approved' || s.status === 'running').length
    : 0;
  const pendingUser = (task.checklist_items || []).filter(
    (i) => i.actor_type === 'user' && (i.status === 'pending' || i.status === 'in_progress')
  ).length;
  const deliverablesCount = plan
    ? plan.steps.filter((s) => Boolean(s.artifact_id && artifacts.has(s.artifact_id))).length
    : 0;

  const taskSprints = sprints.filter((s) => s.task_id === task.task_id);
  const focusedMinutes = Math.round(taskSprints.reduce((sum, s) => sum + (s.actual_duration_sec || 0), 0) / 60);
  const interruptions = task.interruptions || [];
  const latestInterruption = interruptions.length > 0 ? interruptions[interruptions.length - 1] : null;

  return {
    task_id: task.task_id,
    task_text: task.task_text,
    current_stage: task.current_stage,
    recovery_status: recoveryStatus,
    completion_phase: completion.phase,
    final_outcome_status: completion.finalStatus,
    workflow_completed: task.workflow_completed,
    signals,
    due_at: task.due_at || null,
    planned_duration_minutes: task.planned_duration_minutes || parseEstimatedMinutes(task.analysis_summary?.estimated_time),
    focused_minutes: focusedMinutes,
    postpone_count: task.postpone_count || 0,
    verified_actions_count: verifiedPlan + verifiedUser,
    failed_actions_count: failedPlan + blockedUser,
    pending_actions_count: pendingPlan + pendingUser,
    deliverables_count: deliverablesCount,
    interruption_count: interruptions.length,
    latest_interruption: latestInterruption,
    recovery_next_action: task.recovery_next_action || null,
    recommendations: [...(task.recovery_recommendations || [])].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    ),
    history: [...(task.recovery_history || [])].sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    reminders_muted: Boolean(task.recovery_reminders_muted),
    dismissed_until: task.recovery_dismissed_until || null,
    updated_at: task.updated_at,
  };
}

function buildLocalRecoveryRecommendations(
  task: WorkflowTaskState,
  plan: AgentPlan | null,
  signals: RecoverySignal[],
  reason?: InterruptionReason | null,
  note?: string
): RecoveryRecommendation[] {
  const now = isoNow();
  const recs: RecoveryRecommendation[] = [];
  const failedStep = plan?.steps.find((s) => s.status === 'failed') || null;
  const pendingStep = plan?.steps.find((s) => s.status === 'proposed' || s.status === 'approved') || null;
  const openUserItem = (task.checklist_items || []).find((i) => i.actor_type === 'user' && i.status !== 'completed') || null;
  const verifiedCount =
    (plan ? plan.steps.filter((s) => s.status === 'verified').length : 0) +
    (task.checklist_items || []).filter((i) => i.actor_type === 'user' && i.status === 'completed').length;
  const latestInt = (task.interruptions || [])[(task.interruptions || []).length - 1];

  const primaryAction =
    failedStep?.title ||
    latestInt?.next_step_text ||
    openUserItem?.title ||
    pendingStep?.title ||
    task.analysis_summary?.first_action ||
    `Spend 5 minutes on the very next piece of "${task.task_text.slice(0, 60)}"`;

  // Priority 1: Retry failed action if one exists (Milestone 26 safe retry)
  if (failedStep) {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'retry_failed_action',
      title: `Retry failed action: ${failedStep.title}`,
      description: 'Re-run only this failed step with fresh output checks. Your earlier failure history and any verified deliverables stay untouched.',
      smallest_next_action: `Retry "${failedStep.title}" and confirm all verification checks pass.`,
      rationale: failedStep.error
        ? `Last failure reason: ${failedStep.error}`
        : 'An action failed verification and can be safely retried without restarting the task.',
      estimated_minutes: 5,
      target_step_id: failedStep.step_id,
      suggested_duration_min: 10,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  }

  // Reason-specific tailored suggestion
  if (reason === 'difficulty_understanding') {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'request_ai_help',
      title: 'Break down the confusing part first',
      description: 'Split just the remaining step into 2–3 plain-English mini-steps before starting a short sprint.',
      smallest_next_action: `Ask for a simpler explanation or example for: "${primaryAction}".`,
      rationale: 'You noted difficulty understanding the step — clarity removes friction faster than pushing through.',
      estimated_minutes: 5,
      suggested_duration_min: 10,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  } else if (reason === 'low_motivation' || reason === 'distraction' || signals.some((s) => s.type === 'repeatedly_postponed')) {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'smaller_action',
      title: 'Start with a low-pressure 5-minute starter',
      description: 'Ignore the rest of the task for now. Commit to just 5 minutes on one tiny piece to build momentum.',
      smallest_next_action: `Open what you need and work 5 minutes on: "${primaryAction}".`,
      rationale:
        reason === 'low_motivation'
          ? 'Lowering the starting bar makes it easy to restart without pressure.'
          : 'A short, single-target sprint reduces distraction and avoids overwhelm.',
      estimated_minutes: 5,
      suggested_duration_min: 5,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  } else if (reason === 'lack_of_time' || reason === 'unexpected_work' || signals.some((s) => s.type === 'deadline_overdue' || s.type === 'exceeded_duration')) {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'reschedule_remaining',
      title: 'Protect your progress & reschedule the remainder',
      description: 'Keep everything you already finished and pick a realistic new target date or split the work into smaller blocks.',
      smallest_next_action: `Choose a realistic new slot for "${primaryAction}".`,
      rationale:
        reason === 'unexpected_work'
          ? 'Interruptions happen. Setting a fresh window keeps your verified progress moving.'
          : 'Resetting the timeframe removes pressure while keeping completed work safe.',
      estimated_minutes: null,
      suggested_duration_min: 15,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  } else if (reason === 'technical_problem') {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'smaller_action',
      title: 'Unblock the technical issue in a 10-min check',
      description: 'Note the exact error or missing setup first, then tackle only the fix before resuming main work.',
      smallest_next_action: note
        ? `Resolve: ${note.slice(0, 120)}`
        : `Isolate the technical blocker affecting "${primaryAction}".`,
      rationale: 'You flagged a technical issue — isolating it prevents wasting focus time.',
      estimated_minutes: 10,
      suggested_duration_min: 10,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  }

  // Always offer Resume where you stopped if interrupted or pending work remains
  if (signals.some((s) => s.type === 'interrupted_sprint') || openUserItem || pendingStep) {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'resume_stopped',
      title: 'Resume right where you stopped',
      description:
        verifiedCount > 0
          ? `Your ${verifiedCount} verified action(s) remain saved. Launch a short Recovery Sprint on the next remaining step only.`
          : 'Pick up cleanly from your saved step without repeating anything.',
      smallest_next_action: primaryAction,
      rationale: latestInt
        ? `Preserved progress: ${latestInt.steps_completed}/${latestInt.steps_total} steps completed.`
        : 'Continuity is the fastest way back into flow.',
      estimated_minutes: 15,
      suggested_duration_min: 15,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  }

  // Review previous verified results when partial work exists
  if (verifiedCount > 0) {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'review_previous_results',
      title: `Review your ${verifiedCount} verified result${verifiedCount === 1 ? '' : 's'}`,
      description: 'Open Proof of Completion to inspect saved deliverables and confirm any remaining user-dependent items.',
      smallest_next_action: 'Open Proof of Completion and review pending items.',
      rationale: 'Seeing verified progress builds confidence and clarifies exactly what is left.',
      estimated_minutes: 3,
      suggested_duration_min: 5,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  }

  // Always offer at least 2 distinct, low-pressure options (e.g., break down or split sessions)
  if (recs.length < 2 && !recs.some((r) => r.type === 'request_ai_help')) {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'request_ai_help',
      title: 'Break the next step into smaller pieces',
      description: 'Split the remaining work into 2–3 tiny checkpoints so restarting feels easy.',
      smallest_next_action: `Split "${primaryAction}" into 2–3 tiny checkpoints.`,
      rationale: 'Smaller steps lower friction and keep momentum going.',
      estimated_minutes: null,
      suggested_duration_min: 10,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  }

  // Split into manageable sessions if still broad
  if (recs.length < 3 && (signals.some((s) => s.type === 'exceeded_duration') || task.analysis_summary?.complexity === 'high')) {
    recs.push({
      id: genId('rec'),
      task_id: task.task_id,
      type: 'split_sessions',
      title: 'Split remaining work into short sessions',
      description: 'Re-break the pending work into bite-sized 10–15 minute wins instead of one long block.',
      smallest_next_action: `Split "${primaryAction}" into 2–3 tiny checkpoints.`,
      rationale: 'Shorter sessions improve follow-through on complex tasks.',
      estimated_minutes: null,
      suggested_duration_min: 10,
      status: 'pending',
      source: 'local',
      created_at: now,
    });
  }

  return recs.slice(0, 4);
}

const VALID_REC_TYPES: RecoveryRecommendationType[] = [
  'resume_stopped',
  'smaller_action',
  'reschedule_remaining',
  'request_ai_help',
  'retry_failed_action',
  'review_previous_results',
  'split_sessions',
];

export async function generateRecoveryStrategy(
  userId: string,
  task: WorkflowTaskState,
  plan: AgentPlan | null,
  signals: RecoverySignal[],
  reason?: InterruptionReason | null,
  note?: string
): Promise<{ nextAction: string; recommendations: RecoveryRecommendation[]; source: 'sarvam' | 'local' }> {
  const localRecs = buildLocalRecoveryRecommendations(task, plan, signals, reason, note);
  const defaultNext = localRecs[0]?.smallest_next_action || task.analysis_summary?.first_action || task.task_text;

  if (!isSarvamConfigured()) {
    return { nextAction: defaultNext, recommendations: localRecs, source: 'local' };
  }

  const verifiedSteps = plan ? plan.steps.filter((s) => s.status === 'verified').map((s) => s.title) : [];
  const failedSteps = plan ? plan.steps.filter((s) => s.status === 'failed').map((s) => `${s.step_id}: ${s.title} (${s.error || 'failed'})`) : [];
  const pendingSteps = plan ? plan.steps.filter((s) => s.status === 'proposed' || s.status === 'approved').map((s) => s.title) : [];
  const confirmedUser = (task.checklist_items || []).filter((i) => i.actor_type === 'user' && i.status === 'completed').map((i) => i.title);
  const pendingUser = (task.checklist_items || []).filter((i) => i.actor_type === 'user' && i.status !== 'completed').map((i) => i.title);
  const interruptionsSummary = (task.interruptions || []).slice(-3).map((it) => ({
    reason: reasonLabel(it.reason),
    note: it.note || '',
    steps_completed: `${it.steps_completed}/${it.steps_total}`,
    elapsed_min: Math.round(it.elapsed_sec / 60),
  }));

  const timeRemainingInfo = task.due_at
    ? `Target deadline: ${task.due_at} (current time: ${isoNow()})`
    : 'No deadline set — do NOT invent one.';

  try {
    const result = await sarvamChatJson(
      {
        userId,
        temperature: 0.3,
        maxTokens: 1000,
        messages: [
          {
            role: 'system',
            content:
              'You are DoneSprint\'s calm, supportive Intelligent Recovery Agent. Help the user recover from interrupted, delayed, failed, or partially completed tasks WITHOUT blaming or overwhelming them. NEVER restart already verified work. NEVER fabricate timestamps or claim unverified actions are complete. Always return strict JSON only.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              task_objective: task.task_text,
              detected_signals: signals.map((s) => ({ type: s.type, title: s.title, detail: s.detail })),
              time_info: timeRemainingInfo,
              verified_plan_steps_keep_intact: verifiedSteps,
              failed_plan_steps: failedSteps,
              pending_plan_steps: pendingSteps,
              confirmed_user_actions: confirmedUser,
              pending_user_actions: pendingUser,
              recent_interruptions: interruptionsSummary,
              latest_stop_reason: reason ? reasonLabel(reason) : 'Not provided',
              user_note: note || '',
              required_json_schema: {
                smallest_next_action: 'One tiny concrete next step (1 sentence)',
                recommendations: [
                  {
                    type: VALID_REC_TYPES.join(' | '),
                    title: 'Short friendly title',
                    description: 'Encouraging 1-2 sentence explanation',
                    smallest_next_action: 'Exact next action',
                    rationale: 'Grounded in real task context above',
                    estimated_minutes: 'Integer 2-45, or null if unknown',
                    suggested_duration_min: 'Integer 5-45 for a recovery sprint',
                    target_step_id: 'Exact failed step_id only if type is retry_failed_action, else null',
                  },
                ],
              },
              instructions:
                'Return 2 to 4 distinct, practical recommendations prioritizing the smallest meaningful next action. Only set estimated_minutes when you have real context; otherwise null.',
            }),
          },
        ],
      },
      (obj) => {
        const rawRecs = Array.isArray(obj.recommendations) ? obj.recommendations : [];
        const parsedRecs: RecoveryRecommendation[] = [];
        const now = isoNow();
        for (const r of rawRecs.slice(0, 4)) {
          if (!r || typeof r !== 'object') continue;
          const rec = r as Record<string, unknown>;
          const rawType = String(rec.type || 'smaller_action') as RecoveryRecommendationType;
          const type = VALID_REC_TYPES.includes(rawType) ? rawType : 'smaller_action';
          const est = rec.estimated_minutes;
          const estNum = typeof est === 'number' && Number.isFinite(est) ? Math.max(2, Math.min(60, Math.round(est))) : null;
          const sugDur = rec.suggested_duration_min;
          const sugDurNum =
            typeof sugDur === 'number' && Number.isFinite(sugDur) ? Math.max(5, Math.min(45, Math.round(sugDur))) : 10;
          const targetId = typeof rec.target_step_id === 'string' && rec.target_step_id.trim() ? rec.target_step_id.trim() : null;
          const safeTargetId =
            type === 'retry_failed_action' && targetId && plan?.steps.some((s) => s.step_id === targetId && s.status === 'failed')
              ? targetId
              : null;

          parsedRecs.push({
            id: genId('rec'),
            task_id: task.task_id,
            type,
            title: String(rec.title || 'Next recovery step').slice(0, 120),
            description: String(rec.description || '').slice(0, 320),
            smallest_next_action: String(rec.smallest_next_action || obj.smallest_next_action || defaultNext).slice(0, 220),
            rationale: String(rec.rationale || '').slice(0, 240),
            estimated_minutes: estNum,
            suggested_duration_min: sugDurNum,
            target_step_id: safeTargetId,
            status: 'pending',
            source: 'sarvam',
            created_at: now,
          });
        }
        return {
          nextAction: String(obj.smallest_next_action || parsedRecs[0]?.smallest_next_action || defaultNext).slice(0, 220),
          recommendations: parsedRecs.length > 0 ? parsedRecs : localRecs,
        };
      }
    );

    return { ...result, source: 'sarvam' };
  } catch {
    // Graceful fallback if Sarvam API is unavailable or times out
    return { nextAction: defaultNext, recommendations: localRecs, source: 'local' };
  }
}

export interface AdaptiveBreakdownResult {
  summary: string;
  priority_next_action: string;
  steps: Array<{
    title: string;
    estimated_minutes: number | null;
    why: string;
  }>;
  preserved_verified_count: number;
  source: 'sarvam' | 'local';
}

/**
 * Reanalyzes ONLY remaining pending/failed work and breaks large actions into smaller steps.
 * NEVER modifies, resets, or restarts verified plan steps or deliverables.
 */
export async function generateAdaptiveBreakdown(
  userId: string,
  task: WorkflowTaskState,
  plan: AgentPlan | null,
  reason?: InterruptionReason | null,
  note?: string
): Promise<AdaptiveBreakdownResult> {
  const verifiedSteps = plan ? plan.steps.filter((s) => s.status === 'verified') : [];
  const confirmedUser = (task.checklist_items || []).filter((i) => i.actor_type === 'user' && i.status === 'completed');
  const preservedCount = verifiedSteps.length + confirmedUser.length;

  const remainingItems = [
    ...(plan ? plan.steps.filter((s) => s.status !== 'verified' && s.status !== 'rejected' && s.status !== 'skipped').map((s) => s.title) : []),
    ...(task.checklist_items || []).filter((i) => i.actor_type === 'user' && i.status !== 'completed').map((i) => i.title),
  ];
  const focusTarget = remainingItems[0] || task.analysis_summary?.first_action || task.task_text;

  const localResult: AdaptiveBreakdownResult = {
    summary:
      preservedCount > 0
        ? `Keeping your ${preservedCount} completed/verified item(s) intact. Here is a gentler breakdown of the remaining work.`
        : 'Here is a smaller, manageable breakdown so you can start without overwhelm.',
    priority_next_action: `Define the single smallest output for: "${focusTarget.slice(0, 90)}"`,
    steps: [
      {
        title: `Quick 2-minute check: list what "${focusTarget.slice(0, 55)}" needs to count as done`,
        estimated_minutes: 2,
        why: 'Removes ambiguity before spending energy.',
      },
      {
        title: `Produce a rough first pass on: "${focusTarget.slice(0, 60)}"`,
        estimated_minutes: 10,
        why: 'A rough working version beats waiting for perfection.',
      },
      {
        title: 'Verify your output and mark only what is genuinely complete',
        estimated_minutes: 5,
        why: 'Keeps your Proof of Completion honest and traceable.',
      },
    ],
    preserved_verified_count: preservedCount,
    source: 'local',
  };

  if (!isSarvamConfigured()) return localResult;

  try {
    const parsed = await sarvamChatJson(
      {
        userId,
        temperature: 0.25,
        maxTokens: 800,
        messages: [
          {
            role: 'system',
            content:
              'You break down ONLY the remaining unfinished work of a task into 2 to 4 tiny, realistic steps. NEVER include or restart already verified items. Return strict JSON only.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              task_objective: task.task_text,
              preserved_verified_items_do_not_repeat: [
                ...verifiedSteps.map((s) => s.title),
                ...confirmedUser.map((i) => i.title),
              ],
              remaining_items_to_break_down: remainingItems,
              interruption_reason: reason ? reasonLabel(reason) : 'Not specified',
              user_note: note || '',
              required_json_schema: {
                summary: '1 encouraging sentence noting preserved progress',
                priority_next_action: 'Most important single tiny next action',
                steps: [
                  {
                    title: 'Concrete small step (under 15 words)',
                    estimated_minutes: 'Integer 2-20, or null if not enough info',
                    why: 'Short practical reason',
                  },
                ],
              },
            }),
          },
        ],
      },
      (obj) => {
        const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
        const steps = rawSteps
          .slice(0, 4)
          .map((s) => {
            if (!s || typeof s !== 'object') return null;
            const item = s as Record<string, unknown>;
            const est = item.estimated_minutes;
            return {
              title: String(item.title || '').trim().slice(0, 140),
              estimated_minutes:
                typeof est === 'number' && Number.isFinite(est)
                  ? Math.max(2, Math.min(30, Math.round(est)))
                  : null,
              why: String(item.why || '').trim().slice(0, 160),
            };
          })
          .filter((x): x is { title: string; estimated_minutes: number | null; why: string } => Boolean(x && x.title));

        return {
          summary: String(obj.summary || localResult.summary).slice(0, 240),
          priority_next_action: String(obj.priority_next_action || steps[0]?.title || localResult.priority_next_action).slice(0, 200),
          steps: steps.length >= 2 ? steps : localResult.steps,
        };
      }
    );

    return {
      ...parsed,
      preserved_verified_count: preservedCount,
      source: 'sarvam',
    };
  } catch {
    return localResult;
  }
}

/**
 * Records a sprint interruption honestly on the task & Milestone 26 history without losing progress.
 */
export function recordTaskInterruption(
  task: WorkflowTaskState,
  sprint: ActiveSprint,
  reason?: InterruptionReason | null,
  note?: string
): TaskInterruption {
  ensureTaskRecoveryFields(task);
  const nowSec = Date.now() / 1000;
  const elapsedSec =
    sprint.final_elapsed_sec !== null && sprint.final_elapsed_sec !== undefined
      ? sprint.final_elapsed_sec
      : sprint.timer_started_epoch === null
        ? 0
        : Math.max(
            0,
            Math.round(
              (sprint.timer_status === 'paused' && sprint.paused_at_epoch ? sprint.paused_at_epoch : nowSec) -
                sprint.timer_started_epoch -
                sprint.total_paused_sec
            )
          );
  const nextStep = sprint.steps.find((s) => !s.is_completed);
  const interruption: TaskInterruption = {
    id: genId('int'),
    sprint_id: sprint.sprint_id,
    task_id: task.task_id,
    reason: reason ?? null,
    note: note?.trim() || undefined,
    elapsed_sec: Math.min(sprint.planned_duration_sec, elapsedSec),
    planned_sec: sprint.planned_duration_sec,
    steps_completed: sprint.steps.filter((s) => s.is_completed).length,
    steps_total: sprint.steps.length,
    steps_verified: sprint.steps.filter((s) => s.verification_status === 'verified').length,
    next_step_text: nextStep?.text,
    created_at: isoNow(),
  };

  task.interruptions!.push(interruption);
  if (task.interruptions!.length > 40) {
    task.interruptions = task.interruptions!.slice(-40);
  }
  task.recovery_status = 'needs_attention';
  task.recovery_dismissed_until = null; // Clear snooze when a fresh interruption happens
  task.updated_at = interruption.created_at;

  const reasonText = reason ? ` (${reasonLabel(reason)})` : '';
  recordRecoveryEvent(task, {
    event_type: 'interruption_recorded',
    summary: `Focus session paused with ${interruption.steps_completed}/${interruption.steps_total} steps completed${reasonText}.`,
    reason: reason ?? null,
    detail: interruption.note || (nextStep ? `Next saved step: ${nextStep.text}` : undefined),
    dedupe_key: `interrupt:${sprint.sprint_id}:${Math.floor(Date.parse(interruption.created_at) / 15000)}`,
    related_sprint_id: sprint.sprint_id,
    timestamp: interruption.created_at,
  });

  // Also link directly into Milestone 26 Execution History so both timelines stay consistent
  recordHistoryEvent(
    task,
    'recovery_interrupted',
    `Focus session interrupted (${interruption.steps_completed}/${interruption.steps_total} steps saved)${reasonText}.`,
    sprint.sprint_id,
    'Focus Sprint',
    interruption.created_at
  );

  return interruption;
}
