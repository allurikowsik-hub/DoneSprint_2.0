import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ override: false });

const PROMPTS_DIR = path.resolve(process.cwd(), 'prompts');
const promptCache = new Map<string, string>();

export function loadPrompt(filename: string): string {
  const cached = promptCache.get(filename);
  if (cached) return cached;
  const fullPath = path.join(PROMPTS_DIR, filename);
  if (!fs.existsSync(fullPath)) {
    return '';
  }
  const content = fs.readFileSync(fullPath, 'utf-8').trim();
  promptCache.set(filename, content);
  return content;
}

export class SarvamApiError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'SarvamApiError';
    this.statusCode = statusCode;
  }
}

export const DEFAULT_SARVAM_MODELS = {
  reasoning: 'sarvam-105b-conversations',
  proof_vision: 'gemma4',
  speech: 'saaras:v4',
  tts: 'bulbul:v4-flash',
  translation: 'mayura:v1',
  document: 'sarvam-vision-v1',
  embedding: 'embeddinggemma-2',
  decision: 'sarvam-prism',
} as const;

export function getSarvamModels() {
  return { ...DEFAULT_SARVAM_MODELS };
}

export function getSarvamApiKey(): string {
  const key = process.env.SARVAM_API_KEY?.trim() || '';
  if (!key || ['your_api_key', 'your_sarvam_api_key_here', 'replace_me'].includes(key.toLowerCase())) {
    return '';
  }
  return key;
}

export function isSarvamConfigured(): boolean {
  return Boolean(getSarvamApiKey());
}

export interface UsageCounter {
  calls: number;
  tokens: number;
}

const usageStats = new Map<string, UsageCounter>();

export function recordUsage(userId: string, tokens: number): void {
  const current = usageStats.get(userId) || { calls: 0, tokens: 0 };
  current.calls += 1;
  current.tokens += Math.max(0, Math.round(tokens));
  usageStats.set(userId, current);
}

export function getUsage(userId: string): UsageCounter {
  return usageStats.get(userId) || { calls: 0, tokens: 0 };
}

export function extractJsonObject(rawText: string): Record<string, unknown> {
  if (!rawText || !rawText.trim()) {
    throw new Error('Empty AI response.');
  }
  let text = rawText.trim().replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  };

  if (text.startsWith('{') && text.endsWith('}')) {
    const direct = tryParse(text);
    if (direct) return direct;
  }

  const fenced = text.match(/```(?:json)?\s*(\{[\s\S]*\})\s*```/i);
  if (fenced) {
    text = fenced[1].trim();
    const parsed = tryParse(text);
    if (parsed) return parsed;
  }

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    const sliced = tryParse(text.slice(start, end + 1));
    if (sliced) return sliced;
  }

  throw new Error('AI response did not contain valid JSON.');
}

async function readErrorDetail(resp: Response): Promise<string> {
  try {
    const raw = (await resp.text()).trim();
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown; detail?: unknown };
      const nested =
        typeof parsed.error === 'string'
          ? parsed.error
          : typeof parsed.error === 'object' && parsed.error && 'message' in parsed.error
            ? String((parsed.error as { message?: unknown }).message || '')
            : '';
      const candidate = nested || String(parsed.message || parsed.detail || raw);
      return candidate.replace(/\s+/g, ' ').slice(0, 220);
    } catch {
      return raw.replace(/\s+/g, ' ').slice(0, 220);
    }
  } catch {
    return '';
  }
}

interface ChatOptions {
  userId: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
}

export async function sarvamChat(options: ChatOptions): Promise<string> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new SarvamApiError(503, 'SARVAM_API_KEY not configured');
  }
  const model = getSarvamModels().reasoning;
  const body: Record<string, unknown> = {
    model,
    messages: options.messages,
    temperature: options.temperature ?? 0.35,
    max_tokens: options.maxTokens ?? 900,
  };
  if (options.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 35000);
  try {
    const resp = await fetch('https://api.sarvam.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new SarvamApiError(resp.status >= 400 && resp.status < 600 ? resp.status : 502, `Sarvam HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { total_tokens?: number };
    };
    const content = data?.choices?.[0]?.message?.content?.trim() || '';
    if (!content) {
      throw new SarvamApiError(502, 'Sarvam returned an empty response.');
    }
    recordUsage(options.userId, Number(data?.usage?.total_tokens || 0));
    return content;
  } finally {
    clearTimeout(timeout);
  }
}

export async function sarvamChatJson<T>(
  options: Omit<ChatOptions, 'jsonMode'>,
  parse: (obj: Record<string, unknown>) => T
): Promise<T> {
  const raw = await sarvamChat({ ...options, jsonMode: true });
  const obj = extractJsonObject(raw);
  return parse(obj);
}

