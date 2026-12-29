import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  buildSnapshot,
  computeInsightsStats,
  ensureChecklistForTask,
  evaluateStageLock,
  getOrCreateWorkspace,
  newId,
  nowIso,
  reconcileTask,
  resetWorkspace,
} from './server/store.js';
import {
  analyzeLiveScreenForGuidance,
  analyzeTask,
  evaluateRecallQuiz,
  generateCoachReply,
  generateExecutionPlan,
  generateInsightsReport,
  generateRecallQuiz,
  generateSprintPlan,
  generateToolDeliverable,
  hashStepInput,
  parseIntakeDocument,
  runPrismReadinessCheck,
  shrinkStepToMicroStep,
  verifyStepProof,
} from './server/generators.js';
import { findSimilarMemories, indexMemoryEntry } from './server/memory.js';
import { verifyArtifactOutput } from './server/verifiers.js';
import {
  buildCompletionReport,
  canTransitionPhase,
  computeTaskCompletionState,
  ensureTaskTrackingArrays,
  recordEvidenceItem,
  recordHistoryEvent,
  recordStepExecutionEvidence,
  revalidateStepEvidence,
} from './server/completion.js';
import {
  SarvamApiError,
  isSarvamConfigured,
  sarvamSpeechToText,
  sarvamTextToSpeech,
  sarvamTranslate,
} from './server/sarvam.js';
import {
  ALLOWED_BLOCKERS,
  type AgentPlan,
  type ArtifactFile,
  type BlockerType,
  type ProofAttachmentMeta,
  type ProofAttempt,
  type ProctorConfig,
  type ProctorEvent,
  type ProctorEventType,
  type ProctorSeverity,
  type ScreenGuideSuggestion,
  type WorkflowTaskState,
} from './src/shared/models.js';
import { assessProctorEligibility } from './src/shared/presenters.js';
import { createRateLimiter } from './server/rate_limit.js';
import { getRequestUserId, isGuestUserId, issueGuestToken, requireAuth } from './server/auth.js';
import { consumeQuota, getQuotaStatus, registerGuestIpHash } from './server/quota.js';
import {
  buildRecoveryCandidate,
  detectRecoverySignals,
  ensureTaskRecoveryFields,
  generateAdaptiveBreakdown,
  generateRecoveryStrategy,
  reasonLabel,
  recordRecoveryEvent,
  recordTaskInterruption,
} from './server/recovery.js';
import { estimateRealisticSprintMinutes } from './src/shared/sprintDuration.js';

const apiLimiter = createRateLimiter();
const guestSessionLimiter = createRateLimiter();
const MAX_AUTO_SCREEN_CHECKS_PER_SPRINT = 20;

function enforceRateLimit(
  req: Request,
  res: Response,
  userId: string,
  bucket: string,
  maxRequests: number,
  windowMs = 60_000
): boolean {
  const result = apiLimiter.check(`${userId}:${bucket}`, maxRequests, windowMs);
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    res.status(429).json({
      error: `Too many requests in a short window. Please wait ${result.retryAfterSec}s before trying again.`,
    });
    return false;
  }
  return true;
}

dotenv.config({ override: false });

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20mb' }));

function getUserId(req: Request): string {
  const uid = getRequestUserId(req);
  if (req.authUser?.email) {
    const ws = getOrCreateWorkspace(uid);
    const targetProvider = req.authUser.isGuest ? 'local_dev' : 'workspace';
    if (ws.email !== req.authUser.email || ws.provider !== targetProvider) {
      ws.email = req.authUser.email;
      ws.provider = targetProvider;
    }
  }
  return uid;
}

function enforceAiQuota(res: Response, userId: string): boolean {
  const result = consumeQuota(userId, isSarvamConfigured());
  if (!result.allowed) {
    const guest = isGuestUserId(userId);
    res.status(429).json({
      error: guest
        ? `Guest daily AI limit reached (${result.used}/${result.limit}). Sign in with Google to continue with a saved account, or wait until UTC midnight (${result.reset_at.slice(11, 16)} UTC).`
        : `Daily AI limit reached (${result.used}/${result.limit}). Your quota resets at UTC midnight (${result.reset_at.slice(11, 16)} UTC).`,
      quota: {
        used: result.used,
        limit: result.limit,
        remaining: result.remaining,
        reset_at: result.reset_at,
        date_key: result.date_key,
        enforced: result.enforced,
        is_guest: guest,
      },
    });
    return false;
  }
  return true;
}

// Health check (public)
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, service: 'donesprint', sarvamConfigured: isSarvamConfigured() });
});

// Guest trial session (public, rate-limited per IP, strictly capped daily AI credits)
app.post('/api/guest/session', (req: Request, res: Response) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const limitCheck = guestSessionLimiter.check(`guest_create:${clientIp}`, 10, 60 * 60 * 1000);
  if (!limitCheck.allowed) {
    res.status(429).json({
      error: 'Too many guest sessions started recently from this network. Please sign in with Google or try again later.',
    });
    return;
  }
  const session = issueGuestToken(clientIp);
  registerGuestIpHash(session.user.uid, session.user.ipHash);
  const ws = getOrCreateWorkspace(session.user.uid, session.user.email);
  ws.email = session.user.email;
  ws.provider = 'local_dev';
  res.status(201).json({
    token: session.token,
    user: {
      uid: session.user.uid,
      email: session.user.email,
      name: session.user.name,
      isGuest: true,
    },
    expiresAt: session.expiresAt,
    quota: getQuotaStatus(session.user.uid, isSarvamConfigured(), session.user.ipHash),
  });
});

// All remaining API routes require either a verified Firebase Google ID token or a signed guest token
app.use('/api', requireAuth);

// Current user's daily AI quota status
app.get('/api/quota', (req: Request, res: Response) => {
  const userId = getUserId(req);
  res.json(getQuotaStatus(userId, isSarvamConfigured()));
});

// Workspace snapshot
app.get('/api/workspace', (req: Request, res: Response) => {
  const userId = getUserId(req);
  res.json(buildSnapshot(userId));
});

// Reset workspace
app.post('/api/workspace/reset', (req: Request, res: Response) => {
  const userId = getUserId(req);
  resetWorkspace(userId);
  res.json(buildSnapshot(userId));
});

// Settings update
app.patch('/api/settings', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const schema = z.object({
    default_sprint_minutes: z.number().min(5).max(60).optional(),
    show_dev_diagnostics: z.boolean().optional(),
    email: z.string().email().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings values.' });
    return;
  }
  if (parsed.data.default_sprint_minutes !== undefined) {
    ws.defaultSprintMinutes = Math.round(parsed.data.default_sprint_minutes);
  }
  if (parsed.data.show_dev_diagnostics !== undefined) {
    ws.showDevDiagnostics = parsed.data.show_dev_diagnostics;
  }
  if (parsed.data.email) {
    ws.email = parsed.data.email;
  }
  res.json(buildSnapshot(userId));
});

function archiveAndClearMismatchedSprint(
  ws: ReturnType<typeof getOrCreateWorkspace>,
  nextTaskId: string | null,
  reasonNote: string,
  forceClear = false
): void {
  const sp = ws.activeSprint;
  if (!sp) return;
  if (!forceClear && nextTaskId && sp.task_id === nextTaskId) return;
  if (!sp.finalized) {
    const prevTask = sp.task_id ? ws.tasks.get(sp.task_id) : undefined;
    const hasProgress =
      sp.timer_started_epoch !== null ||
      sp.steps.some((s) => s.is_completed || s.verification_status === 'verified');
    if (prevTask && hasProgress) {
      recordTaskInterruption(prevTask, sp, null, reasonNote);
    }
  }
  ws.activeSprint = null;
}

// Start new blank task
app.post('/api/tasks/new', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  archiveAndClearMismatchedSprint(ws, null, 'Started a new task from Task Intake.');
  ws.activeTaskId = null;
  res.json(buildSnapshot(userId));
});

// Stage 1: Parse uploaded PDF/image/text document with Sarvam Vision Document AI
app.post('/api/tasks/parse-document', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const schema = z.object({
      filename: z.string().min(1).max(160),
      mime_type: z.string().max(120).optional().default('application/pdf'),
      base64: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid document upload payload.' });
      return;
    }
    const { filename, mime_type, base64 } = parsed.data;
    const allowedExt = /\.(pdf|png|jpg|jpeg|webp|md|txt|csv|json)$/i;
    if (!allowedExt.test(filename) && mime_type !== 'application/pdf' && !mime_type.startsWith('image/') && !mime_type.startsWith('text/')) {
      res.status(400).json({ error: 'Upload a PDF, PNG/JPG/WebP image, Markdown, TXT, CSV, or JSON file.' });
      return;
    }
    const approxBytes = Math.round((base64.length * 3) / 4);
    if (approxBytes > 8 * 1024 * 1024) {
      res.status(400).json({ error: 'Document exceeds the 8 MB limit.' });
      return;
    }
    const result = await parseIntakeDocument(userId, { filename, mime_type, base64 });
    res.json({ ...result, quota: getQuotaStatus(userId, isSarvamConfigured()) });
  } catch (err) {
    if (err instanceof SarvamApiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Could not extract text from that document right now.' });
  }
});

// Stage 1: Submit task & immediately run Stage 2 Task Analysis
app.post('/api/tasks/submit', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const schema = z.object({
      task_text: z.string().min(5, 'Please describe your task (at least 5 characters).').max(2000),
      extra_context: z.string().max(4000).optional().default(''),
      intake_source: z.enum(['text', 'voice', 'document', 'example']).optional().default('text'),
      source_reference: z.string().max(240).optional().default(''),
      force_new: z.boolean().optional().default(false),
      due_at: z.string().max(64).nullable().optional(),
      planned_duration_minutes: z.number().min(5).max(1440).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid task input.' });
      return;
    }

    const ws = getOrCreateWorkspace(userId);
    const now = nowIso();
    const { task_text, extra_context, intake_source, source_reference, force_new, due_at, planned_duration_minutes } = parsed.data;
    const validDueAt = due_at && Number.isFinite(Date.parse(due_at)) ? new Date(due_at).toISOString() : null;
    const existing = ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null;
    const isDifferentTaskText = Boolean(
      existing && task_text.trim().toLowerCase() !== existing.task_text.trim().toLowerCase()
    );
    const existingHasActiveSprint = Boolean(
      existing && ws.activeSprint && ws.activeSprint.task_id === existing.task_id && !ws.activeSprint.finalized
    );
    const shouldCreateNew =
      !existing ||
      existing.workflow_completed ||
      force_new ||
      (isDifferentTaskText && (existingHasActiveSprint || existing.execution_completed));
    const similarMemories = await findSimilarMemories(
      userId,
      ws.memories,
      task_text.trim(),
      shouldCreateNew ? null : existing?.task_id
    );
    const analysis = await analyzeTask(userId, task_text.trim(), extra_context, similarMemories);

    if (shouldCreateNew) {
      const taskId = newId('wf');
      archiveAndClearMismatchedSprint(ws, taskId, 'Switched to a new task from Task Intake.');
      const task: WorkflowTaskState = {
        task_id: taskId,
        task_text: task_text.trim(),
        task_context: extra_context.trim(),
        intake_source,
        source_reference,
        task_submitted: true,
        analysis_summary: analysis,
        analysis_version: 1,
        analysis_confirmed: false,
        analysis_confirmed_at: null,
        plan_id: null,
        plan_analysis_version: 0,
        plan_exists: false,
        approvals_complete: false,
        execution_status: 'not_started',
        execution_completed: false,
        checklist_items: [],
        contract_status: 'planned',
        linked_sprint_id: null,
        workflow_completed: false,
        current_stage: 'task_analysis',
        stale_notice: '',
        similar_memories: similarMemories,
        prism_check: null,
        due_at: validDueAt,
        planned_duration_minutes: planned_duration_minutes ? Math.round(planned_duration_minutes) : null,
        postpone_count: 0,
        recovery_status: 'none',
        interruptions: [],
        recovery_recommendations: [],
        recovery_history: [],
        created_at: now,
        updated_at: now,
      };
      ws.tasks.set(taskId, task);
      ws.activeTaskId = taskId;
    } else {
      existing.task_text = task_text.trim();
      existing.task_context = extra_context.trim();
      existing.intake_source = intake_source;
      existing.source_reference = source_reference;
      existing.task_submitted = true;
      existing.analysis_summary = analysis;
      existing.analysis_version += 1;
      existing.analysis_confirmed = false;
      existing.analysis_confirmed_at = null;
      existing.plan_id = null;
      existing.plan_exists = false;
      existing.plan_analysis_version = 0;
      existing.approvals_complete = false;
      existing.execution_completed = false;
      existing.execution_status = 'not_started';
      existing.checklist_items = [];
      existing.contract_status = 'planned';
      existing.workflow_completed = false;
      archiveAndClearMismatchedSprint(ws, existing.task_id, 'Task updated and reset from Task Intake.', true);
      existing.linked_sprint_id = null;
      existing.current_stage = 'task_analysis';
      existing.stale_notice = '';
      existing.similar_memories = similarMemories;
      existing.prism_check = null;
      if (due_at !== undefined) existing.due_at = validDueAt;
      if (planned_duration_minutes !== undefined) {
        existing.planned_duration_minutes = planned_duration_minutes ? Math.round(planned_duration_minutes) : null;
      }
      existing.updated_at = now;
    }

    res.json(buildSnapshot(userId));
  } catch {
    res.status(500).json({ error: 'We could not analyze your task right now. Please try again.' });
  }
});

