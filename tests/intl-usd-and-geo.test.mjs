import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveIntlRedirect } from "../netlify/edge-functions/geo-redirect.ts";
import cartCoreUsd from "../public/js/cart-core-usd.js";
import {
  CAKTO_USD_CART_PARENT_PRODUCT_ID,
  USD_IR_CATALOG_BY_ID,
  resolveUsdIrIdsFromOfferName,
  resolveUsdMemberAreasForIrIds,
  resolveUsdServerCartQuote
} from "../netlify/functions/lib/cart-catalog-usd.mjs";
import { createUsdCartCheckoutHandler } from "../netlify/functions/create-cart-checkout-usd.mjs";
import caktoWebhookUsdDefault, { processUsdWebhookRequest } from "../netlify/functions/cakto-webhook-usd.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const EN_HTML = path.join(ROOT, "public", "en", "index.html");
const ES_HTML = path.join(ROOT, "public", "es", "index.html");
const PT_PT_HTML = path.join(ROOT, "public", "pt-pt", "index.html");
const STORE_INTL_JS = path.join(ROOT, "public", "js", "store-intl.js");
const CART_CORE_USD_JS = path.join(ROOT, "public", "js", "cart-core-usd.js");
const NETLIFY_TOML = path.join(ROOT, "netlify.toml");

const CATALOG_PATH = path.join(ROOT, "tests", "fixtures", "usd-products-catalog.json");

test("geo-redirect: Brazil stays on Portuguese storefront", () => {
  assert.equal(resolveIntlRedirect("https://tbbassir.com.br/", "BR", null), null);
  assert.equal(resolveIntlRedirect("https://tbbassir.com.br/ir/fender-ultra-2/", "BR", null), null);
  assert.equal(resolveIntlRedirect("https://tbbassir.com.br/?utm_source=ig", "BR", "tb_lang=en"), null);
});

test("geo-redirect: Spanish-speaking countries redirect to /es/ preserving query", () => {
  for (const cc of ["MX", "ES", "AR", "CO", "CL", "PE", "UY"]) {
    assert.equal(
      resolveIntlRedirect("https://tbbassir.com.br/?utm_source=ads&gclid=123", cc, null),
      "https://tbbassir.com.br/es/?utm_source=ads&gclid=123",
      `Expected /es/ for ${cc}`
    );
  }
  assert.equal(
    resolveIntlRedirect("https://tbbassir.com.br/ir/sadowsky-metroline/", "ES", null),
    "https://tbbassir.com.br/es/"
  );
});

test("geo-redirect: English / rest-of-world countries redirect to /en/", () => {
  for (const cc of ["US", "CA", "GB", "DE", "FR", "JP", "AU"]) {
    assert.equal(
      resolveIntlRedirect("https://tbbassir.com.br/?fbclid=xyz", cc, null),
      "https://tbbassir.com.br/en/?fbclid=xyz",
      `Expected /en/ for ${cc}`
    );
  }
});

test("geo-redirect: Portugal and Lusophone non-BR countries redirect to /pt-pt/", () => {
  for (const cc of ["PT", "AO", "MZ", "CV"]) {
    assert.equal(
      resolveIntlRedirect("https://tbbassir.com.br/?utm_source=meta", cc, null),
      "https://tbbassir.com.br/pt-pt/?utm_source=meta",
      `Expected /pt-pt/ for ${cc}`
    );
  }
});

test("geo-redirect: cookie honors en/es/pt-pt only and ignores pt to prevent BRL leak", () => {
  assert.equal(
    resolveIntlRedirect("https://tbbassir.com.br/", "US", "tb_lang=es"),
    "https://tbbassir.com.br/es/"
  );
  assert.equal(
    resolveIntlRedirect("https://tbbassir.com.br/", "MX", "tb_lang=en"),
    "https://tbbassir.com.br/en/"
  );
  assert.equal(
    resolveIntlRedirect("https://tbbassir.com.br/", "US", "tb_lang=pt-pt"),
    "https://tbbassir.com.br/pt-pt/"
  );
  assert.equal(
    resolveIntlRedirect("https://tbbassir.com.br/", "US", "tb_lang=pt"),
    "https://tbbassir.com.br/en/"
  );
  assert.equal(
    resolveIntlRedirect("https://tbbassir.com.br/", "AR", "tb_lang=pt"),
    "https://tbbassir.com.br/es/"
  );
  assert.equal(
    resolveIntlRedirect("https://tbbassir.com.br/", "PT", "tb_lang=pt"),
    "https://tbbassir.com.br/pt-pt/"
  );
});

