import { useEffect, useRef, useState } from 'react';
import { Volume2, Square, Languages, Loader2, X } from 'lucide-react';
import { INDIAN_LANGUAGES } from '../shared/models.ts';
import { api } from '../api.ts';

interface SpeechTranslateBarProps {
  text: string;
  compact?: boolean;
  defaultLang?: string;
}

const LANG_PREF_KEY = 'donesprint_preferred_lang';

function getStoredLang(fallback: string): string {
  try {
    return localStorage.getItem(LANG_PREF_KEY) || fallback;
  } catch {
    return fallback;
  }
}

export function SpeechTranslateBar({
  text,
  compact = false,
  defaultLang = 'hi-IN',
}: SpeechTranslateBarProps) {
  const [targetLang, setTargetLang] = useState<string>(() => getStoredLang(defaultLang));
  const [speaking, setSpeaking] = useState(false);
  const [loadingTts, setLoadingTts] = useState(false);
  const [loadingTranslate, setLoadingTranslate] = useState(false);
  const [translated, setTranslated] = useState('');
  const [translatedLangLabel, setTranslatedLangLabel] = useState('');
  const [error, setError] = useState('');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsCacheRef = useRef<Map<string, string>>(new Map());
  const translateCacheRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    setTranslated('');
    setError('');
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setSpeaking(false);
  }, [text]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const handleLangChange = (code: string) => {
    setTargetLang(code);
    try {
      localStorage.setItem(LANG_PREF_KEY, code);
    } catch {
      // ignore storage quota errors
    }
  };

  const handleListen = async () => {
    setError('');
    if (speaking && audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
      setSpeaking(false);
      return;
    }

    const spokenText = translated.trim() ? translated.trim() : text.trim();
    const spokenLang = translated.trim() ? targetLang : 'en-IN';
    if (!spokenText) return;

    const cacheKey = `${spokenLang}::${spokenText.slice(0, 600)}`;
    let audioBase64 = ttsCacheRef.current.get(cacheKey);

    if (!audioBase64) {
      setLoadingTts(true);
      try {
        const res = await api.synthesizeSpeech({
          text: spokenText.slice(0, 1500),
          target_language_code: spokenLang,
        });
        audioBase64 = res.audio_base64;
        ttsCacheRef.current.set(cacheKey, audioBase64);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Voice playback unavailable.');
        setLoadingTts(false);
        return;
      } finally {
        setLoadingTts(false);
      }
    }

    try {
      const audio = new Audio(`data:audio/wav;base64,${audioBase64}`);
      audioRef.current = audio;
      audio.onended = () => setSpeaking(false);
      audio.onerror = () => {
        setSpeaking(false);
        setError('Could not play returned audio.');
      };
      setSpeaking(true);
      await audio.play();
    } catch {
      setSpeaking(false);
      setError('Audio playback was blocked by the browser.');
    }
  };

  const handleTranslate = async () => {
    setError('');
    if (targetLang === 'en-IN') {
      setTranslated('');
      return;
    }
    const cacheKey = `${targetLang}::${text.slice(0, 900)}`;
    const cached = translateCacheRef.current.get(cacheKey);
    const label = INDIAN_LANGUAGES.find((l) => l.code === targetLang)?.label || targetLang;
    if (cached) {
      setTranslated(cached);
      setTranslatedLangLabel(label);
      return;
    }

    setLoadingTranslate(true);
    try {
      const res = await api.translateText({
        text: text.slice(0, 1000),
        target_language_code: targetLang,
      });
      translateCacheRef.current.set(cacheKey, res.translated_text);
      setTranslated(res.translated_text);
      setTranslatedLangLabel(label);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Translation unavailable.');
    } finally {
      setLoadingTranslate(false);
    }
  };

  return (
    <div className="ds-st-bar">
      <div className="ds-st-controls">
        <button
          type="button"
          className="ds-st-btn"
          onClick={handleListen}
          disabled={loadingTts || !text.trim()}
          title="Listen aloud with Bulbul v4 Flash"
        >
          {loadingTts ? (
            <Loader2 size={12} className="ds-spin" />
          ) : speaking ? (
            <Square size={11} />
          ) : (
            <Volume2 size={13} />
          )}
          {speaking ? 'Stop' : translated ? `Listen (${translatedLangLabel})` : 'Listen'}
        </button>

        <select
          className="ds-st-select"
          value={targetLang}
          aria-label="Translation language"
          onChange={(e) => handleLangChange(e.target.value)}
        >
          {INDIAN_LANGUAGES.filter((l) => l.code !== 'en-IN').map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="ds-st-btn"
          onClick={handleTranslate}
          disabled={loadingTranslate || !text.trim()}
          title="Translate with Mayura v1"
        >
          {loadingTranslate ? <Loader2 size={12} className="ds-spin" /> : <Languages size={13} />}
          {compact ? 'Translate' : 'Translate'}
        </button>
      </div>

      {error && <div className="ds-st-error">{error}</div>}

      {translated && (
        <div className="ds-st-translation">
          <div className="ds-spacer-between" style={{ marginBottom: 3 }}>
            <span className="ds-meta-line" style={{ fontSize: '0.7rem', color: '#FF733E' }}>
              {translatedLangLabel} · Mayura translation
            </span>
            <button
              type="button"
              className="ds-icon-btn"
              aria-label="Hide translation"
              onClick={() => setTranslated('')}
            >
              <X size={12} />
            </button>
          </div>
          <div style={{ fontSize: compact ? '0.8rem' : '0.84rem', color: '#CAD6D0', lineHeight: 1.5 }}>
            {translated}
          </div>
        </div>
      )}
    </div>
  );
}
