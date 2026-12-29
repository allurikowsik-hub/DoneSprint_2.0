export type BlockerType =
  | 'Lack of clarity'
  | 'Overwhelming task'
  | 'Distraction'
  | 'Fear of failure'
  | 'Low motivation'
  | 'Poor time management'
  | 'Resource gap'
  | 'Unknown or other';

export const ALLOWED_BLOCKERS: BlockerType[] = [
  'Lack of clarity',
  'Overwhelming task',
  'Distraction',
  'Fear of failure',
  'Low motivation',
  'Poor time management',
  'Resource gap',
  'Unknown or other',
];

export type ComplexityLevel = 'low' | 'medium' | 'high';
export type ConfidenceLabel = 'low' | 'medium' | 'high';

export type ActionToolName =
  | 'build_interview_package'
  | 'create_schedule_plan'
  | 'create_document'
  | 'create_action_guide'
  | 'generate_interview_questions'
  | 'create_project_readme'
  | 'create_study_plan'
  | 'execute_checklist'
  | 'none';

export type RegisteredToolName = Exclude<ActionToolName, 'none'>;

export const SPRINT_OUTCOMES = [
  'Completed the planned action',
  'Made partial progress',
  'Got stuck',
  'Need more time',
] as const;

export type WorkflowStageKey =
  | 'task_intake'
  | 'task_analysis'
  | 'action_center'
  | 'approval'
  | 'execution'
  | 'focus_sprint'
  | 'history';

export type PageKey =
  | 'Overview'
  | 'Task Analysis'
  | 'AI Action Center'
  | 'Focus Sprint'
  | 'Sprint History'
  | 'Proof of Completion'
  | 'Recovery Center'
  | 'Productivity Insights'
  | 'Settings';

export type ActionCenterSubtab = 'plan' | 'approval' | 'execution';

export interface StageDefinition {
  stage: WorkflowStageKey;
  stepNum: number;
  label: string;
  page: PageKey;
  subtab: ActionCenterSubtab | null;
}

export const STAGE_DEFINITIONS: StageDefinition[] = [
  { stage: 'task_intake', stepNum: 1, label: '1. Task Intake', page: 'Overview', subtab: null },
  { stage: 'task_analysis', stepNum: 2, label: '2. Task Analysis', page: 'Task Analysis', subtab: null },
  { stage: 'action_center', stepNum: 3, label: '3. AI Action Center', page: 'AI Action Center', subtab: 'plan' },
  { stage: 'approval', stepNum: 4, label: '4. Approval', page: 'AI Action Center', subtab: 'approval' },
  { stage: 'execution', stepNum: 5, label: '5. Execution & Verification', page: 'AI Action Center', subtab: 'execution' },
  { stage: 'focus_sprint', stepNum: 6, label: '6. Focus Sprint', page: 'Focus Sprint', subtab: null },
  { stage: 'history', stepNum: 7, label: '7. History', page: 'Sprint History', subtab: null },
];

export const BLOCKER_PLAYBOOK: Record<BlockerType, { color: string; shortTactic: string }> = {
  'Lack of clarity': {
    color: '#38BDF8',
    shortTactic: 'Define one concrete artifact before doing anything else.',
  },
  'Overwhelming task': {
    color: '#F59E0B',
    shortTactic: 'Hide the whole mountain; slice out a single 15-minute brick.',
  },
  Distraction: {
    color: '#FB7185',
    shortTactic: 'Remove notifications and lock onto one window for 15 minutes.',
  },
  'Fear of failure': {
    color: '#C084FC',
    shortTactic: 'Aim for an ugly first draft. Editing is easier than perfection.',
  },
  'Low motivation': {
    color: '#F97316',
    shortTactic: 'Shrink entry cost to 2 minutes of action before deciding to stop.',
  },
  'Poor time management': {
    color: '#2DD4BF',
    shortTactic: 'Time-box a strict 15-minute block instead of open-ended planning.',
  },
  'Resource gap': {
    color: '#FACC15',
    shortTactic: 'List the exact missing link, doc, or fact and spend 5 minutes finding it.',
  },
  'Unknown or other': {
    color: '#94A3B8',
    shortTactic: 'Run a 2-minute scoping pass to uncover what feels sticky.',
  },
};

