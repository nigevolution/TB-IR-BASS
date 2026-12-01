# Plano de Implementação — Ajustes P0/P1/P2 e Novas Imagens 16:9 TB-BASS IR

> **Para execução imediata:** Seguir `superpowers:executing-plans` + TDD estrito (*Red-Green-Refactor*) em ciclo fechado. Nenhum deploy em produção será executado antes da aprovação visual do usuário sobre o preview local e as novas imagens.

**Objetivo:** Adequar o site `tbbassir.com.br` às 12 correções P0/P1/P2 especificadas pelo usuário e substituir todas as 20 imagens de contrabaixos por renderizações uniformes 16:9 em estúdio escuro com iluminação âmbar integrada, mantendo 100% do rastreamento (`GCLID`, `GA4`, `AW-18480330357`, `Meta`, `UTMify`), carrinho dinâmico Cakto e isolamento TrackPilot.

**Decisões aprovadas pelo usuário em alinhamento:**
- **Black Friday (Item 2 — Opção B):** Manter campanha Black Friday com data explícita de encerramento visível até **06/12/2026** no `#tbBfBar` e na seção `#combos-vitrine`.
- **Rodapé / Decreto nº 7.962/2013 e LGPD (Item 4):** Manter placeholders visíveis `[PREENCHER RAZÃO SOCIAL]`, `[PREENCHER CNPJ]`, `[PREENCHER ENDEREÇO]` e `[PREENCHER E-MAIL OFICIAL]` no preview local e criar rotas estáticas dedicadas `/politica-de-privacidade/` e `/termos-de-uso/`.
- **Imagens dos 20 produtos:** Regerar todos os 20 contrabaixos do zero como renderizações uniformes horizontais 16:9 (`1280×720`, JPEG) em estúdio escuro com iluminação âmbar integrada (`public/assets/instruments/studio-v2/<irId>.jpg`), mostrando ao usuário antes do deploy.
- **Formatos digitais entregues (Item 5):** Manter `WAV 24-bit (44.1/48kHz)`, `AM4Data (Tank-B)` e `NAM (Neural Amp Modeler)` no Aviso Legal (com *"timbres demonstrados no vídeo"* no singular) e exibir todos os 3 formatos explicitamente nos cards, FAQ e páginas SEO.

---

### Task 1: Gerar e normalizar as 20 renderizações 16:9 em estúdio escuro
- **Arquivos:**
  - Criar: `public/assets/instruments/studio-v2/<irId>.jpg` (20 arquivos para os `irId` reais de `store.js`)
  - Temporário de inspeção: `<appDataDir>/scratch/studio_v2_contact_sheet.png`
- **Ação:**
  1. Despachar `image-generator` em lotes paralelos (4 lotes de 5 modelos) com briefing de estúdio uniforme (ângulo frontal/leve inclinação horizontal completo da mão/headstock até o pino da correia, fundo estúdio escuro `#080a10` com reflexo âmbar `#ff9436` e recorte sutil de luz fria cyan, fidelidade estrita a madeira/cor/captadores/quantidade de cordas de cada modelo real visto em `isolated-v1/*.png`, zero textos, zero logotipos de marca falsos sobre o fundo).
  2. Converter/padronizar via script Python PIL cada arquivo gerado para exatamente `1280×720` (16:9, JPEG `quality=90`, RGB), garantindo zero bordas brancas e zero distorção de aspecto.
  3. Montar folha de contato em `scratch/studio_v2_contact_sheet.png` e inspecionar visualmente os 20 baixos via `read_file`; regerar individualmente qualquer render com corte, proporção errada ou texto indesejado.
