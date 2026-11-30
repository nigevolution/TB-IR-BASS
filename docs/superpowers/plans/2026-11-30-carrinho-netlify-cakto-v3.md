# Carrinho Progressivo, Netlify Checkout Dinâmico e Cakto Members V3 — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Native) ou superpowers:subagent-driven-development para implementar este plano tarefa a tarefa em TDD estrito (Red-Green-Refactor). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar carrinho de compras multi-IR em `tbbassir.com.br` com desconto progressivo (`20%` em 2 IRs, `30%` em 3+ IRs, reconhecimento automático dos 4 combos Black Friday), checkout dinâmico server-side via Netlify Function vinculado ao webhook `88233`, validação criptográfica + idempotência no webhook e matrícula automática nas áreas da **Cakto Members V3**.

**Architecture:** Núcleo puro isomórfico em `public/js/cart-core.js` compartilhando regras de preço/combos com `netlify/functions/lib/cart-catalog.mjs` (sem confiança em preço vindo do navegador). O front-end (`public/index.html` espelhado em `index.html`, `public/js/store.js`) usa `<dialog closedby="any">` nativo sem `innerHTML` inseguro, botão `.add-to-cart-btn` separado de `.buy-btn` e redirecionamento na mesma aba para compatibilidade Safari. O back-end usa Neon Postgres (`NETLIFY_DATABASE_URL` com `@neondatabase/serverless`) para cache único `(cart_key, price_cents)` e idempotência atômica `order_id`, além de atualizar `PUT /public_api/webhook/88233/` a cada produto dinâmico criado e matricular o comprador via `POST /public_api/members/areas/{member_area_id}/enrollments/import/`.

**Tech Stack:** HTML5 (`<dialog>`), CSS nativo, Vanilla JS (ESM/UMD leve no navegador), Node 22 ESM/CJS (`node --test`), Netlify Functions, `@neondatabase/serverless`, `@supabase/supabase-js` (legado `ir_licenses`), Cakto Public API.

**Spec:** [docs/superpowers/specs/2026-11-30-carrinho-netlify-cakto-v3-design.md](../specs/2026-11-30-carrinho-netlify-cakto-v3-design.md)

## Restrições Globais e Testes Existentes
- **TrackPilot isolado:** `isTrackPilotCampaignPage()` nunca renderiza botão/ícone de carrinho nem aceita itens de TrackPilot no carrinho.
- **Preservar acoplamentos testados:**
  - `public/index.html` === `index.html` byte-a-byte (`tests/site-audit-fixes-and-ui.test.mjs`).
  - `const produtos = [...];\n\nconst grid = document.getElementById("produtos");` intacto (`tests/catalog-parity.test.mjs`).
  - Delimitadores `function getStoredTrackingParam(` -> `function sendTrackPilotClickRecord(` (`tests/full-ads-ga4-tracking.test.mjs`).
  - `startCountdown()` intacto (`tests/conversion-preview.test.mjs`).
  - Contratos regex de `netlify/functions/cakto-webhook.js` (`sendGa4Purchase(order)`, `CACKTO_CLIENT_ID`, `CACKTO_CLIENT_SECRET`, `/public_api/token/`) exigidos por `tests/cakto-ga4.test.mjs`.
  - Allowlist em `tests/security-headers-and-functions.test.mjs` deve incluir `create-cart-checkout.mjs` (sem hardcode de tokens).
- **Segurança DOM/Servidor:** Nunca usar `innerHTML` com dados dinâmicos; validar `X-Cakto-Timestamp` + `X-Cakto-Signature` com `crypto.timingSafeEqual`; nunca expor `NETLIFY_DATABASE_URL`, secrets Cakto ou PII em respostas/GA4.

---

### Task 1: Núcleo Puro e Persistência do Carrinho (`public/js/cart-core.js`)

**Files:**
- Create: `public/js/cart-core.js`
- Create: `tests/cart-core.test.mjs`

