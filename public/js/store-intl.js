/* TB-BASS IR International Storefront + USD Custom Bundle Cart (/en/ and /es/) */
(() => {
  const LOCALE =
    window.TB_INTL_LOCALE === "es"
      ? "es"
      : window.TB_INTL_LOCALE === "pt-pt"
        ? "pt-pt"
        : "en";
  const core = window.TBBassCartCoreUSD;
  if (!core) return;

  const I18N = {
    en: {
      individualPrice: "INDIVIDUAL PRICE",
      bundleTier: "Bundle of 4+",
      bundleAdd: "+ Add to bundle",
      bundleAdded: "✓ Added to bundle",
      toneLabels: { vintage: "Vintage", modern: "Modern", hifi: "Hi-Fi", punch: "Punch / Slap" },
      buyNow: "Buy now",
      watchVideo: "Hear the transformation",
      watchVideoAria: (name) => `Hear the transformation for ${name}`,
      addToCart: "+ Add to Cart",
      inCart: "✓ In Cart",
      removeAria: (name) => `Remove ${name} from cart`,
      specs: ["WAV 24-bit", "AM4Data", "NAM", "Immediate IR"],
      badgePrefix: "Best Seller",
      countText: (n, total) => (n === total ? `Showing all ${total} bass tones` : `Showing ${n} of ${total} bass tones`),
      modalKicker: "RECALIBRATED TONE • 10S",
      modalClose: "Close video",
      modalCompare: "Compare tones on the same groove",
      modalSelectAria: "Select another IR to compare in video",
      modalPrev: "← Previous",
      modalNext: "Next →",
      modalHint: "Switching keeps the exact timestamp of the groove for direct A/B comparison.",
      modalBuy: "Buy Now",
      modalInstant: "Instant WAV 24-bit delivery • AM4Data & NAM in 14 days",
      cartAria: (n) => `Open cart (${n} item${n === 1 ? "" : "s"})`,
      cartEmpty: "Your cart is empty. Add any 2+ IRs to unlock automatic bundle savings.",
      cartDiscountLabel: (pct) => (pct > 0 ? `Bundle discount (${pct}% OFF)` : "Bundle discount"),
      mysteryCard: "🎁 + 1 Free Mystery IR (unlocks in 14 days)",
      mysteryCartLabel: "Mystery IR (bonus gift)",
      mysteryCartValue: "Free • 14 days",
      meterStatus: (n, pct, missing) => {
        if (n === 0) return "Your bundle: 0 of 4 IRs • Choose 2 IRs for 10% OFF, 3 IRs for 20% OFF, or 4+ IRs for 30% OFF your total.";
        if (n === 1) return "1 IR in bundle • Add +1 IR to unlock 10% OFF";
        if (n === 2) return `2 IRs in bundle (${pct}% OFF active) • Add +1 IR for 20% OFF`;
        if (n === 3) return `3 IRs in bundle (${pct}% OFF active) • Add +${missing} IR for 30% OFF`;
        return `${n} IRs in bundle • Maximum ${pct}% OFF unlocked!`;
      },
      meterSaving: (amt) => `Current savings: ${core.formatUSD(amt)}`,
      stickySummary: (n, pct) => {
        if (n === 1) return "1 IR in bundle • Add +1 for 10% OFF";
        if (pct > 0) return `${n} IRs in bundle • ${pct}% OFF applied`;
        return `${n} IRs in bundle`;
      },
      checkoutBtn: "Proceed to USD Checkout",
      checkoutLoading: "Generating USD checkout...",
      checkoutPreviewErr: "Multi-IR USD checkout activates once published on Netlify with your USD Cakto keys. Single-IR Buy Now links are already live.",
      checkoutErr: "Could not start USD checkout right now. Please try again or buy items individually.",
      descriptions: {
        "fender-ultra-2": "Clean, warm, and balanced tone with studio definition.",
        "sadowsky-metroline": "Classic, smooth, and musical jazz bass tone.",
        "trb-jp2": "Modern Japanese signature. Tight lows, fast attack, and balanced mids for stage and studio.",
        "sadowsky-m5": "Full low end, polished mids, and premium articulation.",
        "bass-mods": "Tight lows, rapid transient attack, and modern presence.",
        "mtd": "Boutique luthier tone with extreme dynamics and organic mids.",
        "music-man": "Aggressive punch, crisp slap snap, and unmistakable mix presence.",
        "fodera": "Boutique bass benchmark. Deep lows, 3D mids, and studio-grade clarity.",
        "fender-1978": "True vintage soul: round lows, organic mids, and classic sparkle for groove, funk, rock, and worship.",
        "gl-l2500": "American punch and authority: firm lows, biting mids, and crisp articulation without mud.",
        "kubicki-ex-factor": "Focused attack, forward mids, and articulate modern response.",
        "fender-american-elite-2018": "Modern Jazz Bass with solid low end, detailed mids, and controlled top-end.",
        "fodera-elite-dlx": "High-definition boutique voice with deep lows, 3D mids, and refined balance.",
        "mtd-kingston-zx": "Modern feel with firm lows, lively mids, and fast response for live and recording.",
        "lakland-ss44-75": "American boutique punch with crystalline slap and vivid mids.",
        "sadowsky-nyc": "New York flagship with deep lows and shimmering clarity.",
        "swing": "Vintage character with soft lows, woody mids, and dynamic warmth for jazz, soul, and grooves.",
        "mayones": "European flagship offering deep headroom and studio-ready articulation.",
        "warwick-corvette": "Growling mids with metallic attack and punch.",
        "ken-smith": "Hi-Fi clarity, ultra-high definition, and singing sustain."
      }
    },
    es: {
      individualPrice: "PRECIO INDIVIDUAL",
      bundleTier: "En el pack de 4+",
      bundleAdd: "+ Añadir al pack",
      bundleAdded: "✓ Añadido al pack",
      toneLabels: { vintage: "Vintage", modern: "Moderno", hifi: "Hi-Fi", punch: "Punch / Slap" },
      buyNow: "Comprar ahora",
      watchVideo: "Escucha la transformación",
      watchVideoAria: (name) => `Escucha la transformación de ${name}`,
      addToCart: "+ Añadir al carrito",
      inCart: "✓ En el carrito",
      removeAria: (name) => `Quitar ${name} del carrito`,
      specs: ["WAV 24-bit", "AM4Data", "NAM", "IR Inmediato"],
      badgePrefix: "Más Vendido",
      countText: (n, total) => (n === total ? `Mostrando los ${total} timbres de bajo` : `Mostrando ${n} de ${total} timbres`),
      modalKicker: "TIMBRE RECALIBRADO • 10S",
      modalClose: "Cerrar video",
      modalCompare: "Comparar timbres en el mismo groove",
      modalSelectAria: "Seleccionar otro IR para comparar en video",
      modalPrev: "← Anterior",
      modalNext: "Siguiente →",
      modalHint: "Al cambiar se mantiene el segundo exacto del groove para comparación A/B directa.",
      modalBuy: "Comprar Ahora",
      modalInstant: "Entrega inmediata WAV 24-bit • AM4Data y NAM en 14 días",
      cartAria: (n) => `Abrir carrito (${n} artículo${n === 1 ? "" : "s"})`,
      cartEmpty: "Tu carrito está vacío. Agrega 2 o más IRs para activar descuentos progresivos.",
      cartDiscountLabel: (pct) => (pct > 0 ? `Descuento por pack (${pct}% OFF)` : "Descuento por pack"),
      mysteryCard: "🎁 + 1 IR misterioso gratis (disponible en 14 días)",
      mysteryCartLabel: "IR misterioso (regalo)",
      mysteryCartValue: "Gratis • 14 días",
      meterStatus: (n, pct, missing) => {
        if (n === 0) return "Tu pack: 0 de 4 IRs • Elige 2 IRs y obtén 10%, 3 IRs y obtén 20%, o 4+ IRs y obtén 30% de descuento en el total.";
        if (n === 1) return "1 IR en tu pack • Agrega +1 IR para liberar 10% OFF";
        if (n === 2) return `2 IRs en tu pack (${pct}% OFF activo) • Agrega +1 IR para 20% OFF`;
        if (n === 3) return `3 IRs en tu pack (${pct}% OFF activo) • Agrega +${missing} IR para 30% OFF`;
        return `${n} IRs en tu pack • ¡Descuento máximo de ${pct}% OFF activo!`;
      },
      meterSaving: (amt) => `Ahorro actual: ${core.formatUSD(amt)}`,
      stickySummary: (n, pct) => {
        if (n === 1) return "1 IR en tu pack • Agrega +1 para 10% OFF";
        if (pct > 0) return `${n} IRs en tu pack • ${pct}% OFF aplicado`;
        return `${n} IRs en tu pack`;
      },
      checkoutBtn: "Finalizar Pedido en USD",
      checkoutLoading: "Generando checkout en USD...",
      checkoutPreviewErr: "El checkout multi-IR en USD se activa al publicar en Netlify con las claves USD de Cakto. Los enlaces individuales ya funcionan.",
      checkoutErr: "No fue posible iniciar el checkout en USD. Intenta de nuevo o compra individualmente.",
      descriptions: {
        "fender-ultra-2": "Timbre limpio, cálido y equilibrado con definición de estudio.",
        "sadowsky-metroline": "Timbre clásico, suave y musical de Jazz Bass.",
        "trb-jp2": "Firma japonesa moderna. Graves firmes, ataque rápido y medios equilibrados para escenario y estudio.",
        "sadowsky-m5": "Graves llenos, medios pulidos y definición premium.",
        "bass-mods": "Graves definidos, ataque rápido y presencia moderna.",
        "mtd": "Bajo de luthier boutique con dinámica extrema y medios orgánicos.",
        "music-man": "Punch agresivo, slap definido y presencia sobresaliente en la mezcla.",
        "fodera": "Referencia absoluta en bajo boutique. Graves profundos, medios 3D y claridad de estudio.",
        "fender-1978": "Vintage real: graves redondos, medios orgánicos y brillo clásico para groove, funk, rock y worship.",
        "gl-l2500": "Punch americano: graves firmes, medios con carácter y definición total sin emborronar.",
        "kubicki-ex-factor": "Ataque enfocado, medios presentes y respuesta moderna articulada.",
        "fender-american-elite-2018": "Jazz Bass moderno con graves sólidos, medios detallados y brillo controlado.",
        "fodera-elite-dlx": "Boutique de alta definición con graves profundos, medios 3D y respuesta refinada.",
        "mtd-kingston-zx": "Respuesta moderna con graves firmes, medios vivos y ataque veloz para vivo y estudio.",
        "lakland-ss44-75": "Boutique americano con punch brutal, slap cristalino y medios vivos.",
        "sadowsky-nyc": "Insignia neoyorquina con graves profundos y brillo cristalino.",
        "swing": "Carácter vintage con graves suaves, medios con cuerpo y dinámica cálida para jazz, soul y groove.",
        "mayones": "Insignia europea con gran profundidad y articulación profesional.",
        "warwick-corvette": "Medios con cuerpo, ataque metálico y pegada.",
        "ken-smith": "Respuesta hi-fi, ultra definición y sustain perfecto."
      }
    },
    "pt-pt": {
      individualPrice: "PREÇO INDIVIDUAL",
      bundleTier: "No pack de 4+",
      bundleAdd: "+ Adicionar ao pack",
      bundleAdded: "✓ Adicionado ao pack",
      toneLabels: { vintage: "Vintage", modern: "Moderno", hifi: "Hi-Fi", punch: "Punch / Slap" },
      buyNow: "Comprar agora",
      watchVideo: "Ouve a transformação",
      watchVideoAria: (name) => `Ouve a transformação de ${name}`,
      addToCart: "+ Adicionar ao carrinho",
      inCart: "✓ No carrinho",
      removeAria: (name) => `Remover ${name} do carrinho`,
      specs: ["WAV 24-bit", "AM4Data", "NAM", "IR Imediato"],
      badgePrefix: "Mais Vendido",
      countText: (n, total) => (n === total ? `A mostrar os ${total} timbres de baixo` : `A mostrar ${n} de ${total} timbres`),
      modalKicker: "TIMBRE RECALIBRADO • 10S",
      modalClose: "Fechar vídeo",
      modalCompare: "Comparar timbres no mesmo groove",
      modalSelectAria: "Selecionar outro IR para comparar em vídeo",
      modalPrev: "← Anterior",
      modalNext: "Seguinte →",
      modalHint: "Ao trocar mantém o segundo exato do groove para comparação A/B direta.",
      modalBuy: "Comprar Agora",
      modalInstant: "Entrega imediata WAV 24-bit • AM4Data e NAM em 14 dias",
      cartAria: (n) => `Abrir carrinho (${n} artigo${n === 1 ? "" : "s"})`,
      cartEmpty: "O teu carrinho está vazio. Adiciona 2 ou mais IRs para desbloquear descontos automáticos.",
      cartDiscountLabel: (pct) => (pct > 0 ? `Desconto de pack (${pct}% OFF)` : "Desconto de pack"),
      mysteryCard: "🎁 + 1 IR misterioso grátis (desbloqueado em 14 dias)",
      mysteryCartLabel: "IR misterioso (brinde)",
      mysteryCartValue: "Grátis • 14 dias",
      meterStatus: (n, pct, missing) => {
        if (n === 0) return "O teu pack: 0 de 4 IRs • Escolhe 2 IRs e ganha 10%, 3 IRs e ganha 20%, ou 4+ IRs e ganha 30% de desconto no total.";
        if (n === 1) return "1 IR no teu pack • Adiciona +1 IR para desbloquear 10% OFF";
        if (n === 2) return `2 IRs no teu pack (${pct}% OFF ativo) • Adiciona +1 IR para 20% OFF`;
        if (n === 3) return `3 IRs no teu pack (${pct}% OFF ativo) • Adiciona +${missing} IR para 30% OFF`;
        return `${n} IRs no teu pack • Desconto máximo de ${pct}% OFF ativo!`;
      },
      meterSaving: (amt) => `Poupança atual: ${core.formatUSD(amt)}`,
      stickySummary: (n, pct) => {
        if (n === 1) return "1 IR no pack • +1 para 10% OFF";
        if (pct > 0) return `${n} IRs no pack • ${pct}% OFF aplicado`;
        return `${n} IRs no pack`;
      },
      checkoutBtn: "Finalizar Pedido em USD",
      checkoutLoading: "A gerar checkout em USD...",
      checkoutPreviewErr: "O checkout multi-IR em USD fica ativo assim que publicarmos no Netlify com as chaves USD da Cakto. Os links individuais já funcionam.",
      checkoutErr: "Não foi possível iniciar o checkout em USD. Tenta novamente ou compra individualmente.",
      descriptions: {
        "fender-ultra-2": "Timbre limpo, quente e equilibrado com definição de estúdio.",
        "sadowsky-metroline": "Timbre clássico, suave e musical de Jazz Bass.",
        "trb-jp2": "Assinatura japonesa moderna. Graves firmes, ataque rápido e médios equilibrados para palco e estúdio.",
        "sadowsky-m5": "Graves cheios, médios polidos e articulação premium.",
        "bass-mods": "Graves definidos, ataque rápido e presença moderna.",
        "mtd": "Baixo boutique de luthier com dinâmica extrema e médios orgânicos.",
        "music-man": "Punch agressivo, slap definido e presença inconfundível na mistura.",
        "fodera": "Referência em baixo boutique. Graves profundos, médios 3D e clareza de estúdio.",
        "fender-1978": "Alma vintage real: graves redondos, médios orgânicos e brilho clássico para groove, funk, rock e worship.",
        "gl-l2500": "Punch americano: graves firmes, médios mordentes e articulação nítida sem embolar.",
        "kubicki-ex-factor": "Ataque focado, médios presentes e resposta moderna articulada.",
        "fender-american-elite-2018": "Jazz Bass moderno com graves sólidos, médios detalhados e brilho controlado.",
        "fodera-elite-dlx": "Boutique de alta definição com graves profundos, médios 3D e resposta refinada.",
        "mtd-kingston-zx": "Resposta moderna com graves firmes, médios vivos e ataque veloz ao vivo e em estúdio.",
        "lakland-ss44-75": "Boutique americano com punch sólido, slap cristalino e médios vivos.",
        "sadowsky-nyc": "Referência nova-iorquina com graves profundos e brilho cristalino.",
        "swing": "Carácter vintage com graves suaves, médios amadeirados e dinâmica quente para jazz, soul e groove.",
        "mayones": "Referência europeia com grande profundidade e articulação profissional.",
        "warwick-corvette": "Médios encorpados, ataque metálico e muita pegada.",
        "ken-smith": "Clareza Hi-Fi, ultra definição e sustain prolongado."
      }
    }
  }[LOCALE];

  const PRODUCTS_USD = core.IR_CATALOG_ITEMS_USD;
  const BEST_SELLERS_4 = ["fender-ultra-2", "sadowsky-metroline", "trb-jp2", "sadowsky-m5"];
  const VIDEO_POSTER = "/videos/ir/poster.jpg";
  let cartIds = core.loadCart();
  let activeVideoIrId = null;

  function toneProfileForProduct(nome) {
    const value = String(nome || "").toLowerCase();
    if (/fender 1978|sadowsky metroline|lakland|swing/.test(value)) return "vintage";
    if (/fodera|ken smith|mtd 535|fender american elite/.test(value)) return "hifi";
    if (/music man|g&l|l-2500|warwick|kubicki/.test(value)) return "punch";
    return "modern";
  }

  function normalizeText(value) {
    return String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
  }

  function escapeAttr(value) {
    return String(value || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function trackEvent(eventName, payload) {
    if (typeof window.gtag === "function") {
      window.gtag("event", eventName, payload);
    }
  }

  function productGA4(product) {
    return {
      item_id: product.irId,
      item_name: product.nome,
      currency: "USD",
      price: product.preco,
      value: product.preco,
      items: [{ item_id: product.irId, item_name: product.nome, currency: "USD", price: product.preco }]
    };
  }

  const fx = window.TBBassCurrencyEstimateUSD || null;
  let activeCurrency = null;
  let activeCountryCode = null;

  function estCompact(usdAmount) {
    return fx && activeCurrency ? fx.formatEstimate(usdAmount, activeCurrency, LOCALE) : "";
  }

  function estLabel(usdAmount) {
    return fx && activeCurrency ? fx.formatEstimateLabel(usdAmount, activeCurrency, LOCALE) : "";
  }

  function estSuffix(usdAmount) {
    const text = estCompact(usdAmount);
    return text ? ` (${text})` : "";
  }

  function photoSrcFor(irId) {
    return irId === "sadowsky-nyc"
      ? `/assets/instruments/studio-v2/${irId}.jpg?v=20261130-full`
      : `/assets/instruments/studio-v2/${irId}.jpg`;
  }

  function renderCards() {
    const grid = document.getElementById("produtos");
    if (!grid) return;

    grid.innerHTML = "";
    PRODUCTS_USD.forEach((p) => {
      const toneKey = toneProfileForProduct(p.nome);
      const toneLabel = I18N.toneLabels[toneKey] || "";
      const desc = I18N.descriptions[p.irId] || "";
      const badgeText = p.rank ? `🔥 ${I18N.badgePrefix} • #${p.rank}` : "";

      const card = document.createElement("article");
      card.className = "card";
      card.id = `card-${p.irId}`;
      card.dataset.itemId = p.irId;
      card.dataset.itemName = p.nome;
      card.dataset.price = String(p.preco);
      card.dataset.toneProfile = toneKey;
      card.dataset.search = `${p.nome} ${desc} ${toneLabel}`;

      const topRow = `<div class="tb-card-top-row">${badgeText ? `<span class="badge">${badgeText}</span>` : `<span></span>`}<span class="tb-tone-tag tb-tone-${toneKey}">${toneLabel}</span></div>`;
      const specsRow = `<div class="tb-card-specs">${I18N.specs.map((s) => `<span>${s}</span>`).join("")}</div>`;

      card.innerHTML = `
        <div class="tb-card-media" data-ir-id="${escapeAttr(p.irId)}">
          <img class="tb-card-photo" src="${photoSrcFor(p.irId)}" alt="${escapeAttr(p.nome)}" loading="lazy" decoding="async" width="640" height="480">
        </div>
        <div class="tb-card-body">
          ${topRow}
          <h3>${escapeAttr(p.nome)}</h3>
          <p class="tb-card-desc">${escapeAttr(desc)}</p>
          ${specsRow}
        </div>
        <div class="tb-card-footer">
          <button type="button" class="tb-card-video-btn" data-video-ir="${escapeAttr(p.irId)}" aria-label="${escapeAttr(I18N.watchVideoAria(p.nome))}">
              <span class="tb-card-video-btn-icon" aria-hidden="true"></span>
              <span>${escapeAttr(I18N.watchVideo)}</span>
            </button>
          <div class="tb-price-stack">
            <div class="tb-conv-price-main"><span class="tb-conv-price-label">${escapeAttr(I18N.individualPrice)}</span><span class="tb-price-current">${core.formatUSD(p.preco)}</span>
            <span class="tb-price-est"${activeCurrency ? "" : " hidden"}>${escapeAttr(estLabel(p.preco))}</span></div>
            <div class="tb-conv-price-note"><span>${escapeAttr(I18N.bundleTier)}</span><b>${core.resolveDiscountPercent(4)}% OFF</b></div>
          </div>
          <p class="tb-mystery-note">${escapeAttr(I18N.mysteryCard)}</p>
          <div class="tb-card-actions">

            <button type="button" class="add-to-cart-btn" data-cart-ir="${escapeAttr(p.irId)}" aria-pressed="false">${escapeAttr(I18N.bundleAdd)}</button>
            <a class="buy-btn tb-intl-buy-btn" href="${escapeAttr(p.link)}" target="_blank" rel="noopener noreferrer" data-buy-ir="${escapeAttr(p.irId)}">${escapeAttr(I18N.buyNow)}</a>
          </div>
        </div>
      `;

      grid.appendChild(card);
    });
  }

  function applyCatalogFilters() {
    const activeBtn = document.querySelector("[data-tone-filter][aria-pressed='true']");
    const filter = activeBtn?.dataset?.toneFilter || "all";
    const searchInput = document.getElementById("catalogSearch");
    const query = normalizeText(searchInput?.value || "");
    const cards = Array.from(document.querySelectorAll("#produtos [data-tone-profile]"));
    let visibleCount = 0;

    cards.forEach((card) => {
      const matchesTone = filter === "all" || card.dataset.toneProfile === filter;
      const matchesQuery = !query || normalizeText(card.dataset.search).includes(query);
      const visible = matchesTone && matchesQuery;
      card.hidden = !visible;
      card.style.display = visible ? "" : "none";
      if (visible) visibleCount += 1;
    });

    const countEl = document.getElementById("catalogCount");
    if (countEl) countEl.textContent = I18N.countText(visibleCount, cards.length);
    const emptyEl = document.getElementById("catalogEmptyState");
    if (emptyEl) emptyEl.hidden = visibleCount > 0;
  }

  function toggleCartItem(irId) {
    const exists = cartIds.includes(irId);
    cartIds = exists ? cartIds.filter((id) => id !== irId) : [...cartIds, irId];
    cartIds = core.saveCart(cartIds);
    const product = PRODUCTS_USD.find((p) => p.irId === irId);
    if (product && !exists) trackEvent("add_to_cart", productGA4(product));
    syncCartUI();
  }

  function openCartDialog() {
    const dlg = document.getElementById("tbCartDialog");
    if (!dlg) return;
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }

  function syncCartUI() {
    const quote = core.calculateUsdCartPricing(cartIds);
    const inSet = new Set(quote.itemIds);

    const headerBtn = document.getElementById("tbCartHeaderBtn");
    const badge = document.getElementById("tbCartCount");
    if (badge) badge.textContent = String(quote.count);
    if (headerBtn) headerBtn.setAttribute("aria-label", I18N.cartAria(quote.count));

    document.querySelectorAll("[data-cart-ir]").forEach((btn) => {
      const added = inSet.has(btn.dataset.cartIr);
      btn.classList.toggle("is-added", added);
      btn.setAttribute("aria-pressed", String(added));
      btn.textContent = added ? I18N.bundleAdded : I18N.bundleAdd;
    });

    const modalCartBtn = document.getElementById("tbVideoModalCartBtn");
    if (modalCartBtn && activeVideoIrId) {
      const added = inSet.has(activeVideoIrId);
      modalCartBtn.classList.toggle("is-added", added);
      modalCartBtn.setAttribute("aria-pressed", String(added));
      modalCartBtn.textContent = added ? I18N.inCart : I18N.addToCart;
    }

    const missing = Math.max(0, 4 - quote.count);
    const meterStatus = document.getElementById("tbKitMeterStatus");
    const meterSaving = document.getElementById("tbKitMeterSaving");
    const meterProgress = document.getElementById("tbKitProgress");
    if (meterStatus) meterStatus.textContent = I18N.meterStatus(quote.count, quote.discountPercent, missing);
    if (meterSaving) meterSaving.textContent = `${I18N.meterSaving(quote.discountAmount)}${quote.discountAmount > 0 ? estSuffix(quote.discountAmount) : ""}`;
    if (meterProgress) meterProgress.value = Math.min(4, quote.count);

    document.querySelectorAll("#tbKitTierGrid .kit-tier-card").forEach((card) => {
      const tier = Number(card.dataset.tier);
      const isCurrent = (tier === 2 && quote.count === 2) || (tier === 3 && quote.count === 3) || (tier === 4 && quote.count >= 4);
      card.classList.toggle("is-active", isCurrent);
    });

    const listEl = document.getElementById("tbCartItems");
    if (listEl) {
      if (quote.count === 0) {
        listEl.innerHTML = `<li class="tb-cart-empty">${escapeAttr(I18N.cartEmpty)}</li>`;
      } else {
        listEl.innerHTML = quote.items.map((item) => `
          <li class="tb-cart-item">
            <div>
              <strong>${escapeAttr(item.nome)}</strong>
              <span>${core.formatUSD(item.preco)}${escapeAttr(estSuffix(item.preco))}</span>
            </div>
            <button type="button" class="tb-cart-remove-btn" data-cart-remove="${escapeAttr(item.irId)}" aria-label="${escapeAttr(I18N.removeAria(item.nome))}">×</button>
          </li>
        `).join("");
      }
    }

    const hintEl = document.getElementById("tbCartHint");
    const dlgProgress = document.getElementById("tbCartProgress");
    if (hintEl) hintEl.textContent = I18N.meterStatus(quote.count, quote.discountPercent, missing);
    if (dlgProgress) dlgProgress.value = Math.min(4, quote.count);

    const subEl = document.getElementById("tbCartSubtotal");
    const discLabelEl = document.getElementById("tbCartDiscountLabel");
    const discEl = document.getElementById("tbCartDiscount");
    const bonusRowEl = document.getElementById("tbCartBonusRow");
    const bonusLabelEl = document.getElementById("tbCartBonusLabel");
    const bonusValueEl = document.getElementById("tbCartBonusValue");
    const totalEl = document.getElementById("tbCartTotal");
    const checkoutBtn = document.getElementById("tbCartCheckoutBtn");
    const clearBtn = document.getElementById("tbCartClearBtn");
    const errEl = document.getElementById("tbCartError");

    if (subEl) subEl.textContent = `${core.formatUSD(quote.subtotal)}${estSuffix(quote.subtotal)}`;
    if (discLabelEl) discLabelEl.textContent = I18N.cartDiscountLabel(quote.discountPercent);
    if (discEl) discEl.textContent = `-${core.formatUSD(quote.discountAmount)}${quote.discountAmount > 0 ? estSuffix(quote.discountAmount) : ""}`;
    if (bonusRowEl) bonusRowEl.hidden = quote.count === 0;
    if (bonusLabelEl) bonusLabelEl.textContent = quote.count >= 1 ? I18N.mysteryCartLabel : "";
    if (bonusValueEl) bonusValueEl.textContent = quote.count >= 1 ? I18N.mysteryCartValue : "";
    if (totalEl) totalEl.textContent = `${core.formatUSD(quote.finalTotal)}${estSuffix(quote.finalTotal)}`;
    if (checkoutBtn) {
      checkoutBtn.disabled = quote.count === 0;
      checkoutBtn.textContent = I18N.checkoutBtn;
    }
    if (clearBtn) clearBtn.hidden = quote.count === 0;
    if (errEl && quote.count === 0) errEl.textContent = "";

    const sticky = document.getElementById("tbCartStickyBar");
    const stickySum = document.getElementById("tbCartStickySummary");
    const stickyTotal = document.getElementById("tbCartStickyTotal");
    document.documentElement.classList.toggle("tb-has-cart-bar", quote.count > 0);
    if (sticky) sticky.hidden = quote.count === 0;
    if (stickySum) stickySum.textContent = I18N.stickySummary(quote.count, quote.discountPercent);
    if (stickyTotal) stickyTotal.textContent = `${core.formatUSD(quote.finalTotal)}${estSuffix(quote.finalTotal)}`;
  }

  function syncCurrencyEstimatesUI() {
    document.querySelectorAll("#produtos .card[data-price]").forEach((card) => {
      const estEl = card.querySelector(".tb-price-est");
      if (!estEl) return;
      const usdPrice = Number(card.dataset.price);
      const label = estLabel(usdPrice);
      estEl.textContent = label;
      estEl.hidden = !label;
    });

    const priceNote = document.querySelector(".tb-intl-price-note");
    if (priceNote && fx) {
      const noteHtml = typeof fx.getCountryNote === "function" && activeCountryCode
        ? fx.getCountryNote(activeCountryCode, LOCALE)
        : (activeCurrency ? fx.getBannerNote(activeCurrency, LOCALE) : "");
      if (noteHtml) priceNote.innerHTML = noteHtml;
    }

    const modalPrice = document.getElementById("tbVideoModalPrice");
    if (modalPrice && activeVideoIrId) {
      const current = PRODUCTS_USD.find((item) => item.irId === activeVideoIrId);
      if (current) modalPrice.textContent = `${core.formatUSD(current.preco)}${estSuffix(current.preco)}`;
    }

    syncCartUI();
  }

  function getConsent() {
    return window.TBBassConsent || null;
  }

  function decorateCheckoutUrl(rawUrl) {
    const consent = getConsent();
    if (!consent) return rawUrl;
    if (typeof consent.appendAllowedTracking === "function") {
      return consent.appendAllowedTracking(rawUrl, window.location.search);
    }
    return rawUrl;
  }

  function collectTracking() {
    const consent = getConsent();
    if (!consent) return {};
    if (typeof consent.collectAllowedTracking === "function") {
      return consent.collectAllowedTracking(window.location.search);
    }
    if (typeof consent.canTrackMarketing !== "function" || !consent.canTrackMarketing()) {
      return {};
    }
    const params = new URLSearchParams(window.location.search);
    const tracking = {};
    ["gclid", "gbraid", "wbraid", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "sck"].forEach((key) => {
      const val = params.get(key);
      if (val) tracking[key] = val.slice(0, 200);
    });
    return tracking;
  }

  async function runUsdCheckout() {
    const quote = core.calculateUsdCartPricing(cartIds);
    if (quote.count === 0) return;

    const errEl = document.getElementById("tbCartError");
    const checkoutBtn = document.getElementById("tbCartCheckoutBtn");
    if (errEl) errEl.textContent = "";

    if (quote.mode === "single" && quote.directCheckoutUrl) {
      trackEvent("begin_checkout", { currency: "USD", value: quote.finalTotal, items: quote.items.map((p) => ({ item_id: p.irId, item_name: p.nome, price: p.preco, currency: "USD" })) });
      window.open(decorateCheckoutUrl(quote.directCheckoutUrl), "_blank", "noopener,noreferrer");
      return;
    }

    if (checkoutBtn) {
      checkoutBtn.disabled = true;
      checkoutBtn.textContent = I18N.checkoutLoading;
    }

    try {
      const res = await fetch("/.netlify/functions/create-cart-checkout-usd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ irIds: quote.itemIds, tracking: collectTracking() })
      });
      if (!res.ok) {
        if (errEl) errEl.textContent = (res.status === 404 || res.status === 501 || res.status === 503) ? I18N.checkoutPreviewErr : I18N.checkoutErr;
        return;
      }
      const data = await res.json();
      if (data?.checkoutUrl) {
        trackEvent("begin_checkout", { currency: "USD", value: quote.finalTotal, items: quote.items.map((p) => ({ item_id: p.irId, item_name: p.nome, price: p.preco, currency: "USD" })) });
        window.location.href = data.checkoutUrl;
      } else if (errEl) {
        errEl.textContent = I18N.checkoutErr;
      }
    } catch (_err) {
      if (errEl) errEl.textContent = I18N.checkoutPreviewErr;
    } finally {
      if (checkoutBtn) {
        checkoutBtn.disabled = quote.count === 0;
        checkoutBtn.textContent = I18N.checkoutBtn;
      }
    }
  }

  function ensureVideoModal() {
    let dlg = document.getElementById("tbCardVideoDialog");
    if (dlg) return dlg;

    dlg = document.createElement("dialog");
    dlg.id = "tbCardVideoDialog";
    dlg.className = "tb-video-dialog";
    dlg.setAttribute("closedby", "any");
    dlg.setAttribute("aria-labelledby", "tbVideoModalTitle");

    const optionsHtml = PRODUCTS_USD.map(
      (p) => `<option value="${escapeAttr(p.irId)}">${escapeAttr(p.nome)} — ${core.formatUSD(p.preco)}</option>`
    ).join("");

    dlg.innerHTML = `
      <div class="tb-video-dialog-grid">
        <div class="tb-video-dialog-stage">
          <video id="tbCardVideoPlayer" controls playsinline preload="none" poster="${VIDEO_POSTER}" width="720" height="1280"></video>
        </div>
        <div class="tb-video-dialog-info">
          <div class="tb-video-dialog-head">
            <span class="tb-video-dialog-kicker">${escapeAttr(I18N.modalKicker)}</span>
            <button type="button" id="tbVideoModalClose" class="tb-video-dialog-close" aria-label="${escapeAttr(I18N.modalClose)}" autofocus>✕</button>
          </div>
          <div class="tb-video-dialog-title-wrap">
            <span id="tbVideoModalTone" class="tb-tone-tag"></span>
            <h2 id="tbVideoModalTitle"></h2>
          </div>
          <p id="tbVideoModalDesc" class="tb-video-dialog-desc"></p>
          <div class="tb-video-compare-box">
            <div class="tb-video-compare-top">
              <span>${escapeAttr(I18N.modalCompare)}</span>
              <span id="tbVideoModalCounter"></span>
            </div>
            <select id="tbCardVideoSelect" class="tb-video-select" aria-label="${escapeAttr(I18N.modalSelectAria)}">${optionsHtml}</select>
            <div class="tb-video-nav-row">
              <button type="button" id="tbVideoPrevBtn" class="tb-video-nav-btn">${escapeAttr(I18N.modalPrev)}</button>
              <button type="button" id="tbVideoNextBtn" class="tb-video-nav-btn">${escapeAttr(I18N.modalNext)}</button>
            </div>
            <p class="tb-video-compare-hint">${escapeAttr(I18N.modalHint)}</p>
          </div>
          <div class="tb-video-dialog-actions">
            <div id="tbVideoModalPrice" class="tb-video-dialog-price"></div>
            <a id="tbVideoModalBuyBtn" class="tb-video-dialog-buy" target="_blank" rel="noopener noreferrer">${escapeAttr(I18N.modalBuy)}</a>
            <button type="button" id="tbVideoModalCartBtn" class="tb-video-dialog-cart">${escapeAttr(I18N.addToCart)}</button>
            <p class="tb-intl-modal-note">${escapeAttr(I18N.modalInstant)}</p>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(dlg);

    const videoEl = dlg.querySelector("#tbCardVideoPlayer");
    videoEl?.addEventListener("play", () => {
      const fb = document.getElementById("tbFeedbackVideo");
      const sales = document.getElementById("tbSalesVideo");
      if (fb && !fb.paused) fb.pause();
      if (sales && !sales.paused) sales.pause();
    });
    dlg.querySelector("#tbVideoModalClose").addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => {
      if (videoEl && !videoEl.paused) videoEl.pause();
    });

    const stepProduct = (delta) => {
      const idx = Math.max(0, PRODUCTS_USD.findIndex((item) => item.irId === activeVideoIrId));
      const nextItem = PRODUCTS_USD[(idx + delta + PRODUCTS_USD.length) % PRODUCTS_USD.length];
      if (nextItem) loadVideoProduct(nextItem.irId, false);
    };

    dlg.querySelector("#tbVideoPrevBtn").addEventListener("click", () => stepProduct(-1));
    dlg.querySelector("#tbVideoNextBtn").addEventListener("click", () => stepProduct(1));
    dlg.querySelector("#tbCardVideoSelect").addEventListener("change", (e) => {
      if (e.target.value) loadVideoProduct(e.target.value, false);
    });
    dlg.querySelector("#tbVideoModalBuyBtn").addEventListener("click", (e) => {
      const current = PRODUCTS_USD.find((item) => item.irId === activeVideoIrId);
      if (current) {
        e.currentTarget.href = decorateCheckoutUrl(current.link);
        trackEvent("buy_click", productGA4(current));
      }
    });
    dlg.querySelector("#tbVideoModalCartBtn").addEventListener("click", () => {
      if (activeVideoIrId) toggleCartItem(activeVideoIrId);
    });

    return dlg;
  }

  function loadVideoProduct(irId, resetTime) {
    const idx = PRODUCTS_USD.findIndex((item) => item.irId === irId);
    if (idx < 0) return;
    const product = PRODUCTS_USD[idx];
    const dlg = ensureVideoModal();
    const videoEl = dlg.querySelector("#tbCardVideoPlayer");
    const prevTime = !resetTime && Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    const shouldResume = resetTime || !videoEl.paused;

    activeVideoIrId = product.irId;
    const toneKey = toneProfileForProduct(product.nome);
    dlg.querySelector("#tbVideoModalTone").textContent = I18N.toneLabels[toneKey] || "";
    dlg.querySelector("#tbVideoModalTone").className = `tb-tone-tag tb-tone-${toneKey}`;
    dlg.querySelector("#tbVideoModalTitle").textContent = product.nome;
    dlg.querySelector("#tbVideoModalDesc").textContent = I18N.descriptions[product.irId] || "";
    dlg.querySelector("#tbVideoModalPrice").textContent = `${core.formatUSD(product.preco)}${estSuffix(product.preco)}`;
    dlg.querySelector("#tbVideoModalCounter").textContent = `${idx + 1} / ${PRODUCTS_USD.length}`;
    dlg.querySelector("#tbCardVideoSelect").value = product.irId;
    const buyLink = dlg.querySelector("#tbVideoModalBuyBtn");
    buyLink.href = decorateCheckoutUrl(product.link);
    buyLink.textContent = `${I18N.modalBuy} — ${core.formatUSD(product.preco)}`;

    syncCartUI();

    videoEl.src = `/videos/ir/${encodeURIComponent(product.irId)}.mp4`;
    videoEl.load();
    videoEl.addEventListener("loadedmetadata", () => {
      if (prevTime > 0 && Number.isFinite(videoEl.duration)) {
        try { videoEl.currentTime = Math.min(prevTime, Math.max(0, videoEl.duration - 0.1)); } catch (_e) {}
      }
      if (shouldResume) videoEl.play().catch(() => {});
    }, { once: true });
    trackEvent("preview_play", productGA4(product));
  }

  function bindEvents() {
    const buttons = Array.from(document.querySelectorAll("[data-tone-filter]"));
    const searchInput = document.getElementById("catalogSearch");
    const resetBtn = document.getElementById("catalogEmptyReset");

    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        buttons.forEach((item) => item.setAttribute("aria-pressed", String(item === btn)));
        applyCatalogFilters();
      });
    });
    if (searchInput) searchInput.addEventListener("input", applyCatalogFilters);
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        if (searchInput) searchInput.value = "";
        buttons.forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.toneFilter === "all")));
        applyCatalogFilters();
      });
    }

    const cartDlg = document.getElementById("tbCartDialog");
    document.getElementById("tbCartHeaderBtn")?.addEventListener("click", openCartDialog);
    document.getElementById("tbCartStickyViewBtn")?.addEventListener("click", openCartDialog);
    document.getElementById("tbCartCloseBtn")?.addEventListener("click", () => cartDlg?.close());
    document.getElementById("tbCartClearBtn")?.addEventListener("click", () => {
      cartIds = core.saveCart([]);
      syncCartUI();
    });
    document.getElementById("tbCartCheckoutBtn")?.addEventListener("click", runUsdCheckout);
    document.getElementById("tbCartStickyCheckoutBtn")?.addEventListener("click", () => {
      openCartDialog();
      runUsdCheckout();
    });
    document.getElementById("tbKitQuickFillBtn")?.addEventListener("click", () => {
      cartIds = core.saveCart(BEST_SELLERS_4);
      syncCartUI();
      openCartDialog();
    });

    document.addEventListener("click", (e) => {
      const videoBtn = e.target.closest("[data-video-ir]");
      if (videoBtn) {
        const dlg = ensureVideoModal();
        if (typeof dlg.showModal === "function") dlg.showModal();
        else dlg.setAttribute("open", "");
        loadVideoProduct(videoBtn.dataset.videoIr, true);
        return;
      }

      const cartBtn = e.target.closest("[data-cart-ir]");
      if (cartBtn) {
        toggleCartItem(cartBtn.dataset.cartIr);
        return;
      }

      const removeBtn = e.target.closest("[data-cart-remove]");
      if (removeBtn) {
        cartIds = core.saveCart(cartIds.filter((id) => id !== removeBtn.dataset.cartRemove));
        syncCartUI();
        return;
      }

      const buyBtn = e.target.closest("[data-buy-ir]");
      if (buyBtn) {
        const product = PRODUCTS_USD.find((item) => item.irId === buyBtn.dataset.buyIr);
        if (product) {
          buyBtn.href = decorateCheckoutUrl(product.link);
          trackEvent("buy_click", productGA4(product));
        }
      }

      const langLink = e.target.closest("[data-set-lang]");
      if (langLink && (langLink.dataset.setLang === "en" || langLink.dataset.setLang === "es" || langLink.dataset.setLang === "pt-pt")) {
        document.cookie = `tb_lang=${langLink.dataset.setLang}; Path=/; Max-Age=2592000; SameSite=Lax`;
      }
    });
  }

  window.openCardVideoModal = function (irId) {
    if (!irId || !PRODUCTS_USD.some((item) => item.irId === irId)) return;
    const dlg = ensureVideoModal();
    if (!dlg.open) {
      if (typeof dlg.showModal === "function") dlg.showModal();
      else dlg.setAttribute("open", "");
    }
    loadVideoProduct(irId, true);
  };

  function renderConversionSummary() {
    const quote = core.calculateUsdCartPricing(BEST_SELLERS_4);
    const values = {
      tbConvStartingPrice: Math.min(...PRODUCTS_USD.map((p) => p.preco)),
      tbConvExampleOld: quote.subtotal,
      tbConvExampleTotal: quote.finalTotal,
      tbConvExampleSaving: quote.discountAmount
    };
    Object.entries(values).forEach(([id, value]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = core.formatUSD(value);
    });
  }

  renderConversionSummary();
  renderCards();
  applyCatalogFilters();
  bindEvents();
  syncCartUI();

  let consentBound = false;
  function bindConsentChange() {
    if (consentBound) return;
    const c = getConsent();
    if (!c || typeof c.onChange !== "function") return;
    consentBound = true;
    c.onChange(() => {
      if (!c.canTrackMarketing()) {
        document.querySelectorAll("[data-buy-ir]").forEach((link) => {
          const prod = PRODUCTS_USD.find((item) => item.irId === link.dataset?.buyIr);
          if (prod) link.href = decorateCheckoutUrl(prod.link);
        });
        const modalBuy = document.getElementById("tbCardVideoDialog")?.querySelector?.("#tbVideoModalBuyBtn");
        if (modalBuy && activeVideoIrId) {
          const prod = PRODUCTS_USD.find((item) => item.irId === activeVideoIrId);
          if (prod) modalBuy.href = decorateCheckoutUrl(prod.link);
        }
      }
    });
  }
  bindConsentChange();
  if (!consentBound && typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", bindConsentChange, { once: true });
  }

  if (fx && typeof fx.fetchCountryCode === "function") {
    fx.fetchCountryCode().then((countryCode) => {
      activeCountryCode = countryCode || null;
      const info = fx.getCurrencyForCountry(countryCode);
      if (info) activeCurrency = info;
      if (activeCountryCode || info) syncCurrencyEstimatesUI();
    }).catch(() => {});
  }
})();
