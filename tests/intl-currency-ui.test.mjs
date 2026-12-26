import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import cartCoreUsd from "../public/js/cart-core-usd.js";
import fx from "../public/js/currency-estimate-usd.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const BR_HTML = path.join(ROOT, "public", "index.html");
const INTL_PAGES = [
  { key: "pt-pt", file: path.join(ROOT, "public", "pt-pt", "index.html") },
  { key: "en", file: path.join(ROOT, "public", "en", "index.html") },
  { key: "es", file: path.join(ROOT, "public", "es", "index.html") }
];
const STORE_INTL_JS = path.join(ROOT, "public", "js", "store-intl.js");

test("intl HTML pages use USD only and load the approved conversion refinements", () => {
  for (const { key, file } of INTL_PAGES) {
    const html = fs.readFileSync(file, "utf8");
    const consentIdx = html.indexOf('/js/consent-intl.js?v=20261226-intl-consent-v3');
    const fxIdx = html.indexOf('/js/currency-estimate-usd.js?v=20261226-fx-v3');
    const storeIdx = html.indexOf('/js/store-intl.js?v=20261226-usd-refinements-v1');
    assert.ok(consentIdx > -1, `${key} must load consent-intl.js?v=20261226-intl-consent-v3`);
    assert.equal(fxIdx, -1, `${key} must not load currency estimates`);
    assert.ok(storeIdx > -1, `${key} must load the approved USD storefront`);
    assert.match(html, /\.tb-price-est\s*\{/, `${key} must define .tb-price-est style`);
  }
});

test("intl tracking IDs are gated behind consent-intl.js with zero UTMify, zero legacy pixel, zero static head trackers or CAPI tokens", () => {
  const consentSrc = fs.readFileSync(path.join(ROOT, "public", "js", "consent-intl.js"), "utf8");

  assert.doesNotMatch(consentSrc, /utmify\.com\.br|6a1f37d4b460776ed0169286|1147738740851849|window\.pixelId/i, "consent-intl.js must not load legacy UTMify or old pixel");
  assert.ok(consentSrc.includes('3042810826051489'));
  assert.ok(consentSrc.includes('G-FNRVG1V5MC'));
  assert.ok(consentSrc.includes('AW-18480330357'));
  assert.doesNotMatch(consentSrc, /EAA[A-Za-z0-9]{15,}/);

  for (const { key, file } of INTL_PAGES) {
    const html = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(html, /googletagmanager\.com|fbevents\.js|utmify\.com\.br|6a1f37d4b460776ed0169286|1147738740851849/i, `${key} must not load trackers statically or legacy UTMify`);
    assert.doesNotMatch(html, /EAA[A-Za-z0-9]{15,}/, `${key} must never embed a Meta CAPI token`);
  }
});

test("store-intl.js integrates currency estimate cleanly without Cakto additions or checkout mutations", () => {
  const src = fs.readFileSync(STORE_INTL_JS, "utf8");
  assert.ok(src.includes("window.TBBassCurrencyEstimateUSD"), "store-intl.js must read TBBassCurrencyEstimateUSD");
  assert.ok(src.includes("tb-price-est"), "store-intl.js must render .tb-price-est elements");
  assert.ok(src.includes("tb-intl-price-note"), "store-intl.js must update .tb-intl-price-note banner");
  assert.doesNotMatch(src, /EAA[A-Za-z0-9]{15,}/, "store-intl.js must never embed a Meta CAPI token");
  assert.match(src, /core\.formatUSD\(p\.preco\)/, "official USD price rendering must remain intact");
  const caktoMatches = src.match(/cakto/gi) || [];
  assert.ok(caktoMatches.length <= 3, `store-intl.js Cakto mentions must stay <= 3 (found ${caktoMatches.length})`);
});

test("pt-pt static payment notes mention PayPal USD exception consistently", () => {
  const html = fs.readFileSync(path.join(ROOT, "public", "pt-pt", "index.html"), "utf8");
  const kitNote = html.match(/<p class="kit-payment-note">([\s\S]*?)<\/p>/)?.[1] || "";
  const cartNote = html.match(/<p class="tb-cart-payment-note">([\s\S]*?)<\/p>/)?.[1] || "";
  assert.match(kitNote, /PayPal/i);
  assert.match(kitNote, /moeda local/i);
  assert.match(cartNote, /exceto PayPal/i);
  assert.match(cartNote, /USD/);
});

function createRuntimeHarness({ locale = "pt-pt", countryPromise, estimates = true }) {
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
      querySelector(sel) {
        if (sel === ".tb-price-est") return this._estEl || null;
        if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
        return null;
      },
      querySelectorAll() { return []; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      load() {},
      play() { return Promise.resolve(); },
      pause() {},
      paused: true,
      currentTime: 0,
      duration: 10
    };
    if (id) byId.set(id, el);
    return el;
  };

  const grid = makeEl("div", "produtos");
  const noteEl = makeEl("div");
  noteEl.className = "tb-intl-price-note";
  noteEl.innerHTML = "INITIAL_NOTE";
  [
    "tbCartHeaderBtn", "tbCartCount", "tbKitMeterStatus", "tbKitMeterSaving", "tbKitProgress",
    "tbCartItems", "tbCartHint", "tbCartProgress", "tbCartSubtotal", "tbCartDiscountLabel",
    "tbCartDiscount", "tbCartTotal", "tbCartCheckoutBtn", "tbCartClearBtn", "tbCartError",
    "tbCartStickyBar", "tbCartStickySummary", "tbCartStickyTotal", "tbCartDialog",
    "tbKitQuickFillBtn", "catalogCount", "catalogEmptyState", "tbConvStartingPrice", "tbConvExampleOld", "tbConvExampleTotal", "tbConvExampleSaving"
  ].forEach((id) => makeEl("div", id));

  const modalChildren = {
    "#tbCardVideoPlayer": makeEl("video", "tbCardVideoPlayer"),
    "#tbVideoModalClose": makeEl("button", "tbVideoModalClose"),
    "#tbVideoPrevBtn": makeEl("button", "tbVideoPrevBtn"),
    "#tbVideoNextBtn": makeEl("button", "tbVideoNextBtn"),
    "#tbCardVideoSelect": makeEl("select", "tbCardVideoSelect"),
    "#tbVideoModalBuyBtn": makeEl("a", "tbVideoModalBuyBtn"),
    "#tbVideoModalCartBtn": makeEl("button", "tbVideoModalCartBtn"),
    "#tbVideoModalTone": makeEl("span", "tbVideoModalTone"),
    "#tbVideoModalTitle": makeEl("h2", "tbVideoModalTitle"),
    "#tbVideoModalDesc": makeEl("p", "tbVideoModalDesc"),
    "#tbVideoModalPrice": makeEl("div", "tbVideoModalPrice"),
    "#tbVideoModalCounter": makeEl("span", "tbVideoModalCounter")
  };

  const origCreate = (tag) => {
    const el = makeEl(tag);
    el._estEl = makeEl("span");
    el._estEl.hidden = true;
    const baseQs = el.querySelector.bind(el);
    el.querySelector = (sel) => modalChildren[sel] || baseQs(sel);
    return el;
  };

  const doc = {
    body: makeEl("body"),
    documentElement: makeEl("html"),
    cookie: "",
    createElement: origCreate,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel === ".tb-intl-price-note" ? noteEl : null),
    querySelectorAll: (sel) => {
      if (sel === "#produtos .card[data-price]") return grid.children;
      return [];
    },
    addEventListener() {}
  };

  const fxStub = {
    ...fx,
    fetchCountryCode: () => countryPromise
  };
  const win = {
    TB_INTL_LOCALE: locale,
    TBBassCartCoreUSD: cartCoreUsd,
    TBBassCurrencyEstimateUSD: estimates ? fxStub : undefined,
    location: { search: "", hostname: "tbbassir.com.br", href: "https://tbbassir.com.br/pt-pt/" },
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
  vm.runInNewContext(src, { window: win, document: doc, URLSearchParams, console, Math, Number, String, Array, Set, Object, Map, Promise, encodeURIComponent });
  return { win, byId, grid, noteEl, modalChildren };
}