**Interfaces:**
- Exports (`public/js/cart-core.js`, compatível com ESM no Node e IIFE/global `window.TBBassCartCore` no browser):
  - `IR_CATALOG_ITEMS` (20 IRs com `irId`, `nome`, `preco`, `link`)
  - `BLACK_FRIDAY_COMBO_MATCHES` (4 combos com `id`, `nome`, `itemIds`, `precoDe`, `precoPor`, `link`)
  - `calculateCartPricing(irIds)` -> `{ items, itemIds, cartKey, count, originalTotal, discountPercent, discountAmount, finalTotal, matchedCombo, mode, upsellHint }`
  - `addItemToCart(currentIds, irId)` / `removeItemFromCart(currentIds, irId)` / `sanitizeCartIds(rawIds)`
  - `readCartFromStorage(storage, key)` / `writeCartToStorage(storage, ids, key)`

- [ ] **Step 1: Escrever teste TDD que falha para regras do carrinho (`tests/cart-core.test.mjs`)**

Cobrir:
- Deduplicação e rejeição de `irId` inválido/TrackPilot/combo.
- 1 IR retorna modo `'single'` com desconto `0%` e link direto individual + dica para 20% OFF com +1 IR.
- Match exato de `['fender-ultra-2', 'sadowsky-metroline']` retorna modo `'combo'` (`Combo BF 1`, `R$ 58,80`, link `j4u72kk_1306867`, `40% OFF`).
- Match exato dos outros 3 combos Black Friday (`ucc5muj_1306915`, `6ijutsd_1306916`, `gmvb7rj_1306917`).
- 2 IRs inéditos (`['fodera', 'sadowsky-m5']`, `89 + 69 = 158`) retorna modo `'dynamic'`, `discountPercent: 20`, `finalTotal: 126.4` + dica para 30% OFF com +1 IR.
- 3+ IRs inéditos (`['fodera', 'fender-1978', 'lakland-ss44-75']`, `89 + 79 + 69 = 237`) retorna modo `'dynamic'`, `discountPercent: 30`, `finalTotal: 165.9`.
- Persistência segura tolerando JSON corrompido em `localStorage`.

- [ ] **Step 2: Rodar o teste e confirmar falha inicial (RED)**

Run: `node --test tests/cart-core.test.mjs`  
Expected: FAIL (`Cannot find module .../public/js/cart-core.js`).

- [ ] **Step 3: Implementar `public/js/cart-core.js` com funções puras e < 50 linhas por função**

Implementar suporte duplo UMD-lite/ESM (`typeof module` / export ESM ou `<script>` carregando `window.TBBassCartCore`, evitando `import` quebrando `<script defer>` clássico se `store.js` não for `type="module"` — validar como `store.js` é carregado no HTML!).

- [ ] **Step 4: Rodar os testes e verificar sucesso (GREEN)**

Run: `node --test tests/cart-core.test.mjs`  
Expected: PASS com todos os casos de cálculo, match de combos, deduplicação e storage verdes.

---

### Task 2: UI do Carrinho (Header, Drawer `<dialog>`, Cards e Integração `store.js`)

**Files:**
- Modify: `public/js/store.js`
- Modify: `public/index.html`
- Sync: `index.html`
- Create: `tests/cart-ui.test.mjs`

**Interfaces:**
- Uses `window.TBBassCartCore` em `public/js/store.js`.
- Adds `#tbCartHeaderBtn`, `#tbCartCount`, `#tbCartDialog` (usando `<dialog id="tbCartDialog" closedby="any" aria-labelledby="tbCartTitle">`), `.add-to-cart-btn` nos 20 cards de IR (nunca `.buy-btn`).

- [ ] **Step 1: Escrever teste TDD de UI/DOM/Segurança/Acoplamentos (`tests/cart-ui.test.mjs`)**

