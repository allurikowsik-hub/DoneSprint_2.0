import crypto from 'node:crypto';
import type {
  AgentPlan,
  AgentPlanStep,
  BlockerType,
  FocusSprintPlanLike,
  GuidedSprintStepPlan,
  InsightsSummary,
  MemoryMatch,
  PrismCheckResult,
  RecallQuizAnswerResult,
  RecallQuizQuestion,
  RegisteredToolName,
  SprintDeliverableDoc,
  SprintHistoryRecord,
  SprintTrack,
  StepQuizData,
  TaskAnalysisResult,
  UrlInspectionSummary,
  WorkflowTaskState,
} from './types-helper.js';
import { ALLOWED_BLOCKERS, TOOL_CATALOG, type ProofVerdict, type ScreenGuideAlignment } from '../src/shared/models.js';
import { sanitizeFilename } from '../src/shared/presenters.js';
import {
  SarvamApiError,
  getSarvamModels,
  isSarvamConfigured,
  loadPrompt,
  sarvamChat,
  sarvamChatJson,
  sarvamChatV2Json,
  sarvamParseDocument,
  sarvamPrismDecision,
  type V2ContentPart,
} from './sarvam.js';
import { inspectProofUrls } from './url_inspector.js';

function normalizeBlocker(raw: string): BlockerType {
  const s = (raw || '').trim().toLowerCase();
  const map: Array<[string, BlockerType]> = [
    ['clarity', 'Lack of clarity'],
    ['unclear', 'Lack of clarity'],
    ['overwhelm', 'Overwhelming task'],
    ['distract', 'Distraction'],
    ['fear', 'Fear of failure'],
    ['perfection', 'Fear of failure'],
    ['motivation', 'Low motivation'],
    ['time', 'Poor time management'],
    ['resource', 'Resource gap'],
  ];
  for (const [needle, canonical] of map) {
    if (s.includes(needle)) return canonical;
  }
  const exact = ALLOWED_BLOCKERS.find((b) => b.toLowerCase() === s);
  return exact || 'Unknown or other';
}

const FITNESS_TASK_RE = /\b(run|running|jog|jogging|sprint|walk|walking|workout|exercise|gym|push[\s-]?ups?|pull[\s-]?ups?|squats?|plank|stretch|yoga|cardio|cycling|bike|swim|swimming|hiit|meters?|metres?|km|kilometers?|miles?|laps?|5k|10k|marathon|fitness|train|training)\b/i;
const ERRAND_TASK_RE = /\b(clean|cleaning|tidy|laundry|dishes|grocery|groceries|shop|shopping|buy|cook|cooking|meal prep|errand|wash|vacuum|organize room|organize desk|declutter|water plants|walk the dog)\b/i;

function extractDistanceTarget(taskText: string): string | null {
  const m = taskText.match(/\b(\d+(?:\.\d+)?\s*(?:meters?|metres?|m|km|kilometers?|kilometres?|miles?|mi|laps?|minutes?|mins?|push[\s-]?ups?|pull[\s-]?ups?|squats?|reps?|sets?))\b/i);
  return m ? m[1].trim() : null;
}

function isRunningTask(taskText: string): boolean {
  return /\b(run|running|jog|jogging|sprint|400\s*m|800\s*m|5k|10k|marathon|laps?|track)\b/i.test(taskText);
}

function inferToolFromTask(taskText: string): Exclude<TaskAnalysisResult['suggested_action_tool'], never> {
  const low = taskText.toLowerCase();
  if (low.includes('interview')) return 'build_interview_package';
  if (FITNESS_TASK_RE.test(low) || ERRAND_TASK_RE.test(low)) return 'execute_checklist';
  if (low.includes('schedule') || low.includes('calendar') || low.includes('deadline') || low.includes('tomorrow')) {
    return 'create_schedule_plan';
  }
  if (low.includes('readme') || low.includes('portfolio') || low.includes('repo')) return 'create_project_readme';
  if (low.includes('resume') || low.includes('cv') || low.includes('essay') || low.includes('narrative') || low.includes('report')) {
    return 'create_action_guide';
  }
  if (low.includes('study') || low.includes('exam') || low.includes('learn')) return 'create_study_plan';
  if (low.includes('checklist') || low.includes('todo')) return 'execute_checklist';
  return 'create_document';
}

function inferBlockerLocally(taskText: string): { blocker: BlockerType; explanation: string; intervention: string } {
  const low = taskText.toLowerCase();
  if (FITNESS_TASK_RE.test(low)) {
    return {
      blocker: 'Low motivation',
      explanation: 'Getting dressed, warming up, and stepping out is usually the hardest friction point for a physical task.',
      intervention: 'Lower the barrier to just putting on your shoes and starting a 3-minute warm-up — momentum carries you through the session.',
    };
  }
  if (ERRAND_TASK_RE.test(low)) {
    return {
      blocker: 'Low motivation',
      explanation: 'Hands-on chores feel heavier before you start than once you are already moving.',
      intervention: 'Start with one visible 2-minute corner or single item first, then keep moving until the core task is done.',
    };
  }
  if (low.includes('tomorrow') || low.includes('deadline') || low.includes('urgent') || low.includes('due')) {
    return {
      blocker: 'Poor time management',
      explanation: 'A tight deadline creates urgency without a concrete block-by-block starting sequence.',
      intervention: 'Lock onto a realistic time-boxed prep schedule and complete one 15-minute starter block now.',
    };
  }
  if (low.includes('resume') || low.includes('portfolio') || low.includes('narrative') || low.includes('polish')) {
    return {
      blocker: 'Fear of failure',
      explanation: 'Open-ended self-presentation work invites perfectionism before a rough draft exists.',
      intervention: 'Produce a plain, rough structural draft first, then tighten phrasing in one focused pass.',
    };
  }
  if (low.includes('haven\'t started') || low.includes('big') || low.includes('entire') || low.includes('build')) {
    return {
      blocker: 'Overwhelming task',
      explanation: 'The full task feels too large to hold in your head at once, increasing starting friction.',
      intervention: 'Slice out one concrete first piece you can finish in 10–15 minutes right away.',
    };
  }
  return {
    blocker: 'Lack of clarity',
    explanation: 'Without a clear ordered sequence of real actions, attention bounces between planning options instead of executing.',
    intervention: 'Pick the single smallest concrete starting step and complete it right away.',
  };
}

export async function analyzeTask(
  userId: string,
  taskText: string,
  extraContext = '',
  similarMemories: MemoryMatch[] = []
): Promise<TaskAnalysisResult> {
  if (isSarvamConfigured()) {
    try {
      const sysPrompt = `${loadPrompt('system_prompt.txt')}\n\n${loadPrompt('task_analysis.txt')}`;
      const memoryNote =
        similarMemories.length > 0
          ? `\n\nSimilar past tasks from user memory:\n${similarMemories
              .map((m) => `- "${m.task_text}" (blocker: ${m.detected_blocker}, outcome: ${m.outcome}) — lesson: ${m.lesson}`)
              .join('\n')}`
          : '';
      const userPrompt = extraContext.trim()
        ? `Task: ${taskText}\n\nAdditional context:\n${extraContext.trim()}${memoryNote}`
        : `Task: ${taskText}${memoryNote}`;
      return await sarvamChatJson(
        {
          userId,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.25,
          maxTokens: 900,
        },
        (obj) => {
          const score = Math.max(0, Math.min(1, Number(obj.confidence_level ?? 0.72) || 0.72));
          const suggested = String(obj.suggested_action_tool || 'create_document').toLowerCase();
          const validTools = new Set([...TOOL_CATALOG.map((t) => t.name), 'none']);
          return {
            task_summary: String(obj.task_summary || taskText).slice(0, 480),
            complexity: (['low', 'medium', 'high'].includes(String(obj.complexity)) ? String(obj.complexity) : 'medium') as 'low' | 'medium' | 'high',
            detected_blocker: normalizeBlocker(String(obj.detected_blocker || '')),
            blocker_explanation: String(obj.blocker_explanation || 'Starting friction comes from an unclear or oversized first step.'),
            confidence_level: Number(score.toFixed(2)),
            confidence_label: score >= 0.75 ? 'high' : score >= 0.45 ? 'medium' : 'low',
            recommended_intervention: String(obj.recommended_intervention || 'Start with one small concrete deliverable.'),
            missing_information: Array.isArray(obj.missing_information) ? obj.missing_information.map(String).slice(0, 5) : [],
            action_steps: Array.isArray(obj.action_steps) && obj.action_steps.length > 0
              ? obj.action_steps.map(String).filter((s) => !GENERIC_STEP_RE.test(s)).slice(0, 6)
              : buildDomainFallbackLessons(taskText, 20).map((s) => s.text),
            first_action: String(obj.first_action || `Open your notes and write the single target outcome for: ${taskText.slice(0, 80)}`),
            estimated_time: String(obj.estimated_time || '45 minutes across 3 sprints'),
            success_criteria: String(obj.success_criteria || 'One verified deliverable saved and starter sprint completed.'),
            suggested_action_tool: (validTools.has(suggested) ? suggested : inferToolFromTask(taskText)) as TaskAnalysisResult['suggested_action_tool'],
          };
        }
      );
    } catch {
      // Fall through cleanly to local structured analysis
    }
  }

  const inferred = inferBlockerLocally(taskText);
  const suggested = inferToolFromTask(taskText);
  const lowTask = taskText.toLowerCase();
  const targetQty = extractDistanceTarget(taskText);

  if (FITNESS_TASK_RE.test(lowTask)) {
    const running = isRunningTask(taskText);
    const label = targetQty || (running ? 'target run distance' : 'target workout set');
    return {
      task_summary: taskText.length > 140 ? taskText.slice(0, 140).trim() + '…' : taskText.trim(),
      complexity: 'low',
      detected_blocker: inferred.blocker,
      blocker_explanation: inferred.explanation,
      confidence_level: 0.84,
      confidence_label: 'high',
      recommended_intervention: inferred.intervention,
      missing_information: [
        'Where you plan to do it (track, park, road, gym, or home)',
        'Preferred time today and target pace/effort level',
      ],
      action_steps: running
        ? [
            `Put on running shoes, hydrate lightly, and pick a safe flat route or track for ${label}`,
            `Warm up for 3–5 minutes with brisk walking, leg swings, and light ankle/hip mobility`,
            `Run ${label} at a steady, controlled effort (focus on relaxed shoulders and breathing)`,
            `Cool down with 2–3 minutes of slow walking and stretch calves, quads, and hamstrings`,
            `Log your finish time, distance (${label}), and how your body felt`,
          ]
        : [
            `Clear a safe space, put on workout gear, and fill a water bottle`,
            `Warm up joints and raise your heart rate gently for 3–5 minutes`,
            `Complete ${label} with controlled form and short rest pauses if needed`,
            `Cool down, stretch the muscles you worked, and log your result`,
          ],
      first_action: running
        ? 'Put on your running shoes, grab water, and step outside for a 2-minute walk.'
        : 'Put on your workout gear and spend 2 minutes warming up your joints.',
      estimated_time: running ? '10–15 minutes including warm-up and cooldown' : '15–25 minutes including warm-up and cooldown',
      success_criteria: running
        ? `Completed ${label} plus warm-up/cooldown, with your finish time or distance logged.`
        : `Completed ${label} safely with a short cooldown and quick session note logged.`,
      suggested_action_tool: 'execute_checklist',
    };
  }

  if (ERRAND_TASK_RE.test(lowTask)) {
    return {
      task_summary: taskText.length > 140 ? taskText.slice(0, 140).trim() + '…' : taskText.trim(),
      complexity: 'low',
      detected_blocker: inferred.blocker,
      blocker_explanation: inferred.explanation,
      confidence_level: 0.80,
      confidence_label: 'high',
      recommended_intervention: inferred.intervention,
      missing_information: ['Any specific items, area, or deadline to finish by'],
      action_steps: [
        'Gather the quick supplies or list you need before starting',
        `Start with the smallest visible section of "${taskText.slice(0, 60)}"`,
        'Finish the main pass straight through without stopping to over-optimize',
        'Do a quick final check and put tools or items back in place',
      ],
      first_action: 'Spend 2 minutes clearing or gathering what you need to begin.',
      estimated_time: '15–30 minutes',
      success_criteria: 'The physical space or errand is visibly finished and put away.',
      suggested_action_tool: 'execute_checklist',
    };
  }

  return {
    task_summary: taskText.length > 140 ? taskText.slice(0, 140).trim() + '…' : taskText.trim(),
    complexity: lowTask.includes('interview') || lowTask.includes('project') ? 'high' : 'medium',
    detected_blocker: inferred.blocker,
    blocker_explanation: inferred.explanation,
    confidence_level: 0.78,
    confidence_label: 'high',
    recommended_intervention: inferred.intervention,
    missing_information: [
      'Exact deadline or target time slot',
      'Any specific topics, links, or notes you want prioritized',
    ],
    action_steps: buildDomainFallbackLessons(taskText, 20).map((s) => s.text),
    first_action: `Spend 2 minutes clarifying the exact finished outcome for: "${taskText.slice(0, 72)}"`,
    estimated_time: suggested === 'build_interview_package' ? '60–90 minutes across 3 focused blocks' : '30–45 minutes across 2 focused blocks',
    success_criteria: `Concrete, verifiable progress completed on "${taskText.slice(0, 72)}".`,
    suggested_action_tool: suggested,
  };
}

export function hashStepInput(toolName: string, args: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify({ toolName, args })).digest('hex').slice(0, 16);
}

