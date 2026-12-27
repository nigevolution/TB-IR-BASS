import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const publicHtmlPath = path.join(root, 'public', 'index.html');
const rootHtmlPath = path.join(root, 'index.html');
const cartCorePath = path.join(root, 'public', 'js', 'cart-core.js');

const PROMO_EXACT_PHRASE = 'A partir de 4 IRs, ganhe 40% de desconto no total';
const OFFICIAL_WHATSAPP = 'https://wa.me/message/3QND546Y75L3M1';
const BEFORE_DEADLINE = Date.parse('2026-12-25T23:59:59.999-03:00');
const AFTER_DEADLINE = Date.parse('2027-01-01T13:00:00.000-03:00');

const publicHtml = fs.readFileSync(publicHtmlPath, 'utf8');
const rootHtml = fs.readFileSync(rootHtmlPath, 'utf8');
const cartCoreSource = fs.readFileSync(cartCorePath, 'utf8');

function loadCartCore() {
  delete require.cache[require.resolve(cartCorePath)];
  return require(cartCorePath);
}

function bodySlice(html) {
  const idx = html.search(/<body\b/i);
  return idx >= 0 ? html.slice(idx) : html;
}

function stripTags(html) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findMatchingEnd(html, openTagEnd, tagName) {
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

function extractBalancedById(html, id) {
  const body = bodySlice(html);
  const openRe = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bid="${id}"[^>]*>`, 'i');
  const m = openRe.exec(body);
  if (!m) return '';
  const end = findMatchingEnd(body, m.index + m[0].length, m[1]);
  return end >= 0 ? body.slice(m.index, end) : '';
}

function extractBalancedByClass(html, className) {
  const body = bodySlice(html);
  const openRe = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bclass="[^"]*\\b${className}\\b[^"]*"[^>]*>`, 'i');
  const m = openRe.exec(body);
  if (!m) return '';
  const end = findMatchingEnd(body, m.index + m[0].length, m[1]);
  return end >= 0 ? body.slice(m.index, end) : '';
}

function extractFooter(html) {
  const body = bodySlice(html);
  const openRe = /<footer\b[^>]*>/i;
  const m = openRe.exec(body);
  if (!m) return '';
  const end = findMatchingEnd(body, m.index + m[0].length, 'footer');
  return end >= 0 ? body.slice(m.index, end) : '';
}

function collectBlockElements(containerHtml) {
  const blocks = [];
  const openRe = /<(article|section|div|li|p)\b[^>]*>/gi;
  let m;
  while ((m = openRe.exec(containerHtml)) !== null) {
    const end = findMatchingEnd(containerHtml, m.index + m[0].length, m[1]);
    if (end < 0) continue;
    const raw = containerHtml.slice(m.index, end);
    blocks.push({ start: m.index, end, text: stripTags(raw) });
  }
  return blocks;
}

function assertThreeDisjointFormatBlocks(containerHtml, contextLabel) {
  assert.ok(containerHtml, `${contextLabel} deve existir em public/index.html`);
  const blocks = collectBlockElements(containerHtml);
  const specs = [
    {
      name: 'WAV IR',
      patterns: [
        /WAV\s+IR/i,
        /imediat/i,
        /Mooer\s+GE150\s*\/\s*GE200\s*\/\s*GE250\s*\/\s*GE300/i,
        /Boss\s+GT-1000\s*\/\s*GT-1000CORE\s*\/\s*GX-100/i,
        /Zoom\s+B6/i,
        /M-Vave\s+Tank-B/i,
        /Cuvave(?:\s+Cube)?\s+Baby\s+Bass/i,
      ],
    },
    {
      name: 'AM4Data',
      patterns: [/AM4Data/i, /MK-?300/i, /MK-?20/i, /Tank-B/i, /firmware/i, /7\s*dias/i],
    },
    {
      name: 'NAM',
      patterns: [/\bNAM\b/, /Neural\s+Amp\s+Modeler/i, /7\s*dias/i],
    },
  ];

  const chosen = specs.map((spec) => {
    const matches = blocks
      .filter((b) => spec.patterns.every((re) => re.test(b.text)))
      .sort((a, b) => (a.end - a.start) - (b.end - b.start));
    assert.ok(
      matches.length > 0,
      `${contextLabel} deve ter bloco próprio para ${spec.name} com formato, compatibilidade e prazo`
    );
    return { name: spec.name, ...matches[0] };
  });

  for (let i = 0; i < chosen.length; i++) {
    for (let j = i + 1; j < chosen.length; j++) {
      const a = chosen[i];
      const b = chosen[j];
      const disjoint = a.end <= b.start || b.end <= a.start;
      assert.ok(
        disjoint,
        `${contextLabel} deve separar ${a.name} e ${b.name} em blocos distintos e não sobrepostos`
      );
    }
  }
}

