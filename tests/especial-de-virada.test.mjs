import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const cartCorePath = path.join(root, 'public', 'js', 'cart-core.js');
const cartUiPath = path.join(root, 'public', 'js', 'cart-ui.js');
const catalogPath = path.join(root, 'netlify', 'functions', 'lib', 'cart-catalog.mjs');
const checkoutPath = path.join(root, 'netlify', 'functions', 'create-cart-checkout.mjs');

const NATAL_LAST_MS = Date.parse('2026-12-25T23:59:59.999-03:00');
const VIRADA_FIRST_MS = Date.parse('2026-12-26T00:00:00.000-03:00');
const VIRADA_LAST_BRT = Date.parse('2027-01-01T12:59:59.999-03:00');
const VIRADA_LAST_MANAUS = Date.parse('2027-01-01T11:59:59.999-04:00');
const NORMAL_FIRST_BRT = Date.parse('2027-01-01T13:00:00.000-03:00');
const NORMAL_FIRST_MANAUS = Date.parse('2027-01-01T12:00:00.000-04:00');
const NORMAL_FIRST_UTC = Date.parse('2027-01-01T16:00:00.000Z');

const QUAD_IDS = ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc']; // 4x 69 = 276

function loadCartCore() {
  delete require.cache[require.resolve(cartCorePath)];
  return require(cartCorePath);
}

test('fronteiras temporais exatas: Manaus (UTC-4) === Brasília (UTC-3) === UTC', () => {
  const core = loadCartCore();
  assert.equal(VIRADA_LAST_BRT, VIRADA_LAST_MANAUS);
  assert.equal(NORMAL_FIRST_BRT, NORMAL_FIRST_MANAUS);
  assert.equal(NORMAL_FIRST_BRT, NORMAL_FIRST_UTC);
  assert.equal(core.NATAL_40_END_ISO, '2026-12-25T23:59:59.999-03:00');
  assert.equal(core.VIRADA_40_END_ISO, '2027-01-01T13:00:00.000-03:00');
  assert.equal(core.VIRADA_40_END_MANAUS_ISO, '2027-01-01T12:00:00.000-04:00');

  assert.equal(core.getPromoPhase(NATAL_LAST_MS), 'natal');
  assert.equal(core.isNatal40Active(NATAL_LAST_MS), true);
  assert.equal(core.isVirada40Active(NATAL_LAST_MS), false);

  assert.equal(core.getPromoPhase(VIRADA_FIRST_MS), 'virada');
  assert.equal(core.isNatal40Active(VIRADA_FIRST_MS), false);
  assert.equal(core.isVirada40Active(VIRADA_FIRST_MS), true);
  assert.equal(core.isPromo40Active(VIRADA_FIRST_MS), true);

  assert.equal(core.getPromoPhase(VIRADA_LAST_MANAUS), 'virada');
  assert.equal(core.isVirada40Active(VIRADA_LAST_BRT), true);

  assert.equal(core.getPromoPhase(NORMAL_FIRST_MANAUS), 'normal');
  assert.equal(core.getPromoPhase(NORMAL_FIRST_BRT), 'normal');
  assert.equal(core.isVirada40Active(NORMAL_FIRST_UTC), false);
  assert.equal(core.isPromo40Active(NORMAL_FIRST_UTC), false);
  assert.equal(core.getPromoPhase('data-invalida'), 'normal');
  assert.equal(core.isPromo40Active('data-invalida'), false);
});

