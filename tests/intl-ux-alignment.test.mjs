import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import cartCoreUsd from '../public/js/cart-core-usd.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const OFFICIAL_WHATSAPP = 'https://wa.me/message/3QND546Y75L3M1';
const VALID_IR_IDS = new Set(cartCoreUsd.IR_CATALOG_ITEMS_USD.map((p) => p.irId));

const LOCALES = {
  en: {
    file: path.join(ROOT, 'public', 'en', 'index.html'),
    watchLabel: 'Hear the transformation',
    ariaPrefix: 'Hear the transformation for ',
    meterTotal: '30% OFF your total',
    support24: /24 business hours/i,
    support14d: /14-day/i,
    supportStrings: /fresh or lightly used strings/i,
    compatWav: /Immediate release/i,
    compat14d: /After 14 days/i,
    refundHref: '/en/refund/'
  },
  es: {
    file: path.join(ROOT, 'public', 'es', 'index.html'),
    watchLabel: 'Escucha la transformación',
    ariaPrefix: 'Escucha la transformación de ',
    meterTotal: '30% de descuento en el total',
    support24: /24 horas hábiles/i,
    support14d: /14 días/i,
    supportStrings: /cuerdas nuevas o seminuevas/i,
    compatWav: /Liberación inmediata/i,
    compat14d: /A los 14 días/i,
    refundHref: '/es/reembolso/'
  },
  'pt-pt': {
    file: path.join(ROOT, 'public', 'pt-pt', 'index.html'),
    watchLabel: 'Ouve a transformação',
    ariaPrefix: 'Ouve a transformação de ',
    meterTotal: '30% de desconto no total',
    support24: /24 horas úteis/i,
    support14d: /14 dias/i,
    supportStrings: /cordas novas ou pouco usadas/i,
    compatWav: /Libertação imediata/i,
    compat14d: /Após 14 dias/i,
    refundHref: '/pt-pt/reembolso/'
  }
};

const storeIntlSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'store-intl.js'), 'utf8');