// Edit Task Analysis (invalidates any dependent plan & requires re-confirmation)
app.patch('/api/tasks/analysis', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null;
  if (!task || !task.analysis_summary) {
    res.status(400).json({ error: 'Analyze a task first before editing.' });
    return;
  }

  const schema = z.object({
    task_summary: z.string().min(3).max(500).optional(),
    detected_blocker: z.enum(ALLOWED_BLOCKERS as [BlockerType, ...BlockerType[]]).optional(),
    recommended_intervention: z.string().min(5).max(500).optional(),
    first_action: z.string().min(3).max(300).optional(),
    success_criteria: z.string().min(3).max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid analysis edit payload.' });
    return;
  }

  const hadPlan = task.plan_exists;
  task.analysis_summary = { ...task.analysis_summary, ...parsed.data };
  task.analysis_version += 1;
  task.analysis_confirmed = false;
  task.analysis_confirmed_at = null;
  task.plan_id = null;
  task.plan_exists = false;
  task.plan_analysis_version = 0;
  task.approvals_complete = false;
  task.execution_completed = false;
  archiveAndClearMismatchedSprint(ws, task.task_id, 'Task Analysis edited; previous sprint reset.', true);
  task.linked_sprint_id = null;
  task.execution_status = 'not_started';
  task.current_stage = 'task_analysis';
  task.stale_notice = hadPlan
    ? 'Task Analysis changed, so the previous plan was cleared. Confirm your updated analysis and regenerate.'
    : 'Task Analysis updated. Confirm Task Analysis to continue.';
  task.updated_at = nowIso();
  res.json(buildSnapshot(userId));
});

// Confirm Stage 2 Task Analysis -> unlocks Stage 3 AI Action Center
app.post('/api/tasks/confirm-analysis', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null;
  if (!task || !task.analysis_summary) {
    res.status(400).json({ error: 'Run Task Analysis before confirming.' });
    return;
  }
  task.analysis_confirmed = true;
  task.analysis_confirmed_at = nowIso();
  task.stale_notice = '';
  if (!task.plan_exists) {
    task.current_stage = 'action_center';
  }
  task.updated_at = nowIso();
  res.json(buildSnapshot(userId));
});

// Resume any task from History
app.post('/api/tasks/:taskId/resume', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = ws.tasks.get(String(req.params.taskId));
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  archiveAndClearMismatchedSprint(ws, task.task_id, 'Switched to another task.');
  ws.activeTaskId = task.task_id;
  reconcileTask(ws, task);
  res.json(buildSnapshot(userId));
});

// Mark active task completed (archives to History & indexes semantic memory)
app.post('/api/tasks/complete', async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!enforceAiQuota(res, userId)) return;
  const ws = getOrCreateWorkspace(userId);
  const task = reconcileTask(ws, ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null);
  if (!task || !task.execution_completed) {
    res.status(400).json({ error: 'Execute and verify your approved actions before marking this task completed.' });
    return;
  }
  const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
  const state = computeTaskCompletionState(task, plan, ws.artifacts);
  if (state.finalStatus === 'verified_completed') {
    task.workflow_completed = true;
  }
  task.finalized_at = nowIso();
  task.current_stage = 'history';
  task.updated_at = nowIso();
  recordHistoryEvent(
    task,
    'task_finalized',
    state.finalStatus === 'verified_completed'
      ? 'Task finalized as Verified Completed with full evidence.'
      : `Task archived as ${state.finalStatus.replace(/_/g, ' ')} — not forced to Verified.`,
    null,
    null
  );
  await indexMemoryEntry(userId, ws.memories, {
    task_id: task.task_id,
    task_text: task.task_text,
    detected_blocker: task.analysis_summary?.detected_blocker || 'Unknown or other',
    outcome: state.finalStatus === 'verified_completed' ? 'Completed workflow' : 'Partially completed workflow',
    lesson: task.analysis_summary?.recommended_intervention || 'Structured deliverables unlocked completion.',
    created_at: nowIso(),
  });
  res.json(buildSnapshot(userId));
});

// Advisory Readiness Check via Sarvam Prism (/v2/systemone)
app.post('/api/tasks/prism-check', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const task = reconcileTask(ws, ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null);
    if (!task) {
      res.status(404).json({ error: 'No active task found.' });
      return;
    }
    const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
    const result = await runPrismReadinessCheck(userId, {
      task,
      plan,
      sprints: ws.sprintHistory,
    });
    task.prism_check = result;
    task.updated_at = nowIso();
    res.json(buildSnapshot(userId));
  } catch {
    res.status(500).json({ error: 'Could not run readiness check right now.' });
  }
});

// Stage 3: Generate Execution Plan
app.post('/api/plans/generate', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const task = reconcileTask(ws, ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null);
    const lock = evaluateStageLock('action_center', task);
    if (!task || !lock.unlocked) {
      res.status(400).json({ error: lock.reason || 'Complete and confirm Task Analysis first.' });
      return;
    }

    const generated = await generateExecutionPlan(userId, task);
    const now = nowIso();
    const planId = newId('plan');
    const plan: AgentPlan = {
      plan_id: planId,
      task_id: task.task_id,
      goal: task.task_text,
      summary: generated.summary,
      status: 'awaiting_approval',
      steps: generated.steps.map((s) => ({ ...s, updated_at: now })),
      created_at: now,
      updated_at: now,
    };

    ws.plans.set(planId, plan);
    task.plan_id = planId;
    task.plan_exists = true;
    task.plan_analysis_version = task.analysis_version;
    task.approvals_complete = false;
    task.execution_completed = false;
    task.execution_status = 'awaiting_approval';
    task.contract_status = 'ready_for_approval';
    task.checklist_items = [];
    task.evidence_items = [];
    task.execution_history = [];
    task.completion_phase = 'PLANNED';
    task.final_outcome_status = 'in_progress';
    task.finalized_at = null;
    task.stale_notice = '';
    task.current_stage = 'approval';
    task.updated_at = now;
    recordHistoryEvent(
      task,
      'task_planned',
      `Created execution plan with ${plan.steps.length} planned action(s). Nothing has been executed yet.`,
      plan.plan_id,
      'Execution Plan',
      now
    );

    res.json(buildSnapshot(userId));
  } catch {
    res.status(500).json({ error: 'Could not generate an execution plan right now.' });
  }
});

// Stage 4: Update step arguments (revokes approval if modified!)
app.patch('/api/plans/steps/:stepId', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null;
  const plan = task?.plan_id ? ws.plans.get(task.plan_id) || null : null;
  if (!task || !plan) {
    res.status(404).json({ error: 'No active plan found.' });
    return;
  }
  const step = plan.steps.find((s) => s.step_id === req.params.stepId);
  if (!step) {
    res.status(404).json({ error: 'Step not found.' });
    return;
  }

  const nextArgs = (req.body?.arguments && typeof req.body.arguments === 'object') ? req.body.arguments : step.arguments;
  step.arguments = nextArgs;
  step.input_hash = hashStepInput(step.tool_name, nextArgs);
  step.status = 'proposed';
  step.approved_hash = null;
  step.verification = null;
  step.error = null;
  step.updated_at = nowIso();
  plan.updated_at = nowIso();
  task.stale_notice = `Inputs updated for "${step.title}". Fresh approval is required before executing.`;
  reconcileTask(ws, task);
  res.json(buildSnapshot(userId));
});

// Stage 4: Approve or reject step(s)
app.post('/api/plans/approve', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null;
  const plan = task?.plan_id ? ws.plans.get(task.plan_id) || null : null;
  if (!task || !plan) {
    res.status(404).json({ error: 'No active plan found.' });
    return;
  }

  const schema = z.object({
    step_id: z.string().optional(),
    decision: z.enum(['approve', 'reject', 'approve_all', 'reject_all']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid approval decision.' });
    return;
  }

  const { step_id, decision } = parsed.data;
  const now = nowIso();

  for (const step of plan.steps) {
    if (decision === 'approve_all' || (decision === 'approve' && step.step_id === step_id)) {
      if (step.status !== 'verified') {
        step.status = 'approved';
        step.approved_hash = hashStepInput(step.tool_name, step.arguments);
        step.error = null;
        step.updated_at = now;
        recordHistoryEvent(task, 'action_approved', `Approved "${step.title}" for execution.`, step.step_id, step.title, now);
      }
    } else if (decision === 'reject_all' || (decision === 'reject' && step.step_id === step_id)) {
      if (step.status !== 'verified') {
        step.status = 'rejected';
        step.approved_hash = null;
        step.updated_at = now;
        recordHistoryEvent(task, 'action_rejected', `Rejected "${step.title}" during review.`, step.step_id, step.title, now);
      }
    }
  }

  task.stale_notice = '';
  plan.updated_at = now;
  reconcileTask(ws, task);
  res.json(buildSnapshot(userId));
});

// Stage 5: Execute approved steps and run structural verification checks
app.post('/api/plans/execute', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const task = reconcileTask(ws, ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null);
    const plan = task?.plan_id ? ws.plans.get(task.plan_id) || null : null;
    if (!task || !plan) {
      res.status(404).json({ error: 'No active plan found.' });
      return;
    }
    const lock = evaluateStageLock('execution', task);
    if (!lock.unlocked) {
      res.status(400).json({ error: lock.reason });
      return;
    }

    const now = nowIso();
    for (const step of plan.steps) {
      if (step.status !== 'approved') continue;

      // Propagate upstream rejections honestly
      const upstreamRejected = step.depends_on.some((depId) => {
        const dep = plan.steps.find((s) => s.step_id === depId);
        return dep && (dep.status === 'rejected' || dep.status === 'failed');
      });
      if (upstreamRejected) {
        step.status = 'skipped';
        step.error = 'Skipped because an earlier required step was rejected or failed.';
        step.updated_at = now;
        recordHistoryEvent(task, 'action_skipped', step.error, step.step_id, step.title, now);
        continue;
      }

      const execTs = nowIso();
      step.attempt_count = (step.attempt_count || 0) + 1;
      step.executed_at = execTs;
      try {
        const deliverable = await generateToolDeliverable(userId, step.tool_name, step.arguments);
        const verification = verifyArtifactOutput(
          step.tool_name,
          deliverable.filename,
          deliverable.contentMarkdown,
          step.arguments,
          deliverable.companionIcsContent
        );

        const artifactId = newId('art');
        const createdAt = nowIso();
        const artifact: ArtifactFile = {
          id: artifactId,
          filename: deliverable.filename,
          title: deliverable.title,
          tool_name: step.tool_name,
          mime_type: 'text/markdown',
          content: deliverable.contentMarkdown,
          created_at: createdAt,
          companion_ics_filename: deliverable.companionIcsFilename,
          companion_ics_content: deliverable.companionIcsContent,
        };
        ws.artifacts.set(artifactId, artifact);

        step.artifact_id = artifactId;
        step.filename = deliverable.filename;
        step.content_markdown = deliverable.contentMarkdown;
        step.companion_ics_filename = deliverable.companionIcsFilename || null;
        step.companion_ics_content = deliverable.companionIcsContent || null;
        step.verification = verification;
        step.status = verification.verified ? 'verified' : 'failed';
        step.verified_at = verification.verified ? createdAt : null;
        step.error = verification.verified ? null : 'One or more verification checks did not pass.';
        step.updated_at = createdAt;
        recordStepExecutionEvidence(task, step, artifact, step.attempt_count > 1);
      } catch (err) {
        step.status = 'failed';
        step.verified_at = null;
        step.error = err instanceof Error ? err.message : 'Execution failed.';
        step.updated_at = nowIso();
        recordStepExecutionEvidence(task, step, null, step.attempt_count > 1);
      }
    }

    ensureChecklistForTask(task, plan);
    // Sync agent checklist items from verification outcomes
    for (const item of task.checklist_items) {
      if (item.actor_type === 'agent') {
        const matchedStep = plan.steps.find((s) => `agent_${s.step_id}` === item.item_id);
        if (matchedStep) {
          item.status = matchedStep.status === 'verified' ? 'completed' : matchedStep.status === 'failed' ? 'blocked' : 'pending';
          item.evidence = matchedStep.verification?.summary || matchedStep.error || '';
          item.updated_at = nowIso();
        }
      }
    }

    plan.updated_at = nowIso();
    task.updated_at = nowIso();
    reconcileTask(ws, task);
    res.json(buildSnapshot(userId));
  } catch {
    res.status(500).json({ error: 'Execution encountered an unexpected error. Please retry.' });
  }
});

