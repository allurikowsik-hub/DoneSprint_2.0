import crypto from 'node:crypto';
import type {
  AgentPlan,
  AgentPlanStep,
  ArtifactFile,
  CompletionReport,
  CompletionReportActionSummary,
  CompletionReportDeliverable,
  EvidenceItem,
  EvidenceSource,
  EvidenceStatus,
  EvidenceType,
  ExecutionEventType,
  ExecutionHistoryEvent,
  ExecutionPhase,
  FinalOutcomeStatus,
  WorkflowTaskState,
} from '../src/shared/models.js';
import { verifyArtifactOutput } from './verifiers.js';

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function isoNow(): string {
  return new Date().toISOString();
}

export function ensureTaskTrackingArrays(task: WorkflowTaskState): void {
  if (!Array.isArray(task.evidence_items)) task.evidence_items = [];
  if (!Array.isArray(task.execution_history)) task.execution_history = [];
  if (!task.completion_phase) task.completion_phase = 'PLANNED';
  if (!task.final_outcome_status) task.final_outcome_status = 'in_progress';
}

export function recordHistoryEvent(
  task: WorkflowTaskState,
  eventType: ExecutionEventType,
  summary: string,
  actionId?: string | null,
  actionTitle?: string | null,
  timestamp = isoNow()
): ExecutionHistoryEvent {
  ensureTaskTrackingArrays(task);
  const event: ExecutionHistoryEvent = {
    id: genId('evt'),
    task_id: task.task_id,
    action_id: actionId ?? null,
    action_title: actionTitle ?? null,
    event_type: eventType,
    summary,
    timestamp,
  };
  task.execution_history!.push(event);
  return event;
}

export function recordEvidenceItem(
  task: WorkflowTaskState,
  params: {
    action_id: string;
    action_title: string;
    type: EvidenceType;
    source: EvidenceSource;
    status: EvidenceStatus;
    description: string;
    details?: string[];
    artifact_id?: string | null;
    filename?: string | null;
    companion_ics_filename?: string | null;
    created_at?: string;
  }
): EvidenceItem {
  ensureTaskTrackingArrays(task);
  const item: EvidenceItem = {
    id: genId('evd'),
    task_id: task.task_id,
    action_id: params.action_id,
    action_title: params.action_title,
    type: params.type,
    source: params.source,
    status: params.status,
    description: params.description,
    details: params.details,
    artifact_id: params.artifact_id ?? null,
    filename: params.filename ?? null,
    companion_ics_filename: params.companion_ics_filename ?? null,
    created_at: params.created_at || isoNow(),
  };
  task.evidence_items!.unshift(item);
  return item;
}

/**
 * Authoritative transition guard: prevents invalid jumps such as
 * PLANNED -> VERIFIED without executed steps and passing evidence.
 */
export function canTransitionPhase(
  from: ExecutionPhase,
  to: ExecutionPhase,
  evidence: { hasExecutedAction: boolean; allRequiredVerified: boolean; openUserItems: boolean }
): { allowed: boolean; reason: string } {
  if (from === to) return { allowed: true, reason: '' };
  if (to === 'PLANNED') return { allowed: true, reason: '' };
  if (to === 'EXECUTED') {
    if (!evidence.hasExecutedAction) {
      return { allowed: false, reason: 'At least one approved action must run before marking a task Executed.' };
    }
    return { allowed: true, reason: '' };
  }
  if (to === 'VERIFIED') {
    if (!evidence.hasExecutedAction) {
      return { allowed: false, reason: 'Cannot jump directly from Planned to Verified without executing actions.' };
    }
    if (!evidence.allRequiredVerified) {
      return { allowed: false, reason: 'All required actions must pass verification checks with real evidence first.' };
    }
    if (evidence.openUserItems) {
      return { allowed: false, reason: 'User-dependent actions still need your confirmation before Verified status.' };
    }
    return { allowed: true, reason: '' };
  }
  return { allowed: false, reason: 'Invalid state transition.' };
}

/**
 * Computes PLANNED | EXECUTED | VERIFIED and final_outcome_status
 * strictly from real step statuses, actual artifact existence, verification results,
 * and explicit user confirmations. Never trusts AI self-claims.
 */
