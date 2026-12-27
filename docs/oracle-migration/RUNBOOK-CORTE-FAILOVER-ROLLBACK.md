# Runbook de Corte, Failover, Failback e Rollback — TB Bass IR (Oracle Principal / Neon Reserva)

> **Estado:** Preparação em laboratório (`Oracle-migracao-2026-12-27`). **Produção permanece no commit `421cffc` (economia Neon publicada).**
> **Nenhum segredo, IP privado, chave ou dado de cliente deve ser inserido neste arquivo.**

---

## 1. Premissas e Invariantes Inegociáveis

1. **Titular único (`epoch`):** jamais dois titulares ativos (`oracle-local` e `neon`) simultaneamente.
2. **Critério de failover para Neon:** somente quando `oracle-local` estiver comprovadamente inacessível (`>= 3` sondas independentes `unreachable`, espaçadas `>= 15s`, duração total `>= 60s`, dentro de `120s`, nenhuma sonda `reachable` mais recente) **E** houver entrega pendente (`pendingDeliveries === true`). Falha isolada da Cakto (`401`/`429`/`5xx`/timeout) **nunca** conta como indisponibilidade do Oracle.
3. **Sem replay cego:** timeout pós-envio ou erro ambíguo trava a operação como `uncertain` até reconciliação. Após failover/restore com `RPO > 0` ou `epoch > 1`, `forcePreflight` executa `GET` read-only (`checkEnrollment` + `checkInvitation`) antes de qualquer `POST importEmail`.
4. **Mercados separados:** credenciais, webhooks, filas (`brl_delivery_jobs` / `usd_delivery_jobs`), `cart_key` (`+` vs `usd:`) e buckets de rate limit (`checkout-brl` vs `checkout-usd`) permanecem isolados entre BRL/Silas e USD/Elbs.
5. **Neon adormecido na normalidade:** nenhum healthcheck de rotina consulta o Neon enquanto `owner.backend === 'oracle-local'`.
6. **Preservar serviços existentes da VPS:** WhatsApp, Telegram e REAPER ativos.

---

## 2. Dimensionamento e Preservação da VPS Oracle (1 GB RAM / 6 GB swap / 472 MB disponíveis / 33 GB livres)

> **Atenção:** com ~472 MB de RAM disponível e WhatsApp/Telegram/REAPER rodando, o orçamento adicional de memória para PostgreSQL 17 + `oracle-rpc-server` + proxy TLS **deve ficar abaixo de ~180–220 MB RSS** em pico para manter folga contra OOM killer e evitar thrashing de swap.

### 2.1 Configuração conservadora recomendada para PostgreSQL 17 (apenas loopback)
```ini
# /etc/postgresql/17/main/conf.d/99-tbbass-lowmem.conf
listen_addresses = '127.0.0.1'
port = 5432
max_connections = 15
shared_buffers = 64MB
work_mem = 2MB
maintenance_work_mem = 16MB
effective_cache_size = 128MB
wal_buffers = 4MB
temp_buffers = 4MB
wal_level = replica
archive_mode = on
# archive_command: cifrar e enviar cada segmento WAL para bucket/Object Storage externo com versionamento
# (sem acordar o Neon). Ex.: script wrapper usando age/gpg + upload com retenção.
archive_timeout = 300
checkpoint_completion_target = 0.9
statement_timeout = 5500
lock_timeout = 3000
idle_in_transaction_session_timeout = 10000
log_min_duration_statement = 2000
log_parameter_max_length = 0
```
- **Regra crítica de privacidade nos logs:** `log_parameter_max_length = 0` impede registro de emails/telefones em mensagens de erro do PostgreSQL.
- **Pool Node (`db.mjs`):** `TB_ORACLE_PG_POOL_MAX=3` (clamped em `1..4`). Com `max_connections = 15`, sobra folga para backup (`pg_dump`), administração local e manutenção.
- **Limites systemd sugeridos (para proteger WhatsApp/Telegram/REAPER):**
  - `postgresql@17-main`: `MemoryHigh=160M`, `MemoryMax=220M`, `OOMScoreAdjust=-200` (ajustar após medição real de RSS sob carga).
  - `tb-oracle-rpc`: `MemoryHigh=80M`, `MemoryMax=120M` (rodar com `NODE_OPTIONS=--max-old-space-size=96`).
