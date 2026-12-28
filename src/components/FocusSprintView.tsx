import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Play,
  Pause,
  RotateCcw,
  Flag,
  Send,
  Sparkles,
  CheckCircle2,
  ShieldCheck,
  AlertTriangle,
  XCircle,
  Image as ImageIcon,
  FileText,
  Link2,
  X,
  ChevronDown,
  ChevronUp,
  Loader2,
  MessageSquare,
  ArrowRight,
  Lock,
  Minimize2,
  Receipt,
  Globe,
  GitBranch,
  BookOpen,
  Lightbulb,
  Camera,
  CameraOff,
  Maximize2,
  Eye,
  ScrollText,
  ShieldAlert,
  LifeBuoy,
  Mic,
  MicOff,
} from 'lucide-react';
import {
  INTERRUPTION_REASONS,
  SPRINT_OUTCOMES,
  type InterruptionReason,
  type ProctorConfig,
  type ProofAttempt,
  type RecoveryRecommendation,
  type ScreenGuideSuggestion,
  type SprintStep,
  type VerificationMode,
  type WorkspaceSnapshot,
} from '../shared/models.ts';
import { assessProctorEligibility, formatMmSs } from '../shared/presenters.ts';
import { estimateRealisticSprintMinutes } from '../shared/sprintDuration.ts';
import { useVoiceDictation } from '../hooks/useVoiceDictation.ts';
import { SpeechTranslateBar } from './SpeechTranslateBar.tsx';
import { SprintReceiptModal, type SprintReceiptData } from './SprintReceiptModal.tsx';
import { ScreenCompanionPanel } from './ScreenCompanionPanel.tsx';
import { AdaptiveSprintPanel } from './AdaptiveSprintPanel.tsx';
import { StudyPackMarkdown } from './StudyPackMarkdown.tsx';

interface PendingImage {
  id: string;
  name: string;
  mime_type: 'image/png' | 'image/jpeg' | 'image/webp';
  base64: string;
  preview_url: string;
  size_bytes: number;
}

interface PendingDoc {
  id: string;
  name: string;
  mime_type: string;
  base64: string;
  size_bytes: number;
}

interface FocusSprintViewProps {
  snapshot: WorkspaceSnapshot;
  busy: boolean;
  onCreateSprint: (payload: {
    task_name: string;
    duration_minutes: number;
    source: 'ai' | 'manual';
    verification_mode: VerificationMode;
    manual_steps?: string[];
    proctor_config?: ProctorConfig;
  }) => Promise<void>;
  onTimerAction: (action: 'start' | 'pause' | 'resume' | 'finish' | 'expire') => Promise<void>;
  onToggleStep: (stepId: string, done: boolean) => Promise<void>;
  onVerifyStep: (
    stepId: string,
    payload: {
      note_text: string;
      urls: string[];
      images: Array<{ name: string; mime_type: string; base64: string; size_bytes?: number }>;
      documents: Array<{ name: string; mime_type: string; base64: string; size_bytes?: number }>;
    }
  ) => Promise<void>;
  onCreateMicroStep: (stepId: string) => Promise<string>;
  onSendCoach: (msg: string, activeStepId?: string) => Promise<void>;
  onProctorEvent: (payload: {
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
  }) => Promise<void>;
  onAnalyzeScreenGuide: (payload: {
    step_id?: string;
    image_base64: string;
    mime_type: 'image/jpeg' | 'image/png' | 'image/webp';
    trigger: 'auto_window_change' | 'manual_check' | 'snapshot_upload';
  }) => Promise<ScreenGuideSuggestion | null>;
  onFinalizeSprint: (payload: { outcome: string; reflection: string; mark_task_completed: boolean }) => Promise<void>;
  onInterruptSprint: (payload: {
    reason?: InterruptionReason | null;
    note?: string;
    end_session?: boolean;
  }) => Promise<RecoveryRecommendation[]>;
  onOpenRecoveryCenter: () => void;
  onSnapshotUpdate: (next: WorkspaceSnapshot) => void;
}

const COACH_CHIPS = [
  'Explain this step more simply',
  "Give me a hint, don't solve it",
  "I'm stuck on this step",
  'What proof unlocks the next step?',
];

const MAX_IMAGES = 4;
const MAX_DOCS = 2;
const MAX_URLS = 6;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const ALLOWED_DOC_EXT = /\.(pdf|txt|md|markdown|csv|json|ts|tsx|js|jsx|py|sql|html|css)$/i;

