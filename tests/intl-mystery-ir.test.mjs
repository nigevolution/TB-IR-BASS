import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import cartCoreUsd from "../public/js/cart-core-usd.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const STORE_INTL_JS = path.join(ROOT, "public", "js", "store-intl.js");
const INTL_PAGES = [
  { key: "en", file: path.join(ROOT, "public", "en", "index.html") },
  { key: "es", file: path.join(ROOT, "public", "es", "index.html") },
  { key: "pt-pt", file: path.join(ROOT, "public", "pt-pt", "index.html") }
];

const EXPECTED_COPY = {
  en: {
    card: "🎁 + 1 Free Mystery IR (unlocks in 14 days)",
    cartLabel: "Mystery IR (bonus gift)",
    cartValue: "Free • 14 days",
    immediateSpec: "Immediate IR"
  },
  es: {
    card: "🎁 + 1 IR misterioso gratis (disponible en 14 días)",
    cartLabel: "IR misterioso (regalo)",
    cartValue: "Gratis • 14 días",
    immediateSpec: "IR Inmediato"
  },
  "pt-pt": {
    card: "🎁 + 1 IR misterioso grátis (desbloqueado em 14 dias)",
    cartLabel: "IR misterioso (brinde)",
    cartValue: "Grátis • 14 dias",
    immediateSpec: "IR Imediato"
  }
};

function createDomHarness(locale) {
  const byId = new Map();
  const makeEl = (tag = "div", id = "") => {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: "",
      dataset: {},
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      open: false,
      value: "",
      children: [],
      style: {},
      attrs: {},
      listeners: {},
      classList: {
        set: new Set(),
        toggle(cls, force) {
          if (force === true) this.set.add(cls);
          else if (force === false) this.set.delete(cls);
          else if (this.set.has(cls)) this.set.delete(cls);
          else this.set.add(cls);
        },
        add(cls) { this.set.add(cls); },
        remove(cls) { this.set.delete(cls); },
        contains(cls) { return this.set.has(cls); }
      },
      appendChild(child) {
        this.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(ev, fn) {
        this.listeners[ev] = this.listeners[ev] || [];
        this.listeners[ev].push(fn);
      },
      click() {
        (this.listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {} }));
      },
      closest() { return null; },
      querySelector(sel) {
        if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
        return null;
      },
      querySelectorAll() { return []; },
      showModal() { this.open = true; },
      close() { this.open = false; }
    };
    if (id) byId.set(id, el);
    return el;
  };

  const grid = makeEl("div", "produtos");
  [
    "tbCartHeaderBtn", "tbCartCount", "tbKitMeterStatus", "tbKitMeterSaving", "tbKitProgress",
    "tbCartItems", "tbCartHint", "tbCartProgress", "tbCartSubtotal", "tbCartDiscountLabel",
    "tbCartDiscount", "tbCartBonusRow", "tbCartBonusLabel", "tbCartBonusValue", "tbCartTotal",
    "tbCartCheckoutBtn", "tbCartClearBtn", "tbCartError", "tbCartStickyBar",
    "tbCartStickySummary", "tbCartStickyTotal", "tbCartDialog", "tbKitQuickFillBtn",
    "catalogCount", "catalogEmptyState"
  ].forEach((id) => makeEl("div", id));
  byId.get("tbCartBonusRow").hidden = true;

  const docListeners = {};
  const doc = {
    body: makeEl("body"),
    documentElement: makeEl("html"),
    cookie: "",
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === "#produtos [data-tone-profile]") return grid.children;
      return [];
    },
    addEventListener(ev, fn) {
      docListeners[ev] = docListeners[ev] || [];
      docListeners[ev].push(fn);
    }
  };

  const triggerCartAdd = (irId) => {
    const fakeBtn = { dataset: { cartIr: irId } };
    const fakeTarget = {
      closest(sel) {
        return sel === "[data-cart-ir]" ? fakeBtn : null;
      }
    };
    (docListeners.click || []).forEach((fn) => fn({ target: fakeTarget, preventDefault() {} }));
  };

  const win = {
    TB_INTL_LOCALE: locale,
    TBBassCartCoreUSD: cartCoreUsd,
    location: { search: "", hostname: "tbbassir.com.br", href: `https://tbbassir.com.br/${locale}/` },
    localStorage: {
      store: {},
      getItem(k) { return this.store[k] ?? null; },
      setItem(k, v) { this.store[k] = v; }
    },
    gtag() {},
    open() {}
  };
  win.document = doc;

  const src = fs.readFileSync(STORE_INTL_JS, "utf8");
  vm.runInNewContext(src, {
    window: win,
    document: doc,
    URLSearchParams,
    console,
    Math,
    Number,
    String,
    Array,
    Set,
    Object,
    Map,
    Promise,
    encodeURIComponent
  });

  return { byId, grid, triggerCartAdd };
}

