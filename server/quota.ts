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
const DEFAULT_GUEST_DAILY_LIMIT = 25;
const DEFAULT_GUEST_IP_DAILY_LIMIT = 50;
const quotaMap = new Map<string, StoredQuotaRecord>();
const guestIpMap = new Map<string, string>();
let hydrated = false;

export function registerGuestIpHash(uid: string, ipHash?: string): void {
  if (!uid.startsWith('guest_') || !ipHash) return;
  guestIpMap.set(uid, ipHash);
  if (guestIpMap.size > 5000) {
    const firstKey = guestIpMap.keys().next().value;
    if (firstKey) guestIpMap.delete(firstKey);
  }
}

export function getDailyQuotaLimit(): number {
  const raw = Number(process.env.DAILY_AI_QUOTA_LIMIT);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_DAILY_LIMIT;
  return Math.min(10000, Math.floor(raw));
}

export function getGuestDailyQuotaLimit(): number {
  const raw = Number(process.env.GUEST_DAILY_AI_QUOTA_LIMIT);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_GUEST_DAILY_LIMIT;
  return Math.min(100, Math.floor(raw));
}

export function getGuestIpDailyQuotaLimit(): number {
  const raw = Number(process.env.GUEST_IP_DAILY_AI_QUOTA_LIMIT);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_GUEST_IP_DAILY_LIMIT;
  return Math.min(500, Math.floor(raw));
}

function isGuestId(uid: string): boolean {
  return uid.startsWith('guest_');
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

function readBucketUsed(key: string, dateKey: string): number {
  const existing = quotaMap.get(key);
  return existing && existing.dateKey === dateKey ? existing.used : 0;
}

export function getQuotaStatus(uid: string, enforced = true, ipHash?: string): QuotaStatus {
  hydrateOnce();
  const now = new Date();
  const dateKey = getUtcDateKey(now);
  const guest = isGuestId(uid);
  const resolvedIpHash = ipHash ?? (guest ? guestIpMap.get(uid) : undefined);
  const limit = guest ? getGuestDailyQuotaLimit() : getDailyQuotaLimit();
  const sessionUsed = readBucketUsed(uid, dateKey);
  let remaining = Math.max(0, limit - sessionUsed);
  let used = sessionUsed;

  if (guest && resolvedIpHash) {
    const ipLimit = getGuestIpDailyQuotaLimit();
    const ipUsed = readBucketUsed(`guest_ip:${resolvedIpHash}`, dateKey);
    const ipRemaining = Math.max(0, ipLimit - ipUsed);
    if (ipRemaining < remaining) {
      remaining = ipRemaining;
      used = Math.max(used, limit - remaining);
    }
  }

  return {
    used,
    limit,
    remaining,
    reset_at: getNextUtcMidnightIso(now),
    date_key: dateKey,
    enforced,
    is_guest: guest,
  };
}

export function consumeQuota(
  uid: string,
  enforced: boolean,
  ipHash?: string
): QuotaStatus & { allowed: boolean } {
  hydrateOnce();
  const guest = isGuestId(uid);
  const resolvedIpHash = ipHash ?? (guest ? guestIpMap.get(uid) : undefined);
  const status = getQuotaStatus(uid, enforced, resolvedIpHash);
  if (!enforced) {
    return { ...status, allowed: true };
  }
  const sessionUsed = readBucketUsed(uid, status.date_key);
  const sessionLimit = guest ? getGuestDailyQuotaLimit() : getDailyQuotaLimit();

  if (sessionUsed >= sessionLimit) {
    return { ...status, remaining: 0, allowed: false };
  }

  if (guest && resolvedIpHash) {
    const ipKey = `guest_ip:${resolvedIpHash}`;
    const ipUsed = readBucketUsed(ipKey, status.date_key);
    const ipLimit = getGuestIpDailyQuotaLimit();
    if (ipUsed >= ipLimit) {
      return { ...status, remaining: 0, allowed: false };
    }
    quotaMap.set(ipKey, {
      dateKey: status.date_key,
      used: ipUsed + 1,
      updatedAt: new Date().toISOString(),
    });
  }

  quotaMap.set(uid, {
    dateKey: status.date_key,
    used: sessionUsed + 1,
    updatedAt: new Date().toISOString(),
  });
  persistNow();

  const updated = getQuotaStatus(uid, enforced, resolvedIpHash);
  return {
    ...updated,
    allowed: true,
  };
}
