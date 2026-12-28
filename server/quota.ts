import fs from 'node:fs';
import path from 'node:path';
import type { QuotaStatus } from '../src/shared/models.js';

interface StoredQuotaRecord {
  dateKey: string;
  used: number;
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const QUOTA_FILE = path.join(DATA_DIR, 'ai_quotas.json');

const DEFAULT_DAILY_LIMIT = 25;
const quotaMap = new Map<string, StoredQuotaRecord>();
let hydrated = false;

export function getDailyQuotaLimit(): number {
  const raw = Number(process.env.DAILY_AI_QUOTA_LIMIT);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_DAILY_LIMIT;
  return Math.min(10000, Math.floor(raw));
}

function getUtcDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function getNextUtcMidnightIso(now = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return next.toISOString();
}

function isPersistenceDisabled(): boolean {
  return process.env.DONESPRINT_DISABLE_PERSIST === 'true';
}

function hydrateOnce(): void {
  if (hydrated) return;
  hydrated = true;
  if (isPersistenceDisabled()) return;
  try {
    if (!fs.existsSync(QUOTA_FILE)) return;
    const raw = fs.readFileSync(QUOTA_FILE, 'utf-8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw) as Record<string, StoredQuotaRecord>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [uid, record] of Object.entries(parsed)) {
      if (
        uid &&
        record &&
        typeof record.dateKey === 'string' &&
        typeof record.used === 'number' &&
        Number.isFinite(record.used)
      ) {
        quotaMap.set(uid, {
          dateKey: record.dateKey,
          used: Math.max(0, Math.floor(record.used)),
          updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString(),
        });
      }
    }
  } catch {
    // Continue safely in memory if quota file cannot be read
  }
}

function persistNow(): void {
  if (isPersistenceDisabled()) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const today = getUtcDateKey();
    const out: Record<string, StoredQuotaRecord> = {};
    for (const [uid, rec] of quotaMap.entries()) {
      // Prune stale days automatically on write
      if (rec.dateKey === today) {
        out[uid] = rec;
      }
    }
    const tmpFile = `${QUOTA_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(out), 'utf-8');
    fs.renameSync(tmpFile, QUOTA_FILE);
  } catch {
    // Keep enforcing quota in memory if disk write fails
  }
}

export function getQuotaStatus(uid: string, enforced = true): QuotaStatus {
  hydrateOnce();
  const now = new Date();
  const dateKey = getUtcDateKey(now);
  const limit = getDailyQuotaLimit();
  const existing = quotaMap.get(uid);
  const used = existing && existing.dateKey === dateKey ? existing.used : 0;
  return {
    used,
    limit,
    remaining: Math.max(0, limit - used),
    reset_at: getNextUtcMidnightIso(now),
    date_key: dateKey,
    enforced,
  };
}

export function consumeQuota(uid: string, enforced: boolean): QuotaStatus & { allowed: boolean } {
  hydrateOnce();
  const status = getQuotaStatus(uid, enforced);
  if (!enforced) {
    return { ...status, allowed: true };
  }
  if (status.used >= status.limit) {
    return { ...status, remaining: 0, allowed: false };
  }
  const nextUsed = status.used + 1;
  quotaMap.set(uid, {
    dateKey: status.date_key,
    used: nextUsed,
    updatedAt: new Date().toISOString(),
  });
  persistNow();
  return {
    ...status,
    used: nextUsed,
    remaining: Math.max(0, status.limit - nextUsed),
    allowed: true,
  };
}
