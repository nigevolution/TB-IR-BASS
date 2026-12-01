# Plano de Melhorias — Carrinho & Checkout Dinâmico TB-BASS IR

**Goal:** Corrigir bugs de analytics prematuro, timeout/concorrência no checkout e otimizar a experiência de montagem de kits no carrinho (Home + páginas SEO), seguindo padrões modernos de UI e acessibilidade.

**Architecture:** Ajustes pontuais e desacoplados sobre a tríade existente (`public/js/cart-core.js`, `public/js/cart-ui.js`, `netlify/functions/create-cart-checkout.mjs`), reaproveitando o núcleo compartilhado também nas páginas geradas por `tools/generate-seo-pages.mjs` sem duplicação de regras de negócio.

---

### Task 1: Criar suíte RED para regressões de checkout e UX do carrinho

**Files:**
- Modify: `tests/create-cart-checkout.test.mjs`
- Modify: `tests/cart-ui.test.mjs`

1. Adicionar em `tests/create-cart-checkout.test.mjs` testes que falhem antes da correção comprovando:
   - `saveCached` vencido por conflito concorrente devolve a `checkout_url` vencedora persistida na resposta JSON;
   - `syncProductToWebhook` padrão é cacheado por `${webhookId}:${productId}` em memória na instância (testável via flag ou ciclo duplo).
2. Adicionar em `tests/cart-ui.test.mjs` testes que falhem antes da correção comprovando:
   - Timeout com `AbortController` em `submitCheckout`, travamento anti-duplo-clique nos botões de finalizar e reset em `pageshow`;
   - `fireCheckoutAnalytics` executado apenas após resposta `ok && checkoutUrl` no modo dinâmico (não antes do `fetch`);
   - `toggleItem` não chama `openDialog()` ao adicionar novo item (mantendo abertura quando já está no carrinho);
   - Miniaturas `studio-v2` em `createCartItemRow`, aviso de PIX/juros em `#tbCartDialog`, barra fixa `#tbCartStickyBar`, live-region `#tbCartLiveRegion`, suporte a `[data-cart-ir-id]` fora da Home e presença do carrinho nas páginas `/ir/<slug>/` e `/ir-para-baixo/`.
3. **Verify command:** `node --test tests/create-cart-checkout.test.mjs tests/cart-ui.test.mjs`
   **Expected:** Novas asserções falham (`FAIL`) antes da implementação.

---

### Task 2: Corrigir concorrência de cache e latência em `create-cart-checkout.mjs`

**Files:**
- Modify: `netlify/functions/create-cart-checkout.mjs`

1. Ler o resultado retornado por `await saveCached(...)` e priorizar `saved?.checkout_url || saved?.checkoutUrl || created.checkoutUrl` antes de anexar parâmetros de rastreio.
2. Cachear `${webhookId}:${productId}` em `Set` em nível de módulo apenas quando `!deps.syncWebhook` para evitar `GET /webhook/{id}/` redundante em cache misses subsequentes mantendo mocks de teste 100% isolados.
3. **Verify command:** `node --test tests/create-cart-checkout.test.mjs tests/cart-catalog-and-db.test.mjs`
   **Expected:** Todos os testes passam (`0` falhas).

---

### Task 3: Corrigir `cart-ui.js`, aviso no drawer e barra fixa inferior responsiva

**Files:**
- Modify: `public/js/cart-ui.js`
- Modify: `public/index.html`
- Sync: `index.html` (cópia exata de `public/index.html`)

1. Em `public/js/cart-ui.js`:
   - Implementar `fetchWithTimeout` com `AbortController` (`20000` ms) no `CHECKOUT_ENDPOINT`, desabilitar botões de checkout durante envio/navegação e resetar em `pageshow`;
   - Mover `fireCheckoutAnalytics(pricing)` para depois da validação `res.ok && data.checkoutUrl` no fluxo dinâmico;
   - Em `toggleItem(irId)`, ao adicionar item novo apenas sincronizar estado e anunciar na `#tbCartLiveRegion` (fora de `<dialog>`), sem chamar `openDialog()`; abrir apenas ao clicar em item já adicionado (`✓ No carrinho (ver)`), no botão do header ou na barra fixa;
   - Renderizar miniaturas `studio-v2/${item.irId}.jpg` (`alt=""`, `width="64"`, `height="36"`) via `document.createElement('img')` em `createCartItemRow`;
   - Sincronizar `#tbCartStickyBar` (ocultando automaticamente em página TrackPilot, com carrinho vazio ou enquanto `#tbCartDialog.open === true`) e alternar `html.tb-has-cart-bar` + suporte a botões estáticos `[data-cart-ir-id]`.
