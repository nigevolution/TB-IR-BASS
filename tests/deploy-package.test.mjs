import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEPLOY_DIR = path.join(REPO_ROOT, 'deploy', 'oracle');
const ENV_DIR = path.join(DEPLOY_DIR, 'env-templates');

const REQUIRED_FILES = {
  oracleDaemonEnv: path.join(ENV_DIR, 'oracle-daemon.env.example'),
  netlifyCutoverEnv: path.join(ENV_DIR, 'netlify-cutover.env.example'),
  backupCronEnv: path.join(ENV_DIR, 'backup-cron.env.example'),
  walArchiveEnv: path.join(ENV_DIR, 'wal-archive.env.example'),
  backupService: path.join(DEPLOY_DIR, 'tb-oracle-backup.service'),
  backupTimer: path.join(DEPLOY_DIR, 'tb-oracle-backup.timer'),
  lowmemConf: path.join(DEPLOY_DIR, '99-tbbass-lowmem.conf'),
  walArchiveScript: path.join(DEPLOY_DIR, 'tb-pg-archive-wal.sh'),
  validateScript: path.join(DEPLOY_DIR, 'validate-cutover-isolated.sh')
};

function parseActiveAssignments(content) {
  const map = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    assert.ok(eq > 0, `Linha ativa inválida sem "=": ${line}`);
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    map.set(key, value);
  }
  return map;
}

function findPublicIpv4Addresses(text) {
  const matches = text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || [];
  return matches.filter((ip) => {
    if (ip === '127.0.0.1' || ip === '0.0.0.0') return false;
    const parts = ip.split('.').map(Number);
    return parts.every((n) => n >= 0 && n <= 255);
  });
}

test('todos os arquivos do pacote de deploy existem', () => {
  for (const [name, filePath] of Object.entries(REQUIRED_FILES)) {
    assert.ok(fs.existsSync(filePath), `Arquivo ausente (${name}): ${filePath}`);
    const stat = fs.statSync(filePath);
    assert.ok(stat.isFile() && stat.size > 0, `Arquivo vazio ou inválido (${name}): ${filePath}`);
  }
});