- **Espaço em disco (33 GB livres):** monitorar crescimento de `pg_wal/` caso o `archive_command` falhe (alerta em `< 15 GB` livres e retenção automática apenas após confirmação de upload externo).

### 2.2 Rede, Firewall e TLS (Zero Exposição do PostgreSQL)
- **PostgreSQL (`5432`):** exclusivamente `127.0.0.1` (`listen_addresses = '127.0.0.1'`). `pg_hba.conf`: exigir `scram-sha-256` apenas para `127.0.0.1/32` e usuário dedicado da aplicação (`tbbass_app`, sem superuser).
- **Security List / NSG Oracle e `ufw`/`nftables`:**
  - **Bloquear** `5432/tcp` e a porta interna do `oracle-rpc-server` (ex.: `127.0.0.1:8787`) de qualquer acesso externo.
  - **Permitir** apenas `443/tcp` (e `80/tcp` apenas se necessário para ACME HTTP-01) no proxy reverso TLS (Caddy ou Nginx).
- **Proxy reverso TLS (exemplo Caddy):**
  - TLS 1.3 mínimo, `request_body { max_size 64KB }`, timeout de upstream `10s`.
  - Roteamento fechado: encaminhar **somente** `POST /rpc/v1` e `GET /healthz` para `127.0.0.1:8787`; responder `404` para todo o resto.
  - Desabilitar access logs com headers/bodies (preservar privacidade e disco).
  - Se viável, ativar mTLS adicional ou allowlist de origem + HMAC-SHA256 obrigatório do `oracle-rpc-server`.

---

## 3. Separação de Segredos e Pré-requisitos de Banco Externo

1. **Segredos exclusivos (não reutilizar entre funções/mercados/ambientes):**
   - `TB_ORACLE_PG_URL` (usuário local `tbbass_app`, senha forte, literal `127.0.0.1:5432`, sem query/hash).
   - `TB_RPC_KEY_ID` + segredo HMAC-SHA256 exclusivo entre Netlify Functions e `oracle-rpc-server` (com suporte a rotação em `keysById`).
   - `TB_JOURNAL_KEY_B64` (32 bytes base64) exclusivo do journal criptografado AES-256-GCM (armazenar cópia de recuperação offline fora da VPS).
   - `TB_BACKUP_KEY_B64` (32 bytes base64) exclusivo para envelopes de `pg_dump` cifrado (chave distinta da do journal).
   - Manter separados `CAKTO_WEBHOOK_SECRET` / `CAKTO_CLIENT_ID` / `CAKTO_CLIENT_SECRET` (BRL/Silas) de `CAKTO_USD_WEBHOOK_SECRET` / `CAKTO_USD_CLIENT_ID` / `CAKTO_USD_CLIENT_SECRET` (USD/Elbs) e exigir `CAKTO_USD_WEBHOOK_ID` em `TB_ROUTING_MODE=managed`.
2. **Idempotência de licenças no Supabase (pré-requisito P0-3 antes do corte):**
   ```sql
   -- Executar manualmente no Supabase somente após backup e janela aprovada:
   ALTER TABLE public.ir_licenses ADD COLUMN IF NOT EXISTS order_id TEXT;
   CREATE UNIQUE INDEX IF NOT EXISTS idx_ir_licenses_order_id_unique
     ON public.ir_licenses (order_id)
     WHERE order_id IS NOT NULL;
   ```
   - Enquanto a coluna não existir, `createDefaultBrlLegacyLicenseWriter` aceita fallback sem `order_id`, mas **não** garante unicidade física contra race/timeout em `ir_licenses`.
3. **Bootstrap do objeto de ownership (`tb-delivery-ownership-v1` / key `owner`):**
   ```json
   {
     "version": 1,
     "epoch": 1,
     "status": "active",
     "backend": "neon",
     "operations": {}
   }
   ```
   - Gravar via CAS (`onlyIfNew: true`) **antes** de habilitar `TB_ROUTING_MODE=managed`.