export async function generateExecutionPlan(
  userId: string,
  task: WorkflowTaskState
): Promise<{ summary: string; steps: Array<Omit<AgentPlanStep, 'updated_at'>> }> {
  const analysis = task.analysis_summary;
  const preferredTool = (analysis?.suggested_action_tool && analysis.suggested_action_tool !== 'none'
    ? analysis.suggested_action_tool
    : inferToolFromTask(task.task_text)) as RegisteredToolName;

  if (isSarvamConfigured()) {
    try {
      const catalogText = TOOL_CATALOG.map((t) => `- ${t.name}: ${t.description} Fields: ${Object.keys(t.default_fields).join(', ')}`).join('\n');
      const sysPrompt = `${loadPrompt('system_prompt.txt')}\n\n${loadPrompt('agent_planner.txt')}`;
      const userPrompt = `Goal: ${task.task_text}\nAnalysis summary: ${analysis?.task_summary || ''}\nBlocker: ${analysis?.detected_blocker || ''}\n\nREGISTERED TOOLS:\n${catalogText}`;
      const result = await sarvamChatJson(
        {
          userId,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.25,
          maxTokens: 1000,
        },
        (obj) => {
          const validNames = new Set(TOOL_CATALOG.map((t) => t.name));
          const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
          const steps = rawSteps
            .slice(0, 3)
            .map((s, idx) => {
              const rec = s as Record<string, unknown>;
              const tName = String(rec.tool_name || preferredTool);
              const safeTool = (validNames.has(tName as RegisteredToolName) ? tName : preferredTool) as RegisteredToolName;
              const rawArgs = (rec.arguments && typeof rec.arguments === 'object' ? rec.arguments : {}) as Record<string, string | number | boolean | string[]>;
              const stepId = String(rec.step_id || `step_${idx + 1}`);
              return {
                step_id: stepId,
                title: String(rec.title || `Prepare ${safeTool.replace(/_/g, ' ')}`),
                tool_name: safeTool,
                rationale: String(rec.rationale || 'Moves the task from planning into verified tangible output.'),
                arguments: Object.keys(rawArgs).length > 0 ? rawArgs : { ...TOOL_CATALOG.find((t) => t.name === safeTool)!.default_fields },
                depends_on: Array.isArray(rec.depends_on) ? rec.depends_on.map(String) : [],
                requires_approval: true,
                status: 'proposed' as const,
                input_hash: hashStepInput(safeTool, rawArgs),
                approved_hash: null,
                artifact_id: null,
                filename: null,
                content_markdown: null,
                companion_ics_filename: null,
                companion_ics_content: null,
                verification: null,
                error: null,
              };
            });
          if (steps.length === 0) throw new Error('Empty steps');
          return {
            summary: String(obj.summary || 'Structured plan to produce and verify deliverables before your focus sprint.'),
            steps,
          };
        }
      );
      return result;
    } catch {
      // Fallback below
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const steps: Array<Omit<AgentPlanStep, 'updated_at'>> = [];

  if (preferredTool === 'build_interview_package') {
    const args1 = {
      target_role: task.task_text.replace(/i have an|tomorrow|but i haven't started preparing\.?/gi, '').trim() || 'Software Developer',
      experience_level: 'Intermediate',
      hours_until_interview: 18,
      tech_focus: 'Core fundamentals, APIs, SQL, system design basics',
      question_count: 8,
    };
    steps.push({
      step_id: 'step_1',
      title: 'Build complete interview preparation pack',
      tool_name: 'build_interview_package',
      rationale: 'Gives you targeted technical and HR questions, answer guidance, and a starter drill immediately.',
      arguments: args1,
      depends_on: [],
      requires_approval: true,
      status: 'proposed',
      input_hash: hashStepInput('build_interview_package', args1),
    });
    const args2 = {
      goal_title: 'Interview Prep Sprint Schedule',
      tasks_to_schedule: 'Review core concepts, Practice technical Q&A aloud, Prepare STAR behavioral stories, Final 15-min mock drill',
      start_date: today,
      daily_start_time: '09:00',
      block_minutes: 45,
      days: 1,
      export_ics: true,
    };
    steps.push({
      step_id: 'step_2',
      title: 'Create time-boxed prep schedule (.md + .ics)',
      tool_name: 'create_schedule_plan',
      rationale: 'Turns preparation into concrete calendar blocks you can download and follow.',
      arguments: args2,
      depends_on: ['step_1'],
      requires_approval: true,
      status: 'proposed',
      input_hash: hashStepInput('create_schedule_plan', args2),
    });
  } else if (preferredTool === 'create_project_readme') {
    const args1 = {
      project_name: 'Portfolio App',
      description: task.task_text,
      tech_stack: 'TypeScript, React, Node.js',
      key_features: 'Core workflow, clean responsive interface, verified outputs',
    };
    steps.push({
      step_id: 'step_1',
      title: 'Draft project README overview',
      tool_name: 'create_project_readme',
      rationale: 'Creates a clean, shippable README structure covering overview, stack, features, and setup.',
      arguments: args1,
      depends_on: [],
      requires_approval: true,
      status: 'proposed',
      input_hash: hashStepInput('create_project_readme', args1),
    });
    const args2 = {
      task_title: 'Portfolio Launch Checklist',
      items: 'Review generated README, Verify setup commands work locally, Add screenshots and demo link, Push final commit',
    };
    steps.push({
      step_id: 'step_2',
      title: 'Build execution checklist report',
      tool_name: 'execute_checklist',
      rationale: 'Tracks what DoneSprint prepared versus what you still need to confirm manually.',
      arguments: args2,
      depends_on: ['step_1'],
      requires_approval: true,
      status: 'proposed',
      input_hash: hashStepInput('execute_checklist', args2),
    });
  } else if (preferredTool === 'create_schedule_plan') {
    const args1 = {
      goal_title: task.task_text.slice(0, 72),
      tasks_to_schedule: 'Confirm deliverables and scope, Complete rough first draft, Review and fix gaps, Final check and submission',
      start_date: today,
      daily_start_time: '09:00',
      block_minutes: 45,
      days: 2,
      export_ics: true,
    };
    steps.push({
      step_id: 'step_1',
      title: 'Generate time-blocked deadline schedule (.md + .ics)',
      tool_name: 'create_schedule_plan',
      rationale: 'Replaces deadline anxiety with concrete calendar blocks and a downloadable .ics file.',
      arguments: args1,
      depends_on: [],
      requires_approval: true,
      status: 'proposed',
      input_hash: hashStepInput('create_schedule_plan', args1),
    });
  } else {
    const spec = TOOL_CATALOG.find((t) => t.name === preferredTool) || TOOL_CATALOG[2];
    const args = {
      ...spec.default_fields,
      ...(spec.name === 'create_action_guide'
        ? { document_title: task.task_text.slice(0, 72), task_goal: task.task_text }
        : spec.name === 'create_document'
          ? { title: task.task_text.slice(0, 72), objective: task.task_text }
          : spec.name === 'create_study_plan'
            ? { subject_or_goal: task.task_text.slice(0, 72) }
            : {}),
    };
    steps.push({
      step_id: 'step_1',
      title: `Prepare ${spec.display_name}`,
      tool_name: spec.name,
      rationale: 'Produces a verified, editable first draft so you can start executing immediately.',
      arguments: args,
      depends_on: [],
      requires_approval: true,
      status: 'proposed',
      input_hash: hashStepInput(spec.name, args),
    });
  }

  return {
    summary: `A focused ${steps.length}-step plan designed to unblock "${task.task_text.slice(0, 64)}" with verified deliverables before your sprint.`,
    steps,
  };
}

export function buildIcsContent(title: string, startDate: string, startTime: string, blockMinutes: number, days: number, tasks: string[]): string {
  const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? startDate : new Date().toISOString().slice(0, 10);
  const [hh, mm] = /^\d{2}:\d{2}$/.test(startTime) ? startTime.split(':').map(Number) : [9, 0];
  const pad = (n: number) => String(n).padStart(2, '0');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DoneSprint//Execution Schedule//EN',
    'CALSCALE:GREGORIAN',
  ];

  const cleanTasks = tasks.length > 0 ? tasks : ['Focused Draft Sprint', 'Review & Verify'];
  const totalSlots = Math.max(cleanTasks.length, 2);
  let dateCursor = new Date(`${baseDate}T00:00:00Z`);
  let hourOffset = hh * 60 + mm;
  let dayIdx = 0;

  for (let i = 0; i < totalSlots; i++) {
    if (i > 0 && i % Math.ceil(totalSlots / Math.max(1, days)) === 0 && dayIdx + 1 < days) {
      dayIdx += 1;
      dateCursor = new Date(dateCursor.getTime() + 86400000);
      hourOffset = hh * 60 + mm;
    }
    const startH = Math.floor(hourOffset / 60) % 24;
    const startM = hourOffset % 60;
    const endTotal = hourOffset + blockMinutes;
    const endH = Math.floor(endTotal / 60) % 24;
    const endM = endTotal % 60;
    const ymd = dateCursor.toISOString().slice(0, 10).replace(/-/g, '');
    const dtStart = `${ymd}T${pad(startH)}${pad(startM)}00`;
    const dtEnd = `${ymd}T${pad(endH)}${pad(endM)}00`;
    const label = cleanTasks[i % cleanTasks.length].replace(/[,;\n]/g, ' ').trim();
    lines.push(
      'BEGIN:VEVENT',
      `UID:donesprint-${ymd}-${i}@donesprint.local`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${title.slice(0, 40)} — ${label}`,
      `DESCRIPTION:Scheduled by DoneSprint focus block (${blockMinutes} min).`,
      'END:VEVENT'
    );
    hourOffset += blockMinutes + 15;
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export async function generateToolDeliverable(
  userId: string,
  toolName: RegisteredToolName,
  args: Record<string, unknown>
): Promise<{
  title: string;
  filename: string;
  contentMarkdown: string;
  companionIcsFilename?: string;
  companionIcsContent?: string;
}> {
  if (isSarvamConfigured()) {
    try {
      const sysPrompt = `${loadPrompt('system_prompt.txt')}\n\n${loadPrompt('action_engine.txt')}`;
      const userPrompt = `Tool: ${toolName}\nValidated Inputs:\n${JSON.stringify(args, null, 2)}`;
      const generated = await sarvamChatJson(
        {
          userId,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.35,
          maxTokens: 1600,
        },
        (obj) => ({
          title: String(obj.title || toolName.replace(/_/g, ' ')),
          filename: sanitizeFilename(String(obj.suggested_filename || `${toolName}.md`), toolName),
          contentMarkdown: String(obj.content_markdown || ''),
        })
      );
      if (generated.contentMarkdown.trim().length >= 120) {
        if (toolName === 'create_schedule_plan' && args.export_ics !== false) {
          const tasks = String(args.tasks_to_schedule || '')
            .split(/[\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          const ics = buildIcsContent(
            String(args.goal_title || 'DoneSprint Schedule'),
            String(args.start_date || ''),
            String(args.daily_start_time || '09:00'),
            Number(args.block_minutes || 45),
            Number(args.days || 2),
            tasks
          );
          return {
            ...generated,
            companionIcsFilename: generated.filename.replace(/\.md$/i, '.ics'),
            companionIcsContent: ics,
          };
        }
        return generated;
      }
    } catch {
      // Fallback below
    }
  }

  // Deterministic high-quality structured deliverables
  if (toolName === 'build_interview_package') {
    const role = String(args.target_role || 'Software Developer');
    const level = String(args.experience_level || 'Intermediate');
    const hours = Number(args.hours_until_interview || 18);
    const focus = String(args.tech_focus || 'Core fundamentals, APIs, SQL, system design');
    const filename = sanitizeFilename(`interview_pack_${role}.md`, 'interview_pack');
    const contentMarkdown = `# Interview Preparation Pack — ${role}

**Level:** ${level}  
**Time Window:** ${hours} hours until interview  
**Focus Areas:** ${focus}

## 1. Technical Questions & Answer Guidance

1. **How do you break down a complex feature or debugging issue in ${role} work?**  
   *Answer guidance:* Walk through reproducing the problem, narrowing the boundary, checking logs/tests, and verifying the fix with minimal blast radius.
2. **Which core trade-offs matter most when designing APIs or data models for ${focus}?**  
   *Answer guidance:* Mention clarity, validation at boundaries, latency vs consistency, indexing, and failure recovery.
3. **Describe a production bug or performance bottleneck you solved recently. What did you measure?**  
   *Answer guidance:* Quantify the symptom, root cause, fix, and regression check you added.
4. **How do you ensure code quality and maintainability under a tight deadline?**  
   *Answer guidance:* Keep changes modular, write focused tests around critical paths, and document key assumptions.

## 2. HR & Behavioral Questions (STAR Format)

5. **Tell me about a time you disagreed with a teammate on a technical decision. How did you resolve it?**  
   *Answer guidance:* Use Situation → Task → Action → Result. Stay factual and highlight shared outcomes.
6. **Tell me about a task you delayed or found overwhelming and how you got back on track.**  
   *Answer guidance:* Emphasize breaking scope into smaller deliverables, early communication, and measurable checkpoints.
7. **Why this ${role} role, and what is your strongest strength you bring on day one?**  
   *Answer guidance:* Tie 1–2 concrete past projects directly to the team's goals.
8. **What questions do you want to ask the interviewer at the end?**  
   *Answer guidance:* Ask about onboarding milestones, how success is measured in the first 90 days, and engineering review practices.

## 3. Time-Boxed Preparation Schedule

| Time Block | Duration | Focus |
| --- | --- | --- |
| Block 1 | 30 min | Review core fundamentals for ${focus} |
| Block 2 | 45 min | Speak answers aloud for Questions 1–4 without reading notes |
| Block 3 | 30 min | Draft STAR bullet stories for Questions 5–7 |
| Block 4 | 15 min | **Starter Mock Drill:** Answer 2 technical + 1 HR question under timer |

## 4. Immediate 15-Minute Practice Drill

- Pick Questions 1, 3, and 5 above.
- Start a **15-Minute Focus Sprint** in DoneSprint.
- Record or speak a 90-second answer for each, then jot down one improvement bullet per answer.
`;
    return { title: `Interview Preparation Pack — ${role}`, filename, contentMarkdown };
  }

  if (toolName === 'create_schedule_plan') {
    const title = String(args.goal_title || 'Execution Schedule');
    const tasks = String(args.tasks_to_schedule || 'Confirm scope, Draft deliverable, Review & refine, Final check')
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const startDate = String(args.start_date || new Date().toISOString().slice(0, 10));
    const startTime = String(args.daily_start_time || '09:00');
    const blockMinutes = Math.max(15, Number(args.block_minutes || 45));
    const days = Math.max(1, Number(args.days || 2));
    const filename = sanitizeFilename(`schedule_${title}.md`, 'schedule');
    const rows = tasks.map((t, i) => `| Day ${Math.min(days, Math.floor(i / Math.max(1, Math.ceil(tasks.length / days))) + 1)} · Block ${i + 1} | ${startTime} (+${i * (blockMinutes + 15)}m) | ${blockMinutes} min | ${t} |`);
    const contentMarkdown = `# ${title}

**Start Date:** ${startDate}  
**Block Duration:** ${blockMinutes} minutes (with 15-minute reset breaks)  
**Span:** ${days} day(s)

## Time-Blocked Schedule

| Slot | Start | Duration | Deliverable |
| --- | --- | --- | --- |
${rows.join('\n')}

## Execution Rules

- Keep only one work window open per block.
- When a block ends, pause and capture your next smallest action before starting the break.
- Import the companion \`.ics\` calendar file into your calendar app to lock these blocks.
`;
    const companionIcsFilename = args.export_ics !== false ? filename.replace(/\.md$/i, '.ics') : undefined;
    const companionIcsContent = args.export_ics !== false ? buildIcsContent(title, startDate, startTime, blockMinutes, days, tasks) : undefined;
    return { title, filename, contentMarkdown, companionIcsFilename, companionIcsContent };
  }

  if (toolName === 'create_project_readme') {
    const name = String(args.project_name || 'Portfolio Project');
    const desc = String(args.description || 'A practical project solving a focused real-world problem.');
    const stack = String(args.tech_stack || 'TypeScript, React, Node.js');
    const features = String(args.key_features || 'Core workflow, clean UI, automated verification')
      .split(/[\n,;]+/)
      .map((s) => `- ${s.trim()}`)
      .filter((s) => s.length > 2)
      .join('\n');
    const filename = sanitizeFilename(`readme_${name}.md`, 'readme');
    const contentMarkdown = `# ${name}

${desc}

## Features

${features || '- End-to-end core workflow\n- Responsive user interface'}

## Tech Stack

- ${stack}

## Getting Started

1. Clone the repository and install dependencies:
   \`\`\`bash
   npm install
   \`\`\`
2. Configure environment variables in \`.env\` (see \`.env.example\`).
3. Start the development server:
   \`\`\`bash
   npm run dev
   \`\`\`

## Usage & Verification

- Walk through the primary user flow from start to finish.
- Confirm builds pass cleanly with \`npm run build\`.
`;
    return { title: `${name} — README`, filename, contentMarkdown };
  }

  if (toolName === 'generate_interview_questions') {
    const topic = String(args.role_or_topic || 'Software Developer');
    const filename = sanitizeFilename(`questions_${topic}.md`, 'interview_questions');
    const contentMarkdown = `# Practice Interview Questions — ${topic}

**Level:** ${String(args.experience_level || 'Intermediate')}  
**Focus:** ${String(args.focus_areas || 'Fundamentals, debugging, architecture')}

1. **What are the core design principles you apply when working on ${topic}?**  
   *Hint:* Structure around reliability, readability, and measurable outcomes.
2. **Walk through how you debug a failure when you have limited logs.**  
   *Hint:* Discuss isolating inputs, binary search across boundaries, and verification.
3. **What trade-off did you make recently that you would revisit?**  
   *Hint:* Show honest reflection and concrete learnings.
4. **How do you prioritize work when multiple tasks feel urgent?**  
   *Hint:* Explain impact vs deadline framing and early stakeholder updates.
5. **Explain a technical concept from ${topic} to a non-technical teammate.**  
   *Hint:* Focus on the practical outcome before the implementation mechanism.
`;
    return { title: `Practice Interview Questions — ${topic}`, filename, contentMarkdown };
  }

  if (toolName === 'create_study_plan') {
    const subj = String(args.subject_or_goal || 'Core Study Goal');
    const days = Math.max(1, Math.min(14, Number(args.timeframe_days || 7)));
    const mins = Number(args.daily_minutes || 45);
    const topics = String(args.topics || 'Foundations, Core Patterns, Practice Problems')
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const filename = sanitizeFilename(`study_plan_${subj}.md`, 'study_plan');
    const schedule = Array.from({ length: days }, (_, idx) => {
      const topic = topics[idx % Math.max(1, topics.length)] || 'Core Review';
      return `- **Day ${idx + 1} (${mins} min):** Active recall + focused drill on *${topic}*. Checkpoint: summarize 3 key takeaways from memory.`;
    }).join('\n');
    const contentMarkdown = `# Personalized Study Plan — ${subj}

**Duration:** ${days} days · ${mins} minutes/day  
**Level:** ${String(args.current_level || 'Intermediate')}

## Daily Schedule & Checkpoints

${schedule}

## First 15-Minute Starter Sprint

- Pick Day 1's topic and test yourself for 10 minutes before opening reference notes.
- Spend 5 minutes closing the single biggest knowledge gap you spotted.
`;
    return { title: `Study Plan — ${subj}`, filename, contentMarkdown };
  }

  if (toolName === 'create_action_guide') {
    const title = String(args.document_title || 'Action Guide');
    const docType = String(args.document_type || 'General Document');
    const goal = String(args.task_goal || 'Produce a structured, polished draft.');
    const filename = sanitizeFilename(`action_guide_${title}.md`, 'action_guide');
    const contentMarkdown = `# ${title}

**Type:** ${docType}  
**Goal:** ${goal}

## Structural Blueprint

1. **Opening Positioning:** Lead with a concise 2-sentence narrative tying your work directly to the target outcome.
2. **Evidence & Impact Points:** Replace vague duties with measurable outcomes (action → tool/method → result).
3. **Cohesion Pass:** Trim redundant adjectives, align terminology across sections, and keep bullets scannable.

## Action Checklist

- Write a rough, unedited pass for every section first (zero perfectionism).
- Rewrite the top 3 bullets to start with strong verbs and clear outcomes.
- Read the entire draft aloud once to spot clunky transitions.
`;
    return { title, filename, contentMarkdown };
  }

  if (toolName === 'execute_checklist') {
    const title = String(args.task_title || 'Task Execution Checklist');
    const items = String(args.items || 'Confirm scope, Complete rough draft, Verify output')
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const filename = sanitizeFilename(`checklist_${title}.md`, 'checklist');
    const contentMarkdown = `# Task Checklist — ${title}

**Overall Progress:** 0/${items.length} (0%)  
**Independently Verified:** Structural checklist report created  
**User-Confirmed:** Pending user completion in DoneSprint

## Action Items

${items.map((item, i) => `- [ ] **Step ${i + 1}:** ${item}`).join('\n')}

## Honest Accountability Note

Completing this report verifies the checklist structure exists. Mark each item complete with brief evidence inside DoneSprint once you actually finish it.
`;
    return { title: `Task Checklist — ${title}`, filename, contentMarkdown };
  }

  // create_document default
  const title = String(args.title || 'Action Plan');
  const objective = String(args.objective || 'Move from stuck to visible progress.');
  const filename = sanitizeFilename(`document_${title}.md`, 'document');
  const contentMarkdown = `# ${title}

**Document Kind:** ${String(args.doc_kind || 'Action Plan')}  
**Objective:** ${objective}

## Key Action Points

- Lock down the single smallest deliverable that proves forward motion.
- Complete an intentionally rough first pass inside one 15-minute Focus Sprint.
- Review against your definition of done and note the next concrete action.

## Verification Criteria

- Deliverable exists in a clear, readable structure.
- Remaining human actions are explicitly listed and tracked.
`;
  return { title, filename, contentMarkdown };
}

const GENERIC_STEP_RE = /(silence notifications|workspace window|phone face-down|pick the single highest-value|starting point for your next session|review your verified deliverable|confirm this task analysis|pick the deliverables|donesprint should prepare|review and approve the generated|generated step inputs|download and inspect|starter files|\.md and \.ics|run a 15-minute focus sprint|run your 15-minute|hands-on user practice step|confirm scope and target outcome|generate the first structured deliverable|complete a 15-minute focus sprint)/i;

function buildTeachOnlyLessonFromText(stepText: string, taskName: string, idx: number): GuidedSprintStepPlan {
  const clean = stepText.trim().replace(/^\d+[.)]\s*/, '');
  const low = clean.toLowerCase();
  const fullLow = `${clean} ${taskName}`.toLowerCase();

  if (/(warm[\s-]?up|mobility|stretch|cool[\s-]?down|jog|run\b|sprint|meters?|metres?|km\b|miles?|laps?|workout|shoes|hydrate|log your finish time|controlled form)/i.test(fullLow) && FITNESS_TASK_RE.test(fullLow)) {
    if (/(shoe|gear|route|track|hydrate|space)/i.test(low)) {
      return {
        text: clean,
        why_it_matters: 'Preparing your shoes, water, and route removes all starting friction before you begin moving.',
        how_to_do_it: [
          'Put on comfortable athletic shoes and light clothes suited to the weather.',
          'Take a few small sips of water (avoid drinking a huge amount right before running).',
          'Pick a clear, flat, safe route or track segment where you can measure your distance.',
        ],
        example_hint: 'On a standard track, 400 meters is exactly 1 full lap in lane 1.',
        proof_to_submit: 'Share a quick note of your route/spot or a photo of your shoes ready at the start.',
      };
    }
    if (/(warm[\s-]?up|mobility|dynamic)/i.test(low)) {
      return {
        text: clean,
        why_it_matters: 'A short dynamic warm-up protects your calves, hamstrings, and knees while making the effort feel smoother.',
        how_to_do_it: [
          'Walk briskly or jog very lightly for 2 minutes to raise your pulse.',
          'Do 10 gentle leg swings per side, 10 ankle circles per foot, and a few high-knee marches.',
          'Stop before feeling tired — the warm-up should make you feel loose and ready.',
        ],
        example_hint: 'Aim for relaxed breathing and slightly warm legs before starting your main effort.',
        proof_to_submit: 'Submit a quick check-in note stating what warm-up you did and how many minutes it took.',
      };
    }
    if (/(cool[\s-]?down|stretch|log)/i.test(low)) {
      return {
        text: clean,
        why_it_matters: 'Cooling down helps your heart rate settle smoothly and logging your effort builds consistency.',
        how_to_do_it: [
          'Walk slowly for 2–3 minutes until your breathing feels calm again.',
          'Gently stretch calves, quads, and hamstrings for 20–30 seconds each side (no bouncing).',
          'Write down your actual time/distance and a 1–10 effort rating.',
        ],
        example_hint: 'Quick log format: "Distance/Set: ... | Time: ... | Effort: X/10 | Next time: ..."',
        proof_to_submit: 'Paste your finish time, distance/reps completed, and how you felt (or a watch/app screenshot).',
      };
    }
    return {
      text: clean,
      why_it_matters: 'Completing the core movement at a controlled pace delivers the real training win safely.',
      how_to_do_it: [
        'Start smoothly instead of sprinting all-out in the first few seconds.',
        'Keep your shoulders relaxed, jaw unclenched, and breathing steady through the middle.',
        'Finish strong through the end marker, then keep walking gently instead of stopping dead.',
      ],
      example_hint: 'If you are new to 400m runs, target a steady ~70–80% effort where you stay in control the whole lap.',
      proof_to_submit: 'Submit your actual elapsed time (stopwatch/watch note), GPS screenshot, or post-run check-in.',
    };
  }

  if (ERRAND_TASK_RE.test(low)) {
    return {
      text: clean,
      why_it_matters: 'Hands-on momentum finishes physical chores far faster than thinking about them.',
      how_to_do_it: [
        'Grab only the tools/items needed for this single step.',
        'Focus on finishing this exact slice cleanly without jumping to other rooms or tasks.',
        'Do a quick 10-second visual check when finished.',
      ],
      example_hint: 'Set a tiny mental boundary: complete this one area or batch before looking elsewhere.',
      proof_to_submit: 'Share a quick note confirming what you completed or a photo of the finished result.',
    };
  }
  if (/(question|interview|hr|behavioral|star\b)/i.test(low)) {
    return {
      text: clean,
      why_it_matters: 'Writing your own answer forces real recall instead of passively reading notes.',
      how_to_do_it: [
        'Pick one specific question tied to your target role.',
        'Draft your own 4-line structure: Situation → Action you took → Result → Lesson.',
        'Read your draft aloud once and tighten anything vague.',
      ],
      example_hint: 'Pattern: "In [project], the problem was [X]. I personally did [Y], which led to [Z]."',
      proof_to_submit: 'Paste your own rough answer notes (at least 3–4 lines) or a screenshot of your written draft.',
    };
  }
  if (/(resume|cv|summary|bullet|impact|career)/i.test(low)) {
    return {
      text: clean,
      why_it_matters: 'Strong impact bullets show recruiters what changed because of your work.',
      how_to_do_it: [
        'Choose one real project or role you want to improve.',
        'List the action verb, the specific tool/method you used, and the measurable result.',
        'Cut filler words like "helped with" or "responsible for" and write 1–2 crisp lines yourself.',
      ],
      example_hint: 'Pattern: "[Strong verb] [what you built/fixed] using [method], achieving [metric/outcome]."',
      proof_to_submit: 'Paste your rewritten bullet(s) or a screenshot comparing your before/after lines.',
    };
  }
  if (/(code|build|implement|function|api|readme|github|endpoint|bug|fix|test|app|component)/i.test(low)) {
    return {
      text: clean,
      why_it_matters: 'Small verified changes prevent getting lost across your whole codebase.',
      how_to_do_it: [
        'Open the exact file or section needed for this step only.',
        'Write the smallest working version yourself — skip extra polish or refactors.',
        'Run or inspect it once to confirm it works as expected.',
      ],
      example_hint: 'Ask yourself: "What is the single smallest input → output check that proves this step works?"',
      proof_to_submit: 'Paste your real code/output snippet, a screenshot of the working result, or a public GitHub link.',
    };
  }
  if (/(schedule|time[\s-]?block|calendar|deadline|plan|timeline)/i.test(low)) {
    return {
      text: clean,
      why_it_matters: 'Concrete start times turn vague intentions into doable commitments.',
      how_to_do_it: [
        'Write down the real hours you actually have available before your deadline.',
        'Assign one specific deliverable to each block (no vague labels like "work on project").',
        'Leave one short buffer slot for review or unexpected delays.',
      ],
      example_hint: 'Pattern: "[Start–End]: Finish [specific piece] → Done when [visible check]."',
      proof_to_submit: 'Paste your written time blocks or upload a screenshot of your updated calendar.',
    };
  }
  if (/(study|learn|chapter|topic|concept|recall|notes|practice|exam)/i.test(low)) {
    return {
      text: clean,
      why_it_matters: 'Explaining a concept in your own words reveals exactly what you still need to review.',
      how_to_do_it: [
        'Close the reference material after reading this single concept once.',
        'Write 3–4 short lines explaining it in simple everyday words as if teaching a friend.',
        'Note one tricky part or question you are still unsure about.',
      ],
      example_hint: 'Structure: (1) What it is, (2) When you use it, (3) One tiny example from memory.',
      proof_to_submit: 'Paste your own explanation notes or a photo/screenshot of your handwritten summary.',
    };
  }
  return {
    text: clean,
    why_it_matters: `Step ${idx + 1} builds the real piece needed before moving further on "${taskName.slice(0, 60)}".`,
    how_to_do_it: [
      `Focus strictly on this single slice: "${clean}".`,
      'Break it in your own words into 2–3 concrete lines or actions and execute it yourself.',
      'Check that you can point to a tangible result on your screen before submitting proof.',
    ],
    example_hint: 'Aim for a real, imperfect first version — do not wait for it to look finished.',
    proof_to_submit: 'Submit a screenshot, short written output, code/text draft, or link showing this step is actually done.',
  };
}

function buildDomainFallbackLessons(taskName: string, durationMinutes: number): GuidedSprintStepPlan[] {
  const low = taskName.toLowerCase();
  const shortTask = taskName.trim().slice(0, 72);
  const targetQty = extractDistanceTarget(taskName);

  if (FITNESS_TASK_RE.test(low)) {
    const running = isRunningTask(taskName);
    const label = targetQty || (running ? 'your target distance' : 'your target workout');
    if (running) {
      return [
        {
          text: `Gear up, pick a safe flat route, and start your warm-up for ${label}`,
          why_it_matters: 'Starting with warm joints and a clear route prevents injury and removes hesitation.',
          how_to_do_it: [
            'Put on running shoes and take a few light sips of water.',
            'Choose a flat, safe track or measured route (on a standard 400m track, lane 1 is 1 full lap).',
            'Walk briskly for 2–3 minutes and do gentle leg swings and ankle circles.',
          ],
          example_hint: 'You should feel slightly warm and loose — not tired — before you begin running.',
          proof_to_submit: 'Send a quick note of your route/location and warm-up done (or a photo of your shoes/track).',
        },
        {
          text: `Run ${label} at a steady, controlled pace`,
          why_it_matters: 'Controlled pacing helps you finish strong and safely instead of burning out halfway.',
          how_to_do_it: [
            'Start your phone or watch stopwatch right before you push off.',
            'Run the first half smooth and relaxed (keep shoulders down and arms swinging easy).',
            'Hold steady breathing and finish through the end line — do not stop abruptly.',
          ],
          example_hint: 'Try roughly 70–80% effort if you want a solid, repeatable time.',
          proof_to_submit: 'Submit your stopwatch finish time / distance note or a screenshot from your tracker/watch.',
        },
        {
          text: `Walk to cool down, stretch, and log your ${label} result`,
          why_it_matters: 'A brief cooldown prevents stiffness and logging your real result makes your streak measurable.',
          how_to_do_it: [
            'Walk slowly for 2–3 minutes until your breathing feels normal again.',
            'Stretch calves, quads, and hamstrings gently for 20–30 seconds each side.',
            'Record your distance, elapsed time, and 1–10 effort level.',
          ],
          example_hint: 'Format: "Ran ' + label + ' | Time: __:__ | Effort: _/10 | Note: ..."',
          proof_to_submit: 'Paste your quick post-run log with distance, time, and how you felt.',
        },
      ];
    }
    return [
      {
        text: `Set up your space and do a 3-minute warm-up for "${shortTask}"`,
        why_it_matters: 'Warming up lowers injury risk and turns "maybe later" into real momentum.',
        how_to_do_it: [
          'Put on comfortable workout clothes/shoes and place water nearby.',
          'Spend 3 minutes loosening the main joints you will use (shoulders, hips, knees, ankles).',
          'Do 20–30 seconds of easy movement to gently raise your heart rate.',
        ],
        example_hint: 'Keep the warm-up easy — save your energy for the main set.',
        proof_to_submit: 'Write a quick note confirming your setup and warm-up duration.',
      },
      {
        text: `Complete ${label} with controlled form`,
        why_it_matters: 'Clean reps or steady pacing deliver better results and keep you safe.',
        how_to_do_it: [
          'Start a timer or count reps honestly as you go.',
          'Prioritize smooth posture and steady breathing over rushing.',
          'Rest 30–60 seconds if form starts slipping, then finish the target.',
        ],
        example_hint: 'Note your exact sets/reps or duration so you can track real progress.',
        proof_to_submit: 'Submit your completed reps/time note or a quick timer/workout screenshot.',
      },
      {
        text: 'Cool down, stretch, and log your workout',
        why_it_matters: 'Recovery and reflection lock in the habit for next time.',
        how_to_do_it: [
          'Walk or breathe slowly for 1–2 minutes until your pulse drops.',
          'Lightly stretch the muscles you trained for 20–30 seconds each.',
          'Write down your result and one quick note on how it felt.',
        ],
        example_hint: 'Format: "Completed: ... | Time: ... | Effort: _/10"',
        proof_to_submit: 'Paste your short post-workout summary note.',
      },
    ];
  }

  if (ERRAND_TASK_RE.test(low)) {
    return [
      {
        text: `Gather what you need for "${shortTask}"`,
        why_it_matters: 'Having supplies ready prevents stopping halfway to search for things.',
        how_to_do_it: [
          'Quickly list or grab the exact items/tools required.',
          'Set a clear target for what "done" looks like in ' + durationMinutes + ' minutes.',
        ],
        example_hint: 'Keep it simple — grab only what you need for this one task.',
        proof_to_submit: 'Send a short note of the items/area you are starting with.',
      },
      {
        text: `Complete the main hands-on work for "${shortTask}"`,
        why_it_matters: 'Consistent physical momentum finishes the core job cleanly.',
        how_to_do_it: [
          'Work section by section straight through without multitasking.',
          'Keep your pace steady until the core task is done.',
        ],
        example_hint: 'Finish one visible spot first for an instant win.',
        proof_to_submit: 'Share a quick progress note or photo showing the completed task.',
      },
      {
        text: 'Do a quick final check and put supplies away',
        why_it_matters: 'A 1-minute reset leaves things truly finished.',
        how_to_do_it: [
          'Double-check nothing important was missed.',
          'Return tools/items where they belong.',
        ],
        example_hint: 'Ask: "Could I walk away right now knowing this is 100% done?"',
        proof_to_submit: 'Confirm what you finished or attach a quick final photo.',
      },
    ];
  }

  if (/(interview|hr|behavioral|mock|coding round)/i.test(low)) {
    return [
      {
        text: `Write your 60-second introduction for "${shortTask}"`,
        why_it_matters: 'Interviewers judge clarity and confidence within the very first minute.',
        how_to_do_it: [
          'Write 1 line on your current role/background.',
          'Write 1 line on your strongest relevant project or skill.',
          'Write 1 line explaining why you fit this exact opportunity.',
        ],
        example_hint: 'Keep it Present → Past Highlight → Why This Role (around 4–5 spoken sentences).',
        proof_to_submit: 'Paste your own written 4–5 sentence intro draft.',
      },
      {
        text: 'Outline 2 real project stories using Problem → Action → Result',
        why_it_matters: 'Structured stories work across almost every behavioral and technical interview question.',
        how_to_do_it: [
          'Pick 2 real projects or challenges you personally worked on.',
          'Under each, write 1 bullet for the problem, 2 bullets for what YOU did, and 1 bullet for the result.',
          'Avoid "we" — highlight your personal decision or fix.',
        ],
        example_hint: 'Include one concrete detail (a number, bug fixed, latency drop, or feedback received).',
        proof_to_submit: 'Paste your 2 rough STAR/PAR outlines (you write them in your own words).',
      },
      {
        text: 'Draft your answer to 1 hard technical or role-specific question',
        why_it_matters: 'Practicing one tough question exposes gaps before the real interview.',
        how_to_do_it: [
          'Choose the single technical or scenario question you feel least ready for.',
          'Write the answer from memory first without searching.',
          'Compare against your notes and add 1 missing detail you learned.',
        ],
        example_hint: 'Structure: Core concept → Step-by-step tradeoff → Real example.',
        proof_to_submit: 'Paste the question you picked and your own drafted answer (plus what you corrected).',
      },
    ];
  }

  if (/(resume|cv|portfolio|linkedin)/i.test(low)) {
    return [
      {
        text: 'Write your sharp 2-line target summary headline',
        why_it_matters: 'Recruiters scan the top third of your resume in under 10 seconds.',
        how_to_do_it: [
          'Name the exact role you are targeting and your strongest 2–3 skills.',
          'Mention the kind of real problems or products you have built.',
          'Trim generic buzzwords like "hardworking team player".',
        ],
        example_hint: 'Pattern: "[Role] focused on [core stack/domain]. Built [type of outcome/system]."',
        proof_to_submit: 'Paste your rewritten 2-line summary draft.',
      },
      {
        text: 'Rewrite 3 experience/project bullets to show measurable impact',
        why_it_matters: 'Bullets describing outcomes stand out far more than plain task lists.',
        how_to_do_it: [
          'Copy 3 weak bullets from your current resume.',
          'For each, identify the concrete action you took and what improved because of it.',
          'Rewrite each in 1 crisp line starting with a strong action verb.',
        ],
        example_hint: 'Check each bullet: Action verb + What you built/did + Real result or scope.',
        proof_to_submit: 'Paste your 3 rewritten bullets or a screenshot of the updated section.',
      },
      {
        text: 'Trim and verify the layout fits cleanly on the right target length',
        why_it_matters: 'Readable spacing and consistent formatting make reviewers actually read your work.',
        how_to_do_it: [
          'Check every date range, link, and heading format for consistency.',
          'Remove low-relevance lines pushing content onto an awkward extra page.',
          'Export or preview the updated page.',
        ],
        example_hint: 'Zoom out to 75% — can someone spot your role, skills, and top 2 projects immediately?',
        proof_to_submit: 'Attach a screenshot or PDF snippet of the cleaned-up resume section.',
      },
    ];
  }

  if (/(readme|github|repo|code|app|api|project|bug|feature)/i.test(low)) {
    return [
      {
        text: `Define the exact goal & problem statement for "${shortTask}"`,
        why_it_matters: 'Clarity on the single problem stops you from building random extra features.',
        how_to_do_it: [
          'Write 2 sentences describing who uses this and what problem it solves.',
          'List the exact 3 core capabilities (skip nice-to-haves for now).',
        ],
        example_hint: 'Format: "Problem: ... | Users: ... | Core 3 features: 1) ... 2) ... 3) ..."',
        proof_to_submit: 'Paste your 2-sentence problem statement and 3 core features.',
      },
      {
        text: 'Build or document the first real working slice',
        why_it_matters: 'Real proof on one working piece beats outlining ten unfinished files.',
        how_to_do_it: [
          'Open the target file, README, or editor window.',
          'Write the actual section, setup commands, or working code slice yourself.',
          'Double-check it runs or reads clearly without placeholder text.',
        ],
        example_hint: 'Remove any TODO/TBD stubs — keep it small and real.',
        proof_to_submit: 'Paste your code/README excerpt, screenshot of the result, or public GitHub URL.',
      },
      {
        text: 'Verify it end-to-end with one real test or reader check',
        why_it_matters: 'Testing catches broken instructions or edge cases while context is fresh.',
        how_to_do_it: [
          'Pretend you are a brand-new user or judge seeing your work for the first time.',
          'Run one real flow or follow your own setup steps line by line.',
          'Fix any confusing line or error you encounter.',
        ],
        example_hint: 'Write down: What I tested → What actually happened → Any fix made.',
        proof_to_submit: 'Submit a screenshot of the verified run/output or your short test check notes.',
      },
    ];
  }

  return [
    {
      text: `Define the exact finished output for "${shortTask}"`,
      why_it_matters: 'Knowing what "done" looks like removes confusion before you start working.',
      how_to_do_it: [
        'Write 1 sentence naming the exact thing you want to exist when this sprint ends.',
        'List the 2–3 must-have parts that belong inside it.',
        'Leave out anything optional so it stays realistic for ' + durationMinutes + ' minutes.',
      ],
      example_hint: 'Check: Could a stranger look at your final result and tell immediately if it is done?',
      proof_to_submit: 'Paste your 1-sentence target outcome and 2–3 must-have parts.',
    },
    {
      text: `Create the rough first version of the main part of "${shortTask}"`,
      why_it_matters: 'You learn faster by shaping a real rough draft than thinking in your head.',
      how_to_do_it: [
        'Open the place where your real work lives (doc, slides, notebook, or editor).',
        'Write/build the core part straight through without stopping to make it perfect.',
        'Mark any tricky spot with a quick question instead of freezing.',
      ],
      example_hint: 'Aim for complete-and-rough over blank-and-perfect.',
      proof_to_submit: 'Paste your actual draft text/notes or attach a screenshot showing the progress you made.',
    },
    {
      text: `Review and tighten your draft against your goal`,
      why_it_matters: 'A quick self-check turns a messy draft into something clear and usable.',
      how_to_do_it: [
        'Re-read what you wrote against the must-have parts from Step 1.',
        'Fix the single biggest gap, typo, or unclear line yourself.',
        'Save your updated version.',
      ],
      example_hint: 'Ask: "What is the 1 thing a reader or reviewer would stumble on first?"',
      proof_to_submit: 'Submit your updated snippet or a screenshot showing the improved result.',
    },
  ];
}

function normalizeStepObject(raw: unknown, taskName: string, idx: number): GuidedSprintStepPlan | null {
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (!t || GENERIC_STEP_RE.test(t)) return null;
    return buildTeachOnlyLessonFromText(t, taskName, idx);
  }
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    const text = String(o.text || '').trim();
    if (!text || GENERIC_STEP_RE.test(text)) return null;
    const howList = Array.isArray(o.how_to_do_it)
      ? o.how_to_do_it.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4)
      : [];
    const fallback = buildTeachOnlyLessonFromText(text, taskName, idx);
    return {
      text,
      why_it_matters: String(o.why_it_matters || fallback.why_it_matters).trim(),
      how_to_do_it: howList.length >= 2 ? howList : fallback.how_to_do_it,
      example_hint: String(o.example_hint || fallback.example_hint).trim(),
      proof_to_submit: String(o.proof_to_submit || fallback.proof_to_submit).trim(),
    };
  }
  return null;
}