test("store-intl.js runtime: updates cards, cart, sticky bar, meter saving, modal, and banner after /api/geo resolves", async () => {
  let resolveCountry;
  const countryPromise = new Promise((r) => { resolveCountry = r; });
  const h = createRuntimeHarness({ locale: "pt-pt", countryPromise });

  // Before /api/geo resolves: 0 discount must NOT show (€0,00) and modal shows pure USD
  assert.doesNotMatch(h.byId.get("tbKitMeterSaving").textContent, /€/);
  h.win.openCardVideoModal("fender-ultra-2");
  assert.equal(h.modalChildren["#tbVideoModalPrice"].textContent, "$15.90 USD");
  h.byId.get("tbKitQuickFillBtn").click();
  assert.equal(h.byId.get("tbCartTotal").textContent, "$45.22 USD");

  // Resolve PT (EUR) asynchronously
  resolveCountry("PT");
  await new Promise((r) => setImmediate(r));

  const firstCardEst = h.grid.children[0]._estEl;
  assert.equal(firstCardEst.hidden, false);
  assert.match(firstCardEst.textContent, /16[.,]70.*€.*estimativa/);
  assert.match(h.modalChildren["#tbVideoModalPrice"].textContent, /\$15\.90 USD \(≈ 16[.,]70.*€\)/);
  assert.match(h.byId.get("tbCartItems").innerHTML, /\$15\.90 USD \(≈ 16[.,]70/);
  assert.match(h.byId.get("tbCartSubtotal").textContent, /\$64\.60 USD \(≈ 67[.,]83/);
  assert.match(h.byId.get("tbCartDiscount").textContent, /-\$19\.38 USD \(≈ 20[.,]35/);
  assert.match(h.byId.get("tbCartTotal").textContent, /\$45\.22 USD \(≈ 47[.,]48/);
  assert.match(h.byId.get("tbCartStickyTotal").textContent, /\$45\.22 USD \(≈ 47[.,]48/);
  assert.match(h.byId.get("tbKitMeterSaving").textContent, /\$19\.38 USD \(≈ 20[.,]35/);
  assert.match(h.noteEl.innerHTML, /EUR/);
  assert.match(h.noteEl.innerHTML, /PayPal/);
  assert.match(h.noteEl.innerHTML, /18,80\s*€/);

  // Clear cart: 0 discount must hide (≈ 0,00 €)
  h.byId.get("tbCartClearBtn").click();
  assert.doesNotMatch(h.byId.get("tbKitMeterSaving").textContent, /€/);
  assert.doesNotMatch(h.byId.get("tbCartDiscount").textContent, /€/);
});

test("store-intl.js runtime: keeps pure USD for AO and rejected /api/geo promise", async () => {
  const hAo = createRuntimeHarness({ locale: "pt-pt", countryPromise: Promise.resolve("AO") });
  await new Promise((r) => setImmediate(r));
  assert.equal(hAo.grid.children[0]._estEl.hidden, true);
  assert.equal(hAo.noteEl.innerHTML, "INITIAL_NOTE");

  const hErr = createRuntimeHarness({ locale: "en", countryPromise: Promise.reject(new Error("boom")) });
  await new Promise((r) => setImmediate(r));
  assert.equal(hErr.grid.children[0]._estEl.hidden, true);
  assert.equal(hErr.noteEl.innerHTML, "INITIAL_NOTE");
});


test("published USD-only storefront: 20 cards and bundle totals have no local currency estimates in all languages", async () => {
  for (const locale of ["en", "es", "pt-pt"]) {
    const h = createRuntimeHarness({ locale, countryPromise: Promise.resolve("PT"), estimates: false });
    await new Promise((r) => setImmediate(r));
    assert.equal(h.grid.children.length, 20);
    assert.equal(h.byId.get("tbConvStartingPrice").textContent, "$10.90 USD");
    assert.equal(h.byId.get("tbConvExampleOld").textContent, "$64.60 USD");
    assert.equal(h.byId.get("tbConvExampleTotal").textContent, "$45.22 USD");
    assert.equal(h.byId.get("tbConvExampleSaving").textContent, "$19.38 USD");
    for (const card of h.grid.children) {
      assert.match(card.innerHTML, /class="tb-price-est" hidden/);
      assert.match(card.innerHTML, /30% OFF/);
      assert.doesNotMatch(card.innerHTML, /€/);
    }
    h.win.openCardVideoModal("fender-ultra-2");
    assert.equal(h.modalChildren["#tbVideoModalPrice"].textContent, "$15.90 USD");
    h.byId.get("tbKitQuickFillBtn").click();
    assert.equal(h.byId.get("tbCartTotal").textContent, "$45.22 USD");
    assert.equal(h.byId.get("tbCartDiscount").textContent, "-$19.38 USD");
  }
});
