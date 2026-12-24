import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const publicHtmlPath = path.join(root, 'public', 'index.html');
const rootHtmlPath = path.join(root, 'index.html');
const cartUiPath = path.join(root, 'public', 'js', 'cart-ui.js');

test('HTML inclui botão de carrinho no header, dialog nativo, CSS seguro e scripts de carrinho', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  const rootHtml = fs.readFileSync(rootHtmlPath, 'utf8');
  assert.equal(html, rootHtml, 'index.html deve permanecer espelhado byte-a-byte com public/index.html');

  assert.match(html, /class="tb-nav-actions"[\s\S]*?id="tbCartHeaderBtn"/);
  assert.match(html, /id="tbCartCount"/);
  assert.match(html, /<dialog\s+id="tbCartDialog"[^>]*closedby="any"[^>]*aria-labelledby="tbCartTitle"/);
  assert.match(html, /id="tbCartHint"[^>]*>Adicione 2 IRs para 10% OFF, 3 para 20% ou 4\+ para 40% OFF na Oferta de Natal \(até 25\/12\/2026\)\.</);
  assert.match(html, /<progress\s+id="tbCartProgress"[^>]*max="4"/);
  assert.match(html, /<progress\s+id="tbKitProgress"[^>]*max="4"/);
  assert.doesNotMatch(html, /::-webkit-progress-value,\s*[^{]*::-moz-progress-bar/);
  assert.doesNotMatch(html, /<dialog\s+id="tbCartDialog"[^>]*(role="dialog"|aria-modal)/);
  assert.match(html, /dialog:modal\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(html, /dialog::backdrop\s*\{[^}]*overflow:\s*hidden;[^}]*overscroll-behavior:\s*contain/);
  assert.match(html, /<script src="js\/cart-core\.js\?v=[^"]+"><\/script>/);
  assert.match(html, /<script src="js\/cart-ui\.js\?v=[^"]+"><\/script>/);
});

