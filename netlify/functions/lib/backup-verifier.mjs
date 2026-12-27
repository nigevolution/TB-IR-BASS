import crypto from 'node:crypto';
import { parseJournalKey } from './encrypted-journal.mjs';

export const SIX_CORE_TABLES = Object.freeze([
  'cart_checkouts',
  'cakto_webhook_orders',
  'cakto_buyer_directory',
  'checkout_rate_limits',
  'brl_delivery_jobs',
  'usd_delivery_jobs'
]);

const TABLE_SET = new Set(SIX_CORE_TABLES);
const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeStrictBase64(value, expectedBytes, label) {
  if (typeof value !== 'string' || !value || value.length % 4 !== 0 || !B64_RE.test(value)) {
    throw new Error(`Invalid backup base64 for ${label}`);
  }
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value || (expectedBytes !== undefined && buf.length !== expectedBytes)) {
    throw new Error(`Invalid backup cipher parameter: ${label}`);
  }
  return buf;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function hashesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !HEX64_RE.test(a) || !HEX64_RE.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function canonicalizeJson(value) {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))) {
      out[key] = canonicalizeJson(value[key]);
    }
    return out;
  }
  return value;
}

function sortRowsUtf8(rows) {
  return rows
    .map((row) => JSON.stringify(canonicalizeJson(row)))
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
}

const SEQ_NAME_RE = /^([a-z_][a-z0-9_]*\.)?[a-z_][a-z0-9_]*$/;

function isSequenceAhead(lastValue, isCalled, maxId) {
  const maxBig = BigInt(maxId || 0);
  if (maxBig === 0n) return true;
  if (lastValue === null || lastValue === undefined) return false;
  const lv = BigInt(lastValue);
  return isCalled ? lv >= maxBig : lv > maxBig;
}

function validateSequenceHead(sequences, maxCartCheckoutId, liveSeqState = null) {
  const maxBig = BigInt(maxCartCheckoutId || 0);
  if (maxBig === 0n) return;
  if (liveSeqState) {
    if (!isSequenceAhead(liveSeqState.lastValue, liveSeqState.isCalled, maxBig)) {
      throw new Error(`sequence_behind_max_id: ${liveSeqState.sequenceName}`);
    }
  }
  const seq = sequences.find((s) => s.sequencename === 'cart_checkouts_id_seq');
  if (!seq) return;
  const seqIsCalled = seq.is_called === undefined ? true : seq.is_called === true;
  if (!isSequenceAhead(seq.last_value, seqIsCalled, maxBig)) {
    throw new Error('sequence_behind_max_id: cart_checkouts_id_seq');
  }
}

export async function computeSixTablesFingerprint(poolOrClient, { requireAllPopulated = true } = {}) {
  if (!poolOrClient || typeof poolOrClient.query !== 'function') {
    throw new TypeError('PostgreSQL pool or client required');
  }
  const useTransaction = typeof poolOrClient.connect === 'function';
  const client = useTransaction ? await poolOrClient.connect() : poolOrClient;
  let txOpen = false;
  try {
    if (useTransaction) {
      await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
      txOpen = true;
      await client.query("SET LOCAL TimeZone = 'UTC'");
    }

    const counts = {};
    const tableData = {};
    let maxCartCheckoutId = 0n;

    for (const table of SIX_CORE_TABLES) {
      // Static allowlist only; never accepts caller-controlled identifiers.
      const rows = (await client.query(`SELECT to_jsonb(t) AS record FROM ${table} AS t`)).rows || [];
      counts[table] = rows.length;
      if (requireAllPopulated && rows.length === 0) {
        throw new Error(`table_empty: ${table}`);
      }
      if (table === 'cart_checkouts') {
        for (const r of rows) {
          if (r?.record?.id !== undefined && r?.record?.id !== null) {
            const idBig = BigInt(r.record.id);
            if (idBig > maxCartCheckoutId) maxCartCheckoutId = idBig;
          }
        }
      }
      tableData[table] = sortRowsUtf8(rows.map((r) => r.record));
    }

    const tablesParam = [...SIX_CORE_TABLES];
    const columnsRes = await client.query(
      `SELECT table_name, ordinal_position, column_name, data_type, udt_name, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [tablesParam]
    );
    const constraintsRes = await client.query(
      `SELECT c.relname AS table_name, con.conname, con.contype, pg_get_constraintdef(con.oid, true) AS definition
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) AND con.contype IN ('p', 'u', 'c', 'f')`,
      [tablesParam]
    );
    const indexesRes = await client.query(
      `SELECT tablename AS table_name, indexname, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      [tablesParam]
    );
    const sequencesRes = await client.query(
      `SELECT sequencename, data_type, start_value, min_value, max_value, increment_by, cycle, last_value
       FROM pg_sequences
       WHERE schemaname = 'public'
       ORDER BY sequencename`
    );

    const seqNameRes = await client.query(
      'SELECT pg_get_serial_sequence($1, $2) AS seq_name',
      ['public.cart_checkouts', 'id']
    );
    const sequenceName = seqNameRes.rows?.[0]?.seq_name || null;
    if (maxCartCheckoutId > 0n && (!sequenceName || !SEQ_NAME_RE.test(sequenceName))) {
      throw new Error('sequence_missing: cart_checkouts.id');
    }
    let liveSeqState = null;
    if (sequenceName && SEQ_NAME_RE.test(sequenceName)) {
      const seqStateRes = await client.query(`SELECT last_value, is_called FROM ${sequenceName}`);
      liveSeqState = {
        sequenceName,
        lastValue: seqStateRes.rows?.[0]?.last_value ?? null,
        isCalled: seqStateRes.rows?.[0]?.is_called === true
      };
    }

    const columns = sortRowsUtf8(columnsRes.rows || []);
    const constraints = sortRowsUtf8(constraintsRes.rows || []);
    const indexes = sortRowsUtf8(indexesRes.rows || []);
    const sequencesRows = sequencesRes.rows || [];
    validateSequenceHead(sequencesRows, maxCartCheckoutId, liveSeqState);
    const sequences = sortRowsUtf8(sequencesRows);

    const dataDigest = sha256Hex(JSON.stringify(tableData));
    const schemaDigest = sha256Hex(JSON.stringify({ columns, constraints, indexes, sequences }));
    const combinedDigest = sha256Hex(`${dataDigest}:${schemaDigest}`);

    if (useTransaction) {
      await client.query('COMMIT');
      txOpen = false;
    }

    return { dataDigest, schemaDigest, combinedDigest, counts, sequences: sequencesRows };
  } catch (err) {
    if (useTransaction && txOpen) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    if (useTransaction && typeof client.release === 'function') {
      client.release();
    }
  }
}

