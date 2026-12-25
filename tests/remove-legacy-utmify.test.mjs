import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("remove-legacy-utmify: zero UTMify, 6a1f37d4b460776ed0169286 ou 1147738740851849 em HTMLs, gerador e netlify.toml", () => {
  const targets = [
    "public/index.html",
    "index.html",
    "public/pt-pt/index.html",
    "public/es/index.html",
    "public/en/index.html",
    "public/video.html",
    "public/video2.html",
    "public/obrigado/index.html",
    "tools/build_official_index.js",
    "netlify.toml"
  ];
  for (const rel of targets) {
    const src = read(rel);
    assert.doesNotMatch(src, /cdn\.utmify\.com\.br|tracking\.utmify\.com\.br|window\.pixelId\s*=\s*["']6a1f37d4b460776ed0169286["']|data-utmify-/i, `UTMify residual em ${rel}`);
    assert.doesNotMatch(src, /6a1f37d4b460776ed0169286/, `ID antigo da UTMify residual em ${rel}`);
    assert.doesNotMatch(src, /1147738740851849/, `Pixel legado 1147738740851849 residual em ${rel}`);
  }
  assert.equal(read("public/index.html"), read("index.html"), "public/index.html e index.html devem permanecer idênticos byte a byte");
});

test("remove-legacy-utmify: preserva pixel principal 3042810826051489 (init único), GA4, Google Ads e captura própria de UTMs", () => {
  for (const rel of ["public/index.html", "index.html", "public/pt-pt/index.html", "public/es/index.html", "public/en/index.html", "public/obrigado/index.html"]) {
    const src = read(rel);
    const inits = src.match(/fbq\(\s*['"]init['"]\s*,\s*['"]3042810826051489['"]\s*\)/g) || [];
    assert.equal(inits.length, 1, `${rel} deve inicializar 3042810826051489 exatamente 1 vez`);
    assert.match(src, /G-FNRVG1V5MC/, `${rel} deve preservar GA4`);
    assert.match(src, /AW-18480330357/, `${rel} deve preservar Google Ads`);
  }

  // Atribuição/UTMs próprias intactas
  const store = read("public/js/store.js");
  assert.match(store, /TRACKED_AD_PARAM_KEYS/);
  assert.match(store, /utm_source/);
  assert.match(store, /gclid/);

  const seoTrack = read("public/js/seo-checkout-tracking.js");
  assert.match(seoTrack, /utm_source/);
  assert.match(seoTrack, /gclid/);

  const storeIntl = read("public/js/store-intl.js");
  assert.match(storeIntl, /function collectTracking\(/);
  assert.match(storeIntl, /utm_source/);
  assert.match(storeIntl, /gclid/);
});
