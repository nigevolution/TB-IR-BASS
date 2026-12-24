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
    if (pricing.discountPercent >= 40) {
      return `${pricing.count} ${noun} no kit • 🔥 40% OFF MÁXIMO`;
    }
    if (pricing.count === 3 && pricing.promo40Active) {
      return '3 IRs no kit • 20% OFF (+1 dobra p/ 40%!)';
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

  function syncTemporalPromoUi(pricing, refs) {
    if (pricing.promo40Active) return;
    if (refs.bfBadge) refs.bfBadge.textContent = '⚡ DESCONTO PROGRESSIVO';
    if (refs.bfText) refs.bfText.textContent = 'Monte seu kit livre: 2 IRs com 10% OFF ou 3+ IRs com 20% OFF';
    if (refs.kitPromoTag) refs.kitPromoTag.textContent = 'DESCONTO PROGRESSIVO • ESCOLHA LIVRE';
    if (refs.kitHeadline) refs.kitHeadline.textContent = 'Monte seu kit sem combo fechado — até 20% OFF';
    if (refs.kitSubcopy) {
      refs.kitSubcopy.textContent = 'Misture quaisquer modelos do catálogo: 2 IRs ganham 10% OFF e 3 ou mais IRs liberam 20% OFF automático.';
    }
  }

  function renderKitShowcase(pricing, refs) {
    syncTemporalPromoUi(pricing, refs);
    syncProgressBar(refs.kitProgress, pricing.count, pricing.promo40Active);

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
        refs.kitMeterStatus.textContent = pricing.promo40Active
          ? 'Seu kit: 0 de 4 IRs • Escolha 2 IRs e ganhe 10%, 3 IRs e ganhe 20%, ou 4 ou mais e ganhe 40% de desconto no total.'
          : 'Seu kit: 0 de 3 IRs • Adicione 2 IRs para 10% ou 3+ para 20% OFF';
      } else if (pricing.discountPercent >= 40) {
        refs.kitMeterStatus.textContent = `🔥 40% OFF máximo ativado com ${pricing.count} IRs no kit`;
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
        refs.kitQuickFillBtn.textContent = pricing.promo40Active
          ? '⚡ Testar 4 mais vendidos (ver 40% OFF)'
          : '⚡ Preencher 3 mais vendidos no carrinho';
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

  function renderDialogContent(cartCore, state, refs) {
    const pricing = cartCore.calculateCartPricing(state.ids);
    refs.countBadge.textContent = String(pricing.count);
    refs.headerBtn.setAttribute('aria-label', `Abrir carrinho (${pricing.count} itens)`);
    refs.list.replaceChildren();

    if (pricing.count === 0) {
      const empty = document.createElement('p');
      empty.className = 'tb-cart-empty';
      empty.textContent = pricing.promo40Active
        ? 'Seu carrinho está vazio. Adicione 2 IRs para 10% OFF, 3 para 20% ou 4+ para 40% OFF na Oferta de Natal (até 25/12/2026).'
        : 'Seu carrinho está vazio. Adicione 2 ou mais IRs para liberar desconto progressivo.';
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

  async function submitCheckout(cartCore, state, refs) {
    const pricing = cartCore.calculateCartPricing(state.ids);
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
      kitPromoTag: document.getElementById('kitPromoTag'),
      kitHeadline: document.getElementById('kitHeadline'),
      kitSubcopy: document.getElementById('kitSubcopy'),
      kitProgress: document.getElementById('tbKitProgress'),
      kitMeterStatus: document.getElementById('tbKitMeterStatus'),
      kitMeterSaving: document.getElementById('tbKitMeterSaving'),
      kitQuickFillBtn: document.getElementById('tbKitQuickFillBtn'),
      tierCards: Array.from(document.querySelectorAll('#tbKitTierGrid [data-tier]') || [])
    };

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
        const pricing = cartCore.calculateCartPricing(state.ids);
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
      renderDialogContent(cartCore, state, refs);
    }

    setupSafariLightDismiss(dialog);
    dialog.addEventListener('close', () => {
      dialog.returnValue = '';
      updateStickyBar(cartCore.calculateCartPricing(state.ids), state, refs);
    });
    headerBtn.addEventListener('click', () => openCartDialog(refs));
    refs.closeBtn.addEventListener('click', () => dialog.close());
    refs.clearBtn.addEventListener('click', () => {
      state.ids = cartCore.writeCartToStorage(window.localStorage, []);
      sync();
    });
    refs.checkoutBtn.addEventListener('click', () => submitCheckout(cartCore, state, refs));
    if (refs.stickyViewBtn) {
      refs.stickyViewBtn.addEventListener('click', () => openCartDialog(refs));
    }
    if (refs.stickyCheckoutBtn) {
      refs.stickyCheckoutBtn.addEventListener('click', () => submitCheckout(cartCore, state, refs));
    }
    if (refs.kitQuickFillBtn) {
      refs.kitQuickFillBtn.addEventListener('click', () => {
        if (state.ids.length === 0) {
          const pricingNow = cartCore.calculateCartPricing([]);
          const seed = pricingNow.promo40Active ? QUICK_FILL_ACTIVE_IDS : QUICK_FILL_FALLBACK_IDS;
          state.ids = cartCore.writeCartToStorage(window.localStorage, seed);
          sync();
          const updated = cartCore.calculateCartPricing(state.ids);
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
