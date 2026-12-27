#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  closeSqlClient,
  ensureCartSchema,
  getSqlClient
} from '../netlify/functions/lib/db.mjs';
import { ensureBrlDeliverySchema } from '../netlify/functions/lib/brl-delivery-store.mjs';
import { ensureUsdDeliverySchema } from '../netlify/functions/lib/usd-delivery-store.mjs';
import {
  createFileJournalStore,
  createBlobJournalStore,
  parseJournalKey
} from '../netlify/functions/lib/encrypted-journal.mjs';
import { createOciRecoveryStore } from '../netlify/functions/lib/oci-recovery-store.mjs';
import { parseLocalPgConfig } from '../netlify/functions/lib/oracle-local-sql.mjs';
import { isPlainObject } from '../netlify/functions/lib/oracle-rpc-protocol.mjs';
import { createPersistentRpcIdempotencyStore } from '../netlify/functions/lib/oracle-rpc-idempotency-store.mjs';
import { createOracleRpcHandlers } from '../netlify/functions/lib/oracle-rpc-handlers.mjs';
import { createOracleRpcServer } from '../netlify/functions/lib/oracle-rpc-server.mjs';
import {
  createBlobOwnershipStore,
  readOwnershipState
} from '../netlify/functions/lib/ownership-controller.mjs';

const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const NOFOLLOW_FLAG = fs.constants.O_NOFOLLOW || 0;

function sanitizeCode(err) {
  const raw = err?.code || err?.name || 'daemon_error';
  return String(raw).replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) || 'daemon_error';
}

function defaultLogger(entry) {
  if (!entry || typeof entry !== 'object') return;
  const safe = {
    ts: new Date().toISOString(),
    event: typeof entry.event === 'string' ? entry.event.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64) : 'rpc_request',
    op: entry.op ?? null,
    requestId: entry.requestId ?? null,
    epoch: Number.isSafeInteger(entry.epoch) ? entry.epoch : null,
    status: Number.isInteger(entry.status) ? entry.status : null,
    errCode: entry.errCode ?? null
  };
  process.stdout.write(`${JSON.stringify(safe)}\n`);
}

function parseRpcKeysJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('TB_ORACLE_RPC_KEYS_JSON is required');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('TB_ORACLE_RPC_KEYS_JSON must be valid JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('TB_ORACLE_RPC_KEYS_JSON must be a JSON object');
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    throw new Error('TB_ORACLE_RPC_KEYS_JSON must contain at least one key');
  }
  const keysById = {};
  for (const [keyId, secret] of entries) {
    if (!KEY_ID_RE.test(keyId)) {
      throw new Error('Invalid RPC key identifier');
    }
    if (typeof secret !== 'string' || secret.trim().length === 0) {
      throw new Error('RPC key secret must be a non-empty string');
    }
    keysById[keyId] = secret;
  }
  return keysById;
}

function parsePort(raw, fallback = 8787) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) throw new Error('Invalid TB_ORACLE_RPC_PORT');
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error('TB_ORACLE_RPC_PORT must be between 1 and 65535');
  }
  return num;
}

function isActiveOracleEpoch(state) {
  return Boolean(
    state
    && state.version === 1
    && Number.isSafeInteger(state.epoch)
    && state.epoch > 0
    && state.epoch < Number.MAX_SAFE_INTEGER
    && state.status === 'active'
    && state.backend === 'oracle-local'
  );
}