function extractSection(html, tag, id) {
  const re = new RegExp(`<${tag}\\b[^>]*id="${id}"[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = html.match(re);
  return m ? m[0] : '';
}

function runStoreIntlForLocale(localeKey) {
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
  const grid = {
    children: [],
    innerHTML: '',
    appendChild(child) {
      this.children.push(child);
      return child;
    }
  };
  const makeEl = (tag = 'div', id = '') => {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: '',
      textContent: '',
      innerHTML: '',
      value: '',
      max: 4,
      hidden: false,
      disabled: false,
      open: false,
      dataset: {},
      attrs: {},
      classList: makeClassList(),
      addEventListener: () => {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      querySelector: () => null,
      querySelectorAll: () => []
    };
    if (id) els.set(id, el);
    return el;
  };
  els.set('produtos', grid);
  for (const id of [
    'tbCartHeaderBtn', 'tbCartCount', 'tbKitMeterStatus', 'tbKitMeterSaving', 'tbKitProgress',
    'tbCartItems', 'tbCartHint', 'tbCartProgress', 'tbCartSubtotal', 'tbCartDiscountLabel',
    'tbCartDiscount', 'tbCartTotal', 'tbCartCheckoutBtn', 'tbCartClearBtn', 'tbCartError',
    'tbCartStickyBar', 'tbCartStickySummary', 'tbCartStickyTotal', 'catalogCount',
    'catalogEmptyState', 'catalogSearch', 'tbCartDialog'
  ]) makeEl('div', id);

  const ctx = {
    URLSearchParams,
    Date,
    console,
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      cookie: '',
      documentElement: makeEl('html'),
      body: { appendChild: (c) => c },
      getElementById: (id) => els.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (t) => makeEl(t),
      addEventListener: () => {}
    }
  };
  ctx.window = {
    TB_INTL_LOCALE: localeKey,
    TBBassCartCoreUSD: cartCoreUsd,
    location: { search: '', href: `https://tbbassir.com.br/${localeKey}/` },
    localStorage: ctx.localStorage
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(storeIntlSrc, ctx);
  return {
    cards: grid.children,
    meterStatus: els.get('tbKitMeterStatus').textContent,
    hasOpenCardVideoModal: typeof ctx.window.openCardVideoModal === 'function',
    window: ctx.window,
    document: ctx.document
  };
}

for (const [localeKey, cfg] of Object.entries(LOCALES)) {
  test(`${localeKey}: store-intl.js adapta botão "Escute a transformação" nos 20 cards e expõe openCardVideoModal`, () => {
    const res = runStoreIntlForLocale(localeKey);
    assert.equal(res.cards.length, 20, `${localeKey} deve renderizar 20 cards USD`);
    for (const card of res.cards) {
      const m = card.innerHTML.match(/<button\b[^>]*class="tb-card-video-btn"[^>]*>([\s\S]*?)<\/button>/);
      assert.ok(m, `card ${card.dataset.itemId} deve ter .tb-card-video-btn`);
      assert.match(m[0], /<span class="tb-card-video-btn-icon" aria-hidden="true"><\/span>/);
      assert.match(m[0], new RegExp(`<span>${cfg.watchLabel}</span>`));
      assert.match(m[0], new RegExp(`aria-label="${cfg.ariaPrefix}`));
      assert.doesNotMatch(m[0], /Watch Video|Ver Video|Ver Vídeo/);
    }
    assert.equal(res.hasOpenCardVideoModal, true, `${localeKey} deve expor window.openCardVideoModal`);
    assert.ok(res.meterStatus.includes(cfg.meterTotal), `${localeKey} meterStatus vazio deve conter "${cfg.meterTotal}" (recebido: ${res.meterStatus})`);
    assert.doesNotMatch(res.meterStatus, /40%|25\/12\/2026/);
  });

  test(`${localeKey}: compatibilidade separada em 3 blocos (WAV IR, AM4Data, NAM) sem Zoom B1/B3n`, () => {
    const html = fs.readFileSync(cfg.file, 'utf8');
    const strip = html.match(/<div class="devices-strip"[\s\S]*?<\/div>\s*<section id="feedbacks-reais"/i)?.[0] || '';
    assert.ok(strip, `${localeKey} deve manter .devices-strip antes de #feedbacks-reais`);
    assert.match(strip, /tb-compat-card is-wav/);
    assert.match(strip, /tb-compat-card is-am4/);
    assert.match(strip, /tb-compat-card is-nam/);
    assert.match(strip, cfg.compatWav);
    assert.match(strip, cfg.compat14d);
    assert.doesNotMatch(html, /(?<!\d)7-?\s*(days|day|días|día|dias|dia)\b/i, `${localeKey} não deve manter 7 dias em nenhum trecho da loja internacional`);
    assert.doesNotMatch(storeIntlSrc, /(?<!\d)7-?\s*(days|day|días|día|dias|dia)\b/i, `store-intl.js não deve manter 7 dias`);
    assert.match(strip, /M-EFCS/);
    assert.match(strip, /CubeSuite/);
    assert.doesNotMatch(strip, /Zoom B1 Four|Zoom B3n/i);

    const faq = extractSection(html, 'section', 'faq');
    assert.match(faq, /tb-faq-compat-list/);
    assert.equal((faq.match(/tb-faq-compat-item/g) || []).length, 3, `${localeKey} #faq deve separar 3 formatos`);
    assert.doesNotMatch(faq, /Zoom B1 Four|Zoom B3n/i);
  });

  test(`${localeKey}: #video-demo destaca comparação dos 20 timbres via openCardVideoModal`, () => {
    const html = fs.readFileSync(cfg.file, 'utf8');
    const demo = extractSection(html, 'section', 'video-demo');
    assert.match(demo, /tb-demo-compare-strip/);
    const calls = [...demo.matchAll(/openCardVideoModal\('([^']+)'\)/g)].map((m) => m[1]);
    assert.ok(calls.length >= 4, `${localeKey} #video-demo deve oferecer atalhos openCardVideoModal`);
    for (const id of calls) {
      assert.ok(VALID_IR_IDS.has(id), `${localeKey} irId inválido em openCardVideoModal: ${id}`);
    }
    assert.match(demo, /data-demo-audio="en"/);
    assert.match(demo, /data-demo-audio="es"/);
    assert.match(demo, /data-demo-audio="pt"/);
  });

  test(`${localeKey}: #suporte-pos-compra claro, sem Art. 49 CDC e preservando exatamente 2 links WhatsApp`, () => {
    const html = fs.readFileSync(cfg.file, 'utf8');
    const support = extractSection(html, 'section', 'suporte-pos-compra');
    assert.ok(support, `${localeKey} deve possuir #suporte-pos-compra`);
    assert.match(support, cfg.support24);
    assert.match(support, cfg.support14d);
    assert.doesNotMatch(support, /(?<!\d)7-?\s*(days|day|días|día|dias|dia)\b/i, `${localeKey} #suporte-pos-compra não deve manter 7 dias`);
    assert.match(support, cfg.supportStrings);
    assert.ok(support.includes(`href="${cfg.refundHref}"`), `${localeKey} #suporte-pos-compra deve linkar ${cfg.refundHref}`);
    assert.ok(!support.includes('href="/politica-de-devolucao/"'), `${localeKey} #suporte-pos-compra não deve linkar página BR`);
    assert.match(support, /href="#tbFooterSupport"/);
    assert.doesNotMatch(support, /CDC|Art\.\s*49/i);
    assert.match(html, /id="tbFooterSupport"/);

    const waTags = html.match(/<a\b[^>]*\btb-whatsapp-direct\b[^>]*>/gi) || [];
    assert.equal(waTags.length, 2, `${localeKey} deve preservar exatamente 2 links tb-whatsapp-direct`);
    for (const tag of waTags) {
      assert.ok(tag.includes(`href="${OFFICIAL_WHATSAPP}"`));
    }
  });

  test(`${localeKey}: promo USD mantém 10/20/30% sem 40% nem 25/12/2026 e atualiza cache-bust`, () => {
    const html = fs.readFileSync(cfg.file, 'utf8');
    const htmlWithoutStyle = html.replace(/<style>[\s\S]*?<\/style>/gi, '');
    assert.doesNotMatch(htmlWithoutStyle, /40%|25\/12\/2026|pelo pre[cç]o de 3|price of 3|precio de 3/i);
    assert.match(html, /10% OFF/);
    assert.match(html, /20% OFF/);
    assert.match(html, /30% OFF/);
    assert.match(html, /class="tb-footer-promo-note"/);
    assert.ok(html.includes(cfg.meterTotal), `${localeKey} fallback #tbKitMeterStatus deve conter "${cfg.meterTotal}"`);
    const scriptMatch = html.match(/<script\s+src="\/js\/store-intl\.js\?v=([^"]+)"/);
    assert.ok(scriptMatch);
    assert.notEqual(scriptMatch[1], '20261221-usd-cart-v2', `${localeKey} deve atualizar cache-bust de store-intl.js`);
  });

  test(`${localeKey}: identificação da Cakto como vendedora, sem novas menções fora da identificação e sem alegações de parceria`, () => {
    const html = fs.readFileSync(cfg.file, 'utf8');
    const footer = html.match(/<div class="tb-footer-contact"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
    assert.match(footer, /(?:Sold by|Vendido por) Cakto Commerce OÜ/);
    assert.match(footer, /Merchant of Record/);
    const outsideSellerDisclosure = html.replace(/(<div class="tb-footer-contact"[^>]*>\s*<p>(?:Sold by|Vendido por)) Cakto Commerce OÜ/, "$1");
    const caktoCount = (outsideSellerDisclosure.match(/cakto/gi) || []).length;
    assert.ok(caktoCount <= 9, `${localeKey} mantém as menções à Cakto fora da identificação da vendedora (encontrado: ${caktoCount})`);
    assert.doesNotMatch(html, /\b(partner|partners|partnership|parceiro|parceiros|parceria|socio|sócio|socios|sócios)\b/i);
  });
}

test('store-intl.js não adiciona menções novas à Cakto (<= 3) nem alegações de parceria', () => {
  const caktoCount = (storeIntlSrc.match(/cakto/gi) || []).length;
  assert.ok(caktoCount <= 3, `store-intl.js não deve adicionar novas menções à Cakto (encontrado: ${caktoCount})`);
  assert.doesNotMatch(storeIntlSrc, /\b(partner|partners|partnership|parceiro|parceiros|parceria|socio|sócio|socios|sócios)\b/i);
});

test('store-intl.js: openCardVideoModal valida irId, evita InvalidStateError, pausa outros vídeos e nomeia <dialog>', () => {
  const els = new Map();
  const makeClassList = () => ({ toggle() {}, add() {}, remove() {}, contains() { return false; } });
  const makeEl = (tag = 'div', id = '') => {
    const listeners = {};
    const el = {
      tagName: tag.toUpperCase(), id, className: '', textContent: '', innerHTML: '', value: '', max: 4,
      hidden: false, disabled: false, open: false, paused: false, currentTime: 0, duration: 10,
      dataset: {}, attrs: {}, classList: makeClassList(),
      addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
      _emit(ev) { (listeners[ev] || []).forEach((fn) => fn({ target: el })); },
      pause() { this.paused = true; },
      play() { this.paused = false; return Promise.resolve(); },
      load() {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      showModal() {
        if (this.open) throw new Error('InvalidStateError: The dialog is already open as a modal dialog.');
        this.open = true;
      },
      close() { this.open = false; },
      querySelector(sel) {
        if (sel.startsWith('#')) return els.get(sel.slice(1)) || null;
        return makeEl('button');
      },
      querySelectorAll: () => []
    };
    if (id) els.set(id, el);
    return el;
  };
  for (const id of [
    'produtos', 'tbFeedbackVideo', 'tbSalesVideo', 'tbCardVideoPlayer', 'tbVideoModalTone',
    'tbVideoModalTitle', 'tbVideoModalDesc', 'tbVideoModalPrice', 'tbVideoModalCounter',
    'tbCardVideoSelect', 'tbVideoModalBuyBtn', 'tbVideoModalCartBtn', 'tbVideoModalClose',
    'tbVideoPrevBtn', 'tbVideoNextBtn'
  ]) makeEl('div', id);
  els.get('produtos').appendChild = () => {};
  els.get('tbFeedbackVideo').paused = false;
  els.get('tbSalesVideo').paused = false;

  const ctx = {
    URLSearchParams, Date, console, setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      cookie: '', documentElement: makeEl('html'),
      body: { appendChild(c) { els.set(c.id, c); return c; } },
      getElementById: (id) => els.get(id) || null,
      querySelector: () => null, querySelectorAll: () => [],
      createElement: (t) => makeEl(t), addEventListener: () => {}
    }
  };
  ctx.window = { TB_INTL_LOCALE: 'en', TBBassCartCoreUSD: cartCoreUsd, location: { search: '', href: 'https://tbbassir.com.br/en/' }, localStorage: ctx.localStorage };
  ctx.globalThis = ctx;
  vm.runInNewContext(storeIntlSrc, ctx);

  // Invalid ID must not open modal
  ctx.window.openCardVideoModal('id-inexistente');
  assert.equal(els.has('tbCardVideoDialog'), false, 'irId inválido não deve abrir modal vazio');

  // Valid ID opens modal once, names dialog, and calling twice does not throw
  ctx.window.openCardVideoModal('fender-ultra-2');
  const dlg = els.get('tbCardVideoDialog');
  assert.ok(dlg && dlg.open, 'irId válido deve abrir modal');
  assert.equal(dlg.getAttribute('aria-labelledby'), 'tbVideoModalTitle', 'dialog deve ter aria-labelledby');
  assert.doesNotThrow(() => ctx.window.openCardVideoModal('sadowsky-metroline'), 'reabrir modal já aberto não deve lançar InvalidStateError');

  // Playing modal video pauses both sales and feedback videos
  els.get('tbCardVideoPlayer')._emit('play');
  assert.equal(els.get('tbFeedbackVideo').paused, true, 'play no modal deve pausar #tbFeedbackVideo');
  assert.equal(els.get('tbSalesVideo').paused, true, 'play no modal deve pausar #tbSalesVideo');
});

test('intl: matriz de compatibilidade por modelo corrige AM4Data (MK-300/MK-20/Tank-B) e lista variantes reais', () => {
  for (const [localeKey, cfg] of Object.entries(LOCALES)) {
    const html = fs.readFileSync(cfg.file, 'utf8');
    assert.doesNotMatch(html, /Exclusive to M-VAVE Tank-B|Not compatible with Cuvave, Mk300, Mk20|Exclusivo M-VAVE Tank-B|No compatible con Cuvave, Mk300, Mk20|Não compatível com Cuvave, Mk300, Mk20/i);
    assert.match(html, /class="tb-compat-matrix"/, `${localeKey} deve renderizar matriz por modelo`);
    assert.match(html, /M-UPGRADE-NTFS/);
    assert.match(html, /SINCO ANN/);
    assert.match(html, /SlimmableContainer/);
    assert.match(html, /48\s*kHz/);
    for (const model of ['Tank-B', 'MK-300', 'MK-20', 'Cube Baby Bass', 'Darkglass', 'Anagram', 'Dimehead', 'NAM Player', 'MOD Dwarf', 'Two Notes', 'OPUS', 'Pocket Master', 'GE150', 'GE200', 'GE250', 'GE300', 'Ampero II', 'HeadRush', 'Helix', 'GP-200', 'GT-1000', 'GX-100', 'Zoom B6', 'Neural Amp Modeler']) {
      assert.ok(html.includes(model), `${localeKey} matriz deve incluir modelo exato: ${model}`);
    }
    const matrixMatch = html.match(/<table\b[^>]*class="tb-compat-matrix"[^>]*>([\s\S]*?)<\/table>/i);
    assert.ok(matrixMatch);
    assert.match(matrixMatch[1], /Brand \+ Model|Marca \+ Modelo/);
    assert.ok((matrixMatch[1].match(/<tbody[\s\S]*?<\/tbody>/i)?.[0].match(/<tr\b/gi) || []).length >= 22);
    const faqLdMatch = html.match(/<script type="application\/ld\+json">(\{"@context":"https:\/\/schema\.org","@type":"FAQPage"[\s\S]*?)<\/script>/i);
    assert.ok(faqLdMatch);
    assert.doesNotMatch(faqLdMatch[1], /exclusive to M-VAVE Tank-B|exclusivo para M-VAVE Tank-B/i);
    assert.match(faqLdMatch[1], /MK-300/);
    assert.match(faqLdMatch[1], /MK-20/);
  }
});

test('regras e preços USD em cart-core-usd.js permanecem intactos', () => {
  assert.equal(cartCoreUsd.IR_CATALOG_ITEMS_USD.length, 20);
  assert.equal(cartCoreUsd.resolveDiscountPercent(2), 10);
  assert.equal(cartCoreUsd.resolveDiscountPercent(3), 20);
  assert.equal(cartCoreUsd.resolveDiscountPercent(4), 30);
  assert.equal(cartCoreUsd.calculateUsdCartPricing(['fender-ultra-2', 'sadowsky-metroline', 'trb-jp2', 'sadowsky-m5']).finalTotal, 45.22);
});

function findMatchingTagEnd(html, openTagEnd, tagName) {
  const tagRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
  tagRe.lastIndex = openTagEnd;
  let depth = 1;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0].endsWith('/>')) continue;
    depth += m[1] === '/' ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  return -1;
}

function extractStrip(html) {
  const openRe = /<div\b[^>]*class="devices-strip"[^>]*>/i;
  const m = openRe.exec(html);
  if (!m) return '';
  const end = findMatchingTagEnd(html, m.index + m[0].length, 'div');
  return end >= 0 ? html.slice(m.index, end) : '';
}

function extractTopLevelDetailsIntl(containerHtml) {
  const results = [];
  const openRe = /<details\b([^>]*)>/gi;
  let m;
  while ((m = openRe.exec(containerHtml)) !== null) {
    const end = findMatchingTagEnd(containerHtml, m.index + m[0].length, 'details');
    if (end < 0) continue;
    results.push({ attrs: m[1], html: containerHtml.slice(m.index, end) });
    openRe.lastIndex = end;
  }
  return results;
}

const EXPECTED_ACCORDION_TITLES = {
  en: {
    formats: 'COMPATIBILITY BY FORMAT, HARDWARE MODEL, AND RELEASE TIMING',
    matrix: 'Compatibility by hardware model (WAV IR · AM4Data · NAM)'
  },
  es: {
    formats: 'COMPATIBILIDAD POR FORMATO, MODELO Y PLAZO DE LIBERACIÓN',
    matrix: 'Compatibilidad por equipo (WAV IR · AM4Data · NAM)'
  },
  'pt-pt': {
    formats: 'COMPATIBILIDADE POR FORMATO, MODELO E PRAZO DE LIBERTAÇÃO',
    matrix: 'Compatibilidade por equipamento (WAV IR · AM4Data · NAM)'
  }
};

for (const [localeKey, cfg] of Object.entries(LOCALES)) {
  test(`${localeKey}: duas seções de compatibilidade são <details> irmãos, recolhidos por padrão, com seta e foco`, () => {
    const html = fs.readFileSync(cfg.file, 'utf8');
    const strip = extractStrip(html);
    assert.ok(strip, `${localeKey} deve possuir .devices-strip`);
    assert.doesNotMatch(
      strip.match(/^<div\b[^>]*>/i)?.[0] || '',
      /\baria-labelledby=/i,
      `${localeKey} <div> genérico .devices-strip não deve carregar aria-labelledby`
    );

    const accordions = extractTopLevelDetailsIntl(strip);
    assert.equal(accordions.length, 2, `${localeKey} deve ter exatamente 2 <details> irmãos dentro de .devices-strip`);

    const [formatsAcc, matrixAcc] = accordions;
    for (const [label, acc] of [['formatos', formatsAcc], ['matriz', matrixAcc]]) {
      assert.match(acc.attrs, /\btb-compat-accordion\b/, `${localeKey} ${label} deve ter classe tb-compat-accordion`);
      assert.doesNotMatch(acc.attrs, /(?:^|\s)open(?:\s|=|$)/i, `${localeKey} ${label} deve iniciar recolhido`);
      assert.equal((acc.html.match(/<details\b/gi) || []).length, 1, `${localeKey} ${label} não pode ser aninhado`);
      const sum = acc.html.match(/^<details\b[^>]*>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '';
      assert.ok(sum, `${localeKey} ${label} deve ter <summary> como primeiro filho`);
      assert.doesNotMatch(sum, /<h[1-6]\b/i, `${localeKey} ${label} <summary> não deve misturar heading com irmão phrasing`);
      const chevTag = sum.match(/<span\b[^>]*\btb-compat-chevron\b[^>]*>/i)?.[0] || '';
      assert.ok(chevTag && /\baria-hidden="true"/i.test(chevTag));
      assert.match(sum, /<svg\b/i);
    }

    const expected = EXPECTED_ACCORDION_TITLES[localeKey];
    const fmtSumText = (formatsAcc.html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const matSumText = (matrixAcc.html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    assert.ok(fmtSumText.includes(expected.formats), `${localeKey} título de formatos preservado no <summary>`);
    assert.ok(matSumText.includes(expected.matrix), `${localeKey} título da matriz preservado no <summary>`);

    assert.equal((formatsAcc.html.match(/<article\b[^>]*class="tb-compat-card\b/gi) || []).length, 3);
    assert.match(matrixAcc.html, /class="tb-matrix-legend"/);
    assert.match(matrixAcc.html, /class="tb-compat-matrix"/);
    assert.match(matrixAcc.html, /class="tb-matrix-footnote"/);
    assert.equal((matrixAcc.html.match(/<tbody[\s\S]*?<\/tbody>/i)?.[0].match(/<tr\b/gi) || []).length, 22);

    const styleBlock = html.match(/<style>([\s\S]*?)<\/style>/i)?.[1] || '';
    assert.match(styleBlock, /\.tb-compat-summary:focus-visible/);
    assert.match(styleBlock, /\.tb-compat-accordion\[open\]\s*>\s*\.tb-compat-summary\s+\.tb-compat-chevron/);
    assert.match(styleBlock, /\.tb-compat-summary::-webkit-details-marker/);
    assert.match(styleBlock, /\.tb-compat-summary::marker/);
    assert.match(styleBlock, /\.tb-compat-summary\s*\{[\s\S]*?list-style:\s*none[\s\S]*?min-height:\s*(?:4[4-9]|[5-9]\d)px/i);
    assert.match(styleBlock, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.tb-compat-chevron/i);
  });
}

const EXPECTED_INTL_SPECS = {
  en: ['WAV 24-bit', 'AM4Data', 'NAM', 'Immediate IR'],
  es: ['WAV 24-bit', 'AM4Data', 'NAM', 'IR Inmediato'],
  'pt-pt': ['WAV 24-bit', 'AM4Data', 'NAM', 'IR Imediato']
};

for (const [localeKey, expectedChips] of Object.entries(EXPECTED_INTL_SPECS)) {
  test(`${localeKey}: 20 cards exibem selo exato "AM4Data" (sem "(Tank-B)") preservando WAV 24-bit, NAM e prazo`, () => {
    const res = runStoreIntlForLocale(localeKey);
    assert.equal(res.cards.length, 20);
    for (const card of res.cards) {
      const specsBlock = card.innerHTML.match(/<div class="tb-card-specs">([\s\S]*?)<\/div>/)?.[1] || '';
      const chips = [...specsBlock.matchAll(/<span\b[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
      assert.deepEqual(chips, expectedChips, `${localeKey} card ${card.dataset.itemId} deve preservar selos exatos`);
      assert.doesNotMatch(card.innerHTML, /AM4Data\s*\(Tank-B\)/i);
    }
  });
}

const EXPECTED_FOOTER_CONTACT = {
  en: { label: 'Sold by', emailLabel: 'Support:', seller: 'seller', cancel: 'cancel' },
  es: { label: 'Vendido por', emailLabel: 'Soporte:', seller: 'vendedor', cancel: 'cancelar' },
  'pt-pt': { label: 'Vendido por', emailLabel: 'Apoio:', seller: 'vendedor', cancel: 'cancelar' }
};
for (const [localeKey, expected] of Object.entries(EXPECTED_FOOTER_CONTACT)) {
  test(`${localeKey}: identificação aprovada dos dois proprietários e página legal sem CPF/CNPJ`, () => {
    const html = fs.readFileSync(LOCALES[localeKey].file, 'utf8');
    const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i)?.[1] || '';
    const block = footer.match(/<div class="tb-footer-contact"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
    assert.ok(block.includes(expected.label) && block.includes(expected.emailLabel));
    assert.ok(block.includes('Elbs Ferreira Nobre') && block.includes('Silas Marinho de Souza'));
    assert.match(block, /(?:Sold by|Vendido por) Cakto Commerce OÜ/);
    assert.doesNotMatch(block, /(?:Sold by|Vendido por) Elbs Ferreira Nobre/);
    assert.ok(block.includes('href="mailto:tbbassir@gmail.com"'));
    assert.ok(block.includes(`href="/${localeKey}/legal/#${expected.seller}"`));
    assert.ok(block.includes(`href="/${localeKey}/legal/#${expected.cancel}"`));
    assert.doesNotMatch(footer, /\b(?:CPF|CNPJ)\b|Rua do Girassol|loja\s+brasileira|brazil\s+store|tienda\s+brasile/i);
    const legal = fs.readFileSync(path.join(ROOT, 'public', localeKey, 'legal', 'index.html'), 'utf8');
    assert.ok(legal.includes('Elbs Ferreira Nobre') && legal.includes('Silas Marinho de Souza') && legal.includes('Rua do Girassol'));
    assert.ok(legal.includes('Cakto Commerce OÜ') && legal.includes('17429090') && legal.includes('EE102971545'));
    assert.ok(legal.includes('https://cakto.me/buyers') && legal.includes('https://cakto.me/privacypolicy') && legal.includes('privacy@cakto.com.br'));
    assert.doesNotMatch(legal, /\b(?:CPF|CNPJ)\b|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2}|PRÉVIA PRIVADA|127\.0\.0\.1/i);
    assert.match(legal, /data-netlify="true"/);
    assert.match(legal, /type="submit"/);
    assert.ok(legal.includes(`id="${expected.cancel}"`));
    for (const match of block.matchAll(/href="\/[^/]+\/legal\/#([^"]+)"/g)) assert.ok(legal.includes(`id="${match[1]}"`));
  });
}

const INTL_LEGAL_PAGES = [
  { file: 'public/pt-pt/reembolso/index.html', canonical: 'https://tbbassir.com.br/pt-pt/reembolso/', store: '/pt-pt/', other: '/pt-pt/termos/', priv: '/pt-pt/privacidade/', re14: /14 dias/i },
  { file: 'public/pt-pt/termos/index.html', canonical: 'https://tbbassir.com.br/pt-pt/termos/', store: '/pt-pt/', other: '/pt-pt/reembolso/', priv: '/pt-pt/privacidade/', re14: /14 dias/i },
  { file: 'public/es/reembolso/index.html', canonical: 'https://tbbassir.com.br/es/reembolso/', store: '/es/', other: '/es/terminos/', priv: '/es/privacidad/', re14: /14 días/i },
  { file: 'public/es/terminos/index.html', canonical: 'https://tbbassir.com.br/es/terminos/', store: '/es/', other: '/es/reembolso/', priv: '/es/privacidad/', re14: /14 días/i },
  { file: 'public/en/refund/index.html', canonical: 'https://tbbassir.com.br/en/refund/', store: '/en/', other: '/en/terms/', priv: '/en/privacy/', re14: /14(?:-|\s+calendar-?|\s+)days?/i },
  { file: 'public/en/terms/index.html', canonical: 'https://tbbassir.com.br/en/terms/', store: '/en/', other: '/en/refund/', priv: '/en/privacy/', re14: /14(?:-|\s+calendar-?|\s+)days?/i }
];

for (const pg of INTL_LEGAL_PAGES) {
  test(`página internacional ${pg.file} é limpa, 14 dias, sem rastreamento, sem dados proibidos e sem links BR`, () => {
    const abs = path.join(ROOT, pg.file);
    assert.ok(fs.existsSync(abs), `${pg.file} deve existir`);
    const html = fs.readFileSync(abs, 'utf8');
    assert.ok(html.includes(`<link rel="canonical" href="${pg.canonical}">`), `${pg.file} canonical`);
    assert.ok(html.includes('content="index,follow"'), `${pg.file} index,follow`);
    assert.ok(html.includes(`href="${pg.store}"`), `${pg.file} link de volta para loja`);
    assert.ok(html.includes(`href="${pg.other}"`), `${pg.file} link cruzado reembolso/termos`);
    assert.ok(html.includes(`href="${pg.priv}"`), `${pg.file} link privacidade`);
    assert.match(html, pg.re14, `${pg.file} deve exibir 14 dias`);
    assert.ok(html.includes('Cakto Commerce OÜ'), `${pg.file} deve citar Cakto Commerce OÜ`);
    assert.ok(html.includes('17429090'), `${pg.file} deve citar Registry code 17429090`);
    assert.ok(html.includes('Silas Marinho de Souza'), `${pg.file} deve citar contato responsável`);
    assert.ok(html.includes('href="mailto:tbbassir@gmail.com"'), `${pg.file} deve linkar mailto:tbbassir@gmail.com`);
    assert.doesNotMatch(html, /Pr[eé]via local|Vista previa local|Local preview/i);
    assert.doesNotMatch(html, /<script|<form|<fieldset|netlify-honeypot|utmify|googletagmanager|fbevents/i);
    assert.doesNotMatch(html, /politica-de-devolucao|politica-de-privacidade|termos-de-uso|loja\s+br|brazil\s+store|tienda\s+brasile/i);
    assert.doesNotMatch(html, /(garantia|garantía|guarantee|prazo|plazo|window|refund|reembolso).{0,25}(?<!\d)7-?\s*(?:days|day|días|día|dias|dia)\b/i);
    assert.doesNotMatch(html, /revoga[cç][aã]o\s+autom[aá]tica|revocaci[oó]n\s+autom[aá]tica|revoked\s+automatically/i, `${pg.file} não deve prometer revogação automática de bundles multi-IR`);
    assert.match(html, /aria-current="page"/, `${pg.file} deve marcar idioma ativo com aria-current`);
    assert.match(html, /min-height:\s*44px/, `${pg.file} alvos de toque >= 44px`);
    assert.doesNotMatch(html, /100%\s+do\s+valor\s+pago|100%\s+del\s+importe\s+pagado|100%\s+full\s+refund/i, `${pg.file} deve qualificar reembolso do valor do produto`);
    assert.doesNotMatch(html, /\bPIX\b|Art\.\s*49|\bCDC\b|cnpj|cpf|raz[aã]o\s+social|raz[oó]n\s+social|legal\s+seller|vendedor\s+jur[ií]dico|benefici[aá]rio|beneficiary|endere[cç]o|direcci[oó]n|address|\[PREENCHER|RASCUNHO|BORRADOR|elbs|nigevolution/i);
    const emails = [...new Set([...html.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0].toLowerCase()))].sort();
    assert.deepEqual(emails, ['support@cakto.com.br', 'tbbassir@gmail.com'], `${pg.file} deve conter apenas emails oficiais esperados`);
  });
}
