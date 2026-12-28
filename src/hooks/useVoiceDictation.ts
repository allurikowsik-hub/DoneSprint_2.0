import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function pickSupportedRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg',
    'audio/mp4',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read audio recording.'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      resolve(dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl);
    };
    reader.readAsDataURL(blob);
  });
}

function formatMicError(err: unknown): { message: string; blocked: boolean } {
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      message: 'No microphone was found on this device. Connect a mic or type instead.',
      blocked: true,
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      message: 'Your microphone is busy in another app or tab. Close it and try again.',
      blocked: true,
    };
  }
  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    msg.includes('permission') ||
    msg.includes('policy')
  ) {
    return {
      message:
        'Microphone permission is blocked. Click the lock/mic icon in your browser address bar to allow access (and reload), or type instead.',
      blocked: true,
    };
  }
  return {
    message: 'Could not start the microphone. Try again or type your text below.',
    blocked: false,
  };
}

function formatSpeechRecognitionError(code: string): { message: string; blocked: boolean } {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return {
        message:
          'Microphone permission is blocked. Click the lock/mic icon in your browser address bar to allow access, then reload.',
        blocked: true,
      };
    case 'audio-capture':
      return {
        message: 'No microphone was detected on this device. Connect a mic or type instead.',
        blocked: true,
      };
    case 'no-speech':
      return {
        message: "We couldn't catch any words. Try speaking a bit louder or closer to the mic.",
        blocked: false,
      };
    case 'network':
      return {
        message: 'Browser speech recognition lost its network connection. Try again or type instead.',
        blocked: false,
      };
    default:
      return {
        message: 'Voice transcription stopped unexpectedly. Please try again or type instead.',
        blocked: false,
      };
  }
}

export interface VoiceDictationOptions {
  preferServerStt: boolean;
  maxDurationMs?: number;
  onStatus?: (message: string) => void;
  onError?: (message: string, blocked: boolean) => void;
  onSuccess?: (transcript: string, engine: 'sarvam' | 'browser') => void;
}

export interface VoiceDictationState {
  recordingTarget: string | null;
  transcribingTarget: string | null;
  interimText: string;
  activeEngine: 'sarvam' | 'browser' | null;
  browserSpeechSupported: boolean;
  toggle: (targetKey: string, onTranscript: (text: string) => void) => Promise<void>;
  stop: () => void;
}

/**
 * Unified dual-engine voice dictation hook for all microphone buttons.
 * - Uses Sarvam STT (/api/voice/transcribe) when configured on the server.
 * - Uses the browser Web Speech API (SpeechRecognition) directly when Sarvam is not configured
 *   or as a live fallback if the backend STT endpoint is unavailable.
 * - Isolates MediaRecorder streams/chunks per session so rapid switching between mic buttons
 *   never drops or mixes recordings.
 */
