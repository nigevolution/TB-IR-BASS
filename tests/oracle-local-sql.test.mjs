import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  makeTaggedPgSql,
  validateLocalPgUrl,
  parseLocalPgConfig,
  resolveDatabaseBackend
} from '../netlify/functions/lib/oracle-local-sql.mjs';

test('Oracle aceita apenas conexão local e exige seleção explícita',()=>{
  assert.equal(resolveDatabaseBackend('oracle-local'), 'oracle-local');
  assert.equal(resolveDatabaseBackend('neon'), 'neon');
  assert.equal(resolveDatabaseBackend(''), 'neon');
  assert.throws(()=>resolveDatabaseBackend('automatic'), /backend/);
  assert.equal(validateLocalPgUrl('postgresql://app:fake@127.0.0.1:5432/tb'), 'postgresql://app:fake@127.0.0.1:5432/tb');
  assert.equal(validateLocalPgUrl('postgres://app:fake@127.0.0.1/tb'), 'postgres://app:fake@127.0.0.1:5432/tb');
  assert.equal(validateLocalPgUrl('postgresql://app:fake@[::1]:5433/tb_prod-1'), 'postgresql://app:fake@[::1]:5433/tb_prod-1');
  assert.equal(validateLocalPgUrl('postgresql://app:fake@[::1]/tb'), 'postgresql://app:fake@[::1]:5432/tb');
  const invalidUrls = [
    '',
    null,
    undefined,
    123,
    ' postgresql://app:fake@127.0.0.1:5432/tb',
    'postgresql://app:fake@127.0.0.1:5432/tb ',
    'postgresql://app:fake@127.0.0.1:5432/tb\n',
    'postgresql://app:fa ke@127.0.0.1:5432/tb',
    'postgresql://app:fake@127.0.0.1:5432/tb\x00',
    'postgresql://app:fake@remote.example.invalid/tb',
    'postgresql://app:fake@localhost:5432/tb',
    'postgresql://app:fake@localhost/tb?host=remote.example.invalid',
    'postgresql://app:fake@127.0.0.1:5432/tb?',
    'postgresql://app:fake@127.0.0.1:5432/tb#',
    'postgresql://app:fake@127.0.0.1:5432/tb?#',
    'postgresql://app:fake@127.0.0.1:5432/tb?sslmode=require',
    'postgresql://app:fake@127.0.0.1:5432/tb#frag',
    'https://127.0.0.1/tb',
    'postgresql://app:fake@127.0.0.1:5432/',
    'postgresql://app:fake@127.0.0.1:5432//tb',
    'postgresql://app:fake@127.0.0.1:5432/tb/extra',
    'postgresql://app:fake@127.0.0.1:5432/tb/../other',
    'postgresql://app:fake@127.0.0.1:5432/tb/..',
    'postgresql://app:fake@127.0.0.1:5432/tb.dot',
    'postgresql://app:fake@127.0.0.1:5432/' + 'a'.repeat(64),
    'postgresql://app:fake@127.0.0.1:0/tb',
    'postgresql://app:fake@127.0.0.1:65536/tb',
    'postgresql://app:fake@127.0.0.1:abc/tb'
  ];
  for (const url of invalidUrls) {
    assert.throws(() => validateLocalPgUrl(url), /local/i, `deveria rejeitar: ${String(url)}`);
  }
});

test('parseLocalPgConfig retorna objeto explícito seguro e normalizado para pg.Pool', () => {
  assert.deepEqual(
    parseLocalPgConfig('postgresql://tb%20app:s%40cr%25t@[::1]:5433/tb_bass-1'),
    {
      host: '::1',
      port: 5433,
      user: 'tb app',
      password: 's@cr%t',
      database: 'tb_bass-1',
      ssl: false,
      options: undefined,
      application_name: 'tb-bass-oracle-local'
    }
  );
  assert.deepEqual(
    parseLocalPgConfig('postgres://app:pass@127.0.0.1/tb'),
    {
      host: '127.0.0.1',
      port: 5432,
      user: 'app',
      password: 'pass',
      database: 'tb',
      ssl: false,
      options: undefined,
      application_name: 'tb-bass-oracle-local'
    }
  );
  assert.throws(() => parseLocalPgConfig('postgresql://app:pass@localhost:5432/tb'), /local/i);
});