// Checklist item update (user-confirmed completion with evidence)
app.patch('/api/tasks/checklist/:itemId', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = ws.activeTaskId ? ws.tasks.get(ws.activeTaskId) || null : null;
  if (!task) {
    res.status(404).json({ error: 'No active task found.' });
    return;
  }
  const item = task.checklist_items.find((i) => i.item_id === req.params.itemId);
  if (!item) {
    res.status(404).json({ error: 'Checklist item not found.' });
    return;
  }
  const schema = z.object({
    status: z.enum(['pending', 'in_progress', 'completed', 'blocked']),
    evidence: z.string().max(600).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid checklist status.' });
    return;
  }
  const prevStatus = item.status;
  item.status = parsed.data.status;
  item.evidence = parsed.data.evidence;
  item.updated_at = nowIso();

  if (item.actor_type === 'user') {
    if (item.status === 'completed' && prevStatus !== 'completed') {
      item.confirmed_at = item.updated_at;
      recordEvidenceItem(task, {
        action_id: item.item_id,
        action_title: item.title,
        type: 'user_confirmation',
        source: 'user_confirmed',
        status: 'verified',
        description: item.evidence
          ? `User confirmed completion: "${item.evidence}"`
          : 'User explicitly confirmed this action is complete.',
        created_at: item.updated_at,
      });
      recordHistoryEvent(task, 'user_confirmed', `User confirmed "${item.title}".`, item.item_id, item.title, item.updated_at);
    } else if (item.status !== 'completed' && prevStatus === 'completed') {
      item.confirmed_at = null;
      recordHistoryEvent(task, 'user_unconfirmed', `User reopened "${item.title}".`, item.item_id, item.title, item.updated_at);
    }
  }

  reconcileTask(ws, task);
  res.json(buildSnapshot(userId));
});

// Retry a single failed (or approved) plan step while preserving full history & prior failed evidence
app.post('/api/plans/steps/:stepId/retry', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const targetTaskId =
      typeof req.body?.task_id === 'string' && req.body.task_id.trim()
        ? req.body.task_id.trim()
        : ws.activeTaskId;
    const task = reconcileTask(ws, targetTaskId ? ws.tasks.get(targetTaskId) || null : null);
    const plan = task?.plan_id ? ws.plans.get(task.plan_id) || null : null;
    if (!task || !plan) {
      res.status(404).json({ error: 'No active plan found.' });
      return;
    }
    const step = plan.steps.find((s) => s.step_id === req.params.stepId);
    if (!step) {
      res.status(404).json({ error: 'Action step not found.' });
      return;
    }
    if (step.status !== 'failed' && step.status !== 'approved') {
      res.status(400).json({ error: 'Only failed or approved actions can be retried.' });
      return;
    }
    if (step.requires_approval && !step.approved_hash) {
      res.status(400).json({ error: 'Approve this action first before retrying.' });
      return;
    }

    const execTs = nowIso();
    step.attempt_count = (step.attempt_count || 0) + 1;
    step.executed_at = execTs;
    try {
      const deliverable = await generateToolDeliverable(userId, step.tool_name, step.arguments);
      const verification = verifyArtifactOutput(
        step.tool_name,
        deliverable.filename,
        deliverable.contentMarkdown,
        step.arguments,
        deliverable.companionIcsContent
      );
      const artifactId = newId('art');
      const createdAt = nowIso();
      const artifact: ArtifactFile = {
        id: artifactId,
        filename: deliverable.filename,
        title: deliverable.title,
        tool_name: step.tool_name,
        mime_type: 'text/markdown',
        content: deliverable.contentMarkdown,
        created_at: createdAt,
        companion_ics_filename: deliverable.companionIcsFilename,
        companion_ics_content: deliverable.companionIcsContent,
      };
      ws.artifacts.set(artifactId, artifact);
      step.artifact_id = artifactId;
      step.filename = deliverable.filename;
      step.content_markdown = deliverable.contentMarkdown;
      step.companion_ics_filename = deliverable.companionIcsFilename || null;
      step.companion_ics_content = deliverable.companionIcsContent || null;
      step.verification = verification;
      step.status = verification.verified ? 'verified' : 'failed';
      step.verified_at = verification.verified ? createdAt : null;
      step.error = verification.verified ? null : 'One or more verification checks did not pass.';
      step.updated_at = createdAt;
      recordStepExecutionEvidence(task, step, artifact, true);
      if (verification.verified) {
        recordRecoveryEvent(task, {
          event_type: 'action_recovered',
          summary: `Retried "${step.title}" — passed fresh verification checks.`,
          related_action_id: step.step_id,
          dedupe_key: `recovered:${step.step_id}:${step.attempt_count}`,
        });
      } else {
        recordRecoveryEvent(task, {
          event_type: 'failed_execution_detected',
          summary: `Retry #${step.attempt_count} for "${step.title}" still failed verification.`,
          detail: step.verification?.summary || step.error || '',
          related_action_id: step.step_id,
          dedupe_key: `failed:${step.step_id}:${step.attempt_count}`,
        });
      }
    } catch (err) {
      step.status = 'failed';
      step.verified_at = null;
      step.error = err instanceof Error ? err.message : 'Retry failed.';
      step.updated_at = nowIso();
      recordStepExecutionEvidence(task, step, null, true);
      recordRecoveryEvent(task, {
        event_type: 'failed_execution_detected',
        summary: `Retry #${step.attempt_count} failed for "${step.title}".`,
        detail: step.error,
        related_action_id: step.step_id,
        dedupe_key: `failed:${step.step_id}:${step.attempt_count}`,
      });
    }

    ensureChecklistForTask(task, plan);
    const matchedItem = task.checklist_items.find((i) => i.item_id === `agent_${step.step_id}`);
    if (matchedItem) {
      matchedItem.status = step.status === 'verified' ? 'completed' : 'blocked';
      matchedItem.evidence = step.verification?.summary || step.error || '';
      matchedItem.updated_at = nowIso();
    }

    plan.updated_at = nowIso();
    task.updated_at = nowIso();
    reconcileTask(ws, task);
    res.json({
      snapshot: buildSnapshot(userId),
      report: buildCompletionReport(task, plan, ws.artifacts),
    });
  } catch {
    res.status(500).json({ error: 'Retry encountered an unexpected error.' });
  }
});

// Proof of Completion: Get full live Completion Report for a task
app.get('/api/tasks/:taskId/completion-report', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const taskId = req.params.taskId === 'active' ? ws.activeTaskId : String(req.params.taskId);
  const task = taskId ? ws.tasks.get(taskId) || null : null;
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  reconcileTask(ws, task);
  const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
  res.json(buildCompletionReport(task, plan, ws.artifacts));
});

// Proof of Completion: Re-validate every executed deliverable live against storage & checks
app.post('/api/tasks/:taskId/verify-evidence', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const taskId = req.params.taskId === 'active' ? ws.activeTaskId : String(req.params.taskId);
  const task = taskId ? ws.tasks.get(taskId) || null : null;
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  ensureTaskTrackingArrays(task);
  const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
  if (plan) {
    for (const step of plan.steps) {
      if (step.executed_at || step.artifact_id || step.status === 'verified' || step.status === 'failed') {
        const result = revalidateStepEvidence(task, step, ws.artifacts);
        recordEvidenceItem(task, {
          action_id: step.step_id,
          action_title: step.title,
          type: 'output_validation',
          source: 'system_verified',
          status: result.passed ? 'verified' : 'failed',
          description: result.passed
            ? `Re-verification confirmed "${step.title}" passed all checks.`
            : `Re-verification found an issue with "${step.title}".`,
          details: result.details,
          artifact_id: step.artifact_id || null,
          filename: step.filename || null,
        });
        recordHistoryEvent(
          task,
          result.passed ? 'verification_passed' : 'verification_failed',
          result.passed
            ? `Live re-check passed for "${step.title}".`
            : `Live re-check failed for "${step.title}".`,
          step.step_id,
          step.title
        );
        const matchedItem = task.checklist_items.find((i) => i.item_id === `agent_${step.step_id}`);
        if (matchedItem) {
          matchedItem.status = result.passed ? 'completed' : 'blocked';
          matchedItem.evidence = step.verification?.summary || step.error || '';
          matchedItem.updated_at = nowIso();
        }
      }
    }
    plan.updated_at = nowIso();
  }
  task.updated_at = nowIso();
  reconcileTask(ws, task);
  res.json({
    snapshot: buildSnapshot(userId),
    report: buildCompletionReport(task, plan, ws.artifacts),
  });
});

// Proof of Completion: Explicitly finalize a task without ever forcing incomplete work to Verified
app.post('/api/tasks/:taskId/finalize-report', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const taskId = req.params.taskId === 'active' ? ws.activeTaskId : String(req.params.taskId);
  const task = taskId ? ws.tasks.get(taskId) || null : null;
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  const schema = z.object({
    requested_status: z.enum(['verified_completed', 'partially_completed', 'failed']).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid finalize request.' });
    return;
  }

  const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
  const computed = computeTaskCompletionState(task, plan, ws.artifacts);

  if (parsed.data.requested_status === 'verified_completed') {
    const activeSteps = (plan?.steps || []).filter((s) => s.status !== 'rejected' && s.status !== 'skipped');
    const guard = canTransitionPhase(task.completion_phase || 'PLANNED', 'VERIFIED', {
      hasExecutedAction: computed.phase !== 'PLANNED',
      allRequiredVerified:
        activeSteps.length > 0 &&
        activeSteps.every((s) => s.status === 'verified' && Boolean(s.verification?.verified)),
      openUserItems: task.checklist_items.some((i) => i.actor_type === 'user' && i.status !== 'completed'),
    });
    if (!guard.allowed) {
      res.status(400).json({ error: guard.reason });
      return;
    }
  }

  const finalStatus = parsed.data.requested_status || computed.finalStatus;
  if (finalStatus === 'in_progress' || finalStatus === 'needs_user_confirmation') {
    res.status(400).json({ error: 'Finish or confirm pending actions, or choose to finalize as partially completed.' });
    return;
  }

  task.finalized_at = nowIso();
  task.final_outcome_status = finalStatus;
  if (finalStatus === 'verified_completed') {
    task.workflow_completed = true;
    task.completion_phase = 'VERIFIED';
  }
  task.updated_at = nowIso();
  recordHistoryEvent(
    task,
    'task_finalized',
    `Completion report finalized with status: ${finalStatus.replace(/_/g, ' ')}.`,
    null,
    null,
    task.finalized_at
  );
  reconcileTask(ws, task);
  res.json({
    snapshot: buildSnapshot(userId),
    report: buildCompletionReport(task, plan, ws.artifacts),
  });
});

// Proof of Completion: Downloadable Markdown Completion Report built strictly from real evidence
app.get('/api/tasks/:taskId/completion-report/download', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const taskId = req.params.taskId === 'active' ? ws.activeTaskId : String(req.params.taskId);
  const task = taskId ? ws.tasks.get(taskId) || null : null;
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  reconcileTask(ws, task);
  const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
  const report = buildCompletionReport(task, plan, ws.artifacts);

  const lines = [
    `# Proof of Completion Report`,
    ``,
    `- **Original Task:** ${report.original_task}`,
    `- **Execution Phase:** ${report.completion_phase}`,
    `- **Final Status:** ${report.final_status.replace(/_/g, ' ')}`,
    `- **Generated:** ${report.generated_at}`,
    ``,
    `## Summary`,
    report.summary_text,
    ``,
    `- Total Planned Actions: ${report.counts.total_planned}`,
    `- Executed Actions: ${report.counts.executed}`,
    `- System-Verified Actions: ${report.counts.verified_system}`,
    `- User-Confirmed Actions: ${report.counts.verified_user}`,
    `- Failed Actions: ${report.counts.failed}`,
    `- Pending Actions: ${report.counts.pending}`,
    ``,
    `## Actions Breakdown`,
    ...report.actions.map(
      (a) =>
        `- **[${a.status_label}]** ${a.title} (${a.actor_type === 'agent' ? 'System' : 'User'}${
          a.reason ? ` — ${a.reason}` : ''
        }${a.evidence_note ? ` — ${a.evidence_note}` : ''})`
    ),
    ``,
    `## Generated Deliverables`,
    ...(report.deliverables.length > 0
      ? report.deliverables.map(
          (d) =>
            `- **${d.filename}** (${d.size_bytes} bytes) — ${d.accessible ? 'Accessible' : 'Missing'} · ${
              d.verification_passed ? 'Verified' : 'Needs Review'
            }`
        )
      : ['- No deliverables generated yet.']),
    ``,
    `## Evidence Collected (${report.evidence.length})`,
    ...(report.evidence.length > 0
      ? report.evidence.map(
          (e) =>
            `- [${e.created_at}] **${e.type.replace(/_/g, ' ')}** (${e.source === 'system_verified' ? 'System-verified' : 'User-confirmed'}, ${e.status}): ${e.description}`
        )
      : ['- No evidence recorded yet.']),
  ];

  const safeFile = `completion-report-${report.task_id}.md`.replace(/[^a-zA-Z0-9._-]/g, '_');
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFile}"`);
  res.send(lines.join('\n'));
});