- **Verificação:**
  ```bash
  python3 -c '
  from PIL import Image
  import pathlib
  ids = ["fender-ultra-2","sadowsky-metroline","trb-jp2","sadowsky-m5","bass-mods","mtd","music-man","fodera","fender-1978","gl-l2500","kubicki-ex-factor","fender-american-elite-2018","fodera-elite-dlx","mtd-kingston-zx","lakland-ss44-75","sadowsky-nyc","swing","mayones","warwick-corvette","ken-smith"]
  for slug in ids:
      p = pathlib.Path("public/assets/instruments/studio-v2") / f"{slug}.jpg"
      assert p.exists(), f"Missing {p}"
      with Image.open(p) as im:
          assert im.size == (1280, 720), f"Bad size {slug}: {im.size}"
  print("OK: 20 studio-v2 images verified at 1280x720")
  '
  ```
- **Expected:** `OK: 20 studio-v2 images verified at 1280x720` com código de saída `0`.

---

### Task 2: Escrever e atualizar suíte de testes TDD (RED)
- **Arquivos:**
  - Criar: `tests/site-spec-compliance.test.mjs`
  - Atualizar conforme a nova especificação: `tests/conversion-preview.test.mjs`, `tests/site-audit-fixes-and-ui.test.mjs`, `tests/whatsapp-handoff.test.mjs` (se a contagem de `.tb-whatsapp-direct` no HTML estático mudar por conta do modal único).
- **Ação:**
  1. Criar `tests/site-spec-compliance.test.mjs` cobrindo verificações objetivas dos itens 1 a 12 + as 20 imagens `studio-v2`:
     - Zero ocorrência de `"pelo mesmo valor promocional"`; presença da nova frase de parcelamento com juros da operadora no checkout.
     - Black Friday exibindo data explícita `06/12/2026` no banner e na seção de combos.
     - Zero ocorrência de `Zoom B1 Four` ou `Zoom B3n` (e genéricos `Mooer GE Series` / `Boss GT Series`) em HTML, JSON-LD, FAQ, SEO e feeds; presença de `Mooer GE150 / GE200 / GE250 / GE300`, `Boss GT-1000 / GT-1000CORE / GX-100` e `Zoom B6`.
     - Presença dos placeholders `[PREENCHER RAZÃO SOCIAL]`, `[PREENCHER CNPJ]`, `[PREENCHER ENDEREÇO]`, `[PREENCHER E-MAIL OFICIAL]` e links `/politica-de-privacidade/` e `/termos-de-uso/` no rodapé + existência dos respectivos HTMLs.
     - Aviso Legal com *"timbres demonstrados no vídeo"* (singular) + presença de `WAV 24-bit`, `AM4Data` e `NAM` nos cards, FAQ e páginas `/ir/`.
     - Remoção do DOM de `.ab-player-box`, `#heroAbAudio`, `.video-btn`, `<audio preload="none">`, `tbSalesVideoAnterior` comentado e `.ir-test-support-note` repetido nos cards.
     - Menu superior (`Demonstração` -> `#video-demo`), layout 2 colunas desktop em `#video-demo`, subtítulo mencionando `Music Man`, `MTD` e `Fender 78` + fones, links para `#card-music-man`, `#card-mtd`, `#card-fender-1978`, e botão Play não centralizado sobre `"IR MTD"`.
     - Modal único (`#irWhatsAppTestDialog`) para envio como **Documento** no WhatsApp e ausência de `p.release` nos cards do catálogo; Combo 1 citando `Fender Ultra 2 IR`; Hero exibindo `#1 MAIS VENDIDO` (`Fender Ultra 2 IR`); transcrições textuais reais em `#feedbacks-reais`.
     - Existência física das 20 imagens `public/assets/instruments/studio-v2/*.jpg` e sincronia byte-a-byte entre `public/index.html` e `index.html`.
  2. Ajustar asserções antigas de `conversion-preview.test.mjs` (que exigiam `video-btn` antes da especificação P1-6) e `site-audit-fixes-and-ui.test.mjs` / `whatsapp-handoff.test.mjs` se impactadas pelo novo modal único e imagem Hero.