export interface TaskAnalysisResult {
  task_summary: string;
  complexity: ComplexityLevel;
  detected_blocker: BlockerType;
  blocker_explanation: string;
  confidence_level: number;
  confidence_label: ConfidenceLabel;
  recommended_intervention: string;
  missing_information: string[];
  action_steps: string[];
  first_action: string;
  estimated_time: string;
  success_criteria: string;
  suggested_action_tool: ActionToolName;
}

export interface VerificationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface VerificationResult {
  verified: boolean;
  checks: VerificationCheck[];
  summary: string;
}

export interface ArtifactFile {
  id: string;
  filename: string;
  title: string;
  tool_name: RegisteredToolName;
  mime_type: string;
  content: string;
  created_at: string;
  companion_ics_filename?: string;
  companion_ics_content?: string;
}

export type StepStatus = 'proposed' | 'approved' | 'rejected' | 'running' | 'verified' | 'failed' | 'skipped';

export interface AgentPlanStep {
  step_id: string;
  title: string;
  tool_name: RegisteredToolName;
  rationale: string;
  arguments: Record<string, string | number | boolean | string[]>;
  depends_on: string[];
  requires_approval: boolean;
  status: StepStatus;
  input_hash: string;
  approved_hash?: string | null;
  artifact_id?: string | null;
  filename?: string | null;
  content_markdown?: string | null;
  companion_ics_filename?: string | null;
  companion_ics_content?: string | null;
  verification?: VerificationResult | null;
  error?: string | null;
  executed_at?: string | null;
  verified_at?: string | null;
  attempt_count?: number;
  updated_at: string;
}

export interface AgentPlan {
  plan_id: string;
  task_id: string;
  goal: string;
  summary: string;
  status: 'planned' | 'awaiting_approval' | 'ready_to_execute' | 'requires_user_action' | 'verified_completed' | 'partially_completed' | 'rejected_all';
  steps: AgentPlanStep[];
  created_at: string;
  updated_at: string;
}

export interface ChecklistItem {
  item_id: string;
  title: string;
  actor_type: 'agent' | 'user';
  status: 'pending' | 'in_progress' | 'completed' | 'blocked';
  evidence: string;
  confirmed_at?: string | null;
  updated_at: string;
}

export type ExecutionPhase = 'PLANNED' | 'EXECUTED' | 'VERIFIED';

export type FinalOutcomeStatus =
  | 'in_progress'
  | 'needs_user_confirmation'
  | 'verified_completed'
  | 'partially_completed'
  | 'failed';

export type EvidenceType =
  | 'generated_file'
  | 'tool_execution'
  | 'output_validation'
  | 'user_confirmation'
  | 'retry_attempt';

export type EvidenceSource = 'system_verified' | 'user_confirmed';

export type EvidenceStatus = 'verified' | 'failed' | 'recorded' | 'pending';

export interface EvidenceItem {
  id: string;
  task_id: string;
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
  created_at: string;
}

export type ExecutionEventType =
  | 'task_planned'
  | 'action_approved'
  | 'action_rejected'
  | 'action_executed'
  | 'verification_passed'
  | 'verification_failed'
  | 'action_retried'
  | 'action_skipped'
  | 'user_confirmed'
  | 'user_unconfirmed'
  | 'task_finalized'
  | 'recovery_interrupted'
  | 'recovery_resumed';

export interface ExecutionHistoryEvent {
  id: string;
  task_id: string;
  action_id?: string | null;
  action_title?: string | null;
  event_type: ExecutionEventType;
  summary: string;
  timestamp: string;
}

export interface CompletionReportDeliverable {
  artifact_id: string;
  filename: string;
  title: string;
  tool_name: RegisteredToolName;
  accessible: boolean;
  size_bytes: number;
  companion_ics_filename?: string | null;
  created_at: string;
  verification_passed: boolean;
}

export interface CompletionReportActionSummary {
  id: string;
  title: string;
  actor_type: 'agent' | 'user';
  bucket: 'planned' | 'executed' | 'verified' | 'failed' | 'pending' | 'skipped' | 'rejected';
  status_label: string;
  tool_name?: RegisteredToolName;
  reason?: string | null;
  executed_at?: string | null;
  verified_at?: string | null;
  attempt_count: number;
  source: 'system_verified' | 'user_confirmed' | 'pending';
  evidence_note?: string;
}

