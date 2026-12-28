interface Bucket {
  timestamps: number[];
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Lightweight in-memory sliding-window rate limiter keyed by userId + route bucket.
 * Protects paid Sarvam AI proxy routes from runaway loops or accidental spam.
 */
export function createRateLimiter() {
  const buckets = new Map<string, Bucket>();

  return {
    check(
      key: string,
      maxRequests: number,
      windowMs: number,
      nowMs = Date.now()
    ): RateLimitResult {
      const cutoff = nowMs - windowMs;
      const existing = buckets.get(key);
      const timestamps = existing
        ? existing.timestamps.filter((ts) => ts > cutoff)
        : [];

      if (timestamps.length >= maxRequests) {
        const oldest = timestamps[0] ?? nowMs;
        const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
        buckets.set(key, { timestamps });
        return { allowed: false, remaining: 0, retryAfterSec };
      }

      timestamps.push(nowMs);
      buckets.set(key, { timestamps });
      // Gentle pruning when map grows large
      if (buckets.size > 2000) {
        for (const [k, v] of buckets.entries()) {
          if (v.timestamps.every((ts) => ts <= cutoff)) {
            buckets.delete(k);
          }
        }
      }

      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - timestamps.length),
        retryAfterSec: 0,
      };
    },
  };
}
