import assert from 'node:assert/strict';
import type { AgentPlan, ArtifactFile, WorkflowTaskState } from '../src/shared/models.js';
import {
  buildCompletionReport,
  canTransitionPhase,
  computeTaskCompletionState,
  recordEvidenceItem,
  recordHistoryEvent,
  recordStepExecutionEvidence,
  revalidateStepEvidence,
} from '../server/completion.js';
import { verifyArtifactOutput } from '../server/verifiers.js';

function makeTask(id: string, text: string): WorkflowTaskState {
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
      blocker_explanation: 'Too broad without a concrete starting artifact.',
      confidence_level: 85,
      confidence_label: 'high',
      recommended_intervention: 'Start with a concrete deliverable.',
      missing_information: [],
      action_steps: ['Draft deliverable', 'Practice aloud'],
      first_action: 'Draft outline',
      estimated_time: '30m',
      success_criteria: 'Verified document and confirmed user action',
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
    contract_status: 'ready_for_approval',
    linked_sprint_id: null,
    workflow_completed: false,
    current_stage: 'execution',
    stale_notice: '',
    completion_phase: 'PLANNED',
    final_outcome_status: 'in_progress',
    evidence_items: [],
    execution_history: [],
    created_at: now,
    updated_at: now,
  };
}

function makePlan(task: WorkflowTaskState, steps: AgentPlan['steps']): AgentPlan {
  const now = new Date().toISOString();
  return {
    plan_id: task.plan_id!,
    task_id: task.task_id,
    goal: task.task_text,
    summary: 'Minimal safe deliverable plan.',
    status: 'awaiting_approval',
    steps,
    created_at: now,
    updated_at: now,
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
    '## Execution Checklist',
    '1. Complete draft section with real examples.',
    '2. Review structure and clarity.',
    '3. Finalize and share output.',
  ].join('\n');
}

function validIcs(): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DoneSprint//EN',
    'BEGIN:VEVENT',
    'UID:evt-1@donesprint',
    'DTSTART:20261228T090000Z',
    'DTEND:20261228T094500Z',
    'SUMMARY:Core Work Block',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');
}

// Scenario 1: Task planned but not executed
{
  const task = makeTask('t1', 'Prepare launch checklist');
  const plan = makePlan(task, [
    {
      step_id: 's1',
      title: 'Create launch plan doc',
      tool_name: 'create_document',
      rationale: 'Organize milestones',
      arguments: { title: 'Launch Plan' },
      depends_on: [],
      requires_approval: true,
      status: 'proposed',
      input_hash: 'h1',
      updated_at: new Date().toISOString(),
    },
  ]);
  const artifacts = new Map<string, ArtifactFile>();
  recordHistoryEvent(task, 'task_planned', 'Created execution plan with 1 planned action.', plan.plan_id, 'Plan');

  const state = computeTaskCompletionState(task, plan, artifacts);
  assert.equal(state.phase, 'PLANNED');
  assert.equal(state.finalStatus, 'in_progress');

  const invalidJump = canTransitionPhase('PLANNED', 'VERIFIED', {
    hasExecutedAction: false,
    allRequiredVerified: false,
    openUserItems: false,
  });
  assert.equal(invalidJump.allowed, false, 'Must block PLANNED -> VERIFIED without evidence');

  const report = buildCompletionReport(task, plan, artifacts);
  assert.equal(report.counts.executed, 0);
  assert.equal(report.evidence.length, 0);
  assert.equal(report.deliverables.length, 0);
  console.log('PASS Scenario 1: Planned but not executed');
}

