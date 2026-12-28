import { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Dumbbell,
  Hammer,
  Lightbulb,
  Loader2,
  Mic,
  MicOff,
  Receipt,
  RefreshCw,
  Send,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { ActiveSprint, SprintStep, StepQuizData, WorkspaceSnapshot } from '../shared/models.ts';
import { formatMmSs } from '../shared/presenters.ts';
import { api } from '../api.ts';
import { useVoiceDictation } from '../hooks/useVoiceDictation.ts';

interface AdaptiveSprintPanelProps {
  sprint: ActiveSprint;
  activeStep: SprintStep;
  activeStepIndex: number;
  remainingSec: number;
  elapsedSec: number;
  busy: boolean;
  sarvamConfigured?: boolean;
  onSnapshotUpdate: (next: WorkspaceSnapshot) => void;
  onSelectStep: (stepId: string) => void;
  onOpenProofUploader: () => void;
  onMediaInteractionStart?: () => void;
  onMediaInteractionEnd?: () => void;
  onFinishSprint: () => void;
  onPreviewReceipt: () => void;
}

const TRACK_META = {
  learning: {
    label: 'Learning & Interview Sprint',
    icon: BookOpen,
    stepLabels: ['Prepare', 'Study', 'Recall Quiz', 'Results'],
  },
  physical: {
    label: 'Active / Offline Sprint',
    icon: Dumbbell,
    stepLabels: ['Gear Up', 'Do It', 'Log Result', 'Results'],
  },
  build: {
    label: 'Build & Create Sprint',
    icon: Hammer,
    stepLabels: ['Outline', 'Build Draft', 'Check Work', 'Results'],
  },
} as const;

export function AdaptiveSprintPanel({
  sprint,
  activeStep,
  activeStepIndex,
  remainingSec,
  elapsedSec,
  busy,
  sarvamConfigured = false,
  onSnapshotUpdate,
  onSelectStep,
  onOpenProofUploader,
  onMediaInteractionStart,
  onMediaInteractionEnd,
  onFinishSprint,
  onPreviewReceipt,
}: AdaptiveSprintPanelProps) {
  const track = sprint.sprint_track || 'learning';
  const trackMeta = TRACK_META[track];
  const TrackIcon = trackMeta.icon;
  const kind = activeStep.step_kind || 'standard';

  const prepStep = sprint.steps.find((s) => s.step_kind === 'prepare');
  const focusStep = sprint.steps.find((s) => s.step_kind === 'focus');
  const quizStep = sprint.steps.find((s) => s.step_kind === 'quiz');

  const [resourceInput, setResourceInput] = useState(prepStep?.resource_note || '');
  const [focusNotesInput, setFocusNotesInput] = useState(focusStep?.focus_notes || '');
  const [readMode, setReadMode] = useState<'aloud' | 'silent'>('aloud');
  const [submitting, setSubmitting] = useState(false);
  const [panelError, setPanelError] = useState('');

  // Quiz state
  const [quizMode, setQuizMode] = useState<'questions' | 'teach_back'>(
    activeStep.quiz_data?.mode || 'questions'
  );
  const [quizLoading, setQuizLoading] = useState(false);
  const [answersMap, setAnswersMap] = useState<Record<string, string>>({});
  const [teachBackText, setTeachBackText] = useState(activeStep.quiz_data?.teach_back_text || '');

  // Dual-engine voice dictation (Sarvam STT when configured, live browser SpeechRecognition otherwise)
  const voice = useVoiceDictation({
    preferServerStt: sarvamConfigured,
    maxDurationMs: 45000,
    onError: (msg) => setPanelError(msg),
  });
  const recordingTarget = voice.recordingTarget;
  const transcribingTarget = voice.transcribingTarget;

  useEffect(() => {
    setResourceInput(prepStep?.resource_note || '');
  }, [prepStep?.resource_note, sprint.sprint_id]);

  useEffect(() => {
    setFocusNotesInput(focusStep?.focus_notes || '');
  }, [focusStep?.focus_notes, sprint.sprint_id]);

  useEffect(() => {
    setPanelError('');
    if (kind === 'quiz') {
      const existing = activeStep.quiz_data;
      if (existing?.answers) {
        const nextMap: Record<string, string> = {};
        for (const a of existing.answers) {
          nextMap[a.question_id] = a.user_answer;
        }
        setAnswersMap(nextMap);
      } else {
        setAnswersMap({});
      }
      setTeachBackText(existing?.teach_back_text || '');
      setQuizMode(existing?.mode || 'questions');
      if (!existing?.questions?.length && !quizLoading) {
        void handleGenerateQuiz(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sprint.sprint_id, activeStep.id, kind]);

  const toggleVoiceFor = async (targetKey: string, onTranscript: (txt: string) => void) => {
    setPanelError('');
    if (voice.recordingTarget === targetKey) {
      onMediaInteractionEnd?.();
    } else {
      onMediaInteractionStart?.();
    }
    await voice.toggle(targetKey, (txt) => {
      onTranscript(txt);
      onMediaInteractionEnd?.();
    });
  };

  const handleCompletePrepare = async () => {
    setSubmitting(true);
    setPanelError('');
    try {
      const next = await api.completeAdaptiveStep(activeStep.id, {
        resource_note: resourceInput.trim(),
      });
      onSnapshotUpdate(next);
      const nextStep = next.active_sprint?.steps[activeStepIndex + 1];
      if (nextStep) onSelectStep(nextStep.id);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Could not complete Step 1.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteFocus = async () => {
    setSubmitting(true);
    setPanelError('');
    try {
      const next = await api.completeAdaptiveStep(activeStep.id, {
        focus_notes: focusNotesInput.trim(),
      });
      onSnapshotUpdate(next);
      const nextStep = next.active_sprint?.steps[activeStepIndex + 1];
      if (nextStep) onSelectStep(nextStep.id);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Could not complete Step 2.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGenerateQuiz = async (forceRefresh: boolean) => {
    setQuizLoading(true);
    setPanelError('');
    try {
      const res = await api.generateRecallQuiz(activeStep.id, {
        resource_note: prepStep?.resource_note || resourceInput.trim(),
        focus_notes: focusStep?.focus_notes || focusNotesInput.trim(),
      });
      onSnapshotUpdate(res.snapshot);
      if (forceRefresh) {
        setAnswersMap({});
      }
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Could not generate questions.');
    } finally {
      setQuizLoading(false);
    }
  };

  const handleSubmitQuiz = async () => {
    setSubmitting(true);
    setPanelError('');
    try {
      const questions = activeStep.quiz_data?.questions || [];
      const payload =
        quizMode === 'teach_back'
          ? { mode: 'teach_back' as const, teach_back_text: teachBackText.trim() }
          : {
              mode: 'questions' as const,
              answers: questions.map((q) => ({
                question_id: q.id,
                user_answer: (answersMap[q.id] || '').trim(),
              })),
            };
      const res = await api.submitRecallQuiz(activeStep.id, payload);
      onSnapshotUpdate(res.snapshot);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Could not evaluate your answers.');
    } finally {
      setSubmitting(false);
    }
  };

  const quiz: StepQuizData | undefined = activeStep.quiz_data;
  const reviewQuiz: StepQuizData | undefined = quizStep?.quiz_data;
  const verifiedStepsCount = sprint.steps.filter((s) => s.verification_status === 'verified' || s.is_completed).length;

  return (
    <div className="ds-adaptive-wrap">
      {/* Track & 4-stage responsive stepper */}
      <div className="ds-adaptive-track-row">
        <span className="ds-adaptive-track-pill">
          <TrackIcon size={13} /> {trackMeta.label}
        </span>
        {activeStep.suggested_minutes && (
          <span className="ds-meta-line" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Clock size={12} /> ~{activeStep.suggested_minutes} min
          </span>
        )}
      </div>

      <div className="ds-adaptive-stepper" role="navigation" aria-label="Sprint flow stages">
        {sprint.steps.slice(0, 4).map((st, idx) => {
          const isCurrent = st.id === activeStep.id;
          const isDone = st.is_completed || st.verification_status === 'verified';
          const shortLabel = trackMeta.stepLabels[idx] || `Step ${idx + 1}`;
          return (
            <button
              key={st.id}
              type="button"
              className={`ds-adaptive-stage-chip ${isCurrent ? 'current' : ''} ${isDone ? 'done' : ''}`}
              onClick={() => onSelectStep(st.id)}
            >
              <span className="ds-adaptive-stage-num">
                {isDone ? <CheckCircle2 size={12} /> : idx + 1}
              </span>
              <span className="ds-adaptive-stage-label">{shortLabel}</span>
            </button>
          );
        })}
      </div>

      {panelError && (
        <div className="ds-alert ds-alert-error" style={{ fontSize: '0.82rem', marginBottom: 10 }}>
          {panelError}
        </div>
      )}

      {/* ---------------- STEP 1: PREPARE ---------------- */}
      {kind === 'prepare' && (
        <div className="ds-adaptive-stage-card">
          <div className="ds-adaptive-stage-heading">{activeStep.text}</div>
          {activeStep.why_it_matters && <p className="ds-lesson-why">{activeStep.why_it_matters}</p>}

          {activeStep.how_to_do_it && activeStep.how_to_do_it.length > 0 && (
            <ol className="ds-lesson-list">
              {activeStep.how_to_do_it.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
          )}

          <div style={{ marginTop: 12 }}>
            <label className="ds-label" htmlFor="ds-resource-input">
              {track === 'physical'
                ? 'Where are you doing this? (route, track, gym, or room)'
                : track === 'learning'
                  ? 'Which resource / topic are you using? (YouTube video, book, or notes)'
                  : 'Which file, section, or feature are you working on?'}
            </label>
            <input
              id="ds-resource-input"
              type="text"
              className="ds-input ds-touch-input"
              placeholder={
                track === 'physical'
                  ? 'e.g., Neighborhood park flat loop (400m)'
                  : track === 'learning'
                    ? 'e.g., YouTube: REST API interview questions — status codes & auth'
                    : 'e.g., README setup section & hero screenshot'
              }
              value={resourceInput}
              onChange={(e) => setResourceInput(e.target.value)}
            />
            <div className="ds-meta-line" style={{ marginTop: 5, fontSize: '0.74rem' }}>
              {track === 'learning'
                ? 'Saved automatically so Step 3 quizzes you on what you actually studied.'
                : 'Optional, keeps your sprint card grounded in real details.'}
            </div>
          </div>

          <div className="ds-adaptive-actions">
            <button
              type="button"
              className="ds-btn ds-btn-primary ds-adaptive-cta"
              disabled={busy || submitting}
              onClick={() => void handleCompletePrepare()}
            >
              {submitting ? <Loader2 size={15} className="ds-spin" /> : <CheckCircle2 size={15} />}
              {activeStep.is_completed ? 'Update & Go to Step 2' : 'Done — Ready for Step 2'}
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ---------------- STEP 2: ACTIVE FOCUS ---------------- */}
      {kind === 'focus' && (
        <div className="ds-adaptive-stage-card">
          <div className="ds-adaptive-stage-heading">{activeStep.text}</div>

          <div className="ds-adaptive-timer-strip">
            <div className="ds-row" style={{ gap: 8 }}>
              <Clock size={16} color="#FF733E" />
              <span className="ds-mono" style={{ fontSize: '1.1rem', fontWeight: 700, color: '#FF733E' }}>
                {formatMmSs(remainingSec)}
              </span>
              <span className="ds-meta-line">remaining in sprint</span>
            </div>
            {track === 'learning' && (
              <div className="ds-segmented ds-adaptive-read-seg">
                <button
                  type="button"
                  className={`ds-seg-btn ${readMode === 'aloud' ? 'active' : ''}`}
                  onClick={() => setReadMode('aloud')}
                >
                  Read aloud
                </button>
                <button
                  type="button"
                  className={`ds-seg-btn ${readMode === 'silent' ? 'active' : ''}`}
                  onClick={() => setReadMode('silent')}
                >
                  Silently
                </button>
              </div>
            )}
          </div>

          {prepStep?.resource_note && (
            <div className="ds-adaptive-resource-banner">
              <strong>Using:</strong> {prepStep.resource_note}
            </div>
          )}

          {activeStep.how_to_do_it && activeStep.how_to_do_it.length > 0 && (
            <ol className="ds-lesson-list" style={{ marginTop: 10 }}>
              {activeStep.how_to_do_it.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
          )}

          <div style={{ marginTop: 12 }}>
            <div className="ds-spacer-between" style={{ marginBottom: 4 }}>
              <label className="ds-label" htmlFor="ds-focus-notes" style={{ marginBottom: 0 }}>
                {track === 'physical'
                  ? 'Quick finish note (time, distance, or how it felt)'
                  : 'Quick takeaways in your own words (optional)'}
              </label>
              <button
                type="button"
                className={`ds-voice-chip ${recordingTarget === 'focus_notes' ? 'recording' : ''}`}
                disabled={transcribingTarget === 'focus_notes'}
                onClick={() =>
                  void toggleVoiceFor('focus_notes', (txt) =>
                    setFocusNotesInput((prev) => (prev ? `${prev} ${txt}` : txt))
                  )
                }
              >
                {transcribingTarget === 'focus_notes' ? (
                  <Loader2 size={12} className="ds-spin" />
                ) : recordingTarget === 'focus_notes' ? (
                  <MicOff size={12} />
                ) : (
                  <Mic size={12} />
                )}
                {recordingTarget === 'focus_notes' ? 'Stop' : 'Speak'}
              </button>
            </div>
            {recordingTarget === 'focus_notes' && (
              <div className="ds-rec-indicator" style={{ marginBottom: 6 }}>
                <span className="ds-rec-dot" />
                <span>
                  {voice.interimText
                    ? `Hearing: “${voice.interimText}”`
                    : 'Listening — click Stop when finished'}
                </span>
              </div>
            )}
            <textarea
              id="ds-focus-notes"
              className="ds-textarea ds-touch-input"
              rows={3}
              placeholder={
                track === 'physical'
                  ? 'e.g., Finished 400m in 1:48, felt strong on the last 100m.'
                  : 'Jot 2–3 short bullets you remember — helps tailor your Recall Quiz.'
              }
              value={focusNotesInput}
              onChange={(e) => setFocusNotesInput(e.target.value)}
            />
          </div>

          <div className="ds-adaptive-actions">
            <button
              type="button"
              className="ds-btn ds-btn-primary ds-adaptive-cta"
              disabled={busy || submitting}
              onClick={() => void handleCompleteFocus()}
            >
              {submitting ? <Loader2 size={15} className="ds-spin" /> : <CheckCircle2 size={15} />}
              {track === 'physical'
                ? 'Done — Log My Result'
                : track === 'learning'
                  ? "I've Finished Studying — Unlock Recall Quiz"
                  : 'Draft Ready — Check My Work'}
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ---------------- STEP 3: RECALL QUIZ / TEACH-BACK / CHECK ---------------- */}
      {kind === 'quiz' && (
        <div className="ds-adaptive-stage-card">
          <div className="ds-spacer-between" style={{ gap: 8, marginBottom: 6 }}>
            <div className="ds-adaptive-stage-heading" style={{ marginBottom: 0 }}>
              {activeStep.text}
            </div>
            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-btn-sm"
              disabled={quizLoading || submitting}
              onClick={() => void handleGenerateQuiz(true)}
            >
              {quizLoading ? <Loader2 size={12} className="ds-spin" /> : <RefreshCw size={12} />}
              New questions
            </button>
          </div>

          {quiz?.resource_note && (
            <div className="ds-adaptive-resource-banner">
              <strong>Testing recall on:</strong> {quiz.resource_note}
            </div>
          )}

          {/* Switch between 3-Question Quiz and Teach-Back */}
          <div className="ds-segmented ds-segmented-full ds-quiz-mode-seg" style={{ margin: '10px 0 12px 0' }}>
            <button
              type="button"
              className={`ds-seg-btn ${quizMode === 'questions' ? 'active' : ''}`}
              onClick={() => setQuizMode('questions')}
            >
              <Sparkles size={13} /> 3-Question Quiz
            </button>
            <button
              type="button"
              className={`ds-seg-btn ${quizMode === 'teach_back' ? 'active' : ''}`}
              onClick={() => setQuizMode('teach_back')}
            >
              <Mic size={13} /> 30-Sec Teach-Back
            </button>
          </div>

          {quizLoading ? (
            <div className="ds-adaptive-loading">
              <Loader2 size={18} className="ds-spin" color="#FF733E" />
              <span>Preparing personalized recall questions…</span>
            </div>
          ) : quizMode === 'questions' ? (
            <div className="ds-quiz-list">
              {(quiz?.questions || []).map((q, idx) => {
                const graded = quiz?.answers?.find((a) => a.question_id === q.id);
                const voiceKey = `quiz_${q.id}`;
                return (
                  <div
                    key={q.id}
                    className={`ds-quiz-card ${graded ? (graded.passed ? 'passed' : 'needs-work') : ''}`}
                  >
                    <div className="ds-spacer-between" style={{ marginBottom: 5 }}>
                      <span className="ds-quiz-num">Question {idx + 1}</span>
                      {graded && (
                        <span
                          className="ds-badge"
                          style={{
                            color: graded.passed ? '#2DD48A' : '#FCD34D',
                            background: graded.passed ? 'rgba(45, 212, 138, 0.14)' : 'rgba(245, 158, 11, 0.14)',
                            borderColor: 'transparent',
                          }}
                        >
                          {graded.score}% · {graded.passed ? 'Solid' : 'Needs detail'}
                        </span>
                      )}
                    </div>
                    <div className="ds-quiz-question">{q.question}</div>
                    {q.hint && (
                      <div className="ds-quiz-hint">
                        <Lightbulb size={12} style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>{q.hint}</span>
                      </div>
                    )}
                    <div className="ds-quiz-input-wrap">
                      <textarea
                        className="ds-textarea ds-touch-input"
                        rows={2}
                        placeholder="Type your answer in your own words — or tap Speak below..."
                        value={answersMap[q.id] || ''}
                        onChange={(e) => setAnswersMap((prev) => ({ ...prev, [q.id]: e.target.value }))}
                        disabled={submitting}
                      />
                      <button
                        type="button"
                        className={`ds-voice-chip ${recordingTarget === voiceKey ? 'recording' : ''}`}
                        disabled={transcribingTarget === voiceKey || submitting}
                        onClick={() =>
                          void toggleVoiceFor(voiceKey, (txt) =>
                            setAnswersMap((prev) => ({
                              ...prev,
                              [q.id]: prev[q.id] ? `${prev[q.id]} ${txt}` : txt,
                            }))
                          )
                        }
                      >
                        {transcribingTarget === voiceKey ? (
                          <Loader2 size={12} className="ds-spin" />
                        ) : recordingTarget === voiceKey ? (
                          <MicOff size={12} />
                        ) : (
                          <Mic size={12} />
                        )}
                        {recordingTarget === voiceKey ? 'Stop mic' : 'Speak answer'}
                      </button>
                      {recordingTarget === voiceKey && (
                        <div className="ds-rec-indicator" style={{ marginTop: 4 }}>
                          <span className="ds-rec-dot" />
                          <span>
                            {voice.interimText
                              ? `Hearing: “${voice.interimText}”`
                              : 'Listening — click Stop mic when finished'}
                          </span>
                        </div>
                      )}
                    </div>
                    {graded && (
                      <div className="ds-quiz-feedback">
                        <div>{graded.feedback}</div>
                        {graded.missing_points && graded.missing_points.length > 0 && (
                          <div className="ds-meta-line" style={{ marginTop: 3 }}>
                            Try mentioning: {graded.missing_points.join(', ')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="ds-quiz-card">
              <div className="ds-quiz-question">
                Explain what you learned (or completed) in 2–4 plain sentences, as if teaching a friend.
              </div>
              <div className="ds-quiz-input-wrap">
                <textarea
                  className="ds-textarea ds-touch-input"
                  rows={5}
                  placeholder="Type or tap Speak to explain the core idea, how it works, and one example..."
                  value={teachBackText}
                  onChange={(e) => setTeachBackText(e.target.value)}
                  disabled={submitting}
                />
                <button
                  type="button"
                  className={`ds-voice-chip ${recordingTarget === 'teach_back' ? 'recording' : ''}`}
                  disabled={transcribingTarget === 'teach_back' || submitting}
                  onClick={() =>
                    void toggleVoiceFor('teach_back', (txt) =>
                      setTeachBackText((prev) => (prev ? `${prev} ${txt}` : txt))
                    )
                  }
                >
                  {transcribingTarget === 'teach_back' ? (
                    <Loader2 size={12} className="ds-spin" />
                  ) : recordingTarget === 'teach_back' ? (
                    <MicOff size={12} />
                  ) : (
                    <Mic size={12} />
                  )}
                  {recordingTarget === 'teach_back' ? 'Stop recording' : 'Speak 30-sec Teach-Back'}
                </button>
                {recordingTarget === 'teach_back' && (
                  <div className="ds-rec-indicator" style={{ marginTop: 6 }}>
                    <span className="ds-rec-dot" />
                    <span>
                      {voice.interimText
                        ? `Hearing: “${voice.interimText}”`
                        : 'Listening — click Stop recording when finished'}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Overall evaluation result banner */}
          {quiz?.evaluated_at && (
            <div
              className={`ds-alert ${quiz.passed ? 'ds-alert-success' : 'ds-alert-warning'}`}
              style={{ marginTop: 12 }}
            >
              <div className="ds-spacer-between" style={{ marginBottom: 4 }}>
                <strong>{quiz.passed ? 'Recall Verified!' : 'Almost There — Polish & Retry'}</strong>
                <span className="ds-mono" style={{ fontWeight: 700 }}>
                  {quiz.overall_score ?? 0}%
                </span>
              </div>
              <div>{quiz.summary}</div>
            </div>
          )}

          <div className="ds-adaptive-actions">
            <button
              type="button"
              className="ds-btn ds-btn-primary ds-adaptive-cta"
              disabled={submitting || quizLoading}
              onClick={() => void handleSubmitQuiz()}
            >
              {submitting ? <Loader2 size={15} className="ds-spin" /> : <Send size={15} />}
              {quizMode === 'teach_back' ? 'Check My Teach-Back' : 'Check My Answers'}
            </button>

            {quiz?.passed && sprint.steps[activeStepIndex + 1] && (
              <button
                type="button"
                className="ds-btn ds-btn-success ds-adaptive-cta"
                onClick={() => onSelectStep(sprint.steps[activeStepIndex + 1].id)}
              >
                <Award size={15} /> View Results Card <ChevronRight size={15} />
              </button>
            )}

            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-btn-sm"
              onClick={onOpenProofUploader}
            >
              <Upload size={13} /> Prefer uploading a photo / file?
            </button>
          </div>
        </div>
      )}

      {/* ---------------- STEP 4: RESULTS SCORECARD ---------------- */}
      {kind === 'review' && (
        <div className="ds-adaptive-stage-card ds-results-card">
          <div className="ds-results-hero">
            <div className="ds-results-badge">
              <Award size={20} color="#0D1110" />
            </div>
            <div>
              <div className="ds-adaptive-stage-heading" style={{ marginBottom: 2 }}>
                Sprint Results Scorecard
              </div>
              <div className="ds-meta-line">{sprint.task_name}</div>
            </div>
          </div>

          <div className="ds-results-grid">
            <div className="ds-results-stat">
              <span className="ds-results-stat-label">
                {track === 'learning' ? 'Recall Score' : 'Check Score'}
              </span>
              <span className="ds-results-stat-value" style={{ color: '#2DD48A' }}>
                {reviewQuiz?.overall_score !== undefined ? `${reviewQuiz.overall_score}%` : '—'}
              </span>
            </div>
            <div className="ds-results-stat">
              <span className="ds-results-stat-label">Steps Verified</span>
              <span className="ds-results-stat-value">
                {verifiedStepsCount}/{sprint.steps.length}
              </span>
            </div>
            <div className="ds-results-stat">
              <span className="ds-results-stat-label">Time Focused</span>
              <span className="ds-results-stat-value">{formatMmSs(elapsedSec)}</span>
            </div>
            <div className="ds-results-stat">
              <span className="ds-results-stat-label">Sprint Track</span>
              <span className="ds-results-stat-value" style={{ fontSize: '0.96rem', textTransform: 'capitalize' }}>
                {track}
              </span>
            </div>
          </div>

          {prepStep?.resource_note && (
            <div className="ds-adaptive-resource-banner" style={{ marginTop: 12 }}>
              <strong>{track === 'physical' ? 'Location / Route:' : 'Resource Studied:'}</strong>{' '}
              {prepStep.resource_note}
            </div>
          )}

          {reviewQuiz?.strengths && reviewQuiz.strengths.length > 0 && (
            <div className="ds-results-section">
              <div className="ds-verdict-section-label">What You Nailed</div>
              <ul className="ds-results-list">
                {reviewQuiz.strengths.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}

          {reviewQuiz?.gap_notes && reviewQuiz.gap_notes.length > 0 && (
            <div className="ds-results-section">
              <div className="ds-verdict-section-label">Review Next</div>
              <ul className="ds-results-list warn">
                {reviewQuiz.gap_notes.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="ds-adaptive-actions">
            <button
              type="button"
              className="ds-btn ds-btn-primary ds-adaptive-cta"
              disabled={busy}
              onClick={onFinishSprint}
            >
              <CheckCircle2 size={15} /> Finish &amp; Save Sprint
            </button>
            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-adaptive-cta"
              onClick={onPreviewReceipt}
            >
              <Receipt size={15} /> Preview Receipt
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
