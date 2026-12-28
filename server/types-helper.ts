export type {
  ActiveSprint,
  AgentPlan,
  AgentPlanStep,
  ArtifactFile,
  BlockerType,
  ChecklistItem,
  CoachMessage,
  InsightsSummary,
  MemoryMatch,
  PageKey,
  PrismCheckResult,
  RecoveryCandidate,
  RecoveryPreferences,
  RegisteredToolName,
  SprintHistoryRecord,
  StageInfo,
  TaskAnalysisResult,
  UrlInspectionSummary,
  WorkflowStageKey,
  WorkflowTaskState,
  WorkspaceSnapshot,
} from '../src/shared/models.js';

export type {
  RecallQuizAnswerResult,
  RecallQuizQuestion,
  SprintDeliverableDoc,
  SprintStepKind,
  SprintTrack,
  StepQuizData,
} from '../src/shared/models.js';

export interface GuidedSprintStepPlan {
  text: string;
  why_it_matters: string;
  how_to_do_it: string[];
  example_hint: string;
  proof_to_submit: string;
  step_kind?: import('../src/shared/models.js').SprintStepKind;
  suggested_minutes?: number;
  source_filename?: string;
  source_section_title?: string;
  source_excerpt?: string;
}

export interface FocusSprintPlanLike {
  sprint_objective: string;
  sprint_track?: import('../src/shared/models.js').SprintTrack;
  steps: GuidedSprintStepPlan[];
  distraction_rule: string;
  success_criteria: string;
}