- **Verificação:**
  ```bash
  node --test tests/site-spec-compliance.test.mjs
  ```
- **Expected:** Teste executa e **FALHA (RED)** nas verificações de HTML/JS ainda não implementadas.

---

### Task 3: Refatorar catálogo, cards uniformes, modal único WhatsApp e carrinho (`public/js/store.js`, `public/js/cart-core.js`, `public/js/cart-ui.js`)
- **Arquivos:**
  - Modificar: `public/js/store.js`
  - Modificar: `public/js/cart-core.js`
  - Modificar: `public/js/cart-ui.js`
- **Ação:**
  1. Em `public/js/store.js`:
     - Remover `video` e `audio` inativos dos itens ou não renderizar `.video-btn` nem `<audio preload="none">`, e remover código morto `openVideo`/`ensureVideoModal` se não referenciado.
     - Remover `p.release` dos 6 produtos já lançados (`MTD 535-24 IR`, `Fender 1978 IR`, `Lakland SS44-75 IR`, `Sadowsky NYC IR`, `Swing Guitars Jazz Deluxe IR`, `Mayones Jabba 5 IR`) unificando os 20 cards no mesmo fluxo de renderização.
     - Padronizar IDs (`card-${p.irId}`) em cada card e mapear todas as imagens para `/assets/instruments/studio-v2/${p.irId}.jpg` com dimensão explícita `width="1280" height="720"`, `loading="lazy"`, `decoding="async"`, removendo classes de compensação de recorte vertical antigas (`scaleClassByAsset`).
     - Atualizar chips técnicos dos cards para exibir `WAV 24-bit`, `AM4Data (Tank-B)`, `NAM` e `Entrega imediata`.
     - Remover `.ir-test-support-note` de todos os 20 cards; manter ordem estrita no `.tb-card-footer`: `priceHtml` → `.buy-btn` (`Comprar agora`, primário) → `.try-ir-btn` (`🎸 Testar meu baixo grátis`, secundário).
     - Substituir `openIRTestSupport` para abrir um `<dialog id="irWhatsAppTestDialog" closedby="any">` único na página, populado dinamicamente com `textContent` seguro (nome do IR escolhido, passo a passo `clipe 📎 → Documento`, mensagem sugerida copiável citando o IR e CTA `.tb-whatsapp-direct` `"Abrir WhatsApp e enviar áudio"` para `https://wa.me/message/3QND546Y75L3M1` mantendo eventos GA4 `ir_test_whatsapp_open` e `generate_lead`), mais fallback Safari de light-dismiss e limpeza `returnValue = ''` no `close`.
     - Alinhar `Combo Black Friday 1` (`Fender American Ultra` → `Fender Ultra 2 IR`) em `store.js` e `cart-core.js`.
  2. Em `public/js/cart-ui.js`:
     - Inserir `.add-to-cart-btn` logo após `.buy-btn` dentro do `.tb-card-footer` para manter ordem uniforme em 100% dos 20 cards: `Comprar agora` → `+ Adicionar ao carrinho` → `Testar meu baixo grátis`.
- **Verificação:**
  ```bash
  node --test tests/cart-core.test.mjs tests/cart-ui.test.mjs tests/browser-ir-demo.test.mjs tests/full-ads-ga4-tracking.test.mjs
  ```
- **Expected:** 100% dos testes unitários de carrinho, tracking e demo local passando com exit code `0`.

---

### Task 4: Adequar `public/index.html` e sincronizar `index.html` (P0, P1, P2 & Modern Web Guidance)
- **Arquivos:**
  - Modificar: `public/index.html`
  - Sincronizar: `index.html` (cópia idêntica de `public/index.html`)
