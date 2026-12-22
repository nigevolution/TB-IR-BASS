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
import { enrollEmailInMemberArea, clearDefaultAccessPlanCache } from "../netlify/functions/lib/cakto-client.mjs";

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
      enroll: async (tok, areaId, email) => {
        enrolledCalls.push({ tok, areaId, email });
        return { status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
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

test("cakto-webhook-usd: classifies convites vs active, retries once within deadline, handles array data, partial errors, and idempotent resume", async () => {
  const secret = "test-usd-secret-2";
  const nowSec = 1797980000;
  const signedReq = (payloadObj) => {
    const rawBody = JSON.stringify(payloadObj);
    const sig = `v1=${crypto.createHmac("sha256", secret).update(`${nowSec}.${rawBody}`).digest("hex")}`;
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
  const bundleOffer = "Custom Bundle TB-BASS IR USD (2 IRs - 10% OFF): Fender Ultra 2 + Sadowsky Metroline Jazz";
  const areaFender = "a39c22c7-3a1d-48cb-a0b9-bea7ee0aec05";
  const areaSadowsky = "5ce9889d-2ef4-4256-b7fd-a0a371cef073";

  // 1) Real enrollEmailInMemberArea returning convites=1 persistently -> invited_pending (never enrolled_v3)
  clearDefaultAccessPlanCache();
  let importPosts = 0;
  const inviteOnlyFetch = async (url) => {
    if (String(url).endsWith("/access-plans/")) {
      return new Response(JSON.stringify({
        results: [{ id: "plan-usd", name: "Vitalício", is_default: true, status: "active" }]
      }), { status: 200 });
    }
    if (String(url).endsWith("/enrollments/import/")) {
      importPosts += 1;
      return new Response(JSON.stringify({
        id: `imp-${importPosts}`,
        status: "completed",
        summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 }
      }), { status: 200 });
    }
    return new Response("unexpected", { status: 404 });
  };

  let markedInvite = null;
  let releasedInvite = null;
  const invRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-inv-1", status: "paid", customer: { email: "new@example.com" }, offer: { id: "off-i", name: bundleOffer } }
    }),
    {
      secret,
      nowSeconds: nowSec,
      provisionRetryDelayMs: 5,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimOrder: async () => true,
      getAccessToken: async () => "tok-usd",
      enroll: (tok, areaId, email) => enrollEmailInMemberArea(tok, areaId, email, inviteOnlyFetch),
      markOrder: async (_sql, key, data) => { markedInvite = { key, data }; },
      releaseOrder: async (_sql, key) => { releasedInvite = key; }
    }
  );
  assert.equal(invRes.status, 200);
  const invJson = await invRes.json();
  assert.equal(importPosts, 4, "2 areas x (initial + 1 global retry)");
  assert.equal(invJson.status, "invited_pending");
  assert.equal(invJson.enrolledCount, 0);
  assert.equal(invJson.invitedCount, 2);
  assert.equal(invJson.errorCount, 0);
  assert.equal(invJson.enrolled.length, 0);
  assert.equal(markedInvite.data.enrollmentStatus.status, "invited_pending");
  assert.equal(releasedInvite, null, "must keep claim so later resume knows invites were sent");

  // 2) Parallel pass + 1 global retry promotes convite -> enrolled_v3, skipping already-active areas
  const retryCounts = new Map();
  let inFlight = 0;
  let maxInFlight = 0;
  let markedPromoted = null;
  const promRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-prom-1", status: "paid", customer: { email: "prom@example.com" }, offer: { id: "off-p", name: bundleOffer } }
    }),
    {
      secret,
      nowSeconds: nowSec,
      provisionRetryDelayMs: 5,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimOrder: async () => true,
      getAccessToken: async () => "tok-usd",
      enroll: async (_tok, areaId) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const c = (retryCounts.get(areaId) || 0) + 1;
        retryCounts.set(areaId, c);
        await new Promise((r) => setTimeout(r, 10));
        inFlight -= 1;
        if (areaId === areaFender) {
          return { alreadyExists: true, status: "active" };
        }
        return c === 1
          ? { status: "completed", summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 } }
          : { status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      markOrder: async (_sql, key, data) => { markedPromoted = { key, data }; }
    }
  );
  assert.equal(promRes.status, 200);
  const promJson = await promRes.json();
  assert.ok(maxInFlight >= 2, `expected parallel enrollment, maxInFlight=${maxInFlight}`);
  assert.equal(retryCounts.get(areaFender), 1);
  assert.equal(retryCounts.get(areaSadowsky), 2);
  assert.equal(promJson.status, "enrolled_v3");
  assert.equal(promJson.enrolledCount, 2);
  assert.equal(promJson.invitedCount, 0);
  assert.equal(markedPromoted.data.enrollmentStatus.status, "enrolled_v3");

  // 3) payload.data array with 2 orders processes BOTH; empty array returns skipped: empty_data
  const claimedBatch = [];
  const arrRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: [
        { id: "arr-1", status: "paid", customer: { email: "a@example.com" }, offer: { id: "off-a", name: bundleOffer } },
        { id: "arr-2", status: "paid", customer: { email: "b@example.com" }, offer: { id: "off-b", name: bundleOffer } }
      ]
    }),
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimOrder: async (_sql, rec) => { claimedBatch.push(rec.orderId); return true; },
      getAccessToken: async () => "tok-usd",
      enroll: async () => ({ status: "completed", summary: { total: 1, criados: 0, ja_existe: 1, erros: 0 } }),
      markOrder: async () => {}
    }
  );
  assert.equal(arrRes.status, 200);
  assert.deepEqual(claimedBatch, ["usd:arr-1", "usd:arr-2"]);
  const arrJson = await arrRes.json();
  assert.equal(arrJson.batch, true);
  assert.equal(arrJson.orders.length, 2);
  assert.equal(arrJson.enrolledCount, 4);

  const emptyArrRes = await processUsdWebhookRequest(
    signedReq({ event: "purchase_approved", data: [] }),
    { secret, nowSeconds: nowSec }
  );
  assert.equal(emptyArrRes.status, 200);
  assert.equal((await emptyArrRes.json()).skipped, "empty_data");

  // 4) Partial error keeps claim, persists partial_error, and returns 500
  let partialReleased = null;
  let partialMarked = null;
  const partialRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-part-1", status: "paid", customer: { email: "part@example.com" }, offer: { id: "off-part", name: bundleOffer } }
    }),
    {
      secret,
      nowSeconds: nowSec,
      getSql: () => ({}),
      ensureSchema: async () => {},
      findByOffer: async () => [],
      claimOrder: async () => true,
      getAccessToken: async () => "tok-usd",
      enroll: async (_tok, areaId) => {
        if (areaId === areaSadowsky) throw new Error("Cakto API 503");
        return { status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      markOrder: async (_sql, key, data) => { partialMarked = { key, data }; },
      releaseOrder: async (_sql, key) => { partialReleased = key; }
    }
  );
  assert.equal(partialRes.status, 500);
  assert.equal(partialReleased, null, "must NOT delete claim when area 1 already enrolled");
  assert.equal(partialMarked.data.enrollmentStatus.status, "partial_error");
  assert.equal(partialMarked.data.enrollmentStatus.enrolled.length, 1);
  assert.equal(partialMarked.data.enrollmentStatus.errors.length, 1);

  // 5) Resume via faithful Postgres UPDATE ... FROM (prev_status) ... RETURNING mock
  const dbRows = new Map([
    ["usd:ord-part-1", { order_id: "usd:ord-part-1", enrollment_status: partialMarked.data.enrollmentStatus, processed_at: Date.now() - 120_000 }],
    ["usd:ord-done-1", { order_id: "usd:ord-done-1", enrollment_status: { status: "enrolled_v3", enrolled: [] }, processed_at: Date.now() }],
    ["usd:ord-busy-1", { order_id: "usd:ord-busy-1", enrollment_status: { status: "processing" }, processed_at: Date.now() }],
    ["usd:ord-null-stale", { order_id: "usd:ord-null-stale", enrollment_status: null, processed_at: Date.now() - 120_000 }],
    ["usd:ord-null-fresh", { order_id: "usd:ord-null-fresh", enrollment_status: null, processed_at: Date.now() }],
    ["usd:ord-inv-resume", { order_id: "usd:ord-inv-resume", enrollment_status: markedInvite.data.enrollmentStatus, processed_at: Date.now() - 120_000 }],
    ["usd:ord-tok-fail", { order_id: "usd:ord-tok-fail", enrollment_status: markedInvite.data.enrollmentStatus, processed_at: Date.now() - 120_000 }],
    ["usd:ord-stale-proc", { order_id: "usd:ord-stale-proc", enrollment_status: { status: "processing", enrolled: [{ irId: "fender-ultra-2", memberAreaId: areaFender, status: "enrolled_active" }] }, processed_at: Date.now() - 120_000 }],
    ["usd:ord-failed-resume", { order_id: "usd:ord-failed-resume", enrollment_status: { status: "failed", enrolled: [], invited: [], errors: [{ irId: "fender-ultra-2", memberAreaId: areaFender, status: "error" }] }, processed_at: Date.now() - 120_000 }]
  ]);
  const makeResumeSql = () => async (strings, ...values) => {
    const query = strings.join("?");
    const key = values[0];
    const row = dbRows.get(key);
    if (!row) return [];
    if (/UPDATE\s+cakto_webhook_orders/i.test(query)) {
      const st = row.enrollment_status?.status;
      const isNull = row.enrollment_status == null;
      const stale = (isNull || st === "processing") && (Date.now() - row.processed_at > 60_000);
      if (st === "invited_pending" || st === "partial_error" || st === "failed" || stale) {
        const prevStatus = structuredClone(row.enrollment_status);
        row.enrollment_status = { ...(prevStatus || {}), status: "processing" };
        row.processed_at = Date.now();
        // Faithful to RETURNING t.order_id, prev.prev_status
        assert.match(query, /prev\.prev_status/);
        assert.match(query, /FOR UPDATE/);
        return [{ order_id: key, prev_status: prevStatus }];
      }
      return [];
    }
    if (/SELECT\s+order_id/i.test(query)) {
      return [row];
    }
    return [];
  };

  const resumedAreas = [];
  let resumedMarked = null;
  const resumeRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-part-1", status: "paid", customer: { email: "part@example.com" }, offer: { id: "off-part", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: makeResumeSql, ensureSchema: async () => {},
      findByOffer: async () => [], claimOrder: async () => false, getAccessToken: async () => "tok-usd",
      enroll: async (_tok, areaId) => {
        resumedAreas.push(areaId);
        return { status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      markOrder: async (_sql, key, data) => {
        resumedMarked = { key, data };
        dbRows.set(key, { order_id: key, enrollment_status: data.enrollmentStatus, processed_at: Date.now() });
      }
    }
  );
  assert.equal(resumeRes.status, 200);
  assert.deepEqual(resumedAreas, [areaSadowsky], "resume must skip already-active Fender area");
  assert.equal(resumedMarked.data.enrollmentStatus.status, "enrolled_v3");
  assert.equal(resumedMarked.data.enrollmentStatus.count, 2);

  // Resume when getToken fails MUST restore prev_status=invited_pending (never leave status="processing")
  let tokFailMarked = null;
  const tokFailRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-tok-fail", status: "paid", customer: { email: "tf@example.com" }, offer: { id: "off-tf", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: makeResumeSql, ensureSchema: async () => {},
      findByOffer: async () => [], claimOrder: async () => false,
      getAccessToken: async () => { throw new Error("oauth down"); },
      markOrder: async (_sql, _k, data) => { tokFailMarked = data.enrollmentStatus; }
    }
  );
  assert.equal(tokFailRes.status, 500);
  assert.equal(tokFailMarked.status, "invited_pending", "must restore pre-UPDATE invited_pending on token failure");

  // Resume getToken failure on stale NULL -> writes resumable status:"failed" (never {})
  let nullTokFailMarked = null;
  const nullTokFailRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-null-stale", status: "paid", customer: { email: "nt@example.com" }, offer: { id: "off-nt", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec,
      getSql: () => async (strings) => {
        const q = strings.join("?");
        return /UPDATE\s+cakto_webhook_orders/i.test(q) ? [{ order_id: "usd:ord-null-stale", prev_status: null }] : [];
      },
      ensureSchema: async () => {}, findByOffer: async () => [], claimOrder: async () => false,
      getAccessToken: async () => { throw new Error("oauth down"); },
      markOrder: async (_sql, _k, data) => { nullTokFailMarked = data.enrollmentStatus; }
    }
  );
  assert.equal(nullTokFailRes.status, 500);
  assert.equal(nullTokFailMarked.status, "failed", "stale NULL token failure must write resumable failed status, never {}");

  // Resume getToken failure on stale processing with enrolled=[areaFender] -> writes partial_error preserving enrolled
  let procTokFailMarked = null;
  const procTokFailRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-stale-proc", status: "paid", customer: { email: "pt@example.com" }, offer: { id: "off-pt", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec,
      getSql: () => async (strings) => {
        const q = strings.join("?");
        return /UPDATE\s+cakto_webhook_orders/i.test(q)
          ? [{ order_id: "usd:ord-stale-proc", prev_status: { status: "processing", enrolled: [{ irId: "fender-ultra-2", memberAreaId: areaFender, status: "enrolled_active" }] } }]
          : [];
      },
      ensureSchema: async () => {}, findByOffer: async () => [], claimOrder: async () => false,
      getAccessToken: async () => { throw new Error("oauth down"); },
      markOrder: async (_sql, _k, data) => { procTokFailMarked = data.enrollmentStatus; }
    }
  );
  assert.equal(procTokFailRes.status, 500);
  assert.equal(procTokFailMarked.status, "partial_error", "stale processing token failure must write resumable partial_error, never null/[]");
  assert.equal(procTokFailMarked.enrolled.length, 1);
  assert.equal(procTokFailMarked.enrolled[0].memberAreaId, areaFender);

  // Resume when all retries throw on invited_pending preserves invited_pending (never overwrites with failed)
  let invThrowMarked = null;
  const invThrowRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-inv-resume", status: "paid", customer: { email: "ir@example.com" }, offer: { id: "off-ir", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: makeResumeSql, ensureSchema: async () => {},
      findByOffer: async () => [], claimOrder: async () => false, getAccessToken: async () => "tok-usd",
      enroll: async () => { throw new Error("cakto 503"); },
      markOrder: async (_sql, _k, data) => { invThrowMarked = data.enrollmentStatus; }
    }
  );
  assert.equal(invThrowRes.status, 200);
  assert.equal(invThrowMarked.status, "invited_pending");
  assert.equal(invThrowMarked.invited.length, 2);
  assert.ok(invThrowMarked.invited[0].retryError);

  // Stale NULL & stale processing are resumable; recent NULL & processing return inProgress; enrolled_v3 returns duplicate
  const nullStaleRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-null-stale", status: "paid", customer: { email: "ns@example.com" }, offer: { id: "off-ns", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: makeResumeSql, ensureSchema: async () => {},
      findByOffer: async () => [], claimOrder: async () => false, getAccessToken: async () => "tok-usd",
      enroll: async () => ({ status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      markOrder: async () => {}
    }
  );
  assert.equal(nullStaleRes.status, 200);
  assert.equal((await nullStaleRes.json()).status, "enrolled_v3");

  const staleProcAreas = [];
  const staleProcRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-stale-proc", status: "paid", customer: { email: "sp@example.com" }, offer: { id: "off-sp", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: makeResumeSql, ensureSchema: async () => {},
      findByOffer: async () => [], claimOrder: async () => false, getAccessToken: async () => "tok-usd",
      enroll: async (_t, areaId) => {
        staleProcAreas.push(areaId);
        return { status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      markOrder: async () => {}
    }
  );
  assert.equal(staleProcRes.status, 200);
  assert.deepEqual(staleProcAreas, [areaSadowsky]);

  const failedResumeRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-failed-resume", status: "paid", customer: { email: "fr@example.com" }, offer: { id: "off-fr", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: makeResumeSql, ensureSchema: async () => {},
      findByOffer: async () => [], claimOrder: async () => false, getAccessToken: async () => "tok-usd",
      enroll: async () => ({ status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      markOrder: async () => {}
    }
  );
  assert.equal(failedResumeRes.status, 200);
  assert.equal((await failedResumeRes.json()).status, "enrolled_v3");

  let extraCalls = 0;
  for (const [id, expectedKey] of [["ord-done-1", "duplicate"], ["ord-busy-1", "inProgress"], ["ord-null-fresh", "inProgress"]]) {
    const r = await processUsdWebhookRequest(
      signedReq({
        event: "purchase_approved",
        data: { id, status: "paid", customer: { email: "x@example.com" }, offer: { id: "off-x", name: bundleOffer } }
      }),
      {
        secret, nowSeconds: nowSec, getSql: makeResumeSql, ensureSchema: async () => {},
        findByOffer: async () => [], claimOrder: async () => false,
        enroll: async () => { extraCalls += 1; }
      }
    );
    assert.equal((await r.json())[expectedKey], true, `expected ${expectedKey} for ${id}`);
  }
  assert.equal(extraCalls, 0);

  // 6) undefined / unrecognized / erros>0 / failed-with-criados treated as error; missing-status entry ignored in resume
  for (const badReturn of [
    undefined,
    {},
    { status: "completed", summary: { total: 1, criados: 0, convites: 0, ja_existe: 0, erros: 0 } },
    { status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 1 } },
    { status: "failed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } }
  ]) {
    let relKey = null;
    const r = await processUsdWebhookRequest(
      signedReq({
        event: "purchase_approved",
        data: { id: "ord-bad-ret", status: "paid", customer: { email: "u@example.com" }, offer: { id: "off-u", name: bundleOffer } }
      }),
      {
        secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {},
        findByOffer: async () => [], claimOrder: async () => true, getAccessToken: async () => "tok-usd",
        enroll: async () => badReturn,
        releaseOrder: async (_sql, key) => { relKey = key; }
      }
    );
    assert.equal(r.status, 500);
    assert.equal(relKey, "usd:ord-bad-ret");
  }

  // ja_existe=1 + convites=1 counts as enrolled_active without retry
  let jaExCalls = 0;
  const jaExRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-jaex", status: "paid", customer: { email: "j@example.com" }, offer: { id: "off-j", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, provisionRetryDelayMs: 5, getSql: () => ({}), ensureSchema: async () => {},
      findByOffer: async () => [], claimOrder: async () => true, getAccessToken: async () => "tok-usd",
      enroll: async () => {
        jaExCalls += 1;
        return { status: "completed", summary: { total: 1, criados: 0, convites: 1, ja_existe: 1, erros: 0 } };
      },
      markOrder: async () => {}
    }
  );
  assert.equal(jaExRes.status, 200);
  assert.equal(jaExCalls, 2);

  // 7) areas.length === 0 skips without claiming enrolled_v3; findByOffer failure falls back to offerName
  let bogusClaimed = false;
  const bogusRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-bogus", status: "paid", customer: { email: "b@example.com" }, offer: { id: "off-b", name: "Unrelated Product" } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {},
      findByOffer: async () => ["not-in-usd-catalog"],
      claimOrder: async () => { bogusClaimed = true; return true; }
    }
  );
  assert.equal(bogusRes.status, 200);
  assert.equal((await bogusRes.json()).skipped, "no_matching_usd_member_areas");
  assert.equal(bogusClaimed, false);

  const fallbackRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-fb", status: "paid", customer: { email: "fb@example.com" }, offer: { id: "off-fb", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {},
      findByOffer: async () => { throw new Error("read timeout"); },
      claimOrder: async () => true, getAccessToken: async () => "tok-usd",
      enroll: async () => ({ status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } }),
      markOrder: async () => {}
    }
  );
  assert.equal(fallbackRes.status, 200);
  assert.equal((await fallbackRes.json()).enrolledCount, 2);

  // 8) Batch deduplicates same orderId and isolates partial failure (1 OK + 1 error -> 500)
  const batchSeen = [];
  const dupBatchRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: [
        { id: "dup-b1", status: "paid", customer: { email: "a@example.com" }, offer: { id: "off-1", name: bundleOffer } },
        { id: "dup-b1", status: "paid", customer: { email: "a@example.com" }, offer: { id: "off-1", name: bundleOffer } },
        { id: "fail-b2", status: "paid", customer: { email: "b@example.com" }, offer: { id: "off-2", name: bundleOffer } }
      ]
    }),
    {
      secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {},
      findByOffer: async () => [],
      claimOrder: async (_s, rec) => { batchSeen.push(rec.orderId); return true; },
      getAccessToken: async () => "tok-usd",
      enroll: async (_t, _a, email) => {
        if (email === "b@example.com") throw new Error("secret internal detail");
        return { status: "completed", summary: { total: 1, criados: 1, convites: 0, ja_existe: 0, erros: 0 } };
      },
      markOrder: async () => {},
      releaseOrder: async () => {}
    }
  );
  assert.equal(dupBatchRes.status, 500);
  assert.deepEqual(batchSeen, ["usd:dup-b1", "usd:fail-b2"]);
  const dupBatchJson = await dupBatchRes.json();
  assert.equal(dupBatchJson.orders[1].duplicateInBatch, true);
  assert.equal(dupBatchJson.orders[2].status, "failed");
  assert.equal(JSON.stringify(dupBatchJson).includes("secret internal detail"), false);

  // 9) Deadline guard skips retry when remainingMs <= 1500ms (tested at 1200ms)
  let dlCalls = 0;
  const dlStart = Date.now();
  const dlRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-dl-1", status: "paid", customer: { email: "dl@example.com" }, offer: { id: "off-dl", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, requestDeadlineMs: 1200, provisionRetryDelayMs: 5000,
      getSql: () => ({}), ensureSchema: async () => {}, findByOffer: async () => [],
      claimOrder: async () => true, getAccessToken: async () => "tok-usd",
      enroll: async () => {
        dlCalls += 1;
        return { status: "completed", summary: { total: 1, criados: 0, convites: 1, ja_existe: 0, erros: 0 } };
      },
      markOrder: async () => {}
    }
  );
  assert.equal(dlRes.status, 200);
  assert.equal(dlCalls, 2, "must skip retry when remainingMs <= MIN_RETRY_CALL_BUDGET_MS");
  assert.ok(Date.now() - dlStart < 500, "must not sleep past requestDeadlineMs");

  // 10) Non-paid skipped; getSql/ensureSchema/claimOrder errors return controlled JSON 500
  const unpaidRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-unpaid-1", status: "waiting_payment", customer: { email: "w@example.com" }, offer: { id: "off-w", name: bundleOffer } }
    }),
    { secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {} }
  );
  assert.equal(unpaidRes.status, 200);
  assert.equal((await unpaidRes.json()).skipped, "order_not_paid");

  const dbInitErrRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-dberr-1", status: "paid", customer: { email: "d@example.com" }, offer: { id: "off-d", name: bundleOffer } }
    }),
    { secret, nowSeconds: nowSec, getSql: () => { throw new Error("db unreachable"); } }
  );
  assert.equal(dbInitErrRes.status, 500);
  assert.equal((await dbInitErrRes.json()).error, "Database unavailable");

  const claimErrRes = await processUsdWebhookRequest(
    signedReq({
      event: "purchase_approved",
      data: { id: "ord-claimerr-1", status: "paid", customer: { email: "c@example.com" }, offer: { id: "off-c", name: bundleOffer } }
    }),
    {
      secret, nowSeconds: nowSec, getSql: () => ({}), ensureSchema: async () => {},
      findByOffer: async () => [],
      claimOrder: async () => { throw new Error("pg transient failure"); }
    }
  );
  assert.equal(claimErrRes.status, 500);
  assert.equal((await claimErrRes.json()).error, "Order claim failed");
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