function extractFaqDetailsBySummary(faqHtml, summaryRegex) {
  const detailsRe = /<details\b[^>]*>[\s\S]*?<\/details>/gi;
  let m;
  while ((m = detailsRe.exec(faqHtml)) !== null) {
    const summary = m[0].match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '';
    if (summaryRegex.test(stripTags(summary))) return m[0];
  }
  return '';
}

// 1. Promoção
test('promoção remove menções a "pelo preço de 3" em public/index.html, index.html e cart-core.js', () => {
  for (const [label, src] of [
    ['public/index.html', publicHtml],
    ['index.html', rootHtml],
    ['public/js/cart-core.js', cartCoreSource],
  ]) {
    assert.doesNotMatch(
      src,
      /pelo\s+pre[cç]o\s+de\s+3/i,
      `${label} não deve conter "pelo preço de 3" nem "saem pelo preço de 3"`
    );
  }
});

test('vitrine #kit-vitrine exibe a frase exata da regra de 40% OFF', () => {
  const kitVitrine = extractBalancedById(publicHtml, 'kit-vitrine');
  assert.ok(kitVitrine, '#kit-vitrine deve existir em public/index.html');
  assert.ok(
    stripTags(kitVitrine).includes(PROMO_EXACT_PHRASE),
    `#kit-vitrine deve conter "${PROMO_EXACT_PHRASE}"`
  );
});

test('banner topo #tbBfBar ou subcopy/card tier 4 exibe a frase exata da regra de 40% OFF', () => {
  const bfBar = extractBalancedById(publicHtml, 'tbBfBar');
  const kitSubcopy = extractBalancedById(publicHtml, 'kitSubcopy');
  const kitVitrine = extractBalancedById(publicHtml, 'kit-vitrine');
  const tier4Card = kitVitrine.match(/<article\b[^>]*data-tier="4"[^>]*>[\s\S]*?<\/article>/i)?.[0] || '';
  const hasPhrase = [bfBar, kitSubcopy, tier4Card].some((block) => stripTags(block).includes(PROMO_EXACT_PHRASE));
  assert.ok(
    hasPhrase,
    `#tbBfBar, #kitSubcopy ou card data-tier="4" deve conter "${PROMO_EXACT_PHRASE}"`
  );
});

test('rodapé exibe a frase exata da regra de 40% OFF', () => {
  const footer = extractFooter(publicHtml);
  assert.ok(footer, '<footer> deve existir em public/index.html');
  assert.ok(
    stripTags(footer).includes(PROMO_EXACT_PHRASE),
    `rodapé deve conter "${PROMO_EXACT_PHRASE}"`
  );
});