export type V2ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface V2ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | V2ContentPart[];
}

interface ChatV2Options {
  userId: string;
  model: string;
  messages: V2ChatMessage[];
  temperature?: number;
  maxTokens?: number;
}

export async function sarvamChatV2Json<T>(
  options: ChatV2Options,
  parse: (obj: Record<string, unknown>) => T
): Promise<T> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new SarvamApiError(503, 'SARVAM_API_KEY is not configured on the server.');
  }

  const execute = async (includeResponseFormat: boolean): Promise<string> => {
    const body: Record<string, unknown> = {
      model: options.model,
      messages: options.messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 900,
    };
    if (includeResponseFormat) {
      body.response_format = { type: 'json_object' };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 50000);
    try {
      const resp = await fetch('https://api.sarvam.ai/v2/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const detail = await readErrorDetail(resp);
        if (includeResponseFormat && resp.status === 400 && /response_format|json_object/i.test(detail)) {
          return execute(false);
        }
        const safeStatus = resp.status === 401 || resp.status === 403 ? 502 : resp.status === 429 ? 429 : resp.status >= 400 && resp.status < 500 ? 400 : 502;
        throw new SarvamApiError(
          safeStatus,
          `Sarvam verification (${options.model}) failed with HTTP ${resp.status}${detail ? `: ${detail}` : '.'}`
        );
      }

      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
        usage?: { total_tokens?: number };
      };
      const rawContent = data?.choices?.[0]?.message?.content;
      const content = Array.isArray(rawContent)
        ? rawContent.map((p) => String(p?.text || '')).join('\n').trim()
        : String(rawContent || '').trim();

      if (!content) {
        throw new SarvamApiError(502, `Sarvam (${options.model}) returned an empty verification response.`);
      }
      recordUsage(options.userId, Number(data?.usage?.total_tokens || 0));
      return content;
    } catch (err) {
      if (err instanceof SarvamApiError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new SarvamApiError(504, `Sarvam (${options.model}) timed out. Please retry with fewer or smaller attachments.`);
      }
      throw new SarvamApiError(502, `Unable to reach Sarvam (${options.model}) right now. Please retry.`);
    } finally {
      clearTimeout(timeout);
    }
  };

  const raw = await execute(true);
  try {
    const obj = extractJsonObject(raw);
    return parse(obj);
  } catch {
    throw new SarvamApiError(502, `Sarvam (${options.model}) returned an unreadable verdict format. Please retry.`);
  }
}

function collectDocAiText(node: unknown, chunks: string[], depth = 0): void {
  if (depth > 8 || node === null || node === undefined) return;
  if (typeof node === 'string') {
    const trimmed = node.trim();
    if (trimmed) chunks.push(trimmed);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectDocAiText(item, chunks, depth + 1);
    }
    return;
  }
  if (typeof node === 'object') {
    const rec = node as Record<string, unknown>;
    if (typeof rec.markdown === 'string' && rec.markdown.trim()) {
      chunks.push(rec.markdown.trim());
      return;
    }
    if (typeof rec.md === 'string' && rec.md.trim()) {
      chunks.push(rec.md.trim());
      return;
    }
    if (typeof rec.text === 'string' && rec.text.trim()) {
      chunks.push(rec.text.trim());
      return;
    }
    if (typeof rec.content === 'string' && rec.content.trim()) {
      chunks.push(rec.content.trim());
      return;
    }
    if (Array.isArray(rec.pages)) {
      collectDocAiText(rec.pages, chunks, depth + 1);
      return;
    }
    if (Array.isArray(rec.blocks)) {
      collectDocAiText(rec.blocks, chunks, depth + 1);
      return;
    }
    if (Array.isArray(rec.results)) {
      collectDocAiText(rec.results, chunks, depth + 1);
      return;
    }
    if (rec.data && typeof rec.data === 'object') {
      collectDocAiText(rec.data, chunks, depth + 1);
    }
  }
}

