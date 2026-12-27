import crypto from 'node:crypto';
import { safeDbErrorTag } from './brl-delivery-store.mjs';

export const DEFAULT_CHECKOUT_RL_WINDOW_SECONDS = 600;
export const DEFAULT_CHECKOUT_RL_MAX_REQUESTS = 15;

export function extractClientIp(req) {
  const nfIp = req?.headers?.get?.('x-nf-client-connection-ip');
  if (nfIp && nfIp.trim()) return nfIp.trim();
  const xff = req?.headers?.get?.('x-forwarded-for');
  if (xff && xff.trim()) {
    const first = xff.split(',')[0].trim();
    if (first) return first;
  }
  return 'unknown';
}

export function hashRateLimitKey(bucket, ip) {
  return crypto
    .createHash('sha256')
    .update(`tb-checkout-rl:v1:${String(bucket || 'default')}:${String(ip || 'unknown')}`)
    .digest('hex');
}

export async function consumeRateLimit(
  sql,
  {
    bucket = 'checkout',
    ip = 'unknown',
    windowSeconds = DEFAULT_CHECKOUT_RL_WINDOW_SECONDS,
    maxRequests = DEFAULT_CHECKOUT_RL_MAX_REQUESTS
  } = {}
) {
  const bucketKey = hashRateLimitKey(bucket, ip);
  const windowSec = Math.max(1, Math.floor(Number(windowSeconds) || DEFAULT_CHECKOUT_RL_WINDOW_SECONDS));
  const limit = Math.max(1, Math.floor(Number(maxRequests) || DEFAULT_CHECKOUT_RL_MAX_REQUESTS));

  const rows = await sql`
    INSERT INTO checkout_rate_limits (bucket_key, window_start, request_count)
    VALUES (${bucketKey}, NOW(), 1)
    ON CONFLICT (bucket_key) DO UPDATE SET
      request_count = CASE
        WHEN checkout_rate_limits.window_start < NOW() - make_interval(secs => ${windowSec}::int)
        THEN 1
        ELSE checkout_rate_limits.request_count + 1
      END,
      window_start = CASE
        WHEN checkout_rate_limits.window_start < NOW() - make_interval(secs => ${windowSec}::int)
        THEN NOW()
        ELSE checkout_rate_limits.window_start
      END
    RETURNING
      request_count,
      GREATEST(
        1,
        CEIL(EXTRACT(EPOCH FROM (window_start + make_interval(secs => ${windowSec}::int) - NOW())))
      )::int AS retry_after_seconds
  `;

  const count = Number(rows?.[0]?.request_count || 1);
  const retryAfterRaw = Number(rows?.[0]?.retry_after_seconds);
  const retryAfterSeconds = Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
    ? retryAfterRaw
    : windowSec;

  return {
    allowed: count <= limit,
    count,
    retryAfterSeconds
  };
}

export async function evaluateCheckoutRateLimit(req, sql, bucket, injectedCheck, options = {}) {
  const ip = extractClientIp(req);
  if (typeof injectedCheck === 'function') {
    return injectedCheck({ bucket, ip, sql });
  }
  if (typeof sql !== 'function') {
    return { allowed: true, count: 0, retryAfterSeconds: DEFAULT_CHECKOUT_RL_WINDOW_SECONDS };
  }
  try {
    return await consumeRateLimit(sql, {
      bucket,
      ip,
      windowSeconds: DEFAULT_CHECKOUT_RL_WINDOW_SECONDS,
      maxRequests: DEFAULT_CHECKOUT_RL_MAX_REQUESTS
    });
  } catch (err) {
    const tag = safeDbErrorTag(err);
    console.error('[rate-limit]', bucket, tag);
    if (options?.failClosed === true) {
      return { allowed: false, count: 0, retryAfterSeconds: 60, failedClosed: true, error: tag };
    }
    return { allowed: true, count: 0, retryAfterSeconds: DEFAULT_CHECKOUT_RL_WINDOW_SECONDS, degraded: true };
  }
}
