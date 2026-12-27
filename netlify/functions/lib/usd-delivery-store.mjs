import crypto from 'node:crypto';

export const USD_ACTIVE_STATUSES = Object.freeze([
  'pending_retry',
  'invited_pending',
  'partial_error',
  'failed',
  'processing'
]);

export const USD_TERMINAL_STATUSES = Object.freeze([
  'enrolled_v3',
  'exhausted',
  'invite_timeout_manual',
  'invite_manual_required'
]);

export const DEFAULT_WEBHOOK_LEASE_SECONDS = 60;
export const DEFAULT_RECONCILE_LEASE_SECONDS = 90;
export const DEFAULT_MAX_ATTEMPTS = 8;
export const DEFAULT_MAX_POLLS = 12;

const schemaReadyBySql = new WeakMap();

/**
 * Extracts only a non-sensitive error code/type so WaddlerQueryError messages
 * (which embed SQL parameters including customer_email) are never logged.
 */
export function safeDbErrorTag(err) {
  const code = err?.cause?.code || err?.code;
  if (code && /^[A-Za-z0-9_.-]{1,40}$/.test(String(code))) {
    return String(code);
  }
  const name = err?.name;
  if (name && /^[A-Za-z0-9_]{1,40}$/.test(String(name))) {
    return String(name);
  }
  return 'db_error';
}