---

## 4. Journal Durável Criptografado, Backup e RPO

- **RPO alvo definido:** `<= 5 minutos` (`maxRpoMs = 300_000` em `evaluateJournalRpo`) combinando:
  1. **Journal append-only cifrado** (`encrypted-journal.mjs`) replicado fora da VPS (Object Storage / Blob store independente do Neon, com chave AES-256-GCM e cadeia SHA-256 `prevHash -> entryHash`).
  2. **WAL archiving (`archive_timeout = 300`)** cifrado para armazenamento externo fora da VPS.
  3. **`pg_dump -Fc` diário** (ou a cada 6h, conforme custo/disco) cifrado via `encryptBackupBytes` (AES-256-GCM + SHA-256 plaintext/ciphertext) e enviado para fora da VPS.
- **Verificação periódica obrigatória (semanal ou pré-corte):**
  - Restaurar o backup em ambiente temporário isolado (nunca na VPS ativa).
  - Rodar `tests/oracle-recovery-lab.mjs` (ou `computeSixTablesFingerprint` + `verifyNextvalNoCollision` de `backup-verifier.mjs`) garantindo:
    - Contagem `> 0` nas **6 tabelas** (`cart_checkouts`, `cakto_webhook_orders`, `cakto_buyer_directory`, `checkout_rate_limits`, `brl_delivery_jobs`, `usd_delivery_jobs`).
    - `dataDigest`, `schemaDigest` e `sequences` idênticos.
    - `INSERT` de teste em `cart_checkouts` sem colisão de `nextval` (`cart_checkouts_id_seq`).
- **Se `evaluateJournalRpo` indicar `rpoBreached === true`:** failover **força `forcePreflight = true`** em todos os jobs e alerta operação manual para auditar a janela entre o último registro sincronizado e a queda.

---

## 5. Checklist de Corte (Neon `421cffc` -> Oracle Principal)

1. Confirmar **nenhum** job em `processing` no Neon e **nenhuma** venda em pico.
2. Confirmar bundle seco `esbuild` com `pg` `8.23.1` em Netlify (se `esbuild` reclamar de `pg-native`/`pg-cloudflare`, adicionar `external_node_modules = ["pg"]` em `[functions]` no `netlify.toml` — e reconfirmar que `verify-buyer.mjs` não carrega `pg`).
3. Confirmar medição real de RAM/swap/disco na VPS Oracle com WhatsApp, Telegram, REAPER, PostgreSQL 17 e `tb-oracle-rpc` rodando por >= 24h em sombra (sem tráfego real).
4. Executar backup final `pg_dump -Fc` do Neon, cifrar, validar com `backup-verifier.mjs` e restaurar na Oracle local (`127.0.0.1:5432`).
5. Conferir `dataDigest`, `schemaDigest`, contagens e `cart_checkouts_id_seq` (`last_value >= MAX(id)`).
6. Executar transição controlada via CAS:
   - `beginOracleFailback` (`neon -> oracle-local`) com `>= 3` sondas `reachable` ao longo de `>= 60s`.
   - Drenar operações em voo no Neon (`Object.keys(state.operations).length === 0`).
   - Cercar escrita do Neon (credencial/routing bloqueado) -> `deltaSynced: true`, `sourceFenced: true`, `restored: true`, `reconciled: true`.
   - `completeOracleFailback` -> `epoch` incrementado, `backend: 'oracle-local'`, `status: 'active'`.
7. Trocar variáveis de ambiente da Netlify (`TB_ROUTING_MODE=managed`, `TB_SQL_BACKEND=oracle-local`, `TB_ORACLE_SERVICE_URL` / RPC HMAC) somente após `owner.backend === 'oracle-local'`.
8. Validar primeiro ciclo de cron (deve rodar sem consultar o Neon) e primeira venda real monitorada BRL/USD.

---

## 6. Procedimento de Failover (`oracle-local` -> `neon`)

