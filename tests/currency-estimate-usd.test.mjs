import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import geoContextHandler, { resolveGeoCountry } from "../netlify/edge-functions/geo-context.ts";
import { resolveIntlRedirect } from "../netlify/edge-functions/geo-redirect.ts";
import fx from "../public/js/currency-estimate-usd.js";

const ROOT = path.resolve(import.meta.dirname, "..");

test("geo-context: resolveGeoCountry normalizes valid ISO codes and rejects invalid inputs", () => {
  assert.equal(resolveGeoCountry("pt"), "PT");
  assert.equal(resolveGeoCountry(" es "), "ES");
  assert.equal(resolveGeoCountry("GB"), "GB");
  assert.equal(resolveGeoCountry(null), null);
  assert.equal(resolveGeoCountry(undefined), null);
  assert.equal(resolveGeoCountry(""), null);
  assert.equal(resolveGeoCountry("USA"), null);
  assert.equal(resolveGeoCountry("12"), null);
});

test("geo-context: handler returns JSON with private no-store cache headers", async () => {
  const resPt = await geoContextHandler(new Request("https://tbbassir.com.br/api/geo"), {
    geo: { country: { code: "pt" } }
  });
  assert.equal(resPt.status, 200);
  assert.match(resPt.headers.get("content-type") || "", /application\/json/);
  assert.equal(resPt.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.deepEqual(await resPt.json(), { country: "PT" });

  const resEmpty = await geoContextHandler(new Request("https://tbbassir.com.br/api/geo"), {});
  assert.equal(resEmpty.status, 200);
  assert.deepEqual(await resEmpty.json(), { country: null });
});

test("netlify.toml registers geo-context edge function on /api/geo", () => {
  const toml = fs.readFileSync(path.join(ROOT, "netlify.toml"), "utf8");
  assert.match(toml, /\[\[edge_functions\]\][\s\S]*?function\s*=\s*"geo-context"[\s\S]*?path\s*=\s*"\/api\/geo"/);
});

test("currency-estimate-usd: maps Eurozone, UK, LatAm, CA, AU, CH cleanly", () => {
  assert.equal(fx.RATES_AS_OF, "2026-12-25");

  for (const cc of ["PT", "ES", "DE", "FR", "IT", "NL", "IE", "AT", "BE", "FI", "pt"]) {
    const info = fx.getCurrencyForCountry(cc);
    assert.ok(info, `Expected EUR for ${cc}`);
    assert.equal(info.currency, "EUR");
    assert.equal(info.rate, 1.05);
    assert.equal(info.asOf, "2026-12-25");
  }

  assert.equal(fx.getCurrencyForCountry("GB")?.currency, "GBP");
  assert.equal(fx.getCurrencyForCountry("MX")?.currency, "MXN");
  assert.equal(fx.getCurrencyForCountry("CL")?.currency, "CLP");
  assert.equal(fx.getCurrencyForCountry("CO")?.currency, "COP");
  assert.equal(fx.getCurrencyForCountry("PE")?.currency, "PEN");
  assert.equal(fx.getCurrencyForCountry("CA")?.currency, "CAD");
  assert.equal(fx.getCurrencyForCountry("AU")?.currency, "AUD");
  assert.equal(fx.getCurrencyForCountry("CH")?.currency, "CHF");
  assert.equal(fx.getCurrencyForCountry("LI")?.currency, "CHF");
});

test("currency-estimate-usd: never maps Lusophone non-Euro countries, US, BR, or unknown to EUR/BRL", () => {
  for (const cc of ["AO", "MZ", "CV", "GW", "ST", "TL", "US", "BR", "XX", "", null, undefined]) {
    assert.equal(fx.getCurrencyForCountry(cc), null, `Expected null for ${String(cc)}`);
  }
});

test("currency-estimate-usd: resolvePreviewCountry works strictly on localhost and 127.0.0.1", () => {
  assert.equal(fx.resolvePreviewCountry("?tb_preview_country=pt", "localhost"), "PT");
  assert.equal(fx.resolvePreviewCountry("?tb_preview_country=gb", "127.0.0.1"), "GB");
  assert.equal(fx.resolvePreviewCountry("?tb_preview_country=pt", "tbbassir.com.br"), null);
  assert.equal(fx.resolvePreviewCountry("?tb_preview_country=pt", "localhost.evil.com"), null);
  assert.equal(fx.resolvePreviewCountry("?tb_preview_country=INVALID", "localhost"), null);
  assert.equal(fx.resolvePreviewCountry("", "localhost"), null);
});

test("currency-estimate-usd: formatEstimate & formatEstimateLabel produce localized approximate strings", () => {
  const eur = fx.getCurrencyForCountry("PT");
  const ptOut = fx.formatEstimate(15.9, eur, "pt-pt");
  assert.match(ptOut, /^≈ /);
  assert.match(ptOut, /€/);
  assert.match(ptOut, /16[.,]70/);

  const ptLabel = fx.formatEstimateLabel(15.9, eur, "pt-pt");
  assert.match(ptLabel, /≈ /);
  assert.match(ptLabel, /estimativa/);

  const esLabel = fx.formatEstimateLabel(15.9, fx.getCurrencyForCountry("MX"), "es");
  assert.match(esLabel, /≈ /);
  assert.match(esLabel, /aprox\./);

  const enLabel = fx.formatEstimateLabel(15.9, fx.getCurrencyForCountry("GB"), "en");
  assert.match(enLabel, /≈ /);
  assert.match(enLabel, /est\./);

  assert.equal(fx.formatEstimate(15.9, null, "pt-pt"), "");
  assert.match(fx.formatEstimate(0, eur, "pt-pt"), /^≈ .*0[.,]00/);
  assert.equal(fx.formatEstimate(Number.NaN, eur, "pt-pt"), "");
});

test("currency-estimate-usd: getBannerNote and getCountryNote stay country-specific without Eurozone extrapolation or Cakto mention", () => {
  const ptNote = fx.getBannerNote(fx.getCurrencyForCountry("PT"), "pt-pt");
  assert.match(ptNote, /USD/);
  assert.match(ptNote, /EUR/);
  assert.match(ptNote, /PayPal/);
  assert.match(ptNote, /2026-12-25/);
  assert.doesNotMatch(ptNote, /2026-12-28|margem de c[aâ]mbio|expira em/i);
  assert.match(ptNote, /1,04\s*€/);
  assert.match(ptNote, /18,80\s*€/);
  assert.match(ptNote, /6% de IVA/);
  assert.doesNotMatch(ptNote, /Cakto/i);

  const esCountryNote = fx.getBannerNote(fx.getCurrencyForCountry("ES"), "es");
  assert.doesNotMatch(esCountryNote, /2026-12-28|margen de cambio|expira el/i);
  assert.match(esCountryNote, /1,04\s*€/);
  assert.match(esCountryNote, /18,45\s*€/);
  assert.match(esCountryNote, /4% de IVA/);
  assert.doesNotMatch(esCountryNote, /Cakto/i);

  const frNote = fx.getBannerNote(fx.getCurrencyForCountry("FR"), "en");
  assert.match(frNote, /5\.5%/);
  assert.match(frNote, /VAT/);
  assert.doesNotMatch(frNote, /2026-12-28|6% FX spread|expires/i);
  assert.doesNotMatch(frNote, /18[.,]80|18[.,]45|1[.,]04/);
  assert.doesNotMatch(frNote, /Cakto/i);

  // Other Eurozone countries MUST NOT inherit PT/ES totals or fee figures
  const ieNote = fx.getBannerNote(fx.getCurrencyForCountry("IE"), "en");
  assert.match(ieNote, /0% to 24%/);
  assert.doesNotMatch(ieNote, /2026-12-28|6% FX spread|expires/i);
  assert.doesNotMatch(ieNote, /18[.,]80|18[.,]45|1[.,]04/);

  const deNote = fx.getBannerNote(fx.getCurrencyForCountry("DE"), "en");
  assert.doesNotMatch(deNote, /2026-12-28|6% FX spread|expires/i);
  assert.doesNotMatch(deNote, /18[.,]80|18[.,]45|1[.,]04/);

  for (const [cc, loc] of [["IE", "pt-pt"], ["IE", "es"], ["DE", "pt-pt"], ["NL", "es"]]) {
    const eurNote = fx.getBannerNote(fx.getCurrencyForCountry(cc), loc);
    assert.doesNotMatch(eurNote, /2026-12-28|margem de c[aâ]mbio|margen de cambio|expira em|expira el|6%/i);
  }

  const usNote = fx.getCountryNote("US", "en");
  assert.equal(fx.getCurrencyForCountry("US"), null);
  assert.match(usNote, /\$0\.99 USD/);
  assert.match(usNote, /PayPal/);
  assert.doesNotMatch(usNote, /Cakto/i);

  const usPtNote = fx.getCountryNote("US", "pt-pt");
  assert.match(usPtNote, /Preços oficiais/);
  assert.match(usPtNote, /0,99 USD|\$0\.99 USD/);
  assert.doesNotMatch(usPtNote, /Official prices|Cakto/i);

  const usEsNote = fx.getCountryNote("US", "es");
  assert.match(usEsNote, /Precios oficiales/);
  assert.match(usEsNote, /0,99 USD|\$0\.99 USD/);
  assert.doesNotMatch(usEsNote, /Official prices|Cakto/i);

  const esNote = fx.getBannerNote(fx.getCurrencyForCountry("MX"), "es");
  assert.match(esNote, /MXN/);
  assert.match(esNote, /PayPal/);
  assert.match(esNote, /2026-12-25/);

  const enNote = fx.getBannerNote(fx.getCurrencyForCountry("GB"), "en");
  assert.match(enNote, /GBP/);
  assert.match(enNote, /PayPal/);
  assert.match(enNote, /2026-12-25/);

  // Defense-in-depth: untrusted currency or HTML in asOf cannot inject markup
  assert.equal(fx.getBannerNote({ currency: "<img src=x>", asOf: "2026" }, "en"), "");
  const escapedDate = fx.getBannerNote({ currency: "EUR", asOf: "<script>alert(1)</script>" }, "en");
  assert.doesNotMatch(escapedDate, /<script>/);
  assert.match(escapedDate, /&lt;script&gt;/);
});

test("geo-redirect: explicitly bypasses /api/geo for non-BR visitors", () => {
  for (const cc of ["PT", "ES", "US", "AO", "BR"]) {
    assert.equal(resolveIntlRedirect("https://tbbassir.com.br/api/geo", cc, "tb_lang=en"), null);
  }
});

test("currency-estimate-usd: fetchCountryCode uses preview on localhost and falls back to null on errors", async () => {
  let called = false;
  const preview = await fx.fetchCountryCode({
    search: "?tb_preview_country=pt",
    hostname: "localhost",
    fetchImpl: async () => {
      called = true;
      return { ok: true, json: async () => ({ country: "US" }) };
    }
  });
  assert.equal(preview, "PT");
  assert.equal(called, false);

  const prodIgnored = await fx.fetchCountryCode({
    search: "?tb_preview_country=pt",
    hostname: "tbbassir.com.br",
    fetchImpl: async () => ({ ok: true, json: async () => ({ country: "us" }) })
  });
  assert.equal(prodIgnored, "US");

  const failed = await fx.fetchCountryCode({
    search: "",
    hostname: "tbbassir.com.br",
    fetchImpl: async () => { throw new Error("network down"); }
  });
  assert.equal(failed, null);

  const nonOk = await fx.fetchCountryCode({
    search: "",
    hostname: "tbbassir.com.br",
    fetchImpl: async () => ({ ok: false, json: async () => ({ country: "PT" }) })
  });
  assert.equal(nonOk, null);

  const badJson = await fx.fetchCountryCode({
    search: "",
    hostname: "tbbassir.com.br",
    fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError("bad json"); } })
  });
  assert.equal(badJson, null);

  const timedOut = await fx.fetchCountryCode({
    search: "",
    hostname: "tbbassir.com.br",
    timeoutMs: 15,
    fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })
  });
  assert.equal(timedOut, null);
});