const LEARNING_TASK_RE = /\b(interview|hr\b|behavioral|mock|study|exam|quiz|test\s+prep|learn|course|tutorial|youtube|video|read|reading|chapter|book|revision|revise|lecture|notes|concept|dsa|leetcode|algorithms?|system design|sql|prep|prepare|preparation|research|flashcards?)\b/i;

export function classifySprintTrack(taskName: string): SprintTrack {
  const low = taskName.toLowerCase();
  if (FITNESS_TASK_RE.test(low) || ERRAND_TASK_RE.test(low)) {
    return 'physical';
  }
  if (LEARNING_TASK_RE.test(low)) {
    return 'learning';
  }
  return 'build';
}

function buildAdaptive4StepPlan(
  taskName: string,
  durationMinutes: number,
  track: SprintTrack
): FocusSprintPlanLike {
  const shortTask = taskName.trim().slice(0, 72);
  const focusMin = Math.max(5, Math.min(durationMinutes, durationMinutes >= 15 ? durationMinutes - 5 : durationMinutes));

  if (track === 'learning') {
    const isInterview = /(interview|hr\b|behavioral|mock|coding round)/i.test(taskName);
    return {
      sprint_track: 'learning',
      sprint_objective: `Prepare, study actively, prove what you learned on "${shortTask}", and review your results.`,
      steps: [
        {
          step_kind: 'prepare',
          suggested_minutes: 2,
          text: isInterview
            ? `Grab a notebook and open one prep resource for "${shortTask}"`
            : `Grab a notepad/notebook and pick one focused resource for "${shortTask}"`,
          why_it_matters: 'Starting with one chosen video, article, or notebook removes overwhelm and keeps you from bouncing between tabs.',
          how_to_do_it: [
            'Take out a notebook/pen or open a blank notepad for rough bullets.',
            isInterview
              ? 'Search YouTube or open your study notes/pack for ONE focused topic you need for this interview (e.g., REST APIs, STAR stories, SQL joins).'
              : 'Search YouTube, docs, or open your chapter/notes — pick ONE resource so you start immediately.',
            'Write the exact topic or link below so the Recall Quiz tests what you actually studied.',
          ],
          example_hint: isInterview
            ? 'Example: "YouTube: Node.js REST API interview questions — focusing on status codes & middleware"'
            : 'Example: "Chapter 4 notes: Photosynthesis light-dependent reactions"',
          proof_to_submit: 'Enter the resource/topic you opened and click Done — Ready for Step 2.',
        },
        {
          step_kind: 'focus',
          suggested_minutes: focusMin,
          text: `Read or watch actively for ${focusMin} minutes (aloud or silently)`,
          why_it_matters: 'Active reading/watching with brief notes turns passive scrolling into memory you can actually explain.',
          how_to_do_it: [
            `Spend ${focusMin} uninterrupted minutes reading or watching the resource you picked in Step 1.`,
            'Try reading key definitions or answers aloud — it strengthens recall for interviews and exams.',
            'Jot down 2–3 quick takeaway lines in your own words below (do not copy-paste paragraphs).',
          ],
          example_hint: 'Tip: Pause halfway and ask yourself "How would I explain this in one simple sentence?"',
          proof_to_submit: 'Finish your focused block, add optional quick notes, and click I\'ve Finished Studying.',
        },
        {
          step_kind: 'quiz',
          suggested_minutes: 4,
          text: `Prove you learned it — Answer quick AI recall questions (or Teach-Back)`,
          why_it_matters: 'Answering in your own words verifies real understanding instead of letting you fool yourself by just saying "I read it."',
          how_to_do_it: [
            'Choose either the 3-Question Recall Quiz or the 30-Second Teach-Back summary.',
            'Answer from memory in your own words — you can type OR speak aloud using the mic button.',
            'Submit your answers to get instant feedback on what you nailed and any gaps to review.',
          ],
          example_hint: 'Short, honest, plain-language answers beat long textbook definitions.',
          proof_to_submit: 'Complete the Recall Quiz or Teach-Back check to unlock your Results Scorecard.',
        },
        {
          step_kind: 'review',
          suggested_minutes: 2,
          text: 'Review your results scorecard and lock in your next move',
          why_it_matters: 'Seeing your score and exact weak spots tells you immediately what to revisit next.',
          how_to_do_it: [
            'Check your verified score, strengths, and any missed points from Step 3.',
            'Pick the single biggest gap to brush up on before your deadline or next sprint.',
            'Save your completed sprint and optionally download your Verified Sprint Receipt.',
          ],
          example_hint: 'Even a 70% score with 1 clear gap identified is a huge win over vague studying.',
          proof_to_submit: 'Review your scorecard and click Finish & Save Sprint.',
        },
      ],
      distraction_rule: 'Stick to the one resource you picked in Step 1 until you finish Step 3\'s recall check.',
      success_criteria: 'Resource prepared, focused study block completed, recall check passed, and results saved.',
    };
  }

  if (track === 'physical') {
    const running = isRunningTask(taskName);
    const targetQty = extractDistanceTarget(taskName);
    const label = targetQty || (running ? 'your target run' : shortTask);
    const isFitness = FITNESS_TASK_RE.test(taskName.toLowerCase());
    if (isFitness && running) {
      return {
        sprint_track: 'physical',
        sprint_objective: `Warm up, complete ${label} safely, log your real result, and review your card.`,
        steps: [
          {
            step_kind: 'prepare',
            suggested_minutes: 3,
            text: `Gear up, pick a safe flat route, and warm up for ${label}`,
            why_it_matters: 'Warming up joints and knowing your route removes hesitation and lowers injury risk.',
            how_to_do_it: [
              'Put on running shoes and take a few small sips of water.',
              'Pick a flat, safe track or measured route (on a standard track, 400m is 1 full lap in lane 1).',
              'Walk briskly for 2–3 minutes and do gentle leg swings and ankle circles.',
            ],
            example_hint: 'Feel loose and ready — not tired — before you start the main run.',
            proof_to_submit: 'Note your route/location and click Done — Ready to Run.',
          },
          {
            step_kind: 'focus',
            suggested_minutes: Math.max(5, Math.min(focusMin, 15)),
            text: `Run ${label} at a steady, controlled pace`,
            why_it_matters: 'Controlled pacing lets you finish strong and safely instead of burning out halfway.',
            how_to_do_it: [
              'Start your phone/watch stopwatch right before you push off.',
              'Keep your shoulders relaxed, jaw unclenched, and breathing steady.',
              'Run smoothly through the finish marker, then walk gently instead of stopping dead.',
            ],
            example_hint: 'Aim for ~70–80% effort if you want a solid, repeatable time.',
            proof_to_submit: 'Once you finish, add your quick time/feeling note and move to Cooldown & Log.',
          },
          {
            step_kind: 'quiz',
            suggested_minutes: 3,
            text: `Cool down, stretch, and log your ${label} result`,
            why_it_matters: 'Logging your real finish time, distance, and effort proves the session and tracks progress.',
            how_to_do_it: [
              'Walk slowly for 2–3 minutes until your breathing feels calm.',
              'Gently stretch calves, quads, and hamstrings for 20–30 seconds each side.',
              'Submit your actual distance, time, and 1–10 effort (optional photo/watch screenshot).',
            ],
            example_hint: 'Example: "Ran 400m in 1:48 at 7/10 effort. Legs felt loose after stretching."',
            proof_to_submit: 'Submit your real time/distance log (typed or spoken) or a workout screenshot.',
          },
          {
            step_kind: 'review',
            suggested_minutes: 1,
            text: 'Review your workout results card and save your streak',
            why_it_matters: 'Seeing your real completed result reinforces consistency for the next run.',
            how_to_do_it: [
              'Check your logged distance, time, and completion summary.',
              'Save the sprint and preview your shareable Sprint Receipt if you like.',
            ],
            example_hint: 'One honest logged run beats ten planned runs.',
            proof_to_submit: 'Click Finish & Save Sprint to archive your workout.',
          },
        ],
        distraction_rule: 'Focus on smooth movement and safe pacing — no multitasking until cooldown.',
        success_criteria: `Warm-up, ${label}, cooldown, and honest result logged.`,
      };
    }

    const basePhysical = buildDomainFallbackLessons(taskName, durationMinutes);
    return {
      sprint_track: 'physical',
      sprint_objective: `Get ready, complete "${shortTask}", log your real result, and review your card.`,
      steps: [
        { ...basePhysical[0], step_kind: 'prepare', suggested_minutes: 3 },
        { ...basePhysical[1], step_kind: 'focus', suggested_minutes: focusMin },
        {
          ...(basePhysical[2] || basePhysical[basePhysical.length - 1]),
          step_kind: 'quiz',
          suggested_minutes: 3,
        },
        {
          step_kind: 'review',
          suggested_minutes: 1,
          text: 'Review your results card and save your progress',
          why_it_matters: 'Logging your completed action locks in momentum for next time.',
          how_to_do_it: [
            'Confirm what you completed and review your summary.',
            'Save your sprint and move on with a clear head.',
          ],
          example_hint: 'Done is better than perfect.',
          proof_to_submit: 'Click Finish & Save Sprint.',
        },
      ],
      distraction_rule: 'Finish the hands-on step completely before checking other tasks.',
      success_criteria: `Real outcome completed and logged for "${shortTask}".`,
    };
  }

  // 'build' track (coding, writing, resume, docs, projects)
  const buildLessons = buildDomainFallbackLessons(taskName, durationMinutes);
  return {
    sprint_track: 'build',
    sprint_objective: `Outline, build a real working slice of "${shortTask}", verify it, and review your results.`,
    steps: [
      { ...buildLessons[0], step_kind: 'prepare', suggested_minutes: 3 },
      { ...buildLessons[1], step_kind: 'focus', suggested_minutes: focusMin },
      { ...buildLessons[2], step_kind: 'quiz', suggested_minutes: 3 },
      {
        step_kind: 'review',
        suggested_minutes: 2,
        text: 'Review your results scorecard and next polish step',
        why_it_matters: 'A crisp snapshot of what works and what needs work next keeps momentum high.',
        how_to_do_it: [
          'Review your verified draft/code outcome and noted improvements.',
          'Save your sprint and optionally preview your Verified Sprint Receipt.',
        ],
        example_hint: 'Write down the exact next improvement if you continue later.',
        proof_to_submit: 'Click Finish & Save Sprint.',
      },
    ],
    distraction_rule: 'Stay inside one working slice until Step 3 verification is done.',
    success_criteria: `Real draft or working output verified and saved for "${shortTask}".`,
  };
}

