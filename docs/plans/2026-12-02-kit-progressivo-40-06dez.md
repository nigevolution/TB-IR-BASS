# Kit Progressivo 40% OFF até 06/12/2026 (Sem Combos)

**Objetivo:** Remover os 4 combos prontos da vitrine e do motor de preços do carrinho, elevar o desconto progressivo para `2 IRs = 10%`, `3 IRs = 20%`, `4+ IRs = 40% OFF` (teto máximo Black Friday) com trava temporal determinística até `2026-12-06T23:59:59.999-03:00` (voltando automaticamente para `20%` máximo a partir de `2026-12-07T00:00:00.000-03:00`), e substituir `#combos-vitrine` pela vitrine criativa `#kit-vitrine`.

## Escopo e Arquivos
- `.worktrees/kit-40-off/public/js/cart-core.js`: Regra única isomórfica (`isBlackFriday40Active(now)`, `calculateCartPricing(rawIds, { now })`), remoção de `BLACK_FRIDAY_COMBO_MATCHES`.
- `.worktrees/kit-40-off/netlify/functions/lib/cart-catalog.mjs` & `create-cart-checkout.mjs`: Encaminhamento de `{ now }` para `resolveServerCartQuote`, cache por `(cartKey, priceCents)` e preservação de `STATIC_CAKTO_PRODUCT_TO_IR_IDS` no webhook para compatibilidade retroativa.
- `.worktrees/kit-40-off/public/index.html`, `index.html`, `public/js/store.js`, `public/js/cart-ui.js`: Vitrine `#kit-vitrine` ("Monte seu kit e dobre para 40% OFF no 4º timbre"), barra `#tbBfBar` adaptável, medidores `<progress>` acessíveis no painel e no carrinho, remoção de `combos` / `renderCombos` e atalho para preencher 4 IRs editáveis.
- `.worktrees/kit-40-off/tools/generate-seo-pages.mjs` + regeneração em `public/ir/*/index.html` e `public/ir-para-baixo/index.html`.
- Suites de teste em `tests/`.
