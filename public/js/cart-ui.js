(function () {
  'use strict';

  const CHECKOUT_ENDPOINT = '/.netlify/functions/create-cart-checkout';
  const CHECKOUT_TIMEOUT_MS = 20000;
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
    if (pricing.matchedCombo) {
      return `${pricing.count} ${noun} • Combo Black Friday (${pricing.discountPercent}% OFF)`;
    }
    if (pricing.discountPercent > 0) {
      return `${pricing.count} ${noun} no kit • ${pricing.discountPercent}% OFF`;
    }
    return '1 IR no kit • Adicione +1 para 10% OFF';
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
      empty.textContent = 'Seu carrinho está vazio. Adicione 2 ou mais IRs para liberar desconto progressivo.';
      refs.list.appendChild(empty);
    } else {
      for (const item of pricing.items) {
        refs.list.appendChild(createCartItemRow(item, state.removeItem));
      }
    }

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

    if (pricing.mode === 'single' || pricing.mode === 'combo') {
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
      liveRegion: document.getElementById('tbCartLiveRegion')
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