1. **Nunca acionar** por erro Cakto (`401`/`429`/`5xx`/timeout) ou sem entrega pendente (`pendingDeliveries !== true`).
2. Confirmar com `evaluateFailoverEligibility` (`>= 3` sondas independentes `unreachable`, `>= 15s` entre elas, `>= 60s` de janela, `<= 120s` de idade, nenhuma sonda `reachable` posterior).
3. Executar `beginNeonFailover` via CAS (`status: 'switching'`, `target: 'neon'`) — todos os webhooks/checkouts/crons passam a responder `503` sem escrever em nenhum banco.
4. Se a Oracle recuperar **antes** de cercar a fonte: usar `abortNeonFailover` (`sourceNeverFenced: true`, `oracleRecovered: true`) — preserva `operations` intactas.
5. Caso contrário:
   - **Cercar Oracle (`sourceFenced: true`):** bloquear proxy TLS / parar `tb-oracle-rpc` / revogar segredo HMAC ativo antes de liberar o Neon.
   - Resolver/reconciliar qualquer operação `in_flight` ou `uncertain` (`Object.keys(state.operations).length === 0`).
   - Acordar o Neon, restaurar último backup cifrado + replay de WAL/journal externo verificado (`verifyAndDecryptJournal`) e confirmar `computeSixTablesFingerprint` + `verifyNextvalNoCollision`.
   - Marcar `forcePreflight = true` (já automático quando `epoch > 1`).
   - Executar `completeNeonFailover` via CAS -> `epoch + 1`, `status: 'active'`, `backend: 'neon'`.
6. Monitorar retomada dos jobs pendentes (com `GET` preflight antes de qualquer `POST importEmail`) e confirmar que concluídos retornam `duplicate`.

---

## 7. Procedimento de Failback (`neon` -> `oracle-local`)

1. Estabilizar VPS Oracle, PostgreSQL 17, `tb-oracle-rpc`, TLS e WAL archiving.
2. Coletar `>= 3` sondas `reachable` independentes ao longo de `>= 60s` (dentro de `120s`).
3. Executar `beginOracleFailback` via CAS (`status: 'switching'`, `target: 'oracle-local'`).
4. Drenar operações em voo no Neon (`operations === {}`).
5. Cercar escrita do Neon (`sourceFenced: true`).
6. Extrair **delta das 6 tabelas** do Neon (snapshot consistente `pg_dump -Fc`), restaurar na Oracle local, verificar `computeSixTablesFingerprint` (`dataDigest`, `schemaDigest`, `sequences`) e `verifyNextvalNoCollision`.
7. Executar `completeOracleFailback` via CAS (`deltaSynced: true`, `sourceFenced: true`, `restored: true`, `reconciled: true`).
8. Reabilitar `oracle-local`, validar que crons não consultam o Neon e reativar monitoramento/backup.

---

## 8. Procedimento de Rollback para `421cffc` (Economia Neon Publicada)

- **Antes de aceitar tráfego real na Oracle:** seguro reverter apenas variáveis/deploy para `421cffc` (zero divergência de dados).
- **Depois de aceitar tráfego real na Oracle (NUNCA fazer rollback direto de deploy!):**
  1. Pausar ingresso (`status: 'switching'` via CAS -> webhooks respondem `503` para a Cakto reenviar depois).
  2. Drenar operações em voo / reconciliar qualquer `uncertain` na Oracle.
  3. Gerar `pg_dump -Fc` cifrado das **6 tabelas** da Oracle, validar via `backup-verifier.mjs` e aplicar no Neon preservando `cart_checkouts_id_seq` (`>= MAX(id)`), `cakto_webhook_orders`, `cakto_buyer_directory`, `checkout_rate_limits`, `brl_delivery_jobs` (incluindo `ga4_skipped`, `legacy_license_skipped`, `side_effects_attempts`) e `usd_delivery_jobs`.
  4. Conferir fingerprint das 6 tabelas e confirmar que concluídos continuam `enrolled_v3`/`legacy_only`.
  5. Só então fazer rollback do deploy Netlify para `421cffc` (mantendo `delivery-wake-gate.mjs` e `delivery-next-due.mjs` — economia Neon intacta) e remover `TB_ROUTING_MODE=managed` / `TB_SQL_BACKEND=oracle-local`.
  6. Forçar primeiro tick de reconciliação (ou aguardar wake) para varrer eventuais pendências herdadas da Oracle.

