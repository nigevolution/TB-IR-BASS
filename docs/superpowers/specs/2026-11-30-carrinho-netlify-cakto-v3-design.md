# Spec de Design — Carrinho com Desconto Progressivo, Netlify Checkout Dinâmico e Cakto Members V3

**Data:** 2026-11-30  
**Escopo:** Arquitetura ponta a ponta do carrinho multi-IR para `tbbassir.com.br` com checkout dinâmico via Netlify Functions, validação segura e idempotente do webhook Cakto (`cakto-2`), rastreamento GA4/Google Ads e entrega automática na **Cakto Members V3**.  
**Status:** Aguardando revisão/aprovação explícita antes de `writing-plans` e implementação.

---

## 1. Requisitos e Regras de Negócio Aprovadas

- **Canal de checkout e entrega:** Netlify Functions + Cakto (`cakto-2` / credencial da loja `tbbassir.com.br`) + matrícula automática na **Cakto Members V3** (`enrollments/import/`).
- **Regras de desconto progressivo (kits inéditos fora dos combos prontos):**
  - **1 IR:** compra direta pela oferta individual já existente na Cakto (sem criar produto novo).
  - **Match exato de Combo Black Friday pronto (`combos[]`):** redireciona para o checkout oficial já cadastrado do combo (preservando preços promocionais específicos, como o Combo BF 1 com 40% OFF).
  - **2 IRs (combinação livre):** soma dos preços oficiais individuais com **20% OFF**.
  - **3 ou mais IRs (combinação livre):** soma dos preços oficiais individuais com **30% OFF**.
- **Isolamento do TrackPilot:** `isTrackPilotCampaignPage()` (`/trackpilot`, `?produto=trackpilot`, `?campanha=trackpilot`) permanece completamente isolado fora do carrinho e com fluxo próprio.
- **Fonte única da verdade:** o cliente envia apenas a lista de `irId` selecionados e parâmetros de tracking; todo cálculo de preço, elegibilidade de combo e aplicação de desconto acontece no servidor.

---

## 2. Arquitetura do Front-end

1. **Módulo isomórfico de estado e regras (`public/js/cart-core.js`):**
   - Gerencia persistência em `localStorage` com validação estrita de `irId` contra o catálogo oficial, deduplicação automática de itens repetidos e ordenação canônica (`cartKey`).
   - Calcula subtotal sem desconto, detecta correspondência exata com os 4 Combos Black Friday prontos e aplica as faixas de **20% OFF (2 IRs)** e **30% OFF (3+ IRs)**, incluindo indicador da próxima economia ("Adicione +1 IR para liberar 20% / 30% OFF").
   - Bloqueia leitura/renderização quando `isTrackPilotCampaignPage()` for verdadeiro.
   - Implementado sem dependências de browser no núcleo puro para permitir testes unitários diretos via `node --test`.

2. **Interface na Vitrine (`public/index.html`, espelhado em `index.html`, e `public/js/store.js`):**
   - **Botão no cabeçalho (`.tb-nav-actions`):** ícone de carrinho com contador de itens visível no desktop e mobile, oculto na página de campanha do TrackPilot. Não colide com `#whats-menu-wrap` (inferior direito) nem com `merchantWidget` (`BOTTOM_LEFT`).
   - **Drawer lateral do carrinho:** renderizado exclusivamente via DOM seguro (`document.createElement` e `textContent`, zero `innerHTML` com dados dinâmicos), listando itens selecionados, botão de remover item, subtotal original, desconto aplicado, total final e botão **"Finalizar Pedido"**.
   - **Botões nos cards de IR (`store.js`):** manter botão `.buy-btn` para compra direta unitária (preservando tracking legado) e adicionar botão secundário com classe própria `.add-to-cart-btn` para não acionar o listener global `.buy-btn` (`buy_click` imediato) em `index.html`.
   - **Navegação de checkout (compatibilidade Safari):** ao clicar em **"Finalizar Pedido"**:
     - Para 1 IR ou match exato de Combo Black Friday pronto, constrói URL rastreada com `buildTrackedCheckoutUrl` e navega na mesma aba.
     - Para combinação livre (2+ IRs), envia `POST /.netlify/functions/create-cart-checkout`, dispara eventos de `begin_checkout` (GA4 / Google Ads) e redireciona na mesma aba (`window.location.href = checkoutUrl`) para evitar bloqueio de popup no Safari/iOS.
   - **Acoplamentos estruturais a preservar no repositório:**
     - `public/index.html` === `index.html` byte a byte (`tests/site-audit-fixes-and-ui.test.mjs`).
     - Manter `const produtos = [...];\n\nconst grid = document.getElementById("produtos");` sem código intermediário (`tests/catalog-parity.test.mjs` / `tools/generate-seo-pages.mjs`).
     - Preservar delimitadores entre `getStoredTrackingParam(` e `sendTrackPilotClickRecord(` (`tests/full-ads-ga4-tracking.test.mjs`) e regex de `startCountdown()` (`tests/conversion-preview.test.mjs`).