export function computeTaskCompletionState(
  task: WorkflowTaskState,
  plan: AgentPlan | null,
  artifacts: Map<string, ArtifactFile>
): { phase: ExecutionPhase; finalStatus: FinalOutcomeStatus } {
  if (!plan || plan.steps.length === 0) {
    return { phase: 'PLANNED', finalStatus: 'in_progress' };
  }

  const executedSteps = plan.steps.filter(
    (s) => s.executed_at || s.status === 'verified' || s.status === 'failed' || Boolean(s.artifact_id)
  );
  const hasExecutedAction = executedSteps.length > 0;

  // Validate every claimed verified step still has real, accessible evidence
  const activeSteps = plan.steps.filter((s) => s.status !== 'rejected' && s.status !== 'skipped');
  const allRejected = plan.steps.every((s) => s.status === 'rejected');
  const anyFailed = plan.steps.some((s) => s.status === 'failed');
  const anyApprovedWaiting = plan.steps.some((s) => s.status === 'approved');
  const anyProposed = plan.steps.some((s) => s.requires_approval && s.status === 'proposed');

  if (allRejected) {
    return { phase: 'PLANNED', finalStatus: 'failed' };
  }

  if (!hasExecutedAction) {
    return { phase: 'PLANNED', finalStatus: 'in_progress' };
  }

  const allActiveVerifiedWithEvidence =
    activeSteps.length > 0 &&
    activeSteps.every((s) => {
      if (s.status !== 'verified') return false;
      if (!s.verification || !s.verification.verified) return false;
      if (s.artifact_id) {
        const art = artifacts.get(s.artifact_id);
        if (!art || !art.content || art.content.trim().length === 0) return false;
      }
      return true;
    });

  const userItems = (task.checklist_items || []).filter((i) => i.actor_type === 'user');
  const openUserItems = userItems.some((i) => i.status !== 'completed');

  if (allActiveVerifiedWithEvidence && !anyApprovedWaiting && !anyProposed) {
    if (openUserItems) {
      return { phase: 'EXECUTED', finalStatus: 'needs_user_confirmation' };
    }
    return { phase: 'VERIFIED', finalStatus: 'verified_completed' };
  }

  if (!anyApprovedWaiting && !anyProposed && anyFailed) {
    const anyVerified = plan.steps.some((s) => s.status === 'verified' && s.verification?.verified);
    return {
      phase: 'EXECUTED',
      finalStatus: anyVerified ? 'partially_completed' : 'failed',
    };
  }

  return { phase: 'EXECUTED', finalStatus: 'in_progress' };
}

/**
 * Re-validates an executed step's deliverable file existence and structural checks live.
 * Used when generating reports or clicking "Re-verify Evidence".
 */
export function revalidateStepEvidence(
  task: WorkflowTaskState,
  step: AgentPlanStep,
  artifacts: Map<string, ArtifactFile>
): { passed: boolean; details: string[] } {
  const details: string[] = [];
  if (!step.artifact_id) {
    return {
      passed: false,
      details: ['No generated output file is linked to this action.'],
    };
  }
  const artifact = artifacts.get(step.artifact_id);
  if (!artifact) {
    step.status = 'failed';
    step.verified_at = null;
    step.error = 'Deliverable file is missing or no longer accessible.';
    step.verification = {
      verified: false,
      checks: [{ name: 'artifact_accessible', passed: false, detail: 'Deliverable file could not be found in storage.' }],
      summary: '0/1 checks passed — deliverable file missing.',
    };
    details.push('Deliverable file missing from workspace storage.');
    return { passed: false, details };
  }

  const contentBytes = Buffer.byteLength(artifact.content || '', 'utf8');
  details.push(`File accessible: ${artifact.filename} (${contentBytes} bytes)`);
  if (artifact.companion_ics_filename) {
    const icsBytes = Buffer.byteLength(artifact.companion_ics_content || '', 'utf8');
    details.push(`Calendar file accessible: ${artifact.companion_ics_filename} (${icsBytes} bytes)`);
  }

  const result = verifyArtifactOutput(
    step.tool_name,
    artifact.filename,
    artifact.content,
    step.arguments,
    artifact.companion_ics_content
  );
  step.verification = result;
  step.updated_at = isoNow();
  if (result.verified) {
    step.status = 'verified';
    step.verified_at = step.verified_at || isoNow();
    step.error = null;
  } else {
    step.status = 'failed';
    step.verified_at = null;
    step.error = result.summary;
  }
  details.push(...result.checks.map((c) => `${c.passed ? 'PASS' : 'FAIL'}: ${c.detail}`));
  return { passed: result.verified, details };
}

/**
 * Records full execution + artifact + validation evidence for a step attempt.
 */