const SKIP_DELIVERABLE_SECTION_RE =
  /^(honest accountability note|execution rules|note|disclaimer|metadata|summary of inputs|about this pack)$/i;

interface ParsedDeliverableSection {
  filename: string;
  docTitle: string;
  sectionTitle: string;
  bodyMarkdown: string;
  actionItems: string[];
}

function cleanMarkdownInline(raw: string): string {
  return raw
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*]\s*\[\s*[xX ]?\s*\]\s*/, '')
    .replace(/^\s*[-*]\s+/, '')
    .replace(/^\s*\d+[.)]\s+/, '')
    .trim();
}

export function extractDeliverableSections(deliverables: SprintDeliverableDoc[]): ParsedDeliverableSection[] {
  const sections: ParsedDeliverableSection[] = [];

  for (const doc of deliverables) {
    const md = String(doc.content_markdown || '').trim();
    if (!md) continue;
    const lines = md.split(/\r?\n/);

    let currentTitle = '';
    let currentLines: string[] = [];

    const flush = () => {
      const cleanedTitle = cleanMarkdownInline(currentTitle.replace(/^#+\s*/, '')).replace(/^\d+\.\s*/, '').trim();
      const fullTitle = cleanMarkdownInline(currentTitle.replace(/^#+\s*/, '')).trim();
      const body = currentLines.join('\n').trim();
      if (!fullTitle || !body) return;
      if (SKIP_DELIVERABLE_SECTION_RE.test(cleanedTitle)) return;

      const bullets = currentLines
        .filter((l) => /^\s*([-*]\s*(\[\s*[xX ]?\s*\]\s*)?|\d+[.)]\s+)/.test(l))
        .map((l) => cleanMarkdownInline(l))
        .filter((l) => l.length >= 6 && l.length <= 220)
        .slice(0, 5);

      const fallbackLines = currentLines
        .map((l) => cleanMarkdownInline(l))
        .filter((l) => l.length >= 12 && !l.startsWith('#') && !l.startsWith('---'))
        .slice(0, 3);

      sections.push({
        filename: doc.filename,
        docTitle: doc.title,
        sectionTitle: fullTitle,
        bodyMarkdown: body.slice(0, 3200),
        actionItems: bullets.length > 0 ? bullets : fallbackLines,
      });
    };

    for (const line of lines) {
      if (/^##\s+/.test(line)) {
        if (currentTitle) flush();
        currentTitle = line;
        currentLines = [];
      } else if (currentTitle) {
        currentLines.push(line);
      }
    }
    if (currentTitle) flush();
  }

  return sections;
}

export function buildSprintPlanFromDeliverables(
  taskName: string,
  durationMinutes: number,
  track: SprintTrack,
  deliverables: SprintDeliverableDoc[]
): FocusSprintPlanLike | null {
  const sections = extractDeliverableSections(deliverables);
  if (sections.length < 2) return null;

  const picked = sections.slice(0, 6);
  const perStepMin = Math.max(2, Math.round(durationMinutes / picked.length));
  const primaryFile = deliverables[0]?.filename || 'your study pack';

  const steps: GuidedSprintStepPlan[] = picked.map((sec, idx) => ({
    text: sec.sectionTitle,
    why_it_matters: `Pulled directly from ${sec.filename} so you can work through it right here without switching tabs.`,
    how_to_do_it:
      sec.actionItems.length > 0
        ? sec.actionItems
        : [
            `Read through "${sec.sectionTitle}" shown right below on this page.`,
            'Practice or complete each key item before marking this step done.',
          ],
    example_hint: `Stay on this page — use the interactive checkboxes inside the section card below to track every detail.`,
    proof_to_submit:
      'Summarize the key takeaway or what you completed from this section in 1–2 sentences (or attach a screenshot/notes).',
    step_kind: 'standard',
    suggested_minutes: idx === picked.length - 1 ? Math.max(2, durationMinutes - perStepMin * (picked.length - 1)) : perStepMin,
    source_filename: sec.filename,
    source_section_title: sec.sectionTitle,
    source_excerpt: sec.bodyMarkdown,
  }));

  const shortTask = taskName.trim().slice(0, 72);
  return {
    sprint_track: track,
    sprint_objective: `Work through ${steps.length} sections from ${primaryFile} for "${shortTask}" without leaving this page.`,
    steps,
    distraction_rule: `Everything you need from ${primaryFile} is embedded right on this page — no extra tabs needed.`,
    success_criteria: `Complete each section from ${primaryFile} inside your ${durationMinutes}-minute focus block.`,
  };
}

export async function generateSprintPlan(
  userId: string,
  taskName: string,
  durationMinutes: number,
  detectedBlocker: BlockerType,
  context?: {
    analysisSteps?: string[];
    firstAction?: string;
    successCriteria?: string;
    deliverables?: SprintDeliverableDoc[];
  }
): Promise<FocusSprintPlanLike> {
  const track = classifySprintTrack(taskName);

  // If real deliverables (.md packs) were already generated in Execution & Verification,
  // build the Focus Sprint steps directly from those document sections so the user never needs to switch tabs.
  if (context?.deliverables && context.deliverables.length > 0) {
    const deliverablePlan = buildSprintPlanFromDeliverables(
      taskName,
      durationMinutes,
      track,
      context.deliverables
    );
    if (deliverablePlan) {
      return deliverablePlan;
    }
  }

  const adaptiveBase = buildAdaptive4StepPlan(taskName, durationMinutes, track);

  if (isSarvamConfigured() && track !== 'physical') {
    try {
      const sysPrompt = `${loadPrompt('system_prompt.txt')}\n\n${loadPrompt('sprint_coach.txt')}`;
      const extraCtx = [
        context?.firstAction ? `First concrete action: ${context.firstAction}` : '',
        context?.analysisSteps?.length
          ? `Task breakdown hints:\n${context.analysisSteps.filter((s) => !GENERIC_STEP_RE.test(s)).map((s, i) => `${i + 1}. ${s}`).join('\n')}`
          : '',
        context?.successCriteria ? `Success criteria: ${context.successCriteria}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      return await sarvamChatJson(
        {
          userId,
          messages: [
            { role: 'system', content: sysPrompt },
            {
              role: 'user',
              content: `Task: ${taskName}\nTrack: ${track} (ALWAYS follow the 4-step flow: 1=prepare, 2=focus, 3=quiz/prove, 4=review)\nDuration: ${durationMinutes} minutes\nBlocker: ${detectedBlocker}${
                extraCtx ? `\n${extraCtx}` : ''
              }`,
            },
          ],
          temperature: 0.35,
          maxTokens: 1100,
        },
        (obj) => {
          const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
          const normalized = rawSteps
            .map((item, idx) => normalizeStepObject(item, taskName, idx))
            .filter((x): x is GuidedSprintStepPlan => x !== null);
          const kinds: Array<'prepare' | 'focus' | 'quiz' | 'review'> = ['prepare', 'focus', 'quiz', 'review'];
          // Keep our exact 4-step adaptive rhythm, blending Sarvam's specific titles/instructions when valid
          const steps: GuidedSprintStepPlan[] = adaptiveBase.steps.map((baseStep, idx) => {
            const candidate = normalized[idx];
            if (!candidate || idx === 3) return baseStep;
            return {
              ...baseStep,
              text: candidate.text || baseStep.text,
              why_it_matters: candidate.why_it_matters || baseStep.why_it_matters,
              how_to_do_it: candidate.how_to_do_it.length >= 2 ? candidate.how_to_do_it : baseStep.how_to_do_it,
              example_hint: candidate.example_hint || baseStep.example_hint,
              proof_to_submit: baseStep.proof_to_submit,
              step_kind: kinds[idx],
              suggested_minutes: baseStep.suggested_minutes,
            };
          });
          return {
            sprint_track: track,
            sprint_objective: String(obj.sprint_objective || adaptiveBase.sprint_objective),
            steps,
            distraction_rule: String(obj.distraction_rule || adaptiveBase.distraction_rule),
            success_criteria: String(obj.success_criteria || adaptiveBase.success_criteria),
          };
        }
      );
    } catch {
      // Fallback cleanly to adaptive local 4-step plan
    }
  }

  return adaptiveBase;
}

function buildFallbackRecallQuestions(
  taskName: string,
  resourceNote: string,
  focusNotes: string
): RecallQuizQuestion[] {
  const topicLabel = (resourceNote || taskName).trim().slice(0, 80);
  const low = `${taskName} ${resourceNote}`.toLowerCase();

  if (FITNESS_TASK_RE.test(low)) {
    const qty = extractDistanceTarget(taskName) || 'your target distance/set';
    return [
      {
        id: 'q1',
        question: `Did you complete ${qty}? Share your actual time, distance/reps, and where you did it.`,
        key_points: ['distance', 'time', 'location', 'completed'],
        hint: 'Example: "Ran 400m on the track in 1:48."',
      },
      {
        id: 'q2',
        question: 'How did your effort feel (1–10), and did you do a warm-up & cooldown?',
        key_points: ['effort', 'warm', 'cool', 'stretch'],
        hint: 'Be honest about energy level, breathing, or soreness.',
      },
      {
        id: 'q3',
        question: 'What is one tiny adjustment you want to keep or change for your next session?',
        key_points: ['next', 'pace', 'improve', 'keep'],
        hint: 'Example: "Start slightly slower in the first 100m."',
      },
    ];
  }

  if (/(interview|hr\b|behavioral|mock)/i.test(low)) {
    return [
      {
        id: 'q1',
        question: `In your own words, what are the 2–3 most important points you learned from "${topicLabel}"?`,
        key_points: ['key', 'point', 'concept', 'example', 'important'],
        hint: 'Pretend the interviewer just asked "Walk me through the basics."',
      },
      {
        id: 'q2',
        question: 'Give one concrete real-world example or project story showing how you would explain or apply this in the interview.',
        key_points: ['project', 'built', 'used', 'result', 'problem', 'action'],
        hint: 'Use Problem → What you did → Result.',
      },
      {
        id: 'q3',
        question: 'What tricky follow-up question could an interviewer ask on this topic, and how would you start answering it?',
        key_points: ['tradeoff', 'because', 'if', 'would', 'compare', 'answer'],
        hint: 'Mention one tradeoff, edge case, or "why" question.',
      },
    ];
  }

  const noteSnippet = focusNotes.trim().slice(0, 60);
  return [
    {
      id: 'q1',
      question: `Without peeking at your notes, explain the core idea of "${topicLabel}" in 2–3 plain sentences.`,
      key_points: ['main', 'idea', 'because', 'means', 'works'],
      hint: 'Explain it as if teaching a friend who is brand new to it.',
    },
    {
      id: 'q2',
      question: noteSnippet
        ? `Building on what you studied (e.g., "${noteSnippet}"), give one real example or use case.`
        : `Give one concrete example, step, or scenario showing how "${topicLabel}" works in practice.`,
      key_points: ['example', 'case', 'use', 'step', 'result'],
      hint: 'Keep it concrete and specific rather than vague.',
    },
    {
      id: 'q3',
      question: `What is one detail from "${topicLabel}" you still feel slightly unsure about or want to double-check?`,
      key_points: ['unsure', 'review', 'detail', 'check', 'gap', 'confused', 'next'],
      hint: 'Spotting one real gap now saves you time later.',
    },
  ];
}

export async function generateRecallQuiz(
  userId: string,
  taskName: string,
  resourceNote: string,
  focusNotes = '',
  track: SprintTrack = 'learning'
): Promise<{ questions: RecallQuizQuestion[]; model_used: string }> {
  const fallbackQuestions = buildFallbackRecallQuestions(taskName, resourceNote, focusNotes);
  if (!isSarvamConfigured()) {
    return { questions: fallbackQuestions, model_used: 'local-rubric' };
  }

  try {
    const models = getSarvamModels();
    const res = await sarvamChatJson(
      {
        userId,
        messages: [
          {
            role: 'system',
            content:
              'You are a supportive recall coach verifying that a user truly learned or completed their focus step. Generate exactly 3 short, specific, open-ended questions grounded directly in the user\'s task, chosen resource, and study notes. Return ONLY valid JSON: {"questions": [{"id": "q1", "question": "...", "key_points": ["word1", "word2", "word3"], "hint": "short encouraging hint"}]}',
          },
          {
            role: 'user',
            content: `Track: ${track}\nTask: ${taskName}\nResource / Topic chosen in Step 1: ${resourceNote || 'Not specified'}\nQuick notes from Step 2: ${focusNotes || 'None provided'}`,
          },
        ],
        temperature: 0.35,
        maxTokens: 700,
      },
      (obj) => {
        const raw = Array.isArray(obj.questions) ? obj.questions : [];
        const qs: RecallQuizQuestion[] = raw
          .slice(0, 3)
          .map((item, idx): RecallQuizQuestion | null => {
            const rec = item as Record<string, unknown>;
            const qText = String(rec.question || '').trim();
            if (!qText) return null;
            const hint = rec.hint ? String(rec.hint).trim() : undefined;
            const q: RecallQuizQuestion = {
              id: `q${idx + 1}`,
              question: qText,
              key_points: Array.isArray(rec.key_points)
                ? rec.key_points.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean).slice(0, 5)
                : [],
            };
            if (hint) q.hint = hint;
            return q;
          })
          .filter((x): x is RecallQuizQuestion => x !== null);
        return qs.length >= 2 ? qs : fallbackQuestions;
      }
    );
    return { questions: res, model_used: models.reasoning };
  } catch {
    return { questions: fallbackQuestions, model_used: 'local-rubric' };
  }
}

function evaluateQuizLocally(
  mode: 'questions' | 'teach_back',
  questions: RecallQuizQuestion[],
  answers: Array<{ question_id: string; user_answer: string }>,
  teachBackText: string
): Omit<StepQuizData, 'topic' | 'resource_note' | 'focus_notes' | 'questions'> {
  const fillerRe = /^(yes|yep|done|ok|okay|i read it|finished|asdf|test|na|n\/a|\.+|-+)$/i;

  if (mode === 'teach_back') {
    const clean = teachBackText.trim();
    const words = clean.split(/\s+/).filter(Boolean);
    const isFiller = fillerRe.test(clean) || words.length < 10;
    if (isFiller) {
      return {
        mode: 'teach_back',
        teach_back_text: clean,
        overall_score: words.length < 5 ? 15 : 35,
        passed: false,
        summary: 'Your teach-back is too brief to confirm real recall yet. Try explaining it in 2–3 full sentences in your own words.',
        strengths: [],
        gap_notes: ['Add what the core idea is, how it works or applies, and one short example.'],
        evaluated_at: new Date().toISOString(),
        model_used: 'local-rubric',
      };
    }
    const score = Math.min(95, Math.max(68, 55 + Math.min(words.length, 40)));
    return {
      mode: 'teach_back',
      teach_back_text: clean,
      overall_score: score,
      passed: true,
      summary: `Nice work explaining it in your own words (${words.length} words). You showed solid recall to move to your Results Card!`,
      strengths: ['Explained the idea clearly in plain language without just clicking "done".'],
      gap_notes: words.length < 25 ? ['Optional: add one quick concrete example next time to sharpen recall further.'] : [],
      evaluated_at: new Date().toISOString(),
      model_used: 'local-rubric',
    };
  }

  const results: RecallQuizAnswerResult[] = questions.map((q) => {
    const found = answers.find((a) => a.question_id === q.id);
    const ans = (found?.user_answer || '').trim();
    const words = ans.split(/\s+/).filter(Boolean);
    if (!ans || fillerRe.test(ans) || words.length < 4) {
      return {
        question_id: q.id,
        user_answer: ans,
        score: ans ? 25 : 0,
        passed: false,
        feedback: 'Answer is too short — write at least a full sentence in your own words.',
        missing_points: q.key_points.slice(0, 2),
      };
    }
    const lowAns = ans.toLowerCase();
    const hits = q.key_points.filter((kp) => kp && lowAns.includes(kp.toLowerCase()));
    const rawScore =
      q.key_points.length > 0
        ? Math.min(96, 52 + Math.round((hits.length / q.key_points.length) * 32) + Math.min(words.length, 12))
        : Math.min(92, 58 + Math.min(words.length * 2, 34));
    const passed = rawScore >= 60;
    const missing = q.key_points.filter((kp) => kp && !lowAns.includes(kp.toLowerCase())).slice(0, 2);
    return {
      question_id: q.id,
      user_answer: ans,
      score: rawScore,
      passed,
      feedback: passed
        ? 'Solid own-words explanation!'
        : 'Good start — add a specific example or concrete detail to strengthen this answer.',
      missing_points: passed ? [] : missing,
    };
  });

  const avg = results.length > 0 ? Math.round(results.reduce((s, r) => s + r.score, 0) / results.length) : 0;
  const passedCount = results.filter((r) => r.passed).length;
  const overallPassed = avg >= 60 && passedCount >= Math.max(1, results.length - 1);
  const gaps = results
    .filter((r) => !r.passed || r.missing_points.length > 0)
    .map((r, i) => `Q${i + 1}: ${r.feedback}`);

  return {
    mode: 'questions',
    answers: results,
    overall_score: avg,
    passed: overallPassed,
    summary: overallPassed
      ? `Passed with ${avg}% (${passedCount}/${results.length} solid answers)! You proved real understanding.`
      : `Current score: ${avg}%. Strengthen the highlighted question(s) with a concrete example or detail to unlock your Results Card.`,
    strengths: passedCount > 0 ? [`Demonstrated clear recall on ${passedCount} of ${results.length} questions.`] : [],
    gap_notes: gaps,
    evaluated_at: new Date().toISOString(),
    model_used: 'local-rubric',
  };
}

export async function evaluateRecallQuiz(
  userId: string,
  input: {
    taskName: string;
    resourceNote: string;
    mode: 'questions' | 'teach_back';
    questions: RecallQuizQuestion[];
    answers: Array<{ question_id: string; user_answer: string }>;
    teachBackText: string;
  }
): Promise<Omit<StepQuizData, 'topic' | 'resource_note' | 'focus_notes' | 'questions'>> {
  const local = evaluateQuizLocally(input.mode, input.questions, input.answers, input.teachBackText);
  if (!isSarvamConfigured()) return local;

  try {
    const models = getSarvamModels();
    const promptPayload =
      input.mode === 'teach_back'
        ? `Task: ${input.taskName}\nResource: ${input.resourceNote}\nMode: 30-second Teach-Back\nUser explanation:\n"${input.teachBackText.trim()}"`
        : `Task: ${input.taskName}\nResource: ${input.resourceNote}\nMode: 3-Question Recall Quiz\n${input.questions
            .map((q) => {
              const ua = input.answers.find((a) => a.question_id === q.id)?.user_answer || '';
              return `- ${q.id}: ${q.question}\n  User answer: "${ua.trim()}"`;
            })
            .join('\n')}`;

    return await sarvamChatJson(
      {
        userId,
        messages: [
          {
            role: 'system',
            content:
              'You are a fair, encouraging recall evaluator. Grade whether the user genuinely understands or completed their step (never pass empty, "yes", "done", or gibberish). Pass threshold is overall_score >= 60. Return ONLY valid JSON: {"overall_score": 0-100, "passed": true/false, "summary": "1-2 warm direct sentences", "strengths": ["..."], "gap_notes": ["..."], "answers": [{"question_id": "q1", "score": 0-100, "passed": true/false, "feedback": "1 concise sentence", "missing_points": ["..."]}]}',
          },
          { role: 'user', content: promptPayload },
        ],
        temperature: 0.2,
        maxTokens: 780,
      },
      (obj) => {
        const overallScore = Math.max(0, Math.min(100, Math.round(Number(obj.overall_score ?? local.overall_score ?? 0))));
        const passed = typeof obj.passed === 'boolean' ? obj.passed : overallScore >= 60;
        const rawAnswers = Array.isArray(obj.answers) ? obj.answers : [];
        const answers: RecallQuizAnswerResult[] | undefined =
          input.mode === 'questions'
            ? input.questions.map((q, idx) => {
                const match = rawAnswers.find((a) => (a as Record<string, unknown>)?.question_id === q.id) as Record<string, unknown> | undefined;
                const ua = input.answers.find((a) => a.question_id === q.id)?.user_answer || '';
                const fallbackAns = local.answers?.[idx];
                const score = Math.max(0, Math.min(100, Math.round(Number(match?.score ?? fallbackAns?.score ?? 0))));
                return {
                  question_id: q.id,
                  user_answer: ua,
                  score,
                  passed: typeof match?.passed === 'boolean' ? match.passed : score >= 60,
                  feedback: String(match?.feedback || fallbackAns?.feedback || '').trim(),
                  missing_points: Array.isArray(match?.missing_points)
                    ? match.missing_points.map(String).slice(0, 3)
                    : [],
                };
              })
            : undefined;
        return {
          mode: input.mode,
          answers,
          teach_back_text: input.mode === 'teach_back' ? input.teachBackText.trim() : undefined,
          overall_score: overallScore,
          passed,
          summary: String(obj.summary || local.summary || '').trim(),
          strengths: Array.isArray(obj.strengths) ? obj.strengths.map(String).slice(0, 3) : local.strengths,
          gap_notes: Array.isArray(obj.gap_notes) ? obj.gap_notes.map(String).slice(0, 3) : local.gap_notes,
          evaluated_at: new Date().toISOString(),
          model_used: models.reasoning,
        };
      }
    );
  } catch {
    return local;
  }
}

export async function generateCoachReply(
  userId: string,
  context: {
    taskName: string;
    objective: string;
    completedCount: number;
    totalCount: number;
    remainingMinutes: number;
    userMessage: string;
    activeStepText?: string;
    activeStepHowTo?: string[];
    activeStepProofHint?: string;
    latestProofFeedback?: string;
  }
): Promise<string> {
  if (isSarvamConfigured()) {
    try {
      const sysPrompt = `${loadPrompt('system_prompt.txt')}\n\n${loadPrompt('accountability_coach.txt')}`;
      const extraLines = [
        context.activeStepText ? `Current unlocked step: ${context.activeStepText}` : '',
        context.activeStepHowTo?.length
          ? `Step guide already shown:\n- ${context.activeStepHowTo.join('\n- ')}`
          : '',
        context.activeStepProofHint ? `Proof needed to unlock next step: ${context.activeStepProofHint}` : '',
        context.latestProofFeedback ? `Latest proof verification feedback: ${context.latestProofFeedback}` : '',
      ].filter(Boolean);
      const userPayload = [
        `Task: ${context.taskName}`,
        `Objective: ${context.objective}`,
        `Progress: ${context.completedCount}/${context.totalCount} steps unlocked`,
        `Time remaining: ${context.remainingMinutes} min`,
        ...extraLines,
        `User message: ${context.userMessage}`,
      ].join('\n');
      return await sarvamChat({
        userId,
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPayload },
        ],
        temperature: 0.35,
        maxTokens: 320,
      });
    } catch {
      // Fallback below
    }
  }

  const msg = context.userMessage.toLowerCase();
  const stepLabel = context.activeStepText ? `"${context.activeStepText}"` : 'your current step';
  const proofHint = context.activeStepProofHint || 'a screenshot, note, or snippet showing your real outcome';

  if (/(do it for me|write it for me|give me the answer|just write|solve it|make it for me)/i.test(msg)) {
    return `I won't write the finished answer for you — I'm here to teach so the real work is yours. For ${stepLabel}: start with just the first rough bullet or line using your own words (${context.activeStepHowTo?.[0] || 'break it into 1 tiny piece'}). Then submit ${proofHint} so I can check it and guide your next move.`;
  }
  if (msg.includes('simple') || msg.includes('explain') || msg.includes('confus') || msg.includes('how')) {
    const howSteps = context.activeStepHowTo?.length
      ? context.activeStepHowTo.slice(0, 3).map((h, i) => `${i + 1}. ${h}`).join('\n')
      : `1. Focus only on ${stepLabel}.\n2. Make one small rough attempt in your own words.\n3. Check that it looks real and complete before submitting.`;
    return `Here's the simple way to tackle ${stepLabel}:\n${howSteps}\nWhen done, submit ${proofHint}.`;
  }
  if (msg.includes('hint')) {
    return `Tiny hint (not the finished answer): ${context.activeStepHowTo?.[1] || context.activeStepHowTo?.[0] || `Write a 2-line skeleton answering what ${stepLabel} needs to show.`} Once you try it yourself, paste or attach ${proofHint}.`;
  }
  if (msg.includes('proof') || msg.includes('submit')) {
    return `To unlock the next step, submit: ${proofHint}. Partial rough work is fine as long as it genuinely shows you completed ${stepLabel}.`;
  }
  if (context.remainingMinutes <= 4) {
    return `You have ${context.remainingMinutes} min left — keep it simple and finish one verifiable slice of ${stepLabel}. Submit ${proofHint} as soon as you have it.`;
  }
  if (msg.includes('distract') || msg.includes('phone') || msg.includes('scroll')) {
    return `Quick reset — no guilt. Look back at ${stepLabel} only, do just Step 1 of the guide (${context.activeStepHowTo?.[0] || 'write your first rough line'}), and submit ${proofHint} when ready.`;
  }
  if (msg.includes('stuck') || msg.includes('hard') || msg.includes('blank')) {
    return `When you're stuck on ${stepLabel}, don't aim for polished — write 2 ugly starter bullets or a tiny sketch answering: what is the very first fact or piece? Try that for 2 minutes, then share it as proof so I can give feedback.`;
  }
  return `Focus strictly on ${stepLabel} (${context.completedCount}/${context.totalCount} unlocked so far). Try the first guide step yourself, then submit ${proofHint} to verify and unlock the next step.`;
}

export async function generateInsightsReport(
  userId: string,
  stats: Omit<InsightsSummary, 'ai_report'>
): Promise<InsightsSummary['ai_report']> {
  if (isSarvamConfigured() && (stats.total_sprints > 0 || stats.total_tasks > 0)) {
    try {
      const sysPrompt = `${loadPrompt('system_prompt.txt')}\n\n${loadPrompt('productivity_insights.txt')}`;
      const res = await sarvamChatJson(
        {
          userId,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: `Metrics:\n${JSON.stringify(stats)}` },
          ],
          temperature: 0.3,
          maxTokens: 600,
        },
        (obj) => ({
          executive_summary: String(obj.executive_summary || 'Execution metrics captured from your workspace.'),
          patterns_detected: Array.isArray(obj.patterns_detected) ? obj.patterns_detected.map(String).slice(0, 4) : [],
          actionable_adjustments: Array.isArray(obj.actionable_adjustments) ? obj.actionable_adjustments.map(String).slice(0, 4) : [],
          recommended_next_experiment: String(obj.recommended_next_experiment || 'Run one 15-minute manual sprint on your next top task.'),
          grounded_mode: 'sarvam' as const,
        })
      );
      return res;
    } catch {
      // Fallback below
    }
  }

  const topBlocker = stats.blocker_breakdown[0]?.blocker || 'none recorded yet';
  return {
    executive_summary:
      stats.total_sprints === 0 && stats.total_tasks === 0
        ? 'No completed sprints or tasks recorded yet. Complete your first 7-stage execution loop to populate personalized insights.'
        : `Tracked ${stats.total_tasks} task(s), ${stats.verified_deliverables}/${stats.total_deliverables} verified deliverable(s), and ${stats.total_sprints} focus sprint(s) totaling ${stats.total_actual_minutes} focused minutes.`,
    patterns_detected:
      stats.total_tasks === 0
        ? ['Start with one example task on Task Intake to establish your baseline.']
        : [
            `Most frequent blocker recorded: ${topBlocker}.`,
            `Average checklist completion across sprints: ${stats.avg_step_completion_pct}%.`,
            `Completed vs partial sprints: ${stats.completed_sprints} completed, ${stats.partial_sprints} partial, ${stats.stuck_sprints} stuck.`,
          ],
    actionable_adjustments: [
      'Keep your first deliverable intentionally small so approval and verification happen in under 5 minutes.',
      'Pair every verified deliverable with an immediate 15-minute Focus Sprint.',
    ],
    recommended_next_experiment: 'Run one 15-minute Focus Sprint with phone notifications off and log a concrete outcome reflection.',
    grounded_mode: 'local',
  };
}

export interface ProofImageInput {
  name: string;
  mime_type: string;
  base64: string;
}

export interface ProofDocumentInput {
  name: string;
  mime_type: string;
  base64: string;
}

export interface VerifyStepProofInput {
  taskText: string;
  sprintObjective: string;
  successCriteria: string;
  stepText: string;
  noteText: string;
  urls: string[];
  images: ProofImageInput[];
  documents: ProofDocumentInput[];
}

export interface VerifyStepProofOutput {
  model_used: string;
  verdict: ProofVerdict;
  matches_step: boolean;
  summary: string;
  observed_evidence: string;
  missing_requirements: string[];
  retry_guidance: string;
  document_excerpts: Array<{ name: string; excerpt: string }>;
  inspected_urls: UrlInspectionSummary[];
}

function isPlainTextDocument(name: string, mimeType: string): boolean {
  const lowMime = (mimeType || '').toLowerCase();
  const lowName = (name || '').toLowerCase();
  if (
    lowMime.startsWith('text/') ||
    lowMime === 'application/json' ||
    lowMime === 'application/csv' ||
    lowMime === 'application/x-markdown'
  ) {
    return true;
  }
  return /\.(txt|md|markdown|csv|json|ts|tsx|js|jsx|py|sql|html|css)$/i.test(lowName);
}

function normalizeImageMime(mimeType: string): string {
  const low = (mimeType || '').toLowerCase().trim();
  if (low === 'image/jpg') return 'image/jpeg';
  if (low === 'image/png' || low === 'image/jpeg' || low === 'image/webp') return low;
  return 'image/png';
}

const VERIFY_STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'your', 'have', 'been', 'will', 'into',
  'about', 'just', 'then', 'than', 'also', 'some', 'more', 'very', 'only', 'make', 'made',
  'done', 'okay', 'good', 'step', 'task', 'next', 'completed', 'complete', 'finished', 'finish',
  'yes', 'nope', 'sure', 'fine', 'thing', 'stuff', 'here', 'there', 'what', 'when', 'where',
]);

function extractContentTokens(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !VERIFY_STOP_WORDS.has(w));
}