- **Ação:**
  1. Atualizar `#tbBfBar` (`🔥 BLACK FRIDAY ATÉ 06/12/2026` — `Combos exclusivos com até 40% OFF`) e `#combos-vitrine` (`🔥 BLACK FRIDAY ATÉ 06/12/2026 • COMBOS EXCLUSIVOS`, subtítulo com encerramento `06/12/2026` e aviso exato de juros da operadora no parcelamento em 12x).
  2. Atualizar JSON-LD `FAQPage`, `.devices-strip` e `#faq` removendo `Zoom B1 Four / B3n` e padronizando `Zoom B6`, `Mooer GE150 / GE200 / GE250 / GE300`, `Boss GT-1000 / GT-1000CORE / GX-100`; atualizar FAQ de formatos para explicitar `WAV 24-bit`, `AM4Data (Tank-B)` e `NAM`.
  3. Remover totalmente do DOM `.ab-player-box`, `#heroAbAudio`, `<script>` morto do player A/B, link oculto de WhatsApp no hero (`display:none`), `<span style="display:none">Teste grátis...</span>` no `#conversionTrust` e o bloco comentado `#tbSalesVideoAnterior`; remover CSS obsoleto (`.ab-player-box`, `.video-btn`, e retirar o `display:none` de `.try-ir-btn`).
  4. Renomear `Vídeos` para `Demonstração` nos menus desktop e mobile apontando para `#video-demo`; remodelar `#video-demo` com subtítulo (`Music Man, MTD e Fender 78 • Recomendamos fones de ouvido`), grid responsivo de 2 colunas no desktop (`>= 1024px`) listando os 3 IRs com links `#card-music-man`, `#card-mtd`, `#card-fender-1978` + CTA `#produtos` e botão `#openHeroTestModalBtn` (`Testar meu baixo grátis`), e botão `.tb-sales-video-play` compacto posicionado sem cobrir o texto central `IR MTD` na capa.
  5. Atualizar `#heroStageCard` e `topBasses` para exibir `#1 MAIS VENDIDO` (`Fender Ultra 2 IR` com `/assets/instruments/studio-v2/fender-ultra-2.jpg` e `fetchpriority="high"`) seguido de `#2 Sadowsky Metroline` e `#3 Yamaha TRB JP2` em `studio-v2/*.jpg`; atualizar CSS `.tb-instrument-photo` para `aspect-ratio: 16 / 9; height: auto;` e `.gear-bass` para enquadrar perfeitamente 16:9 sem distorção.
  6. Adicionar transcrições semânticas HTML em `#feedbacks-reais` mantendo a pilha visual interativa e aplicando `overscroll-behavior: contain` / light-dismiss completo nos modais `<dialog>` nativos (`#tbFeedbackDialog`, `#tbCartDialog`, `#irWhatsAppTestDialog`).
  7. Atualizar `<footer>`: bloco de identificação oficial com placeholders (`Razão Social`, `CNPJ`, `Endereço`, `E-mail de suporte`), links `Política de Devolução e Reembolso`, `Política de Privacidade` (`/politica-de-privacidade/`) e `Termos de Uso` (`/termos-de-uso/`), e ajustar `Aviso Legal` (*"no vídeo"* no singular + formatos reais).
  8. Copiar `public/index.html` para `index.html`.
- **Verificação:**
  ```bash
  cmp -s public/index.html index.html && echo "PARITY_OK" && node --test tests/whatsapp-handoff.test.mjs tests/conversion-preview.test.mjs tests/site-audit-fixes-and-ui.test.mjs
  ```
- **Expected:** `PARITY_OK` e todos os testes de UI e handoff passando sem falhas.

---

### Task 5: Criar páginas legais (`/politica-de-privacidade/`, `/termos-de-uso/`), atualizar páginas SEO e geradores
- **Arquivos:**
  - Criar: `public/politica-de-privacidade/index.html`
  - Criar: `public/termos-de-uso/index.html`
  - Modificar: `public/como-instalar-ir-na-tank-b/index.html`, `public/ir-para-baixo/index.html`, `public/politica-de-devolucao/index.html`, `public/sitemap.xml`
  - Modificar e executar: `tools/generate-seo-pages.mjs`, `tools/generate-google-shopping-feed.mjs`
