import crypto from 'node:crypto';

export const BRL_ACTIVE_STATUSES = Object.freeze([
  'pending_retry',
  'invited_pending',
  'partial_error',
  'failed',
  'processing'
]);

export const BRL_TERMINAL_STATUSES = Object.freeze([
  'enrolled_v3',
  'exhausted',
  'invite_timeout_manual',
  'invite_manual_required',
  'order_not_paid'
]);

export const DEFAULT_BRL_WEBHOOK_LEASE_SECONDS = 60;
export const DEFAULT_BRL_RECONCILE_LEASE_SECONDS = 90;
export const DEFAULT_BRL_MAX_ATTEMPTS = 8;
export const DEFAULT_BRL_MAX_POLLS = 12;

const schemaReadyBySql = new WeakMap();

/**
 * Extracts only a non-sensitive error code/type so SQL parameter values
 * (which may include customer_email) are never written to logs.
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

export async function ensureBrlDeliverySchema(sql) {
  if (typeof sql !== 'function') {
    throw new Error('SQL client function is required');
  }
  const existing = schemaReadyBySql.get(sql);
  if (existing) return existing;

  const promise = (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS brl_delivery_jobs (
        order_id TEXT PRIMARY KEY,
        raw_order_id TEXT NOT NULL,
        customer_email TEXT NOT NULL,
        cakto_product_id TEXT,
        item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        areas_state JSONB NOT NULL DEFAULT '[]'::jsonb,
        overall_status TEXT NOT NULL DEFAULT 'processing',
        order_verified_paid BOOLEAN NOT NULL DEFAULT FALSE,
        ga4_sent BOOLEAN NOT NULL DEFAULT FALSE,
        ga4_skipped BOOLEAN NOT NULL DEFAULT FALSE,
        legacy_license_sent BOOLEAN NOT NULL DEFAULT FALSE,
        legacy_license_skipped BOOLEAN NOT NULL DEFAULT FALSE,
        side_effects_attempts INTEGER NOT NULL DEFAULT 0,
        side_effects_next_retry_at TIMESTAMPTZ,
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
        CONSTRAINT brl_delivery_jobs_status_chk CHECK (
          overall_status IN (
            'processing',
            'pending_retry',
            'invited_pending',
            'partial_error',
            'failed',
            'enrolled_v3',
            'exhausted',
            'invite_timeout_manual',
            'invite_manual_required',
            'order_not_paid'
          )
        )
      )
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_brl_delivery_jobs_due
      ON brl_delivery_jobs (next_retry_at, updated_at)
      WHERE overall_status IN ('pending_retry', 'invited_pending', 'partial_error', 'failed', 'processing')
    `;
    await sql`ALTER TABLE brl_delivery_jobs ADD COLUMN IF NOT EXISTS ga4_skipped BOOLEAN NOT NULL DEFAULT FALSE`;
    await sql`ALTER TABLE brl_delivery_jobs ADD COLUMN IF NOT EXISTS legacy_license_skipped BOOLEAN NOT NULL DEFAULT FALSE`;
    await sql`ALTER TABLE brl_delivery_jobs ADD COLUMN IF NOT EXISTS side_effects_attempts INTEGER NOT NULL DEFAULT 0`;
    await sql`ALTER TABLE brl_delivery_jobs ADD COLUMN IF NOT EXISTS side_effects_next_retry_at TIMESTAMPTZ`;
    await sql`
      CREATE INDEX IF NOT EXISTS idx_brl_delivery_jobs_side_effects_due
      ON brl_delivery_jobs (side_effects_next_retry_at)
      WHERE overall_status = 'enrolled_v3' AND side_effects_next_retry_at IS NOT NULL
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
    rawOrderId: row.raw_order_id || String(row.order_id || '').replace(/^brl:/, ''),
    customerEmail: row.customer_email,
    caktoProductId: row.cakto_product_id || null,
    itemIds: parseJsonArray(row.item_ids),
    areasState: parseJsonArray(row.prev_areas_state ?? row.areas_state),
    prevStatus: row.prev_status ?? row.overall_status ?? 'processing',
    orderVerifiedPaid: Boolean(row.prev_order_verified_paid ?? row.order_verified_paid ?? false),
    ga4Sent: Boolean(row.prev_ga4_sent ?? row.ga4_sent ?? false),
    ga4Skipped: Boolean(row.prev_ga4_skipped ?? row.ga4_skipped ?? false),
    legacyLicenseSent: Boolean(row.prev_legacy_license_sent ?? row.legacy_license_sent ?? false),
    legacyLicenseSkipped: Boolean(row.prev_legacy_license_skipped ?? row.legacy_license_skipped ?? false),
    sideEffectsAttempts: Number(row.prev_side_effects_attempts ?? row.side_effects_attempts ?? 0),
    attemptCount: Number(row.prev_attempt_count ?? row.attempt_count ?? 0),
    pollCount: Number(row.prev_poll_count ?? row.poll_count ?? 0),
    maxAttempts: Number(row.prev_max_attempts ?? row.max_attempts ?? DEFAULT_BRL_MAX_ATTEMPTS),
    maxPolls: Number(row.prev_max_polls ?? row.max_polls ?? DEFAULT_BRL_MAX_POLLS),
    leaseToken: row.lease_token || null,
    leaseExpiresAt: row.lease_expires_at || null
  };
}

/**
 * Seeds per-area durable state from legacy cakto_webhook_orders rows.
 * Supports both legacy array `enrolledAreas: string[]` and durable `enrolled`/`invited`/`results`.
 * Always sets postDispatchedAt so read-only preflight runs before any re-POST.
 */