test('cart-ui.js usa DOM seguro sem innerHTML dinâmico, separa .add-to-cart-btn de .buy-btn e isola TrackPilot', () => {
  assert.equal(fs.existsSync(cartUiPath), true, 'public/js/cart-ui.js deve existir');
  const ui = fs.readFileSync(cartUiPath, 'utf8');

  assert.match(ui, /\.add-to-cart-btn/);
  assert.doesNotMatch(ui, /className\s*=\s*['"][^'"]*buy-btn/);
  assert.doesNotMatch(ui, /\.innerHTML\s*=/);
  assert.match(ui, /createElement\(/);
  assert.match(ui, /textContent\s*=/);
  assert.match(ui, /isTrackPilotCampaignPage/);
  assert.match(ui, /showModal\(\)/);
  assert.match(ui, /returnValue\s*=\s*['"]['"]/);
  assert.match(ui, /'closedBy'\s+in\s+HTMLDialogElement\.prototype/);
  assert.match(ui, /\/\.netlify\/functions\/create-cart-checkout/);
  assert.match(ui, /begin_checkout/);
  assert.match(ui, /window\.location\.href\s*=/);
  assert.doesNotMatch(ui, /window\.open\s*\(/);
});

test('carrinho inclui aviso PIX/juros, miniaturas studio-v2, barra fixa, live region e páginas SEO', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  const ui = fs.readFileSync(cartUiPath, 'utf8');

  assert.match(html, /id="tbCartLiveRegion"[^>]*aria-live="polite"/);
  assert.match(html, /id="tbCartStickyBar"[^>]*hidden/);
  assert.match(html, /class="tb-cart-payment-note"[^>]*>[\s\S]*acréscimo de juros/);
  assert.match(html, /<ul[^>]*id="tbCartItems"[^>]*role="list"/);
  assert.match(html, /tb-has-cart-bar[\s\S]*scroll-padding-bottom/);

  assert.match(ui, /AbortController/);
  assert.match(ui, /pageshow/);
  assert.match(ui, /tb-cart-item-thumb/);
  assert.match(ui, /studio-v2/);
  assert.match(ui, /tbCartStickyBar/);
  assert.match(ui, /tbCartLiveRegion/);
  assert.match(ui, /data-cart-ir-id/);

  const seoPage = fs.readFileSync(path.join(root, 'public', 'ir', 'fender-ultra-2', 'index.html'), 'utf8');
  const hubPage = fs.readFileSync(path.join(root, 'public', 'ir-para-baixo', 'index.html'), 'utf8');
  assert.match(seoPage, /id="tbCartDialog"/);
  assert.match(seoPage, /id="tbCartProgress"/);
  assert.match(seoPage, /id="tbCartHint"[^>]*>[^<]*desconto progressivo automático no carrinho/i);
  assert.doesNotMatch(seoPage, /Oferta de Natal|25\/12\/2026|40% OFF|20261214-natal/i);
  assert.match(seoPage, /data-cart-ir-id="fender-ultra-2"/);
  assert.match(seoPage, /\/js\/cart-core\.js\?v=20261223-virada/);
  assert.match(seoPage, /\/js\/cart-ui\.js\?v=20261223-virada/);
  assert.match(hubPage, /id="tbCartDialog"/);
  assert.match(hubPage, /id="tbCartProgress"/);
  assert.match(hubPage, /data-cart-ir-id="fender-ultra-2"/);
  assert.doesNotMatch(hubPage, /Oferta de Natal|25\/12\/2026|40% OFF|20261214-natal/i);
});

test('runtime: submitCheckout só dispara gtag após checkoutUrl válida e toggleItem não abre dialog ao adicionar', async () => {
  const vm = await import('node:vm');
  const core = fs.readFileSync(path.join(root, 'public', 'js', 'cart-core.js'), 'utf8');
  const ui = fs.readFileSync(cartUiPath, 'utf8');

  const els = new Map();
  const makeClassList = () => {
    const set = new Set();
    return {
      toggle: (k, force) => (force === undefined ? (set.has(k) ? (set.delete(k), false) : (set.add(k), true)) : (force ? (set.add(k), true) : (set.delete(k), false))),
      add: (...ks) => ks.forEach((k) => set.add(k)),
      remove: (...ks) => ks.forEach((k) => set.delete(k)),
      contains: (k) => set.has(k)
    };
  };
  const makeEl = (tag = 'div', id = '') => {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: '',
      textContent: '',
      value: 0,
      max: 4,
      hidden: false,
      disabled: false,
      open: false,
      returnValue: '',
      dataset: {},
      children: [],
      classList: makeClassList(),
      addEventListener: (t, fn) => {
        if (!listeners.has(t)) listeners.set(t, []);
        listeners.get(t).push(fn);
      },
      dispatchEvent: (ev) => (listeners.get(ev.type) || []).forEach((fn) => fn(ev)),
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      appendChild: (c) => (el.children.push(c), c),
      replaceChildren: (...cs) => { el.children = cs; },
      showModal: () => { el.open = true; },
      close: () => { el.open = false; el.dispatchEvent({ type: 'close' }); },
      insertAdjacentElement: () => {},
      querySelector: () => null,
      click: async () => {
        for (const fn of (listeners.get('click') || [])) {
          await fn({ type: 'click', target: el });
        }
      }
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
    'tbBfBadge', 'tbBfText', 'kitPromoTag', 'kitHeadline'
  ]) makeEl('div', id);

  const cardBtn1 = makeEl('button');
  cardBtn1.dataset.cartIrId = 'fodera';
  const cardBtn2 = makeEl('button');
  cardBtn2.dataset.cartIrId = 'mtd';
  const cardBtn3 = makeEl('button');
  cardBtn3.dataset.cartIrId = 'fender-1978';
  const cardBtn4 = makeEl('button');
  cardBtn4.dataset.cartIrId = 'music-man';
  const docListeners = new Map();
  const gtagCalls = [];
  const storage = new Map();
  let fetchMode = 'fail';
  let fakeNowMs = Date.parse('2026-12-07T15:00:00-03:00');
  const FakeDate = class extends Date {
    static now() { return fakeNowMs; }
    static parse(s) { return Date.parse(s); }
  };

  const ctx = {
    Date: FakeDate,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    HTMLDialogElement: function () {},
    gtag: (...args) => gtagCalls.push(args),
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v))
    },
    sessionStorage: { getItem: () => null },
    fetch: async () => {
      if (fetchMode === 'fail') {
        return { ok: false, status: 500, json: async () => ({ error: 'Falha teste' }) };
      }
      return { ok: true, status: 200, json: async () => ({ checkoutUrl: 'https://pay.cakto.com.br/ok99' }) };
    },
    document: {
      readyState: 'complete',
      documentElement: makeEl('html'),
      getElementById: (id) => els.get(id) || null,
      querySelectorAll: (sel) => {
        if (sel.includes('data-cart-ir-id')) return [cardBtn1, cardBtn2, cardBtn3, cardBtn4];
        return [];
      },
      createElement: (tag) => makeEl(tag),
      addEventListener: (t, fn) => {
        if (!docListeners.has(t)) docListeners.set(t, []);
        docListeners.get(t).push(fn);
      }
    }
  };
  ctx.HTMLDialogElement.prototype = { closedBy: 'any' };
  ctx.window = {
    location: { href: 'https://tbbassir.com.br/', search: '', pathname: '/' },
    localStorage: ctx.localStorage,
    sessionStorage: ctx.sessionStorage,
    gtag: ctx.gtag,
    addEventListener: () => {}
  };
  ctx.globalThis = ctx;

  vm.runInNewContext(core, ctx);
  ctx.window.TBBassCartCore = ctx.TBBassCartCore;
  vm.runInNewContext(ui, ctx);

  await cardBtn1.click();
  assert.equal(els.get('tbCartDialog').open, false, 'adicionar 1º item não deve abrir modal bloqueante');
  assert.equal(els.get('tbCartStickyBar').hidden, false, 'barra fixa deve aparecer com item no carrinho');
  assert.equal(els.get('tbCartProgress').value, 1);
  assert.match(els.get('tbCartLiveRegion').textContent, /Fodera IR/);

  await cardBtn2.click();
  assert.equal(els.get('tbCartCount').textContent, '2');
  assert.equal(els.get('tbCartDiscountLabel').textContent, 'Desconto (10% OFF)');

  await cardBtn3.click();
  assert.equal(els.get('tbCartDiscountLabel').textContent, 'Desconto (20% OFF)');
  assert.match(els.get('tbCartHint').textContent, /40%/);

  await cardBtn4.click();
  assert.equal(els.get('tbCartCount').textContent, '4');
  assert.equal(els.get('tbCartDiscountLabel').textContent, 'Desconto (40% OFF)');
  assert.equal(els.get('tbCartProgress').value, 4);
  assert.equal(els.get('tbKitProgress').value, 4);

  await els.get('tbCartCheckoutBtn').click();
  assert.equal(gtagCalls.length, 0, 'não deve disparar conversão/begin_checkout quando create-cart-checkout falha');
  assert.match(els.get('tbCartError').textContent, /Falha teste/);
  assert.equal(els.get('tbCartCheckoutBtn').disabled, false);

  fetchMode = 'ok';
  await els.get('tbCartCheckoutBtn').click();
  assert.equal(gtagCalls.length, 2, 'deve disparar begin_checkout + conversion apenas após resposta ok');
  assert.equal(ctx.window.location.href, 'https://pay.cakto.com.br/ok99');

  // Após expiração (01/01/2027 12h Manaus / 13h BRT), UI cai para 20% máximo e oculta promessa de 40%
  fakeNowMs = Date.parse('2027-01-01T13:00:00.000-03:00');
  const ctxExpired = { ...ctx, Date: FakeDate, window: { ...ctx.window } };
  vm.runInNewContext(core, ctxExpired);
  ctxExpired.window.TBBassCartCore = ctxExpired.TBBassCartCore;
  vm.runInNewContext(ui, ctxExpired);
  assert.equal(els.get('tbCartDiscountLabel').textContent, 'Desconto (20% OFF)');
  assert.equal(els.get('tbCartProgress').max, 3);
  assert.doesNotMatch(els.get('tbBfText').textContent, /40%/);
});