Verificar:
- `public/index.html` inclui `/js/cart-core.js`, `#tbCartHeaderBtn` dentro de `.tb-nav-actions`, `<dialog id="tbCartDialog"` com regras `overscroll-behavior: contain` em `dialog:modal` e `dialog::backdrop`, além de fallback `closedBy` para Safari.
- `public/js/store.js` renderiza `.add-to-cart-btn` nos cards de IR sem aplicar classe `.buy-btn`, respeita `isTrackPilotCampaignPage()` ocultando controles de carrinho na rota TrackPilot, chama `/.netlify/functions/create-cart-checkout` para `mode === 'dynamic'`, dispara `begin_checkout` e navega com `window.location.href` (sem `window.open`).
- Nenhuma introdução de `innerHTML` com strings dinâmicas nos métodos de drawer/cart.
- `index.html` idêntico a `public/index.html`.

- [ ] **Step 2: Rodar `tests/cart-ui.test.mjs` e confirmar falha (RED)**

Run: `node --test tests/cart-ui.test.mjs`  
Expected: FAIL nos elementos `#tbCartHeaderBtn`, `#tbCartDialog`, `/js/cart-core.js`, `.add-to-cart-btn` e chamada `create-cart-checkout`.

- [ ] **Step 3: Implementar UI do Drawer, Botão do Header e Ações do Carrinho**

- Em `public/index.html`: adicionar botão `#tbCartHeaderBtn` em `.tb-nav-actions` (com badge `#tbCartCount`), `<dialog id="tbCartDialog" class="tb-cart-drawer" closedby="any" aria-labelledby="tbCartTitle">`, CSS dark-studio acessível + `overscroll-behavior: contain` (`dialog:modal` / `dialog::backdrop`), e tag `<script src="/js/cart-core.js?v=20261130"></script>` antes de `/js/store.js`.
- Em `public/js/store.js`: renderizar botão `+ Carrinho` (`.add-to-cart-btn`, alternando estado `"No carrinho"`), construir itens do `<dialog>` com `createElement` + `textContent`, listener `close` limpando `dialog.returnValue = ''`, fallback pointer-down/up para `closedBy` no Safari, handler **"Finalizar Pedido"** que envia `{ irIds, tracking }` para `POST /.netlify/functions/create-cart-checkout` (ou usa `buildTrackedCheckoutUrl` direto quando `'single'` / `'combo'`), e ocultação total quando `isTrackPilotCampaignPage()`.
- Espelhar `public/index.html` para `index.html`.

- [ ] **Step 4: Rodar testes de UI, paridade e tracking (GREEN)**

Run: `node --test tests/cart-ui.test.mjs tests/catalog-parity.test.mjs tests/conversion-preview.test.mjs tests/full-ads-ga4-tracking.test.mjs tests/site-audit-fixes-and-ui.test.mjs tests/browser-ir-demo.test.mjs`  
Expected: PASS em todas as suítes sem quebrar paridade do catálogo ou scripts legados.

---

### Task 3: Catálogo Server-Side, Persistência Neon (`NETLIFY_DATABASE_URL`) e Cache

**Files:**
- Modify: `package.json` (adicionar `@neondatabase/serverless`, manter `@supabase/supabase-js`)
- Create: `netlify/functions/lib/cart-catalog.mjs`
- Create: `netlify/functions/lib/db.mjs`
- Create: `tests/cart-catalog-and-db.test.mjs`

**Interfaces:**
- Exports `netlify/functions/lib/cart-catalog.mjs`:
  - `IR_CATALOG_BY_ID`, `STATIC_CAKTO_PRODUCT_TO_IR_IDS` (20 IRs + 4 combos BF + combos legados + Pacote Completo `008e2d74-8f8d-456f-93cc-add06435279a`)
  - `resolveServerCartQuote(rawIrIds)` -> valida estritamente contra `IR_CATALOG_BY_ID`, aplica `20%`/`30%` ou combo pronto
  - `resolveMemberAreasForIrIds(irIds, memberMapOverride?)`
