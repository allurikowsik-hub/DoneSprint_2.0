import type { TaskAnalysisResult } from './models.ts';

export interface SprintDurationEstimate {
  minutes: number;
  rationale: string;
  source: 'user_planned' | 'task_text' | 'deliverable_pack' | 'analysis_estimate' | 'category';
}

function clampMinutes(mins: number): number {
  return Math.max(5, Math.min(180, Math.round(mins)));
}

function parseExplicitDurationFromText(text: string): { minutes: number; matched: string } | null {
  const lower = (text || '').toLowerCase();
  const hrMinMatch = lower.match(/\b(\d{1,2})\s*(?:h|hr|hrs|hour|hours)\s*(?:and\s*)?(\d{1,2})\s*(?:m|min|mins|minute|minutes)\b/);
  if (hrMinMatch) {
    const mins = Number(hrMinMatch[1]) * 60 + Number(hrMinMatch[2]);
    if (mins >= 5 && mins <= 180) return { minutes: mins, matched: hrMinMatch[0] };
  }
  const hrMatch = lower.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/);
  if (hrMatch) {
    const mins = Math.round(Number(hrMatch[1]) * 60);
    if (mins >= 5 && mins <= 180) return { minutes: mins, matched: hrMatch[0] };
  }
  const minMatch = lower.match(/\b(\d{1,3})\s*(?:m|min|mins|minute|minutes)\b/);
  if (minMatch) {
    const mins = Number(minMatch[1]);
    if (mins >= 5 && mins <= 180) return { minutes: mins, matched: minMatch[0] };
  }
  return null;
}

/**
 * Computes a realistic real-world Focus Sprint duration from task analysis, explicit
 * user input, task phrasing, or generated deliverable size — never blindly defaulting to 15 min.
 */
export function estimateRealisticSprintMinutes(
  taskText: string,
  analysis?: Pick<TaskAnalysisResult, 'task_summary' | 'suggested_action_tool' | 'action_steps'> | null,
  options?: {
    userPlannedMinutes?: number | null;
    deliverableSectionCount?: number;
  }
): SprintDurationEstimate {
  if (options?.userPlannedMinutes && Number.isFinite(options.userPlannedMinutes) && options.userPlannedMinutes >= 5) {
    const minutes = clampMinutes(options.userPlannedMinutes);
    return {
      minutes,
      rationale: `Using your planned target of ${minutes} min from Task Intake.`,
      source: 'user_planned',
    };
  }

  const explicit = parseExplicitDurationFromText(taskText);
  if (explicit) {
    const minutes = clampMinutes(explicit.minutes);
    return {
      minutes,
      rationale: `Matched the "${explicit.matched}" duration stated in your task.`,
      source: 'task_text',
    };
  }

  const combined = `${taskText || ''} ${analysis?.task_summary || ''}`.toLowerCase();

  // Short track / physical runs (e.g., 100m, 200m, 400m, 800m)
  if (/\b(100|200|400|800)\s*(?:m|meter|meters|metre|metres)\b/i.test(combined)) {
    const dist = combined.match(/\b(100|200|400|800)\s*(?:m|meter|meters|metre|metres)\b/i)?.[1] || '400';
    const minutes = dist === '800' ? 18 : dist === '400' ? 12 : 10;
    return {
      minutes,
      rationale: `Realistic ${dist}m session: safe route check, dynamic warm-up, run, and cooldown.`,
      source: 'category',
    };
  }

  // Longer runs / cardio / workouts
  if (/\b(10\s*k|10000\s*m|half marathon)\b/i.test(combined)) {
    return {
      minutes: 75,
      rationale: 'Includes warm-up, pacing, main distance, cooldown, and proof logging.',
      source: 'category',
    };
  }
  if (/\b(5\s*k|5000\s*m|3\s*k|3\s*mile|workout|gym|exercise|jog|cycling|swim|yoga|training)\b/i.test(combined)) {
    const isShort = /\b(stretch|yoga|quick workout|pushup|plank|walk)\b/i.test(combined);
    return {
      minutes: isShort ? 20 : 40,
      rationale: isShort
        ? 'Covers setup, active movement block, and cooldown reflection.'
        : 'Real-world workout duration including warm-up, main set, cooldown, and log.',
      source: 'category',
    };
  }

  // Interview / viva / presentation rehearsal
  if (/\b(interview|mock interview|viva|technical round|system design|hr round|behavioral)\b/i.test(combined)) {
    const isDeepTech = /\b(technical|system design|coding|dsa|leetcode|algo|backend|frontend|sql|ml)\b/i.test(combined);
    const minutes = isDeepTech ? 60 : 45;
    return {
      minutes,
      rationale: isDeepTech
        ? 'Covers study pack review, technical Q&A drills, mock responses, and teach-back.'
        : 'Covers key questions, structured STAR stories, aloud rehearsal, and verification.',
      source: 'category',
    };
  }

  // Exam / study / chapter revision
  if (/\b(exam|midterm|final|chapter|textbook|revise|revision|study|lecture|syllabus|notes|quiz|test prep)\b/i.test(combined)) {
    return {
      minutes: 45,
      rationale: 'Realistic focused study block covering active reading, practice recall, and summary proof.',
      source: 'category',
    };
  }

  // Software build / debugging / coding / API / app
  if (/\b(build|code|coding|debug|fix bug|api|endpoint|app|website|frontend|backend|github|repo|project|deploy|refactor|sql|database)\b/i.test(combined)) {
    return {
      minutes: 50,
      rationale: 'Covers outlining the change, implementation, testing, and capturing output proof.',
      source: 'category',
    };
  }

  // Writing / resume / slides / report / essay
  if (/\b(resume|cv|cover letter|report|essay|paper|article|blog|slides|deck|ppt|powerpoint|documentation|readme|proposal)\b/i.test(combined)) {
    return {
      minutes: 35,
      rationale: 'Includes structure review, focused drafting, editing polish, and final proof check.',
      source: 'category',
    };
  }

  // Quick outreach / admin / email / calls
  if (/\b(email|reply|message|dm|call|schedule|book|form|submit application|pay bill|reminder)\b/i.test(combined)) {
    return {
      minutes: 10,
      rationale: 'Focused time-box to draft, double-check, send, and confirm completion.',
      source: 'category',
    };
  }

  // Scale by generated deliverable sections when present
  if (options?.deliverableSectionCount && options.deliverableSectionCount >= 2) {
    const minutes = clampMinutes(options.deliverableSectionCount * 10);
    return {
      minutes,
      rationale: `Allocated ~10 min for each of the ${options.deliverableSectionCount} deliverable sections.`,
      source: 'deliverable_pack',
    };
  }

  // Scale by analysis action steps count when available
  const stepCount = analysis?.action_steps?.length || 0;
  if (stepCount >= 3) {
    const minutes = clampMinutes(stepCount * 8);
    return {
      minutes,
      rationale: `Estimated ~8 min per step across ${stepCount} planned action steps.`,
      source: 'analysis_estimate',
    };
  }

  return {
    minutes: 25,
    rationale: 'Standard real-world deep focus block (Pomodoro length) adjusted from task scope.',
    source: 'category',
  };
}