function extractTextFromDocAiResponse(payload: unknown): string {
  const chunks: string[] = [];
  collectDocAiText(payload, chunks);
  return chunks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sarvamParseDocument(
  userId: string,
  fileBase64: string,
  filename: string,
  mimeType: string
): Promise<{ text: string; jobId: string | null }> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new SarvamApiError(503, 'SARVAM_API_KEY is not configured on the server.');
  }

  const model = getSarvamModels().document;

  const buffer = Buffer.from(fileBase64, 'base64');
  const form = new FormData();
  const blob = new Blob([buffer], { type: mimeType || 'application/pdf' });
  form.append('file', blob, filename || 'proof.pdf');
  form.append('language', 'en-IN');
  form.append('output_format', 'md');
  form.append('model', model);

  // IMPORTANT: /doc-ai/v1/* endpoints require ONLY api-subscription-key (no Authorization Bearer header).
  const docAiHeaders: Record<string, string> = {
    'api-subscription-key': apiKey,
  };

  let initResp: Response;
  const initController = new AbortController();
  const initTimeout = setTimeout(() => initController.abort(), 30000);
  try {
    initResp = await fetch('https://api.sarvam.ai/doc-ai/v1/job/parse', {
      method: 'POST',
      headers: docAiHeaders,
      body: form,
      signal: initController.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new SarvamApiError(504, `Sarvam Document AI (${model}) timed out uploading "${filename}".`);
    }
    throw new SarvamApiError(502, `Unable to reach Sarvam Document AI (${model}) for "${filename}".`);
  } finally {
    clearTimeout(initTimeout);
  }

  if (!initResp.ok) {
    const detail = await readErrorDetail(initResp);
    const safeStatus = initResp.status === 401 || initResp.status === 403 ? 502 : initResp.status === 429 ? 429 : initResp.status >= 400 && initResp.status < 500 ? 400 : 502;
    throw new SarvamApiError(
      safeStatus,
      `Sarvam Document AI (${model}) rejected "${filename}" with HTTP ${initResp.status}${detail ? `: ${detail}` : '.'}`
    );
  }

  const initData = (await initResp.json()) as Record<string, unknown>;
  const immediateText = extractTextFromDocAiResponse(initData);
  if (immediateText && !initData.job_id) {
    recordUsage(userId, 0);
    return { text: immediateText.slice(0, 14000), jobId: null };
  }

  const jobId = typeof initData.job_id === 'string' ? initData.job_id.trim() : '';
  if (!jobId) {
    if (immediateText) {
      recordUsage(userId, 0);
      return { text: immediateText.slice(0, 14000), jobId: null };
    }
    throw new SarvamApiError(502, `Sarvam Document AI did not return extracted text or a job ID for "${filename}".`);
  }

  const deadline = Date.now() + 45000;
  let lastStatus = String(initData.status || 'pending').toLowerCase();

  while (Date.now() < deadline) {
    await sleep(1500);
    const statusResp = await fetch(`https://api.sarvam.ai/doc-ai/v1/job/${encodeURIComponent(jobId)}/status`, {
      method: 'GET',
      headers: docAiHeaders,
    });
    if (!statusResp.ok) {
      const detail = await readErrorDetail(statusResp);
      throw new SarvamApiError(
        502,
        `Sarvam Document AI status check failed (HTTP ${statusResp.status})${detail ? `: ${detail}` : '.'}`
      );
    }
    const statusData = (await statusResp.json()) as Record<string, unknown>;
    lastStatus = String(statusData.status || '').toLowerCase();

    if (lastStatus === 'completed' || lastStatus === 'partially_completed') {
      const resultsResp = await fetch(`https://api.sarvam.ai/doc-ai/v1/job/${encodeURIComponent(jobId)}/results`, {
        method: 'GET',
        headers: docAiHeaders,
      });
      if (!resultsResp.ok) {
        const detail = await readErrorDetail(resultsResp);
        throw new SarvamApiError(
          502,
          `Sarvam Document AI results fetch failed (HTTP ${resultsResp.status})${detail ? `: ${detail}` : '.'}`
        );
      }
      const resultsData = (await resultsResp.json()) as unknown;
      const extracted = extractTextFromDocAiResponse(resultsData);
      recordUsage(userId, 0);
      if (!extracted) {
        throw new SarvamApiError(
          502,
          `Sarvam Document AI finished parsing "${filename}", but no readable text was extracted.`
        );
      }
      return { text: extracted.slice(0, 14000), jobId };
    }

    if (lastStatus === 'failed' || lastStatus === 'rejected') {
      throw new SarvamApiError(
        502,
        `Sarvam Document AI marked "${filename}" as ${lastStatus}. Try uploading a clearer PDF or exporting text notes.`
      );
    }
  }

  throw new SarvamApiError(
    504,
    `Sarvam Document AI is still processing "${filename}" (last status: ${lastStatus}). Please retry in a moment or upload a smaller document.`
  );
}