- Exports `netlify/functions/lib/db.mjs`:
  - `ensureCartSchema(sql)` (executa `CREATE TABLE IF NOT EXISTS cart_checkouts (...)` e `cakto_webhook_orders (...)` 1x por cold start)
  - `findCachedCheckout(sql, cartKey, priceCents)` / `saveCachedCheckout(sql, record)`
  - `findOrderItemsByProductId(sql, caktoProductId)`
  - `claimWebhookOrder(sql, orderId, customerEmail, caktoProductId, itemIds)` / `markWebhookOrderResult(sql, orderId, enrollmentResult)`

- [ ] **Step 1: Instalar `@neondatabase/serverless` no `package.json`**

Run: `npm install @neondatabase/serverless`  
Expected: `package.json` e `package-lock.json` atualizados com `@neondatabase/serverless`.

- [ ] **Step 2: Escrever testes unitários para catálogo server-side e SQL/idempotência com mock `sql` (`tests/cart-catalog-and-db.test.mjs`)**

Cobrir rejeição de IDs inválidos, integridade 1:1 dos 20 IRs + UUIDs da Cakto, detecção dos 4 combos BF, deduplicação, e lógica de `claimWebhookOrder` / `findCachedCheckout` sem rede.

- [ ] **Step 3: Rodar teste e confirmar falha inicial (RED)**

Run: `node --test tests/cart-catalog-and-db.test.mjs`  
Expected: FAIL (`Cannot find module ...cart-catalog.mjs`).

- [ ] **Step 4: Implementar `cart-catalog.mjs` e `db.mjs`**

Garantir que todas as queries usem template literals parametrizadas (`sql\`...\``) e zero interpolação de string. Incluir mapa inicial `memberAreaId` (lido de catálogo + override por env var se necessário) pronto para receber os 20 UUIDs V3 da Task 6.

- [ ] **Step 5: Rodar teste e verificar sucesso (GREEN)**

Run: `node --test tests/cart-catalog-and-db.test.mjs`  
Expected: PASS com todos os cenários do catálogo e persistência verdes.

---

### Task 4: Netlify Function `create-cart-checkout.mjs` + Vínculo ao Webhook `88233`

**Files:**
- Create: `netlify/functions/lib/cakto-client.mjs` (OAuth `/public_api/token/` com cache em memória, `createCaktoProduct`, `syncProductToWebhook88233`, `getCaktoOrder`, `importMemberAreaEnrollment`)
- Create: `netlify/functions/create-cart-checkout.mjs`
- Modify: `tests/security-headers-and-functions.test.mjs` (adicionar `create-cart-checkout.mjs` na allowlist)
- Create: `tests/create-cart-checkout.test.mjs`

**Interfaces:**
- Exports `create-cart-checkout.mjs`: handler padrão Netlify v2 (`export default async (req) => Response`) e `createCartCheckoutHandler(req, deps)` exportado nomeadamente para testes com dependências injetadas.

- [ ] **Step 1: Escrever teste TDD cobrindo validação, cálculo server-side, cache hit, cache miss + atualização do webhook `88233` e tracking (`tests/create-cart-checkout.test.mjs`)**

Cobrir:
- Método `GET` -> `405`.
- Payload inválido (`irIds` vazio, desconhecido ou `'trackpilot'`) -> `400`.
- Cache hit -> não chama `POST /public_api/products/`, retorna `checkoutUrl` do cache com query params seguros (`ga_client_id`, `ga_session_id`, `utm_*`, `sck`, `fbclid`, `gclid`).
- Cache miss -> chama `POST /public_api/products/` (`contentDeliveries: ["disabled"]`, preço calculado no servidor), chama `GET` + `PUT /public_api/webhook/88233/` acrescentando o novo `product.id` na lista `products` mantendo todos os existentes e `events`/`url`/`name`/`status`, grava no cache e devolve `{ checkoutUrl, discountPercent, total, cached: false }`.