// Artifact downloads (.md or .ics)
app.get('/api/artifacts/:id/download', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const artifact = ws.artifacts.get(String(req.params.id));
  if (!artifact) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const format = String(req.query.format || 'md').toLowerCase();
  if (format === 'ics' && artifact.companion_ics_content && artifact.companion_ics_filename) {
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${artifact.companion_ics_filename}"`);
    res.send(artifact.companion_ics_content);
    return;
  }
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${artifact.filename}"`);
  res.send(artifact.content);
});

// ---------------------------------------------------------------------------
// Milestone 27: Intelligent Recovery Agent Endpoints
// ---------------------------------------------------------------------------
const interruptionReasonSchema = z
  .enum([
    'unexpected_work',
    'lack_of_time',
    'difficulty_understanding',
    'distraction',
    'low_motivation',
    'technical_problem',
    'other',
  ])
  .nullable()
  .optional();

app.get('/api/recovery', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const snap = buildSnapshot(userId);
  res.json({
    preferences: snap.recovery_preferences,
    candidates: snap.recovery_candidates,
    attention_count: snap.recovery_attention_count,
  });
});

app.patch('/api/recovery/preferences', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const schema = z.object({
    enabled: z.boolean().optional(),
    deadline_warning_hours: z.number().min(1).max(168).optional(),
    abandoned_after_hours: z.number().min(2).max(336).optional(),
    dismiss_snooze_hours: z.number().min(1).max(168).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid recovery preferences.' });
    return;
  }
  ws.recoveryPreferences = {
    ...ws.recoveryPreferences,
    ...parsed.data,
  };
  res.json(buildSnapshot(userId));
});

app.patch('/api/tasks/:taskId/deadline', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = reconcileTask(ws, ws.tasks.get(String(req.params.taskId)) || null);
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  const schema = z.object({
    due_at: z.string().max(64).nullable().optional(),
    planned_duration_minutes: z.number().min(5).max(1440).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid deadline or duration.' });
    return;
  }
  if (parsed.data.due_at !== undefined) {
    if (parsed.data.due_at === null || parsed.data.due_at === '') {
      task.due_at = null;
    } else if (Number.isFinite(Date.parse(parsed.data.due_at))) {
      task.due_at = new Date(parsed.data.due_at).toISOString();
    } else {
      res.status(400).json({ error: 'Please provide a valid target date and time.' });
      return;
    }
  }
  if (parsed.data.planned_duration_minutes !== undefined) {
    task.planned_duration_minutes = parsed.data.planned_duration_minutes
      ? Math.round(parsed.data.planned_duration_minutes)
      : null;
  }
  task.updated_at = nowIso();
  recordRecoveryEvent(task, {
    event_type: 'deadline_updated',
    summary: task.due_at
      ? `Target deadline updated to ${new Date(task.due_at).toLocaleString()}.`
      : 'Target deadline cleared.',
    detail: task.planned_duration_minutes
      ? `Planned duration: ${task.planned_duration_minutes} min`
      : undefined,
  });
  res.json(buildSnapshot(userId));
});

app.post('/api/tasks/:taskId/postpone', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = reconcileTask(ws, ws.tasks.get(String(req.params.taskId)) || null);
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  const schema = z.object({
    new_due_at: z.string().max(64).nullable().optional(),
    reason: interruptionReasonSchema,
    note: z.string().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid postpone request.' });
    return;
  }
  ensureTaskRecoveryFields(task);
  task.postpone_count = (task.postpone_count || 0) + 1;
  if (parsed.data.new_due_at && Number.isFinite(Date.parse(parsed.data.new_due_at))) {
    task.due_at = new Date(parsed.data.new_due_at).toISOString();
  }
  task.updated_at = nowIso();
  recordRecoveryEvent(task, {
    event_type: 'postponed',
    summary: `Task postponed (count: ${task.postpone_count})${
      parsed.data.reason ? ` — ${reasonLabel(parsed.data.reason)}` : ''
    }.`,
    reason: parsed.data.reason ?? null,
    detail: parsed.data.note?.trim() || (task.due_at ? `New target: ${new Date(task.due_at).toLocaleString()}` : undefined),
  });
  res.json(buildSnapshot(userId));
});

app.post('/api/tasks/:taskId/recovery/dismiss', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = reconcileTask(ws, ws.tasks.get(String(req.params.taskId)) || null);
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  const mode = String(req.body?.mode || 'snooze');
  ensureTaskRecoveryFields(task);
  if (mode === 'mute') {
    task.recovery_reminders_muted = true;
    task.recovery_status = 'dismissed';
    recordRecoveryEvent(task, {
      event_type: 'reminder_dismissed',
      summary: 'Recovery reminders muted for this task.',
    });
  } else if (mode === 'unmute') {
    task.recovery_reminders_muted = false;
    task.recovery_dismissed_until = null;
    task.recovery_status = 'needs_attention';
    recordRecoveryEvent(task, {
      event_type: 'reminder_dismissed',
      summary: 'Recovery reminders re-enabled for this task.',
    });
  } else {
    const snoozeHrs = ws.recoveryPreferences.dismiss_snooze_hours || 12;
    task.recovery_dismissed_until = new Date(Date.now() + snoozeHrs * 3600 * 1000).toISOString();
    task.recovery_status = 'dismissed';
    recordRecoveryEvent(task, {
      event_type: 'reminder_dismissed',
      summary: `Recovery reminder snoozed for ${snoozeHrs} hours.`,
    });
  }
  res.json(buildSnapshot(userId));
});

app.post('/api/tasks/:taskId/recovery/analyze', async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!enforceRateLimit(req, res, userId, 'recovery-analyze', 10, 60_000)) return;
  if (!enforceAiQuota(res, userId)) return;
  try {
    const ws = getOrCreateWorkspace(userId);
    const task = reconcileTask(ws, ws.tasks.get(String(req.params.taskId)) || null);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    const schema = z.object({
      reason: interruptionReasonSchema,
      note: z.string().max(500).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid recovery request.' });
      return;
    }

    const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
    const signals = detectRecoverySignals(
      task,
      plan,
      ws.artifacts,
      ws.sprintHistory,
      ws.activeSprint,
      ws.recoveryPreferences
    );
    const latestReason =
      parsed.data.reason ??
      (task.interruptions && task.interruptions.length > 0
        ? task.interruptions[task.interruptions.length - 1].reason
        : null);

    const strategy = await generateRecoveryStrategy(
      userId,
      task,
      plan,
      signals,
      latestReason,
      parsed.data.note
    );

    ensureTaskRecoveryFields(task);
    // Keep prior decided recommendations for full traceability; replace only stale pending ones
    const decidedHistory = (task.recovery_recommendations || []).filter((r) => r.status !== 'pending');
    task.recovery_recommendations = [...strategy.recommendations, ...decidedHistory].slice(0, 20);
    task.recovery_next_action = strategy.nextAction;
    if (task.recovery_status === 'none' && signals.length > 0) {
      task.recovery_status = 'needs_attention';
    }
    task.updated_at = nowIso();

    recordRecoveryEvent(task, {
      event_type: 'suggestion_generated',
      summary: `Generated ${strategy.recommendations.length} recovery suggestion(s) (${strategy.source === 'sarvam' ? 'AI-tailored' : 'local planner'}).`,
      reason: latestReason ?? null,
      detail: `Smallest next action: ${strategy.nextAction}`,
      dedupe_key: `suggest:${task.task_id}:${strategy.nextAction.slice(0, 40)}:${Math.floor(Date.now() / 15000)}`,
    });

    res.json({
      snapshot: buildSnapshot(userId),
      candidate: buildRecoveryCandidate(
        task,
        plan,
        ws.artifacts,
        ws.sprintHistory,
        ws.activeSprint,
        ws.recoveryPreferences
      ),
    });
  } catch {
    res.status(500).json({ error: 'Could not generate recovery recommendations right now. Please try again.' });
  }
});

app.post('/api/tasks/:taskId/recovery/recommendations/:recId/decide', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const task = reconcileTask(ws, ws.tasks.get(String(req.params.taskId)) || null);
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  ensureTaskRecoveryFields(task);
  const rec = (task.recovery_recommendations || []).find((r) => r.id === req.params.recId);
  if (!rec) {
    res.status(404).json({ error: 'Recovery recommendation not found.' });
    return;
  }
  const schema = z.object({
    decision: z.enum(['accept', 'reject', 'modify']),
    user_note: z.string().max(400).optional(),
    modified_next_action: z.string().max(240).optional(),
    modified_duration_min: z.number().min(5).max(60).optional(),
    new_due_at: z.string().max(64).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid decision payload.' });
    return;
  }

  const now = nowIso();
  rec.decided_at = now;
  rec.user_note = parsed.data.user_note?.trim() || undefined;

  if (parsed.data.decision === 'accept') {
    rec.status = 'accepted';
    task.recovery_status = 'recovering';
    task.recovery_next_action = rec.smallest_next_action;
    if (parsed.data.new_due_at && Number.isFinite(Date.parse(parsed.data.new_due_at))) {
      task.due_at = new Date(parsed.data.new_due_at).toISOString();
    }
    recordRecoveryEvent(task, {
      event_type: 'suggestion_accepted',
      summary: `Accepted recovery plan: "${rec.title}".`,
      detail: rec.smallest_next_action,
      related_action_id: rec.target_step_id || null,
      dedupe_key: `decide:${rec.id}:accept`,
    });
  } else if (parsed.data.decision === 'modify') {
    rec.status = 'modified';
    if (parsed.data.modified_next_action?.trim()) {
      rec.smallest_next_action = parsed.data.modified_next_action.trim();
    }
    if (parsed.data.modified_duration_min) {
      rec.suggested_duration_min = Math.round(parsed.data.modified_duration_min);
    }
    if (parsed.data.new_due_at && Number.isFinite(Date.parse(parsed.data.new_due_at))) {
      task.due_at = new Date(parsed.data.new_due_at).toISOString();
    }
    task.recovery_status = 'recovering';
    task.recovery_next_action = rec.smallest_next_action;
    recordRecoveryEvent(task, {
      event_type: 'suggestion_modified',
      summary: `Modified recovery plan: "${rec.title}".`,
      detail: `${rec.smallest_next_action}${rec.suggested_duration_min ? ` (${rec.suggested_duration_min} min)` : ''}`,
      related_action_id: rec.target_step_id || null,
    });
  } else {
    rec.status = 'rejected';
    recordRecoveryEvent(task, {
      event_type: 'suggestion_rejected',
      summary: `Declined recovery suggestion: "${rec.title}".`,
      detail: rec.user_note,
      dedupe_key: `decide:${rec.id}:reject`,
    });
  }

  task.updated_at = now;
  res.json(buildSnapshot(userId));
});