export function useVoiceDictation({
  preferServerStt,
  maxDurationMs = 30000,
  onStatus,
  onError,
  onSuccess,
}: VoiceDictationOptions): VoiceDictationState {
  const [recordingTarget, setRecordingTarget] = useState<string | null>(null);
  const [transcribingTarget, setTranscribingTarget] = useState<string | null>(null);
  const [interimText, setInterimText] = useState('');
  const [activeEngine, setActiveEngine] = useState<'sarvam' | 'browser' | null>(null);

  const sessionIdRef = useRef(0);
  const activeStopFnRef = useRef<(() => void) | null>(null);
  const autoStopTimerRef = useRef<number | null>(null);
  const onStatusRef = useRef(onStatus);
  const onErrorRef = useRef(onError);
  const onSuccessRef = useRef(onSuccess);
  onStatusRef.current = onStatus;
  onErrorRef.current = onError;
  onSuccessRef.current = onSuccess;

  const clearAutoStop = () => {
    if (autoStopTimerRef.current !== null) {
      window.clearTimeout(autoStopTimerRef.current);
      autoStopTimerRef.current = null;
    }
  };

  const stop = useCallback(() => {
    clearAutoStop();
    const fn = activeStopFnRef.current;
    activeStopFnRef.current = null;
    if (fn) fn();
    setRecordingTarget(null);
    setActiveEngine(null);
  }, []);

  useEffect(() => {
    return () => {
      clearAutoStop();
      sessionIdRef.current += 1;
      const fn = activeStopFnRef.current;
      activeStopFnRef.current = null;
      if (fn) fn();
    };
  }, []);

  const startBrowserSpeech = (
    targetKey: string,
    sessionId: number,
    onTranscript: (text: string) => void
  ): boolean => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return false;

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

    let receivedAnyFinal = false;
    let lastInterim = '';
    let hadError = false;
    let stoppedByUser = false;

    const flushPendingInterim = () => {
      const trimmed = lastInterim.trim();
      if (trimmed) {
        receivedAnyFinal = true;
        lastInterim = '';
        onTranscript(trimmed);
        if (sessionIdRef.current === sessionId) {
          setInterimText('');
        }
      }
    };

    recognition.onresult = (ev) => {
      if (sessionIdRef.current !== sessionId) return;
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        const phrase = res?.[0]?.transcript || '';
        if (res?.isFinal) {
          const clean = phrase.trim();
          if (clean) {
            receivedAnyFinal = true;
            lastInterim = '';
            onTranscript(clean);
          }
        } else {
          interim += phrase;
        }
      }
      lastInterim = interim;
      setInterimText(interim.trim());
    };

    recognition.onerror = (ev) => {
      if (sessionIdRef.current !== sessionId) return;
      if (ev.error === 'aborted' && stoppedByUser) return;
      hadError = true;
      const { message, blocked } = formatSpeechRecognitionError(ev.error);
      onStatusRef.current?.('');
      onErrorRef.current?.(message, blocked);
    };

    recognition.onend = () => {
      clearAutoStop();
      if (activeStopFnRef.current === stopThis) {
        activeStopFnRef.current = null;
      }
      flushPendingInterim();
      if (sessionIdRef.current === sessionId) {
        setRecordingTarget(null);
        setActiveEngine(null);
        setInterimText('');
        if (receivedAnyFinal) {
          onSuccessRef.current?.('Transcribed', 'browser');
          onStatusRef.current?.('Voice transcribed — review or edit before submitting.');
        } else if (!hadError) {
          onStatusRef.current?.('');
          onErrorRef.current?.(
            "We couldn't catch any words in that recording. Try speaking closer to the mic or typing below.",
            false
          );
        }
      }
    };

    const stopThis = () => {
      stoppedByUser = true;
      try {
        recognition.stop();
      } catch {
        // ignore if already stopped
      }
    };

    try {
      recognition.start();
    } catch (err) {
      const { message, blocked } = formatMicError(err);
      onErrorRef.current?.(message, blocked);
      return true;
    }

    activeStopFnRef.current = stopThis;
    setRecordingTarget(targetKey);
    setActiveEngine('browser');
    setInterimText('');
    onStatusRef.current?.('Listening live — speak now, then click Stop when finished.');

    autoStopTimerRef.current = window.setTimeout(() => {
      if (sessionIdRef.current === sessionId && activeStopFnRef.current === stopThis) {
        stopThis();
      }
    }, maxDurationMs);

    return true;
  };

  const startServerRecorder = async (
    targetKey: string,
    sessionId: number,
    onTranscript: (text: string) => void
  ): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      const startedFallback = startBrowserSpeech(targetKey, sessionId, onTranscript);
      if (!startedFallback) {
        onErrorRef.current?.(
          'Live microphone recording is not available in this browser. Try Chrome, Edge, or Safari, or type below.',
          true
        );
      }
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const { message, blocked } = formatMicError(err);
      onErrorRef.current?.(message, blocked);
      return;
    }

    // If user cancelled or switched targets while awaiting permission prompt
    if (sessionIdRef.current !== sessionId) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const mimeType = pickSupportedRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch (err) {
        stream.getTracks().forEach((t) => t.stop());
        const startedFallback = startBrowserSpeech(targetKey, sessionId, onTranscript);
        if (!startedFallback) {
          const { message, blocked } = formatMicError(err);
          onErrorRef.current?.(message, blocked);
        }
        return;
      }
    }

    // Isolated per-session chunks array so switching mic buttons never corrupts data
    const chunks: BlobPart[] = [];
    let stopped = false;

    const cleanupStream = () => {
      stream.getTracks().forEach((t) => t.stop());
    };

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      clearAutoStop();
      cleanupStream();
      if (activeStopFnRef.current === stopThis) activeStopFnRef.current = null;
      if (sessionIdRef.current === sessionId) {
        setRecordingTarget(null);
        setActiveEngine(null);
        onStatusRef.current?.('');
        onErrorRef.current?.('Microphone recording failed. Please try again or type instead.', false);
      }
    };

    recorder.onstop = async () => {
      clearAutoStop();
      cleanupStream();
      if (activeStopFnRef.current === stopThis) activeStopFnRef.current = null;
      if (sessionIdRef.current !== sessionId) return;

      setRecordingTarget(null);
      setActiveEngine(null);
      const rawType = recorder.mimeType || mimeType || 'audio/webm';
      const baseMime = rawType.split(';')[0].trim() || 'audio/webm';
      const ext = baseMime.includes('mp4')
        ? 'm4a'
        : baseMime.includes('ogg')
          ? 'ogg'
          : baseMime.includes('wav')
            ? 'wav'
            : 'webm';
      const blob = new Blob(chunks, { type: rawType });
      if (blob.size < 256) {
        onStatusRef.current?.('');
        onErrorRef.current?.(
          'No audio was captured. Wait a moment after clicking Speak, then speak clearly.',
          false
        );
        return;
      }

      setTranscribingTarget(targetKey);
      onStatusRef.current?.('Transcribing your voice note…');
      try {
        const base64 = await blobToBase64(blob);
        const resp = await api.transcribeAudio({
          audio_base64: base64,
          filename: `recording.${ext}`,
          mime_type: baseMime,
        });
        const clean = String(resp.transcript || '').trim();
        if (clean) {
          onTranscript(clean);
          onSuccessRef.current?.(clean, 'sarvam');
          onStatusRef.current?.('Voice note transcribed — review or edit below before submitting.');
        } else {
          onStatusRef.current?.('');
          onErrorRef.current?.(
            "We couldn't catch any words in that recording. Try speaking closer to the mic or typing below.",
            false
          );
        }
      } catch (err) {
        onStatusRef.current?.('');
        onErrorRef.current?.(
          err instanceof Error ? err.message : 'Voice transcription failed. Please try again or type below.',
          false
        );
      } finally {
        setTranscribingTarget((cur) => (cur === targetKey ? null : cur));
      }
    };

    const stopThis = () => {
      if (stopped) return;
      stopped = true;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          cleanupStream();
        }
      } else {
        cleanupStream();
      }
    };

    try {
      recorder.start(250);
    } catch {
      cleanupStream();
      const startedFallback = startBrowserSpeech(targetKey, sessionId, onTranscript);
      if (!startedFallback) {
        onErrorRef.current?.('Could not start audio recording. Please try again or type below.', false);
      }
      return;
    }

    activeStopFnRef.current = stopThis;
    setRecordingTarget(targetKey);
    setActiveEngine('sarvam');
    setInterimText('');
    onStatusRef.current?.(`Recording (max ${Math.round(maxDurationMs / 1000)}s) — click Stop when finished.`);

    autoStopTimerRef.current = window.setTimeout(() => {
      if (sessionIdRef.current === sessionId && activeStopFnRef.current === stopThis) {
        stopThis();
      }
    }, maxDurationMs);
  };

  const toggle = useCallback(
    async (targetKey: string, onTranscript: (text: string) => void) => {
      if (recordingTarget === targetKey) {
        stop();
        return;
      }
      if (recordingTarget) {
        stop();
      }
      const nextSession = sessionIdRef.current + 1;
      sessionIdRef.current = nextSession;
      setInterimText('');

      if (preferServerStt) {
        await startServerRecorder(targetKey, nextSession, onTranscript);
        return;
      }

      const startedBrowser = startBrowserSpeech(targetKey, nextSession, onTranscript);
      if (!startedBrowser) {
        onStatusRef.current?.('');
        onErrorRef.current?.(
          'Live browser speech recognition is not supported in this browser. Try Chrome, Edge, or Safari — or type your response below.',
          true
        );
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preferServerStt, recordingTarget, stop, maxDurationMs]
  );

  return {
    recordingTarget,
    transcribingTarget,
    interimText,
    activeEngine,
    browserSpeechSupported: Boolean(getSpeechRecognitionCtor()),
    toggle,
    stop,
  };
}