for (const locale of ["en", "es", "pt-pt"]) {
  test(`store-intl.js (${locale}): renders localized mystery IR note on all 20 cards between price stack and actions`, () => {
    const expected = EXPECTED_COPY[locale];
    const h = createDomHarness(locale);
    assert.equal(h.grid.children.length, 20, `${locale} must render all 20 cards`);

    for (const card of h.grid.children) {
      const html = card.innerHTML;
      const priceStackIdx = html.indexOf('<div class="tb-price-stack">');
      const noteMarkup = `<p class="tb-mystery-note">${expected.card}</p>`;
      const noteIdx = html.indexOf(noteMarkup);
      const actionsIdx = html.indexOf('<div class="tb-card-actions">');

      assert.ok(priceStackIdx > -1, `${card.id} must keep .tb-price-stack`);
      assert.ok(noteIdx > priceStackIdx, `${card.id} must render exact .tb-mystery-note after .tb-price-stack`);
      assert.ok(actionsIdx > noteIdx, `${card.id} must render .tb-mystery-note before .tb-card-actions`);
      assert.ok(html.includes('class="tb-price-est"'), `${card.id} must keep .tb-price-est`);
      assert.ok(html.includes("WAV 24-bit"), `${card.id} must keep WAV 24-bit spec`);
      assert.ok(html.includes("AM4Data"), `${card.id} must keep AM4Data spec`);
      assert.ok(html.includes("NAM"), `${card.id} must keep NAM spec`);
      assert.ok(html.includes(expected.immediateSpec), `${card.id} must keep immediate IR spec`);
      assert.doesNotMatch(html, /dmark/i, `${card.id} must never reveal DMARK`);
    }
  });

  test(`store-intl.js (${locale}): syncs #tbCartBonusRow hidden when empty and 1 bonus gift for 1 or 4 items`, () => {
    const expected = EXPECTED_COPY[locale];
    const h = createDomHarness(locale);
    const bonusRow = h.byId.get("tbCartBonusRow");
    const bonusLabel = h.byId.get("tbCartBonusLabel");
    const bonusValue = h.byId.get("tbCartBonusValue");

    // 0 items -> hidden
    assert.equal(bonusRow.hidden, true, `${locale} bonus row must be hidden when cart is empty`);

    // 1 item -> visible with 1 bonus gift
    h.triggerCartAdd("fender-ultra-2");
    assert.equal(bonusRow.hidden, false, `${locale} bonus row must show when cart has 1 item`);
    assert.equal(bonusLabel.textContent, expected.cartLabel);
    assert.equal(bonusValue.textContent, expected.cartValue);
    assert.equal(h.byId.get("tbCartTotal").textContent, "$15.90 USD");

    // 4 items via quick fill -> still 1 bonus gift, USD pricing untouched
    h.byId.get("tbKitQuickFillBtn").click();
    assert.equal(bonusRow.hidden, false, `${locale} bonus row must stay visible when cart has 4 items`);
    assert.equal(bonusLabel.textContent, expected.cartLabel);
    assert.equal(bonusValue.textContent, expected.cartValue);
    assert.equal(h.byId.get("tbCartTotal").textContent, "$45.22 USD");

    // Clear cart -> hidden again
    h.byId.get("tbCartClearBtn").click();
    assert.equal(bonusRow.hidden, true, `${locale} bonus row must hide again after clearing cart`);
    assert.equal(h.byId.get("tbCartTotal").textContent, "$0.00 USD");
  });
}