test('cart-core: descontos e textos por fase (Natal → Especial de Virada → Normal) sem contradição', () => {
  const core = loadCartCore();

  // Natal
  const natalQuad = core.calculateCartPricing(QUAD_IDS, { now: NATAL_LAST_MS });
  assert.equal(natalQuad.promoPhase, 'natal');
  assert.equal(natalQuad.promo40Active, true);
  assert.equal(natalQuad.discountPercent, 40);
  assert.equal(natalQuad.finalTotal, 165.6);
  assert.match(natalQuad.upsellHint, /Natal/i);

  // Virada (0, 1, 2, 3, 4+ IRs)
  for (const ids of [[], ['fodera'], ['sadowsky-metroline', 'fender-ultra-2'], ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75'], QUAD_IDS]) {
    const q = core.calculateCartPricing(ids, { now: VIRADA_FIRST_MS });
    assert.equal(q.promoPhase, 'virada');
    assert.equal(q.promo40Active, true);
    assert.match(q.upsellHint, /Especial de Virada/i);
    assert.doesNotMatch(q.upsellHint, /natal|25\/12|🎄/i);
  }
  const viradaPair = core.calculateCartPricing(['sadowsky-metroline', 'fender-ultra-2'], { now: VIRADA_FIRST_MS });
  assert.equal(viradaPair.discountPercent, 10);
  assert.equal(viradaPair.finalTotal, 88.2);
  const viradaTrio = core.calculateCartPricing(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75'], { now: VIRADA_LAST_MANAUS });
  assert.equal(viradaTrio.discountPercent, 20);
  assert.equal(viradaTrio.finalTotal, 165.6);
  const viradaQuad = core.calculateCartPricing(QUAD_IDS, { now: VIRADA_LAST_MANAUS });
  assert.equal(viradaQuad.discountPercent, 40);
  assert.equal(viradaQuad.finalTotal, 165.6);

  // Normal (pós 01/01/2027 12h Manaus / 13h BRT)
  for (const ids of [[], ['fodera'], ['sadowsky-metroline', 'fender-ultra-2'], ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75'], QUAD_IDS]) {
    const q = core.calculateCartPricing(ids, { now: NORMAL_FIRST_MANAUS });
    assert.equal(q.promoPhase, 'normal');
    assert.equal(q.promo40Active, false);
    assert.equal(q.maxDiscountPercent, 20);
    assert.doesNotMatch(q.upsellHint, /40%|natal|virada|25\/12|01\/01|🎄/i);
  }
  const normalQuad = core.calculateCartPricing(QUAD_IDS, { now: NORMAL_FIRST_BRT });
  assert.equal(normalQuad.discountPercent, 20);
  assert.equal(normalQuad.finalTotal, 220.8);
});

test('backend create-cart-checkout + cart-catalog compartilham fonte única nas fronteiras sem cache cruzado', async () => {
  const { resolveServerCartQuote } = await import(catalogPath);
  const { createCartCheckoutHandler } = await import(checkoutPath);

  const qVirada = resolveServerCartQuote(QUAD_IDS, { now: VIRADA_LAST_MANAUS });
  assert.equal(qVirada.discountPercent, 40);
  assert.equal(qVirada.priceCents, 16560);

  const qNormal = resolveServerCartQuote(QUAD_IDS, { now: NORMAL_FIRST_MANAUS });
  assert.equal(qNormal.discountPercent, 20);
  assert.equal(qNormal.priceCents, 22080);

  const seenCacheKeys = [];
  const makeDeps = (nowMs) => ({
    now: nowMs,
    getSql: () => async () => [],
    ensureSchema: async () => {},
    findCached: async (_sql, cartKey, priceCents) => {
      seenCacheKeys.push(`${cartKey}@${priceCents}`);
      return null;
    },
    checkRateLimit: async () => ({ allowed: true }),
    getAccessToken: async () => 'tok-test',
    createOffer: async (_tok, meta) => ({
      productId: 'prod-test',
      offerId: 'off-test',
      checkoutUrl: `https://pay.cakto.com.br/mock_${Math.round(meta.price * 100)}`
    }),
    syncWebhook: async () => {},
    saveCached: async (_sql, rec) => rec
  });

  const req = () => new Request('https://tbbassir.com.br/.netlify/functions/create-cart-checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ irIds: QUAD_IDS })
  });

  const resVirada = await createCartCheckoutHandler(req(), makeDeps(VIRADA_FIRST_MS));
  const bodyVirada = await resVirada.json();
  assert.equal(resVirada.status, 200);
  assert.equal(bodyVirada.discountPercent, 40);
  assert.equal(bodyVirada.total, 165.6);

  const resNormal = await createCartCheckoutHandler(req(), makeDeps(NORMAL_FIRST_BRT));
  const bodyNormal = await resNormal.json();
  assert.equal(resNormal.status, 200);
  assert.equal(bodyNormal.discountPercent, 20);
  assert.equal(bodyNormal.total, 220.8);

  assert.notEqual(seenCacheKeys[0], seenCacheKeys[1], 'cache key deve variar por priceCents na virada de 40% para 20%');
});

function runCartUiScenario({ nowIso, hostname = 'tbbassir.com.br', search = '', seedIds = [] }) {
  const coreSrc = fs.readFileSync(cartCorePath, 'utf8');
  const uiSrc = fs.readFileSync(cartUiPath, 'utf8');
  const els = new Map();
  const makeClassList = () => {
    const s = new Set();
    return {
      toggle: (k, f) => (f === undefined ? (s.has(k) ? (s.delete(k), false) : (s.add(k), true)) : (f ? (s.add(k), true) : (s.delete(k), false))),
      add: (...ks) => ks.forEach((k) => s.add(k)),
      remove: (...ks) => ks.forEach((k) => s.delete(k)),
      contains: (k) => s.has(k)
    };
  };
  const makeEl = (tag = 'div', id = '') => {
    const el = {
      tagName: tag.toUpperCase(), id, className: '', textContent: '', value: 0, max: 4,
      hidden: false, disabled: false, open: false, returnValue: '', dataset: {}, children: [], attrs: {},
      classList: makeClassList(),
      addEventListener: () => {}, dispatchEvent: () => {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      appendChild(c) { this.children.push(c); return c; },
      replaceChildren(...cs) { this.children = cs; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      insertAdjacentElement: () => {},
      querySelector: () => null
    };
    if (id) els.set(id, el);
    return el;
  };

  for (const id of [
    'tbCartHeaderBtn', 'tbCartDialog', 'tbCartCount', 'tbCartItems', 'tbCartHint',
    'tbCartProgress', 'tbCartSubtotal', 'tbCartDiscountLabel', 'tbCartDiscount', 'tbCartTotal',
    'tbCartError', 'tbCartCheckoutBtn', 'tbCartClearBtn', 'tbCartCloseBtn',
    'tbCartStickyBar', 'tbCartStickySummary', 'tbCartStickyTotal', 'tbCartStickyViewBtn',
    'tbCartStickyCheckoutBtn', 'tbCartLiveRegion',
    'tbKitProgress', 'tbKitMeterStatus', 'tbKitMeterSaving', 'tbKitQuickFillBtn',
    'tbBfBadge', 'tbBfText', 'tbBfCta', 'kitPromoTag', 'kitHeadline', 'kitSubcopy'
  ]) makeEl('div', id);

  const tier4State = makeEl('span', 'tier4State');
  const tier4Desc = makeEl('p', 'tier4Desc');
  const tier4Card = makeEl('article', 'tier4Card');
  tier4Card.dataset.tier = '4';
  tier4Card.querySelector = (sel) => (sel === '.kit-tier-state' ? tier4State : (sel === 'p' ? tier4Desc : null));

  const kitPayNote = makeEl('p', 'kitPayNote');
  const footerPromo = makeEl('p', 'footerPromo');
  const footerKitLink = makeEl('a', 'footerKitLink');
  const navKitLink = makeEl('a', 'navKitLink');
  const drawerKitLink = makeEl('a', 'drawerKitLink');

  const htmlEl = makeEl('html');
  const fakeNow = Date.parse(nowIso);
  const FakeDate = class extends Date { static now() { return fakeNow; } static parse(s) { return Date.parse(s); } };
  const store = new Map(seedIds.length ? [['tbbass_cart_v1', JSON.stringify(seedIds)]] : []);
  const ctx = {
    Date: FakeDate, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    HTMLDialogElement: function () {},
    localStorage: { getItem: (k) => store.get(k) || null, setItem: (k, v) => store.set(k, String(v)) },
    sessionStorage: { getItem: () => null },
    document: {
      readyState: 'complete',
      documentElement: htmlEl,
      getElementById: (id) => els.get(id) || null,
      querySelector: (sel) => {
        if (sel === '#kit-vitrine .kit-payment-note') return kitPayNote;
        if (sel === 'footer .tb-footer-promo-note') return footerPromo;
        if (sel === 'footer a[href="#kit-vitrine"]') return footerKitLink;
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === '#tbKitTierGrid [data-tier]') return [tier4Card];
        if (sel === '.tb-site-links a[href="#kit-vitrine"], #tbMobileDrawer a[href="#kit-vitrine"]') return [navKitLink, drawerKitLink];
        return [];
      },
      createElement: (t) => makeEl(t),
      addEventListener: () => {}
    }
  };
  ctx.HTMLDialogElement.prototype = { closedBy: 'any' };
  ctx.window = {
    location: { hostname, search, href: `https://${hostname}/${search}`, pathname: '/' },
    localStorage: ctx.localStorage,
    sessionStorage: ctx.sessionStorage,
    addEventListener: () => {}
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(coreSrc, ctx);
  ctx.window.TBBassCartCore = ctx.TBBassCartCore;
  vm.runInNewContext(uiSrc, ctx);

  return {
    phase: htmlEl.dataset.promoPhase,
    bfBadge: els.get('tbBfBadge').textContent,
    bfText: els.get('tbBfText').textContent,
    bfCta: els.get('tbBfCta').textContent,
    kitPromoTag: els.get('kitPromoTag').textContent,
    kitHeadline: els.get('kitHeadline').textContent,
    kitSubcopy: els.get('kitSubcopy').textContent,
    tier4Hidden: tier4Card.hidden,
    tier4State: tier4State.textContent,
    tier4Desc: tier4Desc.textContent,
    kitPayNote: kitPayNote.textContent,
    kitMeterStatus: els.get('tbKitMeterStatus').textContent,
    kitQuickFill: els.get('tbKitQuickFillBtn').textContent,
    footerPromo: footerPromo.textContent,
    footerKitLink: footerKitLink.textContent,
    navKitLink: navKitLink.textContent,
    drawerKitLink: drawerKitLink.textContent,
    cartEmpty: els.get('tbCartItems').children[0]?.textContent || '',
    cartHint: els.get('tbCartHint').textContent,
    discountLabel: els.get('tbCartDiscountLabel').textContent,
    progressMax: els.get('tbKitProgress').max
  };
}

test('cart-ui: Especial de Virada (26/12–01/01) limpa 100% de Natal e mantém 40% OFF em todos os textos', () => {
  const ui = runCartUiScenario({ nowIso: '2026-12-26T00:00:00-03:00' });
  assert.equal(ui.phase, 'virada');
  assert.equal(ui.tier4Hidden, false);
  assert.equal(ui.progressMax, 4);
  const allCopy = [
    ui.bfBadge, ui.bfText, ui.bfCta, ui.kitPromoTag, ui.kitHeadline, ui.kitSubcopy,
    ui.tier4State, ui.tier4Desc, ui.kitPayNote, ui.kitMeterStatus, ui.kitQuickFill,
    ui.footerPromo, ui.footerKitLink, ui.navKitLink, ui.drawerKitLink, ui.cartEmpty, ui.cartHint
  ].join(' | ');
  assert.match(ui.bfBadge, /Especial de Virada TB Bass IR/i);
  assert.match(ui.kitHeadline, /Especial de Virada TB Bass IR/i);
  assert.match(ui.bfText, /01\/01\/2027/);
  assert.match(ui.bfText, /Manaus/i);
  assert.match(ui.bfText, /Bras[íi]lia/i);
  assert.match(ui.footerPromo, /Especial de Virada/i);
  assert.doesNotMatch(allCopy, /natal|25\/12|🎄/i, 'nenhuma referência de Natal pode restar em 26/12–01/01');
});

test('cart-ui: pós-01/01/2027 12h Manaus (13h BRT) volta à regra normal (20% max) sem Natal, Virada ou 40%', () => {
  const ui = runCartUiScenario({ nowIso: '2027-01-01T12:00:00-04:00', seedIds: QUAD_IDS });
  assert.equal(ui.phase, 'normal');
  assert.equal(ui.tier4Hidden, true);
  assert.equal(ui.progressMax, 3);
  assert.equal(ui.discountLabel, 'Desconto (20% OFF)');
  const allCopy = [
    ui.bfBadge, ui.bfText, ui.bfCta, ui.kitPromoTag, ui.kitHeadline, ui.kitSubcopy,
    ui.kitPayNote, ui.kitMeterStatus, ui.footerPromo, ui.footerKitLink, ui.navKitLink,
    ui.drawerKitLink, ui.cartHint
  ].join(' | ');
  assert.doesNotMatch(allCopy, /40%|natal|virada|25\/12|01\/01|🎄/i, 'nenhuma menção a 40%, Natal ou Virada pode restar após término');
});

test('cart-ui: ?tb_preview_now funciona apenas em 127.0.0.1/localhost e é ignorado em produção', () => {
  const prodIgnored = runCartUiScenario({
    nowIso: '2027-01-01T13:00:00-03:00',
    hostname: 'tbbassir.com.br',
    search: '?tb_preview_now=2026-12-26T12:00:00-03:00'
  });
  assert.equal(prodIgnored.phase, 'normal', 'produção deve ignorar query param de simulação');

  const localAllowed = runCartUiScenario({
    nowIso: '2026-12-24T12:00:00-03:00',
    hostname: '127.0.0.1',
    search: '?tb_preview_now=2026-12-26T12:00:00-03:00'
  });
  assert.equal(localAllowed.phase, 'virada', '127.0.0.1 deve permitir simular Especial de Virada');
});

test('21 páginas SEO e generate-seo-pages.mjs usam fallback neutro e cache-bust ?v=20261223-virada', () => {
  const core = loadCartCore();
  const homeHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const coreVer = homeHtml.match(/js\/cart-core\.js\?v=([^"']+)/)?.[1];
  const uiVer = homeHtml.match(/js\/cart-ui\.js\?v=([^"']+)/)?.[1];
  assert.equal(coreVer, '20261223-virada');
  assert.equal(uiVer, '20261223-virada');

  const seoTargets = [
    path.join(root, 'tools', 'generate-seo-pages.mjs'),
    path.join(root, 'public', 'ir-para-baixo', 'index.html'),
    ...core.IR_CATALOG_ITEMS.map((item) => path.join(root, 'public', 'ir', item.irId, 'index.html'))
  ];
  assert.equal(seoTargets.length, 22);

  for (const filePath of seoTargets) {
    const label = path.relative(root, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    assert.match(content, /id="tbCartHint" class="tb-cart-hint">Adicione 2 ou mais IRs para desconto progressivo automático no carrinho\.<\/div>/, `${label} deve ter fallback neutro`);
    assert.match(content, new RegExp(`/js/cart-core\\.js\\?v=${coreVer}`), `${label} deve usar cart-core.js?v=${coreVer}`);
    assert.match(content, new RegExp(`/js/cart-ui\\.js\\?v=${uiVer}`), `${label} deve usar cart-ui.js?v=${uiVer}`);
    assert.doesNotMatch(content, /Oferta de Natal|25\/12\/2026|40% OFF|Especial de Virada|01\/01\/2027|20261214-natal|🎄/i, `${label} não deve conter copy sazonal expirável nem cache-bust antigo`);
  }
});

test('cart-ui em DOM reduzido de página SEO aplica corretamente natal, virada e normal sem quebrar', () => {
  const coreSrc = fs.readFileSync(cartCorePath, 'utf8');
  const uiSrc = fs.readFileSync(cartUiPath, 'utf8');

  function runSeoDomAt(nowIso) {
    const els = new Map();
    const makeEl = (tag = 'div', id = '') => {
      const el = {
        tagName: tag.toUpperCase(), id, className: '', textContent: '', value: 0, max: 4,
        hidden: false, disabled: false, open: false, returnValue: '', dataset: {}, children: [],
        classList: { toggle: () => false, add: () => {}, remove: () => {}, contains: () => false },
        addEventListener: () => {}, dispatchEvent: () => {}, setAttribute: () => {}, getAttribute: () => null,
        appendChild: (c) => (el.children.push(c), c), replaceChildren: (...cs) => { el.children = cs; },
        showModal: () => { el.open = true; }, close: () => { el.open = false; },
        insertAdjacentElement: () => {}, querySelector: () => null
      };
      if (id) els.set(id, el);
      return el;
    };
    for (const id of [
      'tbCartHeaderBtn', 'tbCartDialog', 'tbCartCount', 'tbCartItems', 'tbCartHint',
      'tbCartProgress', 'tbCartSubtotal', 'tbCartDiscountLabel', 'tbCartDiscount', 'tbCartTotal',
      'tbCartError', 'tbCartCheckoutBtn', 'tbCartClearBtn', 'tbCartCloseBtn',
      'tbCartStickyBar', 'tbCartStickySummary', 'tbCartStickyTotal', 'tbCartStickyViewBtn',
      'tbCartStickyCheckoutBtn', 'tbCartLiveRegion'
    ]) makeEl('div', id);

    const htmlEl = makeEl('html');
    const fakeNow = Date.parse(nowIso);
    const FakeDate = class extends Date { static now() { return fakeNow; } static parse(s) { return Date.parse(s); } };
    const ctx = {
      Date: FakeDate, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
      HTMLDialogElement: function () {},
      localStorage: { getItem: () => null, setItem: () => {} },
      sessionStorage: { getItem: () => null },
      document: {
        readyState: 'complete', documentElement: htmlEl,
        getElementById: (id) => els.get(id) || null,
        querySelector: () => null, querySelectorAll: () => [],
        createElement: (t) => makeEl(t), addEventListener: () => {}
      }
    };
    ctx.HTMLDialogElement.prototype = { closedBy: 'any' };
    ctx.window = {
      location: { hostname: 'tbbassir.com.br', search: '', href: 'https://tbbassir.com.br/ir/fender-ultra-2/', pathname: '/ir/fender-ultra-2/' },
      localStorage: ctx.localStorage, sessionStorage: ctx.sessionStorage, addEventListener: () => {}
    };
    ctx.globalThis = ctx;
    vm.runInNewContext(coreSrc, ctx);
    ctx.window.TBBassCartCore = ctx.TBBassCartCore;
    vm.runInNewContext(uiSrc, ctx);
    return {
      phase: htmlEl.dataset.promoPhase,
      hint: els.get('tbCartHint').textContent,
      empty: els.get('tbCartItems').children[0]?.textContent || '',
      progressMax: els.get('tbCartProgress').max
    };
  }

  const natal = runSeoDomAt('2026-12-24T12:00:00-03:00');
  assert.equal(natal.phase, 'natal');
  assert.equal(natal.progressMax, 4);
  assert.match(natal.hint, /Oferta de Natal/i);
  assert.match(natal.hint, /40% OFF/);

  const virada = runSeoDomAt('2026-12-26T12:00:00-03:00');
  assert.equal(virada.phase, 'virada');
  assert.equal(virada.progressMax, 4);
  assert.match(virada.hint, /Especial de Virada TB Bass IR/i);
  assert.match(virada.hint, /40% OFF/);
  assert.doesNotMatch(`${virada.hint} ${virada.empty}`, /natal|25\/12|🎄/i);

  const normal = runSeoDomAt('2027-01-01T12:00:00-04:00');
  assert.equal(normal.phase, 'normal');
  assert.equal(normal.progressMax, 3);
  assert.doesNotMatch(`${normal.hint} ${normal.empty}`, /40%|natal|virada|25\/12|01\/01|🎄/i);
});