export async function ensureUsdDeliverySchema(sql) {
  if (typeof sql !== 'function') {
    throw new Error('SQL client function is required');
  }
  const existing = schemaReadyBySql.get(sql);
  if (existing) return existing;

  const promise = (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS usd_delivery_jobs (
        order_id TEXT PRIMARY KEY,
        customer_email TEXT NOT NULL,
        cakto_product_id TEXT,
        item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        areas_state JSONB NOT NULL DEFAULT '[]'::jsonb,
        overall_status TEXT NOT NULL DEFAULT 'processing',
        attempt_count INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 8,
        poll_count INTEGER NOT NULL DEFAULT 0,
        max_polls INTEGER NOT NULL DEFAULT 12,
        next_retry_at TIMESTAMPTZ,
        lease_token UUID,
        lease_expires_at TIMESTAMPTZ,
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT usd_delivery_jobs_status_chk CHECK (
          overall_status IN (
            'processing',
            'pending_retry',
            'invited_pending',
            'partial_error',
            'failed',
            'enrolled_v3',
            'exhausted',
            'invite_timeout_manual',
            'invite_manual_required'
          )
        )
      )
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_usd_delivery_jobs_due
      ON usd_delivery_jobs (next_retry_at, updated_at)
      WHERE overall_status IN ('pending_retry', 'invited_pending', 'partial_error', 'failed', 'processing')
    `;
  })().catch((err) => {
    schemaReadyBySql.delete(sql);
    throw err;
  });

  schemaReadyBySql.set(sql, promise);
  return promise;
}

function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_err) {
      return [];
    }
  }
  return [];
}

function parseJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (_err) {
      return null;
    }
  }
  return null;
}

function normalizeJobRow(row) {
  return {
    orderId: row.order_id,
    customerEmail: row.customer_email,
    caktoProductId: row.cakto_product_id || null,
    itemIds: parseJsonArray(row.item_ids),
    areasState: parseJsonArray(row.prev_areas_state ?? row.areas_state),
    prevStatus: row.prev_status ?? row.overall_status ?? 'processing',
    attemptCount: Number(row.prev_attempt_count ?? row.attempt_count ?? 0),
    pollCount: Number(row.prev_poll_count ?? row.poll_count ?? 0),
    maxAttempts: Number(row.prev_max_attempts ?? row.max_attempts ?? DEFAULT_MAX_ATTEMPTS),
    maxPolls: Number(row.prev_max_polls ?? row.max_polls ?? DEFAULT_MAX_POLLS),
    leaseToken: row.lease_token || null,
    leaseExpiresAt: row.lease_expires_at || null
  };
}

export function seedAreasFromLegacyStatus(areas, legacyStatusObj, nowIso) {
  const activeIds = new Set();
  const invitedIds = new Set();
  const candidates = [
    ...(Array.isArray(legacyStatusObj?.enrolled) ? legacyStatusObj.enrolled : []),
    ...(Array.isArray(legacyStatusObj?.invited) ? legacyStatusObj.invited : []),
    ...(Array.isArray(legacyStatusObj?.results) ? legacyStatusObj.results : [])
  ];
  for (const entry of candidates) {
    if (!entry?.memberAreaId) continue;
    if (entry.status === 'enrolled_active') activeIds.add(entry.memberAreaId);
    else if (entry.status === 'invited_pending') invitedIds.add(entry.memberAreaId);
  }

  return areas.map((area) => {
    const isActive = activeIds.has(area.memberAreaId);
    const isInvited = !isActive && invitedIds.has(area.memberAreaId);
    return {
      irId: area.irId,
      memberAreaId: area.memberAreaId,
      status: isActive ? 'enrolled_active' : (isInvited ? 'invited_pending' : 'pending'),
      inviteSent: isInvited,
      inviteSentAt: isInvited ? nowIso : null,
      inviteId: null,
      inviteExpiresAt: null,
      // Legacy cakto_webhook_orders never tracked postDispatchedAt; always force read-only preflight.
      postDispatchedAt: nowIso,
      importId: null,
      lastError: null,
      updatedAt: nowIso
    };
  });
}

async function inspectLegacyWebhookOrder(sql, orderId, areas, nowIso) {
  const rows = await sql`
    SELECT order_id, enrollment_status, processed_at,
           (processed_at > NOW() - INTERVAL '60 seconds') AS is_recent
    FROM cakto_webhook_orders
    WHERE order_id = ${orderId}
    LIMIT 1
  `;
  const row = rows?.[0];
  if (!row) return { exists: false };

  const statusObj = parseJsonObject(row.enrollment_status);
  const st = String(statusObj?.status || '').trim();
  if (st === 'enrolled_v3') {
    return { exists: true, action: 'duplicate', status: 'enrolled_v3' };
  }
  if ((row.enrollment_status == null || st === 'processing') && row.is_recent === true) {
    return { exists: true, action: 'in_progress', status: st || 'processing' };
  }
  return {
    exists: true,
    action: 'seed',
    prevStatus: st || 'failed',
    seededAreas: seedAreasFromLegacyStatus(areas, statusObj, nowIso)
  };
}

export async function claimJobForWebhook(
  sql,
  {
    orderId,
    customerEmail,
    caktoProductId = null,
    itemIds = [],
    areas = [],
    leaseSeconds = DEFAULT_WEBHOOK_LEASE_SECONDS,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    maxPolls = DEFAULT_MAX_POLLS,
    nowIso = new Date().toISOString(),
    checkLegacy = true
  }
) {
  const safeLease = Math.max(15, Math.floor(Number(leaseSeconds) || DEFAULT_WEBHOOK_LEASE_SECONDS));
  const leaseToken = crypto.randomUUID();
  let initialAreas = areas.map((area) => ({
    irId: area.irId,
    memberAreaId: area.memberAreaId,
    status: 'pending',
    inviteSent: false,
    inviteSentAt: null,
    inviteId: null,
    inviteExpiresAt: null,
    postDispatchedAt: null,
    importId: null,
    lastError: null,
    updatedAt: nowIso
  }));
  let initialPrevStatus = 'processing';
  let seededFromLegacy = false;

  if (checkLegacy) {
    const existingNew = await sql`
      SELECT order_id FROM usd_delivery_jobs WHERE order_id = ${orderId} LIMIT 1
    `;
    if (!existingNew?.length) {
      const legacy = await inspectLegacyWebhookOrder(sql, orderId, areas, nowIso);
      if (legacy.action === 'duplicate') return { action: 'duplicate', status: legacy.status };
      if (legacy.action === 'in_progress') return { action: 'in_progress', status: legacy.status };
      if (legacy.action === 'seed') {
        initialAreas = legacy.seededAreas;
        initialPrevStatus = legacy.prevStatus;
        seededFromLegacy = true;
      }
    }
  }

  const inserted = await sql`
    INSERT INTO usd_delivery_jobs (
      order_id,
      customer_email,
      cakto_product_id,
      item_ids,
      areas_state,
      overall_status,
      attempt_count,
      max_attempts,
      poll_count,
      max_polls,
      lease_token,
      lease_expires_at,
      created_at,
      updated_at
    )
    VALUES (
      ${orderId},
      ${customerEmail},
      ${caktoProductId || null},
      ${JSON.stringify(itemIds)}::jsonb,
      ${JSON.stringify(initialAreas)}::jsonb,
      'processing',
      0,
      ${maxAttempts},
      0,
      ${maxPolls},
      ${leaseToken}::uuid,
      NOW() + make_interval(secs => ${safeLease}::int),
      NOW(),
      NOW()
    )
    ON CONFLICT (order_id) DO NOTHING
    RETURNING
      order_id,
      customer_email,
      cakto_product_id,
      item_ids,
      areas_state,
      overall_status,
      attempt_count,
      poll_count,
      max_attempts,
      max_polls,
      lease_token,
      lease_expires_at
  `;

  if (inserted?.length > 0) {
    return {
      action: seededFromLegacy ? 'resume' : 'fresh',
      job: { ...normalizeJobRow(inserted[0]), prevStatus: initialPrevStatus }
    };
  }

  const resumed = await sql`
    UPDATE usd_delivery_jobs AS t
    SET overall_status = 'processing',
        lease_token = ${leaseToken}::uuid,
        lease_expires_at = NOW() + make_interval(secs => ${safeLease}::int),
        next_retry_at = NULL,
        updated_at = NOW()
    FROM (
      SELECT
        order_id,
        overall_status AS prev_status,
        areas_state AS prev_areas_state,
        attempt_count AS prev_attempt_count,
        poll_count AS prev_poll_count,
        max_attempts AS prev_max_attempts,
        max_polls AS prev_max_polls
      FROM usd_delivery_jobs
      WHERE order_id = ${orderId}
        AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
        AND (
          overall_status IN ('pending_retry', 'partial_error', 'failed', 'processing')
          OR (
            overall_status = 'invited_pending'
            AND (next_retry_at IS NULL OR next_retry_at <= NOW())
          )
        )
      FOR UPDATE
    ) AS prev
    WHERE t.order_id = prev.order_id
    RETURNING
      t.order_id,
      t.customer_email,
      t.cakto_product_id,
      t.item_ids,
      t.lease_token,
      t.lease_expires_at,
      prev.prev_status,
      prev.prev_areas_state,
      prev.prev_attempt_count,
      prev.prev_poll_count,
      prev.prev_max_attempts,
      prev.prev_max_polls
  `;

  if (resumed?.length > 0) {
    return { action: 'resume', job: normalizeJobRow(resumed[0]) };
  }

  const currentRows = await sql`
    SELECT order_id, overall_status, next_retry_at, lease_expires_at
    FROM usd_delivery_jobs
    WHERE order_id = ${orderId}
    LIMIT 1
  `;
  const current = currentRows?.[0];
  const status = String(current?.overall_status || '');
  if (status === 'enrolled_v3') {
    return { action: 'duplicate', status };
  }
  if (USD_TERMINAL_STATUSES.includes(status)) {
    return { action: 'terminal', status };
  }
  return {
    action: 'in_progress',
    status: status || 'processing',
    nextRetryAt: current?.next_retry_at || null
  };
}

export async function claimDueJobsForReconcile(
  sql,
  {
    limit = 10,
    leaseSeconds = DEFAULT_RECONCILE_LEASE_SECONDS
  } = {}
) {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
  const safeLease = Math.max(15, Math.floor(Number(leaseSeconds) || DEFAULT_RECONCILE_LEASE_SECONDS));

  const rows = await sql`
    WITH due AS (
      SELECT
        order_id,
        overall_status AS prev_status,
        areas_state AS prev_areas_state,
        attempt_count AS prev_attempt_count,
        poll_count AS prev_poll_count,
        max_attempts AS prev_max_attempts,
        max_polls AS prev_max_polls
      FROM usd_delivery_jobs
      WHERE (
        overall_status IN ('pending_retry', 'invited_pending', 'partial_error', 'failed')
        AND (next_retry_at IS NULL OR next_retry_at <= NOW())
        AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
      )
      OR (
        overall_status = 'processing'
        AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
      )
      ORDER BY COALESCE(next_retry_at, lease_expires_at, updated_at) ASC
      LIMIT ${safeLimit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE usd_delivery_jobs AS t
    SET overall_status = 'processing',
        lease_token = gen_random_uuid(),
        lease_expires_at = NOW() + make_interval(secs => ${safeLease}::int),
        updated_at = NOW()
    FROM due
    WHERE t.order_id = due.order_id
    RETURNING
      t.order_id,
      t.customer_email,
      t.cakto_product_id,
      t.item_ids,
      t.lease_token,
      t.lease_expires_at,
      due.prev_status,
      due.prev_areas_state,
      due.prev_attempt_count,
      due.prev_poll_count,
      due.prev_max_attempts,
      due.prev_max_polls
  `;

  return (rows || []).map(normalizeJobRow);
}

export async function checkpointAreasState(sql, { orderId, leaseToken, areasState }) {
  if (!orderId || !leaseToken) {
    return { saved: false, fencedOut: true };
  }
  const rows = await sql`
    UPDATE usd_delivery_jobs
    SET areas_state = ${JSON.stringify(areasState)}::jsonb,
        updated_at = NOW()
    WHERE order_id = ${orderId}
      AND lease_token = ${leaseToken}::uuid
      AND (lease_expires_at IS NOT NULL AND lease_expires_at > NOW())
    RETURNING order_id
  `;
  const saved = Boolean(rows?.length > 0);
  return { saved, fencedOut: !saved };
}

export async function saveJobOutcome(
  sql,
  {
    orderId,
    leaseToken,
    areasState,
    overallStatus,
    attemptCount,
    pollCount,
    nextRetryAt = null,
    lastError = null
  }
) {
  if (!orderId || !leaseToken) {
    return { saved: false, fencedOut: true };
  }
  const rows = await sql`
    UPDATE usd_delivery_jobs
    SET areas_state = ${JSON.stringify(areasState)}::jsonb,
        overall_status = ${overallStatus},
        attempt_count = ${attemptCount},
        poll_count = ${pollCount},
        next_retry_at = ${nextRetryAt}::timestamptz,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error = ${lastError || null},
        updated_at = NOW()
    WHERE order_id = ${orderId}
      AND lease_token = ${leaseToken}::uuid
      AND (lease_expires_at IS NOT NULL AND lease_expires_at > NOW())
    RETURNING order_id, overall_status
  `;
  const saved = Boolean(rows?.length > 0);
  return { saved, fencedOut: !saved };
}

export async function mirrorLegacyOrderSummary(sql, { orderId, customerEmail, caktoProductId, itemIds, outcome }) {
  if (typeof sql !== 'function' || !orderId) return;
  const legacyPayload = {
    status: outcome.overallStatus,
    enrolled: outcome.summary?.enrolled || [],
    invited: outcome.summary?.invited || [],
    errors: outcome.summary?.errors || [],
    manual: outcome.summary?.manual || [],
    results: outcome.areasState || [],
    count: outcome.summary?.count || 0,
    invitedCount: outcome.summary?.invitedCount || 0,
    errorCount: outcome.summary?.errorCount || 0,
    manualCount: outcome.summary?.manualCount || 0,
    attemptCount: outcome.attemptCount,
    pollCount: outcome.pollCount,
    nextRetryAt: outcome.nextRetryAt || null
  };
  await sql`
    INSERT INTO cakto_webhook_orders (
      order_id,
      customer_email,
      cakto_product_id,
      item_ids,
      enrollment_status,
      ga4_sent,
      processed_at
    )
    VALUES (
      ${orderId},
      ${customerEmail},
      ${caktoProductId || null},
      ${JSON.stringify(itemIds || [])}::jsonb,
      ${JSON.stringify(legacyPayload)}::jsonb,
      FALSE,
      NOW()
    )
    ON CONFLICT (order_id) DO UPDATE SET
      enrollment_status = EXCLUDED.enrollment_status,
      ga4_sent = cakto_webhook_orders.ga4_sent,
      processed_at = NOW()
    WHERE COALESCE(cakto_webhook_orders.enrollment_status->>'status', '') NOT IN (
      'enrolled_v3',
      'exhausted',
      'invite_timeout_manual',
      'invite_manual_required'
    )
  `;
}