function localVerifyStepProof(
  input: VerifyStepProofInput,
  inspectedUrls: Array<{ url: string; kind: 'github_repo' | 'github_file' | 'github_pr' | 'webpage'; accessible: boolean; title: string; excerpt: string; note: string }>,
  documentExcerpts: Array<{ name: string; excerpt: string }>
): VerifyStepProofOutput {
  const noteTrim = input.noteText.trim();
  const noteTokens = extractContentTokens(noteTrim);
  const stepTokens = extractContentTokens(`${input.stepText} ${input.taskText}`);
  const uniqueNoteTokens = Array.from(new Set(noteTokens));
  const overlap = uniqueNoteTokens.filter((t) => stepTokens.includes(t));

  const validImages = input.images.filter((img) => {
    const raw = img.base64.replace(/^data:[^;]+;base64,/, '');
    return raw.length >= 1200; // reject tiny blank/corrupted placeholders
  });
  const validDocs = input.documents.filter((doc) => doc.base64.replace(/^data:[^;]+;base64,/, '').length >= 64);
  const validUrls = input.urls.filter((u) => /^https?:\/\//i.test(u));

  const isFillerNote =
    noteTrim.length > 0 &&
    validImages.length === 0 &&
    validDocs.length === 0 &&
    validUrls.length === 0 &&
    (/^(done|ok|okay|yes|finished|completed|did it|trust me|skip|next|ready|all set)[.!?\s]*$/i.test(noteTrim) ||
      uniqueNoteTokens.length < 4 ||
      noteTrim.length < 22);

  if (validImages.length === 0 && validDocs.length === 0 && validUrls.length === 0 && !noteTrim) {
    return {
      model_used: 'local-evidence-check',
      verdict: 'not_verified',
      matches_step: false,
      summary: 'No evidence attached yet. Upload a photo, document, link, or substantive voice/text note.',
      observed_evidence: 'Submission was empty.',
      missing_requirements: ['Attach a real photo/screenshot, file, link, or detailed voice/written note for this step.'],
      retry_guidance: 'Snap a photo with your camera or tap Speak Voice Note to describe specifically what you did.',
      document_excerpts: documentExcerpts,
      inspected_urls: inspectedUrls,
    };
  }

  if (isFillerNote) {
    return {
      model_used: 'local-evidence-check',
      verdict: 'not_verified',
      matches_step: false,
      summary: 'Evidence is too brief or generic to verify this step.',
      observed_evidence: `Received short note: "${noteTrim.slice(0, 80)}" with no photo, document, or link attached.`,
      missing_requirements: [
        'Describe the concrete result you achieved (at least 1–2 specific sentences or key measurements/details).',
        'For physical or visual steps, snap a quick photo using Take Photo.',
      ],
      retry_guidance: 'Upload a photo/screenshot OR speak/write a specific update naming what you completed and what you observed.',
      document_excerpts: documentExcerpts,
      inspected_urls: inspectedUrls,
    };
  }

  const evidenceParts: string[] = [];
  if (validImages.length > 0) evidenceParts.push(`${validImages.length} photo/screenshot attachment(s): ${input.images.map((i) => i.name).join(', ')}`);
  if (validDocs.length > 0) evidenceParts.push(`${validDocs.length} document(s): ${input.documents.map((d) => d.name).join(', ')}`);
  if (validUrls.length > 0) evidenceParts.push(`${validUrls.length} reference link(s)`);
  if (noteTrim) evidenceParts.push(`written/voice note (${noteTrim.length} chars, ${uniqueNoteTokens.length} key terms)`);

  const hasMediaEvidence = validImages.length > 0 || validDocs.length > 0;
  const hasSubstantiveNote = uniqueNoteTokens.length >= 5 && noteTrim.length >= 28;
  const hasRelevantLink = validUrls.length > 0 && (overlap.length >= 1 || uniqueNoteTokens.length >= 3 || noteTrim.length === 0);

  if (hasMediaEvidence || (hasSubstantiveNote && (overlap.length >= 1 || uniqueNoteTokens.length >= 8)) || hasRelevantLink) {
    return {
      model_used: 'local-evidence-check',
      verdict: 'verified',
      matches_step: true,
      summary: 'Evidence recorded and passed strict local verification. Add SARVAM_API_KEY on the server for full AI vision & semantic grading.',
      observed_evidence: `Verified: ${evidenceParts.join('; ')}.${overlap.length > 0 ? ` Matched step concepts: ${overlap.slice(0, 5).join(', ')}.` : ''}`,
      missing_requirements: [],
      retry_guidance: 'Next step unlocked — continue your sprint.',
      document_excerpts: documentExcerpts,
      inspected_urls: inspectedUrls,
    };
  }

  return {
    model_used: 'local-evidence-check',
    verdict: 'partial',
    matches_step: false,
    summary: 'Partial evidence received, but it needs more detail linking to this specific step.',
    observed_evidence: `Received ${evidenceParts.join('; ')}, but found limited overlap with "${input.stepText.slice(0, 90)}".`,
    missing_requirements: [
      `Include specific details or a photo directly showing "${input.stepText.slice(0, 80)}".`,
    ],
    retry_guidance: 'Add a quick photo using Take Photo or mention the exact result/details of this step in your voice note.',
    document_excerpts: documentExcerpts,
    inspected_urls: inspectedUrls,
  };
}

export async function verifyStepProof(
  userId: string,
  input: VerifyStepProofInput
): Promise<VerifyStepProofOutput> {
  if (!isSarvamConfigured()) {
    const docExcerpts: Array<{ name: string; excerpt: string }> = [];
    for (const doc of input.documents) {
      const cleanBase64 = doc.base64.replace(/^data:[^;]+;base64,/, '');
      const excerpt = isPlainTextDocument(doc.name, doc.mime_type)
        ? Buffer.from(cleanBase64, 'base64').toString('utf-8').trim().slice(0, 260)
        : 'Document attached (connect SARVAM_API_KEY for full OCR/PDF inspection).';
      docExcerpts.push({ name: doc.name, excerpt });
    }
    const inspected = input.urls.length > 0
      ? input.urls.map((url) => ({
          url,
          kind: (/github\.com/i.test(url) ? 'github_repo' : 'webpage') as 'github_repo' | 'webpage',
          accessible: false,
          title: url,
          excerpt: '',
          note: 'Local verification mode — URL format validated.',
        }))
      : [];
    return localVerifyStepProof(input, inspected, docExcerpts);
  }

  const models = getSarvamModels();
  const documentSections: string[] = [];
  const documentExcerpts: Array<{ name: string; excerpt: string }> = [];
  let usedDocAi = false;

  for (const doc of input.documents) {
    const cleanBase64 = doc.base64.replace(/^data:[^;]+;base64,/, '');
    if (isPlainTextDocument(doc.name, doc.mime_type)) {
      const decoded = Buffer.from(cleanBase64, 'base64').toString('utf-8').trim();
      const clipped = decoded.slice(0, 12000);
      documentSections.push(
        `### Uploaded File: ${doc.name}\n${clipped || '(File was empty)'}`
      );
      documentExcerpts.push({
        name: doc.name,
        excerpt: clipped.slice(0, 260),
      });
    } else {
      usedDocAi = true;
      const parsed = await sarvamParseDocument(userId, cleanBase64, doc.name, doc.mime_type);
      const clipped = parsed.text.slice(0, 12000);
      documentSections.push(
        `### Uploaded Document (Parsed with ${models.document}): ${doc.name}\n${clipped}`
      );
      documentExcerpts.push({
        name: doc.name,
        excerpt: clipped.slice(0, 260),
      });
    }
  }

  const inspectedUrls = input.urls.length > 0 ? await inspectProofUrls(input.urls) : [];

  const hasImages = input.images.length > 0;
  const evaluatorModel = hasImages ? models.proof_vision : models.reasoning;
  const modelLabel = usedDocAi ? `${models.document} + ${evaluatorModel}` : evaluatorModel;

  const promptParts: string[] = [
    `## Task Context`,
    `- Overall task: ${input.taskText}`,
    `- Sprint objective: ${input.sprintObjective}`,
    `- Sprint success criteria: ${input.successCriteria}`,
    `- Target action step to verify: ${input.stepText}`,
    ``,
    `## Submitted Proof`,
  ];

  if (input.noteText.trim()) {
    promptParts.push(`### Written Notes / Answer / Code Snippet\n${input.noteText.trim().slice(0, 12000)}`);
  }

  if (inspectedUrls.length > 0) {
    const urlBlocks = inspectedUrls.map((item) => {
      if (item.accessible && item.excerpt) {
        return `- **${item.title}** (${item.url}) [${item.note}]\n  Excerpt:\n  ${item.excerpt}`;
      }
      return `- **${item.url}** — Not directly readable by server (${item.note}). Do NOT assume unseen page contents prove completion.`;
    });
    promptParts.push(`### Reference Links (URL Inspection Results)\n${urlBlocks.join('\n\n')}`);
  }

  if (documentSections.length > 0) {
    promptParts.push(documentSections.join('\n\n'));
  }

  if (hasImages) {
    promptParts.push(
      `### Attached Screenshots / Images\n${input.images.length} image(s) attached below (${input.images.map((i) => i.name).join(', ')}). Inspect them carefully.`
    );
  }

  if (
    !input.noteText.trim() &&
    input.urls.length === 0 &&
    documentSections.length === 0 &&
    !hasImages
  ) {
    throw new SarvamApiError(400, 'Please attach a screenshot, document, link, or written proof before verifying.');
  }

  const userText = promptParts.join('\n');
  const userContent: string | V2ContentPart[] = hasImages
    ? [
        { type: 'text', text: userText },
        ...input.images.map((img): V2ContentPart => {
          const cleanBase64 = img.base64.replace(/^data:[^;]+;base64,/, '');
          const mime = normalizeImageMime(img.mime_type);
          return {
            type: 'image_url',
            image_url: { url: `data:${mime};base64,${cleanBase64}` },
          };
        }),
      ]
    : userText;

  const sysPrompt = loadPrompt('proof_verifier.txt') ||
    'You are a strict proof verifier. Return JSON with keys: verdict ("verified" | "partial" | "not_verified"), matches_step (boolean), summary (string), observed_evidence (string), missing_requirements (string[]), retry_guidance (string).';

  const result = await sarvamChatV2Json(
    {
      userId,
      model: evaluatorModel,
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userContent },
      ],
      temperature: 0.15,
      maxTokens: 900,
    },
    (obj) => {
      const rawVerdict = String(obj.verdict || '').toLowerCase().trim();
      const verdict: ProofVerdict =
        rawVerdict === 'verified'
          ? 'verified'
          : rawVerdict === 'partial'
            ? 'partial'
            : 'not_verified';
      const matchesStep =
        typeof obj.matches_step === 'boolean' ? obj.matches_step : verdict === 'verified';
      const missing = Array.isArray(obj.missing_requirements)
        ? obj.missing_requirements.map((item) => String(item).trim()).filter(Boolean).slice(0, 4)
        : [];
      return {
        model_used: modelLabel,
        verdict,
        matches_step: matchesStep,
        summary: String(
          obj.summary ||
            (verdict === 'verified'
              ? 'Submitted proof confirms this step was completed.'
              : verdict === 'partial'
                ? 'Partial progress verified, with key items still missing.'
                : 'Submitted proof does not yet confirm this step was completed.')
        ).trim(),
        observed_evidence: String(obj.observed_evidence || 'No clear evidence summary was returned.').trim(),
        missing_requirements: missing,
        retry_guidance: String(
          obj.retry_guidance ||
            (verdict === 'verified'
              ? 'Move on to the next step in your sprint.'
              : 'Add a clearer screenshot, output snippet, or finished excerpt showing this step done and retry.')
        ).trim(),
        document_excerpts: documentExcerpts,
        inspected_urls: inspectedUrls,
      };
    }
  );

  return result;
}