- [ ] **Step 2: Rodar testes e confirmar falha (RED)**

Run: `node --test tests/create-cart-checkout.test.mjs tests/security-headers-and-functions.test.mjs`  
Expected: FAIL (`create-cart-checkout.mjs` não existe / security test lista funções atuais).

- [ ] **Step 3: Implementar `cakto-client.mjs`, `create-cart-checkout.mjs` e atualizar allowlist em `tests/security-headers-and-functions.test.mjs`**

Ler envs via `Netlify.env?.get(...) || process.env[...]` (`CACKTO_CLIENT_ID`, `CACKTO_CLIENT_SECRET`, `CAKTO_WEBHOOK_ID` com fallback `'88233'`, `NETLIFY_DATABASE_URL`). Validar tracking params com whitelist de chaves e tamanho máximo para evitar URL injection.

- [ ] **Step 4: Rodar testes para verificar sucesso (GREEN)**

Run: `node --test tests/create-cart-checkout.test.mjs tests/security-headers-and-functions.test.mjs`  
Expected: PASS.

---

### Task 5: Webhook Seguro (`cakto-webhook.js`), Matrícula V3 Multi-Item e GA4 Multi-Item

**Files:**
- Modify: `netlify/functions/lib/ga4-purchase.mjs`
- Modify: `netlify/functions/cakto-webhook.js`
- Create: `tests/cakto-webhook-cart.test.mjs`

**Interfaces:**
- `buildGa4PurchasePayload(order, resolvedItems?)` preserva saída exata atual quando `resolvedItems` omitido (`tests/cakto-ga4.test.mjs`) e emite `items[]` completo com rateio proporcional quando pedido tiver múltiplos IRs.
- `cakto-webhook.js` preserva `exports.handler` CJS, `sendGa4Purchase(order)`, `CACKTO_CLIENT_ID`, `CACKTO_CLIENT_SECRET`, `/public_api/token/` (`tests/cakto-ga4.test.mjs`) e exporta `processCaktoWebhook(event, deps)` para testes isolados.

- [ ] **Step 1: Escrever teste TDD para assinatura HMAC, Webhook V2 array, idempotência, matrícula multi-área V3 e GA4 multi-item (`tests/cakto-webhook-cart.test.mjs`)**

Cobrir:
- Rejeição HTTP `401` quando `X-Cakto-Signature` / `X-Cakto-Timestamp` inválidos ou expirados (>300s) ou quando `secret` não confere.
- Aceitação com HMAC SHA-256 válido (`v1=<hex>` sobre `${timestamp}.${rawBody}`).
- Pedido já processado em `cakto_webhook_orders` (idempotência) -> HTTP `200`, não rematricula nem duplica GA4.
- Pedido pago de produto dinâmico de 3 IRs -> consulta `cart_checkouts` para obter os 3 `irIds`, matricula o e-mail nas 3 áreas V3 (`POST /public_api/members/areas/{id}/enrollments/import/`), grava auditoria e envia 3 `items[]` no `sendGa4Purchase`.
- Pedido pago de combo Black Friday -> resolve os `irIds` estáticos e matricula em todas as áreas V3 correspondentes.

- [ ] **Step 2: Rodar os testes e confirmar falha (RED)**

Run: `node --test tests/cakto-webhook-cart.test.mjs tests/cakto-ga4.test.mjs`  
Expected: FAIL em `tests/cakto-webhook-cart.test.mjs` (`401` ainda não implementado / matrícula V3 ausente).

- [ ] **Step 3: Atualizar `netlify/functions/lib/ga4-purchase.mjs` e `netlify/functions/cakto-webhook.js`**