export function readEpochFromFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096) return null;
    const raw = fs.readFileSync(fd, 'utf8');
    const parsed = JSON.parse(raw);
    return isActiveOracleEpoch(parsed) ? parsed.epoch : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function buildDaemonConfig(env = process.env) {
  const pgUrl = env?.TB_ORACLE_PG_URL;
  parseLocalPgConfig(pgUrl, { env });

  const host = String(env?.TB_ORACLE_RPC_HOST || '127.0.0.1').trim();
  const allowNonLoopback = env?.TB_ORACLE_RPC_ALLOW_NON_LOOPBACK === 'true';
  if (!LOOPBACK_HOSTS.has(host) && !allowNonLoopback) {
    throw new Error('Non-loopback TB_ORACLE_RPC_HOST requires TB_ORACLE_RPC_ALLOW_NON_LOOPBACK=true');
  }

  const port = parsePort(env?.TB_ORACLE_RPC_PORT, 8787);
  const keysById = parseRpcKeysJson(env?.TB_ORACLE_RPC_KEYS_JSON);
  const journalKey = parseJournalKey(env?.TB_JOURNAL_KEY_B64);

  const journalKeyId = String(env?.TB_JOURNAL_KEY_ID || 'k1').trim();
  if (!KEY_ID_RE.test(journalKeyId)) {
    throw new Error('Invalid TB_JOURNAL_KEY_ID');
  }

  const stateDir = typeof env?.TB_STATE_DIR === 'string' ? env.TB_STATE_DIR.trim() : '';
  if (!stateDir || stateDir.includes('\0')) {
    throw new Error('TB_STATE_DIR is required');
  }

  const epochSource = String(env?.TB_ORACLE_EPOCH_SOURCE || '').trim();
  if (!['file','blobs','oci'].includes(epochSource)) {
    throw new Error('TB_ORACLE_EPOCH_SOURCE must be file, blobs or oci');
  }
  const ownershipEpochFile = typeof env?.TB_OWNERSHIP_EPOCH_FILE === 'string'
    ? env.TB_OWNERSHIP_EPOCH_FILE.trim()
    : '';
  if (epochSource === 'file' && (!ownershipEpochFile || ownershipEpochFile.includes('\0'))) {
    throw new Error('TB_OWNERSHIP_EPOCH_FILE is required when TB_ORACLE_EPOCH_SOURCE=file');
  }

  const netlifySiteId = typeof env?.TB_NETLIFY_SITE_ID === 'string' ? env.TB_NETLIFY_SITE_ID.trim() : '';
  const netlifyBlobsToken = typeof env?.TB_NETLIFY_BLOBS_TOKEN === 'string' ? env.TB_NETLIFY_BLOBS_TOKEN.trim() : '';
  const journalSource = String(env?.TB_ORACLE_JOURNAL_SOURCE || (epochSource === 'file' ? 'file' : epochSource)).trim();
  if (!['blobs','file','oci'].includes(journalSource)) throw new Error('Invalid external journal source');
  if (epochSource !== 'file' && journalSource !== epochSource) throw new Error('Production requires matching external journal');
  const ociRecoveryUrl=String(env?.TB_OCI_RECOVERY_URL||'').trim();
  if (epochSource==='oci'||journalSource==='oci') createOciRecoveryStore({url:ociRecoveryUrl,name:'validate'});
  if ((epochSource === 'blobs' || journalSource === 'blobs') && (!netlifySiteId || !netlifyBlobsToken)) {
    throw new Error('External blobs credentials are required');
  }


  return {
    pgUrl,
    host,
    port,
    keysById,
    journalKey,
    journalKeyId,
    stateDir,
    epochSource,
    journalSource,
    ociRecoveryUrl,
    ownershipEpochFile: epochSource === 'file' ? ownershipEpochFile : null,
    netlifySiteId: netlifySiteId && netlifyBlobsToken ? netlifySiteId : null,
    netlifyBlobsToken: netlifySiteId && netlifyBlobsToken ? netlifyBlobsToken : null,
    maxBodyBytes: 65_536,
    handlerTimeoutMs: 8000
  };
}

function ensureStateDir(dirPath) {
  if (fs.existsSync(dirPath)) return;
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  fs.chmodSync(dirPath, 0o700);
}