export async function verifyNextvalNoCollision(
  poolOrClient,
  { table = 'cart_checkouts', idColumn = 'id', smokeInsertFn = null } = {}
) {
  if (!TABLE_SET.has(table) || !IDENT_RE.test(idColumn)) {
    throw new Error('Invalid table or idColumn for sequence check');
  }
  const maxRes = await poolOrClient.query(`SELECT COALESCE(MAX(${idColumn}), 0)::text AS max_id FROM ${table}`);
  const maxId = BigInt(maxRes.rows?.[0]?.max_id ?? '0');

  const seqNameRes = await poolOrClient.query(
    'SELECT pg_get_serial_sequence($1, $2) AS seq_name',
    [`public.${table}`, idColumn]
  );
  const sequenceName = seqNameRes.rows?.[0]?.seq_name;
  if (!sequenceName || !SEQ_NAME_RE.test(sequenceName)) {
    throw new Error(`sequence_missing: ${table}.${idColumn}`);
  }

  const seqStateRes = await poolOrClient.query(`SELECT last_value, is_called FROM ${sequenceName}`);
  const rawLast = seqStateRes.rows?.[0]?.last_value;
  const lastValue = rawLast === null || rawLast === undefined ? null : BigInt(rawLast);
  const isCalled = seqStateRes.rows?.[0]?.is_called === true;
  if (maxId > 0n && !isSequenceAhead(lastValue, isCalled, maxId)) {
    throw new Error(`sequence_behind_max_id: ${sequenceName}`);
  }

  const result = {
    ok: true,
    table,
    idColumn,
    sequenceName,
    maxId: maxId.toString(),
    lastValue: lastValue === null ? null : lastValue.toString(),
    isCalled
  };

  if (typeof smokeInsertFn === 'function') {
    const newId = BigInt(await smokeInsertFn());
    if (newId <= maxId) {
      throw new Error(`nextval_collision_detected: ${newId} <= ${maxId}`);
    }
    result.smokeInsertedId = newId.toString();
  }
  return result;
}

export function encryptBackupBytes(buffer, { key, keyId = 'b1' } = {}) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
    throw new TypeError('Backup plaintext must be a Buffer or Uint8Array');
  }
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId)) {
    throw new Error('Invalid backup keyId');
  }
  const plain = Buffer.from(buffer);
  const keyBuf = parseJournalKey(key);
  const iv = crypto.randomBytes(12);
  const plaintextSha256 = sha256Hex(plain);
  const aad = Buffer.from(`tb-backup|v1|${keyId}|${plaintextSha256}`, 'utf8');

  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  const ciphertextSha256 = sha256Hex(ciphertext);

  const envelope = {
    v: 1,
    alg: 'aes-256-gcm',
    keyId,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    plaintextSha256,
    ciphertextSha256,
    ciphertext: ciphertext.toString('base64')
  };
  return Buffer.from(JSON.stringify(envelope), 'utf8');
}

export function decryptBackupBytes(envelopeBuffer, { keysById } = {}) {
  if (!keysById || typeof keysById !== 'object' || Array.isArray(keysById)) {
    throw new Error('keysById object is required');
  }
  let env;
  try {
    env = JSON.parse(Buffer.from(envelopeBuffer).toString('utf8'));
  } catch {
    throw new Error('Invalid backup envelope JSON');
  }
  if (env?.v !== 1 || env?.alg !== 'aes-256-gcm' || !KEY_ID_RE.test(env?.keyId || '')) {
    throw new Error('Unsupported backup envelope');
  }
  if (!Object.hasOwn(keysById, env.keyId)) {
    throw new Error('Backup decryption key missing');
  }
  if (!HEX64_RE.test(env.plaintextSha256 || '') || !HEX64_RE.test(env.ciphertextSha256 || '')) {
    throw new Error('Invalid backup digest format');
  }

  const keyBuf = parseJournalKey(keysById[env.keyId]);
  const iv = decodeStrictBase64(env.iv, 12, 'iv');
  const tag = decodeStrictBase64(env.tag, 16, 'tag');
  const ciphertext = decodeStrictBase64(env.ciphertext, undefined, 'ciphertext');
  if (!hashesEqual(sha256Hex(ciphertext), env.ciphertextSha256)) {
    throw new Error('Backup ciphertext digest mismatch');
  }

  let plain;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAAD(Buffer.from(`tb-backup|v1|${env.keyId}|${env.plaintextSha256}`, 'utf8'));
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Backup decryption failed');
  }

  if (!hashesEqual(sha256Hex(plain), env.plaintextSha256)) {
    throw new Error('Backup plaintext digest mismatch');
  }
  return plain;
}