---

## 3. Arquitetura Back-end no Netlify (`tb-ir-bass`)

### 3.1 Ambiente verificado em produção (`b5ac452e-5393-4dce-a55c-b62079d133f1`)
- Runtime ativo: `nodejs22.x`.
- Variáveis existentes: `CACKTO_CLIENT_ID`, `CACKTO_CLIENT_SECRET`, `GA4_MEASUREMENT_ID`, `GA4_API_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NETLIFY_DATABASE_URL`, `NETLIFY_DATABASE_URL_UNPOOLED`.
- Pendência de variáveis no Netlify:
  - Adicionar `CAKTO_WEBHOOK_SECRET` (marcada como `is_secret: true`) para validação HMAC das entregas do webhook `88233`.
  - Atualizar `CACKTO_CLIENT_ID` e `CACKTO_CLIENT_SECRET` (marcadas como `is_secret: true`) quando a chave com escopo `members` for gerada na Cakto.

### 3.2 Nova Netlify Function: `netlify/functions/create-cart-checkout.mjs`
- **Catálogo fechado no servidor (`netlify/functions/lib/cart-catalog.mjs`):** tabela estática com os **20 IRs individuais** (preço oficial, `caktoProductId`, nome e futuro `memberAreaId` V3) e os **4 combos Black Friday**, compartilhando o cálculo puro de desconto (20% / 30%).
- **Fluxo de requisição `POST /.netlify/functions/create-cart-checkout`:**
  1. Valida método `POST`, sanitiza `irIds` (deduplica e rejeita IDs desconhecidos com HTTP `400`, mínimo 2 itens para checkout dinâmico; se 1 IR ou combo pronto, retorna a URL direta rastreada).
  2. Gera `cartKey` canônico (`sortedIrIds.join('+')`) e calcula `discountPercent` e `finalPrice`.
  3. **Cache persistente (`cart_checkouts` no Supabase via `@supabase/supabase-js` já presente em `package.json`, com constraint única em `(cart_key, price_cents)`):** se houver checkout já criado para aquela combinação exata e preço vigente, reutiliza a URL existente em vez de criar produtos duplicados na Cakto.
  4. **Criação sob demanda na Cakto (cache miss):**
     - Obtém token OAuth2 via `POST https://api.cakto.com.br/public_api/token/` usando `CACKTO_CLIENT_ID` / `CACKTO_CLIENT_SECRET`.
     - Cria produto na Cakto via `POST /public_api/products/` com `contentDeliveries: ["disabled"]` (evitando área V1/V3 fantasma no produto dinâmico), preço calculado, `salesPage` e título descritivo contendo os nomes das simulações.
     - **Vínculo obrigatório ao Webhook `88233`:** lê a lista atual de `products` do webhook `GA4 Purchase – tbbassir.com.br` (`GET /public_api/webhook/88233/`) e atualiza via `PUT /public_api/webhook/88233/` acrescentando o novo `product.id` — garantindo que compras desse produto dinâmico disparem `purchase_approved` para `/.netlify/functions/cakto-webhook`.
     - Salva `{ cart_key, cakto_product_id, checkout_url, item_ids, price_cents }` no banco antes de responder ao cliente.
  5. Anexa `ga_client_id`, `ga_session_id`, `utm_*`, `sck`, `fbclid`, `gclid`/`gbraid`/`wbraid` permitidos à URL final e responde `{ checkoutUrl, discountPercent, total }`.

### 3.3 Atualização do Webhook: `netlify/functions/cakto-webhook.js`
Preservando os contratos já testados por `tests/cakto-ga4.test.mjs` (`sendGa4Purchase(order)`, `CACKTO_CLIENT_ID`, `CACKTO_CLIENT_SECRET`, `/public_api/token/`) e o módulo CJS + `await import('./lib/ga4-purchase.mjs')`:

1. **Validação criptográfica de origem (`X-Cakto-Timestamp` e `X-Cakto-Signature`):**
   - Lê `Netlify.env.get('CAKTO_WEBHOOK_SECRET') || process.env.CAKTO_WEBHOOK_SECRET`.
   - Verifica `X-Cakto-Timestamp` (tolerância de 300s contra replay) e `X-Cakto-Signature` (`v1=<hmac-sha256>` sobre `${timestamp}.${rawBody}`) com `crypto.timingSafeEqual`. Quando headers HMAC não estiverem presentes em eventos legados, valida `payload.secret` via `timingSafeEqual` (exigindo presença de `CAKTO_WEBHOOK_SECRET` em produção).
