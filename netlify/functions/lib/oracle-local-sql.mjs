const CANONICAL_DB_PATH_RE = /^\/[A-Za-z0-9_-]{1,63}$/;
const UNSAFE_URL_CHARS_RE = /[\s\x00-\x1f\x7f]/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

export function resolveDatabaseBackend(value) {
  if (!value || value === 'neon') return 'neon';
  if (value === 'oracle-local') return value;
  throw new Error('Unknown database backend');
}

export function validateLocalPgUrl(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Local PostgreSQL URL is required');
  }
  if (UNSAFE_URL_CHARS_RE.test(value)) {
    throw new Error('Only a local PostgreSQL URL without whitespace or control characters is allowed');
  }
  if (value.includes('?') || value.includes('#')) {
    throw new Error('Only a local PostgreSQL URL without query parameters is allowed');
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Local PostgreSQL URL is required');
  }
  if (!['postgresql:', 'postgres:'].includes(parsed.protocol) ||
      !['127.0.0.1', '[::1]'].includes(parsed.hostname) ||
      parsed.search || parsed.hash) {
    throw new Error('Only a local PostgreSQL URL without query parameters is allowed');
  }
  const afterScheme = value.slice(value.indexOf('://') + 3);
  const slashIdx = afterScheme.indexOf('/');
  const rawPath = slashIdx === -1 ? '' : afterScheme.slice(slashIdx);
  if (!CANONICAL_DB_PATH_RE.test(rawPath) || !CANONICAL_DB_PATH_RE.test(parsed.pathname)) {
    throw new Error('Only a local PostgreSQL URL with a canonical database path is allowed');
  }
  const effectivePort = parsed.port || '5432';
  const portNum = /^\d+$/.test(effectivePort) ? Number(effectivePort) : NaN;
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error('Only a local PostgreSQL URL with a valid port is allowed');
  }
  parsed.port = String(portNum);
  return parsed.toString();
}

export function parseLocalPgConfig(value, { env = process.env } = {}) {
  const canonical = validateLocalPgUrl(value);
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  if (
    effectiveEnv.PGOPTIONS !== undefined &&
    effectiveEnv.PGOPTIONS !== null &&
    String(effectiveEnv.PGOPTIONS) !== ''
  ) {
    throw new Error('PGOPTIONS is not allowed with oracle-local');
  }
  const parsed = new URL(canonical);
  const host = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  const port = Number(parsed.port || '5432');
  let user = '';
  let password = '';
  try {
    user = parsed.username ? decodeURIComponent(parsed.username) : '';
    password = parsed.password ? decodeURIComponent(parsed.password) : '';
  } catch {
    throw new Error('Only a valid local PostgreSQL URL is allowed');
  }
  if (CONTROL_CHARS_RE.test(user) || CONTROL_CHARS_RE.test(password)) {
    throw new Error('Only a local PostgreSQL URL without control characters in credentials is allowed');
  }
  if (
    !user &&
    effectiveEnv.PGUSER !== undefined &&
    effectiveEnv.PGUSER !== null &&
    String(effectiveEnv.PGUSER) !== ''
  ) {
    throw new Error('PGUSER is not allowed with oracle-local when username is empty');
  }
  if (
    !password &&
    effectiveEnv.PGPASSWORD !== undefined &&
    effectiveEnv.PGPASSWORD !== null &&
    String(effectiveEnv.PGPASSWORD) !== ''
  ) {
    throw new Error('PGPASSWORD is not allowed with oracle-local when password is empty');
  }
  return {
    host,
    port,
    user,
    password,
    database: parsed.pathname.slice(1),
    ssl: false,
    options: undefined,
    application_name: 'tb-bass-oracle-local'
  };
}

export function makeTaggedPgSql(pool) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('PostgreSQL pool required');
  return async (strings, ...values) => {
    if (!Array.isArray(strings) || strings.length !== values.length+1) throw new TypeError('SQL tagged template required');
    const query = strings.map((part,i) => part + (i < values.length ? '$'+(i+1) : '')).join('');
    return (await pool.query(query,values)).rows;
  };
}
