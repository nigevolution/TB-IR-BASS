(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TBBassCartCoreUSD = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'tbbass_cart_usd_v1';

  const IR_CATALOG_ITEMS_USD = Object.freeze([
    { irId: 'fender-ultra-2', nome: 'Fender Ultra 2 IR', rank: 1, preco: 15.90, offerId: 'xt9fy3s', link: 'https://pay.cakto.com.br/xt9fy3s' },
    { irId: 'sadowsky-metroline', nome: 'Sadowsky Metroline Jazz IR', rank: 2, preco: 10.90, offerId: 'pfw8r6u', link: 'https://pay.cakto.com.br/pfw8r6u' },
    { irId: 'trb-jp2', nome: 'TRB JP2 IR', rank: 3, preco: 18.90, offerId: '7mvfuyw', link: 'https://pay.cakto.com.br/7mvfuyw' },
    { irId: 'sadowsky-m5', nome: 'Sadowsky M5 IR', rank: 4, preco: 18.90, offerId: 'h58eest', link: 'https://pay.cakto.com.br/h58eest' },
    { irId: 'bass-mods', nome: 'Bass Mods IR', rank: 5, preco: 15.90, offerId: '3acnsf3', link: 'https://pay.cakto.com.br/3acnsf3' },
    { irId: 'mtd', nome: 'MTD 535-24 IR', preco: 26.90, offerId: 'm8sr4ko', link: 'https://pay.cakto.com.br/m8sr4ko' },
    { irId: 'music-man', nome: 'Music Man IR', preco: 15.90, offerId: '3eqd7ce', link: 'https://pay.cakto.com.br/3eqd7ce' },
    { irId: 'fodera', nome: 'Fodera IR', preco: 23.90, offerId: '9js7qt5', link: 'https://pay.cakto.com.br/9js7qt5' },
    { irId: 'fender-1978', nome: 'Fender 1978 IR', preco: 20.90, offerId: '69vajfy', link: 'https://pay.cakto.com.br/69vajfy' },
    { irId: 'gl-l2500', nome: 'G&L L-2500 American IR', preco: 12.90, offerId: 'um9cuja', link: 'https://pay.cakto.com.br/um9cuja' },
    { irId: 'kubicki-ex-factor', nome: 'Kubicki Ex Factor IR', preco: 15.90, offerId: '3ev2a84', link: 'https://pay.cakto.com.br/3ev2a84' },
    { irId: 'fender-american-elite-2018', nome: 'Fender American Elite Jazz Bass 2018 IR', preco: 12.90, offerId: 'fcqenm6', link: 'https://pay.cakto.com.br/fcqenm6' },
    { irId: 'fodera-elite-dlx', nome: 'Fodera Elite DLX IR', preco: 20.90, offerId: '342pbfn', link: 'https://pay.cakto.com.br/342pbfn' },
    { irId: 'mtd-kingston-zx', nome: 'MTD Kingston ZX IR', preco: 18.90, offerId: '9or5ri4', link: 'https://pay.cakto.com.br/9or5ri4' },
    { irId: 'lakland-ss44-75', nome: 'Lakland SS44-75 IR', preco: 18.90, offerId: 'n6b2qva', link: 'https://pay.cakto.com.br/n6b2qva' },
    { irId: 'sadowsky-nyc', nome: 'Sadowsky NYC IR', preco: 18.90, offerId: 'd94w7b6', link: 'https://pay.cakto.com.br/d94w7b6' },
    { irId: 'swing', nome: 'Swing Guitars Jazz Deluxe IR', preco: 23.90, offerId: '33cyy3u', link: 'https://pay.cakto.com.br/33cyy3u' },
    { irId: 'mayones', nome: 'Mayones Jabba 5 IR', preco: 26.90, offerId: 'x9vq6y9', link: 'https://pay.cakto.com.br/x9vq6y9' },
    { irId: 'warwick-corvette', nome: 'Warwick ProSeries Corvette IR', preco: 20.90, offerId: '3emtcf5', link: 'https://pay.cakto.com.br/3emtcf5' },
    { irId: 'ken-smith', nome: 'Ken Smith IR', preco: 20.90, offerId: 'e4g9fu8', link: 'https://pay.cakto.com.br/e4g9fu8' }
  ].map((item) => Object.freeze(item)));

  const IR_BY_ID = new Map(IR_CATALOG_ITEMS_USD.map((item) => [item.irId, item]));

  function roundCurrency(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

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

  function resolveDiscountPercent(count) {
    if (count >= 4) return 30;
    if (count === 3) return 20;
    if (count === 2) return 10;
    return 0;
  }

  function calculateUsdCartPricing(rawIds) {
    const itemIds = sanitizeCartIds(rawIds);
    const items = itemIds.map((id) => IR_BY_ID.get(id));
    const count = items.length;
    const subtotal = roundCurrency(items.reduce((acc, item) => acc + Number(item.preco), 0));
    const discountPercent = resolveDiscountPercent(count);
    const discountAmount = roundCurrency(subtotal * (discountPercent / 100));
    const finalTotal = roundCurrency(subtotal - discountAmount);
    const mode = count === 1 ? 'single' : (count > 1 ? 'dynamic' : 'empty');

    return {
      mode,
      currency: 'USD',
      itemIds,
      items,
      count,
      subtotal,
      discountPercent,
      discountAmount,
      finalTotal,
      directCheckoutUrl: count === 1 ? items[0].link : null,
      cartKey: count > 0 ? `usd:${itemIds.join('|')}` : ''
    };
  }

  function formatUSD(amount) {
    return `$${roundCurrency(amount).toFixed(2)} USD`;
  }

  function loadCart(storage) {
    try {
      const store = storage || globalThis.localStorage;
      if (!store) return [];
      const parsed = JSON.parse(store.getItem(STORAGE_KEY) || '[]');
      return sanitizeCartIds(parsed);
    } catch (_err) {
      return [];
    }
  }

  function saveCart(ids, storage) {
    const clean = sanitizeCartIds(ids);
    try {
      const store = storage || globalThis.localStorage;
      if (store) store.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch (_err) {
      // ignore storage quota/privacy failures
    }
    return clean;
  }

  return {
    STORAGE_KEY,
    IR_CATALOG_ITEMS_USD,
    sanitizeCartIds,
    resolveDiscountPercent,
    calculateUsdCartPricing,
    formatUSD,
    loadCart,
    saveCart
  };
});
