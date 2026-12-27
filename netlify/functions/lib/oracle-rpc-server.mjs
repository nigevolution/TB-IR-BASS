import http from 'node:http';
import {
  computeParamsHash,
  createNonceStore,
  createRpcIdempotencyCache,
  validateRpcEnvelope,
  verifyRpcSignature
} from './oracle-rpc-protocol.mjs';

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body, 'utf8'),
    ...extraHeaders
  });
  res.end(body);
}

function sanitizeLogField(value, maxLen = 128) {
  if (value === null || value === undefined) return null;
  const clean = String(value).replace(/[\r\n\t\x00-\x1f\x7f]/g, '').slice(0, maxLen);
  return clean || null;
}

function sanitizeErrCode(err) {
  const raw = err?.code || err?.name || 'internal_error';
  return String(raw).replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 48) || 'internal_error';
}

function readRawBody(req, maxBodyBytes) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    return Promise.resolve({ tooLarge: true });
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBodyBytes) {
        tooLarge = true;
        chunks.length = 0;
        if (total > maxBodyBytes * 8) req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) finish(resolve, { tooLarge: true });
      else finish(resolve, { tooLarge: false, rawBody: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('close', () => {
      if (tooLarge) finish(resolve, { tooLarge: true });
      else finish(reject, new Error('request_aborted'));
    });
    req.on('error', (err) => {
      if (tooLarge) finish(resolve, { tooLarge: true });
      else finish(reject, err);
    });
  });
}

function logEvent(logger, event) {
  if (typeof logger !== 'function') return;
  logger({
    op: sanitizeLogField(event.op, 64),
    requestId: sanitizeLogField(event.requestId, 128),
    epoch: Number.isSafeInteger(event.epoch) ? event.epoch : null,
    status: event.status,
    errCode: sanitizeLogField(event.errCode, 48)
  });
}

