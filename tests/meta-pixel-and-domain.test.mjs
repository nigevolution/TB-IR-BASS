import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const NEW_PIXEL_ID = '3042810826051489';
const LEGACY_PIXEL_ID = '1147738740851849';
const DOMAIN_TOKEN = 'jhzgzbnq5xgn7hw33xx7caun9rdusq';

test('home e obrigado incluem verificação de domínio, inicializam o novo Pixel Meta e removem o antigo', () => {
  for (const rel of ['public/index.html', 'index.html', 'tools/build_official_index.js']) {
    const src = read(rel);
    assert.match(src, new RegExp(`<meta\\s+name="facebook-domain-verification"\\s+content="${DOMAIN_TOKEN}"\\s*/?>`));
    assert.match(src, new RegExp(`fbq\\(['"]init['"],\\s*['"]${NEW_PIXEL_ID}['"]\\)`));
    assert.match(src, new RegExp(`facebook\\.com/tr\\?id=${NEW_PIXEL_ID}&ev=PageView`));
    assert.doesNotMatch(src, new RegExp(LEGACY_PIXEL_ID));
  }

  const obrigado = read('public/obrigado/index.html');
  assert.match(obrigado, new RegExp(`fbq\\(['"]init['"],\\s*['"]${NEW_PIXEL_ID}['"]\\)`));
  assert.match(obrigado, new RegExp(`facebook\\.com/tr\\?id=${NEW_PIXEL_ID}&ev=Purchase`));
  assert.doesNotMatch(obrigado, new RegExp(LEGACY_PIXEL_ID));
});

test('páginas SEO, vídeo e tutorial carregam apenas o novo Pixel Meta e scripts disparam InitiateCheckout', () => {
  const landingPages = [
    'public/video.html',
    'public/video2.html',
    'public/como-instalar-ir-na-tank-b/index.html',
    'public/ir-para-baixo/index.html',
    'public/ir/fender-ultra-2/index.html',
    'public/videos-ir-para-baixo/15-opcoes-ir-silas-marinho/index.html',
    'public/videos-ir-para-baixo/garanta-seu-ir-silas-marinho/index.html',
    'public/videos-ir-para-baixo/ir-para-baixo-silas-marinho/index.html',
    'public/videos-ir-para-baixo/sadowsky-ir-silas-marinho/index.html',
  ];

  for (const rel of landingPages) {
    const src = read(rel);
    assert.match(src, new RegExp(NEW_PIXEL_ID), `Pixel ${NEW_PIXEL_ID} ausente em ${rel}`);
    assert.doesNotMatch(src, new RegExp(LEGACY_PIXEL_ID), `Pixel antigo ${LEGACY_PIXEL_ID} ainda presente em ${rel}`);
    assert.match(src, /fbevents\.js/, `fbevents.js ausente em ${rel}`);
  }

  const store = read('public/js/store.js');
  const cartUi = read('public/js/cart-ui.js');
  const seoTrack = read('public/js/seo-checkout-tracking.js');
  assert.match(store, /fbq\("track",\s*"InitiateCheckout"/);
  assert.match(cartUi, /window\.fbq\('track',\s*'InitiateCheckout'/);
  assert.match(seoTrack, /fbq\('track',\s*'InitiateCheckout'/);
});