export function recordStepExecutionEvidence(
  task: WorkflowTaskState,
  step: AgentPlanStep,
  artifact: ArtifactFile | null,
  isRetry: boolean
): void {
  const ts = step.executed_at || isoNow();
  const attempt = step.attempt_count || 1;
  const label = isRetry ? `Retry #${attempt}` : `Run #${attempt}`;

  if (isRetry) {
    recordHistoryEvent(
      task,
      'action_retried',
      `${label} started for "${step.title}".`,
      step.step_id,
      step.title,
      ts
    );
  }

  if (artifact) {
    const sizeBytes = Buffer.byteLength(artifact.content || '', 'utf8');
    recordEvidenceItem(task, {
      action_id: step.step_id,
      action_title: step.title,
      type: isRetry ? 'retry_attempt' : 'tool_execution',
      source: 'system_verified',
      status: 'recorded',
      description: `${label} completed using ${step.tool_name.replace(/_/g, ' ')}.`,
      details: [`Executed at ${new Date(ts).toLocaleTimeString()}`, `Output size: ${sizeBytes} bytes`],
      created_at: ts,
    });

    recordEvidenceItem(task, {
      action_id: step.step_id,
      action_title: step.title,
      type: 'generated_file',
      source: 'system_verified',
      status: sizeBytes > 0 ? 'verified' : 'failed',
      description:
        sizeBytes > 0
          ? `Generated file "${artifact.filename}" (${sizeBytes} bytes)${
              artifact.companion_ics_filename ? ` and calendar "${artifact.companion_ics_filename}"` : ''
            }.`
          : `Generated file "${artifact.filename}" is empty.`,
      artifact_id: artifact.id,
      filename: artifact.filename,
      companion_ics_filename: artifact.companion_ics_filename || null,
      created_at: artifact.created_at,
    });

    recordHistoryEvent(
      task,
      'action_executed',
      `${label} generated "${artifact.filename}" for "${step.title}".`,
      step.step_id,
      step.title,
      artifact.created_at
    );
  } else {
    recordEvidenceItem(task, {
      action_id: step.step_id,
      action_title: step.title,
      type: isRetry ? 'retry_attempt' : 'tool_execution',
      source: 'system_verified',
      status: 'failed',
      description: `${label} failed for "${step.title}": ${step.error || 'Execution error.'}`,
      created_at: ts,
    });

    recordHistoryEvent(
      task,
      'verification_failed',
      `${label} failed for "${step.title}": ${step.error || 'Execution error.'}`,
      step.step_id,
      step.title,
      ts
    );
    return;
  }

  if (step.verification) {
    const passed = step.verification.verified;
    recordEvidenceItem(task, {
      action_id: step.step_id,
      action_title: step.title,
      type: 'output_validation',
      source: 'system_verified',
      status: passed ? 'verified' : 'failed',
      description: step.verification.summary,
      details: step.verification.checks.map((c) => `${c.passed ? 'PASS' : 'FAIL'} — ${c.detail}`),
      artifact_id: artifact.id,
      filename: artifact.filename,
      created_at: isoNow(),
    });

    recordHistoryEvent(
      task,
      passed ? 'verification_passed' : 'verification_failed',
      passed
        ? `"${step.title}" passed all verification checks (${step.verification.summary}).`
        : `"${step.title}" failed verification (${step.verification.summary}).`,
      step.step_id,
      step.title,
      isoNow()
    );
  }
}