- **Ação:**
  1. Criar `public/politica-de-privacidade/index.html` (LGPD completo) e `public/termos-de-uso/index.html` seguindo o layout de `/politica-de-devolucao/` com placeholders `[PREENCHER ...]`, links cruzados do rodapé e tag Google (`G-FNRVG1V5MC` + `AW-18480330357`).
  2. Enriquecer `public/como-instalar-ir-na-tank-b/index.html` com tutorial passo a passo real (`M-EFCS no celular via Bluetooth`, `CubeSuite no PC via USB`, seleção de slot e prevenção de clipagem) para que a promessa do FAQ da Home seja fiel, além de remover `Zoom B1 Four / B3n` / `Zoom` genérico e atualizar os 4 cards para `studio-v2/*.jpg`.
  3. Atualizar `tools/generate-seo-pages.mjs` e `tools/generate-google-shopping-feed.mjs` (imagens `studio-v2/*.jpg`, pedaleiras corrigidas sem Zoom B1 Four/B3n, inclusão de `AM4Data` e `NAM`) e executá-los para regenerar as 20 páginas `/ir/*/index.html` e `public/google-shopping-feed.xml`; atualizar `Zoom` genérico em `public/ir-para-baixo/index.html` e incluir rotas legais em `public/sitemap.xml`.
- **Verificação:**
  ```bash
  node tools/generate-seo-pages.mjs && node tools/generate-google-shopping-feed.mjs && node --test tests/site-spec-compliance.test.mjs tests/google-shopping-feed.test.mjs tests/catalog-parity.test.mjs
  ```
- **Expected:** Geradores concluem sem erro e `tests/site-spec-compliance.test.mjs`, `google-shopping-feed.test.mjs` e `catalog-parity.test.mjs` passam em estado **GREEN**.

---

### Task 6: Verificação completa, preview local visual desktop/mobile e exibição ao usuário
- **Arquivos:** Somente leitura/execução de verificação (`tests/*.test.mjs`, servidor HTTP local e navegador headless).
- **Ação:**
  1. Executar auditoria completa de testes e checagem de links/assets locais.
  2. Subir servidor local na porta `4173` apontando para `public/` e inspecionar com o subagente `browser` (`desktop 1440×900` e `mobile 390×844`): Hero stage `#1 Fender Ultra 2`, barra Black Friday `06/12/2026`, feedbacks transcritos, seção de vídeo em 2 colunas + Play reposicionado, cards com novas imagens `studio-v2` e ordem unificada, modal único `Testar meu baixo grátis` aberto, seção de combos com novo texto PIX/12x + data `06/12/2026`, rodapé completo e novas rotas `/politica-de-privacidade/`, `/termos-de-uso/`, `/como-instalar-ir-na-tank-b/`.
  3. Exibir screenshots e folha de contato das 20 novas imagens ao usuário para revisão final **antes** de qualquer commit/push/deploy para Netlify.
- **Verificação:**
  ```bash
  node --test tests/site-spec-compliance.test.mjs tests/conversion-preview.test.mjs tests/site-audit-fixes-and-ui.test.mjs tests/whatsapp-handoff.test.mjs tests/catalog-parity.test.mjs tests/cart-core.test.mjs tests/cart-ui.test.mjs tests/cart-catalog-and-db.test.mjs tests/browser-ir-demo.test.mjs tests/google-shopping-feed.test.mjs tests/full-ads-ga4-tracking.test.mjs tests/cakto-ga4.test.mjs tests/cakto-webhook-cart.test.mjs tests/create-cart-checkout.test.mjs tests/security-headers-and-functions.test.mjs
  ```
- **Expected:** Todos os testes executados passam 100% sem falhas; captura visual confirmada sem erros de console ou assets quebrados.