test('cart-core.js exibe a frase exata na dica upsellHint com 3 IRs antes de 25/12/2026', () => {
  const { calculateCartPricing } = loadCartCore();
  const trio = calculateCartPricing(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75'], { now: BEFORE_DEADLINE });
  assert.equal(trio.count, 3);
  assert.equal(trio.promo40Active, true);
  assert.ok(
    trio.upsellHint.includes(PROMO_EXACT_PHRASE),
    `upsellHint para 3 IRs deve conter "${PROMO_EXACT_PHRASE}", recebido: ${trio.upsellHint}`
  );
  assert.doesNotMatch(trio.upsellHint, /pelo\s+pre[cç]o\s+de\s+3/i);
});

test('promoção mantém data 25/12/2026 em cart-core.js, #tbBfBar e #kit-vitrine', () => {
  const { BLACK_FRIDAY_40_END_ISO } = loadCartCore();
  const bfBar = extractBalancedById(publicHtml, 'tbBfBar');
  const kitVitrine = extractBalancedById(publicHtml, 'kit-vitrine');
  assert.equal(BLACK_FRIDAY_40_END_ISO, '2026-12-25T23:59:59.999-03:00');
  assert.match(stripTags(bfBar), /25\/12\/2026/);
  assert.match(stripTags(kitVitrine), /25\/12\/2026/);
});

test('cart-core.js preserva cálculo real de descontos progressivos antes e após 25/12/2026', () => {
  const { calculateCartPricing } = loadCartCore();

  const pair = calculateCartPricing(['sadowsky-metroline', 'fender-ultra-2'], { now: BEFORE_DEADLINE });
  assert.equal(pair.originalTotal, 98);
  assert.equal(pair.discountPercent, 10);
  assert.equal(pair.finalTotal, 88.2);

  const trio = calculateCartPricing(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75'], { now: BEFORE_DEADLINE });
  assert.equal(trio.originalTotal, 207);
  assert.equal(trio.discountPercent, 20);
  assert.equal(trio.finalTotal, 165.6);

  const quadActive = calculateCartPricing(
    ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'],
    { now: BEFORE_DEADLINE }
  );
  assert.equal(quadActive.promo40Active, true);
  assert.equal(quadActive.originalTotal, 276);
  assert.equal(quadActive.discountPercent, 40);
  assert.equal(quadActive.finalTotal, 165.6);

  const quadExpired = calculateCartPricing(
    ['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'],
    { now: AFTER_DEADLINE }
  );
  assert.equal(quadExpired.promo40Active, false);
  assert.equal(quadExpired.discountPercent, 20);
  assert.equal(quadExpired.finalTotal, 220.8);
  assert.doesNotMatch(quadExpired.upsellHint, /40%|A partir de 4 IRs/i);
});

// 2. Compatibilidade separada por formato
test('.devices-strip separa compatibilidade em 3 blocos distintos (WAV IR, AM4Data e NAM)', () => {
  const devicesStrip = extractBalancedByClass(publicHtml, 'devices-strip');
  assertThreeDisjointFormatBlocks(devicesStrip, '.devices-strip');
});

test('.devices-strip e #faq não listam Zoom B1 Four nem Zoom B3n', () => {
  const devicesStrip = extractBalancedByClass(publicHtml, 'devices-strip');
  const faq = extractBalancedById(publicHtml, 'faq');
  for (const [label, src] of [
    ['.devices-strip', devicesStrip],
    ['#faq', faq],
  ]) {
    assert.ok(src, `${label} deve existir em public/index.html`);
    assert.doesNotMatch(src, /Zoom\s*\(?B1\s*Four|Zoom\s*B3n|\bB1\s*Four\b|\bB3n\b/i, `${label} não deve citar Zoom B1 Four/B3n`);
  }
});

test('#faq ("Funciona em quais pedaleiras?") separa WAV IR, AM4Data e NAM em 3 blocos distintos', () => {
  const faq = extractBalancedById(publicHtml, 'faq');
  const compatDetails = extractFaqDetailsBySummary(faq, /Funciona em quais pedaleiras\?/i);
  assertThreeDisjointFormatBlocks(compatDetails, '#faq ("Funciona em quais pedaleiras?")');
});

test('BR remove afirmações incorretas de AM4Data exclusivo Tank-B e exibe matriz objetiva por modelo', () => {
  assert.doesNotMatch(publicHtml, /AM4Data\s+exclusivo\s+Tank-B|exclusivo\s+(?:para\s+)?M-?Vave\s+Tank-B|exclusivamente\s+na\s+Tank-B|N[aã]o\s+compat[ií]vel\s+com\s+Cuvave,\s*Mk300,\s*Mk20/i);
  assert.match(publicHtml, /class="tb-compat-matrix"/);
  assert.match(publicHtml, /M-UPGRADE-NTFS/);
  assert.match(publicHtml, /SINCO ANN/);
  assert.match(publicHtml, /SlimmableContainer/);
  assert.match(publicHtml, /48\s*kHz/);
  for (const model of ['Tank-B', 'MK-300', 'MK-20', 'Cube Baby Bass', 'Darkglass', 'Anagram', 'Dimehead', 'NAM Player', 'MOD Dwarf', 'Two Notes', 'OPUS', 'Pocket Master', 'GE150', 'GE200', 'GE250', 'GE300', 'Ampero II', 'HeadRush', 'Helix', 'GP-200', 'GT-1000', 'GX-100', 'Zoom B6', 'Neural Amp Modeler']) {
    assert.ok(publicHtml.includes(model), `matriz BR deve incluir modelo exato: ${model}`);
  }
  const matrixMatch = publicHtml.match(/<table\b[^>]*class="tb-compat-matrix"[^>]*>([\s\S]*?)<\/table>/i);
  assert.ok(matrixMatch, 'BR deve renderizar <table class="tb-compat-matrix">');
  assert.match(matrixMatch[1], /Marca \+ Modelo/);
  assert.ok((matrixMatch[1].match(/<tbody[\s\S]*?<\/tbody>/i)?.[0].match(/<tr\b/gi) || []).length >= 22, 'matriz BR deve ter 22 linhas de modelos');
  const faqLd = [...publicHtml.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)]
    .map((m) => JSON.parse(m[1]))
    .find((j) => j['@type'] === 'FAQPage');
  assert.ok(faqLd);
  const compatQ = faqLd.mainEntity.find((q) => /pedaleiras/i.test(q.name));
  assert.ok(compatQ);
  assert.doesNotMatch(compatQ.acceptedAnswer.text, /exclusivo/i);
  assert.match(compatQ.acceptedAnswer.text, /MK-?300/i);
  assert.match(compatQ.acceptedAnswer.text, /MK-?20/i);
});

// 3. Demonstrações dos timbres
test('demonstrações preservam #video-demo (criativo-1.mp4) e #tbFeedbackVideo (feedbacks-reais.mp4) com mídia válida', () => {
  const videoDemo = extractBalancedById(publicHtml, 'video-demo');
  assert.match(videoDemo, /data-src="\/videos\/premium\/criativo-1\.mp4"/);
  assert.match(publicHtml, /<video\b[^>]*\bid="tbFeedbackVideo"[^>]*data-src="\/videos\/premium\/feedbacks-reais\.mp4"/i);

  for (const rel of [
    'public/videos/premium/criativo-1.mp4',
    'public/videos/premium/criativo-1-poster.jpg',
    'public/videos/premium/feedbacks-reais.mp4',
    'public/videos/premium/feedbacks-reais-poster.jpg',
  ]) {
    const full = path.join(root, rel);
    assert.equal(fs.existsSync(full), true, `${rel} deve existir`);
    assert.ok(fs.statSync(full).size > 0, `${rel} não deve estar vazio`);
  }
});

test('ordem das seções preserva feedbacks-reais < video-demo < toneNavigator', () => {
  const feedbacksIdx = publicHtml.indexOf('id="feedbacks-reais"');
  const videoDemoIdx = publicHtml.indexOf('id="video-demo"');
  const toneNavIdx = publicHtml.indexOf('id="toneNavigator"');
  assert.ok(feedbacksIdx !== -1 && videoDemoIdx !== -1 && toneNavIdx !== -1);
  assert.ok(feedbacksIdx < videoDemoIdx && videoDemoIdx < toneNavIdx);
});

test('#video-demo destaca atalho visível para comparação dos 20 timbres via openCardVideoModal', () => {
  const { IR_CATALOG_ITEMS } = loadCartCore();
  const validIds = new Set(IR_CATALOG_ITEMS.map((item) => item.irId));
  const videoDemo = extractBalancedById(publicHtml, 'video-demo');
  assert.ok(videoDemo, '#video-demo deve existir em public/index.html');

  const controls = [...videoDemo.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi)];
  const shortcut = controls.find((m) => /openCardVideoModal\s*\(/.test(m[2]));
  assert.ok(shortcut, '#video-demo deve oferecer atalho chamando openCardVideoModal(...)');

  const attrs = shortcut[2];
  assert.doesNotMatch(attrs, /\shidden(?:\s|=|$)/i, 'atalho de comparação não pode estar oculto com hidden');
  assert.doesNotMatch(attrs, /aria-hidden="true"/i, 'atalho de comparação não pode ter aria-hidden="true"');
  assert.doesNotMatch(attrs, /tb-test-hidden/i, 'atalho de comparação não pode usar classe tb-test-hidden');

  const idMatch = attrs.match(/openCardVideoModal\s*\(\s*(?:'|&\#39;|"|&quot;)([^'"&]+)(?:'|&\#39;|"|&quot;)\s*\)/);
  assert.ok(idMatch && validIds.has(idMatch[1]), `openCardVideoModal deve receber um irId válido do catálogo (recebido: ${idMatch?.[1]})`);
  assert.match(stripTags(videoDemo), /20\s+(?:timbres|IRs|modelos)/i, '#video-demo deve destacar a comparação dos 20 timbres');
});

// 4. Suporte pós-compra
test('#suporte-pos-compra informa prazo real de 24 horas úteis', () => {
  const supportBlock = extractBalancedById(publicHtml, 'suporte-pos-compra');
  assert.ok(supportBlock, '#suporte-pos-compra deve existir em public/index.html');
  assert.match(stripTags(supportBlock), /24\s+horas\s+[úu]teis/i);
});

test('#suporte-pos-compra informa garantia de 7 dias', () => {
  const supportBlock = extractBalancedById(publicHtml, 'suporte-pos-compra');
  assert.ok(supportBlock, '#suporte-pos-compra deve existir em public/index.html');
  assert.match(stripTags(supportBlock), /7\s*(?:\(sete\)\s*)?dias/i);
});

test('#suporte-pos-compra recomenda cordas novas ou semi-novas', () => {
  const supportBlock = extractBalancedById(publicHtml, 'suporte-pos-compra');
  assert.ok(supportBlock, '#suporte-pos-compra deve existir em public/index.html');
  assert.match(stripTags(supportBlock), /cordas\s+novas\s+ou\s+semi-?novas/i);
});

test('#suporte-pos-compra inclui link para /politica-de-devolucao/', () => {
  const supportBlock = extractBalancedById(publicHtml, 'suporte-pos-compra');
  assert.ok(supportBlock, '#suporte-pos-compra deve existir em public/index.html');
  assert.match(supportBlock, /<a\b[^>]*href="\/politica-de-devolucao\/"/i);
});

test('página preserva exatamente 3 links tb-whatsapp-direct para o WhatsApp oficial', () => {
  const exactOrder = publicHtml.match(
    new RegExp(`class="[^"]*tb-whatsapp-direct[^"]*"[^>]*href="${OFFICIAL_WHATSAPP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g')
  ) || [];
  const anyOrder = publicHtml.match(/<a\b[^>]*\btb-whatsapp-direct\b[^>]*>/gi) || [];
  assert.equal(exactOrder.length, 3, 'contrato UTMify exige exatamente 3 links tb-whatsapp-direct com href oficial');
  assert.equal(anyOrder.length, 3, 'não deve haver um 4º link <a> com classe tb-whatsapp-direct');
});

// 5. Paridade HTML
test('public/index.html e index.html permanecem idênticos', () => {
  assert.equal(publicHtml, rootHtml, 'index.html deve estar sincronizado byte a byte com public/index.html');
});

// 6. Runtime cart-ui.js (#tbKitMeterStatus) + cache-bust
test('cart-ui.js exibe texto exato no #tbKitMeterStatus vazio antes de 25/12/2026 e expira para 20% após o prazo', async () => {
  const vm = await import('node:vm');
  const coreSrc = fs.readFileSync(path.join(root, 'public', 'js', 'cart-core.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(root, 'public', 'js', 'cart-ui.js'), 'utf8');
  const expectedPhrase = 'Escolha 2 IRs e ganhe 10%, 3 IRs e ganhe 20%, ou 4 ou mais e ganhe 40% de desconto no total.';

  function runCartUiAt(isoNow) {
    const els = new Map();
    const makeClassList = () => {
      const s = new Set();
      return { toggle: (k, f) => (f === undefined ? (s.has(k) ? (s.delete(k), false) : (s.add(k), true)) : (f ? (s.add(k), true) : (s.delete(k), false))), add: (...ks) => ks.forEach((k) => s.add(k)), remove: (...ks) => ks.forEach((k) => s.delete(k)), contains: (k) => s.has(k) };
    };
    const makeEl = (tag = 'div', id = '') => {
      const el = {
        tagName: tag.toUpperCase(), id, className: '', textContent: '', value: 0, max: 4, hidden: false, disabled: false, open: false, returnValue: '', dataset: {}, children: [],
        classList: makeClassList(),
        addEventListener: () => {}, dispatchEvent: () => {}, setAttribute: () => {}, getAttribute: () => null,
        appendChild: (c) => (el.children.push(c), c), replaceChildren: (...cs) => { el.children = cs; },
        showModal: () => { el.open = true; }, close: () => { el.open = false; }, insertAdjacentElement: () => {}, querySelector: () => null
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
      'tbBfBadge', 'tbBfText', 'kitPromoTag', 'kitHeadline', 'kitSubcopy'
    ]) makeEl('div', id);

    const fakeNow = Date.parse(isoNow);
    const FakeDate = class extends Date { static now() { return fakeNow; } static parse(s) { return Date.parse(s); } };
    const ctx = {
      Date: FakeDate, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
      HTMLDialogElement: function () {},
      localStorage: { getItem: () => null, setItem: () => {} },
      sessionStorage: { getItem: () => null },
      document: {
        readyState: 'complete', documentElement: makeEl('html'),
        getElementById: (id) => els.get(id) || null,
        querySelectorAll: () => [],
        createElement: (t) => makeEl(t),
        addEventListener: () => {}
      }
    };
    ctx.HTMLDialogElement.prototype = { closedBy: 'any' };
    ctx.window = { location: { href: 'https://tbbassir.com.br/', search: '', pathname: '/' }, localStorage: ctx.localStorage, sessionStorage: ctx.sessionStorage, addEventListener: () => {} };
    ctx.globalThis = ctx;
    vm.runInNewContext(coreSrc, ctx);
    ctx.window.TBBassCartCore = ctx.TBBassCartCore;
    vm.runInNewContext(uiSrc, ctx);
    return {
      status: els.get('tbKitMeterStatus').textContent,
      progressMax: els.get('tbKitProgress').max,
      bfText: els.get('tbBfText').textContent
    };
  }

  const active = runCartUiAt('2026-12-23T18:45:00-03:00');
  assert.ok(active.status.includes(expectedPhrase), `#tbKitMeterStatus ativo deve conter "${expectedPhrase}" (recebido: ${active.status})`);
  assert.doesNotMatch(active.status, /dobrar|pre[cç]o de 3/i);
  assert.equal(active.progressMax, 4);

  const expired = runCartUiAt('2027-01-01T13:00:00-03:00');
  assert.doesNotMatch(expired.status, /40%/);
  assert.match(expired.status, /20%/);
  assert.equal(expired.progressMax, 3);
  assert.doesNotMatch(expired.bfText, /40%/);
});

test('public/index.html atualiza cache-bust de cart-ui.js e evita texto antigo no fallback estático', () => {
  const scriptMatch = publicHtml.match(/<script\s+src="js\/cart-ui\.js\?v=([^"]+)"/i);
  assert.ok(scriptMatch, 'public/index.html deve carregar js/cart-ui.js com query string ?v=');
  assert.notEqual(scriptMatch[1], '20261214-natal', 'cache-bust ?v= de cart-ui.js deve ser atualizado para forçar recarga do novo texto');
  assert.match(publicHtml, /id="tbKitMeterStatus"[^>]*>[^<]*Escolha 2 IRs e ganhe 10%, 3 IRs e ganhe 20%, ou 4 ou mais e ganhe 40% de desconto no total\./);
});

// 7. Rótulo dos botões de demonstração individual nos 20 cards BR
test('store.js exibe "Escute a transformação" nos botões .tb-card-video-btn dos 20 cards IR mantendo ícone e reprodução', () => {
  const storeSrc = fs.readFileSync(path.join(root, 'public', 'js', 'store.js'), 'utf8');
  const catalogMatch = storeSrc.match(/const produtos = \[([\s\S]*?)\n\];\n\nconst grid/);
  assert.ok(catalogMatch, 'catálogo produtos deve existir em store.js');
  const irMatches = catalogMatch[1].match(/irId\s*:\s*["'][^"']+["']/g) || [];
  assert.equal(irMatches.length, 20, 'catálogo BR deve ter exatamente 20 produtos IR');

  const btnMatch = storeSrc.match(/<button\b[^>]*class="tb-card-video-btn"[^>]*>[\s\S]*?<\/button>/);
  assert.ok(btnMatch, 'store.js deve renderizar botão .tb-card-video-btn');
  const btnHtml = btnMatch[0];
  assert.match(btnHtml, /data-video-ir="\$\{p\.irId\}"/, 'deve preservar data-video-ir');
  assert.match(btnHtml, /<span class="tb-card-video-btn-icon" aria-hidden="true"><\/span>/, 'deve preservar ícone de play');
  assert.match(btnHtml, /<span>Escute a transformação<\/span>/, 'rótulo visível deve ser exatamente "Escute a transformação"');
  assert.match(btnHtml, /aria-label="Escute a transformação de \$\{safeLabel\}"/, 'aria-label deve conter o novo rótulo e preservar o título do IR');
  assert.doesNotMatch(storeSrc, /<span>Ver vídeo<\/span>/, 'rótulo antigo "Ver vídeo" não deve restar em store.js');
  assert.match(storeSrc, /openCardVideoModal\(p\.irId\)/, 'comportamento de reprodução openCardVideoModal deve ser preservado');
});

test('public/index.html atualiza cache-bust de store.js para recarregar "Escute a transformação"', () => {
  const scriptMatch = publicHtml.match(/<script\s+src="js\/store\.js\?v=([^"]+)"/i);
  assert.ok(scriptMatch, 'public/index.html deve carregar js/store.js com query string ?v=');
  assert.notEqual(scriptMatch[1], '20261218-video-btn', 'cache-bust ?v= de store.js deve ser atualizado');
});

// 8. Accordions recolhíveis nas duas seções de compatibilidade (BR)
function extractTopLevelDetails(containerHtml) {
  const results = [];
  const openRe = /<details\b([^>]*)>/gi;
  let m;
  while ((m = openRe.exec(containerHtml)) !== null) {
    const end = findMatchingEnd(containerHtml, m.index + m[0].length, 'details');
    if (end < 0) continue;
    results.push({ attrs: m[1], html: containerHtml.slice(m.index, end), start: m.index, end });
    openRe.lastIndex = end;
  }
  return results;
}

test('BR: duas seções de compatibilidade são <details> irmãos, recolhidos por padrão, com seta e acessibilidade', async () => {
  const { renderCompatMatrixHtml } = await import('../tools/compat-matrix-data.mjs');
  const devicesStrip = extractBalancedByClass(publicHtml, 'devices-strip');
  assert.ok(devicesStrip, '.devices-strip deve existir em public/index.html');
  assert.doesNotMatch(
    devicesStrip.match(/^<div\b[^>]*>/i)?.[0] || '',
    /\baria-labelledby=/i,
    '<div> genérico .devices-strip não deve carregar aria-labelledby apontando só para o primeiro accordion'
  );

  const accordions = extractTopLevelDetails(devicesStrip);
  assert.equal(accordions.length, 2, '.devices-strip deve conter exatamente 2 <details> independentes (não aninhados)');

  const [formatsAcc, matrixAcc] = accordions;
  for (const [label, acc] of [['formatos', formatsAcc], ['matriz', matrixAcc]]) {
    assert.match(acc.attrs, /\btb-compat-accordion\b/, `${label} deve usar classe tb-compat-accordion`);
    assert.doesNotMatch(acc.attrs, /(?:^|\s)open(?:\s|=|$)/i, `${label} deve iniciar recolhido (sem atributo open)`);
    assert.equal((acc.html.match(/<details\b/gi) || []).length, 1, `${label} não deve aninhar outro <details>`);

    const summaryMatch = acc.html.match(/^<details\b[^>]*>\s*<summary\b([^>]*)>([\s\S]*?)<\/summary>/i);
    assert.ok(summaryMatch, `${label} deve ter <summary> como primeiro filho clicável e acessível por teclado`);
    assert.doesNotMatch(summaryMatch[2], /<h[1-6]\b/i, `${label} <summary> não deve misturar heading com irmão phrasing (HTML5 estrito / ARIA button)`);
    const chevTag = summaryMatch[2].match(/<span\b[^>]*\btb-compat-chevron\b[^>]*>/i)?.[0] || '';
    assert.ok(chevTag && /\baria-hidden="true"/i.test(chevTag), `${label} deve exibir seta indicativa .tb-compat-chevron com aria-hidden="true"`);
    assert.match(summaryMatch[2], /<svg\b/i, `${label} deve renderizar ícone SVG na seta indicativa`);
  }

  const formatsSummary = formatsAcc.html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '';
  assert.ok(
    stripTags(formatsSummary).includes('COMPATIBILIDADE SEPARADA POR FORMATO E PRAZO DE LIBERAÇÃO'),
    'título do accordion de formatos deve ser preservado integralmente no <summary>'
  );
  assert.match(formatsAcc.html, /id="tbCompatTitle"/, 'accordion de formatos deve preservar #tbCompatTitle');
  assert.equal((formatsAcc.html.match(/<article\b[^>]*class="tb-compat-card\b/gi) || []).length, 3, 'accordion de formatos deve conter os 3 cards (WAV, AM4, NAM)');

  const matrixSummary = matrixAcc.html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || '';
  assert.ok(
    stripTags(matrixSummary).includes('Compatibilidade por equipamento (WAV IR · AM4Data · NAM)'),
    'título do accordion da matriz deve ser preservado integralmente no <summary>'
  );
  assert.match(matrixAcc.html, /class="tb-matrix-legend"/, 'legenda da matriz deve permanecer dentro do bloco recolhível');
  assert.match(matrixAcc.html, /class="tb-compat-matrix"/, 'tabela da matriz deve permanecer dentro do bloco recolhível');
  assert.match(matrixAcc.html, /class="tb-matrix-footnote"/, 'nota de rodapé da matriz deve permanecer dentro do bloco recolhível');
  assert.equal(matrixAcc.html, renderCompatMatrixHtml('pt-br'), 'matriz BR deve coincidir byte a byte com renderCompatMatrixHtml("pt-br")');

  const styleBlock = publicHtml.match(/<style>([\s\S]*?)<\/style>/i)?.[1] || '';
  assert.match(styleBlock, /\.tb-compat-summary:focus-visible/, 'deve estilizar foco de teclado :focus-visible no <summary>');
  assert.match(styleBlock, /\.tb-compat-accordion\[open\]\s*>\s*\.tb-compat-summary\s+\.tb-compat-chevron/, 'deve girar a seta quando o accordion estiver aberto');
  assert.match(styleBlock, /\.tb-compat-summary::-webkit-details-marker/, 'deve ocultar marcador nativo duplicado no WebKit');
  assert.match(styleBlock, /\.tb-compat-summary::marker/, 'deve ocultar marcador nativo duplicado no Gecko');
  assert.match(styleBlock, /\.tb-compat-summary\s*\{[\s\S]*?list-style:\s*none[\s\S]*?min-height:\s*(?:4[4-9]|[5-9]\d)px/i, 'deve ter list-style: none e alvo de toque >= 44px');
  assert.match(styleBlock, /\.tb-compat-formats-accordion\s+\.tb-compat-summary-title\s*\{[\s\S]*?min-width:\s*0/i, 'título do accordion de formatos deve permitir quebra segura (min-width: 0)');
  assert.match(styleBlock, /\.tb-compat-matrix-heading\s*\{[\s\S]*?min-width:\s*0/i, 'título do accordion da matriz deve permitir quebra segura (min-width: 0)');
  assert.match(styleBlock, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.tb-compat-chevron/i, 'deve respeitar prefers-reduced-motion: reduce');
});

// 9. Selo AM4Data nos 20 cards BR (sem "(Tank-B)")
test('store.js exibe selo exato "AM4Data" (sem "(Tank-B)") preservando WAV 24-bit, NAM e IR WAV imediato', () => {
  const storeSrc = fs.readFileSync(path.join(root, 'public', 'js', 'store.js'), 'utf8');
  const catalogMatch = storeSrc.match(/const produtos = \[([\s\S]*?)\n\];\n\nconst grid/);
  assert.ok(catalogMatch, 'catálogo produtos deve existir em store.js');
  assert.equal((catalogMatch[1].match(/irId\s*:\s*["'][^"']+["']/g) || []).length, 20, 'catálogo BR deve ter 20 IRs');

  const specsMatch = storeSrc.match(/<div class="tb-card-specs">([\s\S]*?)<\/div>/);
  assert.ok(specsMatch, 'store.js deve renderizar .tb-card-specs nos cards IR');
  const chips = [...specsMatch[1].matchAll(/<span class="tb-spec-chip">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(chips, ['WAV 24-bit', 'AM4Data', 'NAM', 'IR WAV imediato']);
  assert.doesNotMatch(storeSrc, /AM4Data\s*\(Tank-B\)/i);
});

test('public/index.html atualiza cache-bust de store.js para recarregar selo AM4Data', () => {
  const scriptMatch = publicHtml.match(/<script\s+src="js\/store\.js\?v=([^"]+)"/i);
  assert.ok(scriptMatch, 'public/index.html deve carregar js/store.js com ?v=');
  assert.notEqual(scriptMatch[1], '20261223-escute-btn', 'cache-bust ?v= de store.js deve ser atualizado');
});