export async function createDaemonRuntime(config, deps = {}) {
  const {
    getSqlClientFn = getSqlClient,
    closeSqlClientFn = closeSqlClient,
    ensureCartSchemaFn = ensureCartSchema,
    ensureBrlDeliverySchemaFn = ensureBrlDeliverySchema,
    ensureUsdDeliverySchemaFn = ensureUsdDeliverySchema,
    createFileJournalStoreFn = createFileJournalStore,
    createBlobJournalStoreFn = createBlobJournalStore,
    createOciRecoveryStoreFn = createOciRecoveryStore,
    getExternalBlobStoreFn = async (opts) => {
      const { getStore } = await import('@netlify/blobs');
      return getStore(opts);
    },
    createPersistentRpcIdempotencyStoreFn = createPersistentRpcIdempotencyStore,
    createOracleRpcHandlersFn = createOracleRpcHandlers,
    createOracleRpcServerFn = createOracleRpcServer,
    createBlobOwnershipStoreFn = createBlobOwnershipStore,
    readOwnershipStateFn = readOwnershipState,
    readEpochFromFileFn = readEpochFromFile,
    logger = defaultLogger,
    now = () => Date.now(),
    port: portOverride
  } = deps;

  ensureStateDir(config.stateDir);

  if (getSqlClientFn === getSqlClient) {
    process.env.TB_SQL_BACKEND = 'oracle-local';
    if (config.pgUrl) process.env.TB_ORACLE_PG_URL = config.pgUrl;
  }

  const sql = getSqlClientFn({ allowLocalPg: true });
  await ensureCartSchemaFn(sql);
  await ensureBrlDeliverySchemaFn(sql);
  await ensureUsdDeliverySchemaFn(sql);

  const journalPath = path.join(config.stateDir, 'journal.ndjson');
  const idempotencyPath = path.join(config.stateDir, 'rpc-idempotency.ndjson');
  if (config.epochSource !== 'file' && config.journalSource !== config.epochSource) throw new Error('Production requires matching external journal');
  const journalStore = config.journalSource === 'oci'
    ? createBlobJournalStoreFn({blobStore:createOciRecoveryStoreFn({url:config.ociRecoveryUrl,name:'tb-oracle-encrypted-journal-v1'})})
    : config.journalSource === 'blobs'
    ? createBlobJournalStoreFn({
      blobStore: await getExternalBlobStoreFn({ name: 'tb-oracle-encrypted-journal-v1',
        siteID: config.netlifySiteId, token: config.netlifyBlobsToken, consistency: 'strong' }),
    })
    : createFileJournalStoreFn(journalPath);

  const idempotencyStore = createPersistentRpcIdempotencyStoreFn({
    filePath: idempotencyPath,
    encryptionKey: config.journalKey,
    encryptionKeyId: config.journalKeyId,
    now
  });

  let getOwnershipEpoch;
  if (config.epochSource === 'file') {
    getOwnershipEpoch = async () => readEpochFromFileFn(config.ownershipEpochFile);
  } else {
    const ownershipStoreOpts = config.epochSource==='oci'
      ? {getStoreFn: async opts=>createOciRecoveryStoreFn({url:config.ociRecoveryUrl,name:opts.name})}
      : config.netlifySiteId && config.netlifyBlobsToken
      ? {
          getStoreFn: async (opts) => {
            const { getStore } = await import('@netlify/blobs');
            return getStore({
              ...opts,
              siteID: config.netlifySiteId,
              token: config.netlifyBlobsToken
            });
          }
        }
      : undefined;
    const ownershipStore = createBlobOwnershipStoreFn(ownershipStoreOpts);
    getOwnershipEpoch = async () => {
      try {
        const res = await readOwnershipStateFn(ownershipStore);
        return isActiveOracleEpoch(res?.state) ? res.state.epoch : null;
      } catch (err) {
        logger({ event: 'ownership_epoch_read_failed', errCode: sanitizeCode(err) });
        return null;
      }
    };
  }

  const handlers = createOracleRpcHandlersFn({
    sql,
    journalStore,
    journalKey: config.journalKey,
    journalKeyId: config.journalKeyId,
    requireJournal: true,
    logger,
    now
  });

  const server = createOracleRpcServerFn({
    handlers,
    keysById: config.keysById,
    getOwnershipEpoch,
    maxBodyBytes: config.maxBodyBytes ?? 65_536,
    handlerTimeoutMs: config.handlerTimeoutMs ?? 8000,
    idempotencyCache: idempotencyStore,
    logger,
    now
  });

  const listenPort = portOverride !== undefined ? portOverride : config.port;
  let stopped = false;

  return {
    server,
    handlers,
    journalStore,
    idempotencyStore,
    getOwnershipEpoch,
    async start() {
      await new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        server.once('error', onError);
        server.listen(listenPort, config.host, () => {
          server.off('error', onError);
          resolve();
        });
      });
      const addr = server.address();
      return {
        host: config.host,
        port: typeof addr === 'object' && addr ? addr.port : listenPort
      };
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      server.closeIdleConnections?.();
      if (server.listening) {
        await new Promise((resolve) => server.close(() => resolve()));
      }
      idempotencyStore.close?.();
      await closeSqlClientFn();
    }
  };
}

async function main() {
  const config = buildDaemonConfig(process.env);
  const runtime = await createDaemonRuntime(config);
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    defaultLogger({ event: 'daemon_stopping', errCode: signal });
    const forceTimer = setTimeout(() => {
      defaultLogger({ event: 'daemon_stop_timeout', errCode: signal });
      process.exit(1);
    }, 10_000);
    forceTimer.unref?.();
    try {
      await runtime.stop();
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      defaultLogger({ event: 'daemon_stop_failed', errCode: sanitizeCode(err) });
      process.exit(1);
    }
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  const bound = await runtime.start();
  defaultLogger({ event: 'daemon_started', status: bound.port });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    process.stderr.write(`${JSON.stringify({ event: 'daemon_boot_failed', code: sanitizeCode(err) })}\n`);
    process.exit(1);
  });
}