test("intl HTMLs include #tbCartBonusRow before total, matching CSS, and updated cache-busts", () => {
  for (const { key, file } of INTL_PAGES) {
    const html = fs.readFileSync(file, "utf8");
    const bonusRowMarkup = '<div id="tbCartBonusRow" class="tb-cart-summary-row is-bonus" hidden><span id="tbCartBonusLabel"></span><span id="tbCartBonusValue"></span></div>';
    const bonusIdx = html.indexOf(bonusRowMarkup);
    const totalIdx = html.indexOf('<div class="tb-cart-summary-row is-total">');
    assert.ok(bonusIdx > -1, `${key} must include #tbCartBonusRow exact markup`);
    assert.ok(totalIdx > bonusIdx, `${key} must place #tbCartBonusRow before .tb-cart-summary-row.is-total`);

    assert.match(html, /\.tb-mystery-note\s*\{/, `${key} must style .tb-mystery-note`);
    assert.match(html, /\.tb-cart-summary-row\.is-bonus\s*\{/, `${key} must style .tb-cart-summary-row.is-bonus`);
    assert.match(html, /\.tb-cart-summary-row\.is-bonus\[hidden\]\s*\{[^}]*display:\s*none\s*!important/s, `${key} must hide .tb-cart-summary-row.is-bonus[hidden]`);

    assert.ok(html.includes('/js/cart-core-usd.js?v=20261221-usd-cart-v2'), `${key} must leave cart-core-usd.js query unchanged`);
    assert.ok(!html.includes('/js/currency-estimate-usd.js?'), `${key} must show only USD`);
    assert.ok(html.includes('/js/store-intl.js?v=20261226-usd-refinements-v1'), `${key} must bump store-intl.js to 20261226-usd-refinements-v1`);
    assert.ok(!html.includes('/js/store-intl.js?v=20261226-mystery-14d-v1'), `${key} must not retain old store-intl.js query`);
    assert.ok(html.includes('/js/consent-intl.js?v=20261226-intl-consent-v3'), `${key} must load consent-intl.js v3`);
    assert.ok(!html.includes('/js/store-intl.js?v=20261224-mystery-v1'), `${key} must not retain old store-intl.js query`);
  }
});

test("security & brand guardrails: zero DMARK, zero R$/BRL/PIX/CAPI token, cakto counts preserved", () => {
  const forbidden = [/dmark/i, /R\$/, /\bBRL\b/i, /\bPIX\b/i, /EAA[A-Za-z0-9]{15,}/];
  const storeSrc = fs.readFileSync(STORE_INTL_JS, "utf8");
  for (const re of forbidden) {
    assert.doesNotMatch(storeSrc, re, `Forbidden ${re} found in store-intl.js`);
  }
  const storeCaktoCount = (storeSrc.match(/cakto/gi) || []).length;
  assert.ok(storeCaktoCount <= 3, `store-intl.js cakto count must be <= 3 (found ${storeCaktoCount})`);

  for (const { key, file } of INTL_PAGES) {
    const html = fs.readFileSync(file, "utf8");
    for (const re of forbidden) {
      assert.doesNotMatch(html, re, `Forbidden ${re} found in ${key}/index.html`);
    }
    const footer = html.match(/<div class="tb-footer-contact"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
    assert.match(footer, /(?:Sold by|Vendido por) Cakto Commerce OÜ/);
    assert.match(footer, /Merchant of Record/);
    const htmlWithoutSellerDisclosure = html.replace(/(<div class="tb-footer-contact"[^>]*>\s*<p>(?:Sold by|Vendido por)) Cakto Commerce OÜ/, "$1");
    const htmlCaktoCount = (htmlWithoutSellerDisclosure.match(/cakto/gi) || []).length;
    assert.ok(htmlCaktoCount <= 9, `${key}/index.html: Cakto mentions outside seller disclosure must be <= 9 (found ${htmlCaktoCount})`);
  }
});