app.post('/api/tasks/:taskId/recovery/breakdown', async (req: Request, res: Response) => {
  const userId = getUserId(req);
  if (!enforceRateLimit(req, res, userId, 'recovery-breakdown', 10, 60_000)) return;
  if (!enforceAiQuota(res, userId)) return;
  try {
    const ws = getOrCreateWorkspace(userId);
    const task = reconcileTask(ws, ws.tasks.get(String(req.params.taskId)) || null);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
    const schema = z.object({
      reason: interruptionReasonSchema,
      note: z.string().max(400).optional(),
      apply_steps: z.array(z.string().min(3).max(160)).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid breakdown request.' });
      return;
    }

    // Explicit user approval path: apply selected smaller steps as pending user checklist items
    // NEVER mutates or deletes already verified plan steps or completed checklist items!
    if (parsed.data.apply_steps && parsed.data.apply_steps.length > 0) {
      ensureTaskRecoveryFields(task);
      const now = nowIso();
      for (const title of parsed.data.apply_steps.slice(0, 4)) {
        task.checklist_items.push({
          item_id: newId('user_rcv'),
          title: title.trim(),
          actor_type: 'user',
          status: 'pending',
          evidence: '',
          updated_at: now,
        });
      }
      task.recovery_status = 'recovering';
      task.recovery_next_action = parsed.data.apply_steps[0].trim();
      task.updated_at = now;
      recordRecoveryEvent(task, {
        event_type: 'breakdown_applied',
        summary: `Added ${parsed.data.apply_steps.length} smaller recovery step(s) while preserving verified work.`,
        detail: parsed.data.apply_steps.join(' • '),
      });
      res.json({ snapshot: buildSnapshot(userId), breakdown: null });
      return;
    }

    const breakdown = await generateAdaptiveBreakdown(
      userId,
      task,
      plan,
      parsed.data.reason ?? null,
      parsed.data.note
    );
    res.json({ snapshot: buildSnapshot(userId), breakdown });
  } catch {
    res.status(500).json({ error: 'Could not break down the remaining work right now.' });
  }
});

// Interruption Handler: preserves all progress, logs optional reason, returns tailored recovery suggestions
app.post('/api/sprints/interrupt', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const sprint = ws.activeSprint;
    if (!sprint) {
      res.status(404).json({ error: 'No active sprint to interrupt.' });
      return;
    }
    const schema = z.object({
      reason: interruptionReasonSchema,
      note: z.string().max(500).optional(),
      end_session: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid interruption input.' });
      return;
    }

    const nowSec = Date.now() / 1000;
    if (sprint.timer_status === 'running') {
      sprint.timer_status = 'paused';
      sprint.paused_at_epoch = nowSec;
    }
    sprint.proctor_pause_reason = null;

    if (parsed.data.end_session) {
      const elapsed =
        sprint.timer_started_epoch === null
          ? 0
          : Math.max(
              0,
              Math.round(
                ((sprint.paused_at_epoch ?? nowSec) - sprint.timer_started_epoch - sprint.total_paused_sec)
              )
            );
      const clamped = Math.min(sprint.planned_duration_sec, elapsed);
      sprint.final_elapsed_sec = clamped;
      sprint.final_remaining_sec = Math.max(0, sprint.planned_duration_sec - clamped);
      sprint.timer_status = 'ended';
      sprint.awaiting_reflection = true;
    }

    let task = sprint.task_id ? reconcileTask(ws, ws.tasks.get(sprint.task_id) || null) : null;
    let recommendations = [] as NonNullable<WorkflowTaskState['recovery_recommendations']>;
    let interruption = null;

    if (task) {
      const plan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
      interruption = recordTaskInterruption(task, sprint, parsed.data.reason ?? null, parsed.data.note);
      const signals = detectRecoverySignals(
        task,
        plan,
        ws.artifacts,
        ws.sprintHistory,
        ws.activeSprint,
        ws.recoveryPreferences
      );
      const strategy = await generateRecoveryStrategy(
        userId,
        task,
        plan,
        signals,
        parsed.data.reason ?? null,
        parsed.data.note
      );
      ensureTaskRecoveryFields(task);
      const decidedHistory = (task.recovery_recommendations || []).filter((r) => r.status !== 'pending');
      task.recovery_recommendations = [...strategy.recommendations, ...decidedHistory].slice(0, 20);
      task.recovery_next_action = strategy.nextAction;
      recommendations = strategy.recommendations;
      recordRecoveryEvent(task, {
        event_type: 'suggestion_generated',
        summary: `Offered ${recommendations.length} recovery option(s) after pausing your session.`,
        reason: parsed.data.reason ?? null,
        detail: `Smallest next action: ${strategy.nextAction}`,
        dedupe_key: `int_rec:${interruption.id}`,
      });
    }

    res.json({
      snapshot: buildSnapshot(userId),
      interruption,
      recommendations,
    });
  } catch {
    res.status(500).json({ error: 'Could not record interruption safely.' });
  }
});

// Stage 6: Create Focus Sprint (AI or Manual, plus Recovery Focus Sprint reuse)
app.post('/api/sprints/create', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const requestedTaskId =
      typeof req.body?.task_id === 'string' && req.body.task_id.trim()
        ? req.body.task_id.trim()
        : ws.activeTaskId;
    const isRecoveryRequest = Boolean(req.body?.is_recovery_sprint);
    const task = reconcileTask(ws, requestedTaskId ? ws.tasks.get(requestedTaskId) || null : null);
    if (!task) {
      res.status(400).json({ error: 'Please select or submit a task first.' });
      return;
    }
    if (!isRecoveryRequest) {
      const lock = evaluateStageLock('focus_sprint', task);
      if (!lock.unlocked) {
        res.status(400).json({ error: lock.reason || 'Complete execution & verification first.' });
        return;
      }
    } else {
      ws.activeTaskId = task.task_id;
    }

    const proctorConfigSchema = z.object({
      enabled: z.boolean().optional().default(true),
      require_fullscreen: z.boolean().optional().default(true),
      monitor_tab_focus: z.boolean().optional().default(true),
      enable_camera: z.boolean().optional().default(false),
      max_warnings: z.number().int().min(1).max(10).optional().default(3),
      auto_pause_on_limit: z.boolean().optional().default(true),
      honor_code_accepted: z.boolean().optional().default(true),
    });
    const schema = z.object({
      task_id: z.string().optional(),
      task_name: z.string().min(3).max(200).optional(),
      duration_minutes: z.number().min(5).max(180).optional(),
      source: z.enum(['ai', 'manual']).optional().default('ai'),
      verification_mode: z.enum(['strict', 'flexible']).optional().default('strict'),
      manual_steps: z.array(z.string()).optional(),
      proctor_config: proctorConfigSchema.optional(),
      is_recovery_sprint: z.boolean().optional().default(false),
      recovery_objective: z.string().max(260).optional(),
      recovery_recommendation_id: z.string().max(100).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid sprint request.' });
      return;
    }

    const durationEst = estimateRealisticSprintMinutes(
      parsed.data.task_name?.trim() || task.task_text,
      task.analysis_summary,
      { userPlannedMinutes: task.planned_duration_minutes }
    );
    const durationMin = Math.round(parsed.data.duration_minutes || durationEst.minutes);
    const taskName = parsed.data.task_name?.trim() || task.task_text;
    const blocker: BlockerType = task.analysis_summary?.detected_blocker || 'Unknown or other';

    let plan;
    // Gather any generated .md deliverables for the active task so Focus Sprint displays them directly in-page
    const taskPlan = task.plan_id ? ws.plans.get(task.plan_id) || null : null;
    const deliverableDocs: Array<{
      artifact_id: string;
      filename: string;
      title: string;
      content_markdown: string;
    }> = [];
    const seenArtifactIds = new Set<string>();
    if (taskPlan) {
      for (const pStep of taskPlan.steps) {
        const md =
          pStep.content_markdown ||
          (pStep.artifact_id ? ws.artifacts.get(pStep.artifact_id)?.content : '') ||
          '';
        const fname =
          pStep.filename ||
          (pStep.artifact_id ? ws.artifacts.get(pStep.artifact_id)?.filename : '') ||
          '';
        const key = pStep.artifact_id || fname || pStep.step_id;
        if (md.trim() && !seenArtifactIds.has(key)) {
          seenArtifactIds.add(key);
          deliverableDocs.push({
            artifact_id: pStep.artifact_id || pStep.step_id,
            filename: fname || `${pStep.step_id}.md`,
            title:
              (pStep.artifact_id ? ws.artifacts.get(pStep.artifact_id)?.title : '') ||
              pStep.title,
            content_markdown: md,
          });
        }
      }
    }

    if (parsed.data.source === 'manual') {
      const cleaned = (parsed.data.manual_steps || []).map((s) => s.trim()).filter(Boolean);
      const rawSteps =
        cleaned.length >= 2
          ? cleaned.slice(0, 5)
          : [
              `Write the exact outcome and 2–3 key parts for "${taskName.slice(0, 60)}"`,
              `Draft or build the first rough working section yourself`,
              `Review your draft against your goal and fix the biggest gap`,
            ];
      plan = {
        sprint_objective: `Complete ${rawSteps.length} sequential steps on: ${taskName.slice(0, 90)}`,
        steps: rawSteps.map((text, idx) => ({
          text,
          why_it_matters: `Step ${idx + 1} builds the real outcome needed before unlocking the next step.`,
          how_to_do_it: [
            `Work only on: "${text}".`,
            'Write or build your own first version without letting the AI do it for you.',
            'Check that your result clearly shows real progress before submitting.',
          ],
          example_hint: 'Start with a rough, honest attempt — clarity beats perfection.',
          proof_to_submit: 'Submit a screenshot, written draft, code snippet, or link proving you completed this step.',
        })),
        distraction_rule: 'Focus on the single unlocked step only. Submit real proof before moving to the next step.',
        success_criteria: 'Complete each step sequentially with real submitted proof.',
      };
    } else {
      plan = await generateSprintPlan(userId, taskName, durationMin, blocker, {
        analysisSteps: task.analysis_summary?.action_steps || [],
        firstAction: task.analysis_summary?.first_action || '',
        successCriteria: task.analysis_summary?.success_criteria || '',
        deliverables: deliverableDocs,
      });
    }

    const proctorEligibility = assessProctorEligibility(taskName, task.analysis_summary);
    const proctorConfig: ProctorConfig = {
      enabled: parsed.data.proctor_config?.enabled ?? true,
      require_fullscreen: parsed.data.proctor_config?.require_fullscreen ?? true,
      monitor_tab_focus: parsed.data.proctor_config?.monitor_tab_focus ?? true,
      enable_camera: parsed.data.proctor_config?.enable_camera ?? false,
      max_warnings: parsed.data.proctor_config?.max_warnings ?? 3,
      auto_pause_on_limit: parsed.data.proctor_config?.auto_pause_on_limit ?? true,
      honor_code_accepted: parsed.data.proctor_config?.honor_code_accepted ?? true,
    };

    const sprintId = newId('spr');
    ws.activeSprint = {
      sprint_id: sprintId,
      task_id: task.task_id,
      task_name: taskName,
      detected_blocker: blocker,
      sprint_objective: plan.sprint_objective,
      sprint_track: plan.sprint_track,
      deliverables: deliverableDocs.length > 0 ? deliverableDocs : undefined,
      distraction_rule: plan.distraction_rule,
      success_criteria: plan.success_criteria,
      steps: plan.steps.map((st, i) => ({
        id: `st_${i + 1}`,
        text: st.text,
        why_it_matters: st.why_it_matters,
        how_to_do_it: st.how_to_do_it,
        example_hint: st.example_hint,
        proof_to_submit: st.proof_to_submit,
        step_kind: 'step_kind' in st ? st.step_kind : undefined,
        suggested_minutes: 'suggested_minutes' in st ? st.suggested_minutes : undefined,
        source_filename: 'source_filename' in st ? st.source_filename : undefined,
        source_section_title: 'source_section_title' in st ? st.source_section_title : undefined,
        source_excerpt: 'source_excerpt' in st ? st.source_excerpt : undefined,
        is_completed: false,
        verification_status: 'unverified',
        proof_attempts: [],
      })),
      planned_duration_sec: durationMin * 60,
      timer_status: 'idle',
      timer_started_epoch: null,
      paused_at_epoch: null,
      total_paused_sec: 0,
      final_remaining_sec: null,
      final_elapsed_sec: null,
      awaiting_reflection: false,
      finalized: false,
      source: parsed.data.source,
      verification_mode: parsed.data.verification_mode,
      proctor_enabled: proctorConfig.enabled,
      proctor_config: proctorConfig,
      proctor_eligibility: proctorEligibility,
      proctor_events: [],
      integrity_score: 100,
      proctor_violations: 0,
      proctor_flagged: false,
      proctor_pause_reason: null,
      is_recovery_sprint: Boolean(parsed.data.is_recovery_sprint),
      recovery_objective: parsed.data.recovery_objective?.trim() || null,
      recovery_recommendation_id: parsed.data.recovery_recommendation_id || null,
      coach_messages: [],
      created_at: nowIso(),
    };
    task.linked_sprint_id = sprintId;
    if (parsed.data.is_recovery_sprint) {
      ensureTaskRecoveryFields(task);
      task.recovery_status = 'recovering';
      task.recovery_dismissed_until = null;
      recordRecoveryEvent(task, {
        event_type: 'sprint_resumed',
        summary: `Started ${durationMin}-minute Recovery Sprint.`,
        detail: parsed.data.recovery_objective?.trim() || taskName,
        related_sprint_id: sprintId,
        dedupe_key: `resume_spr:${sprintId}`,
      });
      recordHistoryEvent(
        task,
        'recovery_resumed',
        `Started ${durationMin}-min Recovery Sprint: ${parsed.data.recovery_objective?.trim() || taskName.slice(0, 80)}`,
        sprintId,
        'Recovery Sprint'
      );
    }
    task.updated_at = nowIso();
    res.json(buildSnapshot(userId));
  } catch {
    res.status(500).json({ error: 'Could not create Focus Sprint.' });
  }
});

