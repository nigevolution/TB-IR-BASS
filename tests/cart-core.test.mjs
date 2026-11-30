import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const cartCorePath = path.join(root, 'public', 'js', 'cart-core.js');

function loadCartCore() {
  delete require.cache[require.resolve(cartCorePath)];
  return require(cartCorePath);
}

test('sanitiza e deduplica irIds ignorando inválidos, TrackPilot e combos', () => {
  const { sanitizeCartIds } = loadCartCore();
  const clean = sanitizeCartIds([
    'sadowsky-metroline',
    'fender-ultra-2',
    'sadowsky-metroline',
    'trackpilot',
    'TrackPilot by TB-BASS IR',
    'combo-bf-1-fender-ultra-sadowsky',
    '',
    null,
    123,
    'inexistente'
  ]);
  assert.deepEqual(clean, ['fender-ultra-2', 'sadowsky-metroline']);
});

test('carrinho vazio ou com 1 IR não aplica desconto progressivo', () => {
  const { calculateCartPricing } = loadCartCore();
  const empty = calculateCartPricing([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.mode, 'empty');
  assert.equal(empty.finalTotal, 0);

  const single = calculateCartPricing(['fodera']);
  assert.equal(single.count, 1);
  assert.equal(single.mode, 'single');
  assert.equal(single.originalTotal, 89);
  assert.equal(single.discountPercent, 0);
  assert.equal(single.finalTotal, 89);
  assert.equal(single.directCheckoutUrl, 'https://pay.cakto.com.br/checkout/8pw23r3_733800');
  assert.match(single.upsellHint, /10%/);
});

test('detecta exatamente os 4 combos Black Friday prontos preservando seus preços e URLs', () => {
  const { calculateCartPricing } = loadCartCore();

  const bf1 = calculateCartPricing(['sadowsky-metroline', 'fender-ultra-2']);
  assert.equal(bf1.mode, 'combo');
  assert.equal(bf1.matchedCombo.id, 'combo-bf-1-fender-ultra-sadowsky');
  assert.equal(bf1.originalTotal, 98);
  assert.equal(bf1.finalTotal, 58.8);
  assert.equal(bf1.discountPercent, 40);
  assert.equal(bf1.directCheckoutUrl, 'https://pay.cakto.com.br/checkout/j4u72kk_1306867');

  const bf2 = calculateCartPricing(['ken-smith', 'music-man', 'trb-jp2']);
  assert.equal(bf2.mode, 'combo');
  assert.equal(bf2.matchedCombo.id, 'combo-bf-2-musicman-trb-kensmith');
  assert.equal(bf2.finalTotal, 144.9);
  assert.equal(bf2.directCheckoutUrl, 'https://pay.cakto.com.br/checkout/ucc5muj_1306915');

  const bf3 = calculateCartPricing(['mtd', 'fodera', 'mayones']);
  assert.equal(bf3.mode, 'combo');
  assert.equal(bf3.matchedCombo.id, 'combo-bf-3-mtd-fodera-mayones');
  assert.equal(bf3.finalTotal, 195.79);
  assert.equal(bf3.directCheckoutUrl, 'https://pay.cakto.com.br/checkout/6ijutsd_1306916');

  const bf4 = calculateCartPricing(['swing', 'bass-mods', 'sadowsky-m5']);
  assert.equal(bf4.mode, 'combo');
  assert.equal(bf4.matchedCombo.id, 'combo-bf-4-bassmods-sadowsky-swing');
  assert.equal(bf4.finalTotal, 151.9);
  assert.equal(bf4.directCheckoutUrl, 'https://pay.cakto.com.br/checkout/gmvb7rj_1306917');
});

test('aplica 10% OFF para 2 IRs livres e 20% OFF para 3+ IRs livres com arredondamento em centavos', () => {
  const { calculateCartPricing } = loadCartCore();

  const pair = calculateCartPricing(['fodera', 'sadowsky-m5']); // 89 + 69 = 158
  assert.equal(pair.mode, 'dynamic');
  assert.equal(pair.originalTotal, 158);
  assert.equal(pair.discountPercent, 10);
  assert.equal(pair.discountAmount, 15.8);
  assert.equal(pair.finalTotal, 142.2);
  assert.equal(pair.cartKey, 'fodera+sadowsky-m5');
  assert.match(pair.upsellHint, /20%/);

  const trio = calculateCartPricing(['fodera', 'fender-1978', 'lakland-ss44-75']); // 89 + 79 + 69 = 237
  assert.equal(trio.mode, 'dynamic');
  assert.equal(trio.originalTotal, 237);
  assert.equal(trio.discountPercent, 20);
  assert.equal(trio.discountAmount, 47.4);
  assert.equal(trio.finalTotal, 189.6);
  assert.equal(trio.cartKey, 'fender-1978+fodera+lakland-ss44-75');
});

test('adicionar, remover e persistir no storage tolera JSON inválido e respeita TrackPilot', () => {
  const { addItemToCart, removeItemFromCart, readCartFromStorage, writeCartToStorage } = loadCartCore();
  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };

  store.set('tbbass_cart_v1', '{invalid-json');
  assert.deepEqual(readCartFromStorage(mockStorage), []);

  let ids = addItemToCart([], 'fodera');
  ids = addItemToCart(ids, 'fodera');
  ids = addItemToCart(ids, 'fender-1978');
  assert.deepEqual(ids, ['fender-1978', 'fodera']);

  writeCartToStorage(mockStorage, ids);
  assert.deepEqual(readCartFromStorage(mockStorage), ['fender-1978', 'fodera']);

  ids = removeItemFromCart(ids, 'fodera');
  assert.deepEqual(ids, ['fender-1978']);
});