export function buildCompletionReport(
  task: WorkflowTaskState,
  plan: AgentPlan | null,
  artifacts: Map<string, ArtifactFile>
): CompletionReport {
  ensureTaskTrackingArrays(task);
  const { phase, finalStatus } = computeTaskCompletionState(task, plan, artifacts);
  const actions: CompletionReportActionSummary[] = [];
  const deliverables: CompletionReportDeliverable[] = [];

  let totalPlanned = 0;
  let executed = 0;
  let verifiedSystem = 0;
  let verifiedUser = 0;
  let failed = 0;
  let pending = 0;
  let skippedOrRejected = 0;

  if (plan) {
    for (const step of plan.steps) {
      totalPlanned += 1;
      const hasRun = Boolean(step.executed_at || step.status === 'verified' || step.status === 'failed' || step.artifact_id);
      if (hasRun) executed += 1;

      const art = step.artifact_id ? artifacts.get(step.artifact_id) || null : null;
      const artAccessible = Boolean(art && art.content && art.content.trim().length > 0);
      const isVerified = step.status === 'verified' && Boolean(step.verification?.verified) && (!step.artifact_id || artAccessible);

      let bucket: CompletionReportActionSummary['bucket'] = 'planned';
      let statusLabel = 'Planned';
      if (step.status === 'rejected') {
        bucket = 'rejected';
        statusLabel = 'Rejected';
        skippedOrRejected += 1;
      } else if (step.status === 'skipped') {
        bucket = 'skipped';
        statusLabel = 'Skipped';
        skippedOrRejected += 1;
      } else if (isVerified) {
        bucket = 'verified';
        statusLabel = 'System Verified';
        verifiedSystem += 1;
      } else if (step.status === 'failed') {
        bucket = 'failed';
        statusLabel = 'Verification Failed';
        failed += 1;
      } else if (step.status === 'approved') {
        bucket = 'pending';
        statusLabel = 'Approved — Waiting to Run';
        pending += 1;
      } else if (step.status === 'running') {
        bucket = 'executed';
        statusLabel = 'Running';
        pending += 1;
      } else {
        bucket = 'planned';
        statusLabel = 'Planned — Needs Approval';
        pending += 1;
      }

      actions.push({
        id: step.step_id,
        title: step.title,
        actor_type: 'agent',
        bucket,
        status_label: statusLabel,
        tool_name: step.tool_name,
        reason: step.error || (step.status === 'rejected' ? 'Rejected during approval review.' : null),
        executed_at: step.executed_at || null,
        verified_at: isVerified ? step.verified_at || step.updated_at : null,
        attempt_count: step.attempt_count || (hasRun ? 1 : 0),
        source: isVerified ? 'system_verified' : 'pending',
        evidence_note: step.verification?.summary || '',
      });

      if (step.artifact_id && step.filename) {
        deliverables.push({
          artifact_id: step.artifact_id,
          filename: step.filename,
          title: art?.title || step.title,
          tool_name: step.tool_name,
          accessible: artAccessible,
          size_bytes: art ? Buffer.byteLength(art.content || '', 'utf8') : 0,
          companion_ics_filename: art?.companion_ics_filename || step.companion_ics_filename || null,
          created_at: art?.created_at || step.executed_at || step.updated_at,
          verification_passed: isVerified,
        });
      }
    }
  }

  for (const item of task.checklist_items || []) {
    if (item.actor_type !== 'user') continue;
    totalPlanned += 1;
    const confirmed = item.status === 'completed';
    if (confirmed) {
      executed += 1;
      verifiedUser += 1;
    } else if (item.status === 'blocked') {
      failed += 1;
    } else {
      pending += 1;
    }
    actions.push({
      id: item.item_id,
      title: item.title,
      actor_type: 'user',
      bucket: confirmed ? 'verified' : item.status === 'blocked' ? 'failed' : 'pending',
      status_label: confirmed
        ? 'User Confirmed'
        : item.status === 'blocked'
          ? 'Blocked'
          : item.status === 'in_progress'
            ? 'In Progress'
            : 'Pending User Action',
      verified_at: confirmed ? item.confirmed_at || item.updated_at : null,
      attempt_count: confirmed ? 1 : 0,
      source: confirmed ? 'user_confirmed' : 'pending',
      evidence_note: item.evidence || '',
    });
  }

  const totalVerified = verifiedSystem + verifiedUser;
  const summaryText =
    finalStatus === 'verified_completed'
      ? `Verified complete: ${verifiedSystem} system-verified and ${verifiedUser} user-confirmed actions backed by evidence.`
      : finalStatus === 'needs_user_confirmation'
        ? `Executed and checked by the system. ${pending} user action(s) still need your confirmation before marking this task Verified.`
        : finalStatus === 'partially_completed'
          ? `Partially completed: ${totalVerified} verified, ${failed} failed, ${pending} pending out of ${totalPlanned} total actions.`
          : finalStatus === 'failed'
            ? `Execution needs attention: ${failed} action(s) failed or were rejected.`
            : phase === 'EXECUTED'
              ? `Executed ${executed} action(s) so far; verification is still in progress.`
              : `Planned ${totalPlanned} action(s). Nothing has been executed or verified yet.`;

  return {
    task_id: task.task_id,
    original_task: task.task_text,
    plan_summary: plan?.summary || 'No execution plan generated yet.',
    completion_phase: phase,
    final_status: finalStatus,
    is_finalized: Boolean(task.finalized_at),
    finalized_at: task.finalized_at || null,
    counts: {
      total_planned: totalPlanned,
      executed,
      verified_system: verifiedSystem,
      verified_user: verifiedUser,
      failed,
      pending,
      skipped_or_rejected: skippedOrRejected,
    },
    actions,
    deliverables,
    evidence: [...(task.evidence_items || [])],
    history: [...(task.execution_history || [])].sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    summary_text: summaryText,
    generated_at: isoNow(),
  };
}