- Validar assinatura HMAC usando `crypto.timingSafeEqual` com `CAKTO_WEBHOOK_SECRET` (fallback seguro para `body.secret` via `timingSafeEqual` quando headers HMAC não vierem).
- Normalizar `Array.isArray(payload.data) ? payload.data : [payload.data]`.
- Manter consulta oficial `GET /public_api/orders/{id}/`, checagem `status === "paid"`, registro legado em `ir_licenses` (`supabase`) + idempotência/matrícula Members V3 + `sendGa4Purchase`.

- [ ] **Step 4: Rodar testes de webhook e GA4 (GREEN)**

Run: `node --test tests/cakto-webhook-cart.test.mjs tests/cakto-ga4.test.mjs tests/full-ads-ga4-tracking.test.mjs`  
Expected: PASS em todos os testes de webhook e GA4.

---

### Task 6: Provisionamento Cakto Members V3 (20 IRs em Lote), Variáveis no Netlify e Verificação Final

**Files:**
- Modify: `netlify/functions/lib/cart-catalog.mjs` (inserir os 20 `memberAreaId`s reais da Cakto V3 gerados na conta `cakto-2`)
- Env vars no Netlify (`tb-ir-bass`): `CAKTO_WEBHOOK_SECRET` (`is_secret: true`)
- Verify: todos os produtos de IR individuais com `contentDeliveries: ["cakto_v3"]`, áreas publicadas e arquivos anexados na V3.

- [ ] **Step 1: Confirmar escopo `members` ativo via `cakto-2:cakto_whoami` e `members_areas_list`**

Expected: `escopos_concedidos` inclui `members`; `members_areas_list` retorna HTTP `200` (sem `403`).

- [ ] **Step 2: Preparar pacote de arquivos oficiais (`.wav`, `.nam`, `.am4Data`) e mapear vídeos da Biblioteca de Vídeos**

Extrair os `.wav` de `public/assets/PACOTE_COMPLETO_TB-BASS_IR_21_SIMULACOES.zip` / Google Drive `1iVlnYSyqsVAYp8EA0lJt6TT8UGlnLLGL` (e arquivos da V1 se necessário) em diretório temporário organizado por `irId`, além de listar IDs da biblioteca de vídeos via `GET /public_api/members/videos/`.

- [ ] **Step 3: Ativar V3 e criar áreas/módulos/aulas JSON via API nos 20 IRs (e anexar arquivos no painel)**

1. Atualizar `contentDeliveries: ["cakto_v3"]` (`PATCH /public_api/products/{id}/`) e criar/obter área V3 (`POST /public_api/members/areas/`), coletando os 20 `member_area_id`.
2. Criar seção/módulo/aulas com `video_id` e descrições oficiais (`POST .../sections/`, `.../modules/`, `.../lessons/`).
3. Usar o subagente browser autenticado na sessão `Silas Marinho` para subir os anexos binários (`.wav` / `.nam` / `.am4Data` / brinde `DMARK HIFI.wav`) em cada aula V3 (já que a API JSON não aceita upload de arquivos) e publicar módulos/aulas.
4. Gravar os 20 `memberAreaId`s no catálogo `netlify/functions/lib/cart-catalog.mjs`.

- [ ] **Step 4: Configurar `CAKTO_WEBHOOK_SECRET` no Netlify, validar banco Neon, rodar suíte completa e checar cobertura**

Run:
```bash
node --test --experimental-test-coverage tests/cart-core.test.mjs tests/cart-ui.test.mjs tests/cart-catalog-and-db.test.mjs tests/create-cart-checkout.test.mjs tests/cakto-webhook-cart.test.mjs tests/cakto-ga4.test.mjs tests/security-headers-and-functions.test.mjs tests/catalog-parity.test.mjs tests/conversion-preview.test.mjs tests/site-audit-fixes-and-ui.test.mjs tests/browser-ir-demo.test.mjs tests/full-ads-ga4-tracking.test.mjs
```
Expected: `>= 80%` cobertura nos módulos novos e `0` falhas nas suítes do escopo. Validar no preview local/branch antes de deploy de produção no Netlify e gravar decisões no `ruflo`.