test("geo-redirect: bypasses /en/, /es/, /pt-pt/, static assets, policies, and /L/* vault links", () => {
  const bypassUrls = [
    "https://tbbassir.com.br/en/",
    "https://tbbassir.com.br/es/",
    "https://tbbassir.com.br/pt-pt/",
    "https://tbbassir.com.br/assets/instruments/studio-v2/fender-ultra-2.jpg",
    "https://tbbassir.com.br/videos/ir/fender-ultra-2.mp4",
    "https://tbbassir.com.br/videos/premium/feedbacks-reais-en.vtt",
    "https://tbbassir.com.br/js/store-intl.js",
    "https://tbbassir.com.br/L/abc123",
    "https://tbbassir.com.br/obrigado/",
    "https://tbbassir.com.br/politica-de-privacidade/",
    "https://tbbassir.com.br/robots.txt",
    "https://tbbassir.com.br/sitemap.xml",
    "https://tbbassir.com.br/.netlify/functions/cakto-webhook",
  ];
  for (const url of bypassUrls) {
    assert.equal(resolveIntlRedirect(url, "US", null), null, `Should bypass ${url}`);
  }
  assert.equal(resolveIntlRedirect("https://tbbassir.com.br/en?utm=1", "US", null), "https://tbbassir.com.br/en/?utm=1");
  assert.equal(resolveIntlRedirect("https://tbbassir.com.br/es?utm=1", "MX", null), "https://tbbassir.com.br/es/?utm=1");
  assert.equal(resolveIntlRedirect("https://tbbassir.com.br/pt-pt?utm=1", "PT", null), "https://tbbassir.com.br/pt-pt/?utm=1");
  assert.equal(resolveIntlRedirect("https://tbbassir.com.br/", undefined, null), null);
});

test("intl storefront: zero BRL/R$/PIX/PT-link leakage in EN, ES, PT-PT, store-intl.js, and cart-core-usd.js", () => {
  const forbidden = [/R\$/, /\bBRL\b/i, /\bPIX\b/i, /Kit Personalizado/i, /\b12x\b/i, /parcel/i, /href="\/"/, /data-set-lang="pt"/];
  for (const file of [EN_HTML, ES_HTML, PT_PT_HTML, STORE_INTL_JS, CART_CORE_USD_JS]) {
    assert.equal(fs.existsSync(file), true, `Missing ${file}`);
    const content = fs.readFileSync(file, "utf-8");
    for (const re of forbidden) {
      assert.doesNotMatch(content, re, `Forbidden pattern ${re} found in ${path.basename(file)}`);
    }
  }
});

test("intl storefront: cart-core-usd.js and cart-catalog-usd.mjs match all 20 USD offers & member areas", () => {
  for (const file of [STORE_INTL_JS, CART_CORE_USD_JS]) {
    const check = spawnSync("node", ["--check", file]);
    assert.equal(check.status, 0, `Syntax error in ${path.basename(file)}: ${check.stderr.toString()}`);
  }

  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf-8"));
  assert.equal(catalog.length, 20);
  assert.equal(cartCoreUsd.IR_CATALOG_ITEMS_USD.length, 20);
  assert.equal(Object.keys(USD_IR_CATALOG_BY_ID).length, 20);

  const byOfferId = new Map(Object.values(USD_IR_CATALOG_BY_ID).map((item) => [item.offerId, item]));
  for (const entry of catalog) {
    const mapped = byOfferId.get(entry.offer_id);
    assert.ok(mapped, `Missing offer_id ${entry.offer_id} (${entry.name}) in USD_IR_CATALOG_BY_ID`);
    assert.equal(mapped.link, entry.checkout_url);
    assert.equal(mapped.preco, entry.usd);
    assert.equal(mapped.caktoProductId, entry.product_id);
    assert.equal(mapped.memberAreaId, entry.member_area_id);
  }
});

