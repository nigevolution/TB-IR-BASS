import crypto from 'node:crypto';
import { signRpcRequest, validateRpcEnvelope } from './oracle-rpc-protocol.mjs';

const NO_SIDE_EFFECT_STATUSES = new Set([400, 401, 403, 404, 405, 413]);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]']);

function makeRpcError(message, { requestId, status = null, noSideEffect = false, uncertain = true, cause } = {}) {
  const err = new Error(message, cause ? { cause } : undefined);
  err.requestId = requestId;
  if (status !== null) err.status = status;
  err.noSideEffect = noSideEffect;
  err.uncertain = uncertain;
  return err;
}

function validateBaseUrl(baseUrl, allowInsecureLoopbackForTest) {
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('Invalid Oracle RPC baseUrl');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Oracle RPC baseUrl must not include credentials, query or hash');
  }
  if (parsed.pathname !== '/') {
    throw new Error('Oracle RPC baseUrl must not include a path');
  }
  const isHttps = parsed.protocol === 'https:';
  const isAllowedLoopback = allowInsecureLoopbackForTest === true
    && parsed.protocol === 'http:'
    && LOOPBACK_HOSTS.has(parsed.hostname);
  if (!isHttps && !isAllowedLoopback) {
    throw new Error('Oracle RPC requires https URL');
  }
  return parsed.origin;
}

async function readBoundedResponseText(response, maxResponseBytes, signal) {
  const declaredLen = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > maxResponseBytes) {
    response.body?.cancel?.().catch(() => {});
    const err = new Error('rpc_response_too_large');
    err.code = 'rpc_response_too_large';
    throw err;
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    const onAbort = () => {
      reader.cancel(signal.reason).catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        if (signal.aborted) {
          await reader.cancel(signal.reason).catch(() => {});
          throw signal.reason || new Error('rpc_timeout');
        }
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > maxResponseBytes) {
          await reader.cancel().catch(() => {});
          const err = new Error('rpc_response_too_large');
          err.code = 'rpc_response_too_large';
          throw err;
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  let onAbort;
  const abortPromise = new Promise((_resolve, reject) => {
    onAbort = () => reject(signal.reason || new Error('rpc_timeout'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  let text;
  try {
    text = await Promise.race([response.text(), abortPromise]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
  if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) {
    const err = new Error('rpc_response_too_large');
    err.code = 'rpc_response_too_large';
    throw err;
  }
  return text;
}

export function createOracleRpcClient({
  baseUrl,
  keyId,
  secret,
  fetchFn = fetch,
  timeoutMs = 4500,
  maxResponseBytes = 256 * 1024,
  allowInsecureLoopbackForTest = false,
  now = () => Date.now()
} = {}) {
  const origin = validateBaseUrl(baseUrl, allowInsecureLoopbackForTest);
  if (typeof keyId !== 'string' || !keyId) throw new Error('Oracle RPC keyId is required');
  if ((typeof secret !== 'string' || !secret) && !Buffer.isBuffer(secret)) {
    throw new Error('Oracle RPC secret is required');
  }
  if (typeof fetchFn !== 'function') throw new Error('fetchFn must be a function');
  const safeTimeout = Math.max(10, Math.floor(Number(timeoutMs) || 4500));
  const safeMaxResponseBytes = Math.max(1, Math.floor(Number(maxResponseBytes) || 256 * 1024));

  async function call({ op, requestId = crypto.randomUUID(), epoch, market = 'shared', params = {} } = {}) {
    const check = validateRpcEnvelope({ op, requestId, epoch, market, params });
    if (!check.ok) {
      throw makeRpcError(`rpc_${check.error}`, { requestId, status: check.status, noSideEffect: true, uncertain: false });
    }
    let rawBody;
    try {
      rawBody = JSON.stringify(check.value);
    } catch (cause) {
      throw makeRpcError('rpc_serialization_failed', { requestId, noSideEffect: true, uncertain: false, cause });
    }

    const timestamp = String(Math.trunc(now()));
    const nonce = crypto.randomBytes(16).toString('base64url');
    const signature = signRpcRequest({ secret, timestamp, nonce, rawBody });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('rpc_timeout')), safeTimeout);
    try {
      let response;
      try {
        response = await fetchFn(`${origin}/rpc/v1`, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            'x-tb-rpc-key-id': keyId,
            'x-tb-rpc-timestamp': timestamp,
            'x-tb-rpc-nonce': nonce,
            'x-tb-rpc-signature': signature
          },
          body: rawBody,
          signal: controller.signal
        });
      } catch (cause) {
        throw makeRpcError('rpc_transport_uncertain', { requestId, noSideEffect: false, uncertain: true, cause });
      }

      if (response.status === 409) {
        let parsed409 = null;
        try {
          const text409 = await readBoundedResponseText(response, safeMaxResponseBytes, controller.signal);
          parsed409 = JSON.parse(text409);
        } catch {
          throw makeRpcError('rpc_http_409', { requestId, status: 409, noSideEffect: false, uncertain: true });
        }
        const errCode = typeof parsed409?.error === 'string' ? `rpc_${parsed409.error}` : 'rpc_http_409';
        const isEpochMismatch = parsed409?.error === 'epoch_mismatch';
        throw makeRpcError(errCode, {
          requestId,
          status: 409,
          noSideEffect: isEpochMismatch,
          uncertain: !isEpochMismatch
        });
      }

      if (NO_SIDE_EFFECT_STATUSES.has(response.status)) {
        let errCode = `rpc_http_${response.status}`;
        try {
          const textErr = await readBoundedResponseText(response, safeMaxResponseBytes, controller.signal);
          const bodyErr = JSON.parse(textErr);
          if (typeof bodyErr?.error === 'string') errCode = `rpc_${bodyErr.error}`;
        } catch {
          // Status already proves no side effect occurred on the server.
        }
        throw makeRpcError(errCode, { requestId, status: response.status, noSideEffect: true, uncertain: false });
      }

      let rawResponseText;
      try {
        rawResponseText = await readBoundedResponseText(response, safeMaxResponseBytes, controller.signal);
      } catch (cause) {
        if (cause?.code === 'rpc_response_too_large') {
          throw makeRpcError('rpc_response_too_large', {
            requestId, status: response.status, noSideEffect: false, uncertain: true, cause
          });
        }
        throw makeRpcError('rpc_transport_uncertain', {
          requestId, status: response.status, noSideEffect: false, uncertain: true, cause
        });
      }

      let body;
      try {
        body = JSON.parse(rawResponseText);
      } catch (cause) {
        throw makeRpcError('rpc_invalid_response_json', {
          requestId, status: response.status, noSideEffect: false, uncertain: true, cause
        });
      }

      if (!response.ok || body?.ok !== true) {
        if (response.status === 503 && body?.error === 'ownership_epoch_unavailable') {
          throw makeRpcError('rpc_ownership_epoch_unavailable', {
            requestId, status: 503, noSideEffect: true, uncertain: false
          });
        }
        throw makeRpcError(`rpc_uncertain_http_${response.status}`, {
          requestId, status: response.status, noSideEffect: false, uncertain: true
        });
      }
      if (body.requestId !== requestId) {
        throw makeRpcError('rpc_request_id_mismatch', {
          requestId, status: response.status, noSideEffect: false, uncertain: true
        });
      }
      return { ok: true, requestId, result: body.result ?? null };
    } finally {
      clearTimeout(timer);
    }
  }

  return { call };
}