export interface CompletionReport {
  task_id: string;
  original_task: string;
  plan_summary: string;
  completion_phase: ExecutionPhase;
  final_status: FinalOutcomeStatus;
  is_finalized: boolean;
  finalized_at?: string | null;
  counts: {
    total_planned: number;
    executed: number;
    verified_system: number;
    verified_user: number;
    failed: number;
    pending: number;
    skipped_or_rejected: number;
  };
  actions: CompletionReportActionSummary[];
  deliverables: CompletionReportDeliverable[];
  evidence: EvidenceItem[];
  history: ExecutionHistoryEvent[];
  summary_text: string;
  generated_at: string;
}

export type VerificationMode = 'strict' | 'flexible';
export type StepVerificationStatus = 'unverified' | 'partial' | 'verified' | 'self_checked';
export type ProofVerdict = 'verified' | 'partial' | 'not_verified';

export interface ProofAttachmentMeta {
  id: string;
  kind: 'image' | 'document' | 'url';
  name: string;
  mime_type?: string;
  size_bytes?: number;
  url?: string;
  thumbnail_data_url?: string;
  excerpt?: string;
}

export interface UrlInspectionSummary {
  url: string;
  kind: 'github_repo' | 'github_commit' | 'github_pr' | 'github_file' | 'webpage' | 'unavailable';
  accessible: boolean;
  title: string;
  excerpt: string;
  note: string;
}

export interface ProofAttempt {
  attempt_id: string;
  submitted_at: string;
  note_text: string;
  urls: string[];
  inspected_urls?: UrlInspectionSummary[];
  attachments: ProofAttachmentMeta[];
  model_used: string;
  verdict: ProofVerdict;
  matches_step: boolean;
  summary: string;
  observed_evidence: string;
  missing_requirements: string[];
  retry_guidance: string;
}

export type SprintTrack = 'learning' | 'physical' | 'build';
export type SprintStepKind = 'prepare' | 'focus' | 'quiz' | 'review' | 'standard';

export interface RecallQuizQuestion {
  id: string;
  question: string;
  key_points: string[];
  hint?: string;
}

export interface RecallQuizAnswerResult {
  question_id: string;
  user_answer: string;
  score: number;
  passed: boolean;
  feedback: string;
  missing_points: string[];
}

export interface StepQuizData {
  topic: string;
  resource_note: string;
  focus_notes?: string;
  mode: 'questions' | 'teach_back';
  questions: RecallQuizQuestion[];
  answers?: RecallQuizAnswerResult[];
  teach_back_text?: string;
  overall_score?: number;
  passed?: boolean;
  summary?: string;
  strengths?: string[];
  gap_notes?: string[];
  evaluated_at?: string;
  model_used?: string;
}

export interface SprintStep {
  id: string;
  text: string;
  why_it_matters?: string;
  how_to_do_it?: string[];
  example_hint?: string;
  proof_to_submit?: string;
  step_kind?: SprintStepKind;
  suggested_minutes?: number;
  resource_note?: string;
  focus_notes?: string;
  quiz_data?: StepQuizData;
  is_completed: boolean;
  verification_status: StepVerificationStatus;
  proof_attempts: ProofAttempt[];
  is_micro_step?: boolean;
  micro_step_parent_id?: string | null;
  source_filename?: string;
  source_section_title?: string;
  source_excerpt?: string;
}

export interface SprintDeliverableDoc {
  artifact_id: string;
  filename: string;
  title: string;
  content_markdown: string;
}

export interface MemoryMatch {
  task_id: string;
  task_text: string;
  detected_blocker: BlockerType;
  outcome: string;
  similarity: number;
  mode: 'embeddinggemma-2' | 'local_keywords';
  lesson: string;
}

export interface PrismCheckResult {
  mode: 'sarvam-prism' | 'heuristic';
  model_used: string;
  goal_covered_prob: number;
  readiness_score: number;
  readiness_label: 'Ready to finish' | 'Needs user action' | 'Incomplete';
  recommended_action: string;
  summary: string;
  checked_at: string;
}