test("cart-core-usd: tiered discounts, deduplication, usd: prefix, and formatting", () => {
  assert.equal(cartCoreUsd.resolveDiscountPercent(0), 0);
  assert.equal(cartCoreUsd.resolveDiscountPercent(1), 0);
  assert.equal(cartCoreUsd.resolveDiscountPercent(2), 10);
  assert.equal(cartCoreUsd.resolveDiscountPercent(3), 20);
  assert.equal(cartCoreUsd.resolveDiscountPercent(4), 30);
  assert.equal(cartCoreUsd.resolveDiscountPercent(6), 30);

  const empty = cartCoreUsd.calculateUsdCartPricing([]);
  assert.equal(empty.mode, "empty");
  assert.equal(empty.cartKey, "");
  assert.equal(empty.finalTotal, 0);

  const single = cartCoreUsd.calculateUsdCartPricing(["fender-ultra-2", "fender-ultra-2", "invalid-id"]);
  assert.equal(single.mode, "single");
  assert.equal(single.count, 1);
  assert.equal(single.discountPercent, 0);
  assert.equal(single.finalTotal, 15.9);
  assert.equal(single.cartKey, "usd:fender-ultra-2");
  assert.equal(single.directCheckoutUrl, "https://pay.cakto.com.br/xt9fy3s");

  const two = cartCoreUsd.calculateUsdCartPricing(["fender-ultra-2", "sadowsky-metroline"]);
  assert.equal(two.mode, "dynamic");
  assert.equal(two.subtotal, 26.8);
  assert.equal(two.discountPercent, 10);
  assert.equal(two.discountAmount, 2.68);
  assert.equal(two.finalTotal, 24.12);
  assert.equal(two.cartKey, "usd:fender-ultra-2|sadowsky-metroline");

  const three = cartCoreUsd.calculateUsdCartPricing(["fender-ultra-2", "sadowsky-metroline", "trb-jp2"]);
  assert.equal(three.subtotal, 45.7);
  assert.equal(three.discountPercent, 20);
  assert.equal(three.discountAmount, 9.14);
  assert.equal(three.finalTotal, 36.56);

  const four = cartCoreUsd.calculateUsdCartPricing(["fender-ultra-2", "sadowsky-metroline", "trb-jp2", "sadowsky-m5"]);
  assert.equal(four.subtotal, 64.6);
  assert.equal(four.discountPercent, 30);
  assert.equal(four.discountAmount, 19.38);
  assert.equal(four.finalTotal, 45.22);
  assert.equal(cartCoreUsd.formatUSD(four.finalTotal), "$45.22 USD");
});

test("cart-catalog-usd: offer name fallback and member area resolution", () => {
  assert.throws(() => resolveUsdServerCartQuote([]));
  assert.throws(() => resolveUsdServerCartQuote(["unknown-ir"]));

  const quote = resolveUsdServerCartQuote(["mtd", "fodera"]);
  assert.equal(quote.currency, "USD");
  assert.equal(quote.priceCents, 4572);

  const parsed = resolveUsdIrIdsFromOfferName(
    "Custom Bundle TB-BASS IR USD (3 IRs - 20% OFF): Fender Ultra 2 + Sadowsky Metroline Jazz + MTD 535-24"
  );
  assert.deepEqual(parsed, ["fender-ultra-2", "mtd", "sadowsky-metroline"]);
  assert.deepEqual(resolveUsdIrIdsFromOfferName("Kit Personalizado TB-BASS IR (2 IRs - 10% OFF): MTD + Fodera"), []);

  const areas = resolveUsdMemberAreasForIrIds(["fender-ultra-2", "fender-ultra-2", "sadowsky-metroline"]);
  assert.equal(areas.length, 2);
  assert.equal(areas[0].memberAreaId, USD_IR_CATALOG_BY_ID["fender-ultra-2"].memberAreaId);
  assert.equal(areas[1].memberAreaId, USD_IR_CATALOG_BY_ID["sadowsky-metroline"].memberAreaId);
});