// Deterministic Sprint Timer State Controls (0 AI calls)
app.post('/api/sprints/timer', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const sprint = ws.activeSprint;
  if (!sprint) {
    res.status(404).json({ error: 'No active sprint.' });
    return;
  }
  const nowSec = Date.now() / 1000;
  const action = String(req.body?.action || '');

  if (!sprint.proctor_events) sprint.proctor_events = [];
  if (action === 'start') {
    sprint.timer_status = 'running';
    sprint.proctor_pause_reason = null;
    if (sprint.timer_started_epoch === null) {
      sprint.timer_started_epoch = nowSec;
      sprint.total_paused_sec = 0;
      if (sprint.proctor_enabled) {
        sprint.proctor_events.unshift({
          id: newId('prc'),
          type: 'session_started',
          severity: 'info',
          message: 'Proctored sprint session started. Focus monitoring active.',
          penalty: 0,
          timestamp: nowIso(),
        });
      }
    }
    sprint.paused_at_epoch = null;
  } else if (action === 'pause' && sprint.timer_status === 'running') {
    sprint.timer_status = 'paused';
    sprint.paused_at_epoch = nowSec;
  } else if (action === 'resume' && sprint.timer_status === 'paused' && sprint.paused_at_epoch !== null) {
    sprint.total_paused_sec += Math.max(0, nowSec - sprint.paused_at_epoch);
    sprint.paused_at_epoch = null;
    sprint.proctor_pause_reason = null;
    sprint.timer_status = 'running';
  } else if (action === 'finish' || action === 'expire') {
    const elapsed =
      sprint.timer_started_epoch === null
        ? 0
        : Math.max(
            0,
            Math.round(
              ((sprint.timer_status === 'paused' && sprint.paused_at_epoch ? sprint.paused_at_epoch : nowSec) -
                sprint.timer_started_epoch -
                sprint.total_paused_sec)
            )
          );
    const clampedElapsed = Math.min(sprint.planned_duration_sec, elapsed);
    sprint.final_elapsed_sec = action === 'expire' ? sprint.planned_duration_sec : clampedElapsed;
    sprint.final_remaining_sec = action === 'expire' ? 0 : Math.max(0, sprint.planned_duration_sec - clampedElapsed);
    sprint.timer_status = action === 'expire' ? 'completed_timer' : 'ended';
    sprint.proctor_pause_reason = null;
    sprint.awaiting_reflection = true;
    if (sprint.proctor_enabled) {
      sprint.proctor_events.unshift({
        id: newId('prc'),
        type: 'session_ended',
        severity: 'info',
        message: action === 'expire' ? 'Timer completed. Monitoring stopped.' : 'Session ended early by user.',
        penalty: 0,
        timestamp: nowIso(),
      });
    }
  }
  res.json(buildSnapshot(userId));
});

// Server-authoritative proctoring integrity event logger
app.post('/api/sprints/proctor-event', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const sprint = ws.activeSprint;
  if (!sprint) {
    res.status(404).json({ error: 'No active sprint.' });
    return;
  }

  const eventSchema = z.object({
    type: z.enum([
      'fullscreen_entered',
      'fullscreen_exit',
      'tab_hidden',
      'tab_returned',
      'window_blur',
      'camera_enabled',
      'camera_lost',
      'violation_acknowledged',
    ]),
    message: z.string().max(240).optional(),
    duration_sec: z.number().min(0).max(86400).optional(),
  });
  const parsed = eventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid proctor event payload.' });
    return;
  }

  if (!sprint.proctor_enabled) {
    res.json(buildSnapshot(userId));
    return;
  }

  if (!sprint.proctor_events) sprint.proctor_events = [];
  const { type, message, duration_sec } = parsed.data;
  const nowMs = Date.now();

  // Deduplicate rapid repeated events of the same type within 1.5s
  const lastSame = sprint.proctor_events.find((e) => e.type === type);
  if (lastSame && type !== 'violation_acknowledged' && type !== 'fullscreen_entered') {
    const ageMs = nowMs - Date.parse(lastSame.timestamp);
    if (Number.isFinite(ageMs) && ageMs < 1500) {
      res.json(buildSnapshot(userId));
      return;
    }
  }

  if (type === 'violation_acknowledged') {
    sprint.proctor_pause_reason = null;
    sprint.proctor_events.unshift({
      id: newId('prc'),
      type,
      severity: 'info',
      message: message?.trim() || 'User acknowledged proctor warning.',
      penalty: 0,
      timestamp: nowIso(),
    });
    res.json(buildSnapshot(userId));
    return;
  }

  // Only penalize integrity infractions while timer is actively running
  const isRunning = sprint.timer_status === 'running';
  const penaltyMap: Record<ProctorEventType, { severity: ProctorSeverity; penalty: number; defaultMsg: string }> = {
    session_started: { severity: 'info', penalty: 0, defaultMsg: 'Session started.' },
    fullscreen_entered: { severity: 'info', penalty: 0, defaultMsg: 'Entered proctored fullscreen lock.' },
    fullscreen_exit: {
      severity: 'warning',
      penalty: isRunning ? 10 : 0,
      defaultMsg: 'Exited fullscreen mode during active sprint.',
    },
    tab_hidden: {
      severity: 'warning',
      penalty: isRunning ? 12 : 0,
      defaultMsg: 'Switched away from the sprint tab.',
    },
    tab_returned: {
      severity: 'info',
      penalty: 0,
      defaultMsg:
        duration_sec && duration_sec > 0
          ? `Returned to sprint tab after ${Math.round(duration_sec)}s away.`
          : 'Returned to sprint tab.',
    },
    window_blur: {
      severity: 'warning',
      penalty: isRunning ? 5 : 0,
      defaultMsg: 'Sprint window lost focus.',
    },
    camera_enabled: { severity: 'info', penalty: 0, defaultMsg: 'Local camera check active.' },
    camera_lost: {
      severity: 'critical',
      penalty: isRunning ? 15 : 0,
      defaultMsg: 'Camera feed interrupted or obstructed during active sprint.',
    },
    auto_paused: {
      severity: 'critical',
      penalty: 0,
      defaultMsg: 'Sprint automatically paused after reaching warning limit.',
    },
    violation_acknowledged: { severity: 'info', penalty: 0, defaultMsg: 'Warning acknowledged.' },
    session_ended: { severity: 'info', penalty: 0, defaultMsg: 'Session ended.' },
  };

  const meta = penaltyMap[type];
  const event: ProctorEvent = {
    id: newId('prc'),
    type,
    severity: meta.penalty > 0 ? meta.severity : 'info',
    message: message?.trim() || meta.defaultMsg,
    duration_sec: duration_sec !== undefined ? Math.round(duration_sec) : undefined,
    penalty: meta.penalty,
    timestamp: nowIso(),
  };

  sprint.proctor_events.unshift(event);
  if (sprint.proctor_events.length > 60) {
    sprint.proctor_events = sprint.proctor_events.slice(0, 60);
  }

  // Deterministically recompute integrity score & violation count from real recorded events
  const totalPenalty = sprint.proctor_events.reduce((sum, e) => sum + (e.penalty || 0), 0);
  sprint.integrity_score = Math.max(0, Math.min(100, 100 - totalPenalty));
  const violations = sprint.proctor_events.filter(
    (e) => e.penalty > 0 && (e.type === 'tab_hidden' || e.type === 'fullscreen_exit' || e.type === 'camera_lost' || e.type === 'window_blur')
  ).length;
  sprint.proctor_violations = violations;

  const cfg = sprint.proctor_config;
  const maxWarnings = cfg?.max_warnings ?? 3;
  if (violations >= maxWarnings || sprint.integrity_score < 60) {
    sprint.proctor_flagged = true;
  }

  // Auto-pause if enabled and user hits a multiple of warning limit while running
  if (
    isRunning &&
    cfg?.auto_pause_on_limit &&
    meta.penalty > 0 &&
    violations > 0 &&
    violations >= maxWarnings &&
    !sprint.proctor_pause_reason
  ) {
    sprint.timer_status = 'paused';
    sprint.paused_at_epoch = Date.now() / 1000;
    sprint.proctor_pause_reason = `Warning limit reached (${violations}/${maxWarnings} focus infractions). Acknowledge to resume your proctored sprint.`;
    sprint.proctor_events.unshift({
      id: newId('prc'),
      type: 'auto_paused',
      severity: 'critical',
      message: `Sprint auto-paused after ${violations} focus warnings.`,
      penalty: 0,
      timestamp: nowIso(),
    });
  }

  res.json(buildSnapshot(userId));
});

// Real-time Open-Computer Screen Companion Guidance (Teach-Only, Sarvam Vision)
app.post('/api/sprints/screen-guide', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceRateLimit(req, res, userId, 'screen_guide', 12)) return;
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const sprint = ws.activeSprint;
    if (!sprint) {
      res.status(404).json({ error: 'No active sprint.' });
      return;
    }

    const schema = z.object({
      step_id: z.string().max(80).optional(),
      image_base64: z.string().min(64),
      mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional().default('image/jpeg'),
      trigger: z.enum(['auto_window_change', 'manual_check', 'snapshot_upload']).optional().default('manual_check'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid screen capture payload.' });
      return;
    }

    if (parsed.data.trigger === 'auto_window_change') {
      const autoCount = (sprint.screen_guide_history || []).filter(
        (item) => item.trigger === 'auto_window_change'
      ).length;
      if (autoCount >= MAX_AUTO_SCREEN_CHECKS_PER_SPRINT) {
        res.status(429).json({
          error: `Reached the ${MAX_AUTO_SCREEN_CHECKS_PER_SPRINT} auto-check credit guardrail for this sprint. You can still use "Check Now" manually.`,
        });
        return;
      }
    }

    const cleanBase64 = parsed.data.image_base64.replace(/^data:[^;]+;base64,/, '');
    const approxBytes = Math.round((cleanBase64.length * 3) / 4);
    if (approxBytes > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Screen frame is too large (max 5 MB). Try a lower resolution share.' });
      return;
    }

    const firstOpenIdx = sprint.steps.findIndex((s) =>
      sprint.verification_mode === 'strict' ? s.verification_status !== 'verified' : !s.is_completed
    );
    const fallbackIdx = firstOpenIdx >= 0 ? firstOpenIdx : 0;
    const requestedIdx = parsed.data.step_id
      ? sprint.steps.findIndex((s) => s.id === parsed.data.step_id)
      : -1;
    const stepIdx = requestedIdx >= 0 && requestedIdx <= fallbackIdx ? requestedIdx : fallbackIdx;
    const step = sprint.steps[stepIdx] || sprint.steps[0];
    if (!step) {
      res.status(400).json({ error: 'No sprint steps available.' });
      return;
    }

    const result = await analyzeLiveScreenForGuidance(userId, {
      taskText: sprint.task_name,
      stepNumber: stepIdx + 1,
      totalSteps: sprint.steps.length,
      stepText: step.text,
      howToDoIt: step.how_to_do_it,
      proofToSubmit: step.proof_to_submit,
      imageBase64: cleanBase64,
      mimeType: parsed.data.mime_type,
    });

    const suggestion: ScreenGuideSuggestion = {
      id: newId('scg'),
      checked_at: nowIso(),
      detected_context: result.detected_context,
      alignment: result.alignment,
      guidance: result.guidance,
      next_micro_action: result.next_micro_action,
      should_submit_proof: result.should_submit_proof,
      model_used: result.model_used,
      trigger: parsed.data.trigger,
    };

    if (!sprint.screen_guide_history) sprint.screen_guide_history = [];
    sprint.screen_guide_history.unshift(suggestion);
    if (sprint.screen_guide_history.length > 15) {
      sprint.screen_guide_history = sprint.screen_guide_history.slice(0, 15);
    }

    res.json({ suggestion, snapshot: buildSnapshot(userId) });
  } catch (err) {
    if (err instanceof SarvamApiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Could not analyze screen frame right now. Please retry.' });
  }
});

app.patch('/api/sprints/steps/:stepId', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const sprint = ws.activeSprint;
  if (!sprint) {
    res.status(404).json({ error: 'No active sprint.' });
    return;
  }
  const stepIdx = sprint.steps.findIndex((s) => s.id === req.params.stepId);
  if (stepIdx < 0) {
    res.status(404).json({ error: 'Sprint step not found.' });
    return;
  }
  const step = sprint.steps[stepIdx];
  const nextCompleted = Boolean(req.body?.is_completed);
  const blockerIdx = sprint.steps.slice(0, stepIdx).findIndex((prev) =>
    sprint.verification_mode === 'strict' ? prev.verification_status !== 'verified' : !prev.is_completed
  );
  if (nextCompleted && blockerIdx >= 0) {
    res.status(400).json({
      error: `Complete Step ${blockerIdx + 1} with a real outcome first before unlocking Step ${stepIdx + 1}.`,
    });
    return;
  }
  if (sprint.verification_mode === 'strict' && nextCompleted && step.verification_status !== 'verified') {
    res.status(400).json({
      error: 'Strict mode requires passing proof verification before completing this step. Submit your real outcome first.',
    });
    return;
  }
  step.is_completed = nextCompleted;
  if (sprint.verification_mode === 'flexible') {
    if (nextCompleted) {
      step.verification_status = step.verification_status === 'verified' ? 'verified' : 'self_checked';
    } else if (step.verification_status === 'self_checked') {
      step.verification_status = 'unverified';
    }
  }
  res.json(buildSnapshot(userId));
});