// Scenario 2: Task successfully executed with valid evidence
{
  const task = makeTask('t2', 'Build Launch Plan');
  const content = validDoc('Launch Plan');
  const verification = verifyArtifactOutput('create_document', 'launch_plan.md', content, { title: 'Launch Plan' });
  assert.equal(verification.verified, true);
  const now = new Date().toISOString();
  const art: ArtifactFile = {
    id: 'art_2',
    filename: 'launch_plan.md',
    title: 'Launch Plan',
    tool_name: 'create_document',
    mime_type: 'text/markdown',
    content,
    created_at: now,
  };
  const artifacts = new Map([[art.id, art]]);
  const plan = makePlan(task, [
    {
      step_id: 's1',
      title: 'Create launch plan doc',
      tool_name: 'create_document',
      rationale: 'Organize milestones',
      arguments: { title: 'Launch Plan' },
      depends_on: [],
      requires_approval: true,
      status: 'verified',
      input_hash: 'h1',
      approved_hash: 'h1',
      artifact_id: art.id,
      filename: art.filename,
      verification,
      executed_at: now,
      verified_at: now,
      attempt_count: 1,
      updated_at: now,
    },
  ]);
  recordStepExecutionEvidence(task, plan.steps[0], art, false);

  const state = computeTaskCompletionState(task, plan, artifacts);
  assert.equal(state.phase, 'VERIFIED');
  assert.equal(state.finalStatus, 'verified_completed');

  const report = buildCompletionReport(task, plan, artifacts);
  assert.equal(report.counts.verified_system, 1);
  assert.equal(report.evidence.length, 3, 'Should collect tool_execution, generated_file, and output_validation');
  assert.equal(report.deliverables[0].accessible, true);
  console.log('PASS Scenario 2: Successfully executed with valid evidence');
}

// Scenario 3: Task executed but verification fails
{
  const task = makeTask('t3', 'Create unfinished draft');
  const badContent = 'TODO: write this later [INSERT DETAILS]';
  const verification = verifyArtifactOutput('create_document', 'bad.md', badContent, { title: 'Draft' });
  assert.equal(verification.verified, false, 'Stub content must fail verification');
  const now = new Date().toISOString();
  const art: ArtifactFile = {
    id: 'art_3',
    filename: 'bad.md',
    title: 'Bad Draft',
    tool_name: 'create_document',
    mime_type: 'text/markdown',
    content: badContent,
    created_at: now,
  };
  const artifacts = new Map([[art.id, art]]);
  const plan = makePlan(task, [
    {
      step_id: 's1',
      title: 'Generate draft',
      tool_name: 'create_document',
      rationale: 'Draft outline',
      arguments: { title: 'Draft' },
      depends_on: [],
      requires_approval: true,
      status: 'failed',
      input_hash: 'h1',
      approved_hash: 'h1',
      artifact_id: art.id,
      filename: art.filename,
      verification,
      error: verification.summary,
      executed_at: now,
      attempt_count: 1,
      updated_at: now,
    },
  ]);
  recordStepExecutionEvidence(task, plan.steps[0], art, false);

  const state = computeTaskCompletionState(task, plan, artifacts);
  assert.equal(state.phase, 'EXECUTED');
  assert.equal(state.finalStatus, 'failed');
  assert.notEqual(state.phase, 'VERIFIED');
  console.log('PASS Scenario 3: Executed but verification fails');
}

// Scenario 4: Task partially completed (1 verified, 1 failed)
{
  const task = makeTask('t4', 'Dual deliverable task');
  const now = new Date().toISOString();
  const goodContent = validDoc('Roadmap Plan');
  const goodCheck = verifyArtifactOutput('create_document', 'roadmap.md', goodContent, { title: 'Roadmap Plan' });
  const badCheck = verifyArtifactOutput('create_document', 'broken.md', 'TBD', { title: 'Broken' });
  const artGood: ArtifactFile = {
    id: 'art_4a',
    filename: 'roadmap.md',
    title: 'Roadmap',
    tool_name: 'create_document',
    mime_type: 'text/markdown',
    content: goodContent,
    created_at: now,
  };
  const artBad: ArtifactFile = {
    id: 'art_4b',
    filename: 'broken.md',
    title: 'Broken',
    tool_name: 'create_document',
    mime_type: 'text/markdown',
    content: 'TBD',
    created_at: now,
  };
  const artifacts = new Map([
    [artGood.id, artGood],
    [artBad.id, artBad],
  ]);
  const plan = makePlan(task, [
    {
      step_id: 's1',
      title: 'Create roadmap',
      tool_name: 'create_document',
      rationale: 'Outline roadmap',
      arguments: { title: 'Roadmap Plan' },
      depends_on: [],
      requires_approval: true,
      status: 'verified',
      input_hash: 'h1',
      approved_hash: 'h1',
      artifact_id: artGood.id,
      filename: artGood.filename,
      verification: goodCheck,
      executed_at: now,
      verified_at: now,
      attempt_count: 1,
      updated_at: now,
    },
    {
      step_id: 's2',
      title: 'Create second doc',
      tool_name: 'create_document',
      rationale: 'Extra doc',
      arguments: { title: 'Broken' },
      depends_on: [],
      requires_approval: true,
      status: 'failed',
      input_hash: 'h2',
      approved_hash: 'h2',
      artifact_id: artBad.id,
      filename: artBad.filename,
      verification: badCheck,
      error: badCheck.summary,
      executed_at: now,
      attempt_count: 1,
      updated_at: now,
    },
  ]);

  const state = computeTaskCompletionState(task, plan, artifacts);
  assert.equal(state.phase, 'EXECUTED');
  assert.equal(state.finalStatus, 'partially_completed');

  const report = buildCompletionReport(task, plan, artifacts);
  assert.equal(report.counts.verified_system, 1);
  assert.equal(report.counts.failed, 1);
  console.log('PASS Scenario 4: Partially completed task');
}

