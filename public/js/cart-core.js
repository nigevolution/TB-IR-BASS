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

  const BLACK_FRIDAY_COMBO_MATCHES = Object.freeze([
    {
      id: 'combo-bf-1-fender-ultra-sadowsky',
      nome: 'Combo Black Friday 1 — Fender Ultra + Sadowsky',
      itemIds: ['fender-ultra-2', 'sadowsky-metroline'],
      precoDe: 98,
      precoPor: 58.8,
      discountPercent: 40,
      link: 'https://pay.cakto.com.br/checkout/j4u72kk_1306867'
    },
    {
      id: 'combo-bf-2-musicman-trb-kensmith',
      nome: 'Combo Black Friday 2 — Music Man + TRB + Ken Smith',
      itemIds: ['ken-smith', 'music-man', 'trb-jp2'],
      precoDe: 207,
      precoPor: 144.9,
      discountPercent: 30,
      link: 'https://pay.cakto.com.br/checkout/ucc5muj_1306915'
    },
    {
      id: 'combo-bf-3-mtd-fodera-mayones',
      nome: 'Combo Black Friday 3 — MTD + Fodera + Mayones',
      itemIds: ['fodera', 'mayones', 'mtd'],
      precoDe: 287,
      precoPor: 195.79,
      discountPercent: 32,
      link: 'https://pay.cakto.com.br/checkout/6ijutsd_1306916'
    },
    {
      id: 'combo-bf-4-bassmods-sadowsky-swing',
      nome: 'Combo Black Friday 4 — Bass Mods + Sadowsky M5 + Swing',
      itemIds: ['bass-mods', 'sadowsky-m5', 'swing'],
      precoDe: 217,
      precoPor: 151.9,
      discountPercent: 30,
      link: 'https://pay.cakto.com.br/checkout/gmvb7rj_1306917'
    }
  ].map((combo) => Object.freeze({
    ...combo,
    cartKey: [...combo.itemIds].sort().join('+')
  })));

  const COMBO_BY_KEY = new Map(BLACK_FRIDAY_COMBO_MATCHES.map((c) => [c.cartKey, c]));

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

  /**
   * Computes pricing tier, Black Friday combo equivalence, and checkout mode.
   */
  function calculateCartPricing(rawIds) {
    const itemIds = sanitizeCartIds(rawIds);
    const items = itemIds.map((id) => IR_BY_ID.get(id));
    const cartKey = itemIds.join('+');
    const count = items.length;
    const originalTotal = roundCurrency(items.reduce((sum, item) => sum + item.preco, 0));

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
        upsellHint: 'Adicione 2 IRs para liberar 10% OFF ou 3+ IRs para 20% OFF.'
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
        upsellHint: 'Adicione +1 IR para ganhar 10% OFF automático (ou +2 IRs para 20% OFF).'
      };
    }

    const matchedCombo = COMBO_BY_KEY.get(cartKey) || null;
    if (matchedCombo) {
      const discountAmount = roundCurrency(originalTotal - matchedCombo.precoPor);
      return {
        items,
        itemIds,
        cartKey,
        count,
        originalTotal,
        discountPercent: matchedCombo.discountPercent,
        discountAmount,
        finalTotal: matchedCombo.precoPor,
        matchedCombo,
        mode: 'combo',
        directCheckoutUrl: matchedCombo.link,
        upsellHint: `Combo Black Friday detectado automaticamente (${matchedCombo.discountPercent}% OFF).`
      };
    }

    const discountPercent = count >= 3 ? 20 : 10;
    const finalTotal = roundCurrency(originalTotal * (1 - discountPercent / 100));
    const discountAmount = roundCurrency(originalTotal - finalTotal);
    const upsellHint = count === 2
      ? 'Adicione +1 IR e suba seu desconto de 10% para 20% OFF!'
      : 'Desconto máximo progressivo de 20% OFF aplicado!';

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
      upsellHint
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
    IR_CATALOG_ITEMS,
    BLACK_FRIDAY_COMBO_MATCHES,
    sanitizeCartIds,
    calculateCartPricing,
    addItemToCart,
    removeItemFromCart,
    readCartFromStorage,
    writeCartToStorage
  };
});