export const INDIAN_LANGUAGES: Array<{ code: string; label: string }> = [
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'te-IN', label: 'Telugu' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'ml-IN', label: 'Malayalam' },
  { code: 'bn-IN', label: 'Bengali' },
  { code: 'mr-IN', label: 'Marathi' },
  { code: 'gu-IN', label: 'Gujarati' },
  { code: 'od-IN', label: 'Odia' },
  { code: 'pa-IN', label: 'Punjabi' },
  { code: 'en-IN', label: 'English' },
];

export interface CoachMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

export type ProctorEventType =
  | 'session_started'
  | 'fullscreen_entered'
  | 'fullscreen_exit'
  | 'tab_hidden'
  | 'tab_returned'
  | 'window_blur'
  | 'camera_enabled'
  | 'camera_lost'
  | 'auto_paused'
  | 'violation_acknowledged'
  | 'session_ended';

export type ProctorSeverity = 'info' | 'warning' | 'critical';

export interface ProctorConfig {
  enabled: boolean;
  require_fullscreen: boolean;
  monitor_tab_focus: boolean;
  enable_camera: boolean;
  max_warnings: number;
  auto_pause_on_limit: boolean;
  honor_code_accepted: boolean;
}

export interface ProctorEligibility {
  eligible: boolean;
  category: 'in_app_learning' | 'external_computer_work';
  reason: string;
  recommended_mode: 'proctored' | 'standard';
}

export type ScreenGuideAlignment = 'on_track' | 'needs_adjustment' | 'off_task' | 'ready_to_verify';

export interface ScreenGuideSuggestion {
  id: string;
  checked_at: string;
  detected_context: string;
  alignment: ScreenGuideAlignment;
  guidance: string;
  next_micro_action: string;
  should_submit_proof: boolean;
  model_used: string;
  trigger: 'auto_window_change' | 'manual_check' | 'snapshot_upload';
}

export interface ProctorEvent {
  id: string;
  type: ProctorEventType;
  severity: ProctorSeverity;
  message: string;
  duration_sec?: number;
  penalty: number;
  timestamp: string;
}

export interface ActiveSprint {
  sprint_id: string;
  task_id: string | null;
  task_name: string;
  detected_blocker: BlockerType;
  sprint_objective: string;
  distraction_rule: string;
  success_criteria: string;
  steps: SprintStep[];
  planned_duration_sec: number;
  timer_status: 'idle' | 'running' | 'paused' | 'ended' | 'completed_timer';
  timer_started_epoch: number | null;
  paused_at_epoch: number | null;
  total_paused_sec: number;
  final_remaining_sec: number | null;
  final_elapsed_sec: number | null;
  awaiting_reflection: boolean;
  finalized: boolean;
  source: 'ai' | 'manual';
  verification_mode: VerificationMode;
  proctor_enabled?: boolean;
  proctor_config?: ProctorConfig;
  proctor_eligibility?: ProctorEligibility;
  proctor_events?: ProctorEvent[];
  integrity_score?: number;
  proctor_violations?: number;
  proctor_flagged?: boolean;
  proctor_pause_reason?: string | null;
  screen_guide_history?: ScreenGuideSuggestion[];
  is_recovery_sprint?: boolean;
  recovery_objective?: string | null;
  recovery_recommendation_id?: string | null;
  sprint_track?: SprintTrack;
  deliverables?: SprintDeliverableDoc[];
  coach_messages: CoachMessage[];
  outcome?: string;
  reflection?: string;
  created_at: string;
}

export type InterruptionReason =
  | 'unexpected_work'
  | 'lack_of_time'
  | 'difficulty_understanding'
  | 'distraction'
  | 'low_motivation'
  | 'technical_problem'
  | 'other';

export const INTERRUPTION_REASONS: Array<{ value: InterruptionReason; label: string; hint: string }> = [
  { value: 'unexpected_work', label: 'Unexpected work', hint: 'An urgent interruption pulled you away' },
  { value: 'lack_of_time', label: 'Lack of time', hint: 'Ran out of time in this block' },
  { value: 'difficulty_understanding', label: 'Difficulty understanding', hint: 'The step felt unclear or too complex' },
  { value: 'distraction', label: 'Distraction', hint: 'Lost focus or switched context' },
  { value: 'low_motivation', label: 'Low motivation', hint: 'Energy dropped or felt stuck starting' },
  { value: 'technical_problem', label: 'Technical problem', hint: 'Tool, environment, or network issue' },
  { value: 'other', label: 'Other', hint: 'Another personal or practical reason' },
];

