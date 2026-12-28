import { useRef, useState, type ChangeEvent } from 'react';
import { Mic, Square, Paperclip, X, ArrowRight, PlusCircle, Upload } from 'lucide-react';
import { WORKSPACE_EXAMPLES, type WorkspaceSnapshot } from '../shared/models.ts';
import { friendlyFileType, friendlyStatus } from '../shared/presenters.ts';
import { api } from '../api.ts';
import { useVoiceDictation } from '../hooks/useVoiceDictation.ts';

interface TaskIntakeViewProps {
  snapshot: WorkspaceSnapshot;
  busy: boolean;
  onSubmitTask: (payload: {
    task_text: string;
    extra_context: string;
    intake_source: 'text' | 'voice' | 'document' | 'example';
    source_reference: string;
    force_new?: boolean;
    due_at?: string | null;
    planned_duration_minutes?: number | null;
  }) => Promise<void>;
  onStartNewTask: () => Promise<void>;
  onContinueToAnalysis: () => void;
}

export function TaskIntakeView({
  snapshot,
  busy,
  onSubmitTask,
  onStartNewTask,
  onContinueToAnalysis,
}: TaskIntakeViewProps) {
  const { active_task } = snapshot;
  const [taskText, setTaskText] = useState(active_task?.task_text || '');
  const [intakeSource, setIntakeSource] = useState<'text' | 'voice' | 'document' | 'example'>(
    active_task?.intake_source || 'text'
  );
  const [attachedFile, setAttachedFile] = useState<{
    name: string;
    sizeKb: number;
    textPreview: string;
    summary?: string;
    suggestedTask?: string;
    deadlineHint?: string;
    modelUsed?: string;
  } | null>(null);
  const [parsingDoc, setParsingDoc] = useState(false);
  const [docConfirmed, setDocConfirmed] = useState(false);
  const [fileTranscribing, setFileTranscribing] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('');
  const [micBlocked, setMicBlocked] = useState(false);
  const [error, setError] = useState('');
  const [dueAtInput, setDueAtInput] = useState('');
  const [plannedMinsInput, setPlannedMinsInput] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);

  const voice = useVoiceDictation({
    preferServerStt: snapshot.api_status.configured,
    maxDurationMs: 30000,
    onStatus: (msg) => setVoiceStatus(msg),
    onError: (msg, blocked) => {
      setError(msg);
      setMicBlocked(blocked);
    },
    onSuccess: () => {
      setMicBlocked(false);
      setIntakeSource('voice');
    },
  });

  const recording = voice.recordingTarget === 'task_intake';
  const transcribing = fileTranscribing || voice.transcribingTarget === 'task_intake';

  const readBlobAsBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read audio data.'));
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        resolve(dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl);
      };
      reader.readAsDataURL(blob);
    });

  const transcribeAudioBlob = async (blob: Blob, filename: string, mimeType: string) => {
    if (!snapshot.api_status.configured) {
      setError(
        'Transcribing uploaded audio files requires SARVAM_API_KEY on the server. Use the live Speak button instead to dictate directly in your browser.'
      );
      return;
    }
    setFileTranscribing(true);
    setVoiceStatus('Transcribing your uploaded audio clip…');
    try {
      const base64 = await readBlobAsBase64(blob);
      const res = await api.transcribeAudio({
        audio_base64: base64,
        filename,
        mime_type: mimeType.split(';')[0].trim() || 'audio/webm',
      });
      if (res.transcript) {
        setTaskText((prev) => (prev.trim() ? `${prev.trim()} ${res.transcript}` : res.transcript));
        setIntakeSource('voice');
        setMicBlocked(false);
        setVoiceStatus('Voice note transcribed — review or edit below before submitting.');
      } else {
        setVoiceStatus('');
        setError("We couldn't catch any words in that recording. Try speaking closer to the mic or typing below.");
      }
    } catch (err) {
      setVoiceStatus('');
      setError(err instanceof Error ? err.message : 'Voice transcription failed.');
    } finally {
      setFileTranscribing(false);
    }
  };

  const handleToggleMic = async () => {
    setError('');
    await voice.toggle('task_intake', (transcript) => {
      setTaskText((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
      setIntakeSource('voice');
    });
  };

  const handleAudioFileChange = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setError('');
    if (file.size > 8 * 1024 * 1024) {
      setError('Audio file exceeds the 8 MB limit. Please upload a shorter clip.');
      return;
    }
    await transcribeAudioBlob(file, file.name, file.type || 'audio/webm');
  };

  const handleFileChange = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    setError('');
    const sizeKb = Math.max(1, Math.round(file.size / 1024));
    if (file.size > 8 * 1024 * 1024) {
      setError('Document exceeds the 8 MB limit. Please upload a smaller PDF or image.');
      return;
    }

    setParsingDoc(true);
    setDocConfirmed(false);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read selected file.'));
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      const parsed = await api.parseIntakeDocument({
        filename: file.name,
        mime_type: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'text/plain'),
        base64,
      });
      setAttachedFile({
        name: parsed.filename,
        sizeKb,
        textPreview: parsed.extracted_text.slice(0, 3000),
        summary: parsed.summary,
        suggestedTask: parsed.suggested_task,
        deadlineHint: parsed.deadline_hint,
        modelUsed: parsed.model_used,
      });
      if (!taskText.trim() && parsed.suggested_task) {
        setTaskText(parsed.suggested_task);
      }
      setIntakeSource('document');
    } catch (err) {
      setAttachedFile(null);
      setError(err instanceof Error ? err.message : 'Document extraction failed.');
    } finally {
      setParsingDoc(false);
    }
  };

  const handleSubmit = async () => {
    setError('');
    const cleaned = taskText.trim();
    if (attachedFile && !docConfirmed) {
      setError('Please review and confirm your attached document details before continuing.');
      return;
    }
    if (cleaned.length < 5) {
      setError('Please describe your task first (at least a few words).');
      return;
    }
    await onSubmitTask({
      task_text: cleaned,
      extra_context: attachedFile?.textPreview || '',
      intake_source: intakeSource,
      source_reference: attachedFile?.name || '',
      due_at: dueAtInput ? new Date(dueAtInput).toISOString() : null,
      planned_duration_minutes: plannedMinsInput ? Math.max(5, Math.min(1440, Number(plannedMinsInput))) : null,
    });
  };

  const badge = friendlyStatus(active_task?.contract_status || 'NOT_STARTED');

  return (
    <div>
      <div className="ds-hero">
        <span className="ds-hero-kicker">DoneSprint 2.0 · Execution Workspace</span>
        <h1 className="ds-hero-title">Stop planning. Start finishing.</h1>
        <p className="ds-hero-sub">
          Tell DoneSprint the task you have been putting off. It diagnoses the blocker, drafts and verifies the
          starter deliverables with your approval, and launches a focused 15-minute sprint.
        </p>
      </div>

      {error && (
        <div className="ds-alert ds-alert-error">
          <div className="ds-spacer-between" style={{ gap: 10 }}>
            <span>{error}</span>
            {micBlocked && snapshot.api_status.configured && (
              <button
                type="button"
                className="ds-btn ds-btn-secondary ds-btn-sm"
                disabled={busy || transcribing}
                onClick={() => audioInputRef.current?.click()}
              >
                <Upload size={13} /> Upload Audio Clip
              </button>
            )}
          </div>
        </div>
      )}
      {active_task?.stale_notice && <div className="ds-alert ds-alert-warning">{active_task.stale_notice}</div>}

      <div className={`ds-composer-shell${recording ? ' recording' : ''}`}>
        <textarea
          className="ds-composer-textarea"
          placeholder="Tell DoneSprint what you've been postponing, or record voice / attach a file below..."
          value={taskText}
          onChange={(e) => {
            setTaskText(e.target.value);
            if (intakeSource === 'example') setIntakeSource('text');
          }}
        />

        {recording && (
          <div className="ds-rec-indicator">
            <span className="ds-rec-dot" />
            <span>
              {voice.interimText
                ? `Hearing: “${voice.interimText}”`
                : voice.activeEngine === 'browser'
                  ? 'Listening live — speak now, click Stop when finished'
                  : 'Recording — click Stop to transcribe'}
            </span>
          </div>
        )}
        {!recording && voiceStatus && (
          <div className="ds-muted" style={{ marginBottom: 8, fontSize: '0.8rem' }}>
            {voiceStatus}
          </div>
        )}

        {parsingDoc && (
          <div className="ds-muted" style={{ marginBottom: 8, fontSize: '0.82rem', color: '#FF733E' }}>
            Extracting text and key requirements with Sarvam Vision Document AI…
          </div>
        )}

        {attachedFile && (
          <div style={{ marginBottom: 10 }}>
            <div className="ds-attach-chip">
              <span style={{ minWidth: 0 }}>
                <Paperclip size={13} style={{ verticalAlign: -2, marginRight: 6 }} />
                <strong>{attachedFile.name}</strong>
                <span className="ds-attach-meta">
                  {friendlyFileType(attachedFile.name)} · {attachedFile.sizeKb} KB
                  {attachedFile.modelUsed ? ` · ${attachedFile.modelUsed}` : ''}
                </span>
              </span>
              <button
                type="button"
                className="ds-btn ds-btn-secondary ds-btn-sm"
                onClick={() => {
                  setAttachedFile(null);
                  setDocConfirmed(false);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
              >
                <X size={12} /> Remove
              </button>
            </div>
            {(attachedFile.summary || attachedFile.deadlineHint) && (
              <div className="ds-doc-brief">
                {attachedFile.summary && (
                  <div style={{ fontSize: '0.81rem', color: '#A8BBB2', lineHeight: 1.45 }}>
                    {attachedFile.summary}
                  </div>
                )}
                <div className="ds-spacer-between" style={{ marginTop: 6 }}>
                  <span className="ds-meta-line">
                    {attachedFile.deadlineHint ? `Deadline detected: ${attachedFile.deadlineHint}` : 'Extracted from document'}
                  </span>
                  {attachedFile.suggestedTask && taskText.trim() !== attachedFile.suggestedTask && (
                    <button
                      type="button"
                      className="ds-btn ds-btn-secondary ds-btn-sm"
                      onClick={() => setTaskText(attachedFile.suggestedTask!)}
                    >
                      Use suggested task
                    </button>
                  )}
                </div>
              </div>
            )}
            <label className="ds-row" style={{ fontSize: '0.82rem', color: '#A8BBB2', cursor: 'pointer', marginTop: 6 }}>
              <input
                type="checkbox"
                checked={docConfirmed}
                onChange={(e) => setDocConfirmed(e.target.checked)}
              />
              I have reviewed and confirm these extracted document details
            </label>
          </div>
        )}

        <div className="ds-composer-toolbar">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.webp,.md,.txt,.csv,.json"
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
          <input
            ref={audioInputRef}
            type="file"
            accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm"
            style={{ display: 'none' }}
            onChange={handleAudioFileChange}
          />
          <button
            type="button"
            className="ds-btn ds-btn-secondary ds-btn-sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy || parsingDoc || transcribing}
          >
            <Paperclip size={14} /> {parsingDoc ? 'Reading…' : 'Attach file'}
          </button>

          <button
            type="button"
            className={`ds-btn ds-btn-sm ${recording ? 'ds-btn-danger' : 'ds-btn-secondary'}`}
            onClick={handleToggleMic}
            disabled={busy || transcribing}
          >
            {recording ? <Square size={13} /> : <Mic size={14} />}
            {recording ? 'Stop' : transcribing ? 'Transcribing…' : 'Speak'}
          </button>

          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {active_task && (
              <button
                className="ds-btn ds-btn-secondary ds-btn-sm"
                onClick={async () => {
                  setTaskText('');
                  setAttachedFile(null);
                  await onStartNewTask();
                }}
                disabled={busy}
              >
                <PlusCircle size={14} /> New Task
              </button>
            )}
            <button
              className="ds-btn ds-btn-primary"
              onClick={handleSubmit}
              disabled={busy}
            >
              {busy ? 'Analyzing…' : 'Submit Task & Continue to Analysis'}
              <ArrowRight size={15} />
            </button>
          </div>
        </div>
        <div className="ds-composer-hint">
          Attach a PDF/image/text note or click Speak — works in English and Indian languages.
        </div>
        <div
          className="ds-row"
          style={{
            marginTop: 8,
            paddingTop: 8,
            borderTop: '1px solid rgba(237, 243, 240, 0.12)',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <label className="ds-muted" style={{ fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Optional target deadline
            <input
              type="datetime-local"
              className="ds-input"
              style={{ width: 'auto', padding: '4px 8px', fontSize: '0.75rem' }}
              value={dueAtInput}
              onChange={(e) => setDueAtInput(e.target.value)}
            />
          </label>
          <label className="ds-muted" style={{ fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Planned duration (min)
            <input
              type="number"
              className="ds-input"
              style={{ width: 82, padding: '4px 8px', fontSize: '0.75rem' }}
              min={5}
              max={1440}
              placeholder="e.g. 45"
              value={plannedMinsInput}
              onChange={(e) => setPlannedMinsInput(e.target.value)}
            />
          </label>
        </div>
      </div>

      <div className="ds-examples-row">
        {WORKSPACE_EXAMPLES.map((ex, i) => (
          <button
            key={i}
            className="ds-example-chip"
            onClick={() => {
              setTaskText(ex);
              setIntakeSource('example');
              setError('');
            }}
          >
            {ex}
          </button>
        ))}
      </div>

      <div className="ds-card">
        <div className="ds-spacer-between" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="ds-card-title" style={{ marginBottom: 2 }}>
              5-Question Execution Snapshot
            </h3>
            <div className="ds-muted">Live status of your current task contract</div>
          </div>
          <span className="ds-badge" style={{ color: badge.color, background: badge.bg, borderColor: `${badge.color}55` }}>
            {badge.label}
          </span>
        </div>

        <div className="ds-grid-2">
          <div>
            <div className="ds-label">1. What am I trying to finish?</div>
            <div className="ds-card-body">
              {active_task?.task_submitted ? active_task.task_text : 'Submit a task above to start.'}
            </div>
          </div>
          <div>
            <div className="ds-label">2. Why am I stuck?</div>
            <div className="ds-card-body">
              {active_task?.analysis_summary
                ? `${active_task.analysis_summary.detected_blocker} — ${active_task.analysis_summary.blocker_explanation}`
                : 'Diagnosed in Stage 2: Task Analysis.'}
            </div>
          </div>
          <div>
            <div className="ds-label">3. What is DoneSprint doing?</div>
            <div className="ds-card-body">
              {active_task?.plan_exists
                ? 'Execution plan generated with approval-gated deliverables and structural checks.'
                : 'Prepares tailored starter deliverables after you confirm your analysis.'}
            </div>
          </div>
          <div>
            <div className="ds-label">4. What needs my approval / completion?</div>
            <div className="ds-card-body">
              {active_task?.execution_completed
                ? active_task.checklist_items.some((i) => i.actor_type === 'user' && i.status !== 'completed')
                  ? 'Finish your user practice checklist and launch a Focus Sprint.'
                  : 'All checklist items confirmed — ready to archive.'
                : active_task?.plan_exists
                  ? 'Review step inputs in Stage 4: Approval before running.'
                  : 'Confirm Task Analysis in Stage 2.'}
            </div>
          </div>
        </div>

        {active_task?.analysis_summary && (
          <div style={{ marginTop: 10 }}>
            <button className="ds-btn ds-btn-secondary ds-btn-sm" onClick={onContinueToAnalysis}>
              Open Stage 2: Task Analysis →
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