// Adaptive 4-step sprint: complete Prepare or Focus step (and persist resource/study notes)
app.post('/api/sprints/steps/:stepId/complete-adaptive', (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const sprint = ws.activeSprint;
  if (!sprint) {
    res.status(404).json({ error: 'No active sprint.' });
    return;
  }
  const stepIdx = sprint.steps.findIndex((s) => s.id === req.params.stepId);
  if (stepIdx < 0) {
    res.status(404).json({ error: 'Sprint step not found.' });
    return;
  }
  const blockerIdx = sprint.steps.slice(0, stepIdx).findIndex((prev) =>
    sprint.verification_mode === 'strict' ? prev.verification_status !== 'verified' : !prev.is_completed
  );
  if (blockerIdx >= 0) {
    res.status(400).json({ error: `Finish Step ${blockerIdx + 1} first before completing Step ${stepIdx + 1}.` });
    return;
  }
  const schema = z.object({
    resource_note: z.string().max(400).optional(),
    focus_notes: z.string().max(1500).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid step note payload.' });
    return;
  }
  const step = sprint.steps[stepIdx];
  if (sprint.verification_mode === 'strict' && (step.step_kind === 'prepare' || step.step_kind === 'focus')) {
    res.status(400).json({
      error: 'Strict Evidence Mode requires uploading a photo, voice note, file, or link and passing verification before unlocking the next step.',
    });
    return;
  }
  if (parsed.data.resource_note !== undefined) step.resource_note = parsed.data.resource_note.trim();
  if (parsed.data.focus_notes !== undefined) step.focus_notes = parsed.data.focus_notes.trim();

  if (step.step_kind === 'prepare' || step.step_kind === 'focus' || step.step_kind === 'review') {
    step.is_completed = true;
    step.verification_status = 'verified';
    if (!step.proof_attempts.some((a) => a.verdict === 'verified')) {
      const noteDetail =
        step.step_kind === 'prepare'
          ? step.resource_note || 'Resource and notebook prepared.'
          : step.step_kind === 'focus'
            ? step.focus_notes || 'Focused study/action block completed.'
            : 'Sprint results scorecard reviewed.';
      step.proof_attempts.unshift({
        attempt_id: newId('prf'),
        submitted_at: nowIso(),
        note_text: noteDetail,
        urls: [],
        attachments: [],
        model_used: 'adaptive-check',
        verdict: 'verified',
        matches_step: true,
        summary:
          step.step_kind === 'prepare'
            ? 'Preparation confirmed — unlocked Step 2.'
            : step.step_kind === 'focus'
              ? 'Focused session confirmed — unlocked Recall Check.'
              : 'Results scorecard reviewed.',
        observed_evidence: noteDetail.slice(0, 220),
        missing_requirements: [],
        retry_guidance: '',
      });
    }
  } else {
    res.status(400).json({ error: 'Use quiz or proof submission to verify this step.' });
    return;
  }

  res.json(buildSnapshot(userId));
});

// Adaptive 4-step sprint: generate 3 topic-specific recall quiz questions
app.post('/api/sprints/steps/:stepId/quiz/generate', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const sprint = ws.activeSprint;
    if (!sprint) {
      res.status(404).json({ error: 'No active sprint.' });
      return;
    }
    const step = sprint.steps.find((s) => s.id === req.params.stepId);
    if (!step) {
      res.status(404).json({ error: 'Sprint step not found.' });
      return;
    }
    const prepStep = sprint.steps.find((s) => s.step_kind === 'prepare');
    const focusStep = sprint.steps.find((s) => s.step_kind === 'focus');
    const resourceNote = String(req.body?.resource_note || prepStep?.resource_note || '').trim();
    const focusNotes = String(req.body?.focus_notes || focusStep?.focus_notes || '').trim();

    const generated = await generateRecallQuiz(
      userId,
      sprint.task_name,
      resourceNote,
      focusNotes,
      sprint.sprint_track || 'learning'
    );
    step.quiz_data = {
      topic: sprint.task_name,
      resource_note: resourceNote,
      focus_notes: focusNotes,
      mode: step.quiz_data?.mode || 'questions',
      questions: generated.questions,
      model_used: generated.model_used,
    };
    res.json({ quiz: step.quiz_data, snapshot: buildSnapshot(userId) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not generate recall quiz.' });
  }
});

// Adaptive 4-step sprint: evaluate recall quiz answers or 30-sec teach-back
app.post('/api/sprints/steps/:stepId/quiz/submit', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const sprint = ws.activeSprint;
    if (!sprint) {
      res.status(404).json({ error: 'No active sprint.' });
      return;
    }
    const stepIdx = sprint.steps.findIndex((s) => s.id === req.params.stepId);
    if (stepIdx < 0) {
      res.status(404).json({ error: 'Sprint step not found.' });
      return;
    }
    const blockerIdx = sprint.steps.slice(0, stepIdx).findIndex((prev) =>
      sprint.verification_mode === 'strict' ? prev.verification_status !== 'verified' : !prev.is_completed
    );
    if (blockerIdx >= 0) {
      res.status(400).json({ error: `Finish Step ${blockerIdx + 1} first before submitting Step ${stepIdx + 1}.` });
      return;
    }
    const schema = z.object({
      mode: z.enum(['questions', 'teach_back']),
      answers: z
        .array(z.object({ question_id: z.string(), user_answer: z.string().max(1500) }))
        .optional()
        .default([]),
      teach_back_text: z.string().max(2400).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid quiz submission.' });
      return;
    }

    const step = sprint.steps[stepIdx];
    const prepStep = sprint.steps.find((s) => s.step_kind === 'prepare');
    const focusStep = sprint.steps.find((s) => s.step_kind === 'focus');
    const resourceNote = step.quiz_data?.resource_note || prepStep?.resource_note || '';
    const focusNotes = step.quiz_data?.focus_notes || focusStep?.focus_notes || '';

    let questions = step.quiz_data?.questions || [];
    if (parsed.data.mode === 'questions' && questions.length === 0) {
      const gen = await generateRecallQuiz(
        userId,
        sprint.task_name,
        resourceNote,
        focusNotes,
        sprint.sprint_track || 'learning'
      );
      questions = gen.questions;
    }

    const evaluated = await evaluateRecallQuiz(userId, {
      taskName: sprint.task_name,
      resourceNote,
      mode: parsed.data.mode,
      questions,
      answers: parsed.data.answers,
      teachBackText: parsed.data.teach_back_text,
    });

    step.quiz_data = {
      topic: sprint.task_name,
      resource_note: resourceNote,
      focus_notes: focusNotes,
      questions,
      ...evaluated,
    };

    const passed = Boolean(evaluated.passed);
    step.verification_status = passed ? 'verified' : 'partial';
    step.is_completed = passed;

    step.proof_attempts.unshift({
      attempt_id: newId('prf'),
      submitted_at: nowIso(),
      note_text:
        parsed.data.mode === 'teach_back'
          ? parsed.data.teach_back_text
          : parsed.data.answers.map((a, i) => `Q${i + 1}: ${a.user_answer}`).join('\n'),
      urls: [],
      attachments: [],
      model_used: evaluated.model_used || 'local-rubric',
      verdict: passed ? 'verified' : 'partial',
      matches_step: passed,
      summary: evaluated.summary || (passed ? 'Recall check passed.' : 'Add more detail and retry.'),
      observed_evidence: `Recall score: ${evaluated.overall_score ?? 0}% (${parsed.data.mode === 'teach_back' ? 'Teach-Back' : '3-Question Quiz'})`,
      missing_requirements: evaluated.gap_notes || [],
      retry_guidance: passed ? '' : 'Expand your answer with concrete examples in your own words, then submit again.',
    });

    res.json({ quiz: step.quiz_data, snapshot: buildSnapshot(userId) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not evaluate recall check.' });
  }
});

// Stage 6: Submit real proof (screenshots, notes/code, PDFs/docs, URLs) for Sarvam verification
app.post('/api/sprints/steps/:stepId/verify', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceRateLimit(req, res, userId, 'proof_verify', 10)) return;
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const sprint = ws.activeSprint;
    if (!sprint) {
      res.status(404).json({ error: 'No active sprint.' });
      return;
    }
    const stepIdx = sprint.steps.findIndex((s) => s.id === req.params.stepId);
    if (stepIdx < 0) {
      res.status(404).json({ error: 'Sprint step not found.' });
      return;
    }
    const blockerIdx = sprint.steps.slice(0, stepIdx).findIndex((prev) =>
      sprint.verification_mode === 'strict' ? prev.verification_status !== 'verified' : !prev.is_completed
    );
    if (blockerIdx >= 0) {
      res.status(400).json({
        error: `Complete Step ${blockerIdx + 1} first with real proof before submitting for Step ${stepIdx + 1}.`,
      });
      return;
    }
    const step = sprint.steps[stepIdx];

    const imageSchema = z.object({
      name: z.string().min(1).max(160),
      mime_type: z.enum(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']),
      base64: z.string().min(16),
      size_bytes: z.number().nonnegative().optional(),
    });

    const docSchema = z.object({
      name: z.string().min(1).max(160),
      mime_type: z.string().max(120),
      base64: z.string().min(1),
      size_bytes: z.number().nonnegative().optional(),
    });

    const urlSchema = z
      .string()
      .trim()
      .url()
      .refine((v) => /^https?:\/\//i.test(v), 'Only http:// and https:// URLs are allowed.');

    const payloadSchema = z.object({
      note_text: z.string().max(15000).optional().default(''),
      urls: z.array(urlSchema).max(6).optional().default([]),
      images: z.array(imageSchema).max(4).optional().default([]),
      documents: z.array(docSchema).max(2).optional().default([]),
    });

    const parsed = payloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid proof submission.' });
      return;
    }

    const { note_text, urls, images, documents } = parsed.data;
    if (!note_text.trim() && urls.length === 0 && images.length === 0 && documents.length === 0) {
      res.status(400).json({
        error: 'Add at least one piece of proof (screenshot, note/code snippet, file, or reference link) before verifying.',
      });
      return;
    }

    const allowedDocExt = /\.(pdf|txt|md|markdown|csv|json|ts|tsx|js|jsx|py|sql|html|css)$/i;
    for (const doc of documents) {
      if (!allowedDocExt.test(doc.name) && doc.mime_type !== 'application/pdf' && !doc.mime_type.startsWith('text/')) {
        res.status(400).json({
          error: `Unsupported file type for "${doc.name}". Upload PDF, Markdown, TXT, CSV, JSON, or code files.`,
        });
        return;
      }
    }

    const totalBase64Chars =
      images.reduce((sum, img) => sum + img.base64.length, 0) +
      documents.reduce((sum, doc) => sum + doc.base64.length, 0);
    const approxBytes = Math.round((totalBase64Chars * 3) / 4);
    if (approxBytes > 10 * 1024 * 1024) {
      res.status(400).json({ error: 'Combined attachments exceed the 10 MB limit. Remove or compress a file and retry.' });
      return;
    }

    const result = await verifyStepProof(userId, {
      taskText: sprint.task_name,
      sprintObjective: sprint.sprint_objective,
      successCriteria: sprint.success_criteria,
      stepText: step.text,
      noteText: note_text,
      urls,
      images,
      documents,
    });

    const attachments: ProofAttachmentMeta[] = [];
    for (const img of images) {
      const cleanBase64 = img.base64.replace(/^data:[^;]+;base64,/, '');
      const mime = img.mime_type === 'image/jpg' ? 'image/jpeg' : img.mime_type;
      const estimatedSize = img.size_bytes ?? Math.round((cleanBase64.length * 3) / 4);
      attachments.push({
        id: newId('att'),
        kind: 'image',
        name: img.name,
        mime_type: mime,
        size_bytes: estimatedSize,
        thumbnail_data_url: cleanBase64.length <= 400_000 ? `data:${mime};base64,${cleanBase64}` : undefined,
      });
    }
    for (const doc of documents) {
      const excerptObj = result.document_excerpts.find((d) => d.name === doc.name);
      const cleanBase64 = doc.base64.replace(/^data:[^;]+;base64,/, '');
      attachments.push({
        id: newId('att'),
        kind: 'document',
        name: doc.name,
        mime_type: doc.mime_type,
        size_bytes: doc.size_bytes ?? Math.round((cleanBase64.length * 3) / 4),
        excerpt: excerptObj?.excerpt,
      });
    }
    for (const u of urls) {
      attachments.push({
        id: newId('att'),
        kind: 'url',
        name: u,
        url: u,
      });
    }

    const attempt: ProofAttempt = {
      attempt_id: newId('prf'),
      submitted_at: nowIso(),
      note_text: note_text.trim(),
      urls,
      inspected_urls: result.inspected_urls,
      attachments,
      model_used: result.model_used,
      verdict: result.verdict,
      matches_step: result.matches_step,
      summary: result.summary,
      observed_evidence: result.observed_evidence,
      missing_requirements: result.missing_requirements,
      retry_guidance: result.retry_guidance,
    };

    step.proof_attempts.unshift(attempt);

    if (result.verdict === 'verified') {
      step.verification_status = 'verified';
      step.is_completed = true;
    } else if (result.verdict === 'partial') {
      if (step.verification_status !== 'verified') {
        step.verification_status = 'partial';
        if (sprint.verification_mode === 'strict') {
          step.is_completed = false;
        }
      }
    } else {
      if (step.verification_status !== 'verified' && sprint.verification_mode === 'strict') {
        step.verification_status = 'unverified';
        step.is_completed = false;
      }
    }

    res.json(buildSnapshot(userId));
  } catch (err) {
    if (err instanceof SarvamApiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Proof verification encountered an unexpected error. Please retry.' });
  }
});

// Stage 6: Shrink a blocked sprint step into a tiny 2-minute micro-step
app.post('/api/sprints/steps/:stepId/micro-step', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const sprint = ws.activeSprint;
    if (!sprint) {
      res.status(404).json({ error: 'No active sprint.' });
      return;
    }
    const idx = sprint.steps.findIndex((s) => s.id === req.params.stepId);
    if (idx < 0) {
      res.status(404).json({ error: 'Sprint step not found.' });
      return;
    }
    const parentStep = sprint.steps[idx];
    const latest = parentStep.proof_attempts?.[0];
    const shrunk = await shrinkStepToMicroStep(userId, {
      taskName: sprint.task_name,
      stepText: parentStep.text,
      latestFeedback: latest ? `${latest.summary} ${latest.missing_requirements.join('; ')}` : 'User is stuck.',
    });

    const microId = newId('ms');
    sprint.steps.splice(idx, 0, {
      id: microId,
      text: shrunk.micro_step_text,
      why_it_matters: 'This tiny warm-up gets your first real piece on the page so the main step feels easy.',
      how_to_do_it: [
        'Spend just 2 minutes on this tiny slice — ignore perfection.',
        shrunk.starter_prompt,
        'Submit it right away to unlock retrying the full step.',
      ],
      example_hint: 'Even 3 rough bullets or 1 small screenshot counts as real momentum.',
      proof_to_submit: shrunk.starter_prompt,
      is_completed: false,
      verification_status: 'unverified',
      proof_attempts: [],
      is_micro_step: true,
      micro_step_parent_id: parentStep.id,
    });

    sprint.coach_messages.push({
      id: newId('msg'),
      role: 'assistant',
      content: `Added a 2-minute micro-step right before Step ${idx + 1}: "${shrunk.micro_step_text}". ${shrunk.starter_prompt}`,
      created_at: nowIso(),
    });

    res.json({ snapshot: buildSnapshot(userId), micro_step_id: microId, starter_prompt: shrunk.starter_prompt });
  } catch {
    res.status(500).json({ error: 'Could not create a 2-minute micro-step right now.' });
  }
});