2. **Normalização de payload:** suporta `payload.data` como objeto (V1) ou array (V2, `Array.isArray(payload.data)`), tratando somente pedidos pagos (`status === "paid"` após revalidação em `GET /public_api/orders/{id}/`).
3. **Idempotência transacional (`cakto_webhook_orders` no Supabase por `order.id` único):**
   - Evita matrículas duplicadas ou disparo repetido de compra no GA4 em caso de retentativas da Cakto.
4. **Matrícula automática multi-item na Cakto Members V3:**
   - Resolve a lista de `irIds` do pedido:
     - Se `order.product.id` estiver registrado em `cart_checkouts`, obtém todos os `irIds` daquele carrinho.
     - Caso contrário, resolve pelo mapa estático de produto individual ou combo.
   - Para cada `irId` cujo `memberAreaId` V3 já esteja configurado, executa `POST /public_api/members/areas/{member_area_id}/enrollments/import/` com `{ items: [{ email: customerEmail }] }`.
   - Mantém compatibilidade de fallback/auditoria em `ir_licenses` e registra status da matrícula por item no registro de idempotência para permitir reprocessamento seguro em caso de erro transitório na Cakto.
5. **GA4 Purchase multi-item (`netlify/functions/lib/ga4-purchase.mjs`):**
   - Mantém assinatura e comportamento padrão para pedido de 1 produto (`tests/cakto-ga4.test.mjs`).
   - Para pedidos de carrinho multi-item (quando informada a lista resolvida de itens), preenche `items[]` completo com rateio proporcional do valor líquido pago, sem vazar PII (`email`/`nome`) para o GA4.

---

## 4. Cakto Members V3 — Fluxo Híbrido Obrigatório e Bloqueios Atuais

Conforme verificado na documentação oficial (`docs.cakto.com.br/api-reference/members/overview` e `ajuda/32`):
1. **API JSON (automação pós-escopo `members`):**
   - Atualizar `contentDeliveries` dos 20 IRs individuais para `["cakto_v3"]` (`PATCH /public_api/products/{id}/`), criar/obter cada área V3 (`POST /public_api/members/areas/`), estruturar seções/módulos/aulas (vídeo tutorial `video_id` ou `external_video_url` e descrição HTML com suporte WhatsApp/Telegram) e obter o mapa `irId -> memberAreaId`.
   - Realizar matrícula de compradores em `cakto-webhook.js` via `POST /public_api/members/areas/{member_area_id}/enrollments/import/`.
2. **Operação exclusivamente via Painel Web Cakto:**
   - A API pública V3 da Cakto é exclusivamente JSON e **não aceita upload binário** de arquivos complementares (`.wav`, `.nam`, `.am4Data`, capas, logo/banner).
   - Ao migrar da V1 (`cakto`) para a V3 (`cakto_v3`), o conteúdo da V1 não é copiado automaticamente.
   - **Pré-requisitos pendentes para execução completa da V3:**
     1. Sessão autenticada da conta produtora principal no painel `https://app.cakto.com.br` (atualmente em `sso.cakto.com.br/accounts/login/`).
     2. Chave OAuth Cakto com escopo **`members`** ativo (a chave `API-TB` atual retorna HTTP `403` em `GET /public_api/members/areas/`).
     3. Disponibilização dos arquivos finais (`.wav`, `.nam`, `.am4Data`) — seja baixando das aulas V1 atuais antes da troca de entrega, seja de pasta local / Google Drive — para anexo nas aulas V3 pelo painel.

---

## 5. Plano de Testes e Qualidade

- Atualizar `tests/security-headers-and-functions.test.mjs` para incluir `create-cart-checkout.mjs` na lista permitida de `netlify/functions/` (sem expor segredos ou tokens estáticos).
- Escrever testes unitários/integrados em Node (`node --test`) cobrindo:
  - `cart-core.js`: deduplicação, validação de catálogo, exclusão TrackPilot, detecção exata dos 4 combos Black Friday, descontos de 20% (2 IRs) e 30% (3+ IRs).
  - `create-cart-checkout.mjs`: rejeição de payload inválido, cálculo server-side ignorando preço do cliente, cache hit sem recriar produto, cache miss criando produto + atualizando lista `products` do webhook `88233`, preservação de tracking params.
  - `cakto-webhook.js` + `ga4-purchase.mjs`: validação HMAC (`X-Cakto-Timestamp` + `X-Cakto-Signature`), idempotência para pedidos repetidos, matrícula em múltiplas áreas V3 na compra de carrinho e envio correto de `items[]` ao GA4 sem PII.
- Garantir execução completa dos testes de catálogo, UI/DOM (`public/index.html` === `index.html`), segurança e GA4 antes de concluir qualquer entrega.