test('parseLocalPgConfig rejeita caracteres de controle após decodeURIComponent e override via PG* env', () => {
  assert.throws(
    () => parseLocalPgConfig('postgresql://app%0Aname:pass@127.0.0.1:5432/tb', { env: {} }),
    /control/i
  );
  assert.throws(
    () => parseLocalPgConfig('postgresql://app:pass%00word@127.0.0.1:5432/tb', { env: {} }),
    /control/i
  );
  assert.throws(
    () => parseLocalPgConfig('postgresql://app:pass%7F@127.0.0.1:5432/tb', { env: {} }),
    /control/i
  );
  // Espaço codificado (%20) continua permitido
  assert.equal(
    parseLocalPgConfig('postgresql://tb%20app:pass@127.0.0.1:5432/tb', { env: {} }).user,
    'tb app'
  );
  // PGOPTIONS nunca permitido quando não vazio
  assert.throws(
    () => parseLocalPgConfig('postgresql://app:pass@127.0.0.1:5432/tb', { env: { PGOPTIONS: '-c search_path=evil' } }),
    /PGOPTIONS/
  );
  assert.doesNotThrow(
    () => parseLocalPgConfig('postgresql://app:pass@127.0.0.1:5432/tb', { env: { PGOPTIONS: '' } })
  );
  // PGUSER/PGPASSWORD bloqueados se o campo correspondente estiver vazio na URL
  assert.throws(
    () => parseLocalPgConfig('postgresql://:pass@127.0.0.1:5432/tb', { env: { PGUSER: 'override' } }),
    /PGUSER/
  );
  assert.throws(
    () => parseLocalPgConfig('postgresql://app@127.0.0.1:5432/tb', { env: { PGPASSWORD: 'secret' } }),
    /PGPASSWORD/
  );
  assert.throws(
    () => parseLocalPgConfig('postgresql://127.0.0.1:5432/tb', { env: { PGUSER: 'override' } }),
    /PGUSER/
  );
  assert.throws(
    () => parseLocalPgConfig('postgresql://127.0.0.1:5432/tb', { env: { PGPASSWORD: 'secret' } }),
    /PGPASSWORD/
  );
  // Quando preenchidos explicitamente na URL, PGUSER/PGPASSWORD no env não impedem parse
  assert.deepEqual(
    parseLocalPgConfig('postgresql://app:pass@127.0.0.1:5432/tb', {
      env: { PGUSER: 'other', PGPASSWORD: 'other' }
    }).user,
    'app'
  );
});
test('preserva parametrização, JSON e retorno; nunca concatena dados em SQL',async()=>{
  const captured=[];
  const sql=makeTaggedPgSql({query:async(text,values)=>{captured.push({text,values});return {rows:[{ok:true}]}}});
  const input="' ; DROP TABLE x; --";
  assert.deepEqual(await sql`SELECT ${input}, ${JSON.stringify(['ir'])}::jsonb`,[{ok:true}]);
  assert.deepEqual(captured,[{text:'SELECT $1, $2::jsonb',values:[input,'["ir"]']}]);
});
test('falha da Oracle é propagada, não repete SQL automaticamente',async()=>{
  let calls=0;
  const sql=makeTaggedPgSql({query:async()=>{calls++;throw Error('connection lost after send')}});
  await assert.rejects(sql`UPDATE table SET x=${1}`,/connection lost/);
  assert.equal(calls,1);
});
test('Oracle selecionada sem URL local falha fechada, sem tentar Neon',async()=>{
  const old=process.env.TB_SQL_BACKEND;
  const oldUrl=process.env.TB_ORACLE_PG_URL;
  try{
    process.env.TB_SQL_BACKEND='oracle-local';
    delete process.env.TB_ORACLE_PG_URL;
    // Mesmo com variáveis Neon ausentes, o erro correto é Oracle local.
    const {getSqlClient}=await import('../netlify/functions/lib/db.mjs');
    assert.throws(getSqlClient,/Local PostgreSQL URL/);
  } finally {
    if(old===undefined)delete process.env.TB_SQL_BACKEND;else process.env.TB_SQL_BACKEND=old;
    if(oldUrl===undefined)delete process.env.TB_ORACLE_PG_URL;else process.env.TB_ORACLE_PG_URL=oldUrl;
  }
});

