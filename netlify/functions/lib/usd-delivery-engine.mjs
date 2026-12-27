export const ERROR_BACKOFF_BASE_SECONDS = 120;
export const ERROR_BACKOFF_MAX_SECONDS = 3600;
export const INVITE_POLL_BACKOFF_SECONDS = Object.freeze([
  300, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400
]);
export const PREFLIGHT_GRACE_MS = 120_000;
export const DEADLINE_DEFER_SECONDS = 60;
export const MIN_HTTP_BUDGET_MS = 1000;
export const DEFAULT_ENGINE_HTTP_TIMEOUT_MS = 4000;
export const MAX_AREA_CONCURRENCY = 4;

async function mapWithConcurrency(items, limit, worker) {
  const cap = Math.max(1, Math.min(items.length, Math.floor(Number(limit) || MAX_AREA_CONCURRENCY)));
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: cap }, async () => {
    while (cursor < items.length) {
      const current = cursor;
      cursor += 1;
      results[current] = await worker(items[current], current);
    }
  });
  await Promise.all(runners);
  return results;
}

async function mapSettledWithConcurrency(items, limit, worker) {
  return mapWithConcurrency(items, limit, async (item, idx) => {
    try {
      return { status: 'fulfilled', value: await worker(item, idx) };
    } catch (reason) {
      return { status: 'rejected', reason };
    }
  });
}

export function isInvitationExpired(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return false;
  const parsed = Date.parse(String(expiresAt));
  return Number.isFinite(parsed) && parsed <= nowMs;
}

const TERMINAL_INVITE_STATUSES = new Set(['refused', 'expired', 'revoked', 'deleted']);
const TERMINAL_ENROLLMENT_STATUSES = new Set(['blocked', 'deleted']);
const NON_CONSUMING_ERRORS = new Set([
  'deadline_before_preflight',
  'deadline_before_import',
  'deadline_before_poll'
]);
const SKIPPED_DEADLINE = Symbol('deadline_before_import');
const SKIPPED_OWNER_LOST = Symbol('owner_lost');

export function computeErrorBackoffSeconds(attemptNumber) {
  const n = Math.max(1, Math.floor(Number(attemptNumber) || 1));
  return Math.min(ERROR_BACKOFF_MAX_SECONDS, ERROR_BACKOFF_BASE_SECONDS * (2 ** (n - 1)));
}

export function computeInvitePollBackoffSeconds(pollNumber) {
  const idx = Math.max(0, Math.floor(Number(pollNumber) || 0));
  return INVITE_POLL_BACKOFF_SECONDS[Math.min(idx, INVITE_POLL_BACKOFF_SECONDS.length - 1)];
}

export function sanitizeErrorCode(err) {
  if (err?.isTimeout) return 'cakto_timeout';
  if (err?.code === 'lookup_truncated') return 'cakto_lookup_truncated';
  if (err?.isInvalidJson) return 'cakto_invalid_json';
  const status = Number(err?.status);
  if (Number.isFinite(status) && status >= 400) return `cakto_http_${status}`;
  if (err?.isImportFailure) return 'cakto_import_failed';
  return 'enrollment_failed';
}

function clampRetryAfterSeconds(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.max(ERROR_BACKOFF_BASE_SECONDS, Math.min(ERROR_BACKOFF_MAX_SECONDS, Math.ceil(num)));
}