export type RecoveryTriggerType =
  | 'interrupted_sprint'
  | 'abandoned_task'
  | 'deadline_overdue'
  | 'deadline_approaching'
  | 'exceeded_duration'
  | 'failed_action'
  | 'partially_completed'
  | 'repeatedly_postponed';

export type RecoveryRecommendationType =
  | 'resume_stopped'
  | 'smaller_action'
  | 'reschedule_remaining'
  | 'request_ai_help'
  | 'retry_failed_action'
  | 'review_previous_results'
  | 'split_sessions';

export type RecoveryStatus = 'none' | 'needs_attention' | 'recovering' | 'recovered' | 'dismissed';

export type RecoveryEventType =
  | 'interruption_recorded'
  | 'failed_execution_detected'
  | 'suggestion_generated'
  | 'suggestion_accepted'
  | 'suggestion_rejected'
  | 'suggestion_modified'
  | 'breakdown_applied'
  | 'sprint_resumed'
  | 'action_recovered'
  | 'postponed'
  | 'deadline_updated'
  | 'reminder_dismissed';

export interface TaskInterruption {
  id: string;
  sprint_id: string;
  task_id: string;
  reason?: InterruptionReason | null;
  note?: string;
  elapsed_sec: number;
  planned_sec: number;
  steps_completed: number;
  steps_total: number;
  steps_verified: number;
  next_step_text?: string;
  created_at: string;
}

export interface RecoveryRecommendation {
  id: string;
  task_id: string;
  type: RecoveryRecommendationType;
  title: string;
  description: string;
  smallest_next_action: string;
  rationale: string;
  estimated_minutes: number | null;
  target_step_id?: string | null;
  suggested_duration_min?: number | null;
  breakdown_steps?: string[];
  status: 'pending' | 'accepted' | 'rejected' | 'modified';
  user_note?: string;
  source: 'sarvam' | 'local';
  created_at: string;
  decided_at?: string | null;
}

export interface RecoveryHistoryEvent {
  id: string;
  task_id: string;
  event_type: RecoveryEventType;
  summary: string;
  reason?: InterruptionReason | null;
  detail?: string;
  dedupe_key?: string;
  related_action_id?: string | null;
  related_sprint_id?: string | null;
  timestamp: string;
}

export interface RecoverySignal {
  type: RecoveryTriggerType;
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  detected_at: string;
}

export interface RecoveryPreferences {
  enabled: boolean;
  deadline_warning_hours: number;
  abandoned_after_hours: number;
  dismiss_snooze_hours: number;
}

export interface RecoveryCandidate {
  task_id: string;
  task_text: string;
  current_stage: WorkflowStageKey;
  recovery_status: RecoveryStatus;
  completion_phase: ExecutionPhase;
  final_outcome_status: FinalOutcomeStatus;
  workflow_completed: boolean;
  signals: RecoverySignal[];
  due_at: string | null;
  planned_duration_minutes: number | null;
  focused_minutes: number;
  postpone_count: number;
  verified_actions_count: number;
  failed_actions_count: number;
  pending_actions_count: number;
  deliverables_count: number;
  interruption_count: number;
  latest_interruption: TaskInterruption | null;
  recovery_next_action: string | null;
  recommendations: RecoveryRecommendation[];
  history: RecoveryHistoryEvent[];
  reminders_muted: boolean;
  dismissed_until: string | null;
  updated_at: string;
}

export interface SprintHistoryRecord {
  sprint_id: string;
  task_id: string | null;
  task_name: string;
  detected_blocker: BlockerType;
  planned_duration_sec: number;
  actual_duration_sec: number;
  steps_completed: number;
  steps_verified: number;
  steps_self_checked: number;
  steps_total: number;
  verification_mode: VerificationMode;
  proctor_enabled?: boolean;
  integrity_score?: number;
  proctor_violations?: number;
  proctor_flagged?: boolean;
  screen_guide_checks?: number;
  outcome: string;
  reflection: string;
  source: 'ai' | 'manual';
  created_at: string;
}