test('nenhum arquivo contém segredos reais, URLs PAR reais ou IPs públicos', () => {
  const forbiddenPatterns = [
    { label: 'URL Oracle PAR real', re: /objectstorage\.[^\s"']*\/p\//i },
    { label: 'OCID real', re: /\bocid1\.[a-z0-9._-]+/i },
    { label: 'Chave privada PEM', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { label: 'JWT real', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
    { label: 'Hex 64 real', re: /\b[a-f0-9]{64}\b/i },
    { label: 'Token AWS', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { label: 'Token GitHub', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
    { label: 'Chave Supabase secret', re: /\bsb_secret_[A-Za-z0-9_-]{10,}\b/ },
    { label: 'Header Bearer real', re: /Bearer\s+[A-Za-z0-9._-]{20,}/i }
  ];

  for (const [name, filePath] of Object.entries(REQUIRED_FILES)) {
    const content = fs.readFileSync(filePath, 'utf8');
    const publicIps = findPublicIpv4Addresses(content);
    assert.deepEqual(publicIps, [], `IP público encontrado em ${name}: ${publicIps.join(', ')}`);
    for (const pattern of forbiddenPatterns) {
      assert.equal(pattern.re.test(content), false, `${pattern.label} encontrado em ${name}`);
    }
  }
});

test('oracle-daemon.env.example respeita o princípio do menor privilégio e valores exigidos', () => {
  const content = fs.readFileSync(REQUIRED_FILES.oracleDaemonEnv, 'utf8');
  const vars = parseActiveAssignments(content);

  assert.equal(vars.get('TB_ORACLE_PG_URL'), 'postgresql://tbbass_app:<DB_PASSWORD>@127.0.0.1:5432/tbbass');
  assert.equal(vars.get('TB_ORACLE_PG_POOL_MAX'), '3');
  assert.equal(vars.get('TB_ORACLE_RPC_HOST'), '127.0.0.1');
  assert.equal(vars.get('TB_ORACLE_RPC_PORT'), '8787');
  assert.equal(vars.get('TB_ORACLE_RPC_KEYS_JSON'), '{"netlify-v1":"<HMAC_HEX_64>"}');
  assert.equal(vars.get('TB_JOURNAL_KEY_B64'), '<AES256_JOURNAL_KEY_32B_BASE64>');
  assert.equal(vars.get('TB_JOURNAL_KEY_ID'), 'k1');
  assert.equal(vars.get('TB_STATE_DIR'), '/var/lib/tb-oracle-rpc');
  assert.equal(vars.get('TB_ORACLE_EPOCH_SOURCE'), 'oci');
  assert.equal(vars.get('TB_ORACLE_JOURNAL_SOURCE'), 'oci');
  assert.equal(vars.get('TB_OCI_RECOVERY_URL'), '<SECRET_OCI_PAR_PREFIX_RUNTIME_URL>');

  assert.equal(/CAKTO_/i.test(content), false, 'oracle-daemon.env.example não deve conter CAKTO_*');
  assert.equal(/SUPABASE_/i.test(content), false, 'oracle-daemon.env.example não deve conter SUPABASE_*');
  assert.equal(/NETLIFY_DB_URL/i.test(content), false, 'oracle-daemon.env.example não deve conter NETLIFY_DB_URL');
  assert.equal(/NETLIFY_DATABASE_URL/i.test(content), false, 'oracle-daemon.env.example não deve conter NETLIFY_DATABASE_URL');
});

test('netlify-cutover.env.example separa BRL/USD/Supabase/GA4/Neon e não define TB_ORACLE_PG_URL', () => {
  const content = fs.readFileSync(REQUIRED_FILES.netlifyCutoverEnv, 'utf8');
  const vars = parseActiveAssignments(content);

  assert.equal(vars.get('TB_ROUTING_MODE'), 'managed');
  assert.equal(vars.get('TB_OWNER_SELECT'), 'cas');
  assert.equal(vars.get('TB_SQL_BACKEND'), 'oracle-local');
  assert.equal(vars.get('TB_ORACLE_SERVICE_URL'), 'https://rpc.example.invalid');
  assert.equal(vars.get('TB_ORACLE_RPC_KEY_ID'), 'netlify-v1');
  assert.equal(vars.get('TB_ORACLE_RPC_SECRET'), '<HMAC_HEX_64>');
  assert.equal(vars.get('TB_OCI_RECOVERY_URL'), '<SECRET_OCI_PAR_PREFIX_RUNTIME_URL>');

  assert.equal(vars.has('TB_ORACLE_PG_URL'), false, 'TB_ORACLE_PG_URL não pode ser definida na Netlify');
  assert.match(content, /NÃO definir `TB_ORACLE_PG_URL` na Netlify/i);

  for (const key of [
    'CAKTO_WEBHOOK_SECRET',
    'CAKTO_CLIENT_ID',
    'CAKTO_CLIENT_SECRET',
    'CAKTO_WEBHOOK_ID',
    'CAKTO_USD_WEBHOOK_SECRET',
    'CAKTO_USD_CLIENT_ID',
    'CAKTO_USD_CLIENT_SECRET',
    'CAKTO_USD_WEBHOOK_ID',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'GA4_MEASUREMENT_ID',
    'GA4_API_SECRET',
    'NETLIFY_DB_URL',
    'NETLIFY_DATABASE_URL'
  ]) {
    assert.ok(content.includes(key), `netlify-cutover.env.example deve documentar ${key}`);
  }
  assert.match(content, /BRL\s*\/\s*Silas/i);
  assert.match(content, /USD\s*\/\s*Elbs/i);
  assert.match(content, /Neon/i);
});

test('backup-cron.env.example separa TB_BACKUP_KEY_B64 de TB_JOURNAL_KEY_B64 e define limites Free Tier', () => {
  const backupContent = fs.readFileSync(REQUIRED_FILES.backupCronEnv, 'utf8');
  const daemonContent = fs.readFileSync(REQUIRED_FILES.oracleDaemonEnv, 'utf8');
  const backupVars = parseActiveAssignments(backupContent);
  const daemonVars = parseActiveAssignments(daemonContent);

  assert.equal(
    backupVars.get('TB_ORACLE_PG_URL'),
    'postgresql://tbbass_backup:<BACKUP_DB_PASSWORD>@127.0.0.1:5432/tbbass'
  );
  assert.equal(backupVars.get('TB_OCI_RECOVERY_URL'), '<SECRET_OCI_PAR_PREFIX_RUNTIME_URL>');
  assert.equal(backupVars.get('TB_BACKUP_KEY_B64'), '<AES256_BACKUP_KEY_32B_BASE64>');
  assert.equal(backupVars.get('TB_BACKUP_KEY_ID'), 'b1');
  assert.equal(backupVars.get('TB_BACKUP_MAX_STORAGE_BYTES'), '16106127360');
  assert.equal(backupVars.get('TB_BACKUP_MAX_MONTHLY_REQUESTS'), '40000');

  assert.equal(backupVars.has('TB_JOURNAL_KEY_B64'), false, 'backup-cron não deve definir TB_JOURNAL_KEY_B64');
  assert.notEqual(
    backupVars.get('TB_BACKUP_KEY_B64'),
    daemonVars.get('TB_JOURNAL_KEY_B64'),
    'TB_BACKUP_KEY_B64 deve ser separada de TB_JOURNAL_KEY_B64'
  );
  assert.match(backupContent, /TB_BACKUP_KEY_B64.*separad.*TB_JOURNAL_KEY_B64/i);
  assert.match(backupContent, /systemd.*tbbass/i);
  assert.match(backupContent, /\/etc\/tb-wal-archive\.env.*postgres/i);
});

test('wal-archive.env.example isola credenciais WAL para postgres e omite PG_URL e JOURNAL_KEY', () => {
  const walEnvContent = fs.readFileSync(REQUIRED_FILES.walArchiveEnv, 'utf8');
  const walVars = parseActiveAssignments(walEnvContent);

  assert.match(walEnvContent, /^# Install at \/etc\/tb-wal-archive\.env, mode 0600, owner root:postgres$/m);
  assert.deepEqual(
    [...walVars.keys()].sort(),
    [
      'TB_BACKUP_MAX_MONTHLY_REQUESTS',
      'TB_BACKUP_MAX_STORAGE_BYTES',
      'TB_OCI_RECOVERY_URL',
      'TB_WAL_KEY_B64',
      'TB_WAL_KEY_ID',
      'TB_WAL_QUOTA_STATE_FILE'
    ]
  );
  assert.equal(walVars.get('TB_WAL_KEY_ID'), 'w1');
  assert.equal(walVars.get('TB_BACKUP_MAX_STORAGE_BYTES'), '16106127360');
  assert.equal(walVars.get('TB_BACKUP_MAX_MONTHLY_REQUESTS'), '40000');
  assert.equal(walVars.get('TB_WAL_QUOTA_STATE_FILE'), '/var/lib/postgresql/tb-wal-quota.json');
  assert.equal(walEnvContent.includes('TB_ORACLE_PG_URL'), false);
  assert.equal(walEnvContent.includes('TB_JOURNAL_KEY_B64'), false);
});

test('systemd service e timer aplicam hardening e limites estritos de RAM/IO', () => {
  const service = fs.readFileSync(REQUIRED_FILES.backupService, 'utf8');
  const timer = fs.readFileSync(REQUIRED_FILES.backupTimer, 'utf8');

  for (const line of [
    'Type=oneshot',
    'User=tbbass',
    'EnvironmentFile=/etc/tb-oracle-backup.env',
    'ExecStart=/usr/bin/node /opt/tb-bass/tools/oci-automatic-backup.mjs',
    'NODE_OPTIONS=--max-old-space-size=64',
    'MemoryHigh=80M',
    'MemoryMax=128M',
    'Nice=15',
    'IOSchedulingClass=idle',
    'NoNewPrivileges=true',
    'ProtectSystem=strict',
    'PrivateTmp=true',
    'UMask=0077'
  ]) {
    assert.ok(service.includes(line), `Diretiva ausente no service: ${line}`);
  }

  for (const line of [
    'OnBootSec=3min',
    'OnUnitActiveSec=15min',
    'RandomizedDelaySec=60',
    'Persistent=true'
  ]) {
    assert.ok(timer.includes(line), `Diretiva ausente no timer: ${line}`);
  }
  assert.match(timer, /~5\.760 GETs\/m[eê]s/i);
  assert.match(timer, /2 GETs.*96\/dia.*30 dias/i);

  const lowmem = fs.readFileSync(REQUIRED_FILES.lowmemConf, 'utf8');
  assert.match(lowmem, /^archive_mode\s*=\s*off$/m);
  assert.match(lowmem, /^archive_timeout\s*=\s*900$/m);
  assert.match(lowmem, /2\.880/);
  assert.match(lowmem, /50(?:\.000|k)/i);
  assert.match(lowmem, /\/etc\/tb-wal-archive\.env/);
});

test('scripts shell têm bit executável, passam em bash -n e não ativam set -x', () => {
  for (const [name, scriptPath] of [
    ['walArchiveScript', REQUIRED_FILES.walArchiveScript],
    ['validateScript', REQUIRED_FILES.validateScript]
  ]) {
    const mode = fs.statSync(scriptPath).mode;
    assert.ok((mode & 0o111) !== 0, `${name} precisa ser executável (+x)`);

    const content = fs.readFileSync(scriptPath, 'utf8');
    assert.ok(content.startsWith('#!/usr/bin/env bash\n'), `${name} precisa de shebang bash`);
    assert.match(content, /^set -euo pipefail$/m, `${name} precisa de set -euo pipefail`);
    assert.equal(/^\s*set\s+-[a-z]*x/m.test(content), false, `${name} não pode ativar set -x`);

    const syntax = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, `bash -n falhou em ${name}: ${syntax.stderr}`);
  }

  const walContent = fs.readFileSync(REQUIRED_FILES.walArchiveScript, 'utf8');
  assert.ok(walContent.includes('/etc/tb-wal-archive.env'));
  assert.equal(walContent.includes('/etc/tb-oracle-backup.env'), false);
  assert.ok(walContent.includes('exec /usr/bin/node /opt/tb-bass/tools/oci-wal-archive.mjs --mode archive --wal "$WAL_NAME" --file "$WAL_PATH"'));
});

test('load_env_file de tb-pg-archive-wal.sh aplica allowlist estrita e bloqueia variaveis perigosas', () => {
  const walContent = fs.readFileSync(REQUIRED_FILES.walArchiveScript, 'utf8');
  const fnMatch = walContent.match(/^load_env_file\(\)\s*\{[\s\S]*?^\}/m);
  assert.ok(fnMatch, 'Função load_env_file ausente');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-wal-env-test-'));
  try {
    const allowedEnv = path.join(tmpDir, 'allowed.env');
    fs.writeFileSync(
      allowedEnv,
      [
        'TB_OCI_RECOVERY_URL=https://par.example.invalid/o/',
        'TB_WAL_KEY_B64=SYNTHETIC_KEY',
        'TB_WAL_KEY_ID=w1',
        'TB_BACKUP_KEY_B64=SYNTHETIC_BACKUP',
        'TB_BACKUP_KEY_ID=b1',
        'TB_BACKUP_MAX_STORAGE_BYTES=16106127360',
        'TB_BACKUP_MAX_MONTHLY_REQUESTS=40000',
        'TB_WAL_QUOTA_STATE_FILE=/var/lib/postgresql/tb-wal-quota.json'
      ].join('\n'),
      { mode: 0o600 }
    );
    const okRes = spawnSync(
      'bash',
      ['-c', `set -euo pipefail\n${fnMatch[0]}\nload_env_file "$1"\nprintf '%s|%s|%s\\n' "$TB_WAL_KEY_ID" "$TB_BACKUP_KEY_ID" "$TB_WAL_QUOTA_STATE_FILE"`, '_', allowedEnv],
      { encoding: 'utf8' }
    );
    assert.equal(okRes.status, 0, okRes.stderr);
    assert.equal(okRes.stdout.trim(), 'w1|b1|/var/lib/postgresql/tb-wal-quota.json');

    for (const forbidden of [
      'LD_PRELOAD=/tmp/evil.so',
      'NODE_OPTIONS=--require=/tmp/evil.js',
      'PATH=/tmp/evil-bin',
      'TB_ORACLE_PG_URL=postgresql://u:p@127.0.0.1:5432/db',
      'TB_JOURNAL_KEY_B64=should-not-load'
    ]) {
      const badEnv = path.join(tmpDir, 'bad.env');
      fs.writeFileSync(badEnv, `${forbidden}\n`, { mode: 0o600 });
      const badRes = spawnSync(
        'bash',
        ['-c', `set -euo pipefail\n${fnMatch[0]}\nunset LD_PRELOAD NODE_OPTIONS\nload_env_file "$1"`, '_', badEnv],
        { encoding: 'utf8' }
      );
      assert.notEqual(badRes.status, 0, `Deveria bloquear ${forbidden.split('=')[0]}`);
      assert.equal(badRes.stdout.includes('evil'), false);
      assert.equal(badRes.stderr.includes('evil'), false);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tb-pg-archive-wal.sh falha sem expor segredos quando argumentos ou walName são inválidos', () => {
  const res = spawnSync(REQUIRED_FILES.walArchiveScript, [], { encoding: 'utf8' });
  assert.equal(res.error, undefined);
  assert.equal(res.status, 2);
  const combined = `${res.stdout}\n${res.stderr}`;
  assert.equal(/TB_OCI_RECOVERY_URL=|TB_BACKUP_KEY_B64=|TB_ORACLE_PG_URL=/.test(combined), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-wal-test-'));
  try {
    const fakeWal = path.join(tmpDir, '000000010000000000000001');
    fs.writeFileSync(fakeWal, 'x');
    const traversalRes = spawnSync(
      REQUIRED_FILES.walArchiveScript,
      [fakeWal, '../evil'],
      { encoding: 'utf8' }
    );
    assert.equal(traversalRes.error, undefined);
    assert.equal(traversalRes.status, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function runAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('validate-cutover-isolated.sh valida endpoint loopback sem vazar segredos do env-file', async () => {
  const secretToken = 'SYNTHETIC_SECRET_VALUE_SHOULD_NEVER_PRINT_999';
  const parSentinel = 'https://par.example.invalid/p/SYNTHETIC_PAR_TOKEN_999/n/ns/b/bkt/o/';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-deploy-pkg-test-'));
  const envFile = path.join(tmpDir, 'synthetic.env');
  fs.writeFileSync(
    envFile,
    `TB_OCI_RECOVERY_URL=${parSentinel}\nTB_ORACLE_RPC_SECRET=${secretToken}\n`,
    { mode: 0o600 }
  );

  let mode = 'ok';
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      const isOkStatus = mode === 'ok' || mode === 'ok-false';
      res.writeHead(isOkStatus ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: mode === 'ok', backend: 'oracle-local' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/rpc/v1') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const rpcUrl = `http://127.0.0.1:${addr.port}`;

    const okRun = await runAsync(
      REQUIRED_FILES.validateScript,
      ['--rpc-url', rpcUrl, '--env-file', envFile],
      { cwd: REPO_ROOT }
    );
    const okOutput = `${okRun.stdout}\n${okRun.stderr}`;
    assert.equal(okRun.status, 0, `Saída inesperada:\n${okOutput}`);
    assert.equal(okOutput.includes(secretToken), false, 'Segredo vazou na saída');
    assert.equal(okOutput.includes(parSentinel), false, 'URL PAR vazou na saída');
    assert.match(okRun.stdout, /^PASS\s+healthz/m);
    assert.match(okRun.stdout, /^PASS\s+rpc-unauth/m);
    assert.match(okRun.stdout, /^PASS\s+root-404/m);
    assert.match(okRun.stdout, /^PASS\s+bash-check:tb-pg-archive-wal\.sh/m);
    assert.match(okRun.stdout, /^PASS\s+bash-check:validate-cutover-isolated\.sh/m);
    assert.match(okRun.stdout, /^(PASS|FAIL|SKIP)\s+node-check:oracle-rpc-daemon\.mjs/m);

    for (const line of okRun.stdout.trim().split(/\r?\n/)) {
      assert.match(line, /^(PASS|FAIL|SKIP)\s+/, `Linha fora do formato PASS/FAIL/SKIP: ${line}`);
    }

    // cwd diferente com tools/ quebrado não deve enganar SCRIPT_DIR
    const decoyDir = path.join(tmpDir, 'decoy');
    fs.mkdirSync(path.join(decoyDir, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(decoyDir, 'tools', 'oracle-rpc-daemon.mjs'), 'const invalid = ;\n');
    const decoyRun = await runAsync(
      REQUIRED_FILES.validateScript,
      ['--rpc-url', rpcUrl],
      { cwd: decoyDir }
    );
    assert.equal(decoyRun.status, 0, `SCRIPT_DIR não foi usado:\n${decoyRun.stdout}\n${decoyRun.stderr}`);
    assert.match(decoyRun.stdout, /^PASS\s+node-check:oracle-rpc-daemon\.mjs/m);

    // HTTP 200 com ok:false deve falhar /healthz
    mode = 'ok-false';
    const okFalseRun = await runAsync(
      REQUIRED_FILES.validateScript,
      ['--rpc-url', rpcUrl],
      { cwd: REPO_ROOT }
    );
    assert.notEqual(okFalseRun.status, 0, 'Deve falhar quando /healthz retorna 200 com ok:false');
    assert.match(okFalseRun.stdout, /^FAIL\s+healthz/m);

    mode = 'fail';
    const failRun = await runAsync(
      REQUIRED_FILES.validateScript,
      ['--rpc-url', rpcUrl],
      { cwd: REPO_ROOT }
    );
    assert.notEqual(failRun.status, 0, 'Deve retornar código != 0 quando /healthz falha');
    assert.match(failRun.stdout, /^FAIL\s+healthz/m);
    assert.equal(failRun.stdout.includes('status=000000'), false);

    // Shims de free, df e ss para testar limites (<150MB RAM, <5GB disco e 0.0.0.0%iface:porta)
    mode = 'ok';
    const binLow = path.join(tmpDir, 'bin-low');
    fs.mkdirSync(binLow, { recursive: true });
    fs.writeFileSync(
      path.join(binLow, 'free'),
      '#!/usr/bin/env bash\necho "Mem: 1024 900 10 0 114 120"\n',
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(binLow, 'df'),
      '#!/usr/bin/env bash\nif [[ "${1:-}" == "-Pk" ]]; then\n  echo "Filesystem 1024-blocks Used Available Capacity Mounted on"\n  echo "/dev/sda1 20971520 16777216 4194304 80% /"\nelse\n  echo "Filesystem Size Used Avail Use% Mounted on"\n  echo "/dev/sda1 20G 16G 4.0G 80% /"\nfi\n',
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(binLow, 'ss'),
      '#!/usr/bin/env bash\necho "LISTEN 0 128 0.0.0.0%eth0:5432 0.0.0.0:*"\n',
      { mode: 0o755 }
    );
    const lowRun = await runAsync(
      REQUIRED_FILES.validateScript,
      ['--rpc-url', rpcUrl],
      { cwd: REPO_ROOT, env: { ...process.env, PATH: `${binLow}:${process.env.PATH}` } }
    );
    assert.notEqual(lowRun.status, 0);
    assert.match(lowRun.stdout, /^FAIL\s+ram-free/m);
    assert.match(lowRun.stdout, /^FAIL\s+disk-root/m);
    assert.match(lowRun.stdout, /^FAIL\s+network-bind/m);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('oracle-rpc-daemon.mjs passa em node --check se presente', () => {
  const daemonPath = path.join(REPO_ROOT, 'tools', 'oracle-rpc-daemon.mjs');
  if (fs.existsSync(daemonPath)) {
    execFileSync(process.execPath, ['--check', daemonPath]);
  }
});
