(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TBBassCartCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'tbbass_cart_v1';

  const IR_CATALOG_ITEMS = Object.freeze([
    { irId: 'fender-ultra-2', nome: 'Fender Ultra 2 IR', preco: 59, link: 'https://pay.cakto.com.br/checkout/w3x2i3r_700686' },
    { irId: 'sadowsky-metroline', nome: 'Sadowsky Metroline IR', preco: 39, link: 'https://pay.cakto.com.br/checkout/yaueq45_665688' },
    { irId: 'trb-jp2', nome: 'TRB JP2 IR', preco: 69, link: 'https://pay.cakto.com.br/checkout/ebr74qa_733818' },
    { irId: 'sadowsky-m5', nome: 'Sadowsky M5 IR', preco: 69, link: 'https://pay.cakto.com.br/checkout/36243of_698406' },
    { irId: 'bass-mods', nome: 'Bass Mods IR', preco: 59, link: 'https://pay.cakto.com.br/checkout/rtuwa88_720263' },
    { irId: 'mtd', nome: 'MTD 535-24 IR', preco: 99, link: 'https://pay.cakto.com.br/checkout/3bgf2sv_735157' },
    { irId: 'music-man', nome: 'Music Man IR', preco: 59, link: 'https://pay.cakto.com.br/checkout/n9ji2mm_700692' },
    { irId: 'fodera', nome: 'Fodera IR', preco: 89, link: 'https://pay.cakto.com.br/checkout/8pw23r3_733800' },
    { irId: 'fender-1978', nome: 'Fender 1978 IR', preco: 79, link: 'https://pay.cakto.com.br/checkout/32m3hrx_1077776' },
    { irId: 'gl-l2500', nome: 'G&L L-2500 Americano IR', preco: 49, link: 'https://pay.cakto.com.br/checkout/egu872s_1077783' },
    { irId: 'kubicki-ex-factor', nome: 'Kubicki Ex Factor IR', preco: 59, link: 'https://pay.cakto.com.br/checkout/ne4seso_1078181' },
    { irId: 'fender-american-elite-2018', nome: 'Fender American Elite Jazz Bass 2018 IR', preco: 49, link: 'https://pay.cakto.com.br/checkout/3di9mhb_1078183' },
    { irId: 'fodera-elite-dlx', nome: 'Fodera Elite DLX IR', preco: 79, link: 'https://pay.cakto.com.br/checkout/3ef9fp4_1078184' },
    { irId: 'mtd-kingston-zx', nome: 'MTD Kingston ZX IR', preco: 69, link: 'https://pay.cakto.com.br/checkout/u8x66qx_1078185' },
    { irId: 'lakland-ss44-75', nome: 'Lakland SS44-75 IR', preco: 69, link: 'https://pay.cakto.com.br/checkout/wgonjnx_723722' },
    { irId: 'sadowsky-nyc', nome: 'Sadowsky NYC IR', preco: 69, link: 'https://pay.cakto.com.br/checkout/3k2ofxi_750123' },
    { irId: 'swing', nome: 'Swing Guitars Jazz Deluxe IR', preco: 89, link: 'https://pay.cakto.com.br/checkout/3ff2d5r_750130' },
    { irId: 'mayones', nome: 'Mayones Jabba 5 IR', preco: 99, link: 'https://pay.cakto.com.br/checkout/388nbge_735148' },
    { irId: 'warwick-corvette', nome: 'Warwick Corvette IR', preco: 79, link: 'https://pay.cakto.com.br/checkout/3frq3qm_719724' },
    { irId: 'ken-smith', nome: 'Ken Smith IR', preco: 79, link: 'https://pay.cakto.com.br/checkout/zy8esjf_719715' }
  ].map((item) => Object.freeze(item)));

  const IR_BY_ID = new Map(IR_CATALOG_ITEMS.map((item) => [item.irId, item]));

  const NATAL_40_END_ISO = '2026-12-25T23:59:59.999-03:00';
  const NATAL_40_END_MS = Date.parse(NATAL_40_END_ISO);
  const VIRADA_40_END_ISO = '2027-01-01T13:00:00.000-03:00';
  const VIRADA_40_END_MANAUS_ISO = '2027-01-01T12:00:00.000-04:00';
  const VIRADA_40_END_MS = Date.parse(VIRADA_40_END_ISO);
  const BLACK_FRIDAY_40_END_ISO = NATAL_40_END_ISO;
  const BLACK_FRIDAY_40_END_MS = NATAL_40_END_MS;
  const VIRADA_DEADLINE_LABEL = '01/01/2027 às 12h de Manaus (13h de Brasília)';

  function resolveNowMs(now) {
    if (now === undefined || now === null) return Date.now();
    if (now instanceof Date) return now.getTime();
    if (typeof now === 'number') return now;
    if (typeof now === 'string') return Date.parse(now);
    return NaN;
  }

  /**
   * Resolves the active Brazilian promotional phase: 'natal' | 'virada' | 'normal'.
   * Invalid timestamps safely fail closed to 'normal'.
   */
  function getPromoPhase(now) {
    const ts = resolveNowMs(now);
    if (!Number.isFinite(ts)) return 'normal';
    if (ts <= NATAL_40_END_MS) return 'natal';
    if (ts < VIRADA_40_END_MS) return 'virada';
    return 'normal';
  }

  function isNatal40Active(now) {
    return getPromoPhase(now) === 'natal';
  }

  function isVirada40Active(now) {
    return getPromoPhase(now) === 'virada';
  }

  /**
   * Returns true while the 40% progressive tier is active (Natal through 25/12/2026 BRT,
   * followed by Especial de Virada until 01/01/2027 12h Manaus / 13h BRT).
   */
  function isPromo40Active(now) {
    return getPromoPhase(now) !== 'normal';
  }

  const isBlackFriday40Active = isPromo40Active;

  function roundCurrency(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  /**
   * Filters valid IR catalog IDs, deduplicating and sorting canonically.
   */
  function sanitizeCartIds(rawIds) {
    if (!Array.isArray(rawIds)) return [];
    const unique = new Set();
    for (const candidate of rawIds) {
      if (typeof candidate === 'string' && IR_BY_ID.has(candidate)) {
        unique.add(candidate);
      }
    }
    return [...unique].sort();
  }

  function resolveDiscountPercent(count, promo40Active) {
    if (count >= 4 && promo40Active) return 40;
    if (count >= 3) return 20;
    if (count >= 2) return 10;
    return 0;
  }

  function buildUpsellMeta(count, promoPhase) {
    const promo40Active = promoPhase !== 'normal';
    const isVirada = promoPhase === 'virada';
    const maxDiscountPercent = promo40Active ? 40 : 20;
    const maxCount = promo40Active ? 4 : 3;
    const itemsMissingForMax = Math.max(0, maxCount - count);

    if (count === 0) {
      return {
        maxDiscountPercent,
        nextTierCount: 2,
        nextTierPercent: 10,
        itemsMissingForMax,
        upsellHint: isVirada
          ? `Adicione 2 IRs para 10% OFF, 3 para 20% ou 4+ IRs para 40% OFF no Especial de Virada TB Bass IR (até ${VIRADA_DEADLINE_LABEL}).`
          : (promo40Active
            ? 'Adicione 2 IRs para 10% OFF, 3 para 20% ou 4+ IRs para 40% OFF na Oferta de Natal (até 25/12/2026).'
            : 'Adicione 2 IRs para liberar 10% OFF ou 3+ IRs para 20% OFF.')
      };
    }
    if (count === 1) {
      return {
        maxDiscountPercent,
        nextTierCount: 2,
        nextTierPercent: 10,
        itemsMissingForMax,
        upsellHint: isVirada
          ? `Adicione +1 IR para 10% OFF, ou monte 4+ IRs para liberar 40% OFF no Especial de Virada TB Bass IR até ${VIRADA_DEADLINE_LABEL}.`
          : (promo40Active
            ? 'Adicione +1 IR para 10% OFF, ou monte 4+ IRs para liberar 40% OFF na Oferta de Natal até 25/12/2026.'
            : 'Adicione +1 IR para ganhar 10% OFF automático (ou +2 IRs para 20% OFF).')
      };
    }
    if (count === 2) {
      return {
        maxDiscountPercent,
        nextTierCount: 3,
        nextTierPercent: 20,
        itemsMissingForMax,
        upsellHint: isVirada
          ? `10% OFF ativo! Com +1 IR sobe para 20% OFF — com +2 IRs vai para 40% OFF no Especial de Virada TB Bass IR (até ${VIRADA_DEADLINE_LABEL}).`
          : (promo40Active
            ? '10% OFF ativo! Com +1 IR sobe para 20% OFF — com +2 IRs dobra para 40% OFF.'
            : 'Adicione +1 IR e suba seu desconto de 10% para 20% OFF!')
      };
    }
    if (count === 3) {
      return {
        maxDiscountPercent,
        nextTierCount: promo40Active ? 4 : null,
        nextTierPercent: promo40Active ? 40 : null,
        itemsMissingForMax,
        upsellHint: isVirada
          ? `20% OFF ativo! A partir de 4 IRs, ganhe 40% de desconto no total no Especial de Virada TB Bass IR (até ${VIRADA_DEADLINE_LABEL})!`
          : (promo40Active
            ? '20% OFF ativo! A partir de 4 IRs, ganhe 40% de desconto no total (até 25/12/2026)!'
            : 'Desconto máximo progressivo de 20% OFF aplicado!')
      };
    }
    return {
      maxDiscountPercent,
      nextTierCount: null,
      nextTierPercent: null,
      itemsMissingForMax: 0,
      upsellHint: isVirada
        ? 'Desconto máximo do Especial de Virada TB Bass IR: 40% OFF ativado (válido até 01/01/2027 às 12h de Manaus / 13h de Brasília)!'
        : (promo40Active
          ? '🎄 Desconto máximo Oferta de Natal de 40% OFF ativado (válido até 25/12/2026)!'
          : 'Desconto máximo progressivo de 20% OFF aplicado!')
    };
  }

  /**
   * Computes progressive cart pricing, checkout mode, and temporal 40% phase (natal/virada/normal).
   */
  function calculateCartPricing(rawIds, options = {}) {
    const promoPhase = getPromoPhase(options?.now);
    const promo40Active = promoPhase !== 'normal';
    const itemIds = sanitizeCartIds(rawIds);
    const items = itemIds.map((id) => IR_BY_ID.get(id));
    const cartKey = itemIds.join('+');
    const count = items.length;
    const originalTotal = roundCurrency(items.reduce((sum, item) => sum + item.preco, 0));
    const meta = buildUpsellMeta(count, promoPhase);

    if (count === 0) {
      return {
        items,
        itemIds,
        cartKey,
        count,
        originalTotal: 0,
        discountPercent: 0,
        discountAmount: 0,
        finalTotal: 0,
        matchedCombo: null,
        mode: 'empty',
        directCheckoutUrl: null,
        promoPhase,
        promo40Active,
        ...meta
      };
    }

    if (count === 1) {
      return {
        items,
        itemIds,
        cartKey,
        count,
        originalTotal,
        discountPercent: 0,
        discountAmount: 0,
        finalTotal: originalTotal,
        matchedCombo: null,
        mode: 'single',
        directCheckoutUrl: items[0].link,
        promoPhase,
        promo40Active,
        ...meta
      };
    }

    const discountPercent = resolveDiscountPercent(count, promo40Active);
    const finalTotal = roundCurrency(originalTotal * (1 - discountPercent / 100));
    const discountAmount = roundCurrency(originalTotal - finalTotal);

    return {
      items,
      itemIds,
      cartKey,
      count,
      originalTotal,
      discountPercent,
      discountAmount,
      finalTotal,
      matchedCombo: null,
      mode: 'dynamic',
      directCheckoutUrl: null,
      promoPhase,
      promo40Active,
      ...meta
    };
  }

  function addItemToCart(currentIds, irId) {
    if (typeof irId !== 'string' || !IR_BY_ID.has(irId)) {
      return sanitizeCartIds(currentIds);
    }
    return sanitizeCartIds([...(Array.isArray(currentIds) ? currentIds : []), irId]);
  }

  function removeItemFromCart(currentIds, irId) {
    return sanitizeCartIds((Array.isArray(currentIds) ? currentIds : []).filter((id) => id !== irId));
  }

  function readCartFromStorage(storage, key = STORAGE_KEY) {
    if (!storage || typeof storage.getItem !== 'function') return [];
    try {
      const raw = storage.getItem(key);
      if (!raw) return [];
      return sanitizeCartIds(JSON.parse(raw));
    } catch (_err) {
      return [];
    }
  }

  function writeCartToStorage(storage, rawIds, key = STORAGE_KEY) {
    const clean = sanitizeCartIds(rawIds);
    if (!storage || typeof storage.setItem !== 'function') return clean;
    try {
      storage.setItem(key, JSON.stringify(clean));
    } catch (_err) {
      // Ignore storage quota or private-browsing failures safely.
    }
    return clean;
  }

  return {
    STORAGE_KEY,
    NATAL_40_END_ISO,
    NATAL_40_END_MS,
    VIRADA_40_END_ISO,
    VIRADA_40_END_MANAUS_ISO,
    VIRADA_40_END_MS,
    getPromoPhase,
    isNatal40Active,
    isVirada40Active,
    isPromo40Active,
    BLACK_FRIDAY_40_END_ISO,
    BLACK_FRIDAY_40_END_MS,
    isBlackFriday40Active,
    IR_CATALOG_ITEMS,
    sanitizeCartIds,
    calculateCartPricing,
    addItemToCart,
    removeItemFromCart,
    readCartFromStorage,
    writeCartToStorage
  };
});
