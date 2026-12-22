import { verifyCaktoWebhookOrigin } from './lib/cakto-webhook-processor.mjs';
import {
  resolveUsdIrIdsFromOfferName,
  resolveUsdMemberAreasForIrIds
} from './lib/cart-catalog-usd.mjs';
import {
  getEnv,
  getSqlClient,
  ensureCartSchema,
  findOrderItemsByOfferId,
  claimWebhookOrder,
  markWebhookOrderResult,
  releaseWebhookOrderClaim
} from './lib/db.mjs';
import { getCaktoAccessToken, enrollEmailInMemberArea } from './lib/cakto-client.mjs';

const DEFAULT_PROVISION_RETRY_DELAY_MS = 1500;
const DEFAULT_REQUEST_DEADLINE_MS = 6500;
const MIN_RETRY_CALL_BUDGET_MS = 1500;

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function normalizeEntries(rawData) {
  if (Array.isArray(rawData)) return rawData;
  if (rawData && typeof rawData === 'object') return [rawData];
  return [];
}

function parseNonNegativeCount(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function classifyEnrollmentResult(result) {
  if (!result || typeof result !== 'object') {
    return { status: 'error', message: 'empty_enrollment_result' };
  }
  const summary = result.summary && typeof result.summary === 'object' ? result.summary : {};
  const erros = parseNonNegativeCount(summary.erros);
  if (result.status === 'failed' || erros === null || erros > 0) {
    return { status: 'error', message: 'enrollment_reported_errors' };
  }
  const criados = parseNonNegativeCount(summary.criados) ?? 0;
  const jaExiste = parseNonNegativeCount(summary.ja_existe) ?? 0;
  if (result.alreadyExists === true || criados > 0 || jaExiste > 0) {
    return { status: 'enrolled_active' };
  }
  const convites = parseNonNegativeCount(summary.convites) ?? 0;
  if (convites > 0) {
    return { status: 'invited_pending' };
  }
  return { status: 'error', message: 'unrecognized_enrollment_result' };
}

function extractPreviouslyActive(existingStatus) {
  const activeMap = new Map();
  const candidates = [
    ...(Array.isArray(existingStatus?.enrolled) ? existingStatus.enrolled : []),
    ...(Array.isArray(existingStatus?.results) ? existingStatus.results : [])
  ];
  for (const entry of candidates) {
    if (!entry?.memberAreaId || entry.status !== 'enrolled_active') continue;
    activeMap.set(entry.memberAreaId, {
      irId: entry.irId || entry.memberAreaId,
      memberAreaId: entry.memberAreaId,
      status: 'enrolled_active'
    });
  }
  return activeMap;
}

function extractPreviouslyInvited(existingStatus) {
  const invitedMap = new Map();
  const candidates = [
    ...(Array.isArray(existingStatus?.invited) ? existingStatus.invited : []),
    ...(Array.isArray(existingStatus?.results) ? existingStatus.results : [])
  ];
  for (const entry of candidates) {
    if (!entry?.memberAreaId || entry.status !== 'invited_pending') continue;
    invitedMap.set(entry.memberAreaId, {
      irId: entry.irId || entry.memberAreaId,
      memberAreaId: entry.memberAreaId,
      status: 'invited_pending'
    });
  }
  return invitedMap;
}

function buildEnrollmentSummary(results) {
  const enrolled = results.filter((r) => r.status === 'enrolled_active');
  const invited = results.filter((r) => r.status === 'invited_pending');
  const errors = results.filter((r) => r.status === 'error');
  const status = errors.length > 0
    ? (enrolled.length === 0 && invited.length === 0 ? 'failed' : 'partial_error')
    : (invited.length > 0 ? 'invited_pending' : 'enrolled_v3');

  return {
    status,
    enrolled,
    invited,
    errors,
    results,
    count: enrolled.length,
    invitedCount: invited.length,
    errorCount: errors.length
  };
}

function sanitizeErrorCode(err) {
  const status = Number(err?.status);
  if (Number.isFinite(status) && status >= 400) return `cakto_http_${status}`;
  if (err?.isImportFailure) return 'cakto_import_failed';
  return 'enrollment_failed';
}

async function tryAcquireResumeLease(sql, claimKey) {
  if (typeof sql !== 'function') {
    return { action: 'duplicate' };
  }
  const rows = await sql`
    UPDATE cakto_webhook_orders AS t
    SET enrollment_status = jsonb_set(COALESCE(t.enrollment_status, '{}'::jsonb), '{status}', '"processing"'::jsonb, true),
        processed_at = NOW()
    FROM (
      SELECT order_id, enrollment_status AS prev_status
      FROM cakto_webhook_orders
      WHERE order_id = ${claimKey}
        AND (
          enrollment_status->>'status' IN ('invited_pending', 'partial_error', 'failed')
          OR (
            (enrollment_status IS NULL OR enrollment_status->>'status' = 'processing')
            AND processed_at < NOW() - INTERVAL '60 seconds'
          )
        )
      FOR UPDATE
    ) AS prev
    WHERE t.order_id = prev.order_id
    RETURNING t.order_id, prev.prev_status
  `;
  if (rows?.length > 0) {
    return { action: 'resume', existingStatus: rows[0].prev_status || {} };
  }
  const existingRows = await sql`
    SELECT order_id, enrollment_status
    FROM cakto_webhook_orders
    WHERE order_id = ${claimKey}
    LIMIT 1
  `;
  const row = existingRows?.[0];
  const st = row?.enrollment_status?.status;
  if (row && (row.enrollment_status == null || st === 'processing')) {
    return { action: 'in_progress' };
  }
  return { action: 'duplicate' };
}

async function acquireOrderProcessing({ sql, claimKey, email, productId, irIds, claimOrder, claimResume }) {
  const claimed = await claimOrder(sql, {
    orderId: claimKey,
    customerEmail: email,
    caktoProductId: productId,
    itemIds: irIds
  });
  if (claimed) return { action: 'fresh', existingStatus: null };
  if (typeof claimResume === 'function') return claimResume(sql, claimKey);
  return tryAcquireResumeLease(sql, claimKey);
}

async function resolveAreasForOrder(data, ctx) {
  const offerId = String(data?.offer?.id || '').trim();
  const offerName = String(data?.offer?.name || data?.product?.name || '').trim();
  let irIds = [];

  if (offerId) {
    try {
      const cachedItems = await ctx.findByOffer(ctx.sql, offerId);
      if (Array.isArray(cachedItems) && cachedItems.length > 0) {
        irIds = cachedItems;
      }
    } catch (err) {
      console.error('[cakto-webhook-usd] findByOffer failed:', err?.message || err);
    }
  }

  let areas = resolveUsdMemberAreasForIrIds(irIds);
  if (areas.length === 0) {
    const fallbackIrIds = resolveUsdIrIdsFromOfferName(offerName);
    const fallbackAreas = resolveUsdMemberAreasForIrIds(fallbackIrIds);
    if (fallbackAreas.length > 0) {
      irIds = fallbackIrIds;
      areas = fallbackAreas;
    }
  }
  return { irIds, areas };
}

async function enrollAreasWithRetry({
  areas,
  previouslyInvited,
  token,
  email,
  enroll,
  deadlineAt,
  provisionRetryDelayMs
}) {
  const firstOutcomes = await Promise.allSettled(
    areas.map((area) => enroll(token, area.memberAreaId, email))
  );
  const byArea = new Map();
  const pendingRetry = [];

  firstOutcomes.forEach((outcome, idx) => {
    const area = areas[idx];
    const hadPriorInvite = previouslyInvited.has(area.memberAreaId);
    if (outcome.status === 'rejected') {
      console.error('[cakto-webhook-usd] area error:', area.memberAreaId, outcome.reason?.message || outcome.reason);
      byArea.set(area.memberAreaId, hadPriorInvite
        ? { irId: area.irId, memberAreaId: area.memberAreaId, status: 'invited_pending', retryError: sanitizeErrorCode(outcome.reason) }
        : { irId: area.irId, memberAreaId: area.memberAreaId, status: 'error', message: sanitizeErrorCode(outcome.reason) });
      return;
    }
    const classified = classifyEnrollmentResult(outcome.value);
    if (classified.status === 'error' && hadPriorInvite) {
      byArea.set(area.memberAreaId, {
        irId: area.irId,
        memberAreaId: area.memberAreaId,
        status: 'invited_pending',
        retryError: classified.message
      });
      return;
    }
    byArea.set(area.memberAreaId, { irId: area.irId, memberAreaId: area.memberAreaId, ...classified });
    if (classified.status === 'invited_pending') pendingRetry.push(area);
  });

  const remainingMs = deadlineAt - Date.now();
  const canRetry = pendingRetry.length > 0 && provisionRetryDelayMs > 0 && remainingMs > MIN_RETRY_CALL_BUDGET_MS;
  if (canRetry) {
    const waitMs = Math.min(provisionRetryDelayMs, Math.max(0, remainingMs - MIN_RETRY_CALL_BUDGET_MS));
    if (waitMs > 0 && (deadlineAt - Date.now() - waitMs) >= MIN_RETRY_CALL_BUDGET_MS) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    if ((deadlineAt - Date.now()) >= MIN_RETRY_CALL_BUDGET_MS) {
      const retryOutcomes = await Promise.allSettled(
        pendingRetry.map((area) => enroll(token, area.memberAreaId, email))
      );
      retryOutcomes.forEach((outcome, idx) => {
        const area = pendingRetry[idx];
        if (outcome.status === 'rejected') {
          console.error('[cakto-webhook-usd] area retry error:', area.memberAreaId, outcome.reason?.message || outcome.reason);
          byArea.set(area.memberAreaId, {
            irId: area.irId,
            memberAreaId: area.memberAreaId,
            status: 'invited_pending',
            retryError: sanitizeErrorCode(outcome.reason)
          });
          return;
        }
        const classified = classifyEnrollmentResult(outcome.value);
        byArea.set(
          area.memberAreaId,
          classified.status === 'enrolled_active'
            ? { irId: area.irId, memberAreaId: area.memberAreaId, status: 'enrolled_active' }
            : {
                irId: area.irId,
                memberAreaId: area.memberAreaId,
                status: 'invited_pending',
                ...(classified.status === 'error' ? { retryError: classified.message } : {})
              }
        );
      });
    }
  }

  return areas.map((area) => byArea.get(area.memberAreaId));
}

function mergeOrderResults(areas, previouslyActive, previouslyInvited, attemptedResults) {
  const merged = new Map();
  for (const [id, entry] of previouslyInvited) merged.set(id, entry);
  for (const [id, entry] of previouslyActive) merged.set(id, entry);
  for (const res of attemptedResults) {
    if (res?.memberAreaId) merged.set(res.memberAreaId, res);
  }
  const ordered = [];
  for (const area of areas) {
    if (merged.has(area.memberAreaId)) {
      ordered.push(merged.get(area.memberAreaId));
      merged.delete(area.memberAreaId);
    }
  }
  for (const leftover of merged.values()) ordered.push(leftover);
  return ordered;
}

async function restoreOnFailure(ctx, claimKey, acquisition, summary) {
  if (acquisition.action === 'fresh') {
    await ctx.releaseOrder(ctx.sql, claimKey).catch((err) => {
      console.error('[cakto-webhook-usd] releaseOrder failed:', claimKey, err?.message || err);
    });
    return;
  }
  const prev = acquisition.existingStatus && typeof acquisition.existingStatus === 'object' && !Array.isArray(acquisition.existingStatus)
    ? acquisition.existingStatus
    : {};
  const hasProgress = (Array.isArray(prev.enrolled) && prev.enrolled.length > 0)
    || (Array.isArray(prev.invited) && prev.invited.length > 0);
  const resumablePrev = ['invited_pending', 'partial_error', 'failed'].includes(prev.status)
    ? prev
    : { ...prev, status: hasProgress ? 'partial_error' : 'failed' };
  const fallbackStatus = summary?.invitedCount > 0 || summary?.count > 0
    ? summary
    : resumablePrev;
  await ctx.markOrder(ctx.sql, claimKey, { enrollmentStatus: fallbackStatus, ga4Sent: false }).catch((err) => {
    console.error('[cakto-webhook-usd] restore markOrder failed:', claimKey, err?.message || err);
  });
}

async function processSingleOrderEntry(data, ctx) {
  const orderId = String(data?.id || '').trim();
  const email = String(data?.customer?.email || '').trim().toLowerCase();
  const rawStatus = data?.status !== undefined && data?.status !== null
    ? String(data.status).trim().toLowerCase()
    : '';

  if (rawStatus && rawStatus !== 'paid') {
    return { httpStatus: 200, body: { ok: true, skipped: 'order_not_paid', orderId } };
  }
  if (!orderId || !email) {
    return { httpStatus: 200, body: { ok: true, skipped: 'missing_order_or_email' } };
  }

  const { irIds, areas } = await resolveAreasForOrder(data, ctx);
  if (irIds.length === 0) {
    return { httpStatus: 200, body: { ok: true, skipped: 'no_matching_usd_bundle_items', orderId } };
  }
  if (areas.length === 0) {
    return { httpStatus: 200, body: { ok: true, skipped: 'no_matching_usd_member_areas', orderId } };
  }

  const claimKey = `usd:${orderId}`;
  let acquisition;
  try {
    acquisition = await acquireOrderProcessing({
      sql: ctx.sql,
      claimKey,
      email,
      productId: String(data?.product?.id || ''),
      irIds,
      claimOrder: ctx.claimOrder,
      claimResume: ctx.claimResume
    });
  } catch (err) {
    console.error('[cakto-webhook-usd] claim failed:', err?.message || err);
    return { httpStatus: 500, body: { error: 'Order claim failed', orderId } };
  }

  if (acquisition.action === 'duplicate') {
    return { httpStatus: 200, body: { ok: true, duplicate: true, orderId } };
  }
  if (acquisition.action === 'in_progress') {
    return { httpStatus: 200, body: { ok: true, inProgress: true, orderId } };
  }

  const previouslyActive = acquisition.action === 'resume'
    ? extractPreviouslyActive(acquisition.existingStatus)
    : new Map();
  const previouslyInvited = acquisition.action === 'resume'
    ? extractPreviouslyInvited(acquisition.existingStatus)
    : new Map();
  const areasToAttempt = areas.filter((area) => !previouslyActive.has(area.memberAreaId));

  let token;
  if (areasToAttempt.length > 0) {
    try {
      token = await ctx.getToken();
    } catch (err) {
      await restoreOnFailure(ctx, claimKey, acquisition, null);
      console.error('[cakto-webhook-usd] token failed:', err?.message || err);
      return { httpStatus: 500, body: { error: 'Enrollment failed', orderId } };
    }
  }

  const attemptedResults = areasToAttempt.length > 0
    ? await enrollAreasWithRetry({
        areas: areasToAttempt,
        previouslyInvited,
        token,
        email,
        enroll: ctx.enroll,
        deadlineAt: ctx.deadlineAt,
        provisionRetryDelayMs: ctx.provisionRetryDelayMs
      })
    : [];

  const mergedResults = mergeOrderResults(areas, previouslyActive, previouslyInvited, attemptedResults);
  const summary = buildEnrollmentSummary(mergedResults);

  if (summary.status === 'failed') {
    await restoreOnFailure(ctx, claimKey, acquisition, summary);
    console.error('[cakto-webhook-usd]', orderId, 'all areas failed');
    return {
      httpStatus: 500,
      body: {
        error: 'Enrollment failed',
        status: 'failed',
        orderId,
        enrolledCount: 0,
        invitedCount: 0,
        errorCount: summary.errorCount
      }
    };
  }

  try {
    await ctx.markOrder(ctx.sql, claimKey, { enrollmentStatus: summary, ga4Sent: false });
  } catch (err) {
    console.error('[cakto-webhook-usd] markOrder failed:', claimKey, err?.message || err);
    return { httpStatus: 500, body: { error: 'Enrollment persistence failed', orderId } };
  }

  if (summary.status === 'invited_pending') {
    const retryErrorCount = summary.invited.filter((r) => r.retryError).length;
    console.warn('[cakto-webhook-usd] invited_pending', {
      orderId,
      invitedCount: summary.invitedCount,
      retryErrorCount
    });
  } else if (summary.status === 'partial_error') {
    console.error('[cakto-webhook-usd] partial_error', { orderId, errorCount: summary.errorCount });
  }

  return {
    httpStatus: summary.errorCount > 0 ? 500 : 200,
    body: {
      ok: summary.errorCount === 0,
      status: summary.status,
      orderId,
      enrolledCount: summary.count,
      invitedCount: summary.invitedCount,
      errorCount: summary.errorCount,
      enrolled: summary.enrolled,
      invited: summary.invited,
      errors: summary.errors,
      results: summary.results
    }
  };
}

export async function processUsdWebhookRequest(req, deps = {}) {
  const requestDeadlineMs = Number.isFinite(deps.requestDeadlineMs)
    ? deps.requestDeadlineMs
    : DEFAULT_REQUEST_DEADLINE_MS;
  const deadlineAt = Date.now() + requestDeadlineMs;

  if (req.method === 'GET') return json({ ok: true, service: 'cakto-webhook-usd' }, 200);
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const rawBody = await req.text();
  let payload;
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch (_err) {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const headers = Object.fromEntries(req.headers.entries());
  const secret = deps.secret ?? getEnv('CAKTO_USD_WEBHOOK_SECRET', '');
  if (!verifyCaktoWebhookOrigin({ rawBody, headers, payload, secret, nowSeconds: deps.nowSeconds })) {
    return json({ error: 'Unauthorized webhook' }, 401);
  }

  if (payload?.event !== 'purchase_approved') {
    return json({ ok: true, ignored: true, event: payload?.event || null }, 200);
  }

  const entries = normalizeEntries(payload?.data);
  if (entries.length === 0) {
    return json({ ok: true, skipped: 'empty_data' }, 200);
  }

  let sql;
  try {
    sql = (deps.getSql || getSqlClient)();
    await (deps.ensureSchema || ensureCartSchema)(sql);
  } catch (err) {
    console.error('[cakto-webhook-usd] database init failed:', err?.message || err);
    return json({ error: 'Database unavailable' }, 500);
  }

  const provisionRetryDelayMs = Number.isFinite(deps.provisionRetryDelayMs)
    ? deps.provisionRetryDelayMs
    : DEFAULT_PROVISION_RETRY_DELAY_MS;

  const ctx = {
    sql,
    findByOffer: deps.findByOffer || findOrderItemsByOfferId,
    claimOrder: deps.claimOrder || claimWebhookOrder,
    claimResume: deps.claimResume,
    markOrder: deps.markOrder || markWebhookOrderResult,
    releaseOrder: deps.releaseOrder || releaseWebhookOrderClaim,
    enroll: deps.enroll || enrollEmailInMemberArea,
    getToken: deps.getAccessToken || (() => getCaktoAccessToken(fetch, {
      clientId: getEnv('CAKTO_USD_CLIENT_ID', ''),
      clientSecret: getEnv('CAKTO_USD_CLIENT_SECRET', '')
    })),
    deadlineAt,
    provisionRetryDelayMs
  };

  if (entries.length === 1) {
    const single = await processSingleOrderEntry(entries[0], ctx);
    return json(single.body, single.httpStatus);
  }

  const seenIds = new Set();
  const outcomes = [];
  for (const entry of entries) {
    const id = String(entry?.id || '').trim();
    if (id) {
      if (seenIds.has(id)) {
        outcomes.push({ httpStatus: 200, body: { ok: true, duplicateInBatch: true, orderId: id } });
        continue;
      }
      seenIds.add(id);
    }
    if (outcomes.length > 0 && (deadlineAt - Date.now()) < 500) {
      outcomes.push({
        httpStatus: 500,
        body: { ok: false, error: 'Deadline exceeded before processing order', orderId: id || null, errorCount: 1 }
      });
      continue;
    }
    try {
      outcomes.push(await processSingleOrderEntry(entry, ctx));
    } catch (err) {
      console.error('[cakto-webhook-usd] batch item failed:', id, err?.message || err);
      outcomes.push({
        httpStatus: 500,
        body: { ok: false, error: 'Order processing failed', orderId: id || null, errorCount: 1 }
      });
    }
  }

  const hasFailure = outcomes.some((o) => o.httpStatus >= 500);
  const enrolledCount = outcomes.reduce((acc, o) => acc + Number(o.body?.enrolledCount || 0), 0);
  const invitedCount = outcomes.reduce((acc, o) => acc + Number(o.body?.invitedCount || 0), 0);
  const errorCount = outcomes.reduce((acc, o) => acc + Number(o.body?.errorCount || 0), 0);

  return json({
    ok: !hasFailure,
    batch: true,
    enrolledCount,
    invitedCount,
    errorCount,
    orders: outcomes.map((o) => o.body)
  }, hasFailure ? 500 : 200);
}

export default async function handler(req) {
  return processUsdWebhookRequest(req);
}