function runWithTimeout(promise, timeoutMs) {
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error('handler_timeout');
      err.code = 'handler_timeout';
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

async function handleRpcPost({
  req, res, handlers, keysById, getOwnershipEpoch, maxBodyBytes, handlerTimeoutMs, nonceStore, idempotencyCache, logger, now
}) {
  let bodyRead;
  try {
    bodyRead = await readRawBody(req, maxBodyBytes);
  } catch {
    logEvent(logger, { status: 400, errCode: 'body_read_error' });
    return sendJson(res, 400, { ok: false, error: 'body_read_error' });
  }
  if (bodyRead.tooLarge) {
    logEvent(logger, { status: 413, errCode: 'payload_too_large' });
    return sendJson(res, 413, { ok: false, error: 'payload_too_large' }, { connection: 'close' });
  }

  const auth = verifyRpcSignature({
    headers: req.headers,
    rawBody: bodyRead.rawBody,
    keysById,
    nonceStore,
    now: now()
  });
  if (!auth.ok) {
    logEvent(logger, { status: 401, errCode: auth.error });
    return sendJson(res, 401, { ok: false, error: auth.error });
  }

  let parsed;
  try {
    parsed = JSON.parse(bodyRead.rawBody);
  } catch {
    logEvent(logger, { status: 400, errCode: 'invalid_json' });
    return sendJson(res, 400, { ok: false, error: 'invalid_json' });
  }

  let currentEpoch;
  try {
    currentEpoch = await getOwnershipEpoch();
  } catch (err) {
    logEvent(logger, { status: 500, errCode: sanitizeErrCode(err) });
    return sendJson(res, 500, { ok: false, error: 'internal_error' });
  }
  if (!Number.isSafeInteger(currentEpoch) || currentEpoch <= 0) {
    logEvent(logger, { status: 503, errCode: 'ownership_epoch_unavailable' });
    return sendJson(res, 503, { ok: false, error: 'ownership_epoch_unavailable' });
  }

  const check = validateRpcEnvelope(parsed, currentEpoch);
  if (!check.ok) {
    logEvent(logger, {
      op: typeof parsed?.op === 'string' ? parsed.op : null,
      requestId: typeof parsed?.requestId === 'string' ? parsed.requestId : null,
      epoch: parsed?.epoch,
      status: check.status,
      errCode: check.error
    });
    return sendJson(res, check.status, { ok: false, error: check.error });
  }

  const { op, requestId, epoch, market, params } = check.value;
  const handler = Object.hasOwn(handlers, op) ? handlers[op] : null;
  if (typeof handler !== 'function') {
    logEvent(logger, { op, requestId, epoch, status: 501, errCode: 'handler_missing' });
    return sendJson(res, 501, { ok: false, error: 'handler_missing' });
  }

  const meta = { keyId: auth.keyId, op, epoch, market, paramsHash: computeParamsHash(params) };
  const claim = await idempotencyCache.begin(requestId, meta);
  if (claim.status === 'conflict') {
    logEvent(logger, { op, requestId, epoch, status: 409, errCode: 'request_id_conflict' });
    return sendJson(res, 409, { ok: false, error: 'request_id_conflict' });
  }
  if (claim.status === 'in_flight') {
    logEvent(logger, { op, requestId, epoch, status: 409, errCode: 'request_in_flight' });
    return sendJson(res, 409, { ok: false, error: 'request_in_flight' });
  }
  if (claim.status === 'replay') {
    if (claim.entry?.status === 'interrupted_uncertain') {
      logEvent(logger, { op, requestId, epoch, status: 409, errCode: 'request_interrupted_uncertain' });
      return sendJson(res, 409, { ok: false, requestId, error: 'request_interrupted_uncertain' });
    }
    if (claim.entry?.oversized || claim.entry?.bodyJson === null) {
      logEvent(logger, { op, requestId, epoch, status: 409, errCode: 'response_not_cached' });
      return sendJson(res, 409, { ok: false, requestId, error: 'response_not_cached' });
    }
    logEvent(logger, { op, requestId, epoch, status: claim.entry.status });
    return sendJson(res, claim.entry.status, claim.entry.bodyJson, { 'x-tb-rpc-replayed': '1' });
  }

  const handlerPromise = Promise.resolve().then(() => handler({ op, requestId, epoch, market, params }));
  let timedOut = false;
  let handlerSettled = false;
  try {
    const result = await runWithTimeout(handlerPromise, handlerTimeoutMs);
    handlerSettled = true;
    let status = 200;
    let bodyJson;
    if (
      result && typeof result === 'object' && !Array.isArray(result) &&
      Number.isInteger(result.status) && result.status >= 200 && result.status <= 599
    ) {
      if (result.status >= 400) {
        status = result.status;
        const errCode = sanitizeErrCode({ code: result.error || 'request_rejected' });
        bodyJson = JSON.stringify({ ok: false, requestId, error: errCode });
      } else if (Object.hasOwn(result, 'result')) {
        status = result.status;
        bodyJson = JSON.stringify({ ok: true, requestId, result: result.result ?? null });
      } else {
        bodyJson = JSON.stringify({ ok: true, requestId, result });
      }
    } else {
      bodyJson = JSON.stringify({ ok: true, requestId, result: result ?? null });
    }
    await idempotencyCache.complete(requestId, meta, { status, bodyJson });
    logEvent(logger, { op, requestId, epoch, status });
    return sendJson(res, status, bodyJson);
  } catch (err) {
    if (handlerSettled) {
      // Do not abort after the handler already executed, preventing silent double execution on retry.
      const errCode = sanitizeErrCode(err);
      logEvent(logger, { op, requestId, epoch, status: 500, errCode });
      return sendJson(res, 500, { ok: false, requestId, error: 'internal_error' });
    }
    if (err?.code === 'handler_timeout') {
      timedOut = true;
      // Keep the in_flight reservation until the late handler settles so retries cannot double-execute.
      handlerPromise.then(
        async (lateResult) => {
          try {
            let lateStatus = 200;
            let lateBody;
            if (lateResult && typeof lateResult === 'object' && !Array.isArray(lateResult)
                && Number.isInteger(lateResult.status) && lateResult.status >= 200 && lateResult.status <= 599) {
              lateStatus = lateResult.status;
              if (lateStatus >= 400) {
                const lateErrCode = sanitizeErrCode({ code: lateResult.error || 'request_rejected' });
                lateBody = JSON.stringify({ ok: false, requestId, error: lateErrCode });
              } else if (Object.hasOwn(lateResult, 'result')) {
                lateBody = JSON.stringify({ ok: true, requestId, result: lateResult.result ?? null });
              } else {
                lateBody = JSON.stringify({ ok: true, requestId, result: lateResult });
              }
            } else {
              lateBody = JSON.stringify({ ok: true, requestId, result: lateResult ?? null });
            }
            await idempotencyCache.complete(requestId, meta, { status: lateStatus, bodyJson: lateBody });
          } catch {
            // Keep fail-closed reservation; never abort after the late handler already succeeded.
          }
        },
        async (lateErr) => {
          if (lateErr?.code === 'journal_append_failed') {
            try {
              const failBody = JSON.stringify({ ok: false, requestId, error: 'journal_append_failed' });
              await idempotencyCache.complete(requestId, meta, { status: 500, bodyJson: failBody, oversized: true });
            } catch {
              // Keep fail-closed reservation; never abort after DB mutation may already be committed.
            }
            return;
          }
          try { await idempotencyCache.abort(requestId, meta); } catch { /* ignore */ }
        }
      );
      logEvent(logger, { op, requestId, epoch, status: 504, errCode: 'handler_timeout' });
      return sendJson(res, 504, { ok: false, requestId, error: 'handler_timeout' });
    }
    if (err?.code === 'journal_append_failed') {
      const bodyJson = JSON.stringify({ ok: false, requestId, error: 'journal_append_failed' });
      try {
        await idempotencyCache.complete(requestId, meta, { status: 500, bodyJson, oversized: true });
      } catch {
        // Keep fail-closed state; never abort after DB mutation may already be committed.
      }
      logEvent(logger, { op, requestId, epoch, status: 500, errCode: 'journal_append_failed' });
      return sendJson(res, 500, bodyJson);
    }
    if (!timedOut) {
      try { await idempotencyCache.abort(requestId, meta); } catch { /* ignore */ }
    }
    const errCode = sanitizeErrCode(err);
    if (Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode <= 599) {
      logEvent(logger, { op, requestId, epoch, status: err.statusCode, errCode });
      return sendJson(res, err.statusCode, { ok: false, requestId, error: errCode });
    }
    logEvent(logger, { op, requestId, epoch, status: 500, errCode });
    return sendJson(res, 500, { ok: false, requestId, error: 'internal_error' });
  }
}

export function createOracleRpcServer({
  handlers = {},
  keysById = {},
  getOwnershipEpoch,
  maxBodyBytes = 65_536,
  handlerTimeoutMs = 8000,
  nonceStore = createNonceStore(),
  idempotencyCache = createRpcIdempotencyCache(),
  logger = null,
  now = () => Date.now()
} = {}) {
  if (typeof getOwnershipEpoch !== 'function') {
    throw new TypeError('getOwnershipEpoch function is required');
  }
  const safeHandlerTimeout = Math.max(10, Math.floor(Number(handlerTimeoutMs) || 8000));

  const server = http.createServer(async (req, res) => {
    try {
      const pathname = String(req.url || '').split('?')[0];
      if (pathname === '/healthz') {
        if (req.method !== 'GET') {
          return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'GET' });
        }
        return sendJson(res, 200, { ok: true, backend: 'oracle-local' });
      }
      if (pathname === '/rpc/v1') {
        if (req.method !== 'POST') {
          return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'POST' });
        }
        return await handleRpcPost({
          req,
          res,
          handlers,
          keysById,
          getOwnershipEpoch,
          maxBodyBytes,
          handlerTimeoutMs: safeHandlerTimeout,
          nonceStore,
          idempotencyCache,
          logger,
          now
        });
      }
      return sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      logEvent(logger, { status: 500, errCode: sanitizeErrCode(err) });
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, 500, { ok: false, error: 'internal_error' });
      } else if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  server.headersTimeout = 6000;
  server.requestTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 64;
  return server;
}
