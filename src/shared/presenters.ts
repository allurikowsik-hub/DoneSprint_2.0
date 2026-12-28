import type { ProctorEligibility, RegisteredToolName, TaskAnalysisResult } from './models.js';
import { TOOL_CATALOG } from './models.js';

export function friendlyToolTitle(toolName: string | null | undefined): string {
  const raw = String(toolName || '').trim().toLowerCase();
  const entry = TOOL_CATALOG.find((t) => t.name === raw);
  if (entry) return entry.display_name;
  if (!raw) return 'Task Step';
  return raw.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function friendlyToolDescription(toolName: string | null | undefined): string {
  const raw = String(toolName || '').trim().toLowerCase();
  const entry = TOOL_CATALOG.find((t) => t.name === raw);
  if (entry) return entry.description;
  return 'Your generated material is ready to review and download.';
}

export function friendlyFileType(filename: string | null | undefined): string {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.md')) return 'Formatted Document';
  if (lower.endsWith('.txt')) return 'Text Document';
  if (lower.endsWith('.ics')) return 'Calendar Schedule';
  if (lower.endsWith('.pdf')) return 'PDF Document';
  if (lower.endsWith('.png')) return 'PNG Image';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'JPEG Image';
  return 'Downloadable File';
}

export function friendlyStatus(status: string | null | undefined): { label: string; color: string; bg: string } {
  const raw = String(status || '').trim().toUpperCase();
  const map: Record<string, { label: string; color: string; bg: string }> = {
    WAITING_FOR_APPROVAL: { label: 'Needs your approval', color: '#FBBF24', bg: 'rgba(251,191,36,0.14)' },
    AWAITING_APPROVAL: { label: 'Needs your approval', color: '#FBBF24', bg: 'rgba(251,191,36,0.14)' },
    PROPOSED: { label: 'Needs your approval', color: '#FBBF24', bg: 'rgba(251,191,36,0.14)' },
    READY_FOR_APPROVAL: { label: 'Your action plan is ready', color: '#FBBF24', bg: 'rgba(251,191,36,0.14)' },
    READY_TO_EXECUTE: { label: 'Ready to run', color: '#34D399', bg: 'rgba(52,211,153,0.14)' },
    APPROVED: { label: 'Ready to run', color: '#34D399', bg: 'rgba(52,211,153,0.14)' },
    RUNNING: { label: 'Working on it', color: '#818CF8', bg: 'rgba(99,102,241,0.16)' },
    EXECUTING: { label: 'Working on it', color: '#818CF8', bg: 'rgba(99,102,241,0.16)' },
    PARTIALLY_COMPLETED: { label: 'Partially completed', color: '#FBBF24', bg: 'rgba(251,191,36,0.14)' },
    VERIFIED_COMPLETED: { label: 'Successfully completed', color: '#34D399', bg: 'rgba(52,211,153,0.14)' },
    VERIFIED: { label: 'Verified completed', color: '#34D399', bg: 'rgba(52,211,153,0.14)' },
    COMPLETED: { label: 'Successfully completed', color: '#34D399', bg: 'rgba(52,211,153,0.14)' },
    REQUIRES_USER_ACTION: { label: 'Your attention is needed', color: '#F59E0B', bg: 'rgba(245,158,11,0.14)' },
    FAILED: { label: 'Needs attention', color: '#F87171', bg: 'rgba(248,113,113,0.14)' },
    REJECTED: { label: 'Declined', color: '#94A3B8', bg: 'rgba(148,163,184,0.14)' },
    REJECTED_ALL: { label: 'Declined', color: '#94A3B8', bg: 'rgba(148,163,184,0.14)' },
    SKIPPED: { label: 'Skipped', color: '#94A3B8', bg: 'rgba(148,163,184,0.14)' },
    PLANNED: { label: 'Action plan ready', color: '#818CF8', bg: 'rgba(99,102,241,0.14)' },
    NOT_STARTED: { label: 'Up next', color: '#94A3B8', bg: 'rgba(148,163,184,0.14)' },
  };
  return map[raw] || { label: raw ? raw.replace(/_/g, ' ') : 'Ready', color: '#94A3B8', bg: 'rgba(148,163,184,0.14)' };
}

export function friendlyArgumentLabel(key: string): string {
  const map: Record<string, string> = {
    target_role: 'Target Role',
    role_or_topic: 'Role or Topic',
    experience_level: 'Experience Level',
    hours_until_interview: 'Hours Until Interview',
    tech_focus: 'Technical Focus',
    question_count: 'Question Count',
    goal_title: 'Schedule Title',
    tasks_to_schedule: 'Tasks to Schedule',
    start_date: 'Start Date',
    daily_start_time: 'Daily Start Time',
    block_minutes: 'Block Length (min)',
    days: 'Number of Days',
    export_ics: 'Include Calendar File (.ics)',
    title: 'Document Title',
    doc_kind: 'Document Type',
    objective: 'Objective',
    source_points: 'Key Notes',
    document_title: 'Document Title',
    document_type: 'Document Type',
    task_goal: 'Goal',
    key_points_or_requirements: 'Key Points',
    project_name: 'Project Name',
    description: 'Description',
    tech_stack: 'Tech Stack',
    key_features: 'Key Features',
    subject_or_goal: 'Subject or Goal',
    topics: 'Topics',
    timeframe_days: 'Days',
    daily_minutes: 'Daily Minutes',
    current_level: 'Current Level',
    task_title: 'Checklist Title',
    items: 'Checklist Items',
    focus_areas: 'Focus Areas',
  };
  return map[key] || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatMmSs(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function sanitizeFilename(name: string, fallbackPrefix = 'donesprint'): string {
  const cleaned = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  const base = cleaned || `${fallbackPrefix}_${Date.now()}.md`;
  return base.endsWith('.md') ? base : `${base}.md`;
}

export function isRegisteredTool(name: string): name is RegisteredToolName {
  return TOOL_CATALOG.some((t) => t.name === name);
}

const EXTERNAL_COMPUTER_RE =
  /\b(project|academic project|capstone|thesis code|app|website|web app|mobile app|api|backend|frontend|database|sql|code|coding|program|programming|script|debug|bug|fix|build|develop|implement|deploy|deployment|host|server|docker|git|github|gitlab|repo|repository|readme|commit|pull request|pr\b|terminal|cli|ide|vs\s*code|vscode|react|node|python|java\b|c\+\+|typescript|javascript|html|css|figma|canva|photoshop|blender|excel|spreadsheet|powerpoint|ppt|slides?|presentation deck|resume|cv\b|portfolio|word doc|google doc|pdf edit|video edit|record video|install|setup|configure|browser|research online|download|upload|submit portal|form submission|email send|send email)\b/i;

const EXTERNAL_STEP_CUE_RE =
  /\b(open vs\s*code|open your ide|open your code|open terminal|run npm|push to github|commit to|deploy to|edit your resume|edit the file|open figma|open excel|open powerpoint|in your repo|your codebase)\b/i;

const LEARNING_TASK_RE =
  /\b(study|studying|learn|learning|revise|revision|review|exam|test|quiz|midterm|final|viva|interview|mock interview|hr question|behavioral|flashcard|memorize|recall|active recall|understand|concept|chapter|lecture|notes|summarize|summary|practice|drill|rehearse|rehearsal|brainstorm|outline|reflection|reflect|reading|read|math problem|solve problem|essay plan|speech practice|language practice|prepare for|prep for)\b/i;

export function assessProctorEligibility(
  taskText: string,
  analysis?: Pick<TaskAnalysisResult, 'task_summary' | 'suggested_action_tool' | 'action_steps'> | null
): ProctorEligibility {
  const combinedTask = `${taskText || ''} ${analysis?.task_summary || ''}`.trim();
  const stepsText = (analysis?.action_steps || []).join(' ');

  // Rehearsal/interview/study tasks mentioning a project casually (e.g., "practice explaining my project for viva")
  const isPureRehearsal =
    /\b(practice explaining|explain my|rehearse|viva|mock interview|interview prep|interview tomorrow|prepare for.*interview|prepare for.*viva)\b/i.test(
      taskText || ''
    ) && !/\b(build|code|debug|push|deploy|readme|repo|github|edit|slides?|ppt)\b/i.test(taskText || '');

  if (!isPureRehearsal) {
    if (analysis?.suggested_action_tool === 'create_project_readme') {
      return {
        eligible: false,
        category: 'external_computer_work',
        recommended_mode: 'standard',
        reason:
          'This task works with your project files or repository on your computer. Proctored Lockdown is restricted to self-contained learning tasks so you can freely switch to your editor, browser, or files.',
      };
    }

    if (EXTERNAL_COMPUTER_RE.test(combinedTask) || EXTERNAL_STEP_CUE_RE.test(stepsText)) {
      return {
        eligible: false,
        category: 'external_computer_work',
        recommended_mode: 'standard',
        reason:
          'This task requires using apps, files, or tools on your computer (such as coding, building a project, editing documents, or using a browser). Proctored Lockdown is restricted to self-contained learning and practice tasks.',
      };
    }
  }

  if (
    isPureRehearsal ||
    LEARNING_TASK_RE.test(combinedTask) ||
    analysis?.suggested_action_tool === 'build_interview_package' ||
    analysis?.suggested_action_tool === 'generate_interview_questions' ||
    analysis?.suggested_action_tool === 'create_study_plan'
  ) {
    return {
      eligible: true,
      category: 'in_app_learning',
      recommended_mode: 'proctored',
      reason:
        'This is a self-contained learning or practice task that you can complete right inside DoneSprint without switching to other computer apps.',
    };
  }

  return {
    eligible: false,
    category: 'external_computer_work',
    recommended_mode: 'standard',
    reason:
      'Proctored Lockdown is reserved for self-contained study, revision, and interview-practice tasks that do not need other computer apps. Using Standard Focus Mode avoids false tab-switch warnings.',
  };
}
