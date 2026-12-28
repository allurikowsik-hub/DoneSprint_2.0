import { useEffect, useRef, useState } from 'react';
import {
  Monitor,
  MonitorOff,
  Sparkles,
  ExternalLink,
  Minimize2,
  Maximize2,
  CheckCircle2,
  AlertTriangle,
  Compass,
  Loader2,
  Upload,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  ActiveSprint,
  ScreenGuideAlignment,
  ScreenGuideSuggestion,
  SprintStep,
} from '../shared/models.ts';
import { formatMmSs } from '../shared/presenters.ts';
import { SpeechTranslateBar } from './SpeechTranslateBar.tsx';

interface DocumentPiPApi {
  requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window>;
}

interface ScreenCompanionPanelProps {
  sprint: ActiveSprint;
  activeStep: SprintStep | undefined;
  activeStepIndex: number;
  remainingSec: number;
  apiConfigured: boolean;
  onAnalyzeFrame: (payload: {
    step_id?: string;
    image_base64: string;
    mime_type: 'image/jpeg' | 'image/png' | 'image/webp';
    trigger: 'auto_window_change' | 'manual_check' | 'snapshot_upload';
  }) => Promise<ScreenGuideSuggestion | null>;
  onSubmitScreenAsProof: (frame: {
    name: string;
    mime_type: 'image/jpeg';
    base64: string;
    size_bytes: number;
  }) => Promise<void>;
}

function getAlignmentMeta(alignment: ScreenGuideAlignment): {
  label: string;
  color: string;
  bg: string;
} {
  if (alignment === 'ready_to_verify') {
    return { label: 'Ready to Verify', color: '#2DD48A', bg: 'rgba(45, 212, 138, 0.16)' };
  }
  if (alignment === 'off_task') {
    return { label: 'Off Task', color: '#FCA5A5', bg: 'rgba(239, 68, 68, 0.14)' };
  }
  if (alignment === 'needs_adjustment') {
    return { label: 'Needs Adjustment', color: '#FCD34D', bg: 'rgba(245, 158, 11, 0.14)' };
  }
  return { label: 'On Track', color: '#7DD3FC', bg: 'rgba(56,189,248,0.16)' };
}

function computeFrameSignature(video: HTMLVideoElement, canvas: HTMLCanvasElement): Uint8Array | null {
  if (video.readyState < 2 || !video.videoWidth) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, 24, 16);
  const rgba = ctx.getImageData(0, 0, 24, 16).data;
  const sig = new Uint8Array(24 * 16);
  for (let i = 0; i < 24 * 16; i++) {
    const p = i * 4;
    sig[i] = Math.round((rgba[p] + rgba[p + 1] + rgba[p + 2]) / 3);
  }
  return sig;
}

function computeSignatureDiff(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.length;
}

function captureJpegBase64(video: HTMLVideoElement): { base64: string; bytes: number } | null {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const maxW = 960;
  const scale = Math.min(1, maxW / video.videoWidth);
  const w = Math.max(320, Math.round(video.videoWidth * scale));
  const h = Math.max(180, Math.round(video.videoHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return { base64, bytes: Math.round((base64.length * 3) / 4) };
}

function readImageAsBase64(file: File): Promise<{
  base64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read snapshot image.'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      const low = (file.type || '').toLowerCase();
      const mimeType: 'image/jpeg' | 'image/png' | 'image/webp' =
        low === 'image/png' ? 'image/png' : low === 'image/webp' ? 'image/webp' : 'image/jpeg';
      resolve({ base64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl, mimeType });
    };
    reader.readAsDataURL(file);
  });
}