export async function sarvamSpeechToText(
  userId: string,
  audioBase64: string,
  filename: string,
  mimeType: string
): Promise<{ transcript: string; languageCode: string }> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new Error('SARVAM_API_KEY not configured');
  }
  const buffer = Buffer.from(audioBase64, 'base64');
  const form = new FormData();
  const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
  const blob = new Blob([buffer], { type: cleanMime });
  form.append('file', blob, filename || 'recording.webm');
  form.append('model', getSarvamModels().speech);
  form.append('mode', 'codemix');
  form.append('language_code', 'unknown');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const resp = await fetch('https://api.sarvam.ai/speech-to-text', {
      method: 'POST',
      headers: {
        'api-subscription-key': apiKey,
      },
      body: form,
      signal: controller.signal,
    });
    if (!resp.ok) {
      const detail = await readErrorDetail(resp);
      throw new SarvamApiError(
        resp.status >= 400 && resp.status < 500 ? resp.status : 502,
        `Speech-to-text HTTP ${resp.status}${detail ? `: ${detail}` : '.'}`
      );
    }
    const data = (await resp.json()) as { transcript?: string; language_code?: string };
    recordUsage(userId, 0);
    return {
      transcript: String(data.transcript || '').trim(),
      languageCode: String(data.language_code || 'unknown'),
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function sarvamTextToSpeech(
  userId: string,
  text: string,
  targetLanguageCode = 'en-IN'
): Promise<string> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new Error('SARVAM_API_KEY not configured');
  }
  const resp = await fetch('https://api.sarvam.ai/text-to-speech', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-subscription-key': apiKey,
    },
    body: JSON.stringify({
      text: text.slice(0, 2000),
      target_language_code: targetLanguageCode,
      model: getSarvamModels().tts,
    }),
  });
  if (!resp.ok) {
    const detail = await readErrorDetail(resp);
    throw new SarvamApiError(
      resp.status >= 400 && resp.status < 500 ? 400 : 502,
      `Text-to-speech HTTP ${resp.status}${detail ? `: ${detail}` : ''}`
    );
  }
  const data = (await resp.json()) as { audios?: string[] };
  const audio = data?.audios?.[0];
  if (!audio) {
    throw new SarvamApiError(502, 'No audio returned.');
  }
  recordUsage(userId, 0);
  return audio;
}

export async function sarvamTranslate(
  userId: string,
  text: string,
  targetLanguageCode: string
): Promise<string> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new SarvamApiError(503, 'SARVAM_API_KEY not configured');
  }
  const resp = await fetch('https://api.sarvam.ai/translate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-subscription-key': apiKey,
    },
    body: JSON.stringify({
      input: text.slice(0, 1000),
      source_language_code: 'auto',
      target_language_code: targetLanguageCode,
      model: getSarvamModels().translation,
    }),
  });
  if (!resp.ok) {
    const detail = await readErrorDetail(resp);
    throw new SarvamApiError(
      resp.status >= 400 && resp.status < 500 ? 400 : 502,
      `Translation HTTP ${resp.status}${detail ? `: ${detail}` : ''}`
    );
  }
  const data = (await resp.json()) as { translated_text?: string };
  recordUsage(userId, 0);
  return String(data.translated_text || '').trim();
}

export async function sarvamEmbed(userId: string, inputs: string[]): Promise<number[][]> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new SarvamApiError(503, 'SARVAM_API_KEY is not configured.');
  }
  if (inputs.length === 0) return [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch('https://api.sarvam.ai/v2/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: getSarvamModels().embedding,
        input: inputs.map((s) => s.slice(0, 2000)),
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const detail = await readErrorDetail(resp);
      throw new SarvamApiError(502, `Embeddings HTTP ${resp.status}${detail ? `: ${detail}` : ''}`);
    }
    const data = (await resp.json()) as {
      data?: Array<{ index?: number; embedding?: number[] }>;
      usage?: { total_tokens?: number };
    };
    const items = Array.isArray(data?.data) ? data.data : [];
    const sorted = [...items].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    recordUsage(userId, Number(data?.usage?.total_tokens || 0));
    return sorted.map((d) => (Array.isArray(d.embedding) ? d.embedding : []));
  } finally {
    clearTimeout(timeout);
  }
}

export type PrismQuestion =
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } }
  | { type: 'choice'; instructions: string; options: string[] }
  | { type: 'score'; instructions: string; levels: number };

export async function sarvamPrismDecision(
  userId: string,
  state: string,
  questions: Record<string, PrismQuestion>
): Promise<Record<string, unknown>> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new SarvamApiError(503, 'SARVAM_API_KEY is not configured.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch('https://api.sarvam.ai/v2/systemone', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: getSarvamModels().decision,
        state: state.slice(0, 12000),
        questions,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const detail = await readErrorDetail(resp);
      throw new SarvamApiError(502, `Sarvam Prism HTTP ${resp.status}${detail ? `: ${detail}` : ''}`);
    }
    const data = (await resp.json()) as Record<string, unknown>;
    recordUsage(userId, 0);
    return data;
  } finally {
    clearTimeout(timeout);
  }
}