// Live Accountability Coach
app.post('/api/sprints/coach', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceAiQuota(res, userId)) return;
    const ws = getOrCreateWorkspace(userId);
    const sprint = ws.activeSprint;
    if (!sprint) {
      res.status(404).json({ error: 'No active sprint.' });
      return;
    }
    const message = String(req.body?.message || '').trim();
    if (!message) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }

    const activeStepId = typeof req.body?.active_step_id === 'string' ? req.body.active_step_id : '';
    const activeStep =
      sprint.steps.find((s) => s.id === activeStepId) ||
      sprint.steps.find((s) => !s.is_completed) ||
      sprint.steps[0];
    const latestAttempt = activeStep?.proof_attempts?.[0];
    const latestProofFeedback = latestAttempt
      ? `Verdict: ${latestAttempt.verdict}. Summary: ${latestAttempt.summary}. Missing: ${latestAttempt.missing_requirements.join('; ') || 'none'}`
      : undefined;

    const nowSec = Date.now() / 1000;
    const elapsed =
      sprint.timer_started_epoch === null
        ? 0
        : (sprint.timer_status === 'paused' && sprint.paused_at_epoch ? sprint.paused_at_epoch : nowSec) -
          sprint.timer_started_epoch -
          sprint.total_paused_sec;
    const remainingMin = Math.max(0, Math.ceil((sprint.planned_duration_sec - elapsed) / 60));

    sprint.coach_messages.push({
      id: newId('msg'),
      role: 'user',
      content: message,
      created_at: nowIso(),
    });

    const reply = await generateCoachReply(userId, {
      taskName: sprint.task_name,
      objective: sprint.sprint_objective,
      completedCount: sprint.steps.filter((s) => s.is_completed).length,
      totalCount: sprint.steps.length,
      remainingMinutes: remainingMin,
      userMessage: message,
      activeStepText: activeStep?.text,
      activeStepHowTo: activeStep?.how_to_do_it,
      activeStepProofHint: activeStep?.proof_to_submit,
      latestProofFeedback,
    });

    sprint.coach_messages.push({
      id: newId('msg'),
      role: 'assistant',
      content: reply,
      created_at: nowIso(),
    });

    res.json(buildSnapshot(userId));
  } catch {
    res.status(500).json({ error: 'Coach could not respond right now.' });
  }
});

// Finalize Sprint Reflection & log to History + Semantic Memory
app.post('/api/sprints/finalize', async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const sprint = ws.activeSprint;
  if (!sprint) {
    res.status(404).json({ error: 'No active sprint.' });
    return;
  }
  const outcome = String(req.body?.outcome || 'Made partial progress');
  const reflection = String(req.body?.reflection || '').trim();
  const actualSec = sprint.final_elapsed_sec ?? Math.min(sprint.planned_duration_sec, 60);
  const verifiedSteps = sprint.steps.filter((s) => s.verification_status === 'verified').length;
  const selfCheckedSteps = sprint.steps.filter((s) => s.verification_status === 'self_checked').length;

  ws.sprintHistory.push({
    sprint_id: sprint.sprint_id,
    task_id: sprint.task_id,
    task_name: sprint.task_name,
    detected_blocker: sprint.detected_blocker,
    planned_duration_sec: sprint.planned_duration_sec,
    actual_duration_sec: actualSec,
    steps_completed: sprint.steps.filter((s) => s.is_completed).length,
    steps_verified: verifiedSteps,
    steps_self_checked: selfCheckedSteps,
    steps_total: sprint.steps.length,
    verification_mode: sprint.verification_mode,
    proctor_enabled: Boolean(sprint.proctor_enabled),
    integrity_score: sprint.proctor_enabled ? (sprint.integrity_score ?? 100) : undefined,
    proctor_violations: sprint.proctor_enabled ? (sprint.proctor_violations ?? 0) : undefined,
    proctor_flagged: sprint.proctor_enabled ? Boolean(sprint.proctor_flagged) : undefined,
    screen_guide_checks: (sprint.screen_guide_history || []).length,
    outcome,
    reflection,
    source: sprint.source,
    created_at: nowIso(),
  });

  await indexMemoryEntry(userId, ws.memories, {
    task_id: sprint.task_id || sprint.sprint_id,
    task_text: sprint.task_name,
    detected_blocker: sprint.detected_blocker,
    outcome,
    lesson: reflection || `${verifiedSteps} proof-verified and ${selfCheckedSteps} self-checked steps in ${Math.round(actualSec / 60)} min.`,
    created_at: nowIso(),
  });

  sprint.finalized = true;
  sprint.awaiting_reflection = false;
  sprint.outcome = outcome;
  sprint.reflection = reflection;
  ws.activeSprint = null;

  if (sprint.task_id) {
    const t = ws.tasks.get(sprint.task_id);
    if (t) {
      if (sprint.is_recovery_sprint) {
        ensureTaskRecoveryFields(t);
        const madeProgress = verifiedSteps > 0 || selfCheckedSteps > 0 || outcome === 'Completed the planned action';
        if (madeProgress) {
          recordRecoveryEvent(t, {
            event_type: 'action_recovered',
            summary: `Completed Recovery Sprint (${verifiedSteps} verified, ${selfCheckedSteps} self-checked).`,
            detail: reflection || outcome,
            related_sprint_id: sprint.sprint_id,
            dedupe_key: `rcv_done:${sprint.sprint_id}`,
          });
        }
      }
      // Only mark workflow_completed when user explicitly asks AND respects M26 verification state
      if (req.body?.mark_task_completed) {
        const tPlan = t.plan_id ? ws.plans.get(t.plan_id) || null : null;
        const m26 = computeTaskCompletionState(t, tPlan, ws.artifacts);
        if (!sprint.is_recovery_sprint || m26.phase === 'VERIFIED') {
          t.workflow_completed = true;
          t.current_stage = 'history';
        }
      }
      t.updated_at = nowIso();
      reconcileTask(ws, t);
    }
  }

  res.json(buildSnapshot(userId));
});

// Productivity Insights
app.get('/api/insights', async (req: Request, res: Response) => {
  const userId = getUserId(req);
  const ws = getOrCreateWorkspace(userId);
  const stats = computeInsightsStats(ws);
  const quotaCheck = consumeQuota(userId, isSarvamConfigured());
  const aiReport = quotaCheck.allowed
    ? await generateInsightsReport(userId, stats)
    : `Daily AI limit reached (${quotaCheck.used}/${quotaCheck.limit}). Your stats below are up to date; AI insights reset at UTC midnight.`;
  res.json({ ...stats, ai_report: aiReport, quota: getQuotaStatus(userId, isSarvamConfigured()) });
});

// Multimodal Sarvam proxy routes (voice STT, TTS, translate)
app.post('/api/voice/transcribe', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceRateLimit(req, res, userId, 'voice_stt', 12)) return;
    if (!enforceAiQuota(res, userId)) return;
    if (!isSarvamConfigured()) {
      res.status(503).json({
        error: 'Voice transcription requires SARVAM_API_KEY in server environment variables. Type your task below instead.',
      });
      return;
    }
    const audioBase64 = String(req.body?.audio_base64 || '');
    const filename = String(req.body?.filename || 'recording.webm');
    const mimeType = String(req.body?.mime_type || 'audio/webm');
    if (!audioBase64) {
      res.status(400).json({ error: 'No audio was captured.' });
      return;
    }
    if (audioBase64.length > 12 * 1024 * 1024) {
      res.status(400).json({ error: 'Audio clip is too large (max 8 MB).' });
      return;
    }
    const result = await sarvamSpeechToText(userId, audioBase64, filename, mimeType);
    res.json({ ...result, quota: getQuotaStatus(userId, isSarvamConfigured()) });
  } catch (err) {
    if (err instanceof SarvamApiError) {
      res.status(err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Could not transcribe that voice note. Please try again or type your task.' });
  }
});

app.post('/api/voice/tts', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceRateLimit(req, res, userId, 'voice_tts', 20)) return;
    if (!enforceAiQuota(res, userId)) return;
    if (!isSarvamConfigured()) {
      res.status(503).json({ error: 'Voice playback requires SARVAM_API_KEY on the server.' });
      return;
    }
    const text = String(req.body?.text || '').trim();
    const lang = String(req.body?.target_language_code || 'en-IN');
    if (!text) {
      res.status(400).json({ error: 'Nothing to read aloud.' });
      return;
    }
    const audioBase64 = await sarvamTextToSpeech(userId, text, lang);
    res.json({ audio_base64: audioBase64, quota: getQuotaStatus(userId, isSarvamConfigured()) });
  } catch (err) {
    if (err instanceof SarvamApiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Voice playback failed. Please try again.' });
  }
});

app.post('/api/translate', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    if (!enforceRateLimit(req, res, userId, 'translate', 25)) return;
    if (!enforceAiQuota(res, userId)) return;
    if (!isSarvamConfigured()) {
      res.status(503).json({ error: 'Translation requires SARVAM_API_KEY on the server.' });
      return;
    }
    const text = String(req.body?.text || '').trim();
    const targetLanguageCode = String(req.body?.target_language_code || 'hi-IN');
    const translated = await sarvamTranslate(userId, text, targetLanguageCode);
    res.json({ translated_text: translated, quota: getQuotaStatus(userId, isSarvamConfigured()) });
  } catch (err) {
    if (err instanceof SarvamApiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Translation failed. Please try again.' });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`[DoneSprint] Server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[DoneSprint] Failed to start server:', err);
  process.exit(1);
});
