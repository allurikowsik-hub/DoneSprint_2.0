import type { InsightsSummary, QuotaStatus, WorkspaceSnapshot } from './shared/models.ts';

type TokenProvider = () => Promise<string | null>;
type QuotaListener = (quota: QuotaStatus) => void;

let tokenProvider: TokenProvider | null = null;
let quotaListener: QuotaListener | null = null;

export function setAuthTokenProvider(provider: TokenProvider | null): void {
  tokenProvider = provider;
}

export function setQuotaListener(listener: QuotaListener | null): void {
  quotaListener = listener;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  if (!tokenProvider) return {};
  const token = await tokenProvider();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function maybeNotifyQuota(data: unknown): void {
  if (!quotaListener || !data || typeof data !== 'object') return;
  const candidate = (data as { quota?: QuotaStatus }).quota;
  if (candidate && typeof candidate.used === 'number' && typeof candidate.limit === 'number') {
    quotaListener(candidate);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const authHeaders = await getAuthHeaders();
  const resp = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
      ...(init?.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  maybeNotifyQuota(data);
  if (!resp.ok) {
    throw new Error((data as { error?: string })?.error || 'Request failed. Please try again.');
  }
  return data as T;
}

export interface GuestSessionResponse {
  token: string;
  user: {
    uid: string;
    email: string;
    name: string;
    isGuest: true;
  };
  expiresAt: string;
  quota: QuotaStatus;
}

export const api = {
  createGuestSession: async (): Promise<GuestSessionResponse> => {
    const resp = await fetch('/api/guest/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error((data as { error?: string })?.error || 'Could not start guest session. Please try again.');
    }
    return data as GuestSessionResponse;
  },
  getWorkspace: () => request<WorkspaceSnapshot>('/api/workspace'),
  getQuota: () => request<QuotaStatus>('/api/quota'),
  resetWorkspace: () => request<WorkspaceSnapshot>('/api/workspace/reset', { method: 'POST' }),
  updateSettings: (payload: { default_sprint_minutes?: number; show_dev_diagnostics?: boolean; email?: string }) =>
    request<WorkspaceSnapshot>('/api/settings', { method: 'PATCH', body: JSON.stringify(payload) }),
  startNewTask: () => request<WorkspaceSnapshot>('/api/tasks/new', { method: 'POST' }),
  submitTask: (payload: {
    task_text: string;
    extra_context?: string;
    intake_source?: 'text' | 'voice' | 'document' | 'example';
    source_reference?: string;
    force_new?: boolean;
    due_at?: string | null;
    planned_duration_minutes?: number | null;
  }) => request<WorkspaceSnapshot>('/api/tasks/submit', { method: 'POST', body: JSON.stringify(payload) }),
  editAnalysis: (payload: {
    task_summary?: string;
    detected_blocker?: string;
    recommended_intervention?: string;
    first_action?: string;
    success_criteria?: string;
  }) => request<WorkspaceSnapshot>('/api/tasks/analysis', { method: 'PATCH', body: JSON.stringify(payload) }),
  confirmAnalysis: () => request<WorkspaceSnapshot>('/api/tasks/confirm-analysis', { method: 'POST' }),
  resumeTask: (taskId: string) => request<WorkspaceSnapshot>(`/api/tasks/${encodeURIComponent(taskId)}/resume`, { method: 'POST' }),
  completeTask: () => request<WorkspaceSnapshot>('/api/tasks/complete', { method: 'POST' }),
  generatePlan: () => request<WorkspaceSnapshot>('/api/plans/generate', { method: 'POST' }),
  updateStepArgs: (stepId: string, args: Record<string, unknown>) =>
    request<WorkspaceSnapshot>(`/api/plans/steps/${encodeURIComponent(stepId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ arguments: args }),
    }),
  approveSteps: (payload: { step_id?: string; decision: 'approve' | 'reject' | 'approve_all' | 'reject_all' }) =>
    request<WorkspaceSnapshot>('/api/plans/approve', { method: 'POST', body: JSON.stringify(payload) }),
  executePlan: () => request<WorkspaceSnapshot>('/api/plans/execute', { method: 'POST' }),
  updateChecklistItem: (itemId: string, payload: { status: 'pending' | 'in_progress' | 'completed' | 'blocked'; evidence?: string }) =>
    request<WorkspaceSnapshot>(`/api/tasks/checklist/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  createSprint: (payload: {
    task_id?: string;
    task_name?: string;
    duration_minutes?: number;
    source?: 'ai' | 'manual';
    verification_mode?: 'strict' | 'flexible';
    manual_steps?: string[];
    proctor_config?: import('./shared/models.ts').ProctorConfig;
    is_recovery_sprint?: boolean;
    recovery_objective?: string;
    recovery_recommendation_id?: string;
  }) => request<WorkspaceSnapshot>('/api/sprints/create', { method: 'POST', body: JSON.stringify(payload) }),
  interruptSprint: (payload: {
    reason?: import('./shared/models.ts').InterruptionReason | null;
    note?: string;
    end_session?: boolean;
  }) =>
    request<{
      snapshot: WorkspaceSnapshot;
      interruption: import('./shared/models.ts').TaskInterruption | null;
      recommendations: import('./shared/models.ts').RecoveryRecommendation[];
    }>('/api/sprints/interrupt', { method: 'POST', body: JSON.stringify(payload) }),
  sprintTimerAction: (action: 'start' | 'pause' | 'resume' | 'finish' | 'expire') =>
    request<WorkspaceSnapshot>('/api/sprints/timer', { method: 'POST', body: JSON.stringify({ action }) }),
  reportProctorEvent: (payload: {
    type:
      | 'fullscreen_entered'
      | 'fullscreen_exit'
      | 'tab_hidden'
      | 'tab_returned'
      | 'window_blur'
      | 'camera_enabled'
      | 'camera_lost'
      | 'violation_acknowledged';
    message?: string;
    duration_sec?: number;
  }) => request<WorkspaceSnapshot>('/api/sprints/proctor-event', { method: 'POST', body: JSON.stringify(payload) }),
  analyzeScreenGuide: (payload: {
    step_id?: string;
    image_base64: string;
    mime_type?: 'image/jpeg' | 'image/png' | 'image/webp';
    trigger?: 'auto_window_change' | 'manual_check' | 'snapshot_upload';
  }) =>
    request<{
      suggestion: import('./shared/models.ts').ScreenGuideSuggestion;
      snapshot: WorkspaceSnapshot;
    }>('/api/sprints/screen-guide', { method: 'POST', body: JSON.stringify(payload) }),
  toggleSprintStep: (stepId: string, is_completed: boolean) =>
    request<WorkspaceSnapshot>(`/api/sprints/steps/${encodeURIComponent(stepId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_completed }),
    }),
  verifySprintStep: (
    stepId: string,
    payload: {
      note_text: string;
      urls: string[];
      images: Array<{ name: string; mime_type: string; base64: string; size_bytes?: number }>;
      documents: Array<{ name: string; mime_type: string; base64: string; size_bytes?: number }>;
    }
  ) =>
    request<WorkspaceSnapshot>(`/api/sprints/steps/${encodeURIComponent(stepId)}/verify`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  completeAdaptiveStep: (stepId: string, payload: { resource_note?: string; focus_notes?: string }) =>
    request<WorkspaceSnapshot>(`/api/sprints/steps/${encodeURIComponent(stepId)}/complete-adaptive`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  generateRecallQuiz: (stepId: string, payload?: { resource_note?: string; focus_notes?: string }) =>
    request<{ quiz: import('./shared/models.ts').StepQuizData; snapshot: WorkspaceSnapshot }>(
      `/api/sprints/steps/${encodeURIComponent(stepId)}/quiz/generate`,
      { method: 'POST', body: JSON.stringify(payload || {}) }
    ),
  submitRecallQuiz: (
    stepId: string,
    payload: {
      mode: 'questions' | 'teach_back';
      answers?: Array<{ question_id: string; user_answer: string }>;
      teach_back_text?: string;
    }
  ) =>
    request<{ quiz: import('./shared/models.ts').StepQuizData; snapshot: WorkspaceSnapshot }>(
      `/api/sprints/steps/${encodeURIComponent(stepId)}/quiz/submit`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  sendCoachMessage: (message: string, active_step_id?: string) =>
    request<WorkspaceSnapshot>('/api/sprints/coach', {
      method: 'POST',
      body: JSON.stringify({ message, active_step_id }),
    }),
  finalizeSprint: (payload: { outcome: string; reflection: string; mark_task_completed?: boolean }) =>
    request<WorkspaceSnapshot>('/api/sprints/finalize', { method: 'POST', body: JSON.stringify(payload) }),
  getInsights: () => request<InsightsSummary>('/api/insights'),
  transcribeAudio: (payload: { audio_base64: string; filename: string; mime_type: string }) =>
    request<{ transcript: string; languageCode: string }>('/api/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  synthesizeSpeech: (payload: { text: string; target_language_code?: string }) =>
    request<{ audio_base64: string }>('/api/voice/tts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  translateText: (payload: { text: string; target_language_code: string }) =>
    request<{ translated_text: string }>('/api/translate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  parseIntakeDocument: (payload: { filename: string; mime_type: string; base64: string }) =>
    request<{
      filename: string;
      extracted_text: string;
      suggested_task: string;
      summary: string;
      deadline_hint: string;
      model_used: string;
    }>('/api/tasks/parse-document', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  runPrismCheck: () =>
    request<WorkspaceSnapshot>('/api/tasks/prism-check', {
      method: 'POST',
    }),
  createMicroStep: (stepId: string) =>
    request<{ snapshot: WorkspaceSnapshot; micro_step_id: string; starter_prompt: string }>(
      `/api/sprints/steps/${encodeURIComponent(stepId)}/micro-step`,
      { method: 'POST' }
    ),
  getCompletionReport: (taskId: string) =>
    request<import('./shared/models.ts').CompletionReport>(
      `/api/tasks/${encodeURIComponent(taskId)}/completion-report`
    ),
  verifyTaskEvidence: (taskId: string) =>
    request<{ snapshot: WorkspaceSnapshot; report: import('./shared/models.ts').CompletionReport }>(
      `/api/tasks/${encodeURIComponent(taskId)}/verify-evidence`,
      { method: 'POST' }
    ),
  retryPlanStep: (stepId: string, taskId?: string) =>
    request<{ snapshot: WorkspaceSnapshot; report: import('./shared/models.ts').CompletionReport }>(
      `/api/plans/steps/${encodeURIComponent(stepId)}/retry`,
      { method: 'POST', body: JSON.stringify(taskId ? { task_id: taskId } : {}) }
    ),
  updateRecoveryPreferences: (payload: Partial<import('./shared/models.ts').RecoveryPreferences>) =>
    request<WorkspaceSnapshot>('/api/recovery/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  updateTaskDeadline: (taskId: string, payload: { due_at?: string | null; planned_duration_minutes?: number | null }) =>
    request<WorkspaceSnapshot>(`/api/tasks/${encodeURIComponent(taskId)}/deadline`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  postponeTask: (
    taskId: string,
    payload: {
      new_due_at?: string | null;
      reason?: import('./shared/models.ts').InterruptionReason | null;
      note?: string;
    }
  ) =>
    request<WorkspaceSnapshot>(`/api/tasks/${encodeURIComponent(taskId)}/postpone`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  dismissRecovery: (taskId: string, mode: 'snooze' | 'mute' | 'unmute') =>
    request<WorkspaceSnapshot>(`/api/tasks/${encodeURIComponent(taskId)}/recovery/dismiss`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  analyzeRecovery: (
    taskId: string,
    payload?: { reason?: import('./shared/models.ts').InterruptionReason | null; note?: string }
  ) =>
    request<{
      snapshot: WorkspaceSnapshot;
      candidate: import('./shared/models.ts').RecoveryCandidate;
    }>(`/api/tasks/${encodeURIComponent(taskId)}/recovery/analyze`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  decideRecoveryRecommendation: (
    taskId: string,
    recId: string,
    payload: {
      decision: 'accept' | 'reject' | 'modify';
      user_note?: string;
      modified_next_action?: string;
      modified_duration_min?: number;
      new_due_at?: string | null;
    }
  ) =>
    request<WorkspaceSnapshot>(
      `/api/tasks/${encodeURIComponent(taskId)}/recovery/recommendations/${encodeURIComponent(recId)}/decide`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  runAdaptiveBreakdown: (
    taskId: string,
    payload?: {
      reason?: import('./shared/models.ts').InterruptionReason | null;
      note?: string;
      apply_steps?: string[];
    }
  ) =>
    request<{
      snapshot: WorkspaceSnapshot;
      breakdown: {
        summary: string;
        priority_next_action: string;
        steps: Array<{ title: string; estimated_minutes: number | null; why: string }>;
        preserved_verified_count: number;
        source: 'sarvam' | 'local';
      } | null;
    }>(`/api/tasks/${encodeURIComponent(taskId)}/recovery/breakdown`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  finalizeTaskReport: (taskId: string, requested_status?: 'verified_completed' | 'partially_completed' | 'failed') =>
    request<{ snapshot: WorkspaceSnapshot; report: import('./shared/models.ts').CompletionReport }>(
      `/api/tasks/${encodeURIComponent(taskId)}/finalize-report`,
      { method: 'POST', body: JSON.stringify({ requested_status }) }
    ),
  downloadCompletionReport: async (taskId: string) => {
    const authHeaders = await getAuthHeaders();
    const resp = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/completion-report/download`, {
      headers: authHeaders,
    });
    if (!resp.ok) throw new Error('Report download failed.');
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `completion-report-${taskId}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  downloadArtifact: async (artifactId: string, filename: string, format: 'md' | 'ics' = 'md') => {
    const authHeaders = await getAuthHeaders();
    const resp = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/download?format=${format}`, {
      headers: authHeaders,
    });
    if (!resp.ok) throw new Error('File download failed.');
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