export function ScreenCompanionPanel({
  sprint,
  activeStep,
  activeStepIndex,
  remainingSec,
  apiConfigured,
  onAnalyzeFrame,
  onSubmitScreenAsProof,
}: ScreenCompanionPanelProps) {
  const [expanded, setExpanded] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : false
  );
  const [sharing, setSharing] = useState(false);
  const [autoGuide, setAutoGuide] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [submittingProof, setSubmittingProof] = useState(false);
  const [error, setError] = useState('');
  const [showTrail, setShowTrail] = useState(false);
  const [pipOpen, setPipOpen] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastSigRef = useRef<Uint8Array | null>(null);
  const lastAutoCheckRef = useRef<number>(0);
  const analyzingRef = useRef(false);
  const pipWinRef = useRef<Window | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const pipSupported =
    typeof window !== 'undefined' &&
    'documentPictureInPicture' in window &&
    Boolean((window as unknown as { documentPictureInPicture?: DocumentPiPApi }).documentPictureInPicture?.requestWindow);

  const history = sprint.screen_guide_history || [];
  const latest = history[0] || null;
  const autoChecksUsed = history.filter((h) => h.trigger === 'auto_window_change').length;
  const MAX_AUTO_CHECKS = 20;
  const completedStepsCount = sprint.steps.filter((s) => s.is_completed).length;
  const progressPct =
    sprint.steps.length > 0 ? Math.round((completedStepsCount / sprint.steps.length) * 100) : 0;

  const stopScreenShare = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    lastSigRef.current = null;
    setSharing(false);
  };

  const closePip = () => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      pipWinRef.current.close();
    }
    pipWinRef.current = null;
    setPipOpen(false);
  };

  const runAnalysis = async (trigger: 'auto_window_change' | 'manual_check') => {
    if (analyzingRef.current) return;
    const video = videoRef.current;
    if (!video || !streamRef.current) return;
    const frame = captureJpegBase64(video);
    if (!frame) return;

    analyzingRef.current = true;
    setAnalyzing(true);
    setError('');
    try {
      await onAnalyzeFrame({
        step_id: activeStep?.id,
        image_base64: frame.base64,
        mime_type: 'image/jpeg',
        trigger,
      });
      lastAutoCheckRef.current = Date.now();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Screen analysis failed.');
    } finally {
      analyzingRef.current = false;
      setAnalyzing(false);
    }
  };

  const handleUseFrameAsProof = async () => {
    const video = videoRef.current;
    if (!video || !streamRef.current || submittingProof) return;
    const frame = captureJpegBase64(video);
    if (!frame) {
      setError('Could not capture a live screen frame yet. Wait a second and retry.');
      return;
    }
    setError('');
    setSubmittingProof(true);
    try {
      await onSubmitScreenAsProof({
        name: `live_screen_step_${activeStepIndex + 1}_${Date.now()}.jpg`,
        mime_type: 'image/jpeg',
        base64: frame.base64,
        size_bytes: frame.bytes,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify captured screen frame.');
    } finally {
      setSubmittingProof(false);
    }
  };

  const handleStartShare = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError('Live screen sharing is not supported in this browser. Use "Check Snapshot" below instead.');
      return;
    }
    setError('');
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      stopScreenShare();
      streamRef.current = stream;
      setSharing(true);
      setExpanded(true);

      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          stopScreenShare();
        };
      }

      window.setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => {});
        }
        window.setTimeout(() => {
          if (streamRef.current && apiConfigured) {
            void runAnalysis('manual_check');
          }
        }, 900);
      }, 150);
    } catch {
      setError(
        'Screen sharing was cancelled or blocked by the preview frame. Use "Check Snapshot" to test guidance with any screenshot.'
      );
      setSharing(false);
    }
  };

  const handleUploadSnapshot = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setAnalyzing(true);
    analyzingRef.current = true;
    try {
      const { base64, mimeType } = await readImageAsBase64(file);
      await onAnalyzeFrame({
        step_id: activeStep?.id,
        image_base64: base64,
        mime_type: mimeType,
        trigger: 'snapshot_upload',
      });
      setExpanded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not analyze uploaded snapshot.');
    } finally {
      analyzingRef.current = false;
      setAnalyzing(false);
    }
  };

  // Safe DOM sync for the floating OS Document Picture-in-Picture pop-up window
  const renderPipContent = (pipWin: Window) => {
    const doc = pipWin.document;
    let root = doc.getElementById('ds-pip-root');
    if (!root) {
      doc.body.style.margin = '0';
      doc.body.style.background = '#0D1110';
      doc.body.style.color = '#EDF3F0';
      doc.body.style.fontFamily = 'Inter, -apple-system, BlinkMacSystemFont, sans-serif';
      doc.body.style.padding = '14px';
      root = doc.createElement('div');
      root.id = 'ds-pip-root';
      doc.body.appendChild(root);
    }
    root.textContent = '';

    const header = doc.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(237, 243, 240, 0.13);';
    const title = doc.createElement('div');
    title.style.cssText = 'font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#FF733E;';
    title.textContent = sharing ? '● Live Screen Guide' : 'Screen Guide';
    const clock = doc.createElement('div');
    clock.style.cssText = 'font-family:monospace;font-size:13px;font-weight:700;color:#FF733E;';
    clock.textContent = formatMmSs(remainingSec);
    header.append(title, clock);
    root.appendChild(header);

    const stepCard = doc.createElement('div');
    stepCard.style.cssText = 'padding:10px 11px;border-radius:10px;background:rgba(26, 35, 32, 0.92);border:1px solid rgba(255, 115, 62, 0.34);margin-bottom:10px;';
    const stepLbl = doc.createElement('div');
    stepLbl.style.cssText = 'font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#8FA69B;margin-bottom:3px;';
    stepLbl.textContent = `Step ${activeStepIndex + 1} of ${sprint.steps.length}`;
    const stepTxt = doc.createElement('div');
    stepTxt.style.cssText = 'font-size:13px;font-weight:600;color:#EDF3F0;line-height:1.4;';
    stepTxt.textContent = activeStep?.text || 'Active step';
    stepCard.append(stepLbl, stepTxt);
    const barTrack = doc.createElement('div');
    barTrack.style.cssText = 'height:5px;border-radius:999px;background:rgba(20, 27, 24, 0.9);overflow:hidden;margin-top:8px;';
    const barFill = doc.createElement('div');
    barFill.style.cssText = `height:100%;width:${progressPct}%;background:linear-gradient(90deg,#FF733E,#2DD48A);border-radius:999px;`;
    barTrack.appendChild(barFill);
    stepCard.appendChild(barTrack);
    root.appendChild(stepCard);

    if (latest) {
      const meta = getAlignmentMeta(latest.alignment);
      const guideCard = doc.createElement('div');
      guideCard.style.cssText = 'padding:10px 11px;border-radius:10px;background:rgba(20, 27, 24, 0.92);border:1px solid rgba(237, 243, 240, 0.13);margin-bottom:10px;';
      const badgeRow = doc.createElement('div');
      badgeRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;';
      const badge = doc.createElement('span');
      badge.style.cssText = `font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px;color:${meta.color};background:${meta.bg};`;
      badge.textContent = meta.label;
      const ctxEl = doc.createElement('span');
      ctxEl.style.cssText = 'font-size:11px;color:#8FA69B;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      ctxEl.textContent = latest.detected_context;
      badgeRow.append(badge, ctxEl);
      const guideText = doc.createElement('div');
      guideText.style.cssText = 'font-size:12px;color:#CAD6D0;line-height:1.48;margin-bottom:7px;';
      guideText.textContent = latest.guidance;
      const nextAct = doc.createElement('div');
      nextAct.style.cssText = 'font-size:11px;color:#2DD48A;padding:6px 8px;border-radius:7px;background:rgba(45, 212, 138, 0.16);border:1px solid rgba(45, 212, 138, 0.16);';
      nextAct.textContent = `Next: ${latest.next_micro_action}`;
      guideCard.append(badgeRow, guideText, nextAct);
      root.appendChild(guideCard);
    } else {
      const empty = doc.createElement('div');
      empty.style.cssText = 'font-size:12px;color:#8FA69B;line-height:1.45;padding:10px 4px;';
      empty.textContent = sharing
        ? 'Watching for window changes. Click "Check Screen" for instant Teach-Only guidance.'
        : 'Share your screen in DoneSprint to receive live step-by-step guidance here.';
      root.appendChild(empty);
    }

    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;gap:7px;flex-wrap:wrap;margin-top:8px;';
    const mkBtn = (label: string, bg: string, fg: string, onClick: () => void, disabled = false) => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.disabled = disabled;
      btn.style.cssText = `flex:1;padding:7px 9px;border-radius:8px;border:1px solid rgba(237, 243, 240, 0.13);background:${bg};color:${fg};font-size:12px;font-weight:600;cursor:${disabled ? 'not-allowed' : 'pointer'};opacity:${disabled ? '0.55' : '1'};`;
      btn.onclick = onClick;
      return btn;
    };
    actions.append(
      mkBtn(
        analyzing ? 'Checking…' : 'Check Screen',
        'linear-gradient(135deg,#FF733E,#FF733E)',
        '#0D1110',
        () => void runAnalysis('manual_check'),
        !sharing || analyzing
      ),
      mkBtn(
        submittingProof ? 'Verifying…' : 'Use as Proof',
        'rgba(45, 212, 138, 0.16)',
        '#2DD48A',
        () => void handleUseFrameAsProof(),
        !sharing || submittingProof
      ),
      mkBtn(
        'Stop',
        'rgba(239, 68, 68, 0.14)',
        '#FCA5A5',
        () => {
          stopScreenShare();
          closePip();
        },
        !sharing
      )
    );
    root.appendChild(actions);
  };

  const handleTogglePip = async () => {
    if (pipOpen) {
      closePip();
      return;
    }
    const api = (window as unknown as { documentPictureInPicture?: DocumentPiPApi }).documentPictureInPicture;
    if (!api?.requestWindow) {
      setError('Always-on-top pop-out requires desktop Chrome or Edge. Use the docked right-side panel here instead.');
      return;
    }
    try {
      const win = await api.requestWindow({ width: 340, height: 420 });
      pipWinRef.current = win;
      setPipOpen(true);
      renderPipContent(win);
      win.addEventListener('pagehide', () => {
        pipWinRef.current = null;
        setPipOpen(false);
      });
    } catch {
      setError('Pop-out window was blocked by browser preview settings. The right-side panel stays active inside this page.');
    }
  };

  // Re-attach live stream to video element when panel expands
  useEffect(() => {
    if (expanded && sharing && streamRef.current && videoRef.current && videoRef.current.srcObject !== streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [expanded, sharing]);

  // Keep always-on-top PiP synced with live step, progress, guidance, and timer
  useEffect(() => {
    if (pipWinRef.current && !pipWinRef.current.closed) {
      renderPipContent(pipWinRef.current);
    }
  }, [remainingSec, activeStep?.id, activeStep?.text, latest?.id, sharing, analyzing, submittingProof, progressPct]);

  // Smart window-change detector (compares tiny 24x16 grayscale frames every 4s)
  useEffect(() => {
    if (!sharing || !autoGuide || !apiConfigured) return;
    if (!sigCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 24;
      c.height = 16;
      sigCanvasRef.current = c;
    }

    const id = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = sigCanvasRef.current;
      if (!video || !canvas || analyzingRef.current) return;
      const sig = computeFrameSignature(video, canvas);
      if (!sig) return;

      if (!lastSigRef.current) {
        lastSigRef.current = sig;
        return;
      }

      const diff = computeSignatureDiff(lastSigRef.current, sig);
      lastSigRef.current = sig;

      const sinceLastMs = Date.now() - lastAutoCheckRef.current;
      // Trigger automatically when user switches window/app/tab (visual jump > 16) with 10s cooldown
      if (diff >= 16 && sinceLastMs >= 10_000) {
        void runAnalysis('auto_window_change');
      }
    }, 4000);

    return () => window.clearInterval(id);
  }, [sharing, autoGuide, apiConfigured, activeStep?.id]);

  // Full cleanup on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (pipWinRef.current && !pipWinRef.current.closed) {
        pipWinRef.current.close();
      }
    };
  }, []);

  if (!expanded) {
    return (
      <button
        type="button"
        className={`ds-companion-pill ${sharing ? 'live' : ''}`}
        onClick={() => setExpanded(true)}
        aria-label="Open Screen Companion Guide"
      >
        <Compass size={15} />
        <span>{sharing ? 'Live Guide' : 'Screen Guide'}</span>
        {latest && (
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: getAlignmentMeta(latest.alignment).color,
            }}
          />
        )}
        <Maximize2 size={13} />
      </button>
    );
  }

  return (
    <aside className={`ds-companion-dock ${sharing ? 'live' : ''}`} aria-label="Right-side real-time Screen Companion">
      <div className="ds-companion-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span className={`ds-companion-dot ${sharing ? 'live' : ''}`} />
          <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#EDF3F0', whiteSpace: 'nowrap' }}>
            Screen Companion
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {pipSupported && (
            <button
              type="button"
              className="ds-icon-btn"
              onClick={() => void handleTogglePip()}
              title={pipOpen ? 'Close floating pop-out window' : 'Pop out floating right-side window (stays above other apps)'}
              style={{ color: pipOpen ? '#2DD48A' : '#FF733E' }}
            >
              <ExternalLink size={14} />
            </button>
          )}
          <button
            type="button"
            className="ds-icon-btn"
            onClick={() => setExpanded(false)}
            aria-label="Minimize Screen Companion"
          >
            <Minimize2 size={14} />
          </button>
        </div>
      </div>

      <div className="ds-companion-step-strip">
        <span className="ds-meta-line" style={{ fontSize: '0.68rem', color: '#FF733E', fontWeight: 700 }}>
          STEP {activeStepIndex + 1}/{sprint.steps.length} · TEACH-ONLY
        </span>
        <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#EDF3F0', marginTop: 2, lineHeight: 1.38 }}>
          {activeStep?.text || 'Follow your active step'}
        </div>
      </div>

      {!apiConfigured && (
        <div className="ds-alert ds-alert-warning" style={{ fontSize: '0.73rem', padding: '7px 9px', marginBottom: 8 }}>
          Live screen reading needs <strong>SARVAM_API_KEY</strong> on the server.
        </div>
      )}

      {error && (
        <div className="ds-alert ds-alert-error" style={{ fontSize: '0.73rem', padding: '7px 9px', marginBottom: 8 }}>
          {error}
        </div>
      )}

      {/* Hidden snapshot upload fallback */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          await handleUploadSnapshot(f);
        }}
      />

      {sharing ? (
        <div className="ds-companion-video-wrap">
          <video ref={videoRef} autoPlay playsInline muted className="ds-companion-video" />
          <div className="ds-companion-video-bar">
            <span>{analyzing ? 'Analyzing screen…' : autoGuide ? 'Auto-guides on window switch' : 'Manual check mode'}</span>
            <button type="button" className="ds-icon-btn" onClick={stopScreenShare} title="Stop sharing screen" style={{ color: '#FCA5A5' }}>
              <MonitorOff size={13} />
            </button>
          </div>
        </div>
      ) : (
        <div className="ds-companion-empty-share">
          <div style={{ fontSize: '0.76rem', color: '#A8BBB2', lineHeight: 1.42, marginBottom: 8 }}>
            Share your project window or desktop so the companion can guide you right here whenever you switch apps.
          </div>
          <div className="ds-row" style={{ gap: 6 }}>
            <button
              type="button"
              className="ds-btn ds-btn-primary ds-btn-sm"
              style={{ flex: 1 }}
              onClick={() => void handleStartShare()}
            >
              <Monitor size={13} /> Share Screen
            </button>
            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-btn-sm"
              onClick={() => uploadInputRef.current?.click()}
              disabled={analyzing}
              title="Analyze a screenshot without screen share"
            >
              <Upload size={13} /> Snapshot
            </button>
          </div>
        </div>
      )}

      {sharing && (
        <>
          <label className="ds-companion-toggle" style={{ justifyContent: 'space-between' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <input
                type="checkbox"
                checked={autoGuide && autoChecksUsed < MAX_AUTO_CHECKS}
                disabled={autoChecksUsed >= MAX_AUTO_CHECKS}
                onChange={(e) => setAutoGuide(e.target.checked)}
              />
              <span>Auto-suggest on window switch</span>
            </span>
            <span className="ds-mono" style={{ fontSize: '0.67rem', color: autoChecksUsed >= MAX_AUTO_CHECKS ? '#FCD34D' : '#8FA69B' }}>
              {autoChecksUsed}/{MAX_AUTO_CHECKS}
            </span>
          </label>
          <div className="ds-row" style={{ gap: 6, marginBottom: 9 }}>
            <button
              type="button"
              className="ds-btn ds-btn-primary ds-btn-sm"
              style={{ flex: 1 }}
              disabled={analyzing || !apiConfigured}
              onClick={() => void runAnalysis('manual_check')}
            >
              {analyzing ? <Loader2 size={13} className="ds-spin" /> : <Sparkles size={13} />}
              {analyzing ? 'Checking…' : 'Check Now'}
            </button>
            <button
              type="button"
              className="ds-btn ds-btn-success ds-btn-sm"
              disabled={submittingProof || !apiConfigured}
              onClick={() => void handleUseFrameAsProof()}
              title="Capture this live frame and verify the step"
            >
              {submittingProof ? <Loader2 size={13} className="ds-spin" /> : <ShieldCheck size={13} />}
              Verify Frame
            </button>
          </div>
          {pipSupported && !pipOpen && (
            <button
              type="button"
              className="ds-btn ds-btn-secondary ds-btn-sm"
              style={{ width: '100%', marginBottom: 9 }}
              onClick={() => void handleTogglePip()}
            >
              <ExternalLink size={12} /> Pop Out Always-on-Top Window
            </button>
          )}
        </>
      )}

      {/* Latest real-time guidance card */}
      {latest && (() => {
        const meta = getAlignmentMeta(latest.alignment);
        return (
          <div className="ds-companion-guidance">
            <div className="ds-spacer-between" style={{ marginBottom: 5 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: '0.68rem',
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 999,
                  color: meta.color,
                  background: meta.bg,
                }}
              >
                {latest.alignment === 'ready_to_verify' ? (
                  <CheckCircle2 size={11} />
                ) : latest.alignment === 'off_task' || latest.alignment === 'needs_adjustment' ? (
                  <AlertTriangle size={11} />
                ) : (
                  <Compass size={11} />
                )}
                {meta.label}
              </span>
              <span className="ds-meta-line" style={{ fontSize: '0.67rem' }}>
                {new Date(latest.checked_at).toLocaleTimeString()}
              </span>
            </div>

            <div style={{ fontSize: '0.73rem', fontWeight: 600, color: '#8FA69B', marginBottom: 4 }}>
              Window: {latest.detected_context}
            </div>
            <div style={{ fontSize: '0.8rem', color: '#CAD6D0', lineHeight: 1.46, marginBottom: 7 }}>
              {latest.guidance}
            </div>
            <div className="ds-companion-next-action">
              <strong>Next:</strong> {latest.next_micro_action}
            </div>

            <SpeechTranslateBar compact text={`${latest.guidance} Next step: ${latest.next_micro_action}`} />

            {latest.should_submit_proof && sharing && (
              <button
                type="button"
                className="ds-btn ds-btn-success ds-btn-sm"
                style={{ width: '100%', marginTop: 8 }}
                disabled={submittingProof}
                onClick={() => void handleUseFrameAsProof()}
              >
                <ShieldCheck size={13} /> Submit This Screen as Proof
              </button>
            )}
          </div>
        );
      })()}

      {/* Collapsible history trail */}
      {history.length > 1 && (
        <div>
          <button
            type="button"
            className="ds-attempt-toggle"
            style={{ marginTop: 8, paddingTop: 7, fontSize: '0.74rem' }}
            onClick={() => setShowTrail((v) => !v)}
          >
            <span>Window Trail ({history.length - 1} earlier)</span>
            {showTrail ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          {showTrail && (
            <div style={{ display: 'grid', gap: 6, marginTop: 6, maxHeight: 140, overflowY: 'auto' }}>
              {history.slice(1, 6).map((item) => (
                <div key={item.id} className="ds-companion-trail-row">
                  <div style={{ fontWeight: 600, color: '#A8BBB2' }}>{item.detected_context}</div>
                  <div className="ds-meta-line" style={{ fontSize: '0.68rem' }}>
                    {item.next_micro_action}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