---

## 9. Comandos de Implantação do Serviço RPC na VPS Oracle (para validação da Dot)

> **Não executar em produção sem concluir a janela de sombra (>= 24h) e backup validado.** Substituir placeholders `<...>` apenas no servidor real — nunca commitar segredos.

### 9.1 Instalar PostgreSQL low-mem, serviço systemd e Caddy TLS
```bash
# 1. Aplicar configuração low-mem do PostgreSQL 17 (apenas loopback 127.0.0.1:5432)
sudo cp deploy/oracle/99-tbbass-lowmem.conf /etc/postgresql/17/main/conf.d/99-tbbass-lowmem.conf
sudo systemctl reload postgresql@17-main
sudo ss -tlnp | grep 5432   # Expected: apenas 127.0.0.1:5432

# 2. Preparar diretório de estado protegido (journal + idempotência persistente)
sudo mkdir -p /var/lib/tb-oracle-rpc
sudo chown <usuario_servico>:<grupo_servico> /var/lib/tb-oracle-rpc
sudo chmod 700 /var/lib/tb-oracle-rpc

# 3. Criar /etc/tb-oracle-rpc.env (perm 600, root:<grupo_servico>) com:
#    TB_ORACLE_PG_URL=postgresql://tbbass_app:<SENHA>@127.0.0.1:5432/tbbass
#    TB_ORACLE_PG_POOL_MAX=3
#    TB_ORACLE_RPC_HOST=127.0.0.1
#    TB_ORACLE_RPC_PORT=8787
#    TB_ORACLE_RPC_KEYS_JSON={"netlify-v1":"<CHAVE_HMAC_HEX_64+>"}
#    TB_JOURNAL_KEY_B64=<CHAVE_AES256_32B_BASE64>
#    TB_JOURNAL_KEY_ID=k1
#    TB_STATE_DIR=/var/lib/tb-oracle-rpc
#    TB_ORACLE_EPOCH_SOURCE=file   # ou 'blobs' quando configurado acesso ao store de ownership
#    TB_OWNERSHIP_EPOCH_FILE=/var/lib/tb-oracle-rpc/owner.json
sudo chmod 600 /etc/tb-oracle-rpc.env

# 4. Instalar e iniciar daemon executável (limites NODE_OPTIONS=--max-old-space-size=64, MemoryHigh=96M / MemoryMax=140M, StateDirectory=tb-oracle-rpc)
sudo cp deploy/oracle/tb-oracle-rpc.service /etc/systemd/system/tb-oracle-rpc.service
sudo systemctl daemon-reload
sudo systemctl enable --now tb-oracle-rpc
sudo systemctl status tb-oracle-rpc --no-pager

# 5. Instalar Caddyfile (TLS 1.3 mínimo, max_size 64KB, apenas GET /healthz e POST /rpc/v1)
#    Editar <DOMINIO_RPC_ORACLE> em deploy/oracle/Caddyfile.example antes de copiar.
sudo cp deploy/oracle/Caddyfile.example /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy

# 6. Verificar loopback + memória (garantir folga para WhatsApp, Telegram e REAPER)
curl -sf http://127.0.0.1:8787/healthz
free -m
```

### 9.2 Variáveis na Netlify (somente no corte — **não** definir `TB_ORACLE_PG_URL` na Netlify)
- `TB_ROUTING_MODE=managed`
- `TB_SQL_BACKEND=oracle-local`
- `TB_ORACLE_SERVICE_URL=https://<DOMINIO_RPC_ORACLE>`
- `TB_ORACLE_RPC_KEY_ID=netlify-v1`
- `TB_ORACLE_RPC_SECRET=<MESMA_CHAVE_HMAC_DO_DAEMON>`
- Manter `CAKTO_USD_WEBHOOK_ID`, `SUPABASE_*`, `GA4_*` e segredos BRL/USD separados.
- Manter `NETLIFY_DB_URL` / `NETLIFY_DATABASE_URL` exclusivamente para failover `managed` + `owner.backend === 'neon'` (jamais consultadas enquanto `owner.backend === 'oracle-local'`).