// Scenario 5: Task containing user-dependent actions
{
  const task = makeTask('t5', 'Prepare interview and practice');
  const now = new Date().toISOString();
  const content = validDoc('Interview Notes');
  const check = verifyArtifactOutput('create_document', 'interview.md', content, { title: 'Interview Notes' });
  const art: ArtifactFile = {
    id: 'art_5',
    filename: 'interview.md',
    title: 'Interview Notes',
    tool_name: 'create_document',
    mime_type: 'text/markdown',
    content,
    created_at: now,
  };
  const artifacts = new Map([[art.id, art]]);
  const plan = makePlan(task, [
    {
      step_id: 's1',
      title: 'Create interview notes',
      tool_name: 'create_document',
      rationale: 'Prep notes',
      arguments: { title: 'Interview Notes' },
      depends_on: [],
      requires_approval: true,
      status: 'verified',
      input_hash: 'h1',
      approved_hash: 'h1',
      artifact_id: art.id,
      filename: art.filename,
      verification: check,
      executed_at: now,
      verified_at: now,
      attempt_count: 1,
      updated_at: now,
    },
  ]);
  task.checklist_items = [
    {
      item_id: 'user_1',
      title: 'Practice answering Q1–Q3 aloud',
      actor_type: 'user',
      status: 'pending',
      evidence: '',
      updated_at: now,
    },
  ];

  // Before user confirms -> stays EXECUTED / needs_user_confirmation
  const before = computeTaskCompletionState(task, plan, artifacts);
  assert.equal(before.phase, 'EXECUTED');
  assert.equal(before.finalStatus, 'needs_user_confirmation');

  // After user explicitly confirms -> becomes VERIFIED with separate user_confirmed source
  task.checklist_items[0].status = 'completed';
  task.checklist_items[0].evidence = 'Practiced aloud for 10 min';
  task.checklist_items[0].confirmed_at = now;
  recordEvidenceItem(task, {
    action_id: 'user_1',
    action_title: task.checklist_items[0].title,
    type: 'user_confirmation',
    source: 'user_confirmed',
    status: 'verified',
    description: 'User confirmed: Practiced aloud for 10 min',
  });
  const after = computeTaskCompletionState(task, plan, artifacts);
  assert.equal(after.phase, 'VERIFIED');
  assert.equal(after.finalStatus, 'verified_completed');

  const report = buildCompletionReport(task, plan, artifacts);
  assert.equal(report.counts.verified_system, 1);
  assert.equal(report.counts.verified_user, 1);
  assert.equal(report.evidence.some((e) => e.source === 'user_confirmed'), true);
  console.log('PASS Scenario 5: User-dependent action separation & confirmation');
}