export function seedBrlAreasFromLegacyStatus(areas, legacyStatusObj, nowIso) {
  const activeIds = new Set();
  const invitedIds = new Set();

  const legacyAreaStrings = Array.isArray(legacyStatusObj?.enrolledAreas)
    ? legacyStatusObj.enrolledAreas
    : [];
  for (const id of legacyAreaStrings) {
    if (typeof id === 'string' && id.trim()) activeIds.add(id.trim());
  }

  const structured = [
    ...(Array.isArray(legacyStatusObj?.enrolled) ? legacyStatusObj.enrolled : []),
    ...(Array.isArray(legacyStatusObj?.invited) ? legacyStatusObj.invited : []),
    ...(Array.isArray(legacyStatusObj?.results) ? legacyStatusObj.results : [])
  ];
  for (const entry of structured) {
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
      postDispatchedAt: nowIso,
      importId: null,
      lastError: null,
      updatedAt: nowIso
    };
  });
}

async function inspectLegacyBrlWebhookOrder(sql, rawOrderId, areas, nowIso) {
  const rows = await sql`
    SELECT order_id, enrollment_status, ga4_sent, processed_at,
           (processed_at > NOW() - INTERVAL '60 seconds') AS is_recent
    FROM cakto_webhook_orders
    WHERE order_id = ${rawOrderId}
    LIMIT 1
  `;
  const row = rows?.[0];
  if (!row) return { exists: false };

  const statusObj = parseJsonObject(row.enrollment_status);
  const st = String(statusObj?.status || '').trim();
  if (BRL_TERMINAL_STATUSES.includes(st) || st === 'legacy_only') {
    return { exists: true, action: 'duplicate', status: st };
  }
  if ((row.enrollment_status == null || st === 'processing') && row.is_recent === true) {
    return { exists: true, action: 'in_progress', status: st || 'processing' };
  }
  return {
    exists: true,
    action: 'seed',
    prevStatus: st || 'failed',
    ga4Sent: Boolean(row.ga4_sent),
    seededAreas: seedBrlAreasFromLegacyStatus(areas, statusObj, nowIso)
  };
}