### 9.3 Backup automático cifrado, WAL archiving e Failover CLI (sem segredos)
```bash
# 1. Instalar arquivos env separados (menor privilégio — nunca compartilhar TB_BACKUP_KEY_B64 com TB_JOURNAL_KEY_B64):
#    - /etc/tb-oracle-rpc.env    (0600 root:tbbass)   <- deploy/oracle/env-templates/oracle-daemon.env.example
#    - /etc/tb-oracle-backup.env (0600 root:tbbass)   <- deploy/oracle/env-templates/backup-cron.env.example
#    - /etc/tb-wal-archive.env   (0600 root:postgres) <- deploy/oracle/env-templates/wal-archive.env.example (SEM TB_ORACLE_PG_URL)

# 2. Instalar wrapper de WAL (manter archive_mode = off até testar archive+restore real!)
sudo install -m 0755 deploy/oracle/tb-pg-archive-wal.sh /usr/local/bin/tb-pg-archive-wal

# 3. Instalar serviço e timer de backup automático (skipa dump quando tb-journal-v1/head.json não muda; ~5.760 GETs/mês)
sudo cp deploy/oracle/tb-oracle-backup.service deploy/oracle/tb-oracle-backup.timer /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/tb-oracle-backup.service /etc/systemd/system/tb-oracle-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now tb-oracle-backup.timer

# 4. Validação isolada sem imprimir segredos (substituir URL real apenas no servidor)
./deploy/oracle/validate-cutover-isolated.sh --rpc-url https://rpc.tbbassir.com.br

# 5. Inspecionar ownership CAS (exit 1 se inválido; --dry-run não altera o store)
node tools/failover-ctl.mjs --action status --dry-run
```
- **Nota Free Tier OCI:** `99-tbbass-lowmem.conf` define `archive_timeout = 900` (15 min → máx. ~2.880 segmentos/mês com escrita contínua) e chunks WAL de `1 MiB` raw (~1,33 MiB JSON < `2 MiB`), mantendo `WAL + backup (~5.760 GETs/mês) + journal` folgados dentro de `20 GB / 50k reqs/mês`.
- **Variáveis Netlify no corte:** seguir `deploy/oracle/env-templates/netlify-cutover.env.example` (incluindo `TB_OWNER_SELECT=cas` e `TB_OCI_RECOVERY_URL`; **nunca** definir `TB_ORACLE_PG_URL` na Netlify).

---

## 10. Itens que Dependem de Infraestrutura Real (Fora do Laboratório Offline)

- Instalação/configuração real de PostgreSQL 17, Caddy/Nginx TLS, `ufw`/Security List e limites systemd na VPS Oracle.
- Execução real de `pg_dump -Fc` + `pg_restore` em PostgreSQL 17 (já validada pela Dot em 27/12 com `15528B` cifrado AES-GCM, `audit-evidence/{dump-check,recover,resources}.log`).
- Provisionamento de bucket/Object Storage externo para `archive_command` e `createBlobJournalStore` + teste real de `evaluateJournalRpo`.
- Migração `ALTER TABLE public.ir_licenses ADD COLUMN IF NOT EXISTS order_id TEXT` + índice único no Supabase.
- Teste real de bundle Netlify (`netlify build --offline` / `zip-it-and-ship-it`) com `external_node_modules = ["pg"]` em `netlify.toml`.
- Teste de carga/RSS na VPS com WhatsApp, Telegram e REAPER simultâneos e alerta externo distinguindo `failureKind: 'cakto_error'` de `failureKind: 'backend_db_unavailable'`.
- Validação controlada pós-corte (nunca antes de concluir todos os itens acima).