function parseNonNegativeCount(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function classifyEnrollmentResult(result) {
  if (!result || typeof result !== 'object') {
    return { status: 'error', message: 'empty_enrollment_result' };
  }
  const summary = result.summary && typeof result.summary === 'object' ? result.summary : {};
  const erros = parseNonNegativeCount(summary.erros);
  if (result.status === 'failed' || erros === null || erros > 0) {
    return { status: 'error', message: 'enrollment_reported_errors' };
  }
  if (result.status === 'processing') {
    return { status: 'async_processing', importId: result.id || null };
  }
  const criados = parseNonNegativeCount(summary.criados) ?? 0;
  const jaExiste = parseNonNegativeCount(summary.ja_existe) ?? 0;
  if (result.alreadyExists === true || criados > 0 || jaExiste > 0) {
    return { status: 'enrolled_active', importId: result.id || null };
  }
  const convites = parseNonNegativeCount(summary.convites) ?? 0;
  if (convites > 0) {
    return { status: 'invited_pending', importId: result.id || null };
  }
  return { status: 'error', message: 'unrecognized_enrollment_result' };
}

export function buildInitialAreasState(areas, nowIso = new Date().toISOString()) {
  return areas.map((area) => ({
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
}

export function summarizeAreasState(areasState) {
  const enrolled = areasState.filter((a) => a.status === 'enrolled_active');
  const invited = areasState.filter((a) => a.status === 'invited_pending');
  const manual = areasState.filter((a) => a.status === 'invite_manual_required');
  const errors = areasState.filter((a) => a.status === 'error');
  const pending = areasState.filter((a) => a.status === 'pending');
  return {
    enrolled,
    invited,
    manual,
    errors,
    pending,
    count: enrolled.length,
    invitedCount: invited.length,
    manualCount: manual.length,
    errorCount: errors.length,
    pendingCount: pending.length
  };
}

export function buildTokenFailureOutcome(job, code, nowMs, retryAfterSeconds = null) {
  const areasState = job.areasState || [];
  const summary = summarizeAreasState(areasState);
  const nextAttempts = Number(job.attemptCount || 0) + 1;
  const maxAttempts = Number(job.maxAttempts) || 8;
  if (nextAttempts >= maxAttempts) {
    console.error('[usd-delivery-alert]', JSON.stringify({
      code: 'delivery_exhausted',
      orderId: job.orderId,
      status: 'exhausted',
      attemptCount: nextAttempts,
      lastError: code
    }));
    return {
      orderId: job.orderId,
      leaseToken: job.leaseToken,
      areasState,
      overallStatus: 'exhausted',
      attemptCount: nextAttempts,
      pollCount: Number(job.pollCount || 0),
      nextRetryAt: null,
      lastError: code,
      summary
    };
  }
  const hasProgress = summary.count > 0 || summary.invitedCount > 0 || summary.manualCount > 0;
  const allRemainingInvited = summary.errorCount === 0 && summary.pendingCount === 0 && summary.invitedCount > 0;
  const overallStatus = allRemainingInvited
    ? 'invited_pending'
    : (hasProgress ? 'partial_error' : 'failed');
  const delaySecs = clampRetryAfterSeconds(retryAfterSeconds) ?? computeErrorBackoffSeconds(nextAttempts);
  return {
    orderId: job.orderId,
    leaseToken: job.leaseToken,
    areasState,
    overallStatus,
    attemptCount: nextAttempts,
    pollCount: Number(job.pollCount || 0),
    nextRetryAt: new Date(nowMs + delaySecs * 1000).toISOString(),
    lastError: code,
    summary
  };
}

function getBoundedTimeout(deadlineAt, httpTimeoutMs) {
  const remaining = deadlineAt - Date.now();
  if (remaining < MIN_HTTP_BUDGET_MS) return null;
  return Math.max(200, Math.min(httpTimeoutMs, remaining - 250));
}

async function runReadOnlyAreaCheck(
  area,
  { token, email, checkEnrollment, checkInvitation, readDeadlineAt, nowMs, nowIso }
) {
  const firstBudget = readDeadlineAt - Date.now();
  if (firstBudget <= 100) {
    return { kind: 'get_error', code: 'cakto_timeout', unauthorized: false, retryAfterSeconds: null };
  }

  let enrollment;
  try {
    enrollment = await checkEnrollment(token, area.memberAreaId, email, firstBudget);
  } catch (err) {
    return {
      kind: 'get_error',
      code: sanitizeErrorCode(err),
      unauthorized: Number(err?.status) === 401,
      retryAfterSeconds: err?.retryAfterSeconds ?? null
    };
  }

  if (enrollment?.found) {
    if (enrollment.status === 'active') {
      return {
        kind: 'resolved',
        entry: { ...area, status: 'enrolled_active', lastError: null, updatedAt: nowIso }
      };
    }
    if (TERMINAL_ENROLLMENT_STATUSES.has(enrollment.status)) {
      return {
        kind: 'resolved',
        entry: {
          ...area,
          status: 'invite_manual_required',
          lastError: `enrollment_${enrollment.status}`,
          updatedAt: nowIso
        }
      };
    }
    // Fail closed on unrecognized/inactive/expired enrollment status: never re-POST.
    return {
      kind: 'ambiguous_status',
      code: `enrollment_${String(enrollment.status || 'unknown').replace(/[^a-z0-9_]/gi, '')}`
    };
  }

  const secondBudget = readDeadlineAt - Date.now();
  if (secondBudget <= 100) {
    return { kind: 'get_error', code: 'cakto_timeout', unauthorized: false, retryAfterSeconds: null };
  }

  let invitation;
  try {
    invitation = await checkInvitation(token, area.memberAreaId, email, secondBudget, nowMs);
  } catch (err) {
    return {
      kind: 'get_error',
      code: sanitizeErrorCode(err),
      unauthorized: Number(err?.status) === 401,
      retryAfterSeconds: err?.retryAfterSeconds ?? null
    };
  }

  if (invitation?.found) {
    if (TERMINAL_INVITE_STATUSES.has(invitation.status)) {
      return {
        kind: 'resolved',
        entry: {
          ...area,
          status: 'invite_manual_required',
          inviteSent: true,
          inviteSentAt: area.inviteSentAt || nowIso,
          inviteId: invitation.invitationId || area.inviteId || null,
          inviteExpiresAt: invitation.expiresAt || area.inviteExpiresAt || null,
          lastError: `invite_${invitation.status}`,
          updatedAt: nowIso
        }
      };
    }
    if (invitation.status === 'active' && isInvitationExpired(invitation.expiresAt, nowMs)) {
      return {
        kind: 'resolved',
        entry: {
          ...area,
          status: 'invite_manual_required',
          inviteSent: true,
          inviteSentAt: area.inviteSentAt || nowIso,
          inviteId: invitation.invitationId || area.inviteId || null,
          inviteExpiresAt: invitation.expiresAt || area.inviteExpiresAt || null,
          lastError: 'invite_expired',
          updatedAt: nowIso
        }
      };
    }
    if (invitation.status === 'active' || invitation.status === 'accepted') {
      return {
        kind: 'resolved',
        entry: {
          ...area,
          status: 'invited_pending',
          inviteSent: true,
          inviteSentAt: area.inviteSentAt || nowIso,
          inviteId: invitation.invitationId || area.inviteId || null,
          inviteExpiresAt: invitation.expiresAt || area.inviteExpiresAt || null,
          lastError: null,
          updatedAt: nowIso
        }
      };
    }
    return {
      kind: 'ambiguous_status',
      code: `invite_${String(invitation.status || 'unknown').replace(/[^a-z0-9_]/gi, '')}`
    };
  }

  return { kind: 'not_found' };
}

async function resolveReadOnlyAndPreflight({
  areasState,
  token,
  email,
  deadlineAt,
  httpTimeoutMs,
  nowMs,
  nowIso,
  checkEnrollment,
  checkInvitation,
  forcePreflight = false
}) {
  const nextState = areasState.map((a) => ({ ...a }));
  const eligibleToPostIdx = [];
  const invitedCheckIdx = [];
  const preflightIdx = [];

  nextState.forEach((area, idx) => {
    if (area.status === 'enrolled_active' || area.status === 'invite_manual_required') return;
    if (area.status === 'invited_pending' || area.inviteSent === true) {
      invitedCheckIdx.push(idx);
    } else if (area.postDispatchedAt || forcePreflight) {
      preflightIdx.push(idx);
    } else {
      eligibleToPostIdx.push(idx);
    }
  });

  const allReadOnlyIdx = [...invitedCheckIdx, ...preflightIdx];
  let invitePollClean = invitedCheckIdx.length > 0;
  let sawInviteGetError = false;
  let sawUnauthorized = false;
  let maxRetryAfterSeconds = null;

  if (allReadOnlyIdx.length > 0) {
    const readTimeout = getBoundedTimeout(deadlineAt, httpTimeoutMs);
    if (readTimeout === null) {
      invitePollClean = false;
      for (const idx of preflightIdx) {
        nextState[idx] = { ...nextState[idx], status: 'error', lastError: 'deadline_before_preflight', updatedAt: nowIso };
      }
      for (const idx of invitedCheckIdx) {
        nextState[idx] = { ...nextState[idx], status: 'invited_pending', lastError: 'deadline_before_poll', updatedAt: nowIso };
      }
      return { nextState, eligibleToPostIdx, invitePollClean, sawInviteGetError, sawUnauthorized, maxRetryAfterSeconds };
    }

    const readDeadlineAt = Math.min(deadlineAt - 250, Date.now() + readTimeout);
    const results = await mapWithConcurrency(
      allReadOnlyIdx,
      MAX_AREA_CONCURRENCY,
      (idx) => runReadOnlyAreaCheck(nextState[idx], {
        token, email, checkEnrollment, checkInvitation, readDeadlineAt, nowMs, nowIso
      })
    );

    allReadOnlyIdx.forEach((idx, pos) => {
      const area = nextState[idx];
      const isInvitedGroup = area.status === 'invited_pending' || area.inviteSent === true;
      const outcome = results[pos];
      if (outcome.unauthorized) sawUnauthorized = true;
      if (outcome.retryAfterSeconds != null) {
        maxRetryAfterSeconds = Math.max(maxRetryAfterSeconds || 0, outcome.retryAfterSeconds);
      }

      if (outcome.kind === 'resolved') {
        nextState[idx] = outcome.entry;
        return;
      }
      if (isInvitedGroup) {
        if (outcome.kind === 'get_error') {
          invitePollClean = false;
          sawInviteGetError = true;
          nextState[idx] = { ...area, status: 'invited_pending', lastError: outcome.code, updatedAt: nowIso };
        } else if (outcome.kind === 'ambiguous_status') {
          invitePollClean = false;
          sawInviteGetError = true;
          nextState[idx] = { ...area, status: 'invited_pending', lastError: outcome.code, updatedAt: nowIso };
        } else {
          nextState[idx] = { ...area, status: 'invited_pending', lastError: 'invite_not_found_readonly', updatedAt: nowIso };
        }
        return;
      }
      if (outcome.kind === 'get_error') {
        nextState[idx] = { ...area, status: 'error', lastError: `preflight_${outcome.code}`, updatedAt: nowIso };
        return;
      }
      if (outcome.kind === 'ambiguous_status') {
        nextState[idx] = { ...area, status: 'error', lastError: `preflight_${outcome.code}`, updatedAt: nowIso };
        return;
      }
      if (!area.postDispatchedAt) {
        eligibleToPostIdx.push(idx);
        return;
      }
      const dispatchedAtMs = Date.parse(area.postDispatchedAt);
      const elapsedMs = Number.isFinite(dispatchedAtMs) ? (nowMs - dispatchedAtMs) : 0;
      if (elapsedMs >= PREFLIGHT_GRACE_MS) {
        eligibleToPostIdx.push(idx);
      } else {
        nextState[idx] = { ...area, status: 'error', lastError: 'awaiting_preflight_grace', updatedAt: nowIso };
      }
    });
  }

  return { nextState, eligibleToPostIdx, invitePollClean, sawInviteGetError, sawUnauthorized, maxRetryAfterSeconds };
}

function computeGraceRetryIso(errorAreas, nowMs) {
  let latestRemainingMs = 15_000;
  for (const area of errorAreas) {
    const dispatchedMs = Date.parse(area.postDispatchedAt);
    if (!Number.isFinite(dispatchedMs)) return null;
    const rem = Math.min(PREFLIGHT_GRACE_MS, Math.max(0, (dispatchedMs + PREFLIGHT_GRACE_MS) - nowMs));
    latestRemainingMs = Math.max(latestRemainingMs, rem + 5_000);
  }
  return new Date(nowMs + latestRemainingMs).toISOString();
}

export function computeNextJobOutcome({
  job,
  areasState,
  invitePollClean = false,
  sawInviteGetError = false,
  retryAfterSeconds = null,
  nowMs
}) {
  const summary = summarizeAreasState(areasState);
  const firstError = summary.errors[0]?.lastError || null;
  const maxAttempts = Number(job.maxAttempts) || 8;
  const maxPolls = Number(job.maxPolls) || 12;

  if (summary.count === areasState.length && areasState.length > 0) {
    return {
      overallStatus: 'enrolled_v3',
      attemptCount: 0,
      pollCount: Number(job.pollCount || 0),
      nextRetryAt: null,
      lastError: null,
      summary,
      alert: null
    };
  }

  if (summary.errorCount > 0 || summary.pendingCount > 0) {
    const onlyGrace = summary.pendingCount === 0
      && summary.errors.length > 0
      && summary.errors.every((a) => a.lastError === 'awaiting_preflight_grace');
    if (onlyGrace) {
      const graceRetryAt = computeGraceRetryIso(summary.errors, nowMs);
      if (graceRetryAt) {
        return {
          overallStatus: (summary.count > 0 || summary.invitedCount > 0 || summary.manualCount > 0)
            ? 'partial_error'
            : 'failed',
          attemptCount: Number(job.attemptCount || 0),
          pollCount: Number(job.pollCount || 0),
          nextRetryAt: graceRetryAt,
          lastError: 'awaiting_preflight_grace',
          summary,
          alert: null
        };
      }
    }

    const onlyDeadline = summary.pendingCount === 0
      && summary.errors.length > 0
      && summary.errors.every((a) => NON_CONSUMING_ERRORS.has(a.lastError));
    if (onlyDeadline) {
      return {
        overallStatus: (summary.count > 0 || summary.invitedCount > 0 || summary.manualCount > 0)
          ? 'partial_error'
          : 'failed',
        attemptCount: Number(job.attemptCount || 0),
        pollCount: Number(job.pollCount || 0),
        nextRetryAt: new Date(nowMs + DEADLINE_DEFER_SECONDS * 1000).toISOString(),
        lastError: firstError,
        summary,
        alert: null
      };
    }

    const nextAttempts = Number(job.attemptCount || 0) + 1;
    if (nextAttempts >= maxAttempts) {
      return {
        overallStatus: 'exhausted',
        attemptCount: nextAttempts,
        pollCount: Number(job.pollCount || 0),
        nextRetryAt: null,
        lastError: firstError || 'max_attempts_reached',
        summary,
        alert: { level: 'error', code: 'delivery_exhausted', orderId: job.orderId }
      };
    }
    const overallStatus = (summary.count > 0 || summary.invitedCount > 0 || summary.manualCount > 0)
      ? 'partial_error'
      : 'failed';
    const delaySecs = clampRetryAfterSeconds(retryAfterSeconds) ?? computeErrorBackoffSeconds(nextAttempts);
    return {
      overallStatus,
      attemptCount: nextAttempts,
      pollCount: Number(job.pollCount || 0),
      nextRetryAt: new Date(nowMs + delaySecs * 1000).toISOString(),
      lastError: firstError || 'pending_retry',
      summary,
      alert: null
    };
  }

  if (summary.invitedCount > 0) {
    const transitioningToInvited = job.prevStatus !== 'invited_pending';
    const baseAttempts = transitioningToInvited ? 0 : Number(job.attemptCount || 0);
    const inviteDeadlineDeferred = summary.invited.some((a) => a.lastError === 'deadline_before_poll');

    if (inviteDeadlineDeferred && !sawInviteGetError) {
      return {
        overallStatus: 'invited_pending',
        attemptCount: baseAttempts,
        pollCount: Number(job.pollCount || 0),
        nextRetryAt: new Date(nowMs + DEADLINE_DEFER_SECONDS * 1000).toISOString(),
        lastError: 'deadline_before_poll',
        summary,
        alert: null
      };
    }

    if (sawInviteGetError) {
      const nextAttempts = baseAttempts + 1;
      const errCode = summary.invited.find((a) => a.lastError)?.lastError || 'enrollment_failed';
      if (nextAttempts >= maxAttempts) {
        return {
          overallStatus: 'exhausted',
          attemptCount: nextAttempts,
          pollCount: Number(job.pollCount || 0),
          nextRetryAt: null,
          lastError: errCode,
          summary,
          alert: { level: 'error', code: 'delivery_exhausted', orderId: job.orderId }
        };
      }
      const delaySecs = clampRetryAfterSeconds(retryAfterSeconds) ?? computeErrorBackoffSeconds(nextAttempts);
      return {
        overallStatus: 'invited_pending',
        attemptCount: nextAttempts,
        pollCount: Number(job.pollCount || 0),
        nextRetryAt: new Date(nowMs + delaySecs * 1000).toISOString(),
        lastError: errCode,
        summary,
        alert: null
      };
    }

    const nextPolls = (invitePollClean && !transitioningToInvited)
      ? Number(job.pollCount || 0) + 1
      : Number(job.pollCount || 0);
    if (nextPolls >= maxPolls) {
      return {
        overallStatus: 'invite_timeout_manual',
        attemptCount: 0,
        pollCount: nextPolls,
        nextRetryAt: null,
        lastError: 'invite_acceptance_timeout',
        summary,
        alert: { level: 'warn', code: 'invite_timeout_manual', orderId: job.orderId }
      };
    }
    const delaySecs = computeInvitePollBackoffSeconds(nextPolls);
    return {
      overallStatus: 'invited_pending',
      attemptCount: 0,
      pollCount: nextPolls,
      nextRetryAt: new Date(nowMs + delaySecs * 1000).toISOString(),
      lastError: summary.invited.find((a) => a.lastError)?.lastError || null,
      summary,
      alert: null
    };
  }

  return {
    overallStatus: 'invite_manual_required',
    attemptCount: 0,
    pollCount: Number(job.pollCount || 0),
    nextRetryAt: null,
    lastError: summary.manual[0]?.lastError || 'invite_manual_required',
    summary,
    alert: { level: 'warn', code: 'invite_manual_required', orderId: job.orderId }
  };
}

export async function executeDeliveryJob({
  job,
  token,
  deadlineAt,
  httpTimeoutMs = DEFAULT_ENGINE_HTTP_TIMEOUT_MS,
  nowMs = Date.now(),
  forcePreflight = false,
  assertStillOwner = null,
  checkpointAreas,
  importEmail,
  checkEnrollment,
  checkInvitation,
  onUnauthorized
}) {
  const nowIso = new Date(nowMs).toISOString();
  const pre = await resolveReadOnlyAndPreflight({
    areasState: job.areasState || [],
    token,
    email: job.customerEmail,
    deadlineAt,
    httpTimeoutMs,
    nowMs,
    nowIso,
    checkEnrollment,
    checkInvitation,
    forcePreflight: Boolean(forcePreflight)
  });
  const { nextState, eligibleToPostIdx, invitePollClean, sawInviteGetError } = pre;
  let sawUnauthorized = pre.sawUnauthorized;
  let retryAfterSeconds = pre.maxRetryAfterSeconds;

  if (eligibleToPostIdx.length > 0) {
    const postTimeout = getBoundedTimeout(deadlineAt, httpTimeoutMs);
    if (postTimeout === null) {
      for (const idx of eligibleToPostIdx) {
        nextState[idx] = { ...nextState[idx], status: 'error', lastError: 'deadline_before_import', updatedAt: nowIso };
      }
    } else {
      if (typeof assertStillOwner === 'function') {
        let stillOwner = false;
        try {
          stillOwner = Boolean(await assertStillOwner());
        } catch (_err) {
          stillOwner = false;
        }
        if (!stillOwner) {
          if (sawUnauthorized && typeof onUnauthorized === 'function') onUnauthorized();
          return { fencedOut: true, ownerLost: true, sawUnauthorized, areasState: nextState };
        }
      }
      for (const idx of eligibleToPostIdx) {
        nextState[idx] = { ...nextState[idx], postDispatchedAt: nowIso, updatedAt: nowIso };
      }
      const ckpt = await checkpointAreas(nextState);
      if (!ckpt?.saved) {
        if (sawUnauthorized && typeof onUnauthorized === 'function') onUnauthorized();
        return { fencedOut: true, sawUnauthorized, areasState: nextState };
      }

      let ownerLost = false;
      const outcomes = await mapSettledWithConcurrency(
        eligibleToPostIdx,
        MAX_AREA_CONCURRENCY,
        async (idx) => {
          if (ownerLost) return SKIPPED_OWNER_LOST;
          if (typeof assertStillOwner === 'function') {
            let stillOwner = false;
            try {
              stillOwner = Boolean(await assertStillOwner());
            } catch (_err) {
              stillOwner = false;
            }
            if (!stillOwner) {
              ownerLost = true;
              return SKIPPED_OWNER_LOST;
            }
          }
          const itemTimeout = getBoundedTimeout(deadlineAt, httpTimeoutMs);
          if (itemTimeout === null) return SKIPPED_DEADLINE;
          return importEmail(token, nextState[idx].memberAreaId, job.customerEmail, itemTimeout);
        }
      );

      eligibleToPostIdx.forEach((idx, pos) => {
        const area = nextState[idx];
        const outcome = outcomes[pos];
        if (outcome.status === 'fulfilled' && outcome.value === SKIPPED_OWNER_LOST) {
          return;
        }
        if (outcome.status === 'fulfilled' && outcome.value === SKIPPED_DEADLINE) {
          nextState[idx] = {
            ...area,
            status: 'error',
            lastError: 'deadline_before_import',
            updatedAt: nowIso
          };
          return;
        }
        if (outcome.status === 'rejected') {
          const code = sanitizeErrorCode(outcome.reason);
          const status = Number(outcome.reason?.status);
          if (status === 401) sawUnauthorized = true;
          if (outcome.reason?.retryAfterSeconds != null) {
            retryAfterSeconds = Math.max(retryAfterSeconds || 0, outcome.reason.retryAfterSeconds);
          }
          nextState[idx] = {
            ...area,
            status: 'error',
            postDispatchedAt: (status === 401 || status === 403) ? null : area.postDispatchedAt,
            lastError: code,
            updatedAt: nowIso
          };
          return;
        }
        const classified = classifyEnrollmentResult(outcome.value);
        if (classified.status === 'enrolled_active') {
          nextState[idx] = {
            ...area,
            status: 'enrolled_active',
            importId: classified.importId || area.importId,
            lastError: null,
            updatedAt: nowIso
          };
        } else if (classified.status === 'invited_pending') {
          nextState[idx] = {
            ...area,
            status: 'invited_pending',
            inviteSent: true,
            inviteSentAt: area.inviteSentAt || nowIso,
            importId: classified.importId || area.importId,
            lastError: null,
            updatedAt: nowIso
          };
        } else if (classified.status === 'async_processing') {
          nextState[idx] = {
            ...area,
            status: 'error',
            importId: classified.importId || area.importId,
            lastError: 'import_processing_async',
            updatedAt: nowIso
          };
        } else {
          nextState[idx] = {
            ...area,
            status: 'error',
            lastError: classified.message,
            updatedAt: nowIso
          };
        }
      });

      if (ownerLost) {
        if (sawUnauthorized && typeof onUnauthorized === 'function') onUnauthorized();
        return { fencedOut: true, ownerLost: true, sawUnauthorized, areasState: nextState };
      }
    }
  }

  if (sawUnauthorized && typeof onUnauthorized === 'function') {
    onUnauthorized();
  }

  const next = computeNextJobOutcome({
    job,
    areasState: nextState,
    invitePollClean,
    sawInviteGetError,
    retryAfterSeconds,
    nowMs
  });
  if (next.alert) {
    const logFn = next.alert.level === 'error' ? console.error : console.warn;
    logFn('[usd-delivery-alert]', JSON.stringify({
      code: next.alert.code,
      orderId: next.alert.orderId,
      status: next.overallStatus,
      attemptCount: next.attemptCount,
      pollCount: next.pollCount,
      errorCount: next.summary.errorCount,
      manualCount: next.summary.manualCount,
      lastError: next.lastError
    }));
  }

  return {
    fencedOut: false,
    sawUnauthorized,
    areasState: nextState,
    ...next
  };
}