// Scenario 6: Task containing generated downloadable documents (.md + .ics) and missing-file guard
{
  const task = makeTask('t6', 'Time-blocked schedule');
  const now = new Date().toISOString();
  const md = [
    '# Deadline Schedule',
    '',
    'Realistic time-blocked execution plan for completing the project cleanly.',
    '',
    '## Day 1',
    '- 09:00–09:45: Outline project scope and key deliverables',
    '- 10:00–10:45: Build core draft and review open questions',
    '- 11:00–11:30: Finalize submission checklist',
  ].join('\n');
  const ics = validIcs();
  const check = verifyArtifactOutput(
    'create_schedule_plan',
    'schedule.md',
    md,
    { goal_title: 'Deadline Schedule', export_ics: true },
    ics
  );
  assert.equal(check.verified, true);
  const art: ArtifactFile = {
    id: 'art_6',
    filename: 'schedule.md',
    title: 'Deadline Schedule',
    tool_name: 'create_schedule_plan',
    mime_type: 'text/markdown',
    content: md,
    companion_ics_filename: 'schedule.ics',
    companion_ics_content: ics,
    created_at: now,
  };
  const artifacts = new Map([[art.id, art]]);
  const plan = makePlan(task, [
    {
      step_id: 's1',
      title: 'Generate schedule',
      tool_name: 'create_schedule_plan',
      rationale: 'Time-block work',
      arguments: { goal_title: 'Deadline Schedule', export_ics: true },
      depends_on: [],
      requires_approval: true,
      status: 'verified',
      input_hash: 'h1',
      approved_hash: 'h1',
      artifact_id: art.id,
      filename: art.filename,
      companion_ics_filename: art.companion_ics_filename,
      verification: check,
      executed_at: now,
      verified_at: now,
      attempt_count: 1,
      updated_at: now,
    },
  ]);

  const liveOk = revalidateStepEvidence(task, plan.steps[0], artifacts);
  assert.equal(liveOk.passed, true);

  // Simulate deleted/missing deliverable -> live re-check must catch and demote!
  artifacts.delete(art.id);
  const liveMissing = revalidateStepEvidence(task, plan.steps[0], artifacts);
  assert.equal(liveMissing.passed, false);
  assert.equal(plan.steps[0].status, 'failed');
  assert.equal(computeTaskCompletionState(task, plan, artifacts).phase, 'EXECUTED');
  console.log('PASS Scenario 6: Downloadable .md + .ics validation & missing-file guard');
}

// Scenario 7: Failed execution followed by successful retry preserving full history
{
  const task = makeTask('t7', 'Retry recovery test');
  const now = new Date().toISOString();
  const artifacts = new Map<string, ArtifactFile>();
  const plan = makePlan(task, [
    {
      step_id: 's1',
      title: 'Create action guide',
      tool_name: 'create_document',
      rationale: 'Draft guide',
      arguments: { title: 'Action Guide' },
      depends_on: [],
      requires_approval: true,
      status: 'failed',
      input_hash: 'h1',
      approved_hash: 'h1',
      error: 'Temporary generation error.',
      executed_at: now,
      attempt_count: 1,
      updated_at: now,
    },
  ]);
  recordStepExecutionEvidence(task, plan.steps[0], null, false);
  assert.equal(computeTaskCompletionState(task, plan, artifacts).finalStatus, 'failed');

  // Now retry succeeds
  const fixedContent = validDoc('Action Guide');
  const check = verifyArtifactOutput('create_document', 'action_guide.md', fixedContent, { title: 'Action Guide' });
  const art: ArtifactFile = {
    id: 'art_7',
    filename: 'action_guide.md',
    title: 'Action Guide',
    tool_name: 'create_document',
    mime_type: 'text/markdown',
    content: fixedContent,
    created_at: new Date().toISOString(),
  };
  artifacts.set(art.id, art);
  plan.steps[0].attempt_count = 2;
  plan.steps[0].artifact_id = art.id;
  plan.steps[0].filename = art.filename;
  plan.steps[0].verification = check;
  plan.steps[0].status = 'verified';
  plan.steps[0].error = null;
  plan.steps[0].verified_at = art.created_at;
  recordStepExecutionEvidence(task, plan.steps[0], art, true);

  const state = computeTaskCompletionState(task, plan, artifacts);
  assert.equal(state.phase, 'VERIFIED');
  assert.equal(state.finalStatus, 'verified_completed');

  const report = buildCompletionReport(task, plan, artifacts);
  assert.equal(report.history.some((e) => e.event_type === 'verification_failed'), true, 'Failed attempt must remain in history');
  assert.equal(report.history.some((e) => e.event_type === 'action_retried'), true, 'Retry event must be recorded');
  assert.equal(report.history.some((e) => e.event_type === 'verification_passed'), true, 'Passing verification must be recorded');
  console.log('PASS Scenario 7: Failed execution followed by successful retry');
}

console.log('\nALL 7 MILESTONE 26 PROOF OF COMPLETION SCENARIOS PASSED.');
