import assert from 'node:assert/strict';
import type { SprintHistoryRecord } from '../src/shared/models.js';
import { assessProctorEligibility } from '../src/shared/presenters.js';
import { createRateLimiter } from '../server/rate_limit.js';
import { computeInsightsStats, getOrCreateWorkspace, resetWorkspace } from '../server/store.js';

function makeSprintRecord(overrides: Partial<SprintHistoryRecord> & { sprint_id: string }): SprintHistoryRecord {
  return {
    task_id: null,
    task_name: 'Sample Sprint',
    detected_blocker: 'Overwhelming task',
    planned_duration_sec: 900,
    actual_duration_sec: 840,
    steps_completed: 3,
    steps_verified: 2,
    steps_self_checked: 1,
    steps_total: 4,
    verification_mode: 'balanced',
    outcome: 'Completed the planned action',
    reflection: '',
    source: 'ai',
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

// 1. Task-based Proctoring Eligibility
{
  const learning = assessProctorEligibility('Revise DBMS normalization for tomorrow exam');
  assert.equal(learning.eligible, true);
  assert.equal(learning.recommended_mode, 'proctored');
  assert.equal(learning.category, 'in_app_learning');

  const viva = assessProctorEligibility('Practice explaining my final year project for viva');
  assert.equal(viva.eligible, true, 'Pure viva rehearsal mentioning project should still allow proctoring');
  assert.equal(viva.recommended_mode, 'proctored');

  const interview = assessProctorEligibility('Prepare behavioral HR answers for mock interview');
  assert.equal(interview.eligible, true);
  assert.equal(interview.recommended_mode, 'proctored');

  const githubProject = assessProctorEligibility('Finish academic ML project and push code to GitHub');
  assert.equal(githubProject.eligible, false);
  assert.equal(githubProject.recommended_mode, 'standard');
  assert.equal(githubProject.category, 'external_computer_work');

  const readmeTool = assessProctorEligibility('Prepare documentation summary', {
    task_summary: 'Document project',
    suggested_action_tool: 'create_project_readme',
    action_steps: ['Summarize architecture'],
  });
  assert.equal(readmeTool.eligible, false, 'create_project_readme requires local/repo context');
  assert.equal(readmeTool.recommended_mode, 'standard');

  const debugTask = assessProctorEligibility('Debug React state loop and fix API fetch bug');
  assert.equal(debugTask.eligible, false);
  assert.equal(debugTask.recommended_mode, 'standard');

  const resumeTask = assessProctorEligibility('Update resume PDF and tailor bullet points');
  assert.equal(resumeTask.eligible, false);
  assert.equal(resumeTask.recommended_mode, 'standard');

  const slidesTask = assessProctorEligibility('Build hackathon demo PowerPoint slides');
  assert.equal(slidesTask.eligible, false);
  assert.equal(slidesTask.recommended_mode, 'standard');

  const externalStepCue = assessProctorEligibility('Review my plan carefully', {
    task_summary: 'Review plan',
    suggested_action_tool: 'create_study_plan',
    action_steps: ['Open VS Code and inspect the project files'],
  });
  assert.equal(externalStepCue.eligible, false, 'External app step cues must disable proctored lockdown');
  assert.equal(externalStepCue.recommended_mode, 'standard');

  const ambiguous = assessProctorEligibility('Handle pending admin paperwork');
  assert.equal(ambiguous.eligible, false, 'Ambiguous tasks should default to non-proctored Standard mode');
  assert.equal(ambiguous.recommended_mode, 'standard');

  console.log('PASS 1: assessProctorEligibility enforces learning-only proctored mode');
}

// 2. Sliding-window Rate Limiter
{
  const limiter = createRateLimiter();
  const t0 = 1_700_000_000_000;
  const windowMs = 60_000;

  assert.equal(limiter.check('userA:screen-guide', 2, windowMs, t0).allowed, true);
  assert.equal(limiter.check('userA:screen-guide', 2, windowMs, t0 + 1_000).remaining, 0);

  const blocked = limiter.check('userA:screen-guide', 2, windowMs, t0 + 2_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSec >= 1, 'Blocked response must include a positive retryAfterSec');
  assert.equal(blocked.retryAfterSec, 58);

  // Separate user/bucket must not be blocked
  const otherUser = limiter.check('userB:screen-guide', 2, windowMs, t0 + 2_000);
  assert.equal(otherUser.allowed, true);
  const otherRoute = limiter.check('userA:tts', 2, windowMs, t0 + 2_000);
  assert.equal(otherRoute.allowed, true);

  // After oldest timestamp ages out of window, request succeeds again
  const recovered = limiter.check('userA:screen-guide', 2, windowMs, t0 + 60_001);
  assert.equal(recovered.allowed, true);
  assert.equal(recovered.retryAfterSec, 0);

  console.log('PASS 2: createRateLimiter sliding window, isolation, and recovery');
}

// 3. Insights Integrity & Proof Quality Metrics (Empty & Non-Proctored)
{
  const uid = 'test_insights_empty';
  resetWorkspace(uid);
  const ws = getOrCreateWorkspace(uid);

  const emptyStats = computeInsightsStats(ws);
  assert.equal(emptyStats.proctored_sprints, 0);
  assert.equal(emptyStats.avg_integrity_score, null, 'Must be null rather than fabricated 0/100 when no proctored sprints exist');
  assert.equal(emptyStats.total_proctor_warnings, 0);
  assert.equal(emptyStats.total_screen_guide_checks, 0);
  assert.equal(emptyStats.proof_verification_rate, 0);

  // Add one open-computer (non-proctored) sprint with screen guide checks
  ws.sprintHistory.push(
    makeSprintRecord({
      sprint_id: 'sp_open_1',
      proctor_enabled: false,
      screen_guide_checks: 6,
      steps_verified: 3,
      steps_self_checked: 1,
    })
  );

  const openOnlyStats = computeInsightsStats(ws);
  assert.equal(openOnlyStats.proctored_sprints, 0);
  assert.equal(openOnlyStats.avg_integrity_score, null);
  assert.equal(openOnlyStats.total_screen_guide_checks, 6);
  assert.equal(openOnlyStats.proof_verification_rate, 75);

  console.log('PASS 3: computeInsightsStats handles empty and non-proctored workspaces honestly');
}

// 4. Insights Integrity & Proof Quality Metrics (Mixed Proctored + Open-Computer)
{
  const uid = 'test_insights_mixed';
  resetWorkspace(uid);
  const ws = getOrCreateWorkspace(uid);

  ws.sprintHistory.push(
    makeSprintRecord({
      sprint_id: 'sp_p1',
      proctor_enabled: true,
      integrity_score: 95,
      proctor_violations: 1,
      steps_verified: 4,
      steps_self_checked: 0,
      screen_guide_checks: 0,
    }),
    makeSprintRecord({
      sprint_id: 'sp_p2',
      proctor_enabled: true,
      integrity_score: 76,
      proctor_violations: 2,
      steps_verified: 2,
      steps_self_checked: 2,
      screen_guide_checks: 0,
    }),
    makeSprintRecord({
      sprint_id: 'sp_std',
      proctor_enabled: false,
      integrity_score: 100, // should be ignored because proctor_enabled is false
      proctor_violations: 5, // should be ignored because proctor_enabled is false
      steps_verified: 0,
      steps_self_checked: 2,
      screen_guide_checks: 9,
    })
  );

  const stats = computeInsightsStats(ws);
  assert.equal(stats.proctored_sprints, 2);
  assert.equal(stats.avg_integrity_score, 86, 'Math.round((95 + 76) / 2) === 86');
  assert.equal(stats.total_proctor_warnings, 3, 'Only proctored sprint warnings count');
  assert.equal(stats.total_screen_guide_checks, 9);
  assert.equal(stats.total_steps_verified, 6);
  assert.equal(stats.total_steps_self_checked, 4);
  assert.equal(stats.proof_verification_rate, 60, '6 / (6 + 4) === 60%');

  resetWorkspace(uid);
  console.log('PASS 4: computeInsightsStats averages proctored integrity & proof rate accurately');
}

console.log('\nALL BATCH 1 FOCUS SPRINT, PROCTORING, RATE LIMIT & INSIGHTS TESTS PASSED.');
