(function () {
  'use strict';

  const CHECKOUT_ENDPOINT = '/.netlify/functions/create-cart-checkout';
  const CHECKOUT_TIMEOUT_MS = 20000;
  const QUICK_FILL_ACTIVE_IDS = ['fender-ultra-2', 'sadowsky-metroline', 'trb-jp2', 'music-man'];
  const QUICK_FILL_FALLBACK_IDS = ['fender-ultra-2', 'sadowsky-metroline', 'trb-jp2'];
  const TRACKING_KEYS = [
    'gclid',
    'gbraid',
    'wbraid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
    'utm_content',
    'fbclid',
    'sck'
  ];

  const VIRADA_DEADLINE_LABEL = '01/01/2027 às 12h de Manaus (13h de Brasília)';

  function resolvePreviewNow() {
    if (typeof window === 'undefined' || !window.location) return undefined;
    const host = String(window.location.hostname || '').toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1') return undefined;
    const raw = new URLSearchParams(window.location.search || '').get('tb_preview_now');
    if (!raw) return undefined;
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  function safeQuery(selector) {
    return typeof document.querySelector === 'function' ? document.querySelector(selector) : null;
  }

  function safeQueryAll(selector) {
    return typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll(selector) || [])
      : [];
  }

  function isTrackPilotCampaignPage() {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    const produto = (params.get('produto') || params.get('campanha') || '').toLowerCase();
    const path = (window.location.pathname || '').toLowerCase();
    return produto === 'trackpilot' || path === '/trackpilot' || path === '/trackpilot/';
  }

  function formatBRL(value) {
    return Number(value || 0).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    });
  }

  function getThumbUrl(irId) {
    return irId === 'sadowsky-nyc'
      ? '/assets/instruments/studio-v2/sadowsky-nyc.jpg?v=20261130-full'
      : `/assets/instruments/studio-v2/${irId}.jpg`;
  }

  function collectTrackingParams() {
    const out = {};
    const pageParams = new URLSearchParams(window.location.search || '');
    for (const key of TRACKING_KEYS) {
      let val = pageParams.get(key);
      if (!val) {
        try {
          val = window.sessionStorage.getItem(`tb_${key}`);
        } catch (_err) {
          val = null;
        }
      }
      if (val) out[key] = val;
    }
    const gaIds = window.__tbBassGA4Ids || {};
    if (gaIds.client_id) out.ga_client_id = String(gaIds.client_id);
    if (gaIds.session_id) out.ga_session_id = String(gaIds.session_id);
    return out;
  }

  function appendTrackingToUrl(rawUrl, tracking) {
    try {
      const target = new URL(rawUrl);
      for (const [k, v] of Object.entries(tracking)) {
        if (v && !target.searchParams.has(k)) {
          target.searchParams.set(k, String(v));
        }
      }
      return target.toString();
    } catch (_err) {
      return rawUrl;
    }
  }

  function fireCheckoutAnalytics(pricing) {
    if (typeof window.fbq === 'function') {
      window.fbq('track', 'InitiateCheckout', {
        content_name: 'Kit Personalizado TB-BASS IR',
        content_ids: pricing.items.map((item) => item.irId),
        content_type: 'product',
        num_items: pricing.count,
        currency: 'BRL',
        value: pricing.finalTotal
      });
    }
    if (typeof window.gtag !== 'function') return;
    const gaItems = pricing.items.map((item) => ({
      item_id: item.irId,
      item_name: item.nome,
      currency: 'BRL',
      price: item.preco,
      quantity: 1
    }));
    window.gtag('event', 'begin_checkout', {
      currency: 'BRL',
      value: pricing.finalTotal,
      items: gaItems
    });
    window.gtag('event', 'conversion', {
      send_to: 'AW-18480330357/mrlxCK6h3b8dEPXsjexE',
      value: pricing.finalTotal,
      currency: 'BRL',
      transaction_id: `cart_${Date.now()}`
    });
  }

  function setupSafariLightDismiss(dialog) {
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
    });
  }

  function createCartItemRow(item, onRemove) {
    const li = document.createElement('li');
    li.className = 'tb-cart-item';

    const thumb = document.createElement('img');
    thumb.className = 'tb-cart-item-thumb';
    thumb.src = getThumbUrl(item.irId);
    thumb.alt = '';
    thumb.width = 64;
    thumb.height = 36;
    thumb.loading = 'lazy';
    thumb.decoding = 'async';
    thumb.addEventListener('error', () => {
      thumb.hidden = true;
    });

    const info = document.createElement('div');
    info.className = 'tb-cart-item-info';

    const title = document.createElement('strong');
    title.className = 'tb-cart-item-name';
    title.textContent = item.nome;

    const price = document.createElement('span');
    price.className = 'tb-cart-item-price';
    price.textContent = formatBRL(item.preco);

    info.appendChild(title);
    info.appendChild(price);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'tb-cart-remove-btn';
    removeBtn.setAttribute('aria-label', `Remover ${item.nome} do carrinho`);
    removeBtn.textContent = 'Remover';
    removeBtn.addEventListener('click', () => onRemove(item.irId));

    li.appendChild(thumb);
    li.appendChild(info);
    li.appendChild(removeBtn);
    return li;
  }

  function syncAddButton(btn, irId, state) {
    if (btn.dataset.cartBound !== '1') {
      btn.dataset.cartBound = '1';
      btn.addEventListener('click', () => state.toggleItem(irId));
    }
    const inCart = state.hasItem(irId);
    btn.setAttribute('aria-pressed', inCart ? 'true' : 'false');
    btn.classList.toggle('is-added', inCart);
    btn.textContent = inCart ? '✓ No carrinho (ver)' : '+ Adicionar ao carrinho';
  }

  function attachCardButtons(cartCore, state) {
    const catalogIds = new Set(cartCore.IR_CATALOG_ITEMS.map((item) => item.irId));
    const cards = document.querySelectorAll('#produtos .card[data-item-id]');
    cards.forEach((card) => {
      const irId = card.dataset.itemId;
      if (!irId || !catalogIds.has(irId)) return;

      let btn = card.querySelector('.add-to-cart-btn');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'add-to-cart-btn';
        btn.dataset.cartIrId = irId;

        const footer = card.querySelector('.tb-card-footer');
        const anchor = card.querySelector('.buy-btn');
        if (anchor && anchor.parentNode) {
          anchor.insertAdjacentElement('afterend', btn);
        } else if (footer) {
          footer.appendChild(btn);
        } else {
          card.appendChild(btn);
        }
      }
      syncAddButton(btn, irId, state);
    });

    document.querySelectorAll('[data-cart-ir-id]').forEach((btn) => {
      const irId = btn.dataset.cartIrId;
      if (!irId || !catalogIds.has(irId)) return;
      syncAddButton(btn, irId, state);
    });
  }

  function formatStickySummary(pricing) {
    const noun = pricing.count === 1 ? 'IR' : 'IRs';
    const isVirada = pricing.promoPhase === 'virada';
    if (pricing.discountPercent >= 40) {
      return isVirada
        ? `${pricing.count} ${noun} no kit • 40% OFF Especial de Virada`
        : `${pricing.count} ${noun} no kit • 🔥 40% OFF MÁXIMO`;
    }
    if (pricing.count === 3 && pricing.promo40Active) {
      return isVirada
        ? '3 IRs no kit • 20% OFF (+1 p/ 40% no Especial de Virada!)'
        : '3 IRs no kit • 20% OFF (+1 dobra p/ 40%!)';
    }
    if (pricing.discountPercent > 0) {
      return pricing.count === 2 && pricing.promo40Active
        ? '2 IRs no kit • 10% OFF (+2 para 40% OFF)'
        : `${pricing.count} ${noun} no kit • ${pricing.discountPercent}% OFF`;
    }
    return pricing.promo40Active
      ? '1 IR no kit • +1 dá 10% (4+ dão 40% OFF)'
      : '1 IR no kit • Adicione +1 para 10% OFF';
  }

  function syncProgressBar(progressEl, count, promo40Active) {
    if (!progressEl) return;
    const maxVal = promo40Active ? 4 : 3;
    progressEl.max = maxVal;
    progressEl.value = Math.min(count, maxVal);
  }

  function applyPhaseCopy(refs, copy) {
    if (refs.bfBadge) refs.bfBadge.textContent = copy.bfBadge;
    if (refs.bfText) refs.bfText.textContent = copy.bfText;
    if (refs.bfCta) refs.bfCta.textContent = copy.bfCta;
    (refs.navKitLinks || []).forEach((link) => { link.textContent = copy.navKitLabel; });
    if (refs.kitPromoTag) refs.kitPromoTag.textContent = copy.kitPromoTag;
    if (refs.kitHeadline) refs.kitHeadline.textContent = copy.kitHeadline;
    if (refs.kitSubcopy) refs.kitSubcopy.textContent = copy.kitSubcopy;
    if (copy.tier4Count !== undefined && refs.tier4Count) refs.tier4Count.textContent = copy.tier4Count;
    if (copy.tier4State !== undefined && refs.tier4State) refs.tier4State.textContent = copy.tier4State;
    if (copy.tier4Desc !== undefined && refs.tier4Desc) refs.tier4Desc.textContent = copy.tier4Desc;
    if (refs.kitPayNote) refs.kitPayNote.textContent = copy.kitPayNote;
    if (refs.footerPromo) refs.footerPromo.textContent = copy.footerPromo;
    if (refs.footerKitLink) refs.footerKitLink.textContent = copy.footerKitLink;
  }

  function syncTemporalPromoUi(pricing, refs) {
    const phase = pricing.promoPhase || (pricing.promo40Active ? 'natal' : 'normal');
    if (document.documentElement && document.documentElement.dataset) {
      document.documentElement.dataset.promoPhase = phase;
    }
    if (phase === 'natal') return;

    if (phase === 'virada') {
      applyPhaseCopy(refs, {
        bfBadge: 'ESPECIAL DE VIRADA TB BASS IR • POR TEMPO LIMITADO',
        bfText: `Até ${VIRADA_DEADLINE_LABEL}: 2 IRs = 10% · 3 IRs = 20% · A partir de 4 IRs, ganhe 40% de desconto no total`,
        bfCta: 'MONTAR MEU KIT',
        navKitLabel: 'Desconto 40%',
        kitPromoTag: 'ESPECIAL DE VIRADA TB BASS IR • ATÉ 01/01/2027 (12H MANAUS / 13H BRASÍLIA)',
        kitHeadline: 'Especial de Virada TB Bass IR: 4 ou mais IRs com 40% OFF',
        kitSubcopy: `Sem combo fechado: escolha 2 IRs (10% OFF), 3 IRs (20% OFF) ou 4+ IRs. A partir de 4 IRs, ganhe 40% de desconto no total até ${VIRADA_DEADLINE_LABEL}.`,
        tier4Count: '4+ IRs',
        tier4State: 'Virada até 01/01',
        tier4Desc: 'A partir de 4 IRs, ganhe 40% de desconto no total (válido até 01/01/2027 às 12h de Manaus / 13h de Brasília).',
        kitPayNote: `Valor à vista no PIX ou parcele em até 12x no Cartão de Crédito (com acréscimo de juros da operadora no checkout). Envio imediato do IR (.WAV 24-bit); AM4Data e NAM liberados em 7 dias na Cakto. Regra de 40% OFF válida no Especial de Virada TB Bass IR até ${VIRADA_DEADLINE_LABEL}.`,
        footerPromo: `Especial de Virada TB Bass IR até ${VIRADA_DEADLINE_LABEL}: 2 IRs = 10% OFF · 3 IRs = 20% OFF · A partir de 4 IRs, ganhe 40% de desconto no total.`,
        footerKitLink: 'Monte Seu Kit (4+ IRs = 40% OFF)'
      });
      return;
    }

    applyPhaseCopy(refs, {
      bfBadge: 'DESCONTO PROGRESSIVO',
      bfText: 'Monte seu kit livre: 2 IRs com 10% OFF ou 3+ IRs com 20% OFF',
      bfCta: 'MONTAR MEU KIT',
      navKitLabel: 'Desconto até 20%',
      kitPromoTag: 'DESCONTO PROGRESSIVO • ESCOLHA LIVRE',
      kitHeadline: 'Monte seu kit sem combo fechado — até 20% OFF',
      kitSubcopy: 'Misture quaisquer modelos do catálogo: 2 IRs ganham 10% OFF e 3 ou mais IRs liberam 20% OFF automático.',
      tier4Count: '',
      tier4State: '',
      tier4Desc: '',
      kitPayNote: 'Valor à vista no PIX ou parcele em até 12x no Cartão de Crédito (com acréscimo de juros da operadora no checkout). Envio imediato do IR (.WAV 24-bit); AM4Data e NAM liberados em 7 dias na Cakto.',
      footerPromo: 'Desconto progressivo permanente: 2 IRs = 10% OFF · 3 ou mais IRs = 20% OFF no total.',
      footerKitLink: 'Monte Seu Kit (3+ IRs = 20% OFF)'
    });
  }

  function renderKitShowcase(pricing, refs) {
    syncTemporalPromoUi(pricing, refs);
    syncProgressBar(refs.kitProgress, pricing.count, pricing.promo40Active);

    const isVirada = pricing.promoPhase === 'virada';
    const activeTier = pricing.count >= 4 && pricing.promo40Active
      ? 4
      : (pricing.count >= 3 ? 3 : (pricing.count === 2 ? 2 : 0));

    (refs.tierCards || []).forEach((card) => {
      const tierNum = Number(card.dataset?.tier || 0);
      if (tierNum === 4) {
        card.hidden = !pricing.promo40Active;
      }
      card.classList.toggle('is-unlocked', tierNum > 0 && pricing.count >= tierNum);
      card.classList.toggle('is-current', tierNum > 0 && tierNum === activeTier);
    });

    if (refs.kitMeterStatus) {
      if (pricing.count === 0) {
        refs.kitMeterStatus.textContent = isVirada
          ? `Seu kit: 0 de 4 IRs • Especial de Virada TB Bass IR: escolha 2 IRs (10%), 3 IRs (20%) ou 4+ IRs (40% de desconto no total) até ${VIRADA_DEADLINE_LABEL}.`
          : (pricing.promo40Active
            ? 'Seu kit: 0 de 4 IRs • Escolha 2 IRs e ganhe 10%, 3 IRs e ganhe 20%, ou 4 ou mais e ganhe 40% de desconto no total.'
            : 'Seu kit: 0 de 3 IRs • Adicione 2 IRs para 10% ou 3+ para 20% OFF');
      } else if (pricing.discountPercent >= 40) {
        refs.kitMeterStatus.textContent = isVirada
          ? `40% OFF Especial de Virada ativado com ${pricing.count} IRs no kit`
          : `🔥 40% OFF máximo ativado com ${pricing.count} IRs no kit`;
      } else {
        const noun = pricing.count === 1 ? 'IR' : 'IRs';
        refs.kitMeterStatus.textContent = `${pricing.count} ${noun} no kit • ${pricing.upsellHint}`;
      }
    }

    if (refs.kitMeterSaving) {
      refs.kitMeterSaving.textContent = pricing.discountAmount > 0
        ? `Economizando ${formatBRL(pricing.discountAmount)} (${pricing.discountPercent}% OFF)`
        : 'Economia atual: R$ 0,00';
    }

    if (refs.kitQuickFillBtn) {
      if (pricing.count > 0) {
        refs.kitQuickFillBtn.textContent = `Ver meu kit no carrinho (${pricing.count})`;
      } else {
        refs.kitQuickFillBtn.textContent = isVirada
          ? 'Testar 4 mais vendidos (ver 40% OFF)'
          : (pricing.promo40Active
            ? '⚡ Testar 4 mais vendidos (ver 40% OFF)'
            : '⚡ Preencher 3 mais vendidos no carrinho');
      }
    }
  }

  function updateStickyBar(pricing, state, refs) {
    if (!refs.stickyBar) return;
    const showBar = pricing.count > 0 && !refs.dialog.open;
    refs.stickyBar.hidden = !showBar;
    if (document.documentElement?.classList) {
      document.documentElement.classList.toggle('tb-has-cart-bar', showBar);
    }
    if (!showBar) return;

    if (refs.stickySummary) {
      refs.stickySummary.textContent = formatStickySummary(pricing);
    }
    if (refs.stickyTotal) {
      refs.stickyTotal.textContent = formatBRL(pricing.finalTotal);
    }
    if (refs.stickyCheckoutBtn) {
      refs.stickyCheckoutBtn.disabled = state.isSubmitting;
      refs.stickyCheckoutBtn.textContent = state.isSubmitting ? 'Gerando...' : 'Finalizar';
    }
  }

  function renderDialogContent(calcPricing, state, refs) {
    const pricing = calcPricing(state.ids);
    refs.countBadge.textContent = String(pricing.count);
    refs.headerBtn.setAttribute('aria-label', `Abrir carrinho (${pricing.count} itens)`);
    refs.list.replaceChildren();

    if (pricing.count === 0) {
      const empty = document.createElement('p');
      empty.className = 'tb-cart-empty';
      empty.textContent = pricing.promoPhase === 'virada'
        ? `Seu carrinho está vazio. Adicione 2 IRs para 10% OFF, 3 para 20% ou 4+ para 40% OFF no Especial de Virada TB Bass IR (até ${VIRADA_DEADLINE_LABEL}).`
        : (pricing.promo40Active
          ? 'Seu carrinho está vazio. Adicione 2 IRs para 10% OFF, 3 para 20% ou 4+ para 40% OFF na Oferta de Natal (até 25/12/2026).'
          : 'Seu carrinho está vazio. Adicione 2 ou mais IRs para liberar desconto progressivo.');
      refs.list.appendChild(empty);
    } else {
      for (const item of pricing.items) {
        refs.list.appendChild(createCartItemRow(item, state.removeItem));
      }
    }

    syncProgressBar(refs.cartProgress, pricing.count, pricing.promo40Active);
    refs.hint.textContent = pricing.upsellHint;
    refs.subtotal.textContent = formatBRL(pricing.originalTotal);
    refs.discountLabel.textContent = pricing.discountPercent > 0
      ? `Desconto (${pricing.discountPercent}% OFF)`
      : 'Desconto progressivo';
    refs.discountValue.textContent = pricing.discountAmount > 0
      ? `-${formatBRL(pricing.discountAmount)}`
      : formatBRL(0);
    refs.total.textContent = formatBRL(pricing.finalTotal);

    refs.checkoutBtn.disabled = pricing.count === 0 || state.isSubmitting;
    refs.clearBtn.hidden = pricing.count === 0;
    renderKitShowcase(pricing, refs);
    updateStickyBar(pricing, state, refs);
  }

  function setSubmitting(state, refs, submitting, buttonLabel) {
    state.isSubmitting = submitting;
    refs.checkoutBtn.disabled = submitting || state.ids.length === 0;
    refs.checkoutBtn.textContent = submitting
      ? (buttonLabel || 'Gerando checkout seguro...')
      : 'Finalizar Pedido';
    if (refs.stickyCheckoutBtn) {
      refs.stickyCheckoutBtn.disabled = submitting || state.ids.length === 0;
      refs.stickyCheckoutBtn.textContent = submitting ? 'Gerando...' : 'Finalizar';
    }
  }

  async function fetchCheckoutWithTimeout(payload) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), CHECKOUT_TIMEOUT_MS)
      : null;

    try {
      const res = await fetch(CHECKOUT_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {})
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.checkoutUrl) {
        throw new Error(data.error || 'Não foi possível preparar o checkout agora.');
      }
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Tempo esgotado ao gerar checkout. Tente novamente.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function submitCheckout(calcPricing, state, refs) {
    const pricing = calcPricing(state.ids);
    if (pricing.count === 0 || state.isSubmitting) return;

    refs.error.textContent = '';
    const tracking = collectTrackingParams();

    if (pricing.mode === 'single') {
      setSubmitting(state, refs, true, 'Abrindo checkout...');
      fireCheckoutAnalytics(pricing);
      window.location.href = appendTrackingToUrl(pricing.directCheckoutUrl, tracking);
      return;
    }

    setSubmitting(state, refs, true, 'Gerando checkout seguro...');

    try {
      const data = await fetchCheckoutWithTimeout({
        irIds: pricing.itemIds,
        tracking
      });
      fireCheckoutAnalytics(pricing);
      window.location.href = data.checkoutUrl;
    } catch (err) {
      setSubmitting(state, refs, false);
      const message = err && err.message
        ? err.message
        : 'Erro ao conectar com o checkout. Tente novamente.';
      if (refs.stickyBar && !refs.stickyBar.hidden && !refs.dialog.open) {
        openCartDialog(refs, { preserveError: true });
      }
      refs.error.textContent = message;
    }
  }

  function openCartDialog(refs, options = {}) {
    if (!refs.dialog.open && typeof refs.dialog.showModal === 'function') {
      if (!options.preserveError) refs.error.textContent = '';
      refs.dialog.showModal();
      if (refs.stickyBar) refs.stickyBar.hidden = true;
      if (document.documentElement?.classList) {
        document.documentElement.classList.remove('tb-has-cart-bar');
      }
    }
  }

  function announceCartChange(refs, pricing, addedItem) {
    if (!refs.liveRegion || !addedItem) return;
    const unit = pricing.count === 1 ? 'item' : 'itens';
    refs.liveRegion.textContent = `${addedItem.nome} adicionado ao carrinho (${pricing.count} ${unit}). ${pricing.upsellHint}`;
  }

  function initCartUi() {
    const cartCore = window.TBBassCartCore;
    const headerBtn = document.getElementById('tbCartHeaderBtn');
    const dialog = document.getElementById('tbCartDialog');
    if (!cartCore || !headerBtn || !dialog) return;

    if (isTrackPilotCampaignPage()) {
      headerBtn.hidden = true;
      const bar = document.getElementById('tbCartStickyBar');
      if (bar) bar.hidden = true;
      return;
    }

    const tierCards = safeQueryAll('#tbKitTierGrid [data-tier]');
    const tier4Card = tierCards.find((el) => Number(el.dataset?.tier || 0) === 4) || null;
    const refs = {
      headerBtn,
      dialog,
      countBadge: document.getElementById('tbCartCount'),
      list: document.getElementById('tbCartItems'),
      hint: document.getElementById('tbCartHint'),
      cartProgress: document.getElementById('tbCartProgress'),
      subtotal: document.getElementById('tbCartSubtotal'),
      discountLabel: document.getElementById('tbCartDiscountLabel'),
      discountValue: document.getElementById('tbCartDiscount'),
      total: document.getElementById('tbCartTotal'),
      error: document.getElementById('tbCartError'),
      checkoutBtn: document.getElementById('tbCartCheckoutBtn'),
      clearBtn: document.getElementById('tbCartClearBtn'),
      closeBtn: document.getElementById('tbCartCloseBtn'),
      stickyBar: document.getElementById('tbCartStickyBar'),
      stickySummary: document.getElementById('tbCartStickySummary'),
      stickyTotal: document.getElementById('tbCartStickyTotal'),
      stickyViewBtn: document.getElementById('tbCartStickyViewBtn'),
      stickyCheckoutBtn: document.getElementById('tbCartStickyCheckoutBtn'),
      liveRegion: document.getElementById('tbCartLiveRegion'),
      bfBadge: document.getElementById('tbBfBadge'),
      bfText: document.getElementById('tbBfText'),
      bfCta: document.getElementById('tbBfCta'),
      navKitLinks: safeQueryAll('.tb-site-links a[href="#kit-vitrine"], #tbMobileDrawer a[href="#kit-vitrine"]'),
      kitPromoTag: document.getElementById('kitPromoTag'),
      kitHeadline: document.getElementById('kitHeadline'),
      kitSubcopy: document.getElementById('kitSubcopy'),
      kitPayNote: safeQuery('#kit-vitrine .kit-payment-note'),
      kitProgress: document.getElementById('tbKitProgress'),
      kitMeterStatus: document.getElementById('tbKitMeterStatus'),
      kitMeterSaving: document.getElementById('tbKitMeterSaving'),
      kitQuickFillBtn: document.getElementById('tbKitQuickFillBtn'),
      footerPromo: safeQuery('footer .tb-footer-promo-note'),
      footerKitLink: safeQuery('footer a[href="#kit-vitrine"]'),
      tierCards,
      tier4Count: tier4Card && typeof tier4Card.querySelector === 'function' ? tier4Card.querySelector('.kit-tier-count') : null,
      tier4State: tier4Card && typeof tier4Card.querySelector === 'function' ? tier4Card.querySelector('.kit-tier-state') : null,
      tier4Desc: tier4Card && typeof tier4Card.querySelector === 'function' ? tier4Card.querySelector('p') : null
    };

    const previewNow = resolvePreviewNow();
    const calcPricing = (ids) => cartCore.calculateCartPricing(
      ids,
      previewNow === undefined ? undefined : { now: previewNow }
    );

    const state = {
      ids: cartCore.readCartFromStorage(window.localStorage),
      isSubmitting: false,
      hasItem: (irId) => state.ids.includes(irId),
      toggleItem(irId) {
        if (state.hasItem(irId)) {
          openCartDialog(refs);
          return;
        }
        state.ids = cartCore.writeCartToStorage(window.localStorage, cartCore.addItemToCart(state.ids, irId));
        sync();
        const pricing = calcPricing(state.ids);
        const addedItem = cartCore.IR_CATALOG_ITEMS.find((item) => item.irId === irId);
        announceCartChange(refs, pricing, addedItem);
      },
      removeItem(irId) {
        state.ids = cartCore.writeCartToStorage(window.localStorage, cartCore.removeItemFromCart(state.ids, irId));
        sync();
      }
    };

    function sync() {
      attachCardButtons(cartCore, state);
      renderDialogContent(calcPricing, state, refs);
    }

    setupSafariLightDismiss(dialog);
    dialog.addEventListener('close', () => {
      dialog.returnValue = '';
      updateStickyBar(calcPricing(state.ids), state, refs);
    });
    headerBtn.addEventListener('click', () => openCartDialog(refs));
    refs.closeBtn.addEventListener('click', () => dialog.close());
    refs.clearBtn.addEventListener('click', () => {
      state.ids = cartCore.writeCartToStorage(window.localStorage, []);
      sync();
    });
    refs.checkoutBtn.addEventListener('click', () => submitCheckout(calcPricing, state, refs));
    if (refs.stickyViewBtn) {
      refs.stickyViewBtn.addEventListener('click', () => openCartDialog(refs));
    }
    if (refs.stickyCheckoutBtn) {
      refs.stickyCheckoutBtn.addEventListener('click', () => submitCheckout(calcPricing, state, refs));
    }
    if (refs.kitQuickFillBtn) {
      refs.kitQuickFillBtn.addEventListener('click', () => {
        if (state.ids.length === 0) {
          const pricingNow = calcPricing([]);
          const seed = pricingNow.promo40Active ? QUICK_FILL_ACTIVE_IDS : QUICK_FILL_FALLBACK_IDS;
          state.ids = cartCore.writeCartToStorage(window.localStorage, seed);
          sync();
          const updated = calcPricing(state.ids);
          if (refs.liveRegion) {
            refs.liveRegion.textContent = `${updated.count} IRs adicionados ao carrinho. ${updated.upsellHint}`;
          }
        }
        openCartDialog(refs);
      });
    }
    window.addEventListener('pageshow', () => setSubmitting(state, refs, false));

    sync();

    const grid = document.getElementById('produtos');
    if (grid && typeof MutationObserver === 'function') {
      const observer = new MutationObserver(() => attachCardButtons(cartCore, state));
      observer.observe(grid, { childList: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCartUi);
  } else {
    initCartUi();
  }
})();
