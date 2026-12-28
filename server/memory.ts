import type { BlockerType, MemoryMatch } from '../src/shared/models.js';
import { isSarvamConfigured, sarvamEmbed } from './sarvam.js';

export interface StoredMemoryEntry {
  task_id: string;
  task_text: string;
  detected_blocker: BlockerType;
  outcome: string;
  lesson: string;
  embedding: number[] | null;
  created_at: string;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'been', 'into',
  'your', 'about', 'what', 'when', 'where', 'will', 'need', 'want', 'make', 'more',
  'some', 'just', 'like', 'but', 'not', 'are', 'was', 'were', 'has', 'had',
]);

function dotProduct(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function tokenize(text: string): Set<string> {
  const words = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

function keywordSimilarity(queryText: string, docText: string): number {
  const q = tokenize(queryText);
  const d = tokenize(docText);
  if (q.size === 0 || d.size === 0) return 0;
  let overlap = 0;
  for (const token of q) {
    if (d.has(token)) overlap += 1;
  }
  return overlap / Math.sqrt(q.size * d.size);
}

export async function indexMemoryEntry(
  userId: string,
  memories: StoredMemoryEntry[],
  entry: Omit<StoredMemoryEntry, 'embedding'>
): Promise<void> {
  const docText = `title: none | text: Task: ${entry.task_text}. Blocker: ${entry.detected_blocker}. Outcome: ${entry.outcome}. Lesson: ${entry.lesson}`;
  let embedding: number[] | null = null;
  if (isSarvamConfigured()) {
    try {
      const vecs = await sarvamEmbed(userId, [docText]);
      if (vecs[0] && vecs[0].length > 0) {
        embedding = vecs[0];
      }
    } catch {
      embedding = null;
    }
  }
  const existingIdx = memories.findIndex((m) => m.task_id === entry.task_id);
  const fullEntry: StoredMemoryEntry = { ...entry, embedding };
  if (existingIdx >= 0) {
    memories[existingIdx] = fullEntry;
  } else {
    memories.push(fullEntry);
  }
}

export async function findSimilarMemories(
  userId: string,
  memories: StoredMemoryEntry[],
  queryTaskText: string,
  excludeTaskId?: string | null,
  limit = 2
): Promise<MemoryMatch[]> {
  const candidates = memories.filter((m) => m.task_id !== excludeTaskId);
  if (candidates.length === 0) return [];

  // Attempt semantic search via embeddinggemma-2 first
  if (isSarvamConfigured() && candidates.some((c) => c.embedding && c.embedding.length > 0)) {
    try {
      const queryVecs = await sarvamEmbed(userId, [`task: search result | query: ${queryTaskText}`]);
      const qVec = queryVecs[0];
      if (qVec && qVec.length > 0) {
        const scored = candidates
          .filter((c) => c.embedding && c.embedding.length > 0)
          .map((c) => ({
            entry: c,
            similarity: Math.max(0, Math.min(1, dotProduct(qVec, c.embedding!))),
          }))
          .filter((s) => s.similarity >= 0.35)
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, limit);

        if (scored.length > 0) {
          return scored.map(({ entry, similarity }) => ({
            task_id: entry.task_id,
            task_text: entry.task_text,
            detected_blocker: entry.detected_blocker,
            outcome: entry.outcome,
            similarity: Number(similarity.toFixed(2)),
            mode: 'embeddinggemma-2',
            lesson: entry.lesson,
          }));
        }
      }
    } catch {
      // Fall through cleanly to local keyword similarity
    }
  }

  return candidates
    .map((entry) => ({
      entry,
      similarity: keywordSimilarity(
        queryTaskText,
        `${entry.task_text} ${entry.detected_blocker} ${entry.lesson}`
      ),
    }))
    .filter((s) => s.similarity >= 0.2)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit)
    .map(({ entry, similarity }) => ({
      task_id: entry.task_id,
      task_text: entry.task_text,
      detected_blocker: entry.detected_blocker,
      outcome: entry.outcome,
      similarity: Number(Math.min(1, similarity).toFixed(2)),
      mode: 'local_keywords',
      lesson: entry.lesson,
    }));
}