test("create-cart-checkout-usd: validates method/input, single shortcut, dynamic USD offer, and cache hit", async () => {
  const getRes = await createUsdCartCheckoutHandler(new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", { method: "GET" }));
  assert.equal(getRes.status, 405);

  const badRes = await createUsdCartCheckoutHandler(new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
    method: "POST",
    body: JSON.stringify({ irIds: ["not-real"] })
  }));
  assert.equal(badRes.status, 400);

  const singleRes = await createUsdCartCheckoutHandler(new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
    method: "POST",
    body: JSON.stringify({
      irIds: ["fender-ultra-2"],
      tracking: { utm_source: "meta", unknown_key: "drop-me" }
    })
  }));
  assert.equal(singleRes.status, 200);
  const singleJson = await singleRes.json();
  assert.equal(singleJson.mode, "single");
  assert.equal(singleJson.currency, "USD");
  assert.equal(singleJson.checkoutUrl, "https://pay.cakto.com.br/xt9fy3s?utm_source=meta");

  let createdMeta = null;
  let savedRecord = null;
  let syncedArgs = null;
  const missRes = await createUsdCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
      method: "POST",
      body: JSON.stringify({ irIds: ["fender-ultra-2", "sadowsky-metroline"], tracking: { gclid: "abc" } })
    }),
    {
      getSql: () => ({}),
      ensureSchema: async () => {},
      findCached: async () => null,
      getAccessToken: async () => "tok-usd",
      createOffer: async (_tok, meta) => {
        createdMeta = meta;
        return { productId: CAKTO_USD_CART_PARENT_PRODUCT_ID, offerId: "off123", checkoutUrl: "https://pay.cakto.com.br/off123" };
      },
      webhookId: "999",
      syncWebhook: async (...args) => { syncedArgs = args; },
      saveCached: async (_sql, rec) => {
        savedRecord = rec;
        return { checkout_url: rec.checkoutUrl };
      }
    }
  );
  assert.equal(missRes.status, 200);
  const missJson = await missRes.json();
  assert.equal(missJson.mode, "dynamic");
  assert.equal(missJson.currency, "USD");
  assert.equal(missJson.cached, false);
  assert.equal(missJson.discountPercent, 10);
  assert.equal(missJson.total, 24.12);
  assert.equal(missJson.checkoutUrl, "https://pay.cakto.com.br/off123?gclid=abc");
  assert.equal(createdMeta.currency, "USD");
  assert.equal(createdMeta.parentProductId, CAKTO_USD_CART_PARENT_PRODUCT_ID);
  assert.equal(savedRecord.cartKey, "usd:fender-ultra-2|sadowsky-metroline");
  assert.equal(savedRecord.priceCents, 2412);
  assert.deepEqual(syncedArgs, ["tok-usd", "999", CAKTO_USD_CART_PARENT_PRODUCT_ID]);

  let createCalled = false;
  const hitRes = await createUsdCartCheckoutHandler(
    new Request("https://tbbassir.com.br/.netlify/functions/create-cart-checkout-usd", {
      method: "POST",
      body: JSON.stringify({ irIds: ["sadowsky-metroline", "fender-ultra-2"] })
    }),
    {
      getSql: () => ({}),
      ensureSchema: async () => {},
      findCached: async (_sql, key, cents) => {
        assert.equal(key, "usd:fender-ultra-2|sadowsky-metroline");
        assert.equal(cents, 2412);
        return { checkout_url: "https://pay.cakto.com.br/off123" };
      },
      createOffer: async () => { createCalled = true; }
    }
  );
  const hitJson = await hitRes.json();
  assert.equal(hitJson.cached, true);
  assert.equal(createCalled, false);
});