export interface WorkflowTaskState {
  task_id: string;
  task_text: string;
  task_context: string;
  intake_source: 'text' | 'voice' | 'document' | 'example';
  source_reference: string;
  task_submitted: boolean;
  analysis_summary: TaskAnalysisResult | null;
  analysis_version: number;
  analysis_confirmed: boolean;
  analysis_confirmed_at: string | null;
  plan_id: string | null;
  plan_analysis_version: number;
  plan_exists: boolean;
  approvals_complete: boolean;
  execution_status: string;
  execution_completed: boolean;
  checklist_items: ChecklistItem[];
  contract_status: 'planned' | 'ready_for_approval' | 'executing' | 'requires_user_action' | 'verified_completed' | 'partially_completed' | 'failed';
  linked_sprint_id: string | null;
  workflow_completed: boolean;
  current_stage: WorkflowStageKey;
  stale_notice: string;
  similar_memories?: MemoryMatch[];
  prism_check?: PrismCheckResult | null;
  completion_phase?: ExecutionPhase;
  final_outcome_status?: FinalOutcomeStatus;
  finalized_at?: string | null;
  evidence_items?: EvidenceItem[];
  execution_history?: ExecutionHistoryEvent[];
  due_at?: string | null;
  planned_duration_minutes?: number | null;
  postpone_count?: number;
  recovery_status?: RecoveryStatus;
  recovery_dismissed_until?: string | null;
  recovery_reminders_muted?: boolean;
  interruptions?: TaskInterruption[];
  recovery_recommendations?: RecoveryRecommendation[];
  recovery_history?: RecoveryHistoryEvent[];
  recovery_next_action?: string | null;
  created_at: string;
  updated_at: string;
}

export interface StageInfo {
  stage: WorkflowStageKey;
  stepNum: number;
  label: string;
  page: PageKey;
  subtab: ActionCenterSubtab | null;
  status: 'completed' | 'current' | 'locked' | 'available';
  unlocked: boolean;
  lock_reason: string;
}

export interface ToolCatalogEntry {
  name: RegisteredToolName;
  display_name: string;
  description: string;
  deliverable_title: string;
  default_fields: Record<string, string | number | boolean>;
}

export interface InsightsSummary {
  total_tasks: number;
  completed_tasks: number;
  total_sprints: number;
  completed_sprints: number;
  partial_sprints: number;
  stuck_sprints: number;
  total_planned_minutes: number;
  total_actual_minutes: number;
  avg_step_completion_pct: number;
  total_steps_verified: number;
  total_steps_self_checked: number;
  proof_verification_rate: number;
  proctored_sprints: number;
  avg_integrity_score: number | null;
  total_proctor_warnings: number;
  total_screen_guide_checks: number;
  verified_deliverables: number;
  total_deliverables: number;
  blocker_breakdown: Array<{ blocker: string; count: number; color: string }>;
  source_breakdown: Array<{ source: string; count: number; completed: number }>;
  ai_report: {
    executive_summary: string;
    patterns_detected: string[];
    actionable_adjustments: string[];
    recommended_next_experiment: string;
    grounded_mode: 'sarvam' | 'local';
  };
}

export interface ApiStatusInfo {
  configured: boolean;
  mode: 'sarvam' | 'local_fallback';
  models: {
    reasoning: string;
    proof_vision: string;
    speech: string;
    tts: string;
    translation: string;
    document: string;
    embedding: string;
    decision: string;
  };
  api_calls_count: number;
  total_tokens: number;
}

export interface QuotaStatus {
  used: number;
  limit: number;
  remaining: number;
  reset_at: string;
  date_key: string;
  enforced: boolean;
  is_guest?: boolean;
}

export interface WorkspaceSnapshot {
  user: {
    email: string;
    provider: 'local_dev' | 'workspace';
    is_guest?: boolean;
  };
  active_task: WorkflowTaskState | null;
  active_plan: AgentPlan | null;
  active_sprint: ActiveSprint | null;
  stages: StageInfo[];
  tasks: WorkflowTaskState[];
  artifacts: ArtifactFile[];
  sprint_history: SprintHistoryRecord[];
  default_sprint_minutes: number;
  show_dev_diagnostics: boolean;
  api_status: ApiStatusInfo;
  quota?: QuotaStatus;
  recovery_preferences: RecoveryPreferences;
  recovery_candidates: RecoveryCandidate[];
  recovery_attention_count: number;
}

