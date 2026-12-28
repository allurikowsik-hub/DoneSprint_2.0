import assert from 'node:assert/strict';
import type { ActiveSprint, AgentPlan, ArtifactFile, SprintHistoryRecord, WorkflowTaskState } from '../src/shared/models.js';
import {
  DEFAULT_RECOVERY_PREFERENCES,
  buildRecoveryCandidate,
  detectRecoverySignals,
  generateAdaptiveBreakdown,
  generateRecoveryStrategy,
  recordRecoveryEvent,
  recordTaskInterruption,
} from '../server/recovery.js';
import {
  computeTaskCompletionState,
  recordStepExecutionEvidence,
} from '../server/completion.js';
import { verifyArtifactOutput } from '../server/verifiers.js';

function makeTask(id: string, text: string, overrides?: Partial<WorkflowTaskState>): WorkflowTaskState {
  const now = new Date().toISOString();
  return {
    task_id: id,
    task_text: text,
    task_context: '',
    intake_source: 'text',
    source_reference: '',
    task_submitted: true,
    analysis_summary: {
      task_summary: text,
      complexity: 'medium',
      detected_blocker: 'Overwhelming task',
      blocker_explanation: 'Needs a smaller first step.',
      confidence_level: 85,
      confidence_label: 'high',
      recommended_intervention: 'Start with the smallest step.',
      missing_information: [],
      action_steps: ['Draft outline', 'Polish deliverable'],
      first_action: 'Write 3 bullet points',
      estimated_time: '30m',
      success_criteria: 'Verified deliverable and completed sprint',
      suggested_action_tool: 'create_document',
    },
    analysis_version: 1,
    analysis_confirmed: true,
    analysis_confirmed_at: now,
    plan_id: `plan_${id}`,
    plan_analysis_version: 1,
    plan_exists: true,
    approvals_complete: true,
    execution_status: 'awaiting_execution',
    execution_completed: false,
    checklist_items: [],
    contract_status: 'executing',
    linked_sprint_id: null,
    workflow_completed: false,
    current_stage: 'execution',
    stale_notice: '',
    evidence_items: [],
    execution_history: [],
    due_at: null,
    planned_duration_minutes: 30,
    postpone_count: 0,
    recovery_status: 'none',
    interruptions: [],
    recovery_recommendations: [],
    recovery_history: [],
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makePlan(task: WorkflowTaskState, steps: AgentPlan['steps']): AgentPlan {
  const now = new Date().toISOString();
  return {
    plan_id: task.plan_id!,
    task_id: task.task_id,
    goal: task.task_text,
    summary: 'Plan for recovery test',
    status: 'partially_completed',
    steps,
    created_at: now,
    updated_at: now,
  };
}

function makeSprint(task: WorkflowTaskState, overrides?: Partial<ActiveSprint>): ActiveSprint {
  const now = new Date().toISOString();
  return {
    sprint_id: `spr_${task.task_id}`,
    task_id: task.task_id,
    task_name: task.task_text,
    detected_blocker: 'Overwhelming task',
    sprint_objective: 'Finish next piece',
    distraction_rule: 'One step at a time',
    success_criteria: 'Progress recorded',
    steps: [
      { id: 'st_1', text: 'Write outline', is_completed: true, verification_status: 'verified', proof_attempts: [] },
      { id: 'st_2', text: 'Draft section 1', is_completed: false, verification_status: 'unverified', proof_attempts: [] },
    ],
    planned_duration_sec: 900,
    timer_status: 'paused',
    timer_started_epoch: Math.floor(Date.now() / 1000) - 300,
    paused_at_epoch: Math.floor(Date.now() / 1000),
    total_paused_sec: 0,
    final_remaining_sec: null,
    final_elapsed_sec: null,
    awaiting_reflection: false,
    finalized: false,
    source: 'ai',
    verification_mode: 'strict',
    coach_messages: [],
    created_at: now,
    ...overrides,
  };
}

function validDoc(title: string): string {
  return [
    `# ${title}`,
    '',
    '## Overview',
    '- Concrete step one with measurable outcome.',
    '- Concrete step two with clear deadline.',
    '- Concrete step three with review checkpoint.',
    '',
    '## Action Checklist',
    '1. Complete draft section with real examples.',
    '2. Review structure and clarity.',
    '3. Finalize and verify output.',
  ].join('\n');
}

async function run() {
  const nowMs = Date.now();
  const artifacts = new Map<string, ArtifactFile>();

  // Scenario 1: User interrupts an active focus session (optional reason, progress preserved, dual M26 + M27 history)
  {
    const task = makeTask('r1', 'Prepare architecture presentation');
    const sprint = makeSprint(task);
    const interruption = recordTaskInterruption(task, sprint, 'unexpected_work', 'Urgent team call');
    assert.equal(interruption.steps_completed, 1);
    assert.equal(interruption.steps_verified, 1);
    assert.equal(interruption.reason, 'unexpected_work');
    assert.equal(task.interruptions?.length, 1);
    assert.equal(task.recovery_status, 'needs_attention');
    assert.equal(task.recovery_history?.some((e) => e.event_type === 'interruption_recorded'), true);
    assert.equal(task.execution_history?.some((e) => e.event_type === 'recovery_interrupted'), true);

    // Optional reason (null) must also succeed without forcing an answer
    const int2 = recordTaskInterruption(task, { ...sprint, sprint_id: 'spr_r1_b' }, null);
    assert.equal(int2.reason, null);

    // Dedupe prevents duplicate recovery events for identical dedupe_key
    const dup = recordRecoveryEvent(task, {
      event_type: 'interruption_recorded',
      summary: 'Duplicate test',
      dedupe_key: task.recovery_history![0].dedupe_key,
    });
    assert.equal(dup, null, 'Duplicate dedupe_key must be prevented');
    console.log('PASS Scenario 1: Active focus session interrupted safely with optional reason & dedupe');
  }

  // Scenario 2: User abandons an incomplete task (flagged only after threshold, NEVER short inactivity)
  {
    const recentTask = makeTask('r2a', 'Recent task with 10 min pause', {
      updated_at: new Date(nowMs - 10 * 60 * 1000).toISOString(),
    });
    const recentSignals = detectRecoverySignals(recentTask, null, artifacts, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(recentSignals.some((s) => s.type === 'abandoned_task'), false, 'Short inactivity must NOT be flagged as abandoned');

    const staleTask = makeTask('r2b', 'Old incomplete task', {
      updated_at: new Date(nowMs - 30 * 3600 * 1000).toISOString(),
    });
    const staleSignals = detectRecoverySignals(staleTask, null, artifacts, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(staleSignals.some((s) => s.type === 'abandoned_task'), true, 'Task inactive >= 24h must trigger abandoned_task signal');
    console.log('PASS Scenario 2: Abandoned detection respects threshold & ignores short breaks');
  }

  // Scenario 3: User misses a task deadline (overdue + approaching)
  {
    const overdueTask = makeTask('r3a', 'Submit capstone proposal', {
      due_at: new Date(nowMs - 4 * 3600 * 1000).toISOString(),
    });
    const overdueSignals = detectRecoverySignals(overdueTask, null, artifacts, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(overdueSignals.some((s) => s.type === 'deadline_overdue'), true);

    const soonTask = makeTask('r3b', 'Review exam flashcards', {
      due_at: new Date(nowMs + 5 * 3600 * 1000).toISOString(),
    });
    const soonSignals = detectRecoverySignals(soonTask, null, artifacts, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(soonSignals.some((s) => s.type === 'deadline_approaching'), true);
    console.log('PASS Scenario 3: Overdue and approaching deadlines detected accurately');
  }

  // Scenario 4: Task execution fails -> detected with retry recommendation
  {
    const task = makeTask('r4', 'Generate release notes');
    const plan = makePlan(task, [
      {
        step_id: 's_fail',
        title: 'Build release notes doc',
        tool_name: 'create_document',
        rationale: 'Ship update',
        arguments: { title: 'Release Notes' },
        depends_on: [],
        requires_approval: true,
        status: 'failed',
        input_hash: 'h1',
        approved_hash: 'h1',
        error: 'Validation failed: stub content',
        executed_at: new Date().toISOString(),
        attempt_count: 1,
        updated_at: new Date().toISOString(),
      },
    ]);
    const signals = detectRecoverySignals(task, plan, artifacts, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(signals.some((s) => s.type === 'failed_action'), true);

    const strategy = await generateRecoveryStrategy('test_rcv_user', task, plan, signals, 'technical_problem');
    assert.ok(strategy.recommendations.some((r) => r.type === 'retry_failed_action' && r.target_step_id === 's_fail'));
    console.log('PASS Scenario 4: Failed action detected and targeted retry recommended');
  }

  // Scenario 5: Task is partially completed (verified + pending/failed)
  {
    const task = makeTask('r5', 'Write project docs and checklist');
    const content = validDoc('Architecture Doc');
    const check = verifyArtifactOutput('create_document', 'arch.md', content, { title: 'Architecture Doc' });
    const art: ArtifactFile = {
      id: 'art_r5',
      filename: 'arch.md',
      title: 'Architecture Doc',
      tool_name: 'create_document',
      mime_type: 'text/markdown',
      content,
      created_at: new Date().toISOString(),
    };
    const artMap = new Map([[art.id, art]]);
    const plan = makePlan(task, [
      {
        step_id: 's_ok',
        title: 'Draft architecture doc',
        tool_name: 'create_document',
        rationale: 'Doc',
        arguments: { title: 'Architecture Doc' },
        depends_on: [],
        requires_approval: true,
        status: 'verified',
        input_hash: 'h1',
        approved_hash: 'h1',
        artifact_id: art.id,
        filename: art.filename,
        verification: check,
        executed_at: art.created_at,
        verified_at: art.created_at,
        attempt_count: 1,
        updated_at: art.created_at,
      },
      {
        step_id: 's_bad',
        title: 'Generate checklist',
        tool_name: 'execute_checklist',
        rationale: 'Track user steps',
        arguments: { task_title: 'Checklist', items: 'Step 1, Step 2' },
        depends_on: [],
        requires_approval: true,
        status: 'failed',
        input_hash: 'h2',
        approved_hash: 'h2',
        error: 'Incomplete output',
        executed_at: art.created_at,
        attempt_count: 1,
        updated_at: art.created_at,
      },
    ]);
    const cand = buildRecoveryCandidate(task, plan, artMap, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(cand.completion_phase, 'EXECUTED');
    assert.equal(cand.final_outcome_status, 'partially_completed');
    assert.equal(cand.verified_actions_count, 1);
    assert.equal(cand.failed_actions_count, 1);
    assert.equal(cand.deliverables_count, 1);
    assert.equal(cand.signals.some((s) => s.type === 'partially_completed'), true);
    console.log('PASS Scenario 5: Partially completed task surfaced with exact Milestone 26 counts');
  }

  // Scenario 6 & 7: User accepts / rejects a recovery recommendation without falsely marking task complete
  {
    const task = makeTask('r6', 'Finish slide deck outline', {
      postpone_count: 2,
    });
    const signals = detectRecoverySignals(task, null, artifacts, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(signals.some((s) => s.type === 'repeatedly_postponed'), true);
    const strategy = await generateRecoveryStrategy('test_rcv_user', task, null, signals, 'low_motivation');
    assert.ok(strategy.recommendations.length >= 2);
    const [first, second] = strategy.recommendations;

    // Accept first
    first.status = 'accepted';
    first.decided_at = new Date().toISOString();
    task.recovery_status = 'recovering';
    recordRecoveryEvent(task, { event_type: 'suggestion_accepted', summary: `Accepted ${first.title}` });
    assert.equal(task.workflow_completed, false, 'Accepting a recovery recommendation must never falsely complete the task');

    // Reject second
    second.status = 'rejected';
    second.decided_at = new Date().toISOString();
    recordRecoveryEvent(task, { event_type: 'suggestion_rejected', summary: `Rejected ${second.title}` });
    assert.equal(task.recovery_history?.some((e) => e.event_type === 'suggestion_accepted'), true);
    assert.equal(task.recovery_history?.some((e) => e.event_type === 'suggestion_rejected'), true);
    console.log('PASS Scenario 6 & 7: Accept and reject decisions logged safely without false completion');
  }

  // Scenario 8: User resumes an interrupted task & exceeded planned duration check
  {
    const task = makeTask('r8', 'Refactor API validation', {
      planned_duration_minutes: 20,
    });
    const sprints: SprintHistoryRecord[] = [
      {
        sprint_id: 'sp_r8_1',
        task_id: task.task_id,
        task_name: task.task_text,
        detected_blocker: 'Overwhelming task',
        planned_duration_sec: 1200,
        actual_duration_sec: 1500, // 25 min > 20 min planned
        steps_completed: 1,
        steps_verified: 1,
        steps_self_checked: 0,
        steps_total: 3,
        verification_mode: 'strict',
        outcome: 'Need more time',
        reflection: 'Ran longer than expected',
        source: 'ai',
        created_at: new Date().toISOString(),
      },
    ];
    const signals = detectRecoverySignals(task, null, artifacts, sprints, null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(signals.some((s) => s.type === 'exceeded_duration'), true);

    recordRecoveryEvent(task, {
      event_type: 'sprint_resumed',
      summary: 'Started 10-min Recovery Sprint.',
      related_sprint_id: 'sp_r8_2',
    });
    const cand = buildRecoveryCandidate(task, null, artifacts, sprints, null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(cand.focused_minutes, 25);
    assert.equal(cand.history.some((e) => e.event_type === 'sprint_resumed'), true);
    console.log('PASS Scenario 8: Resumed task & exceeded duration tracked accurately');
  }

  // Scenario 9: User retries a failed action -> creates new evidence, re-verifies, preserves prior failure history
  {
    const task = makeTask('r9', 'Create launch plan');
    const localArts = new Map<string, ArtifactFile>();
    const plan = makePlan(task, [
      {
        step_id: 's_retry',
        title: 'Generate launch plan',
        tool_name: 'create_document',
        rationale: 'Launch',
        arguments: { title: 'Launch Plan' },
        depends_on: [],
        requires_approval: true,
        status: 'failed',
        input_hash: 'h1',
        approved_hash: 'h1',
        error: 'Initial generation failed',
        executed_at: new Date().toISOString(),
        attempt_count: 1,
        updated_at: new Date().toISOString(),
      },
    ]);
    recordStepExecutionEvidence(task, plan.steps[0], null, false);
    assert.equal(computeTaskCompletionState(task, plan, localArts).finalStatus, 'failed');

    // Retry passes verification
    const good = validDoc('Launch Plan');
    const ver = verifyArtifactOutput('create_document', 'launch.md', good, { title: 'Launch Plan' });
    const art: ArtifactFile = {
      id: 'art_r9',
      filename: 'launch.md',
      title: 'Launch Plan',
      tool_name: 'create_document',
      mime_type: 'text/markdown',
      content: good,
      created_at: new Date().toISOString(),
    };
    localArts.set(art.id, art);
    plan.steps[0].attempt_count = 2;
    plan.steps[0].artifact_id = art.id;
    plan.steps[0].filename = art.filename;
    plan.steps[0].verification = ver;
    plan.steps[0].status = 'verified';
    plan.steps[0].error = null;
    plan.steps[0].verified_at = art.created_at;
    recordStepExecutionEvidence(task, plan.steps[0], art, true);
    recordRecoveryEvent(task, {
      event_type: 'action_recovered',
      summary: 'Retried failed action and passed verification.',
      related_action_id: 's_retry',
    });

    assert.equal(computeTaskCompletionState(task, plan, localArts).phase, 'VERIFIED');
    assert.equal(task.execution_history?.some((e) => e.event_type === 'verification_failed'), true, 'Prior failure must be retained');
    assert.equal(task.execution_history?.some((e) => e.event_type === 'verification_passed'), true);
    assert.equal(task.recovery_history?.some((e) => e.event_type === 'action_recovered'), true);
    console.log('PASS Scenario 9: Retry creates new evidence & preserves prior failure history');
  }

  // Scenario 10: Recovery & adaptive breakdown on task with already-verified actions leaves them untouched
  {
    const task = makeTask('r10', 'Complete interview prep pack');
    const good = validDoc('Interview Prep');
    const ver = verifyArtifactOutput('create_document', 'prep.md', good, { title: 'Interview Prep' });
    const art: ArtifactFile = {
      id: 'art_r10',
      filename: 'prep.md',
      title: 'Interview Prep',
      tool_name: 'create_document',
      mime_type: 'text/markdown',
      content: good,
      created_at: new Date().toISOString(),
    };
    const localArts = new Map([[art.id, art]]);
    const plan = makePlan(task, [
      {
        step_id: 's_ver',
        title: 'Build interview prep doc',
        tool_name: 'create_document',
        rationale: 'Prep',
        arguments: { title: 'Interview Prep' },
        depends_on: [],
        requires_approval: true,
        status: 'verified',
        input_hash: 'h1',
        approved_hash: 'h1',
        artifact_id: art.id,
        filename: art.filename,
        verification: ver,
        executed_at: art.created_at,
        verified_at: art.created_at,
        attempt_count: 1,
        updated_at: art.created_at,
      },
    ]);
    task.checklist_items = [
      {
        item_id: 'u_done',
        title: 'Read summary notes',
        actor_type: 'user',
        status: 'completed',
        evidence: 'Finished reading',
        confirmed_at: art.created_at,
        updated_at: art.created_at,
      },
      {
        item_id: 'u_pending',
        title: 'Practice top 5 questions aloud',
        actor_type: 'user',
        status: 'pending',
        evidence: '',
        updated_at: art.created_at,
      },
    ];

    const breakdown = await generateAdaptiveBreakdown('test_rcv_user', task, plan, 'difficulty_understanding');
    assert.equal(breakdown.preserved_verified_count, 2, 'Both verified plan step and completed user item must be preserved');
    assert.equal(plan.steps[0].status, 'verified', 'Verified step must stay verified after breakdown');
    assert.equal(localArts.has(art.id), true, 'Verified deliverable must remain accessible');

    // Also confirm reminder snooze/mute transitions
    task.recovery_reminders_muted = true;
    const mutedCand = buildRecoveryCandidate(task, plan, localArts, [], null, DEFAULT_RECOVERY_PREFERENCES, nowMs);
    assert.equal(mutedCand.recovery_status, 'dismissed');
    console.log('PASS Scenario 10: Verified actions & deliverables stay intact during recovery + snooze/mute works');
  }

  console.log('\nALL 10 MILESTONE 27 INTELLIGENT RECOVERY AGENT SCENARIOS PASSED.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
