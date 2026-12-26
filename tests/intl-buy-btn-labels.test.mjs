import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import cartCoreUsd from "../public/js/cart-core-usd.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const STORE_INTL_JS = path.join(ROOT, "public", "js", "store-intl.js");
const INTL_PAGES = [
  { key: "pt-pt", file: path.join(ROOT, "public", "pt-pt", "index.html"), expectedLabel: "Comprar agora" },
  { key: "es", file: path.join(ROOT, "public", "es", "index.html"), expectedLabel: "Comprar ahora" },
  { key: "en", file: path.join(ROOT, "public", "en", "index.html"), expectedLabel: "Buy now" }
];
const EXPECTED_CACHE_BUST = "20261226-delivery-14d-v1";

function renderCardsHtml(locale) {
  const cards = [];
  const makeEl = (tag = "div", id = "") => ({
    tagName: tag.toUpperCase(),
    id,
    className: "",
    dataset: {},
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    value: "",
    style: {},
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    appendChild(child) {
      if (id === "produtos") cards.push(child);
      return child;
    },
    setAttribute() {},
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; }
  });
  const byId = new Map();
  ["produtos", "catalogCount", "catalogEmptyState", "tbCartHeaderBtn", "tbCartCount", "tbCartItems",
    "tbCartHint", "tbCartProgress", "tbCartSubtotal", "tbCartDiscountLabel", "tbCartDiscount",
    "tbCartTotal", "tbCartCheckoutBtn", "tbCartClearBtn", "tbCartError", "tbCartStickyBar",
    "tbCartStickySummary", "tbCartStickyTotal", "tbCartDialog", "tbKitMeterStatus", "tbKitMeterSaving",
    "tbKitProgress", "tbKitQuickFillBtn", "tbCartBonusRow", "tbCartBonusLabel", "tbCartBonusValue"]
    .forEach((id) => byId.set(id, makeEl("div", id)));

  const doc = {
    body: makeEl("body"),
    documentElement: makeEl("html"),
    cookie: "",
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const win = {
    TB_INTL_LOCALE: locale,
    TBBassCartCoreUSD: cartCoreUsd,
    document: doc,
    location: { search: "", hostname: "tbbassir.com.br", href: `https://tbbassir.com.br/${locale}/` },
    localStorage: { getItem: () => null, setItem() {} },
    gtag() {},
    open() {}
  };
  const src = fs.readFileSync(STORE_INTL_JS, "utf8");
  vm.runInNewContext(src, {
    window: win, document: doc, URLSearchParams, console, Math, Number, String, Array, Set, Object, Map, Promise, encodeURIComponent
  });
  return cards;
}

for (const { key, expectedLabel } of INTL_PAGES) {
  test(`${key}: all 20 card buy buttons show exact "${expectedLabel}" without "— USD" and keep USD price/link`, () => {
    const cards = renderCardsHtml(key);
    assert.equal(cards.length, 20, `${key} must render 20 cards`);
    cards.forEach((card, i) => {
      const product = cartCoreUsd.IR_CATALOG_ITEMS_USD[i];
      const match = card.innerHTML.match(/<a class="buy-btn tb-intl-buy-btn"[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/);
      assert.ok(match, `${key} card ${product.irId} missing buy button`);
      assert.equal(match[1], product.link, `${key} card ${product.irId} checkout URL changed`);
      assert.equal(match[2], expectedLabel, `${key} card ${product.irId} buy button label mismatch`);
      assert.doesNotMatch(match[2], /—\s*USD|\bUSD\b/i, `${key} buy button must drop USD suffix`);
      assert.ok(card.innerHTML.includes(cartCoreUsd.formatUSD(product.preco)), `${key} card ${product.irId} must keep official USD price`);
    });
  });
}

test(`intl HTMLs bump store-intl.js cache-bust to ?v=${EXPECTED_CACHE_BUST} without altering other scripts`, () => {
  for (const { key, file } of INTL_PAGES) {
    const html = fs.readFileSync(file, "utf8");
    assert.ok(html.includes(`/js/store-intl.js?v=${EXPECTED_CACHE_BUST}`), `${key} must load store-intl.js?v=${EXPECTED_CACHE_BUST}`);
    assert.ok(!html.includes('/js/store-intl.js?v=20261224-mystery-v1'), `${key} must not retain old store-intl.js query`);
    assert.ok(html.includes('/js/cart-core-usd.js?v=20261221-usd-cart-v2'), `${key} must keep cart-core-usd.js intact`);
    assert.ok(html.includes('/js/currency-estimate-usd.js?v=20261226-fx-v3'), `${key} must bump currency-estimate-usd.js to 20261226-fx-v3`);
    assert.ok(html.includes('/js/consent-intl.js?v=20261226-intl-consent-v3'), `${key} must load consent-intl.js v3`);
  }
});