export const WORKSPACE_EXAMPLES: string[] = [
  "I have an interview tomorrow, but I haven't started preparing.",
  'Refine my resume into a coherent career narrative.',
  'Create a time-blocked schedule for my college project deadline.',
  'Build a README and action checklist for my portfolio app.',
];

export const TOOL_CATALOG: ToolCatalogEntry[] = [
  {
    name: 'build_interview_package',
    display_name: 'Your Interview Preparation Pack',
    description: 'Technical + HR Q&A, answer guidance, time-boxed prep schedule, and a 15-minute starter drill.',
    deliverable_title: 'Your Interview Preparation Pack',
    default_fields: {
      target_role: 'Software Developer',
      experience_level: 'Intermediate',
      hours_until_interview: 18,
      tech_focus: 'Core concepts, problem solving, APIs, SQL',
      question_count: 8,
    },
  },
  {
    name: 'create_schedule_plan',
    display_name: 'Actionable Time Schedule',
    description: 'Realistic time-blocked Markdown schedule plus a downloadable RFC-5545 .ics calendar file.',
    deliverable_title: 'Actionable Time Schedule',
    default_fields: {
      goal_title: 'Deadline Execution Schedule',
      tasks_to_schedule: 'Outline scope, Build core draft, Review and polish, Final submission check',
      daily_start_time: '09:00',
      block_minutes: 45,
      days: 2,
      export_ics: true,
    },
  },
  {
    name: 'create_document',
    display_name: 'Custom Deliverable Document',
    description: 'Structured notes, project plan, meeting summary, checklist, or action plan.',
    deliverable_title: 'Custom Deliverable Document',
    default_fields: {
      title: 'Execution Action Plan',
      doc_kind: 'Action Plan',
      objective: 'Move from stuck to a concrete, shippable first draft.',
      source_points: '',
    },
  },
  {
    name: 'create_action_guide',
    display_name: 'Action Guide',
    description: 'Resume refinement, career narratives, assignment outlines, reports, or essays.',
    deliverable_title: 'Action Guide',
    default_fields: {
      document_title: 'Resume & Narrative Guide',
      document_type: 'Resume / CV',
      task_goal: 'Tighten summary, project impact bullets, and role alignment.',
      key_points_or_requirements: '',
    },
  },
  {
    name: 'generate_interview_questions',
    display_name: 'Practice Interview Questions',
    description: 'Tailored interview questions and clear answer pointers for your target role.',
    deliverable_title: 'Practice Interview Questions',
    default_fields: {
      role_or_topic: 'Full-Stack Developer',
      experience_level: 'Intermediate',
      question_count: 8,
      focus_areas: 'Architecture, debugging, communication',
    },
  },
  {
    name: 'create_project_readme',
    display_name: 'Project Overview Guide',
    description: 'Clean README covering project goals, features, tech stack, setup, and usage.',
    deliverable_title: 'Project Overview Guide',
    default_fields: {
      project_name: 'Portfolio Project',
      description: 'A practical web application showcasing core engineering features.',
      tech_stack: 'TypeScript, React, Node.js',
      key_features: 'Core workflow, responsive UI, persistent history',
    },
  },
  {
    name: 'create_study_plan',
    display_name: 'Personalized Study Plan',
    description: 'Day-by-day study breakdown with active-recall checkpoints and starter sprint.',
    deliverable_title: 'Personalized Study Plan',
    default_fields: {
      subject_or_goal: 'Core Exam Review',
      topics: 'Foundations, Key Patterns, Practice Problems',
      timeframe_days: 7,
      daily_minutes: 45,
      current_level: 'Intermediate',
    },
  },
  {
    name: 'execute_checklist',
    display_name: 'Task Progress Checklist',
    description: 'Interactive step-by-step checklist report tracking user-confirmed vs verified progress.',
    deliverable_title: 'Task Progress Checklist',
    default_fields: {
      task_title: 'Execution Checklist',
      items: 'Confirm scope and deliverable, Complete first rough draft, Verify output against criteria',
    },
  },
];