export async function claimBrlJobForWebhook(
  sql,
  {
    orderId,
    rawOrderId,
    customerEmail,
    caktoProductId = null,
    itemIds = [],
    areas = [],
    orderVerifiedPaid = false,
    leaseSeconds = DEFAULT_BRL_WEBHOOK_LEASE_SECONDS,
    maxAttempts = DEFAULT_BRL_MAX_ATTEMPTS,
    maxPolls = DEFAULT_BRL_MAX_POLLS,
    nowIso = new Date().toISOString(),
    checkLegacy = true
  }
) {
  const safeLease = Math.max(15, Math.floor(Number(leaseSeconds) || DEFAULT_BRL_WEBHOOK_LEASE_SECONDS));
  const resolvedRawId = String(rawOrderId || String(orderId || '').replace(/^brl:/, '')).trim();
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
  let initialGa4Sent = false;
  let seededFromLegacy = false;

  if (checkLegacy && resolvedRawId) {
    const existingNew = await sql`
      SELECT order_id FROM brl_delivery_jobs WHERE order_id = ${orderId} LIMIT 1
    `;
    if (!existingNew?.length) {
      const legacy = await inspectLegacyBrlWebhookOrder(sql, resolvedRawId, areas, nowIso);
      if (legacy.action === 'duplicate') return { action: 'duplicate', status: legacy.status };
      if (legacy.action === 'in_progress') return { action: 'in_progress', status: legacy.status };
      if (legacy.action === 'seed') {
        initialAreas = legacy.seededAreas;
        initialPrevStatus = legacy.prevStatus;
        initialGa4Sent = Boolean(legacy.ga4Sent);
        seededFromLegacy = true;
      }
    }
  }

  const inserted = await sql`
    INSERT INTO brl_delivery_jobs (
      order_id,
      raw_order_id,
      customer_email,
      cakto_product_id,
      item_ids,
      areas_state,
      overall_status,
      order_verified_paid,
      ga4_sent,
      legacy_license_sent,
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
      ${resolvedRawId},
      ${customerEmail},
      ${caktoProductId || null},
      ${JSON.stringify(itemIds)}::jsonb,
      ${JSON.stringify(initialAreas)}::jsonb,
      'processing',
      ${Boolean(orderVerifiedPaid)},
      ${initialGa4Sent},
      FALSE,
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
      raw_order_id,
      customer_email,
      cakto_product_id,
      item_ids,
      areas_state,
      overall_status,
      order_verified_paid,
      ga4_sent,
      legacy_license_sent,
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
    UPDATE brl_delivery_jobs AS t
    SET overall_status = 'processing',
        order_verified_paid = t.order_verified_paid OR ${Boolean(orderVerifiedPaid)},
        lease_token = ${leaseToken}::uuid,
        lease_expires_at = NOW() + make_interval(secs => ${safeLease}::int),
        next_retry_at = NULL,
        updated_at = NOW()
    FROM (
      SELECT
        order_id,
        overall_status AS prev_status,
        areas_state AS prev_areas_state,
        order_verified_paid AS prev_order_verified_paid,
        ga4_sent AS prev_ga4_sent,
        ga4_skipped AS prev_ga4_skipped,
        legacy_license_sent AS prev_legacy_license_sent,
        legacy_license_skipped AS prev_legacy_license_skipped,
        side_effects_attempts AS prev_side_effects_attempts,
        attempt_count AS prev_attempt_count,
        poll_count AS prev_poll_count,
        max_attempts AS prev_max_attempts,
        max_polls AS prev_max_polls
      FROM brl_delivery_jobs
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
      t.raw_order_id,
      t.customer_email,
      t.cakto_product_id,
      t.item_ids,
      t.order_verified_paid,
      t.ga4_sent,
      t.ga4_skipped,
      t.legacy_license_sent,
      t.legacy_license_skipped,
      t.side_effects_attempts,
      t.lease_token,
      t.lease_expires_at,
      prev.prev_status,
      prev.prev_areas_state,
      prev.prev_ga4_skipped,
      prev.prev_legacy_license_skipped,
      prev.prev_side_effects_attempts,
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
    FROM brl_delivery_jobs
    WHERE order_id = ${orderId}
    LIMIT 1
  `;
  const current = currentRows?.[0];
  const status = String(current?.overall_status || '');
  if (status === 'enrolled_v3') {
    return { action: 'duplicate', status };
  }
  if (BRL_TERMINAL_STATUSES.includes(status)) {
    return { action: 'terminal', status };
  }
  return {
    action: 'in_progress',
    status: status || 'processing',
    nextRetryAt: current?.next_retry_at || null
  };
}