function formatKb(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<{ dataUrl: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read "${file.name}".`));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      resolve({
        dataUrl,
        base64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
      });
    };
    reader.readAsDataURL(file);
  });
}

function renderStepStatus(step: SprintStep, mode: VerificationMode) {
  if (step.verification_status === 'verified') {
    return (
      <span className="ds-status-label ds-status-verified">
        <CheckCircle2 size={12} /> Verified
      </span>
    );
  }
  if (step.verification_status === 'partial') {
    return (
      <span className="ds-status-label ds-status-partial">
        <AlertTriangle size={12} /> Partial
      </span>
    );
  }
  if (step.verification_status === 'self_checked') {
    return (
      <span className="ds-status-label ds-status-self">
        <CheckCircle2 size={12} /> Self-checked
      </span>
    );
  }
  const latest = step.proof_attempts?.[0];
  if (latest && latest.verdict === 'not_verified') {
    return (
      <span className="ds-status-label ds-status-fail">
        <XCircle size={12} /> Not verified
      </span>
    );
  }
  return (
    <span className="ds-status-label" style={{ color: '#8FA69B', fontWeight: 500 }}>
      {mode === 'strict' ? 'Needs proof' : 'Open'}
    </span>
  );
}

function renderVerdictBadge(verdict: ProofAttempt['verdict']) {
  if (verdict === 'verified') {
    return (
      <span className="ds-status-label ds-status-verified">
        <CheckCircle2 size={14} /> Verified
      </span>
    );
  }
  if (verdict === 'partial') {
    return (
      <span className="ds-status-label ds-status-partial">
        <AlertTriangle size={14} /> Partial Progress
      </span>
    );
  }
  return (
    <span className="ds-status-label ds-status-fail">
      <XCircle size={14} /> Not Verified
    </span>
  );
}

export function FocusSprintView({
  snapshot,
  busy,
  onCreateSprint,
  onTimerAction,
  onToggleStep,
  onVerifyStep,
  onCreateMicroStep,
  onSendCoach,
  onProctorEvent,
  onAnalyzeScreenGuide,
  onFinalizeSprint,
  onInterruptSprint,
  onOpenRecoveryCenter,
  onSnapshotUpdate,
}: FocusSprintViewProps) {
  const { active_task: task, active_sprint: rawSprint, default_sprint_minutes, api_status } = snapshot;
  const sprint = rawSprint && task && rawSprint.task_id === task.task_id ? rawSprint : null;

  // Setup state
  const durationEstimate = estimateRealisticSprintMinutes(
    task?.task_text || '',
    task?.analysis_summary,
    { userPlannedMinutes: task?.planned_duration_minutes }
  );
  const [duration, setDuration] = useState(durationEstimate.minutes || default_sprint_minutes || 25);
  const [source, setSource] = useState<'ai' | 'manual'>('ai');
  const [verificationMode, setVerificationMode] = useState<VerificationMode>('strict');
  const [manualText, setManualText] = useState('');
  const proctorEligibility = assessProctorEligibility(task?.task_text || '', task?.analysis_summary);
  // Strict Focus Lockdown enabled by default across all task types (physical, interview, study, build)
  const [proctorEnabled, setProctorEnabled] = useState(true);
  const [requireFullscreen, setRequireFullscreen] = useState(true);
  const [monitorTabFocus, setMonitorTabFocus] = useState(true);
  const [enableCamera, setEnableCamera] = useState(false);
  const [maxWarnings, setMaxWarnings] = useState(3);
  const [honorCodeAccepted, setHonorCodeAccepted] = useState(false);
  const [setupCamError, setSetupCamError] = useState('');
  const [setupCamLive, setSetupCamLive] = useState(false);

  // Sync realistic duration & default strict lockdown whenever the active task changes
  useEffect(() => {
    setDuration(durationEstimate.minutes);
    setProctorEnabled(true);
    setVerificationMode('strict');
    setHonorCodeAccepted(false);
  }, [task?.task_id, durationEstimate.minutes]);

  // Active sprint state
  const [remainingSec, setRemainingSec] = useState(sprint?.planned_duration_sec ?? duration * 60);
  const [selectedStepId, setSelectedStepId] = useState<string>('');
  const [rightTab, setRightTab] = useState<'verify' | 'pack' | 'coach'>('verify');
  const [selectedPackIdx, setSelectedPackIdx] = useState(0);
  const [coachInput, setCoachInput] = useState('');
  const [outcome, setOutcome] = useState<string>(SPRINT_OUTCOMES[0]);
  const [reflection, setReflection] = useState('');
  const [markDone, setMarkDone] = useState(true);

  // Proctoring runtime state
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenEverEntered, setFullscreenEverEntered] = useState(false);
  const [fullscreenSupported, setFullscreenSupported] = useState(true);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [showLogDrawer, setShowLogDrawer] = useState(false);
  const [proctorToast, setProctorToast] = useState('');
  const [camStatus, setCamStatus] = useState<'off' | 'active' | 'denied' | 'obstructed'>('off');
  const [camError, setCamError] = useState('');
  const [camMinimized, setCamMinimized] = useState(
    () => (typeof window !== 'undefined' ? window.innerWidth <= 768 : false)
  );
  const [proofGraceLabel, setProofGraceLabel] = useState<string>('');

  // Proof composer state
  const [noteText, setNoteText] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [urls, setUrls] = useState<string[]>([]);
  const [images, setImages] = useState<PendingImage[]>([]);
  const [docs, setDocs] = useState<PendingDoc[]>([]);
  const [dragging, setDragging] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [shrinking, setShrinking] = useState(false);
  const [proofError, setProofError] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [showClassicUploader, setShowClassicUploader] = useState(false);

  // Interruption & Recovery state
  const [showInterruptModal, setShowInterruptModal] = useState(false);
  const [interruptReason, setInterruptReason] = useState<InterruptionReason | null>(null);
  const [interruptNote, setInterruptNote] = useState('');
  const [interruptBusy, setInterruptBusy] = useState(false);
  const [interruptRecs, setInterruptRecs] = useState<RecoveryRecommendation[] | null>(null);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const proofPickerActiveRef = useRef(false);
  const proofPickerUntilRef = useRef<number>(0);
  const proofPickerKindRef = useRef<'camera' | 'gallery' | 'file' | 'voice' | null>(null);
  const proofPickerTimerRef = useRef<number | null>(null);
  const proofRecordingActiveRef = useRef(false);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const lastVisibilityEventRef = useRef<number>(0);
  const camStreamRef = useRef<MediaStream | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const setupVideoRef = useRef<HTMLVideoElement | null>(null);
  const darkChecksRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);
  const onProctorEventRef = useRef(onProctorEvent);
  onProctorEventRef.current = onProctorEvent;

  // Dual-engine voice note evidence recorder inside the Focus Sprint proof composer
  const proofVoice = useVoiceDictation({
    preferServerStt: api_status.configured,
    maxDurationMs: 45000,
    onError: (msg) => setProofError(msg),
  });
  proofRecordingActiveRef.current = Boolean(proofVoice.recordingTarget || proofVoice.transcribingTarget);

  const isInProofGrace = () => {
    if (proofRecordingActiveRef.current) return true;
    return proofPickerActiveRef.current && Date.now() < proofPickerUntilRef.current;
  };

  const clearProofPickerGrace = () => {
    if (proofPickerTimerRef.current) {
      window.clearTimeout(proofPickerTimerRef.current);
      proofPickerTimerRef.current = null;
    }
    proofPickerActiveRef.current = false;
    proofPickerUntilRef.current = 0;
    proofPickerKindRef.current = null;
    setProofGraceLabel('');
  };

  const startProofGrace = (kind: 'camera' | 'gallery' | 'file' | 'voice') => {
    const capMs = kind === 'camera' ? 90000 : kind === 'voice' ? 30000 : 45000;
    const label =
      kind === 'camera'
        ? 'Camera active — focus warnings paused (up to 90s).'
        : kind === 'voice'
          ? 'Microphone active — focus warnings paused while recording.'
          : kind === 'gallery'
            ? 'Gallery picker active — focus warnings paused (up to 45s).'
            : 'File picker active — focus warnings paused (up to 45s).';
    proofPickerActiveRef.current = true;
    proofPickerUntilRef.current = Date.now() + capMs;
    proofPickerKindRef.current = kind;
    setProofGraceLabel(label);
    if (proofPickerTimerRef.current) window.clearTimeout(proofPickerTimerRef.current);
    proofPickerTimerRef.current = window.setTimeout(() => {
      const expiredKind = proofPickerKindRef.current;
      clearProofPickerGrace();
      // Anti-abuse safeguard: if user stayed away past the safe window, log an honest warning
      if (document.hidden && sprintRef.current?.proctor_enabled && sprintRef.current?.timer_status === 'running') {
        hiddenAtRef.current = Date.now();
        showNotice(`Warning logged: Left Focus Sprint longer than allowed ${expiredKind || 'evidence'} limit (-12 integrity pts).`);
        void onProctorEventRef.current({
          type: 'tab_hidden',
          message: `Stayed away beyond the allowed ${expiredKind || 'evidence upload'} grace window.`,
        });
      }
    }, capMs);
  };

  const settleProofPickerGrace = (delayMs = 4000) => {
    if (!proofPickerActiveRef.current) return;
    const targetUntil = Date.now() + delayMs;
    proofPickerUntilRef.current = targetUntil;
    if (proofPickerTimerRef.current) window.clearTimeout(proofPickerTimerRef.current);
    proofPickerTimerRef.current = window.setTimeout(() => {
      if (Date.now() >= proofPickerUntilRef.current) {
        clearProofPickerGrace();
      }
    }, delayMs);
  };

  const sprintRef = useRef(sprint);
  sprintRef.current = sprint;

  const showNotice = (msg: string) => {
    setProctorToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setProctorToast(''), 5200);
  };

  const stopCameraStream = () => {
    if (camStreamRef.current) {
      camStreamRef.current.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
    }
    if (camVideoRef.current) camVideoRef.current.srcObject = null;
    if (setupVideoRef.current) setupVideoRef.current.srcObject = null;
    setSetupCamLive(false);
    setCamStatus('off');
    darkChecksRef.current = 0;
  };

  const startCameraStream = async (mode: 'setup' | 'sprint') => {
    if (!navigator.mediaDevices?.getUserMedia) {
      const msg = 'Camera access is not supported in this browser.';
      if (mode === 'setup') setSetupCamError(msg);
      else {
        setCamError(msg);
        setCamStatus('denied');
      }
      return false;
    }
    try {
      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 }, audio: false });
      camStreamRef.current = stream;
      if (mode === 'setup') {
        setSetupCamError('');
        setSetupCamLive(true);
        if (setupVideoRef.current) setupVideoRef.current.srcObject = stream;
      } else {
        setCamError('');
        setCamStatus('active');
        if (camVideoRef.current) camVideoRef.current.srcObject = stream;
        void onProctorEventRef.current({ type: 'camera_enabled', message: 'Local camera check active (browser-only).' });
      }
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          if (mode === 'sprint') {
            setCamStatus('obstructed');
            void onProctorEventRef.current({ type: 'camera_lost', message: 'Camera stream ended unexpectedly.' });
          } else {
            setSetupCamLive(false);
          }
        };
      }
      return true;
    } catch {
      const msg = 'Camera permission denied. Check browser permissions or disable camera check.';
      if (mode === 'setup') {
        setSetupCamError(msg);
        setSetupCamLive(false);
      } else {
        setCamError(msg);
        setCamStatus('denied');
      }
      return false;
    }
  };

  const tryEnterFullscreen = async () => {
    const docEl = document.documentElement as HTMLElement & {
      requestFullscreen?: () => Promise<void>;
    };
    if (!docEl?.requestFullscreen || !document.fullscreenEnabled) {
      setFullscreenSupported(false);
      return false;
    }
    try {
      if (!document.fullscreenElement) {
        await docEl.requestFullscreen();
      }
      setIsFullscreen(true);
      setFullscreenEverEntered(true);
      setFullscreenSupported(true);
      void onProctorEventRef.current({ type: 'fullscreen_entered' });
      return true;
    } catch {
      setFullscreenSupported(false);
      return false;
    }
  };

  const exitFullscreenSafely = async () => {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore exit errors
    }
  };

  // Cleanup camera stream and timers on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (proofPickerTimerRef.current) window.clearTimeout(proofPickerTimerRef.current);
      if (camStreamRef.current) {
        camStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Re-attach live camera stream to video element when switching between setup/active sprint
  useEffect(() => {
    if (sprint && camStreamRef.current && camVideoRef.current && camVideoRef.current.srcObject !== camStreamRef.current) {
      camVideoRef.current.srcObject = camStreamRef.current;
    }
    if (!sprint && camStreamRef.current && setupVideoRef.current && setupVideoRef.current.srcObject !== camStreamRef.current) {
      setupVideoRef.current.srcObject = camStreamRef.current;
    }
  }, [sprint, camStatus, setupCamLive]);

  // Stop camera and exit fullscreen when sprint moves to reflection or clears
  useEffect(() => {
    if (!sprint || sprint.awaiting_reflection) {
      if (camStreamRef.current && sprint?.awaiting_reflection) {
        stopCameraStream();
      }
      if (sprint?.awaiting_reflection && document.fullscreenElement) {
        void exitFullscreenSafely();
      }
    }
  }, [sprint?.sprint_id, sprint?.awaiting_reflection]);

  // Reset per-sprint UI state, fullscreen flags, and camera whenever the active sprint or task changes
  useEffect(() => {
    setFullscreenEverEntered(false);
    setShowExitConfirm(false);
    setShowLogDrawer(false);
    setFullscreenSupported(typeof document !== 'undefined' && Boolean(document.fullscreenEnabled));
    setSelectedStepId('');
    setRightTab('verify');
    setSelectedPackIdx(0);
    setCoachInput('');
    setOutcome(SPRINT_OUTCOMES[0]);
    setReflection('');
    setMarkDone(true);
    setNoteText('');
    setUrls([]);
    setUrlInput('');
    setImages([]);
    setDocs([]);
    setProofError('');
    setShowHistory(false);
    setShowReceipt(false);
    setShowClassicUploader(false);
    setShowInterruptModal(false);
    setInterruptReason(null);
    setInterruptNote('');
    setInterruptRecs(null);
    if (!sprint) {
      setRemainingSec((default_sprint_minutes || 15) * 60);
      if (camStreamRef.current) {
        stopCameraStream();
      }
      if (document.fullscreenElement) {
        void exitFullscreenSafely();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sprint?.sprint_id, task?.task_id]);

  // Real browser proctoring listeners (fullscreen, tab visibility, window blur, unload guard)
  useEffect(() => {
    if (!sprint || !sprint.proctor_enabled || sprint.awaiting_reflection) return;
    const isRunning = sprint.timer_status === 'running';
    const monitorTabs = sprint.proctor_config?.monitor_tab_focus ?? true;
    const reqFs = sprint.proctor_config?.require_fullscreen ?? true;

    const handleFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (active) {
        setFullscreenEverEntered(true);
      } else if (isInProofGrace()) {
        // OS exited fullscreen to open native camera/gallery/file/mic sheet — do NOT penalize
        setFullscreenEverEntered(false);
        showNotice('Fullscreen paused for evidence upload — tap Full anytime to re-lock.');
      } else if (isRunning && reqFs) {
        showNotice('Warning logged: Exited fullscreen during active sprint (-10 integrity pts).');
        void onProctorEventRef.current({
          type: 'fullscreen_exit',
          message: 'Exited fullscreen mode while sprint timer was running.',
        });
      }
    };

    const handleVisibilityChange = () => {
      if (!monitorTabs || !isRunning) return;
      if (isInProofGrace()) {
        if (!document.hidden) {
          // Wait briefly for trailing OS focus/fullscreen events after returning from native sheet
          settleProofPickerGrace(3500);
        }
        return;
      }
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        lastVisibilityEventRef.current = Date.now();
        showNotice('Warning logged: Left Focus Sprint tab/app (-12 integrity pts).');
        void onProctorEventRef.current({
          type: 'tab_hidden',
          message: 'Switched away from the locked Focus Sprint tab or app.',
        });
      } else if (hiddenAtRef.current) {
        const awaySec = Math.max(1, Math.round((Date.now() - hiddenAtRef.current) / 1000));
        hiddenAtRef.current = null;
        lastVisibilityEventRef.current = Date.now();
        showNotice(`Returned after ${awaySec}s away. Event recorded in Integrity Log.`);
        void onProctorEventRef.current({
          type: 'tab_returned',
          duration_sec: awaySec,
          message: `Returned to Focus Sprint after ${awaySec}s away.`,
        });
      }
    };

    const handleWindowBlur = () => {
      if (!monitorTabs || !isRunning || isInProofGrace()) return;
      // Ignore blur caused by native <select> dropdowns inside the app
      if (document.activeElement?.tagName === 'SELECT') return;
      // Avoid double-counting right after a tab visibility change
      if (document.hidden || Date.now() - lastVisibilityEventRef.current < 1200) return;
      showNotice('Warning logged: Focus Sprint window lost focus (-5 integrity pts).');
      void onProctorEventRef.current({
        type: 'window_blur',
        message: 'Clicked outside or switched away from the Focus Sprint window.',
      });
    };

    const handleWindowFocus = () => {
      // Smoothly settle grace window after returning from native picker/camera/permission sheet
      if (proofPickerActiveRef.current && !proofRecordingActiveRef.current) {
        settleProofPickerGrace(3000);
      }
    };

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isRunning) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    // Request Screen Wake Lock so mobile screens stay awake while focusing
    const requestWakeLock = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
        if (isRunning && nav.wakeLock && !wakeLockRef.current) {
          wakeLockRef.current = await nav.wakeLock.request('screen');
        }
      } catch {
        // unsupported or denied — safe no-op
      }
    };
    void requestWakeLock();

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [
    sprint?.sprint_id,
    sprint?.proctor_enabled,
    sprint?.awaiting_reflection,
    sprint?.timer_status,
    sprint?.proctor_config?.monitor_tab_focus,
    sprint?.proctor_config?.require_fullscreen,
  ]);

  // Listen to native file-picker cancel events so backing out settles the grace window smoothly
  useEffect(() => {
    const inputs = [cameraInputRef.current, imageInputRef.current, docInputRef.current].filter(
      (el): el is HTMLInputElement => Boolean(el)
    );
    if (inputs.length === 0) return;
    const onCancel = () => settleProofPickerGrace(2500);
    inputs.forEach((el) => el.addEventListener('cancel', onCancel));
    return () => {
      inputs.forEach((el) => el.removeEventListener('cancel', onCancel));
    };
  });

  // Real local brightness check for camera obstruction while proctored sprint is running
  useEffect(() => {
    if (!sprint || !sprint.proctor_enabled || sprint.timer_status !== 'running' || camStatus !== 'active') return;
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 24;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const id = window.setInterval(() => {
      const video = camVideoRef.current;
      if (!video || video.readyState < 2) return;
      try {
        ctx.drawImage(video, 0, 0, 32, 24);
        const data = ctx.getImageData(0, 0, 32, 24).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) {
          sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
        }
        const avgBrightness = sum / (32 * 24);
        if (avgBrightness < 6) {
          darkChecksRef.current += 1;
          if (darkChecksRef.current === 2) {
            setCamStatus('obstructed');
            showNotice('Camera obstructed or dark frame detected (-15 integrity pts).');
            void onProctorEventRef.current({
              type: 'camera_lost',
              message: 'Camera lens appeared completely dark or obstructed during sprint.',
            });
          }
        } else {
          darkChecksRef.current = 0;
          setCamStatus('active');
        }
      } catch {
        // ignore canvas errors
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [sprint?.sprint_id, sprint?.proctor_enabled, sprint?.timer_status, camStatus]);

  // Keep selectedStepId synced to active sprint
  useEffect(() => {
    if (!sprint) {
      setSelectedStepId('');
      return;
    }
    const stillExists = sprint.steps.some((s) => s.id === selectedStepId);
    if (!stillExists) {
      const firstOpen = sprint.steps.find((s) => s.verification_status !== 'verified') || sprint.steps[0];
      if (firstOpen) setSelectedStepId(firstOpen.id);
    }
  }, [sprint, selectedStepId]);

  // Reset inline error / history collapse when switching selected step
  useEffect(() => {
    setProofError('');
    setShowHistory(false);
    setShowClassicUploader(false);
  }, [selectedStepId]);

  // Wall-clock timer loop
  useEffect(() => {
    if (!sprint) return;
    const compute = () => {
      if (sprint.timer_status === 'idle' || sprint.timer_started_epoch === null) {
        return sprint.planned_duration_sec;
      }
      if (sprint.timer_status === 'ended' || sprint.timer_status === 'completed_timer') {
        return sprint.final_remaining_sec ?? 0;
      }
      const refNow =
        sprint.timer_status === 'paused' && sprint.paused_at_epoch !== null
          ? sprint.paused_at_epoch
          : Date.now() / 1000;
      const elapsed = Math.max(0, refNow - sprint.timer_started_epoch - sprint.total_paused_sec);
      return Math.max(0, Math.round(sprint.planned_duration_sec - elapsed));
    };

    setRemainingSec(compute());
    if (sprint.timer_status !== 'running') return;
    const id = window.setInterval(() => {
      const rem = compute();
      setRemainingSec(rem);
      if (rem <= 0) {
        window.clearInterval(id);
        void onTimerAction('expire');
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [sprint, onTimerAction]);

  // Lock background page scroll while inside the full-viewport proctored session portal
  const isProctorPortalActive = Boolean(sprint?.proctor_enabled) && !sprint?.awaiting_reflection;
  useEffect(() => {
    if (!isProctorPortalActive || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isProctorPortalActive]);

  if (!task || !task.execution_completed) {
    return (
      <div className="ds-card">
        <div className="ds-card-title">Stage Locked</div>
        <div className="ds-card-body">Execute and verify your approved actions in Stage 5 first.</div>
      </div>
    );
  }

  if (!sprint) {
    return (
      <div>
        <div className="ds-page-header">
          <h2 className="ds-page-title">6. Focus Sprint</h2>
          <p className="ds-page-desc">
            Run a time-boxed sprint where each step is verified using real screenshots, notes, code, files, or links.
          </p>
        </div>

        <div className="ds-card ds-sprint-setup-card" style={{ maxWidth: 680 }}>
          <h3 className="ds-card-title">Configure Your Sprint</h3>
          <p className="ds-muted ds-break-text" style={{ marginTop: 0 }}>
            <strong>Task:</strong> {task.task_text}
          </p>

          <div className="ds-grid-2" style={{ marginTop: 14 }}>
            <div>
              <label className="ds-label">Real-World Sprint Duration (minutes)</label>
              <input
                type="number"
                className="ds-input ds-tabular ds-touch-input"
                min={5}
                max={180}
                value={duration}
                onChange={(e) => setDuration(Math.max(5, Math.min(180, Number(e.target.value) || durationEstimate.minutes)))}
              />
              <div className="ds-duration-rationale">
                <Sparkles size={12} style={{ flexShrink: 0, marginTop: 2, color: '#FF733E' }} />
                <span>
                  Suggested <strong>{durationEstimate.minutes} min</strong> — {durationEstimate.rationale}
                </span>
              </div>
              <div className="ds-duration-chips">
                {[durationEstimate.minutes, 15, 30, 45, 60]
                  .filter((v, idx, arr) => arr.indexOf(v) === idx)
                  .map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      className={`ds-duration-chip ${duration === mins ? 'active' : ''}`}
                      onClick={() => setDuration(mins)}
                    >
                      {mins === durationEstimate.minutes ? `${mins}m (Rec)` : `${mins}m`}
                    </button>
                  ))}
              </div>
            </div>
            <div>
              <label className="ds-label">Plan Mode</label>
              <select
                className="ds-select ds-touch-input"
                value={source}
                onChange={(e) => setSource(e.target.value as 'ai' | 'manual')}
              >
                <option value="ai">AI-Generated Sprint Plan</option>
                <option value="manual">Manual Sprint (0 AI credits)</option>
              </select>
            </div>
          </div>

          <div style={{ marginBottom: 14 }}>
            <label className="ds-label">Proof Verification Mode</label>
            <div className="ds-segmented ds-segmented-full" role="group" aria-label="Proof Verification Mode">
              <button
                type="button"
                className={`ds-seg-btn ${verificationMode === 'strict' ? 'active' : ''}`}
                onClick={() => setVerificationMode('strict')}
              >
                <ShieldCheck size={14} /> Strict Proof
              </button>
              <button
                type="button"
                className={`ds-seg-btn ${verificationMode === 'flexible' ? 'active' : ''}`}
                onClick={() => setVerificationMode('flexible')}
              >
                <CheckCircle2 size={14} /> Flexible
              </button>
            </div>
            <div className="ds-muted" style={{ fontSize: '0.78rem', marginTop: 6 }}>
              {verificationMode === 'strict'
                ? 'Steps stay open until submitted proof passes verification.'
                : 'Check off steps manually anytime as self-checked, or submit proof to earn Verified.'}
            </div>
          </div>

          {source === 'manual' && (
            <div style={{ marginBottom: 14 }}>
              <label className="ds-label">Checklist Steps (one per line)</label>
              <textarea
                className="ds-textarea"
                placeholder={'Open draft file\nFinish section 1\nVerify final checklist'}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
              />
            </div>
          )}

          <div className="ds-proctor-setup-box">
            <div className="ds-proctor-setup-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: '0.84rem', fontWeight: 700, color: '#EDF3F0' }}>
                <ShieldCheck size={16} color={proctorEnabled ? '#2DD48A' : '#8FA69B'} />
                Focus Lockdown Environment
              </span>
              <div className="ds-segmented ds-proctor-mode-seg" role="group" aria-label="Sprint Environment Mode">
                <button
                  type="button"
                  className={`ds-seg-btn ${proctorEnabled ? 'active' : ''}`}
                  onClick={() => setProctorEnabled(true)}
                >
                  <Lock size={12} /> Strict Lockdown
                </button>
                <button
                  type="button"
                  className={`ds-seg-btn ${!proctorEnabled ? 'active' : ''}`}
                  onClick={() => {
                    setProctorEnabled(false);
                    stopCameraStream();
                  }}
                >
                  Standard
                </button>
              </div>
            </div>

            {proctorEnabled ? (
              <>
                <div className="ds-muted" style={{ fontSize: '0.77rem', color: '#2DD48A', lineHeight: 1.45 }}>
                  Strict Focus Lockdown is active for this sprint — fullscreen, Screen Wake Lock, and instant tab/app switch alerts are enforced.
                  {!proctorEligibility.eligible && (
                    <span style={{ display: 'block', color: '#BAE6FD', marginTop: 4 }}>
                      Tip: Taking a photo or uploading evidence pauses focus warnings automatically while the camera sheet is open.
                    </span>
                  )}
                </div>
                <div className="ds-muted" style={{ fontSize: '0.72rem', marginTop: 5, lineHeight: 1.4 }}>
                  Browser limit: Web apps can lock this screen, keep it awake, and flag/auto-pause when you switch tabs or apps. Only a native phone kiosk/OS app can physically block the Home button or other installed apps.
                </div>

                <div className="ds-proctor-check-grid">
                  <label className="ds-proctor-check-item">
                    <input
                      type="checkbox"
                      checked={requireFullscreen}
                      onChange={(e) => setRequireFullscreen(e.target.checked)}
                    />
                    <span>
                      <strong>Fullscreen Lock</strong>
                      <div className="ds-muted" style={{ fontSize: '0.72rem' }}>
                        {fullscreenSupported ? 'Requests fullscreen when timer starts' : 'Window lock fallback (iframe preview)'}
                      </div>
                    </span>
                  </label>

                  <label className="ds-proctor-check-item">
                    <input
                      type="checkbox"
                      checked={monitorTabFocus}
                      onChange={(e) => setMonitorTabFocus(e.target.checked)}
                    />
                    <span>
                      <strong>Tab &amp; Window Monitor</strong>
                      <div className="ds-muted" style={{ fontSize: '0.72rem' }}>
                        Flags tab switches &amp; time away
                      </div>
                    </span>
                  </label>

                  <label className="ds-proctor-check-item">
                    <input
                      type="checkbox"
                      checked={enableCamera}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setEnableCamera(checked);
                        if (checked) {
                          void startCameraStream('setup');
                        } else {
                          stopCameraStream();
                        }
                      }}
                    />
                    <span>
                      <strong>Local Camera Check</strong>
                      <div className="ds-muted" style={{ fontSize: '0.72rem' }}>
                        Stays in browser — never uploaded
                      </div>
                    </span>
                  </label>

                  <div className="ds-proctor-check-item" style={{ cursor: 'default', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontWeight: 600, fontSize: '0.78rem' }}>Auto-Pause Warning Limit</span>
                    <select
                      className="ds-select"
                      style={{ padding: '4px 8px', fontSize: '0.78rem' }}
                      value={maxWarnings}
                      onChange={(e) => setMaxWarnings(Number(e.target.value) || 3)}
                    >
                      <option value={2}>2 warnings (Strict)</option>
                      <option value={3}>3 warnings (Standard)</option>
                      <option value={5}>5 warnings (Relaxed)</option>
                    </select>
                  </div>
                </div>

                {enableCamera && (
                  <div style={{ marginTop: 8 }}>
                    {setupCamError && (
                      <div className="ds-alert ds-alert-warning" style={{ fontSize: '0.76rem', marginBottom: 6 }}>
                        {setupCamError}
                      </div>
                    )}
                    {setupCamLive && (
                      <div>
                        <video ref={setupVideoRef} autoPlay playsInline muted className="ds-cam-preview-mini" />
                        <div className="ds-meta-line" style={{ fontSize: '0.71rem', color: '#2DD48A', marginTop: 4 }}>
                          Camera ready — video stays strictly on your device.
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <label className="ds-proctor-honor">
                  <input
                    type="checkbox"
                    checked={honorCodeAccepted}
                    onChange={(e) => setHonorCodeAccepted(e.target.checked)}
                    style={{ marginTop: 2 }}
                  />
                  <span>
                    I agree to stay inside this proctored workspace, do every step myself, and submit real proof to unlock the next step.
                  </span>
                </label>
              </>
            ) : (
              <div className="ds-muted" style={{ fontSize: '0.77rem' }}>
                Standard view keeps sidebar navigation visible with no tab or fullscreen tracking. You can switch to Proctored Lockdown anytime for this learning task.
              </div>
            )}
          </div>

          <button
            className="ds-btn ds-btn-primary ds-verify-submit-btn ds-setup-start-btn"
            disabled={busy || (proctorEnabled && !honorCodeAccepted)}
            onClick={async () => {
              const useProctor = proctorEnabled;
              if (useProctor && requireFullscreen) {
                await tryEnterFullscreen();
              }
              await onCreateSprint({
                task_name: task.task_text,
                duration_minutes: duration,
                source,
                verification_mode: verificationMode,
                manual_steps:
                  source === 'manual'
                    ? manualText
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean)
                    : undefined,
                proctor_config: {
                  enabled: useProctor,
                  require_fullscreen: requireFullscreen,
                  monitor_tab_focus: monitorTabFocus,
                  enable_camera: useProctor && enableCamera,
                  max_warnings: maxWarnings,
                  auto_pause_on_limit: true,
                  honor_code_accepted: useProctor ? honorCodeAccepted : true,
                },
              });
            }}
          >
            <Sparkles size={15} />{' '}
            {busy
              ? 'Preparing Sprint…'
              : proctorEnabled
                ? `Lock In & Start ${duration}-Min Sprint`
                : `Start ${duration}-Min Focus Sprint`}
          </button>
        </div>
      </div>
    );
  }

  const activeStep = sprint.steps.find((s) => s.id === selectedStepId) || sprint.steps[0];
  const activeStepIndex = sprint.steps.findIndex((s) => s.id === activeStep?.id);
  const verifiedCount = sprint.steps.filter((s) => s.verification_status === 'verified').length;
  const selfCheckedCount = sprint.steps.filter((s) => s.verification_status === 'self_checked').length;
  const completedCount = sprint.steps.filter((s) => s.is_completed).length;
  const openCount = sprint.steps.length - completedCount;
  const pct = sprint.steps.length > 0 ? Math.round((completedCount / sprint.steps.length) * 100) : 0;
  const latestAttempt = activeStep?.proof_attempts?.[0] || null;
  const earlierAttempts = activeStep?.proof_attempts?.slice(1) || [];
  const nextUnverifiedStep = sprint.steps.find((s) => s.id !== activeStep?.id && s.verification_status !== 'verified');

  const currentTotalBytes =
    images.reduce((sum, img) => sum + img.size_bytes, 0) +
    docs.reduce((sum, doc) => sum + doc.size_bytes, 0);

  const ingestFiles = async (fileList: FileList | File[]) => {
    setProofError('');
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const nextImages = [...images];
    const nextDocs = [...docs];
    let runningBytes = currentTotalBytes;

    for (const file of files) {
      const lowMime = (file.type || '').toLowerCase();
      const isImage = lowMime === 'image/png' || lowMime === 'image/jpeg' || lowMime === 'image/jpg' || lowMime === 'image/webp';

      if (runningBytes + file.size > MAX_TOTAL_BYTES) {
        setProofError('Combined attachments exceed 10 MB. Remove a file or use a smaller screenshot.');
        break;
      }

      if (isImage) {
        if (nextImages.length >= MAX_IMAGES) {
          setProofError(`You can attach up to ${MAX_IMAGES} screenshots per submission.`);
          continue;
        }
        try {
          const { dataUrl, base64 } = await readFileAsBase64(file);
          const safeMime = lowMime === 'image/jpg' ? 'image/jpeg' : (lowMime as 'image/png' | 'image/jpeg' | 'image/webp');
          nextImages.push({
            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: file.name || `screenshot_${nextImages.length + 1}.png`,
            mime_type: safeMime,
            base64,
            preview_url: dataUrl,
            size_bytes: file.size,
          });
          runningBytes += file.size;
        } catch (err) {
          setProofError(err instanceof Error ? err.message : 'Could not read image.');
        }
      } else if (ALLOWED_DOC_EXT.test(file.name) || lowMime === 'application/pdf' || lowMime.startsWith('text/')) {
        if (nextDocs.length >= MAX_DOCS) {
          setProofError(`You can attach up to ${MAX_DOCS} documents per submission.`);
          continue;
        }
        try {
          const { base64 } = await readFileAsBase64(file);
          nextDocs.push({
            id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            mime_type: lowMime || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'text/plain'),
            base64,
            size_bytes: file.size,
          });
          runningBytes += file.size;
        } catch (err) {
          setProofError(err instanceof Error ? err.message : 'Could not read file.');
        }
      } else {
        setProofError(
          `Unsupported file "${file.name}". Attach PNG/JPG/WebP images, PDFs, Markdown, TXT, CSV, JSON, or code files.`
        );
      }
    }

    setImages(nextImages);
    setDocs(nextDocs);
  };

  const handlePaste = async (e: ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedImages: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          const ext = f.type.includes('jpeg') ? 'jpg' : f.type.includes('webp') ? 'webp' : 'png';
          const named = new File([f], `pasted_screenshot_${Date.now()}.${ext}`, { type: f.type });
          pastedImages.push(named);
        }
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      await ingestFiles(pastedImages);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files?.length) {
      await ingestFiles(e.dataTransfer.files);
    }
  };

  const handleAddUrl = () => {
    const candidate = urlInput.trim();
    if (!candidate) return;
    if (!/^https?:\/\/\S+/i.test(candidate)) {
      setProofError('Reference links must start with http:// or https://');
      return;
    }
    if (urls.length >= MAX_URLS) {
      setProofError(`You can attach up to ${MAX_URLS} links per submission.`);
      return;
    }
    if (!urls.includes(candidate)) {
      setUrls((prev) => [...prev, candidate]);
    }
    setUrlInput('');
    setProofError('');
  };

  const hasAnyDraftProof =
    noteText.trim().length > 0 || urls.length > 0 || images.length > 0 || docs.length > 0;

  const hasPdfDoc = docs.some((d) => d.mime_type === 'application/pdf' || d.name.toLowerCase().endsWith('.pdf'));
  const verifyingLabel = hasPdfDoc
    ? `Parsing PDF with ${api_status.models.document}…`
    : images.length > 0
      ? `Analyzing screenshot with ${api_status.models.proof_vision}…`
      : `Verifying proof with ${api_status.models.reasoning}…`;

  const handleSubmitProof = async () => {
    if (!activeStep || !hasAnyDraftProof || verifying || busy) return;
    setProofError('');
    setVerifying(true);
    try {
      await onVerifyStep(activeStep.id, {
        note_text: noteText.trim(),
        urls,
        images: images.map((img) => ({
          name: img.name,
          mime_type: img.mime_type,
          base64: img.base64,
          size_bytes: img.size_bytes,
        })),
        documents: docs.map((doc) => ({
          name: doc.name,
          mime_type: doc.mime_type,
          base64: doc.base64,
          size_bytes: doc.size_bytes,
        })),
      });
      // Clear draft only after server successfully records the attempt
      setNoteText('');
      setUrls([]);
      setUrlInput('');
      setImages([]);
      setDocs([]);
    } catch (err) {
      setProofError(err instanceof Error ? err.message : 'Proof verification failed. Please retry.');
    } finally {
      setVerifying(false);
    }
  };

  const handleCreateMicroStep = async () => {
    if (!activeStep || shrinking || busy) return;
    setProofError('');
    setShrinking(true);
    try {
      const microStepId = await onCreateMicroStep(activeStep.id);
      if (microStepId) {
        setSelectedStepId(microStepId);
      }
      setNoteText('');
      setUrls([]);
      setUrlInput('');
      setImages([]);
      setDocs([]);
    } catch (err) {
      setProofError(err instanceof Error ? err.message : 'Could not create a 2-minute micro-step.');
    } finally {
      setShrinking(false);
    }
  };

  const actualDurationSec =
    sprint.final_elapsed_sec !== null && sprint.final_elapsed_sec !== undefined
      ? sprint.final_elapsed_sec
      : Math.max(0, sprint.planned_duration_sec - remainingSec);
  const timeElapsedPct =
    sprint.planned_duration_sec > 0
      ? Math.min(100, Math.round((actualDurationSec / sprint.planned_duration_sec) * 100))
      : 0;
  const sprintDeliverables = sprint.deliverables || [];
  const activeDeliverable = sprintDeliverables[Math.min(selectedPackIdx, Math.max(0, sprintDeliverables.length - 1))] || null;

  const proctorEvents = sprint.proctor_events || [];
  const integrityScore = sprint.integrity_score ?? 100;
  const violationCount = sprint.proctor_violations ?? 0;
  const maxAllowedWarnings = sprint.proctor_config?.max_warnings ?? 3;
  const isProctoredLockdown = Boolean(sprint.proctor_enabled) && !sprint.awaiting_reflection;
  const proctorStateClass =
    sprint.proctor_pause_reason || integrityScore < 60
      ? 'state-alert'
      : violationCount > 0 || integrityScore < 85
        ? 'state-warn'
        : 'state-clean';
  const showFullscreenGate =
    isProctoredLockdown &&
    sprint.timer_status === 'running' &&
    Boolean(sprint.proctor_config?.require_fullscreen) &&
    fullscreenEverEntered &&
    !isFullscreen &&
    !proofGraceLabel &&
    !sprint.proctor_pause_reason;

  const receiptData: SprintReceiptData = {
    taskName: sprint.task_name,
    blocker: sprint.detected_blocker,
    actualDurationSec,
    plannedDurationSec: sprint.planned_duration_sec,
    stepsVerified: verifiedCount,
    stepsSelfChecked: selfCheckedCount,
    stepsTotal: sprint.steps.length,
    verificationMode: sprint.verification_mode,
    outcome,
    createdAt: sprint.created_at,
    proctorEnabled: sprint.proctor_enabled,
    integrityScore,
    proctorViolations: violationCount,
    proctorFlagged: sprint.proctor_flagged,
  };

  const handleStartProctored = async () => {
    if (sprint.proctor_enabled && sprint.proctor_config?.require_fullscreen) {
      await tryEnterFullscreen();
    }
    if (sprint.proctor_enabled && sprint.proctor_config?.enable_camera && !camStreamRef.current) {
      await startCameraStream('sprint');
    }
    await onTimerAction('start');
  };

  const handleResumeProctored = async () => {
    if (sprint.proctor_enabled && sprint.proctor_config?.require_fullscreen && fullscreenEverEntered) {
      await tryEnterFullscreen();
    }
    await onTimerAction('resume');
  };

  const handleConfirmEndEarly = async () => {
    setShowExitConfirm(false);
    stopCameraStream();
    await exitFullscreenSafely();
    await onTimerAction('finish');
  };

  const workspaceBody = (
    <div>
      {isProctoredLockdown && proofGraceLabel && (
        <div className="ds-alert ds-alert-success" style={{ marginBottom: 10, fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: 7 }}>
          <ShieldCheck size={14} style={{ flexShrink: 0 }} />
          <span>{proofGraceLabel}</span>
        </div>
      )}

      {proctorToast && (
        <div className="ds-proctor-toast">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <AlertTriangle size={15} /> {proctorToast}
          </span>
          <button type="button" className="ds-icon-btn" onClick={() => setProctorToast('')} aria-label="Dismiss notice">
            <X size={14} />
          </button>
        </div>
      )}

      {!isProctoredLockdown && (
        <div className="ds-page-header">
          <div className="ds-spacer-between">
            <div>
              <h2 className="ds-page-title">6. Focus Sprint — Active</h2>
              <p className="ds-page-desc">{sprint.sprint_objective}</p>
            </div>
            <div className="ds-meta-line">
              {sprint.proctor_eligibility && !sprint.proctor_eligibility.eligible
                ? 'Open-Computer Mode (no tab penalties) · '
                : 'Standard Mode · '}
              Teach-Only · {sprint.verification_mode === 'strict' ? 'Strict Proof Gate' : 'Flexible Mode'} ·{' '}
              {sprint.source === 'ai' ? 'Guided Plan' : 'Manual Plan'}
            </div>
          </div>
        </div>
      )}

      {isProctoredLockdown && sprint.timer_status === 'idle' && (
        <div
          className="ds-card ds-ready-banner"
          style={{
            borderColor: 'rgba(45, 212, 138, 0.28)',
            background: 'linear-gradient(135deg, rgba(45, 212, 138, 0.14), rgba(20, 27, 24, 0.94))',
            marginBottom: 12,
          }}
        >
          <div className="ds-ready-banner-inner">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, color: '#EDF3F0', fontSize: '0.95rem', marginBottom: 3 }}>
                Proctored Workspace Ready
              </div>
              <div className="ds-muted" style={{ fontSize: '0.79rem', lineHeight: 1.4 }}>
                Tap Start to begin focus monitoring ({sprint.proctor_config?.max_warnings ?? 3} warnings limit
                {sprint.proctor_config?.enable_camera ? ', local camera enabled' : ''}).
              </div>
            </div>
            <button type="button" className="ds-btn ds-btn-primary ds-ready-start-btn" disabled={busy} onClick={() => void handleStartProctored()}>
              <Play size={15} /> Start Proctored Session
            </button>
          </div>
        </div>
      )}

      {sprint.is_recovery_sprint && (
        <div
          className="ds-card"
          style={{
            borderColor: 'rgba(52, 211, 153, 0.4)',
            background: 'linear-gradient(135deg, rgba(45, 212, 138, 0.16), rgba(20, 27, 24, 0.9))',
            marginBottom: 12,
            padding: '10px 14px',
          }}
        >
          <div className="ds-spacer-between" style={{ gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <LifeBuoy size={16} color="#2DD48A" style={{ flexShrink: 0 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#2DD48A' }}>
                  Recovery Sprint Active
                </div>
                <div className="ds-muted ds-break-text" style={{ fontSize: '0.79rem', color: '#CAD6D0' }}>
                  {sprint.recovery_objective || sprint.sprint_objective}
                </div>
              </div>
            </div>
            <button type="button" className="ds-btn ds-btn-secondary ds-btn-sm" onClick={onOpenRecoveryCenter}>
              Recovery Center
            </button>
          </div>
        </div>
      )}

      {/* Standard-mode sticky mobile HUD (proctored mode already has its own pinned header — never double-stack!) */}
      {!isProctoredLockdown && !sprint.awaiting_reflection && (
        <div className="ds-mobile-sprint-hud">
          <div className="ds-mobile-hud-left">
            <span className="ds-mobile-hud-timer ds-tabular">{formatMmSs(remainingSec)}</span>
            <span className="ds-mobile-hud-meta">
              Step {Math.min(activeStepIndex + 1, sprint.steps.length)}/{sprint.steps.length} · {verifiedCount} verified
            </span>
          </div>
          {sprint.timer_status === 'idle' ? (
            <button type="button" className="ds-btn ds-btn-primary ds-btn-sm" onClick={() => void handleStartProctored()}>
              <Play size={13} /> Start
            </button>
          ) : sprint.timer_status === 'running' ? (
            <button type="button" className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => onTimerAction('pause')}>
              <Pause size={13} /> Pause
            </button>
          ) : (
            <button type="button" className="ds-btn ds-btn-primary ds-btn-sm" onClick={() => void handleResumeProctored()}>
              <RotateCcw size={13} /> Resume
            </button>
          )}
        </div>
      )}

      {/* Mobile-only compact session controls + progress bar (replaces giant timer box above fold) */}
      {!sprint.awaiting_reflection && (
        <div className="ds-mobile-ctrl-bar">
          <div className="ds-mobile-ctrl-meta">
            <span className="ds-mono" style={{ fontSize: '0.7rem', color: '#EDF3F0', fontWeight: 700 }}>
              {completedCount}/{sprint.steps.length} done ({pct}%)
            </span>
            <span className="ds-mono" style={{ fontSize: '0.68rem', color: '#8FA69B' }}>
              Elapsed {formatMmSs(actualDurationSec)} / {formatMmSs(sprint.planned_duration_sec)}
            </span>
          </div>
          <div className="ds-progress-track" style={{ margin: '5px 0 9px 0', height: 5 }}>
            <div
              className="ds-progress-fill"
              style={{
                width: `${timeElapsedPct}%`,
                background: 'linear-gradient(90deg, #FF733E, #2DD48A)',
              }}
            />
          </div>
          <div className="ds-mobile-ctrl-actions">
            {sprint.timer_status === 'idle' && (
              <button type="button" className="ds-btn ds-btn-primary ds-mobile-ctrl-btn" onClick={() => void handleStartProctored()}>
                <Play size={14} /> {sprint.proctor_enabled ? 'Start Sprint' : 'Start Timer'}
              </button>
            )}
            {sprint.timer_status === 'running' && (
              <button type="button" className="ds-btn ds-btn-secondary ds-mobile-ctrl-btn" onClick={() => onTimerAction('pause')}>
                <Pause size={14} /> Pause
              </button>
            )}
            {sprint.timer_status === 'paused' && (
              <button type="button" className="ds-btn ds-btn-primary ds-mobile-ctrl-btn" onClick={() => void handleResumeProctored()}>
                <RotateCcw size={14} /> Resume
              </button>
            )}
            {sprint.timer_status !== 'idle' && (
              <>
                <button
                  type="button"
                  className="ds-btn ds-btn-secondary ds-mobile-ctrl-btn"
                  onClick={() => {
                    setInterruptReason(null);
                    setInterruptNote('');
                    setInterruptRecs(null);
                    setShowInterruptModal(true);
                  }}
                >
                  <LifeBuoy size={14} /> Recover
                </button>
                <button
                  type="button"
                  className="ds-btn ds-btn-danger ds-mobile-ctrl-btn"
                  onClick={() => (sprint.proctor_enabled ? setShowExitConfirm(true) : void onTimerAction('finish'))}
                >
                  <Flag size={14} /> End
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Mobile-only horizontal step pill strip so users can see/jump steps without scrolling */}
      {!sprint.awaiting_reflection && sprint.steps.length > 0 && (() => {
        const firstBlockingIdx = sprint.steps.findIndex((prev) =>
          sprint.verification_mode === 'strict'
            ? prev.verification_status !== 'verified'
            : !prev.is_completed
        );
        return (
          <div className="ds-mobile-step-strip" role="navigation" aria-label="Sprint steps quick jump">
            {sprint.steps.map((st, idx) => {
              const isSelected = st.id === activeStep?.id;
              const isDone = sprint.verification_mode === 'strict' ? st.verification_status === 'verified' : st.is_completed;
              const isLocked = firstBlockingIdx >= 0 && idx > firstBlockingIdx;
              return (
                <button
                  key={st.id}
                  type="button"
                  className={`ds-step-pill ${isSelected ? 'active' : ''} ${isDone ? 'done' : ''} ${isLocked ? 'locked' : ''}`}
                  onClick={() => {
                    if (isLocked) {
                      setProofError(`Complete Step ${firstBlockingIdx + 1} with a real outcome first to unlock Step ${idx + 1}.`);
                      return;
                    }
                    setProofError('');
                    setSelectedStepId(st.id);
                    setRightTab('verify');
                  }}
                >
                  {isDone ? (
                    <CheckCircle2 size={13} />
                  ) : isLocked ? (
                    <Lock size={12} />
                  ) : (
                    <span className="ds-mono">{idx + 1}</span>
                  )}
                  <span>Step {idx + 1}</span>
                </button>
              );
            })}
          </div>
        );
      })()}

      <div className="ds-distraction-rule">
        <strong>Focus Rule:</strong> {sprint.distraction_rule}
      </div>

      <div className="ds-grid-sprint ds-mobile-sprint-grid">
        {/* Left Column: Timer + Step Rail (ordered below active step on mobile) */}
        <div className="ds-sprint-col-rail">
          <div className={`ds-timer-box ${isProctoredLockdown ? 'ds-timer-box-desktop-only' : ''}`}>
            <div
              className="ds-timer-status"
              style={{
                color:
                  sprint.timer_status === 'running'
                    ? '#2DD48A'
                    : sprint.timer_status === 'paused'
                      ? '#FCD34D'
                      : '#FF733E',
              }}
            >
              {sprint.timer_status === 'running'
                ? sprint.proctor_enabled
                  ? 'PROCTORED · FOCUSING'
                  : 'FOCUSING'
                : sprint.timer_status === 'paused'
                  ? 'PAUSED'
                  : sprint.timer_status === 'idle'
                    ? 'READY'
                    : 'SPRINT COMPLETE'}
            </div>
            <div className="ds-timer-digits ds-tabular">{formatMmSs(remainingSec)}</div>
            <div className="ds-timer-progress-wrap">
              <div className="ds-timer-progress-labels">
                <span>Time elapsed: {formatMmSs(actualDurationSec)} / {formatMmSs(sprint.planned_duration_sec)}</span>
                <span style={{ color: '#FF733E', fontWeight: 700 }}>{timeElapsedPct}%</span>
              </div>
              <div className="ds-progress-track" style={{ margin: '4px 0 0 0', height: 6 }}>
                <div
                  className="ds-progress-fill"
                  style={{
                    width: `${timeElapsedPct}%`,
                    background:
                      timeElapsedPct >= 90
                        ? 'linear-gradient(90deg, #F59E0B, #2DD48A)'
                        : 'linear-gradient(90deg, #FF733E, #2DD48A)',
                  }}
                />
              </div>
            </div>
            <div className="ds-timer-sub ds-tabular">
              {completedCount}/{sprint.steps.length} complete ({pct}%) · {verifiedCount} verified
              {sprint.proctor_enabled ? ` · Integrity ${integrityScore}%` : ''}
            </div>

            {!sprint.awaiting_reflection && (
              <div className="ds-row" style={{ justifyContent: 'center', marginTop: 16 }}>
                {sprint.timer_status === 'idle' && (
                  <button className="ds-btn ds-btn-primary" onClick={() => void handleStartProctored()}>
                    <Play size={15} /> {sprint.proctor_enabled ? 'Start Proctored Timer' : 'Start Timer'}
                  </button>
                )}
                {sprint.timer_status === 'running' && (
                  <button className="ds-btn ds-btn-secondary" onClick={() => onTimerAction('pause')}>
                    <Pause size={15} /> Pause
                  </button>
                )}
                {sprint.timer_status === 'paused' && (
                  <button className="ds-btn ds-btn-primary" onClick={() => void handleResumeProctored()}>
                    <RotateCcw size={15} /> Resume
                  </button>
                )}
                {sprint.timer_status !== 'idle' && (
                  <>
                    <button
                      type="button"
                      className="ds-btn ds-btn-secondary"
                      onClick={() => {
                        setInterruptReason(null);
                        setInterruptNote('');
                        setInterruptRecs(null);
                        setShowInterruptModal(true);
                      }}
                    >
                      <LifeBuoy size={14} /> Pause &amp; Recover
                    </button>
                    <button
                      className="ds-btn ds-btn-danger"
                      onClick={() => (sprint.proctor_enabled ? setShowExitConfirm(true) : void onTimerAction('finish'))}
                    >
                      <Flag size={14} /> End Early &amp; Reflect
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="ds-card">
            <div className="ds-spacer-between" style={{ marginBottom: 6 }}>
              <h3 className="ds-card-title" style={{ marginBottom: 0 }}>
                Sprint Steps ({pct}%)
              </h3>
              <span className="ds-meta-line">
                {verifiedCount} Verified · {selfCheckedCount} Self-checked · {openCount} Open
              </span>
            </div>
            <div className="ds-progress-track">
              <div className="ds-progress-fill" style={{ width: `${pct}%` }} />
            </div>

            <div className="ds-step-rail">
              {(() => {
                const firstBlockingIdx = sprint.steps.findIndex((prev) =>
                  sprint.verification_mode === 'strict'
                    ? prev.verification_status !== 'verified'
                    : !prev.is_completed
                );
                return sprint.steps.map((st, idx) => {
                  const isSelected = st.id === activeStep?.id;
                  const lockedInStrict =
                    sprint.verification_mode === 'strict' && st.verification_status !== 'verified';
                  const sequentiallyLocked = firstBlockingIdx >= 0 && idx > firstBlockingIdx;
                  const attemptsCount = st.proof_attempts?.length || 0;
                  return (
                    <div
                      key={st.id}
                      className={`ds-step-item ${isSelected ? 'selected' : ''} ${
                        sequentiallyLocked ? 'locked' : ''
                      }`}
                      onClick={() => {
                        if (sequentiallyLocked) {
                          setProofError(
                            `Complete Step ${firstBlockingIdx + 1} with a real outcome first to unlock Step ${idx + 1}.`
                          );
                          return;
                        }
                        setProofError('');
                        setSelectedStepId(st.id);
                        if (!sprint.awaiting_reflection) {
                          setRightTab('verify');
                        }
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={st.is_completed}
                        disabled={busy || verifying || lockedInStrict || sequentiallyLocked}
                        title={
                          sequentiallyLocked
                            ? `Complete Step ${firstBlockingIdx + 1} first`
                            : lockedInStrict
                              ? 'Submit passing proof in Strict mode to complete this step'
                              : 'Toggle step completion'
                        }
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => onToggleStep(st.id, e.target.checked)}
                        style={{
                          marginTop: 3,
                          cursor: lockedInStrict || sequentiallyLocked ? 'not-allowed' : 'pointer',
                        }}
                      />
                      <div className="ds-step-body">
                        <div className={`ds-step-title ${st.is_completed ? 'done' : ''}`}>
                          <span className="ds-mono" style={{ fontSize: '0.78rem', color: '#8FA69B', marginRight: 6 }}>
                            {idx + 1}.
                          </span>
                          {st.is_micro_step && (
                            <span className="ds-micro-tag">2-min</span>
                          )}
                          {st.text}
                        </div>
                        <div className="ds-step-status-line">
                          {sequentiallyLocked ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#8FA69B' }}>
                              <Lock size={11} /> Locked — finish Step {firstBlockingIdx + 1} first
                            </span>
                          ) : (
                            <>
                              {renderStepStatus(st, sprint.verification_mode)}
                              {attemptsCount > 0 && (
                                <span>
                                  · {attemptsCount} {attemptsCount === 1 ? 'attempt' : 'attempts'}
                                </span>
                              )}
                              {lockedInStrict && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#8FA69B' }}>
                                  · <Lock size={10} /> proof unlocks next
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>

            <div className="ds-muted" style={{ marginTop: 10, fontSize: '0.79rem' }}>
              <strong>Success Criteria:</strong> {sprint.success_criteria}
            </div>
          </div>
        </div>

        {/* Right Column: Reflection OR Verify Step / Coach Chat (ordered FIRST on mobile) */}
        <div className="ds-sprint-col-work">
          {sprint.awaiting_reflection ? (
            <div className="ds-card" style={{ borderColor: 'rgba(52,211,153,0.4)' }}>
              <h3 className="ds-card-title">Sprint Reflection</h3>
              <p className="ds-muted" style={{ marginTop: 0 }}>
                Record what actually happened so Productivity Insights stays grounded in reality.
              </p>

              <div
                className="ds-meta-line"
                style={{
                  padding: '9px 12px',
                  borderRadius: 9,
                  background: 'rgba(20, 27, 24, 0.84)',
                  border: '1px solid rgba(237, 243, 240, 0.12)',
                  marginBottom: 14,
                  color: '#CAD6D0',
                }}
              >
                <strong style={{ color: '#2DD48A' }}>{verifiedCount}</strong> Verified ·{' '}
                <strong style={{ color: '#FCD34D' }}>{selfCheckedCount}</strong> Self-checked ·{' '}
                <strong style={{ color: '#A8BBB2' }}>{openCount}</strong> Incomplete
                {sprint.proctor_enabled && (
                  <>
                    {' '}
                    · Integrity:{' '}
                    <strong style={{ color: integrityScore >= 80 ? '#2DD48A' : integrityScore >= 60 ? '#FCD34D' : '#FCA5A5' }}>
                      {integrityScore}%
                    </strong>{' '}
                    ({violationCount} warning{violationCount === 1 ? '' : 's'})
                  </>
                )}
              </div>

              {sprint.proctor_enabled && proctorEvents.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    onClick={() => setShowLogDrawer(true)}
                  >
                    <ScrollText size={13} /> View Integrity Log ({proctorEvents.length} events)
                  </button>
                </div>
              )}

              <div style={{ display: 'grid', gap: 12 }}>
                <div>
                  <label className="ds-label">Outcome</label>
                  <select className="ds-select" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                    {SPRINT_OUTCOMES.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="ds-label">Quick Reflection</label>
                  <textarea
                    className="ds-textarea"
                    placeholder="What moved forward? What got in the way?"
                    value={reflection}
                    onChange={(e) => setReflection(e.target.value)}
                  />
                </div>
                <label className="ds-row" style={{ fontSize: '0.84rem', color: '#A8BBB2', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={markDone}
                    onChange={(e) => setMarkDone(e.target.checked)}
                  />
                  Mark active task completed &amp; archive to History
                </label>
                <div className="ds-row">
                  <button
                    className="ds-btn ds-btn-primary"
                    disabled={busy}
                    onClick={() =>
                      onFinalizeSprint({ outcome, reflection, mark_task_completed: markDone })
                    }
                  >
                    <CheckCircle2 size={15} /> Save Sprint &amp; Continue to History
                  </button>
                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary"
                    onClick={() => setShowReceipt(true)}
                  >
                    <Receipt size={15} /> Preview Sprint Receipt
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="ds-card">
              <div className="ds-segmented ds-segmented-full ds-sprint-tabs" role="tablist" style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'verify'}
                  className={`ds-seg-btn ${rightTab === 'verify' ? 'active' : ''}`}
                  onClick={() => setRightTab('verify')}
                >
                  <ShieldCheck size={14} />
                  <span className="ds-tab-label-long">{sprintDeliverables.length > 0 ? 'Current Step' : 'Verify Step'}</span>
                  <span className="ds-tab-label-short">Step</span>
                </button>
                {sprintDeliverables.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === 'pack'}
                    className={`ds-seg-btn ${rightTab === 'pack' ? 'active' : ''}`}
                    onClick={() => setRightTab('pack')}
                  >
                    <BookOpen size={14} />
                    <span className="ds-tab-label-long">Study Pack ({sprintDeliverables.length})</span>
                    <span className="ds-tab-label-short">Pack ({sprintDeliverables.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'coach'}
                  className={`ds-seg-btn ${rightTab === 'coach' ? 'active' : ''}`}
                  onClick={() => setRightTab('coach')}
                >
                  <MessageSquare size={14} />
                  <span className="ds-tab-label-long">Coach Chat</span>
                  <span className="ds-tab-label-short">Coach</span>
                </button>
              </div>

              {rightTab === 'verify' && activeStep && (
                activeStep.step_kind &&
                activeStep.step_kind !== 'standard' &&
                !showClassicUploader &&
                (sprint.verification_mode !== 'strict' || activeStep.step_kind === 'quiz' || activeStep.step_kind === 'review') ? (
                  <AdaptiveSprintPanel
                    key={sprint.sprint_id}
                    sprint={sprint}
                    activeStep={activeStep}
                    activeStepIndex={activeStepIndex}
                    remainingSec={remainingSec}
                    elapsedSec={actualDurationSec}
                    busy={busy}
                    sarvamConfigured={api_status.configured}
                    onSnapshotUpdate={onSnapshotUpdate}
                    onSelectStep={(stepId) => setSelectedStepId(stepId)}
                    onOpenProofUploader={() => setShowClassicUploader(true)}
                    onMediaInteractionStart={() => startProofGrace('voice')}
                    onMediaInteractionEnd={() => settleProofPickerGrace(2500)}
                    onFinishSprint={() => {
                      if (!sprint.awaiting_reflection) {
                        void onTimerAction('finish');
                      }
                    }}
                    onPreviewReceipt={() => setShowReceipt(true)}
                  />
                ) : (
                <div>
                  {activeStep.step_kind && activeStep.step_kind !== 'standard' && showClassicUploader && (
                    <div style={{ marginBottom: 10 }}>
                      <button
                        type="button"
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        onClick={() => setShowClassicUploader(false)}
                      >
                        ← Back to Guided Step
                      </button>
                    </div>
                  )}
                  <div className="ds-proof-step-heading">
                    <div className="ds-spacer-between" style={{ marginBottom: 4 }}>
                      <span className="ds-meta-line">
                        Step {activeStepIndex + 1} of {sprint.steps.length}
                        {activeStep.suggested_minutes ? ` · ~${activeStep.suggested_minutes} min` : ''}
                      </span>
                      {renderStepStatus(activeStep, sprint.verification_mode)}
                    </div>
                    <div style={{ fontSize: '0.96rem', fontWeight: 700, color: '#EDF3F0', lineHeight: 1.42 }}>
                      {activeStep.text}
                    </div>
                  </div>

                  {/* Embedded deliverable section right on Focus Sprint page (zero tab switching!) */}
                  {activeStep.source_excerpt && (
                    <div className="ds-pack-card">
                      <div className="ds-spacer-between" style={{ marginBottom: 8 }}>
                        <span className="ds-lesson-kicker">
                          <FileText size={13} /> From {activeStep.source_filename || 'Generated Pack'}
                        </span>
                        <button
                          type="button"
                          className="ds-btn ds-btn-secondary ds-btn-sm"
                          onClick={() => setRightTab('pack')}
                        >
                          Open Full Pack
                        </button>
                      </div>
                      <StudyPackMarkdown
                        markdown={activeStep.source_excerpt}
                        storageKey={`ds_pack_${sprint.sprint_id}_${activeStep.id}`}
                      />
                      {sprint.verification_mode !== 'strict' && (
                        <div style={{ marginTop: 12 }}>
                          <button
                            type="button"
                            className="ds-btn ds-btn-primary ds-btn-sm"
                            disabled={busy}
                            onClick={async () => {
                              await onToggleStep(activeStep.id, true);
                              const next = sprint.steps[activeStepIndex + 1];
                              if (next) setSelectedStepId(next.id);
                            }}
                          >
                            <CheckCircle2 size={14} />{' '}
                            {activeStepIndex + 1 < sprint.steps.length
                              ? `Mark Step ${activeStepIndex + 1} Done & Next →`
                              : `Mark Step ${activeStepIndex + 1} Done`}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Teach-Only Step Lesson Card */}
                  {!activeStep.source_excerpt && (activeStep.how_to_do_it?.length || activeStep.why_it_matters || activeStep.proof_to_submit) && (
                    <div className={`ds-lesson-card ${isProctoredLockdown ? 'ds-proctor-lesson-lock' : ''}`}>
                      <div className="ds-spacer-between" style={{ marginBottom: 6 }}>
                        <span className="ds-lesson-kicker">
                          <BookOpen size={13} /> Step {activeStepIndex + 1} Guide — Learn &amp; Do It Yourself
                        </span>
                        <span className="ds-meta-line" style={{ fontSize: '0.7rem' }}>
                          Teach-only · AI won&apos;t do it for you
                        </span>
                      </div>

                      {activeStep.why_it_matters && (
                        <div className="ds-lesson-why">{activeStep.why_it_matters}</div>
                      )}

                      {activeStep.how_to_do_it && activeStep.how_to_do_it.length > 0 && (
                        <ol className="ds-lesson-list">
                          {activeStep.how_to_do_it.map((line, i) => (
                            <li key={i}>{line}</li>
                          ))}
                        </ol>
                      )}

                      {activeStep.example_hint && (
                        <div className="ds-lesson-hint">
                          <Lightbulb size={13} style={{ flexShrink: 0, marginTop: 2, color: '#FCD34D' }} />
                          <span>
                            <strong>Hint:</strong> {activeStep.example_hint}
                          </span>
                        </div>
                      )}

                      {activeStep.proof_to_submit && (
                        <div className="ds-lesson-proof-req">
                          <strong>Submit to unlock Step {activeStepIndex + 2 <= sprint.steps.length ? activeStepIndex + 2 : 'Finish'}:</strong>{' '}
                          {activeStep.proof_to_submit}
                        </div>
                      )}

                      <SpeechTranslateBar
                        compact
                        text={[
                          `Step ${activeStepIndex + 1}: ${activeStep.text}.`,
                          activeStep.why_it_matters || '',
                          ...(activeStep.how_to_do_it || []),
                          activeStep.proof_to_submit ? `To unlock the next step, submit: ${activeStep.proof_to_submit}` : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      />
                    </div>
                  )}

                  {!api_status.configured && (
                    <div className="ds-alert ds-alert-warning" style={{ fontSize: '0.8rem' }}>
                      Strict local evidence check is active: empty or filler claims are rejected until you attach a photo, file, link, or substantive voice/written note. Add <strong>SARVAM_API_KEY</strong> on the server to upgrade to full Sarvam AI vision verification.
                    </div>
                  )}

                  {proofError && (
                    <div className="ds-alert ds-alert-error" style={{ fontSize: '0.82rem' }}>
                      {proofError}
                    </div>
                  )}

                  <div
                    className={`ds-proof-composer ${dragging ? 'dragging' : ''}`}
                    onPaste={handlePaste}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={handleDrop}
                  >
                    <textarea
                      className="ds-proof-textarea"
                      placeholder="Write notes, paste answers or code snippets, or press Ctrl/Cmd+V to paste a screenshot..."
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      disabled={verifying}
                    />

                    {/* Attached preview chips */}
                    {(images.length > 0 || docs.length > 0 || urls.length > 0) && (
                      <div className="ds-thumb-list">
                        {images.map((img) => (
                          <div key={img.id} className="ds-thumb-chip">
                            <img src={img.preview_url} alt={img.name} className="ds-thumb-img" />
                            <div style={{ minWidth: 0 }}>
                              <div className="ds-thumb-name">{img.name}</div>
                              <div className="ds-meta-line" style={{ fontSize: '0.7rem' }}>
                                {formatKb(img.size_bytes)}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="ds-icon-btn"
                              aria-label={`Remove ${img.name}`}
                              onClick={() => setImages((prev) => prev.filter((x) => x.id !== img.id))}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ))}
                        {docs.map((doc) => (
                          <div key={doc.id} className="ds-thumb-chip">
                            <FileText size={16} color="#FF733E" />
                            <div style={{ minWidth: 0 }}>
                              <div className="ds-thumb-name">{doc.name}</div>
                              <div className="ds-meta-line" style={{ fontSize: '0.7rem' }}>
                                {formatKb(doc.size_bytes)}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="ds-icon-btn"
                              aria-label={`Remove ${doc.name}`}
                              onClick={() => setDocs((prev) => prev.filter((x) => x.id !== doc.id))}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ))}
                        {urls.map((u) => (
                          <div key={u} className="ds-thumb-chip">
                            <Link2 size={14} color="#38BDF8" />
                            <span className="ds-thumb-name">{u}</span>
                            <button
                              type="button"
                              className="ds-icon-btn"
                              aria-label={`Remove ${u}`}
                              onClick={() => setUrls((prev) => prev.filter((x) => x !== u))}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {proofVoice.recordingTarget === 'step_proof' && (
                      <div className="ds-rec-indicator" style={{ margin: '8px 0' }}>
                        <span className="ds-rec-dot" />
                        <span>
                          {proofVoice.interimText
                            ? `Hearing: “${proofVoice.interimText}”`
                            : 'Listening — speak your evidence clearly, then tap Stop'}
                        </span>
                      </div>
                    )}

                    <div className="ds-proof-toolbar ds-proof-toolbar-mobile">
                      <input
                        ref={cameraInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        hidden
                        onChange={async (e) => {
                          settleProofPickerGrace(4000);
                          if (e.target.files) await ingestFiles(e.target.files);
                          e.target.value = '';
                        }}
                      />
                      <input
                        ref={imageInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        multiple
                        hidden
                        onChange={async (e) => {
                          settleProofPickerGrace(4000);
                          if (e.target.files) await ingestFiles(e.target.files);
                          e.target.value = '';
                        }}
                      />
                      <input
                        ref={docInputRef}
                        type="file"
                        accept=".pdf,.txt,.md,.markdown,.csv,.json,.ts,.tsx,.js,.jsx,.py,.sql,.html,.css"
                        multiple
                        hidden
                        onChange={async (e) => {
                          settleProofPickerGrace(4000);
                          if (e.target.files) await ingestFiles(e.target.files);
                          e.target.value = '';
                        }}
                      />
                      <div className="ds-proof-actions-grid">
                        <button
                          type="button"
                          className="ds-btn ds-btn-secondary ds-proof-action-btn"
                          disabled={verifying || images.length >= MAX_IMAGES}
                          onClick={() => {
                            startProofGrace('camera');
                            cameraInputRef.current?.click();
                          }}
                        >
                          <Camera size={15} color="#FF733E" /> Take Photo
                        </button>
                        <button
                          type="button"
                          className={`ds-btn ds-proof-action-btn ${
                            proofVoice.recordingTarget === 'step_proof' ? 'ds-btn-danger' : 'ds-btn-secondary'
                          }`}
                          disabled={verifying || proofVoice.transcribingTarget === 'step_proof'}
                          onClick={() => {
                            setProofError('');
                            if (proofVoice.recordingTarget === 'step_proof') {
                              settleProofPickerGrace(2500);
                            } else {
                              startProofGrace('voice');
                            }
                            void proofVoice.toggle('step_proof', (txt) => {
                              setNoteText((prev) => (prev.trim() ? `${prev.trim()} ${txt}` : txt));
                              settleProofPickerGrace(2000);
                            });
                          }}
                        >
                          {proofVoice.transcribingTarget === 'step_proof' ? (
                            <Loader2 size={15} className="ds-spin" />
                          ) : proofVoice.recordingTarget === 'step_proof' ? (
                            <MicOff size={15} />
                          ) : (
                            <Mic size={15} color="#2DD48A" />
                          )}
                          {proofVoice.recordingTarget === 'step_proof'
                            ? 'Stop Mic'
                            : proofVoice.transcribingTarget === 'step_proof'
                              ? 'Transcribing…'
                              : 'Voice Note'}
                        </button>
                        <button
                          type="button"
                          className="ds-btn ds-btn-secondary ds-proof-action-btn"
                          disabled={verifying || images.length >= MAX_IMAGES}
                          onClick={() => {
                            startProofGrace('gallery');
                            imageInputRef.current?.click();
                          }}
                        >
                          <ImageIcon size={15} /> Gallery / Shot
                        </button>
                        <button
                          type="button"
                          className="ds-btn ds-btn-secondary ds-proof-action-btn"
                          disabled={verifying || docs.length >= MAX_DOCS}
                          onClick={() => {
                            startProofGrace('file');
                            docInputRef.current?.click();
                          }}
                        >
                          <FileText size={15} /> File / PDF
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* URL reference input */}
                  <div className="ds-url-row">
                    <input
                      className="ds-input ds-url-input"
                      placeholder="Optional reference link (https://...)"
                      value={urlInput}
                      disabled={verifying}
                      onChange={(e) => setUrlInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddUrl();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ds-btn ds-btn-secondary ds-btn-sm ds-url-add-btn"
                      disabled={verifying || !urlInput.trim()}
                      onClick={handleAddUrl}
                    >
                      <Link2 size={13} /> Add
                    </button>
                  </div>

                  <div className="ds-proof-submit-row">
                    <span className="ds-meta-line" style={{ fontSize: '0.73rem' }}>
                      {images.length > 0 || docs.length > 0
                        ? `${formatKb(currentTotalBytes)} / 10 MB attached`
                        : 'Attach a photo, voice note, file, or link to unlock next step'}
                    </span>
                    <button
                      type="button"
                      className="ds-btn ds-btn-primary ds-verify-submit-btn"
                      disabled={verifying || busy || !hasAnyDraftProof}
                      onClick={handleSubmitProof}
                    >
                      {verifying ? (
                        <>
                          <Loader2 size={15} className="ds-spin" /> {verifyingLabel}
                        </>
                      ) : (
                        <>
                          <ShieldCheck size={16} /> Verify Evidence &amp; Unlock Next Step
                        </>
                      )}
                    </button>
                  </div>

                  {/* Latest Verdict */}
                  {latestAttempt && (
                    <div className="ds-verdict">
                      <div className="ds-spacer-between">
                        {renderVerdictBadge(latestAttempt.verdict)}
                        <span className="ds-meta-line" style={{ fontSize: '0.72rem' }}>
                          {latestAttempt.model_used} · {new Date(latestAttempt.submitted_at).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="ds-verdict-summary">{latestAttempt.summary}</div>

                      <SpeechTranslateBar
                        compact
                        text={`${latestAttempt.summary} ${latestAttempt.observed_evidence} ${
                          latestAttempt.verdict !== 'verified' ? latestAttempt.retry_guidance : ''
                        }`}
                      />

                      <div className="ds-verdict-section-label">Observed Evidence</div>
                      <p className="ds-verdict-copy">{latestAttempt.observed_evidence}</p>

                      {latestAttempt.inspected_urls && latestAttempt.inspected_urls.length > 0 && (
                        <>
                          <div className="ds-verdict-section-label">Checked Links &amp; GitHub</div>
                          <div className="ds-url-check-list">
                            {latestAttempt.inspected_urls.map((u) => {
                              const isGh = u.kind.startsWith('github_');
                              return (
                                <div key={u.url} className="ds-url-check-row">
                                  {isGh ? (
                                    <GitBranch size={13} color={u.accessible ? '#2DD48A' : '#FCD34D'} />
                                  ) : (
                                    <Globe size={13} color={u.accessible ? '#38BDF8' : '#FCD34D'} />
                                  )}
                                  <div style={{ minWidth: 0, flex: 1 }}>
                                    <div
                                      style={{
                                        color: '#CAD6D0',
                                        fontWeight: 600,
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {u.title || u.url}
                                    </div>
                                    <div className="ds-meta-line" style={{ fontSize: '0.72rem' }}>
                                      {u.accessible ? 'Inspected public link' : u.note || 'Could not inspect directly'}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </>
                      )}

                      {latestAttempt.missing_requirements.length > 0 && (
                        <>
                          <div className="ds-verdict-section-label">Missing Requirements</div>
                          <ul className="ds-verdict-list">
                            {latestAttempt.missing_requirements.map((gap, i) => (
                              <li key={i}>{gap}</li>
                            ))}
                          </ul>
                        </>
                      )}

                      {latestAttempt.verdict !== 'verified' ? (
                        <>
                          <div className="ds-verdict-section-label">Next Retry Hint</div>
                          <p className="ds-verdict-copy" style={{ color: '#CAD6D0' }}>
                            {latestAttempt.retry_guidance}
                          </p>
                          {(activeStep.proof_attempts?.length || 0) >= 2 && (
                            <div style={{ marginTop: 12 }}>
                              <button
                                type="button"
                                className="ds-btn ds-btn-secondary ds-btn-sm"
                                disabled={shrinking || busy || verifying}
                                onClick={handleCreateMicroStep}
                              >
                                {shrinking ? (
                                  <>
                                    <Loader2 size={13} className="ds-spin" /> Shrinking step…
                                  </>
                                ) : (
                                  <>
                                    <Minimize2 size={13} /> Stuck after 2 attempts? Shrink to 2-Minute Micro-Step
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </>
                      ) : (
                        nextUnverifiedStep && (
                          <div style={{ marginTop: 12 }}>
                            <div className="ds-alert ds-alert-success" style={{ marginBottom: 8, fontSize: '0.82rem' }}>
                              Step {activeStepIndex + 1} verified — the next step is now unlocked.
                            </div>
                            <button
                              type="button"
                              className="ds-btn ds-btn-success ds-btn-sm"
                              onClick={() => setSelectedStepId(nextUnverifiedStep.id)}
                            >
                              Continue to Next Step <ArrowRight size={13} />
                            </button>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  {/* Collapsible Attempt History */}
                  {earlierAttempts.length > 0 && (
                    <div>
                      <button
                        type="button"
                        className="ds-attempt-toggle"
                        onClick={() => setShowHistory((v) => !v)}
                      >
                        <span>Earlier Attempts ({earlierAttempts.length})</span>
                        {showHistory ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                      {showHistory && (
                        <div style={{ marginTop: 4 }}>
                          {earlierAttempts.map((att) => (
                            <div key={att.attempt_id} className="ds-attempt-row">
                              <div className="ds-spacer-between" style={{ marginBottom: 4 }}>
                                {renderVerdictBadge(att.verdict)}
                                <span className="ds-meta-line" style={{ fontSize: '0.71rem' }}>
                                  {att.model_used} · {new Date(att.submitted_at).toLocaleTimeString()}
                                </span>
                              </div>
                              <div style={{ color: '#A8BBB2', lineHeight: 1.45 }}>{att.summary}</div>
                              {att.missing_requirements.length > 0 && (
                                <div className="ds-meta-line" style={{ color: '#FCD34D', marginTop: 4 }}>
                                  Gaps: {att.missing_requirements.join(' · ')}
                                </div>
                              )}
                              {att.attachments.some((a) => a.thumbnail_data_url || a.excerpt) && (
                                <div className="ds-thumb-list" style={{ marginTop: 6 }}>
                                  {att.attachments.map((a) =>
                                    a.thumbnail_data_url ? (
                                      <img
                                        key={a.id}
                                        src={a.thumbnail_data_url}
                                        alt={a.name}
                                        className="ds-thumb-img"
                                        title={a.name}
                                      />
                                    ) : a.excerpt ? (
                                      <span key={a.id} className="ds-meta-line">
                                        {a.name}: &ldquo;{a.excerpt.slice(0, 70)}…&rdquo;
                                      </span>
                                    ) : null
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                )
              )}

              {rightTab === 'pack' && sprintDeliverables.length > 0 && (
                <div>
                  <div className="ds-spacer-between" style={{ marginBottom: 10 }}>
                    <div>
                      <div className="ds-lesson-kicker" style={{ marginBottom: 2 }}>
                        <BookOpen size={13} /> In-Page Study Pack
                      </div>
                      <div className="ds-meta-line" style={{ fontSize: '0.75rem' }}>
                        Read &amp; check off items right here — no need to switch tabs or download.
                      </div>
                    </div>
                  </div>
                  {sprintDeliverables.length > 1 && (
                    <div className="ds-pack-tabs">
                      {sprintDeliverables.map((doc, idx) => (
                        <button
                          key={doc.artifact_id}
                          type="button"
                          className={`ds-btn ds-btn-sm ${idx === selectedPackIdx ? 'ds-btn-primary' : 'ds-btn-secondary'}`}
                          onClick={() => setSelectedPackIdx(idx)}
                        >
                          <FileText size={12} /> {doc.filename}
                        </button>
                      ))}
                    </div>
                  )}
                  {activeDeliverable && (
                    <div className="ds-pack-card" style={{ maxHeight: 540, overflowY: 'auto' }}>
                      <div className="ds-spacer-between" style={{ marginBottom: 8 }}>
                        <strong style={{ color: '#EDF3F0', fontSize: '0.9rem' }}>
                          {activeDeliverable.title}
                        </strong>
                        <span className="ds-mono" style={{ fontSize: '0.7rem', color: '#8FA69B' }}>
                          {activeDeliverable.filename}
                        </span>
                      </div>
                      <StudyPackMarkdown
                        markdown={activeDeliverable.content_markdown}
                        storageKey={`ds_fullpack_${sprint.sprint_id}_${activeDeliverable.artifact_id}`}
                      />
                    </div>
                  )}
                </div>
              )}

              {rightTab === 'coach' && (
                <div>
                  {activeStep && (
                    <div className="ds-meta-line" style={{ marginBottom: 8 }}>
                      Coaching on Step {activeStepIndex + 1}: {activeStep.text}
                    </div>
                  )}
                  <div className="ds-chat-wrap">
                    {sprint.coach_messages.length === 0 ? (
                      <div className="ds-chat-ai">
                        <div className="ds-chat-role">Teacher Coach</div>
                        I&apos;m here to teach — never to do the work for you. Ask me to explain the current step more simply, give you a structural hint, or tell you what real outcome unlocks the next step.
                      </div>
                    ) : (
                      sprint.coach_messages.map((m) => (
                        <div key={m.id} className={m.role === 'user' ? 'ds-chat-user' : 'ds-chat-ai'}>
                          <div className="ds-chat-role">{m.role === 'user' ? 'You' : 'Coach'}</div>
                          <div>{m.content}</div>
                          {m.role === 'assistant' && (
                            <SpeechTranslateBar compact text={m.content} />
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  <div className="ds-row" style={{ marginBottom: 10 }}>
                    {COACH_CHIPS.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        className="ds-btn ds-btn-secondary ds-btn-sm"
                        disabled={busy}
                        onClick={() => onSendCoach(chip, activeStep?.id)}
                      >
                        {chip}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="ds-input"
                      placeholder="Tell the coach where you're at..."
                      value={coachInput}
                      onChange={(e) => setCoachInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && coachInput.trim()) {
                          void onSendCoach(coachInput.trim(), activeStep?.id);
                          setCoachInput('');
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ds-btn ds-btn-primary"
                      disabled={busy || !coachInput.trim()}
                      onClick={async () => {
                        const msg = coachInput.trim();
                        setCoachInput('');
                        await onSendCoach(msg, activeStep?.id);
                      }}
                    >
                      <Send size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {showReceipt && (
        <SprintReceiptModal receipt={receiptData} onClose={() => setShowReceipt(false)} />
      )}
    </div>
  );

  const overlays = (
    <>
      {/* Integrity Log Slide-Over Drawer */}
      {showLogDrawer && (
        <div className="ds-proctor-drawer-backdrop" onClick={() => setShowLogDrawer(false)}>
          <div className="ds-proctor-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="ds-spacer-between" style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ScrollText size={16} color="#FF733E" />
                <h3 className="ds-card-title" style={{ margin: 0 }}>
                  Proctor Integrity Log
                </h3>
              </div>
              <button type="button" className="ds-icon-btn" onClick={() => setShowLogDrawer(false)} aria-label="Close log">
                <X size={16} />
              </button>
            </div>

            <div className="ds-meta-line" style={{ marginBottom: 12 }}>
              Score:{' '}
              <strong style={{ color: integrityScore >= 80 ? '#2DD48A' : integrityScore >= 60 ? '#FCD34D' : '#FCA5A5' }}>
                {integrityScore}%
              </strong>{' '}
              · Warnings: {violationCount}/{maxAllowedWarnings}
              {sprint.proctor_flagged ? ' · Flagged' : ''}
            </div>

            <div style={{ display: 'grid', gap: 8 }}>
              {proctorEvents.length === 0 ? (
                <div className="ds-muted" style={{ fontSize: '0.82rem' }}>
                  Clean session — no events recorded yet.
                </div>
              ) : (
                proctorEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className={`ds-proctor-log-row ${
                      ev.severity === 'critical' ? 'critical' : ev.severity === 'warning' ? 'warning' : ''
                    }`}
                  >
                    <div className="ds-spacer-between" style={{ marginBottom: 3 }}>
                      <strong style={{ color: '#EDF3F0', fontSize: '0.76rem' }}>
                        {ev.type.replace(/_/g, ' ').toUpperCase()}
                      </strong>
                      <span className="ds-meta-line" style={{ fontSize: '0.7rem' }}>
                        {ev.penalty > 0 ? `-${ev.penalty} pts · ` : ''}
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <div style={{ color: '#A8BBB2', lineHeight: 1.4 }}>{ev.message}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Auto-Pause Violation Limit Modal */}
      {isProctoredLockdown && sprint.proctor_pause_reason && (
        <div className="ds-proctor-overlay">
          <div className="ds-proctor-overlay-card critical">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#FCA5A5', marginBottom: 8 }}>
              <ShieldAlert size={20} />
              <strong style={{ fontSize: '1rem' }}>Session Auto-Paused by Proctor</strong>
            </div>
            <p className="ds-card-body" style={{ margin: '0 0 12px 0' }}>
              {sprint.proctor_pause_reason}
            </p>
            <div className="ds-meta-line" style={{ marginBottom: 16 }}>
              Integrity Score: <strong style={{ color: '#FCA5A5' }}>{integrityScore}%</strong> · Warnings:{' '}
              {violationCount}/{maxAllowedWarnings}
            </div>
            <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="ds-btn ds-btn-danger ds-btn-sm" onClick={() => void handleConfirmEndEarly()}>
                End Early &amp; Reflect
              </button>
              <button
                type="button"
                className="ds-btn ds-btn-primary ds-btn-sm"
                onClick={async () => {
                  await onProctorEvent({
                    type: 'violation_acknowledged',
                    message: 'User acknowledged warning limit pause and resumed.',
                  });
                  await handleResumeProctored();
                }}
              >
                Acknowledge &amp; Resume
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Exit Gate (only if fullscreen succeeded earlier) */}
      {showFullscreenGate && (
        <div className="ds-proctor-overlay">
          <div className="ds-proctor-overlay-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#FCD34D', marginBottom: 8 }}>
              <Maximize2 size={18} />
              <strong style={{ fontSize: '0.98rem' }}>Fullscreen Exited</strong>
            </div>
            <p className="ds-card-body" style={{ margin: '0 0 14px 0' }}>
              You left fullscreen during a proctored sprint. This warning was recorded in your Integrity Log. Return to fullscreen to continue.
            </p>
            <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => void onTimerAction('pause')}>
                Pause Sprint
              </button>
              <button type="button" className="ds-btn ds-btn-primary ds-btn-sm" onClick={() => void tryEnterFullscreen()}>
                <Maximize2 size={13} /> Re-enter Fullscreen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Exit Confirmation Modal */}
      {showExitConfirm && (
        <div className="ds-proctor-overlay" onClick={() => setShowExitConfirm(false)}>
          <div className="ds-proctor-overlay-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#EDF3F0', marginBottom: 8 }}>
              <Flag size={18} color="#FCD34D" />
              <strong style={{ fontSize: '0.98rem' }}>Exit Proctored Session?</strong>
            </div>
            <p className="ds-card-body" style={{ margin: '0 0 12px 0' }}>
              Ending early stops monitoring and takes you to Sprint Reflection. Your current integrity score ({integrityScore}%) and verified steps ({verifiedCount}/{sprint.steps.length}) will be saved honestly.
            </p>
            <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="ds-btn ds-btn-secondary ds-btn-sm" onClick={() => setShowExitConfirm(false)}>
                Keep Focusing
              </button>
              <button type="button" className="ds-btn ds-btn-danger ds-btn-sm" onClick={() => void handleConfirmEndEarly()}>
                End &amp; Reflect
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Calm Interruption & Recovery Modal (reason optional, progress preserved) */}
      {showInterruptModal && (
        <div className="ds-proctor-overlay" onClick={() => setShowInterruptModal(false)}>
          <div
            className="ds-proctor-overlay-card"
            style={{ maxWidth: 520, width: '92vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ds-spacer-between" style={{ marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#2DD48A' }}>
                <LifeBuoy size={18} />
                <strong style={{ fontSize: '0.98rem' }}>
                  {interruptRecs ? 'Your Recovery Options' : 'Pause & Save Progress'}
                </strong>
              </div>
              <button
                type="button"
                className="ds-icon-btn"
                aria-label="Close interruption dialog"
                onClick={() => setShowInterruptModal(false)}
              >
                <X size={16} />
              </button>
            </div>

            {!interruptRecs ? (
              <>
                <p className="ds-card-body" style={{ margin: '0 0 8px 0', fontSize: '0.84rem' }}>
                  Your progress is completely safe ({completedCount}/{sprint.steps.length} steps completed, {verifiedCount} verified). If you&apos;d like, pick what interrupted you so we can suggest the easiest way back in.
                </p>

                <div className="ds-reason-grid">
                  {INTERRUPTION_REASONS.map((r) => (
                    <button
                      key={r.value}
                      type="button"
                      className={`ds-reason-chip ${interruptReason === r.value ? 'selected' : ''}`}
                      onClick={() => setInterruptReason((prev) => (prev === r.value ? null : r.value))}
                    >
                      <span style={{ fontWeight: 600, fontSize: '0.81rem' }}>{r.label}</span>
                      <span className="ds-muted" style={{ fontSize: '0.71rem' }}>{r.hint}</span>
                    </button>
                  ))}
                </div>

                <textarea
                  className="ds-textarea"
                  style={{ minHeight: 62, marginTop: 6 }}
                  placeholder="Optional note (what happened or where you stopped)..."
                  value={interruptNote}
                  onChange={(e) => setInterruptNote(e.target.value)}
                />

                <div className="ds-row" style={{ justifyContent: 'flex-end', marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    onClick={() => setShowInterruptModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="ds-btn ds-btn-secondary ds-btn-sm"
                    disabled={interruptBusy}
                    onClick={async () => {
                      setInterruptBusy(true);
                      try {
                        const recs = await onInterruptSprint({
                          reason: interruptReason,
                          note: interruptNote,
                          end_session: false,
                        });
                        setInterruptRecs(recs);
                      } finally {
                        setInterruptBusy(false);
                      }
                    }}
                  >
                    {interruptBusy ? <Loader2 size={13} className="ds-spin" /> : null}
                    {interruptReason ? 'Save Pause & Get Options' : 'Skip Reason & Pause'}
                  </button>
                  <button
                    type="button"
                    className="ds-btn ds-btn-primary ds-btn-sm"
                    disabled={interruptBusy}
                    onClick={async () => {
                      setInterruptBusy(true);
                      try {
                        stopCameraStream();
                        await exitFullscreenSafely();
                        const recs = await onInterruptSprint({
                          reason: interruptReason,
                          note: interruptNote,
                          end_session: true,
                        });
                        setInterruptRecs(recs);
                      } finally {
                        setInterruptBusy(false);
                      }
                    }}
                  >
                    Save &amp; End for Now
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="ds-muted" style={{ fontSize: '0.82rem', margin: '0 0 10px 0' }}>
                  Session saved safely. Pick whichever recovery step feels easiest right now:
                </p>
                <div style={{ display: 'grid', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
                  {interruptRecs.map((rec) => (
                    <div key={rec.id} className="ds-rcv-rec">
                      <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#EDF3F0' }}>{rec.title}</div>
                      <div className="ds-muted" style={{ fontSize: '0.78rem', marginTop: 2 }}>{rec.description}</div>
                      <div style={{ fontSize: '0.77rem', color: '#2DD48A', marginTop: 3 }}>
                        Next step: {rec.smallest_next_action}
                      </div>
                    </div>
                  ))}
                  {interruptRecs.length === 0 && (
                    <div className="ds-muted" style={{ fontSize: '0.8rem' }}>
                      Progress saved in your workspace. Resume whenever you are ready.
                    </div>
                  )}
                </div>
                <div className="ds-row" style={{ justifyContent: 'flex-end', marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
                  {sprint.timer_status === 'paused' && (
                    <button
                      type="button"
                      className="ds-btn ds-btn-secondary ds-btn-sm"
                      onClick={() => {
                        setShowInterruptModal(false);
                        void handleResumeProctored();
                      }}
                    >
                      <Play size={13} /> Resume This Sprint
                    </button>
                  )}
                  <button
                    type="button"
                    className="ds-btn ds-btn-primary ds-btn-sm"
                    onClick={() => {
                      setShowInterruptModal(false);
                      onOpenRecoveryCenter();
                    }}
                  >
                    <LifeBuoy size={13} /> Open Recovery Center
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );

  if (!isProctoredLockdown) {
    const showScreenCompanion = !sprint.proctor_enabled && !sprint.awaiting_reflection;
    return (
      <div className={showScreenCompanion ? 'ds-has-companion-dock' : ''}>
        {workspaceBody}
        {showScreenCompanion && (
          <ScreenCompanionPanel
            sprint={sprint}
            activeStep={activeStep}
            activeStepIndex={activeStepIndex}
            remainingSec={remainingSec}
            apiConfigured={api_status.configured}
            onAnalyzeFrame={onAnalyzeScreenGuide}
            onSubmitScreenAsProof={async (frame) => {
              if (!activeStep) return;
              await onVerifyStep(activeStep.id, {
                note_text: noteText.trim() || `Live screen capture submitted for Step ${activeStepIndex + 1}.`,
                urls: [],
                images: [frame],
                documents: [],
              });
              setNoteText('');
            }}
          />
        )}
        {overlays}
      </div>
    );
  }

  const proctorShell = (
    <div className={`ds-proctor-shell ${proctorStateClass}`}>
      <header className="ds-proctor-topbar">
        <div className="ds-proctor-row-main">
          <div className="ds-proctor-brand">
            <span
              className={`ds-proctor-seal ${
                proctorStateClass === 'state-alert' ? 'alert' : proctorStateClass === 'state-warn' ? 'warn' : ''
              }`}
            >
              <span className="ds-proctor-pulse" />
              <span className="ds-proctor-seal-long">Proctored</span>
              <span className="ds-proctor-seal-short">Lock</span>
            </span>
            <span className="ds-proctor-task-title" title={sprint.task_name}>
              {sprint.task_name}
            </span>
          </div>

          <div className="ds-proctor-main-right">
            <span className="ds-proctor-clock">{formatMmSs(remainingSec)}</span>
            <button
              type="button"
              className="ds-btn ds-btn-danger ds-btn-sm ds-proctor-exit-btn"
              onClick={() => setShowExitConfirm(true)}
            >
              <Flag size={13} /> Exit
            </button>
          </div>
        </div>

        <div className="ds-proctor-controls ds-proctor-row-meta">
          <span
            className="ds-proctor-metric"
            style={{ color: integrityScore >= 80 ? '#2DD48A' : integrityScore >= 60 ? '#FCD34D' : '#FCA5A5' }}
            title="Live server-calculated Integrity Score"
          >
            <ShieldCheck size={13} /> {integrityScore}%
          </span>

          <span
            className="ds-proctor-metric"
            style={{ color: violationCount >= maxAllowedWarnings ? '#FCA5A5' : violationCount > 0 ? '#FCD34D' : '#A8BBB2' }}
            title="Focus warnings logged"
          >
            <Eye size={13} /> {violationCount}/{maxAllowedWarnings}
          </span>

          {sprint.proctor_config?.enable_camera && (
            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-btn-sm ds-proctor-util-btn"
              title={camError || 'Toggle local camera monitor'}
              onClick={() => {
                if (camStatus === 'active') {
                  setCamMinimized((m) => !m);
                } else {
                  setCamMinimized(false);
                  void startCameraStream('sprint');
                }
              }}
            >
              {camStatus === 'active' ? <Camera size={13} color="#2DD48A" /> : <CameraOff size={13} color="#8FA69B" />}
              <span>{camStatus === 'active' ? (camMinimized ? 'Show Cam' : 'Cam') : 'Cam Off'}</span>
            </button>
          )}

          <button
            type="button"
            className="ds-btn ds-btn-secondary ds-btn-sm ds-proctor-util-btn"
            onClick={() => void tryEnterFullscreen()}
            title={fullscreenSupported ? 'Enter or lock fullscreen' : 'Fullscreen unavailable inside preview iframe'}
          >
            <Maximize2 size={13} />
            <span className="ds-tab-label-long">{isFullscreen ? 'Locked' : 'Fullscreen'}</span>
            <span className="ds-tab-label-short">{isFullscreen ? 'FS' : 'Full'}</span>
          </button>

          <button
            type="button"
            className="ds-btn ds-btn-secondary ds-btn-sm ds-proctor-util-btn"
            onClick={() => setShowLogDrawer(true)}
          >
            <ScrollText size={13} /> Log ({proctorEvents.length})
          </button>
        </div>
      </header>

      <div className="ds-proctor-body">
        <div className="ds-proctor-inner">{workspaceBody}</div>
      </div>

      {/* Floating Local Camera PiP (collapsible on mobile so it never covers action buttons) */}
      {sprint.proctor_config?.enable_camera && camStatus !== 'off' && (
        <div
          className={`ds-proctor-cam-pip ${
            camStatus === 'obstructed' || camStatus === 'denied' ? 'lost' : ''
          } ${camMinimized ? 'minimized' : ''}`}
        >
          {camStatus === 'active' || camStatus === 'obstructed' ? (
            <video ref={camVideoRef} autoPlay playsInline muted />
          ) : !camMinimized ? (
            <div style={{ padding: '14px 10px', fontSize: '0.72rem', color: '#FCA5A5', textAlign: 'center' }}>
              Camera unavailable
            </div>
          ) : null}
          <div className="ds-proctor-cam-bar">
            <button
              type="button"
              className="ds-proctor-cam-toggle"
              onClick={() => setCamMinimized((m) => !m)}
              aria-label={camMinimized ? 'Expand camera preview' : 'Minimize camera preview'}
            >
              <span className="ds-proctor-cam-dot" />
              <span>
                {camStatus === 'active'
                  ? camMinimized
                    ? 'CAM LIVE'
                    : 'LOCAL CAM'
                  : camStatus === 'obstructed'
                    ? 'OBSTRUCTED'
                    : 'CAM DENIED'}
              </span>
            </button>
            {!camMinimized && (
              <button
                type="button"
                className="ds-icon-btn"
                onClick={() => stopCameraStream()}
                aria-label="Turn off camera"
                style={{ color: 'inherit' }}
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      )}

      {overlays}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(proctorShell, document.body) : proctorShell;
}
