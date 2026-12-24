import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const cartCorePath = path.join(root, 'public', 'js', 'cart-core.js');

const BEFORE_DEADLINE = Date.parse('2026-12-25T23:59:59.999-03:00');
const AFTER_DEADLINE = Date.parse('2027-01-01T13:00:00.000-03:00');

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

test('isBlackFriday40Active cobre Natal (25/12) e Especial de Virada até 01/01/2027 12h Manaus (13h BRT)', () => {
  const { isBlackFriday40Active, BLACK_FRIDAY_40_END_ISO, VIRADA_40_END_ISO } = loadCartCore();
  assert.equal(BLACK_FRIDAY_40_END_ISO, '2026-12-25T23:59:59.999-03:00');
  assert.equal(VIRADA_40_END_ISO, '2027-01-01T13:00:00.000-03:00');
  assert.equal(isBlackFriday40Active(Date.parse('2026-12-07T12:00:00-03:00')), true);
  assert.equal(isBlackFriday40Active(BEFORE_DEADLINE), true);
  assert.equal(isBlackFriday40Active(Date.parse('2026-12-26T00:00:00.000-03:00')), true);
  assert.equal(isBlackFriday40Active(Date.parse('2027-01-01T11:59:59.999-04:00')), true);
  assert.equal(isBlackFriday40Active(AFTER_DEADLINE), false);
  assert.equal(isBlackFriday40Active('data-invalida'), false);
});

test('carrinho vazio ou com 1 IR não aplica desconto e informa escada Oferta de Natal até 25/12/2026', () => {
  const { calculateCartPricing } = loadCartCore();
  const empty = calculateCartPricing([], { now: BEFORE_DEADLINE });
  assert.equal(empty.count, 0);
  assert.equal(empty.mode, 'empty');
  assert.equal(empty.finalTotal, 0);
  assert.equal(empty.promo40Active, true);
  assert.equal(empty.maxDiscountPercent, 40);
  assert.match(empty.upsellHint, /40%/);

  const single = calculateCartPricing(['fodera'], { now: BEFORE_DEADLINE });
  assert.equal(single.count, 1);
  assert.equal(single.mode, 'single');
  assert.equal(single.originalTotal, 89);
  assert.equal(single.discountPercent, 0);
  assert.equal(single.finalTotal, 89);
  assert.equal(single.directCheckoutUrl, 'https://pay.cakto.com.br/checkout/8pw23r3_733800');
  assert.match(single.upsellHint, /40%/);
});

test('combos fixos removidos: pares e trios antigos seguem desconto progressivo dinâmico', () => {
  const { calculateCartPricing } = loadCartCore();

  const pair = calculateCartPricing(['sadowsky-metroline', 'fender-ultra-2'], { now: BEFORE_DEADLINE }); // 39 + 59 = 98
  assert.equal(pair.mode, 'dynamic');
  assert.equal(pair.matchedCombo, null);
  assert.equal(pair.directCheckoutUrl, null);
  assert.equal(pair.originalTotal, 98);
  assert.equal(pair.discountPercent, 10);
  assert.equal(pair.finalTotal, 88.2);

  const trio = calculateCartPricing(['ken-smith', 'music-man', 'trb-jp2'], { now: BEFORE_DEADLINE }); // 79 + 59 + 69 = 207
  assert.equal(trio.mode, 'dynamic');
  assert.equal(trio.matchedCombo, null);
  assert.equal(trio.discountPercent, 20);
  assert.equal(trio.finalTotal, 165.6);
  assert.match(trio.upsellHint, /40%/);
});

test('aplica 10% (2 IRs), 20% (3 IRs) e 40% OFF (4+ IRs) antes do prazo com efeito 4 pelo preço de 3 em valores iguais', () => {
  const { calculateCartPricing } = loadCartCore();

  const trioSame = calculateCartPricing(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75'], { now: BEFORE_DEADLINE }); // 3x 69 = 207
  assert.equal(trioSame.discountPercent, 20);
  assert.equal(trioSame.finalTotal, 165.6);

  const quadSame = calculateCartPricing(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'], { now: BEFORE_DEADLINE }); // 4x 69 = 276
  assert.equal(quadSame.mode, 'dynamic');
  assert.equal(quadSame.originalTotal, 276);
  assert.equal(quadSame.discountPercent, 40);
  assert.equal(quadSame.discountAmount, 110.4);
  assert.equal(quadSame.finalTotal, 165.6);
  assert.match(quadSame.upsellHint, /40%/);

  const fiveItems = calculateCartPricing(['fender-ultra-2', 'sadowsky-metroline', 'trb-jp2', 'music-man', 'bass-mods'], { now: BEFORE_DEADLINE }); // 59+39+69+59+59 = 285
  assert.equal(fiveItems.discountPercent, 40);
  assert.equal(fiveItems.finalTotal, 171);
});

test('após 01/01/2027 12h Manaus (13h BRT) regra de 40% expira automaticamente e limita 3+ e 4+ IRs em 20% OFF', () => {
  const { calculateCartPricing } = loadCartCore();

  const emptyExpired = calculateCartPricing([], { now: AFTER_DEADLINE });
  assert.equal(emptyExpired.promo40Active, false);
  assert.equal(emptyExpired.maxDiscountPercent, 20);
  assert.doesNotMatch(emptyExpired.upsellHint, /40%/);

  const quadExpired = calculateCartPricing(['trb-jp2', 'sadowsky-m5', 'lakland-ss44-75', 'sadowsky-nyc'], { now: AFTER_DEADLINE }); // 276 * 0.8 = 220.8
  assert.equal(quadExpired.mode, 'dynamic');
  assert.equal(quadExpired.promo40Active, false);
  assert.equal(quadExpired.discountPercent, 20);
  assert.equal(quadExpired.discountAmount, 55.2);
  assert.equal(quadExpired.finalTotal, 220.8);
  assert.doesNotMatch(quadExpired.upsellHint, /40%/);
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