test("cakto-webhook-usd: health, HMAC auth, enrollment, idempotency, offer-name fallback, and failure release", async () => {
  const health = await caktoWebhookUsdDefault(new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd", { method: "GET" }));
  assert.equal(health.status, 200);

  const secret = "test-usd-secret";
  const nowSec = 1797900000;
  const signedReq = (payloadObj, overrideSig = null) => {
    const rawBody = JSON.stringify(payloadObj);
    const sig = overrideSig ?? `v1=${crypto.createHmac("sha256", secret).update(`${nowSec}.${rawBody}`).digest("hex")}`;
    return new Request("https://tbbassir.com.br/.netlify/functions/cakto-webhook-usd", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-cakto-timestamp": String(nowSec),
        "x-cakto-signature": sig
      },
      body: rawBody
    });
  };

  const unauthRes = await processUsdWebhookRequest(
    signedReq({ event: "purchase_approved", data: { id: "ord-1" } }, "v1=bad"),
    { secret, nowSeconds: nowSec }
  );
  assert.equal(unauthRes.status, 401);

  const ignoredRes = await processUsdWebhookRequest(
    signedReq({ event: "pix_generated", data: { id: "ord-2" } }),
    { secret, nowSeconds: nowSec }
  );
  assert.equal(ignoredRes.status, 200);
  assert.equal((await ignoredRes.json()).ignored, true);

  const enrolledCalls = [];
  let markedArgs = null;
  let claimedRecord = null;
  const okRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: {
        id: "ord-3",
        customer: { email: "Buyer@Example.com" },
        offer: { id: "off123", name: "Custom Bundle TB-BASS IR USD (2 IRs - 10% OFF): Fender Ultra 2 + Sadowsky Metroline Jazz" },
        product: { id: CAKTO_USD_CART_PARENT_PRODUCT_ID }
      }
    }),
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimOrder: async (_sql, rec) => { claimedRecord = rec; return true; },
      getAccessToken: async () => "tok-usd",
      enroll: async (tok, areaId, email) => { enrolledCalls.push({ tok, areaId, email }); },
      markOrder: async (_sql, orderId, result) => { markedArgs = { orderId, result }; }
    }
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.enrolledCount, 2);
  assert.equal(claimedRecord.orderId, "usd:ord-3");
  assert.equal(enrolledCalls.length, 2);
  assert.equal(enrolledCalls[0].email, "buyer@example.com");
  assert.equal(markedArgs.orderId, "usd:ord-3");
  assert.equal(markedArgs.result.ga4Sent, false);
  assert.equal(markedArgs.result.enrollmentStatus.status, "enrolled_v3");

  let dupEnrolled = false;
  const dupRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-3", customer: { email: "buyer@example.com" }, offer: { id: "off123" } }
    }),
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => ["fender-ultra-2"],
      claimOrder: async () => false,
      enroll: async () => { dupEnrolled = true; }
    }
  );
  assert.equal((await dupRes.json()).duplicate, true);
  assert.equal(dupEnrolled, false);

  let releasedKey = null;
  const failRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-4", customer: { email: "buyer@example.com" }, offer: { id: "off999" } }
    }),
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => ["fender-ultra-2"],
      claimOrder: async () => true,
      getAccessToken: async () => "tok-usd",
      enroll: async () => { throw new Error("cakto down"); },
      releaseOrder: async (_sql, key) => { releasedKey = key; }
    }
  );
  assert.equal(failRes.status, 500);
  assert.equal(releasedKey, "usd:ord-4");
});

test("intl storefront: netlify.toml registers geo-redirect edge function and assets exist", () => {
  const toml = fs.readFileSync(NETLIFY_TOML, "utf-8");
  assert.match(toml, /\[\[edge_functions\]\][\s\S]*?function\s*=\s*"geo-redirect"[\s\S]*?path\s*=\s*"\/\*"/);

  for (const file of [EN_HTML, ES_HTML, PT_PT_HTML]) {
    const html = fs.readFileSync(file, "utf-8");
    const refs = [...html.matchAll(/(?:src|poster)="(\/[^"?#]+)(?:\?[^"]*)?"/g)].map((m) => m[1]);
    assert.ok(refs.length > 0, `Expected local asset refs in ${path.basename(file)}`);
    for (const ref of new Set(refs)) {
      const fullPath = path.join(ROOT, "public", ref.slice(1));
      assert.equal(fs.existsSync(fullPath), true, `Missing asset ${ref} referenced in ${path.basename(file)}`);
    }
    assert.match(html, /data-demo-audio="en"/);
    assert.match(html, /data-demo-audio="es"/);
    assert.match(html, /data-demo-audio="pt"/);
    assert.match(html, /data-fb-audio="en"/);
    assert.match(html, /data-fb-audio="es"/);
    assert.match(html, /data-fb-audio="pt"/);
    assert.match(html, /data-fb-cc="en"/);
    assert.match(html, /data-fb-cc="es"/);
  }

  for (const vtt of [
    "criativo-1-en.vtt",
    "criativo-1-es.vtt",
    "feedbacks-reais-en.vtt",
    "feedbacks-reais-es.vtt"
  ]) {
    const vttPath = path.join(ROOT, "public", "videos", "premium", vtt);
    assert.equal(fs.existsSync(vttPath), true, `Missing subtitle track ${vtt}`);
    const content = fs.readFileSync(vttPath, "utf-8");
    assert.ok(content.startsWith("WEBVTT"), `${vtt} must start with WEBVTT`);
    assert.doesNotMatch(content, /R\$|\bBRL\b|\bPIX\b/i, `${vtt} leaked BRL/PIX`);
  }
});