export async function parseIntakeDocument(
  userId: string,
  input: { filename: string; mime_type: string; base64: string }
): Promise<{
  filename: string;
  extracted_text: string;
  suggested_task: string;
  summary: string;
  deadline_hint: string;
  model_used: string;
}> {
  const cleanBase64 = input.base64.replace(/^data:[^;]+;base64,/, '');
  const models = getSarvamModels();
  let extractedText = '';
  let modelUsed = 'utf8-reader';

  if (isPlainTextDocument(input.filename, input.mime_type)) {
    extractedText = Buffer.from(cleanBase64, 'base64').toString('utf-8').trim().slice(0, 12000);
  } else {
    if (!isSarvamConfigured()) {
      throw new SarvamApiError(
        503,
        'Reading PDFs and images on Task Intake requires SARVAM_API_KEY configured on the server.'
      );
    }
    const parsed = await sarvamParseDocument(userId, cleanBase64, input.filename, input.mime_type);
    extractedText = parsed.text.slice(0, 12000);
    modelUsed = models.document;
  }

  if (!extractedText) {
    throw new SarvamApiError(400, `No readable text could be extracted from "${input.filename}".`);
  }

  if (isSarvamConfigured()) {
    try {
      const distilled = await sarvamChatJson(
        {
          userId,
          messages: [
            {
              role: 'system',
              content:
                'You extract a clear actionable task from an uploaded syllabus, assignment sheet, note, or screenshot text. Return ONLY JSON: {"suggested_task": "1 clear imperative sentence", "summary": "1-2 sentence summary of key requirements", "deadline_hint": "date/time if mentioned, else empty string"}.',
            },
            {
              role: 'user',
              content: `Filename: ${input.filename}\nExtracted text:\n${extractedText.slice(0, 8000)}`,
            },
          ],
          temperature: 0.2,
          maxTokens: 320,
        },
        (obj) => ({
          suggested_task: String(obj.suggested_task || '').trim(),
          summary: String(obj.summary || '').trim(),
          deadline_hint: String(obj.deadline_hint || '').trim(),
        })
      );
      if (distilled.suggested_task) {
        return {
          filename: input.filename,
          extracted_text: extractedText,
          suggested_task: distilled.suggested_task.slice(0, 240),
          summary: distilled.summary.slice(0, 420),
          deadline_hint: distilled.deadline_hint.slice(0, 80),
          model_used: `${modelUsed} + ${models.reasoning}`,
        };
      }
    } catch {
      // Fall back cleanly to first-line summary below
    }
  }

  const firstLine = extractedText
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#*\-\s]+/, '').trim())
    .find((l) => l.length >= 10) || `Complete work from ${input.filename}`;
  const deadlineMatch = extractedText.match(/\b(due|deadline|by)\s+([A-Za-z0-9, /:-]{3,28})/i);

  return {
    filename: input.filename,
    extracted_text: extractedText,
    suggested_task: `Complete: ${firstLine.slice(0, 140)}`,
    summary: extractedText.slice(0, 280),
    deadline_hint: deadlineMatch ? deadlineMatch[2].trim() : '',
    model_used: modelUsed,
  };
}

