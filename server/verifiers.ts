import type { RegisteredToolName, VerificationCheck, VerificationResult } from '../src/shared/models.js';

const SECRET_PATTERNS: RegExp[] = [
  /sk-[a-zA-Z0-9]{20,}/,
  /SARVAM_API_KEY\s*=\s*(?!your_|<|\$)[a-zA-Z0-9_\-]{12,}/i,
  /api[_-]?subscription[_-]?key\s*[:=]\s*['"]?[a-zA-Z0-9_\-]{12,}/i,
];

const PLACEHOLDER_PATTERNS: RegExp[] = [
  /\[INSERT\s+[A-Z0-9_\s]{3,}\]/i,
  /\bTBD\b/,
  /\bTODO:\s*\w+/,
];

const UNSAFE_COMMAND_PATTERNS: RegExp[] = [
  /\brm\s+-rf\s+\/(?:\s|$|\*)/i,
  /curl\s+[^|\n]+\|\s*(?:ba)?sh\b/i,
];

function extractKeywords(text: string): string[] {
  const stop = new Set(['the', 'and', 'for', 'with', 'app', 'project', 'prep', 'interview', 'study', 'plan']);
  const words = (text || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  const unique: string[] = [];
  for (const w of words) {
    if (!stop.has(w) && !unique.includes(w)) {
      unique.push(w);
    }
    if (unique.length >= 5) break;
  }
  return unique;
}

function baseChecks(filename: string, content: string, minChars = 100): VerificationCheck[] {
  const trimmed = (content || '').trim();
  const sizeOk = trimmed.length >= minChars;
  const hasHeading = /^#{1,3}\s+\S+/m.test(trimmed);
  const fenceCount = (trimmed.match(/^\s*```/gm) || []).length;
  const balancedFences = fenceCount % 2 === 0;
  const noPlaceholders = !PLACEHOLDER_PATTERNS.some((p) => p.test(trimmed));
  const noSecretLeak = !SECRET_PATTERNS.some((p) => p.test(trimmed));

  return [
    {
      name: 'artifact_present',
      passed: Boolean(filename) && trimmed.length > 0,
      detail: filename ? `Generated ${filename}` : 'Missing output filename',
    },
    {
      name: 'non_empty_content',
      passed: sizeOk,
      detail: sizeOk ? `${trimmed.length} chars written` : `Content too short (< ${minChars} chars)`,
    },
    {
      name: 'markdown_structure',
      passed: hasHeading,
      detail: hasHeading ? 'Contains Markdown headings' : 'Missing Markdown heading structure',
    },
    {
      name: 'balanced_code_fences',
      passed: balancedFences,
      detail: balancedFences ? 'All Markdown code blocks are closed' : `Unbalanced code fences (${fenceCount})`,
    },
    {
      name: 'no_placeholder_stubs',
      passed: noPlaceholders,
      detail: noPlaceholders ? 'No unfinished placeholder markers found' : 'Contains TODO/TBD/[INSERT] placeholders',
    },
    {
      name: 'no_secret_leak',
      passed: noSecretLeak,
      detail: noSecretLeak ? 'No API key patterns detected' : 'Potential secret pattern detected',
    },
  ];
}

export function verifyArtifactOutput(
  toolName: RegisteredToolName,
  filename: string,
  content: string,
  args: Record<string, unknown>,
  companionIcsContent?: string | null
): VerificationResult {
  const low = (content || '').toLowerCase();
  let checks: VerificationCheck[];

  if (toolName === 'build_interview_package') {
    checks = baseChecks(filename, content, 240);
    const hasTech = /(technical|coding|system|sql|python|api|architecture|concept)/i.test(low);
    const hasHr = /(\bhr\b|behavioral|star\b|conflict|strength|weakness|tell me about)/i.test(low);
    const hasSched = /(schedule|timeline|hour|time[\s-]box|block|\|\s*time)/i.test(low);
    const hasGuidance = /(answer|guidance|covers|hint|strong|drill|practice)/i.test(low);
    const qCount = (content.match(/\?/g) || []).length;
    const minQ = Math.max(3, Math.min(4, Number(args.question_count || 6)));
    checks.push(
      { name: 'has_technical_section', passed: hasTech, detail: hasTech ? 'Includes technical interview content' : 'Missing technical section' },
      { name: 'has_hr_behavioral_section', passed: hasHr, detail: hasHr ? 'Includes HR/behavioral interview content' : 'Missing HR/behavioral section' },
      { name: 'has_prep_schedule', passed: hasSched, detail: hasSched ? 'Includes time-boxed preparation schedule' : 'Missing preparation schedule' },
      { name: 'has_answer_guidance', passed: hasGuidance, detail: hasGuidance ? 'Includes answer guidance and practice drill' : 'Missing answer guidance' },
      { name: 'contains_questions', passed: qCount >= minQ, detail: `Detected ${qCount} question(s) (min ${minQ})` }
    );
  } else if (toolName === 'create_schedule_plan') {
    checks = baseChecks(filename, content, 120);
    const hasTimes = /(\d{1,2}:\d{2}|day\s*\d+|block\s*\d+|time\s*slot)/i.test(content);
    checks.push({
      name: 'contains_time_blocks',
      passed: hasTimes,
      detail: hasTimes ? 'Includes concrete time blocks' : 'Missing time blocks or day slots',
    });
    if (args.export_ics !== false) {
      const ics = companionIcsContent || '';
      const eventCount = (ics.match(/BEGIN:VEVENT/g) || []).length;
      const icsOk = ics.includes('BEGIN:VCALENDAR') && ics.includes('END:VCALENDAR') && eventCount >= 1 && ics.includes('DTSTART');
      checks.push({
        name: 'ics_calendar_verified',
        passed: icsOk,
        detail: icsOk ? `Exported valid .ics (${eventCount} event(s))` : 'Invalid or missing .ics calendar file',
      });
    }
  } else if (toolName === 'generate_interview_questions') {
    checks = baseChecks(filename, content, 120);
    const qCount = (content.match(/\?/g) || []).length;
    const minQ = Math.max(2, Math.min(3, Number(args.question_count || 3)));
    checks.push(
      { name: 'contains_questions', passed: qCount >= minQ, detail: `Detected ${qCount} question markers (min ${minQ})` },
      { name: 'contains_answer_guidance', passed: /(answer|hint|key point|approach|explain|drill)/i.test(low), detail: 'Checks for answer guidance' }
    );
  } else if (toolName === 'create_project_readme') {
    checks = baseChecks(filename, content, 120);
    checks.push(
      { name: 'contains_setup_or_usage', passed: /(install|setup|getting started|quick start|run|usage)/i.test(low), detail: 'Includes setup/usage instructions' },
      { name: 'contains_project_overview', passed: /(feature|overview|architecture|tech stack|structure)/i.test(low), detail: 'Includes project overview/features' },
      { name: 'no_unsafe_commands', passed: !UNSAFE_COMMAND_PATTERNS.some((p) => p.test(content)), detail: 'No unsafe shell commands detected' }
    );
  } else if (toolName === 'create_study_plan') {
    checks = baseChecks(filename, content, 120);
    checks.push(
      { name: 'contains_schedule', passed: /(day\s*\d+|week\s*\d+|session\s*\d+)/i.test(low), detail: 'Includes structured day/session schedule' },
      { name: 'contains_checkpoints', passed: /(checkpoint|recall|sprint|practice|review|quiz)/i.test(low), detail: 'Includes active-recall checkpoints' }
    );
  } else if (toolName === 'execute_checklist') {
    checks = baseChecks(filename, content, 120);
    checks.push(
      { name: 'checklist_progress_computed', passed: low.includes('overall progress') && low.includes('%'), detail: 'Progress ratio and percentage calculated' },
      { name: 'completion_distinction_clear', passed: low.includes('independently verified') && low.includes('user-confirmed'), detail: 'Separates user-confirmed vs verified completion' }
    );
  } else {
    checks = baseChecks(filename, content, 100);
    checks.push({
      name: 'structured_content',
      passed: /(^\s*[-*]\s+|^\s*\d+[.)]\s+|\|.*\|)/m.test(content),
      detail: 'Contains structured bullets, numbered items, or tables',
    });
  }

  const kwSource = String(args.target_role || args.role_or_topic || args.project_name || args.subject_or_goal || args.title || args.document_title || args.goal_title || '');
  const kws = extractKeywords(kwSource);
  if (kws.length > 0) {
    const matched = kws.filter((kw) => low.includes(kw));
    checks.push({
      name: 'topic_alignment',
      passed: matched.length >= 1,
      detail: matched.length >= 1 ? `Aligned with requested topic (${matched.join(', ')})` : `Missing expected terms (${kws.join(', ')})`,
    });
  }

  const passedCount = checks.filter((c) => c.passed).length;
  const verified = checks.every((c) => c.passed);
  return {
    verified,
    checks,
    summary: `${passedCount}/${checks.length} verification checks passed` + (verified ? ' — deliverable verified.' : ' — review recommended.'),
  };
}