2. Em `public/index.html` e `index.html`:
   - Adicionar `#tbCartLiveRegion`, `#tbCartStickyBar` (com `safe-area-inset-*`, `scroll-padding-bottom`, ajuste de `#whats-menu-wrap` quando `tb-has-cart-bar` ativo e alvos `>= 44px` em `pointer: coarse`);
   - Adicionar `role="list"` em `#tbCartItems`, estilo `.tb-cart-item-thumb`, aviso `.tb-cart-payment-note` alinhado à Cakto (PIX à vista / 12x com acréscimo de juros no checkout) e bump do cache-buster de `js/cart-ui.js`.
3. **Verify command:** `cmp -s public/index.html index.html && node --test tests/cart-ui.test.mjs tests/cart-core.test.mjs tests/site-spec-compliance.test.mjs`
   **Expected:** Paridade confirmada e todos os testes passando (`0` falhas).

---

### Task 4: Reaproveitar o carrinho nas páginas SEO (`/ir/<slug>/` e `/ir-para-baixo/`)

**Files:**
- Modify: `tools/generate-seo-pages.mjs`
- Regenerate: `public/ir/*/index.html`, `public/ir-para-baixo/index.html`

1. Em `tools/generate-seo-pages.mjs`, criar helper compartilhado `renderSharedCartChrome()` retornando CSS compacto (thumbs, drawer, sticky bar, header button, safe-area) e HTML (`#tbCartHeaderBtn` no topo, `#tbCartDialog`, `#tbCartStickyBar`, `#tbCartLiveRegion`), mais `<script defer src="/js/cart-core.js?v=..."></script>` e `<script defer src="/js/cart-ui.js?v=..."></script>`.
2. Em `productPage(p)`: adicionar botão `+ Adicionar ao carrinho` (`data-cart-ir-id="${slug}"`) ao lado de `Comprar agora`.
3. Em `/ir-para-baixo/`: manter cards navegáveis para os detalhes de cada IR e adicionar botão `+ Adicionar ao carrinho` (`data-cart-ir-id="${p.irId}"`) em cada card para permitir montagem do kit sem sair da página hub.
4. Reexecutar `node tools/generate-seo-pages.mjs`.
5. **Verify command:** `node tools/generate-seo-pages.mjs && node --test tests/full-ads-ga4-tracking.test.mjs tests/cart-ui.test.mjs tests/site-spec-compliance.test.mjs`
   **Expected:** Páginas SEO regeneradas e todas as suítes passando (`0` falhas).

---

### Task 5: Verificação final, commit, deploy no Netlify e registro no Ruflo

**Files:**
- Check: `public/` + `netlify/functions/`

1. Executar toda a suíte ativa de testes (16 arquivos) + `node --check` em `public/js/cart-ui.js` e `netlify/functions/create-cart-checkout.mjs`.
2. Registrar melhorias arquiteturais no Ruflo MCP (`memory_store`).
3. Fazer commit em `main`, enviar para `origin/main` (Git CD Netlify) e validar no navegador ao vivo em `https://tbbassir.com.br/` e `https://tbbassir.com.br/ir/fender-ultra-2/`.
4. **Verify command:** `node --test tests/site-spec-compliance.test.mjs tests/conversion-preview.test.mjs tests/site-audit-fixes-and-ui.test.mjs tests/whatsapp-handoff.test.mjs tests/catalog-parity.test.mjs tests/cart-core.test.mjs tests/cart-ui.test.mjs tests/cart-catalog-and-db.test.mjs tests/browser-ir-demo.test.mjs tests/google-shopping-feed.test.mjs tests/google-customer-reviews.test.mjs tests/full-ads-ga4-tracking.test.mjs tests/cakto-ga4.test.mjs tests/cakto-webhook-cart.test.mjs tests/create-cart-checkout.test.mjs tests/security-headers-and-functions.test.mjs`
   **Expected:** `0` falhas em todos os testes executados e confirmação visual no navegador sem erros de console/rede.