export async function shrinkStepToMicroStep(
  userId: string,
  input: { taskName: string; stepText: string; latestFeedback: string }
): Promise<{ micro_step_text: string; starter_prompt: string }> {
  if (isSarvamConfigured()) {
    try {
      return await sarvamChatJson(
        {
          userId,
          messages: [
            {
              role: 'system',
              content:
                'A user got stuck twice trying to verify a Focus Sprint step. Shrink the step into ONE tiny, concrete 2-minute micro-step that produces easily verifiable proof (like 3 bullet points, a 5-line snippet, or one opened draft screenshot). Return ONLY JSON: {"micro_step_text": "short imperative step (under 18 words)", "starter_prompt": "1 concrete sentence telling them what to paste or capture"}.',
            },
            {
              role: 'user',
              content: `Task: ${input.taskName}\nBlocked step: ${input.stepText}\nLatest feedback: ${input.latestFeedback}`,
            },
          ],
          temperature: 0.3,
          maxTokens: 220,
        },
        (obj) => ({
          micro_step_text: String(obj.micro_step_text || '').trim().slice(0, 160),
          starter_prompt: String(obj.starter_prompt || '').trim().slice(0, 240),
        })
      );
    } catch {
      // Fallback below
    }
  }

  return {
    micro_step_text: `2-min micro-step: Write 3 rough bullets starting "${input.stepText.slice(0, 52)}"`,
    starter_prompt: 'Paste just your 3 rough bullet points or a single screenshot of your draft to unlock momentum.',
  };
}