export async function claimDueBrlJobsForReconcile(
  sql,
  {
    limit = 10,
    leaseSeconds = DEFAULT_BRL_RECONCILE_LEASE_SECONDS
  } = {}
) {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
  const safeLease = Math.max(15, Math.floor(Number(leaseSeconds) || DEFAULT_BRL_RECONCILE_LEASE_SECONDS));

  const rows = await sql`
    WITH due AS (
      SELECT
        order_id,
        overall_status AS prev_status,
        areas_state AS prev_areas_state,
        order_verified_paid AS prev_order_verified_paid,
        ga4_sent AS prev_ga4_sent,
        ga4_skipped AS prev_ga4_skipped,
        legacy_license_sent AS prev_legacy_license_sent,
        legacy_license_skipped AS prev_legacy_license_skipped,
        side_effects_attempts AS prev_side_effects_attempts,
        attempt_count AS prev_attempt_count,
        poll_count AS prev_poll_count,
        max_attempts AS prev_max_attempts,
        max_polls AS prev_max_polls
      FROM brl_delivery_jobs
      WHERE (
        overall_status IN ('pending_retry', 'invited_pending', 'partial_error', 'failed')
        AND (next_retry_at IS NULL OR next_retry_at <= NOW())
        AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
      )
      OR (
        overall_status = 'processing'
        AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
      )
      OR (
        overall_status = 'enrolled_v3'
        AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
        AND side_effects_attempts < max_attempts
        AND side_effects_next_retry_at IS NOT NULL
        AND side_effects_next_retry_at <= NOW()
        AND (
          (ga4_sent = FALSE AND ga4_skipped = FALSE)
          OR (legacy_license_sent = FALSE AND legacy_license_skipped = FALSE)
        )
      )
      ORDER BY COALESCE(next_retry_at, side_effects_next_retry_at, lease_expires_at, updated_at) ASC
      LIMIT ${safeLimit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE brl_delivery_jobs AS t
    SET overall_status = 'processing',
        lease_token = gen_random_uuid(),
        lease_expires_at = NOW() + make_interval(secs => ${safeLease}::int),
        updated_at = NOW()
    FROM due
    WHERE t.order_id = due.order_id
    RETURNING
      t.order_id,
      t.raw_order_id,
      t.customer_email,
      t.cakto_product_id,
      t.item_ids,
      t.order_verified_paid,
      t.ga4_sent,
      t.ga4_skipped,
      t.legacy_license_sent,
      t.legacy_license_skipped,
      t.side_effects_attempts,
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

export async function checkpointBrlAreasState(sql, { orderId, leaseToken, areasState }) {
  if (!orderId || !leaseToken) {
    return { saved: false, fencedOut: true };
  }
  const rows = await sql`
    UPDATE brl_delivery_jobs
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

export async function markBrlOrderVerifiedPaid(sql, { orderId, leaseToken }) {
  if (!orderId || !leaseToken) {
    return { saved: false, fencedOut: true };
  }
  const rows = await sql`
    UPDATE brl_delivery_jobs
    SET order_verified_paid = TRUE,
        updated_at = NOW()
    WHERE order_id = ${orderId}
      AND lease_token = ${leaseToken}::uuid
      AND (lease_expires_at IS NOT NULL AND lease_expires_at > NOW())
    RETURNING order_id
  `;
  const saved = Boolean(rows?.length > 0);
  return { saved, fencedOut: !saved };
}

export async function updateBrlJobCustomerEmail(sql, { orderId, leaseToken, customerEmail }) {
  if (!orderId || !leaseToken || !customerEmail) {
    return { saved: false, fencedOut: true };
  }
  const rows = await sql`
    UPDATE brl_delivery_jobs
    SET customer_email = ${String(customerEmail).trim().toLowerCase()},
        updated_at = NOW()
    WHERE order_id = ${orderId}
      AND lease_token = ${leaseToken}::uuid
      AND (lease_expires_at IS NOT NULL AND lease_expires_at > NOW())
    RETURNING order_id
  `;
  const saved = Boolean(rows?.length > 0);
  return { saved, fencedOut: !saved };
}

export async function getBrlJobSideEffectState(sql, { orderId, leaseToken }) {
  if (!orderId || !leaseToken) {
    return { found: false, fencedOut: true };
  }
  const rows = await sql`
    SELECT ga4_sent, ga4_skipped, legacy_license_sent, legacy_license_skipped
    FROM brl_delivery_jobs
    WHERE order_id = ${orderId}
      AND lease_token = ${leaseToken}::uuid
      AND (lease_expires_at IS NOT NULL AND lease_expires_at > NOW())
    LIMIT 1
  `;
  if (!rows?.length) {
    return { found: false, fencedOut: true };
  }
  return {
    found: true,
    fencedOut: false,
    ga4Sent: Boolean(rows[0].ga4_sent),
    ga4Skipped: Boolean(rows[0].ga4_skipped),
    legacyLicenseSent: Boolean(rows[0].legacy_license_sent),
    legacyLicenseSkipped: Boolean(rows[0].legacy_license_skipped)
  };
}

export async function markBrlSideEffects(sql, { orderId, leaseToken, ga4Sent, ga4Skipped = false, legacyLicenseSent, legacyLicenseSkipped = false }) {
  if (!orderId || !leaseToken) {
    return { saved: false, fencedOut: true };
  }
  const rows = await sql`
    UPDATE brl_delivery_jobs
    SET ga4_sent = ga4_sent OR ${Boolean(ga4Sent)},
        ga4_skipped = ga4_skipped OR ${Boolean(ga4Skipped)},
        legacy_license_sent = legacy_license_sent OR ${Boolean(legacyLicenseSent)},
        legacy_license_skipped = legacy_license_skipped OR ${Boolean(legacyLicenseSkipped)},
        updated_at = NOW()
    WHERE order_id = ${orderId}
      AND lease_token = ${leaseToken}::uuid
      AND (lease_expires_at IS NOT NULL AND lease_expires_at > NOW())
    RETURNING order_id
  `;
  const saved = Boolean(rows?.length > 0);
  return { saved, fencedOut: !saved };
}

export async function saveBrlJobOutcome(
  sql,
  {
    orderId,
    leaseToken,
    areasState,
    overallStatus,
    attemptCount,
    pollCount,
    nextRetryAt = null,
    lastError = null,
    ga4Sent = false,
    ga4Skipped = false,
    legacyLicenseSent = false,
    legacyLicenseSkipped = false,
    sideEffectsAttempts = 0,
    sideEffectsNextRetryAt = null
  }
) {
  if (!orderId || !leaseToken) {
    return { saved: false, fencedOut: true };
  }
  const rows = await sql`
    UPDATE brl_delivery_jobs
    SET areas_state = ${JSON.stringify(areasState)}::jsonb,
        overall_status = ${overallStatus},
        attempt_count = ${attemptCount},
        poll_count = ${pollCount},
        next_retry_at = ${nextRetryAt}::timestamptz,
        ga4_sent = ga4_sent OR ${Boolean(ga4Sent)},
        ga4_skipped = ga4_skipped OR ${Boolean(ga4Skipped)},
        legacy_license_sent = legacy_license_sent OR ${Boolean(legacyLicenseSent)},
        legacy_license_skipped = legacy_license_skipped OR ${Boolean(legacyLicenseSkipped)},
        side_effects_attempts = CASE
          WHEN ${overallStatus} = 'enrolled_v3'
            AND (ga4_sent OR ${Boolean(ga4Sent)} OR ga4_skipped OR ${Boolean(ga4Skipped)})
            AND (legacy_license_sent OR ${Boolean(legacyLicenseSent)} OR legacy_license_skipped OR ${Boolean(legacyLicenseSkipped)})
          THEN 0
          ELSE GREATEST(side_effects_attempts, ${Number(sideEffectsAttempts || 0)})
        END,
        side_effects_next_retry_at = ${sideEffectsNextRetryAt}::timestamptz,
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

export async function mirrorLegacyBrlOrderSummary(
  sql,
  {
    rawOrderId,
    customerEmail,
    caktoProductId,
    itemIds,
    outcome,
    ga4Sent = false
  }
) {
  if (typeof sql !== 'function' || !rawOrderId) return;
  const enrolledAreas = (outcome.summary?.enrolled || []).map((a) => a.memberAreaId).filter(Boolean);
  const legacyPayload = {
    status: outcome.overallStatus,
    enrolledAreas,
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
      ${rawOrderId},
      ${customerEmail},
      ${caktoProductId || null},
      ${JSON.stringify(itemIds || [])}::jsonb,
      ${JSON.stringify(legacyPayload)}::jsonb,
      ${Boolean(ga4Sent)},
      NOW()
    )
    ON CONFLICT (order_id) DO UPDATE SET
      enrollment_status = EXCLUDED.enrollment_status,
      ga4_sent = cakto_webhook_orders.ga4_sent OR EXCLUDED.ga4_sent,
      processed_at = NOW()
    WHERE COALESCE(cakto_webhook_orders.enrollment_status->>'status', '') NOT IN (
      'enrolled_v3',
      'legacy_only',
      'exhausted',
      'invite_timeout_manual',
      'invite_manual_required',
      'order_not_paid'
    )
  `;
}