test('db.mjs chaveia cache por backend+hash, fecha pool antigo, limita max e usa config explícita', async () => {
  const saved = {
    TB_SQL_BACKEND: process.env.TB_SQL_BACKEND,
    TB_ORACLE_PG_URL: process.env.TB_ORACLE_PG_URL,
    TB_ORACLE_PG_POOL_MAX: process.env.TB_ORACLE_PG_POOL_MAX,
    NETLIFY_DB_URL: process.env.NETLIFY_DB_URL,
    NETLIFY_DATABASE_URL: process.env.NETLIFY_DATABASE_URL
  };
  const OriginalPool = pg.Pool;
  const createdPools = [];
  pg.Pool = class FakePool {
    constructor(config) {
      this.config = config;
      this.ended = false;
      this.listeners = new Map();
      createdPools.push(this);
    }
    on(evt, fn) { this.listeners.set(evt, fn); }
    async query() { return { rows: [] }; }
    async end() { this.ended = true; }
  };

  try {
    const db = await import('../netlify/functions/lib/db.mjs');
    process.env.TB_SQL_BACKEND = 'oracle-local';
    process.env.TB_ORACLE_PG_URL = 'postgresql://u1:p1@127.0.0.1:5432/tb_one';
    delete process.env.TB_ORACLE_PG_POOL_MAX;

    const c1 = db.getSqlClient();
    const c1Again = db.getSqlClient();
    assert.equal(c1, c1Again);
    assert.equal(createdPools.length, 1);
    assert.equal(createdPools[0].config.connectionString, undefined);
    assert.equal(createdPools[0].config.host, '127.0.0.1');
    assert.equal(createdPools[0].config.port, 5432);
    assert.equal(createdPools[0].config.database, 'tb_one');
    assert.equal(createdPools[0].config.ssl, false);
    assert.equal(createdPools[0].config.options, undefined);
    assert.equal(createdPools[0].config.application_name, 'tb-bass-oracle-local');
    assert.equal(createdPools[0].config.max, 3);
    assert.equal(createdPools[0].config.connectionTimeoutMillis, 3000);
    assert.equal(createdPools[0].config.query_timeout, 6000);
    assert.equal(createdPools[0].config.statement_timeout, 5500);
    assert.equal(createdPools[0].config.lock_timeout, 3000);
    assert.equal(createdPools[0].config.idle_in_transaction_session_timeout, 10000);
    assert.equal(createdPools[0].config.idleTimeoutMillis, 10000);
    assert.equal(createdPools[0].config.keepAlive, true);
    assert.equal(createdPools[0].config.keepAliveInitialDelayMillis, 5000);
    assert.equal(createdPools[0].config.allowExitOnIdle, true);

    process.env.TB_ORACLE_PG_URL = 'postgresql://u2:p2@[::1]:5433/tb_two';
    process.env.TB_ORACLE_PG_POOL_MAX = '99';
    const c2 = db.getSqlClient();
    assert.notEqual(c2, c1);
    assert.equal(createdPools.length, 2);
    assert.equal(createdPools[0].ended, true);
    assert.equal(createdPools[1].config.host, '::1');
    assert.equal(createdPools[1].config.max, 4);

    process.env.TB_ORACLE_PG_URL = 'postgresql://u3:p3@127.0.0.1:5432/tb_three';
    process.env.TB_ORACLE_PG_POOL_MAX = '0';
    db.getSqlClient();
    assert.equal(createdPools[2].config.max, 1);

    // Remover env em processo warm não pode reaproveitar cache antigo
    delete process.env.TB_ORACLE_PG_URL;
    assert.throws(() => db.getSqlClient(), /Local PostgreSQL URL/);
    assert.equal(createdPools[2].ended, true);

    await db.closeSqlClient();
  } finally {
    pg.Pool = OriginalPool;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('ensureCartSchema usa WeakMap por sql e resetSchemaReadyCache limpa cache', async () => {
  const db = await import('../netlify/functions/lib/db.mjs');
  const makeFakeSql = () => {
    let calls = 0;
    const fn = async () => { calls += 1; return []; };
    fn.getCalls = () => calls;
    return fn;
  };
  const s1 = makeFakeSql();
  const s2 = makeFakeSql();

  await db.ensureCartSchema(s1);
  const firstCount = s1.getCalls();
  assert.ok(firstCount >= 2);
  await db.ensureCartSchema(s1);
  assert.equal(s1.getCalls(), firstCount);

  await db.ensureCartSchema(s2);
  assert.ok(s2.getCalls() >= 2);

  db.resetSchemaReadyCache(s1);
  await db.ensureCartSchema(s1);
  assert.equal(s1.getCalls(), firstCount * 2);
  await db.ensureCartSchema(s2);
  assert.equal(s2.getCalls(), firstCount);

  db.resetSchemaReadyCache();
  await db.ensureCartSchema(s2);
  assert.equal(s2.getCalls(), firstCount * 2);
});

test('releaseWebhookOrderClaim protege pedidos que já saíram de processing/null', async () => {
  const db = await import('../netlify/functions/lib/db.mjs');
  const captured = [];
  const fakeSql = async (strings, ...values) => {
    captured.push({ text: strings.join('?'), values });
    return [];
  };
  await db.releaseWebhookOrderClaim(fakeSql, 'ord-protect-1');
  assert.equal(captured.length, 1);
  assert.match(captured[0].text, /DELETE FROM cakto_webhook_orders/i);
  assert.match(captured[0].text, /enrollment_status IS NULL/i);
  assert.match(captured[0].text, /COALESCE\(enrollment_status->>'status',\s*''\)\s*=\s*'processing'/i);
  assert.deepEqual(captured[0].values, ['ord-protect-1']);
});