export async function runPrismReadinessCheck(
  userId: string,
  input: { task: WorkflowTaskState; plan: AgentPlan | null; sprints: SprintHistoryRecord[] }
): Promise<PrismCheckResult> {
  const { task, plan, sprints } = input;
  const models = getSarvamModels();
  const checkedAt = new Date().toISOString();

  const agentStepsTotal = plan?.steps.length || 0;
  const agentStepsVerified = plan?.steps.filter((s) => s.status === 'verified').length || 0;
  const userItems = task.checklist_items.filter((i) => i.actor_type === 'user');
  const userDone = userItems.filter((i) => i.status === 'completed').length;
  const linkedSprints = sprints.filter((s) => s.task_id === task.task_id);
  const sprintStepsVerified = linkedSprints.reduce((acc, s) => acc + (s.steps_verified || 0), 0);
  const sprintStepsSelf = linkedSprints.reduce((acc, s) => acc + (s.steps_self_checked || 0), 0);

  const stateSummary = [
    `Task goal: ${task.task_text}`,
    `Blocker: ${task.analysis_summary?.detected_blocker || 'Unknown'}`,
    `Deliverables verified: ${agentStepsVerified}/${agentStepsTotal}`,
    `User checklist completed: ${userDone}/${userItems.length}`,
    `Focus sprints completed for this task: ${linkedSprints.length} (${sprintStepsVerified} proof-verified steps, ${sprintStepsSelf} self-checked steps)`,
    `Execution status: ${task.contract_status}`,
  ].join('\n');

  if (isSarvamConfigured()) {
    try {
      const raw = await sarvamPrismDecision(userId, stateSummary, {
        goal_covered: {
          type: 'noul',
          instructions: 'Are the verified deliverables and completed user actions enough to honestly call this task ready to finish?',
        },
        readiness_level: {
          type: 'score',
          instructions: 'How ready is this task to be archived as genuinely completed? 0 = barely started, 4 = fully verified.',
          levels: 5,
        },
        recommended_action: {
          type: 'choice',
          instructions: 'What is the single best next action for the user?',
          options: [
            'Archive task as completed',
            'Run a Focus Sprint with proof verification',
            'Complete remaining user checklist items',
            'Re-run or fix failed deliverable steps',
          ],
        },
      });

      const answers = (raw.answers && typeof raw.answers === 'object' ? raw.answers : raw) as Record<string, Record<string, unknown>>;
      const goalObj = answers.goal_covered || {};
      const levelObj = answers.readiness_level || {};
      const actionObj = answers.recommended_action || {};

      const goalProb = Number(
        goalObj.probability ?? goalObj.prob ?? goalObj.true ?? goalObj.value ?? (goalObj.answer === true ? 0.85 : 0.45)
      );
      const safeProb = Number.isFinite(goalProb) ? Math.max(0, Math.min(1, goalProb)) : 0.5;

      const rawScore = Number(levelObj.score ?? levelObj.expected ?? levelObj.level ?? safeProb * 4);
      const normalizedScore = Number.isFinite(rawScore)
        ? Math.max(0, Math.min(100, Math.round((rawScore / 4) * 100)))
        : Math.round(safeProb * 100);

      const recommendedAction = String(
        actionObj.choice ?? actionObj.answer ?? actionObj.value ?? (userDone < userItems.length ? 'Complete remaining user checklist items' : 'Run a Focus Sprint with proof verification')
      );

      const readinessLabel: PrismCheckResult['readiness_label'] =
        normalizedScore >= 75 ? 'Ready to finish' : normalizedScore >= 40 ? 'Needs user action' : 'Incomplete';

      return {
        mode: 'sarvam-prism',
        model_used: models.decision,
        goal_covered_prob: Number(safeProb.toFixed(2)),
        readiness_score: normalizedScore,
        readiness_label: readinessLabel,
        recommended_action: recommendedAction,
        summary: `Sarvam Prism advisory estimate: ${normalizedScore}% ready (${Math.round(safeProb * 100)}% goal-coverage confidence).`,
        checked_at: checkedAt,
      };
    } catch {
      // Honest heuristic fallback below
    }
  }

  const delivRatio = agentStepsTotal > 0 ? agentStepsVerified / agentStepsTotal : 0;
  const userRatio = userItems.length > 0 ? userDone / userItems.length : 0;
  const sprintBonus = sprintStepsVerified > 0 ? 0.2 : linkedSprints.length > 0 ? 0.1 : 0;
  const score = Math.max(0, Math.min(100, Math.round((delivRatio * 0.45 + userRatio * 0.35 + sprintBonus) * 100)));
  const readinessLabel: PrismCheckResult['readiness_label'] =
    score >= 75 ? 'Ready to finish' : score >= 40 ? 'Needs user action' : 'Incomplete';
  const recommendedAction =
    agentStepsVerified < agentStepsTotal
      ? 'Re-run or fix failed deliverable steps'
      : userDone < userItems.length
        ? 'Complete remaining user checklist items'
        : linkedSprints.length === 0
          ? 'Run a Focus Sprint with proof verification'
          : 'Archive task as completed';

  return {
    mode: 'heuristic',
    model_used: 'local-heuristic',
    goal_covered_prob: Number((score / 100).toFixed(2)),
    readiness_score: score,
    readiness_label: readinessLabel,
    recommended_action: recommendedAction,
    summary: `Local readiness estimate (${agentStepsVerified}/${agentStepsTotal} deliverables verified, ${userDone}/${userItems.length} user items done, ${sprintStepsVerified} proof-verified sprint steps). Connect SARVAM_API_KEY for calibrated Sarvam Prism scoring.`,
    checked_at: checkedAt,
  };
}

export interface LiveScreenGuidanceResult {
  detected_context: string;
  alignment: ScreenGuideAlignment;
  guidance: string;
  next_micro_action: string;
  should_submit_proof: boolean;
  model_used: string;
}

export async function analyzeLiveScreenForGuidance(
  userId: string,
  input: {
    taskText: string;
    stepNumber: number;
    totalSteps: number;
    stepText: string;
    howToDoIt?: string[];
    proofToSubmit?: string;
    imageBase64: string;
    mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  }
): Promise<LiveScreenGuidanceResult> {
  if (!isSarvamConfigured()) {
    throw new SarvamApiError(
      503,
      'Live Screen Guide needs SARVAM_API_KEY configured on the server to analyze screenshots honestly.'
    );
  }

  const models = getSarvamModels();
  const cleanBase64 = input.imageBase64.replace(/^data:[^;]+;base64,/, '');
  const howToBlock =
    input.howToDoIt && input.howToDoIt.length > 0
      ? input.howToDoIt.map((l, i) => `${i + 1}. ${l}`).join('\n')
      : 'Work directly on this step yourself.';

  const sysPrompt = [
    'You are DoneSprint Screen Companion, a concise real-time TEACHER sitting on the right side of the user screen.',
    'The user is doing a real computer task (coding, academic project, resume, slides, docs, browser).',
    'STRICT TEACH-ONLY RULE: Never write finished code, final essay paragraphs, or completed answers for them. Guide WHERE to look, WHAT to check, HOW to approach the step in the exact window shown.',
    'Look carefully at the screenshot and detect what app/window/page is open right now.',
    'Return ONLY valid JSON with these exact keys:',
    '- detected_context (string, max 80 chars, e.g., "VS Code — editing server.ts" or "Browser — social feed" or "Word — blank draft")',
    '- alignment ("on_track" | "needs_adjustment" | "off_task" | "ready_to_verify")',
    '- guidance (string, 1-2 short actionable teaching sentences tailored to what is on screen)',
    '- next_micro_action (string, 1 crisp immediate action the user should take right now, max 110 chars)',
    '- should_submit_proof (boolean — true ONLY if the screenshot visibly shows real completed evidence matching this step)',
  ].join('\n');

  const userText = [
    `Overall task: ${input.taskText}`,
    `Current step (${input.stepNumber}/${input.totalSteps}): ${input.stepText}`,
    `Lesson guidance:\n${howToBlock}`,
    `Proof needed to unlock next step: ${input.proofToSubmit || 'Real visible progress matching this step.'}`,
    'Analyze the attached live screen frame and give calm, real-time Teach-Only guidance.',
  ].join('\n\n');

  const content: V2ContentPart[] = [
    { type: 'text', text: userText },
    {
      type: 'image_url',
      image_url: { url: `data:${input.mimeType};base64,${cleanBase64}` },
    },
  ];

  return await sarvamChatV2Json(
    {
      userId,
      model: models.proof_vision,
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content },
      ],
      temperature: 0.2,
      maxTokens: 420,
    },
    (obj) => {
      const rawAlign = String(obj.alignment || '').toLowerCase().trim();
      const alignment: ScreenGuideAlignment =
        rawAlign === 'ready_to_verify'
          ? 'ready_to_verify'
          : rawAlign === 'off_task'
            ? 'off_task'
            : rawAlign === 'needs_adjustment'
              ? 'needs_adjustment'
              : 'on_track';
      return {
        detected_context: String(obj.detected_context || 'Active computer window').trim().slice(0, 120),
        alignment,
        guidance: String(
          obj.guidance ||
            'Stay focused on the current unlocked step inside this window and make one visible improvement before checking again.'
        ).trim(),
        next_micro_action: String(
          obj.next_micro_action || 'Make one concrete edit or note for this step, then capture proof.'
        )
          .trim()
          .slice(0, 160),
        should_submit_proof:
          typeof obj.should_submit_proof === 'boolean'
            ? obj.should_submit_proof
            : alignment === 'ready_to_verify',
        model_used: models.proof_vision,
      };
    }
  );
}

