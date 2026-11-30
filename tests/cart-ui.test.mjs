import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const publicHtmlPath = path.join(root, 'public', 'index.html');
const rootHtmlPath = path.join(root, 'index.html');
const cartUiPath = path.join(root, 'public', 'js', 'cart-ui.js');

test('HTML inclui botão de carrinho no header, dialog nativo, CSS seguro e scripts de carrinho', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  const rootHtml = fs.readFileSync(rootHtmlPath, 'utf8');
  assert.equal(html, rootHtml, 'index.html deve permanecer espelhado byte-a-byte com public/index.html');

  assert.match(html, /class="tb-nav-actions"[\s\S]*?id="tbCartHeaderBtn"/);
  assert.match(html, /id="tbCartCount"/);
  assert.match(html, /<dialog\s+id="tbCartDialog"[^>]*closedby="any"[^>]*aria-labelledby="tbCartTitle"/);
  assert.match(html, /id="tbCartHint"[^>]*>Adicione 2 IRs para liberar 10% OFF ou 3\+ IRs para 20% OFF\.</);
  assert.doesNotMatch(html, /<dialog\s+id="tbCartDialog"[^>]*(role="dialog"|aria-modal)/);
  assert.match(html, /dialog:modal\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(html, /dialog::backdrop\s*\{[^}]*overflow:\s*hidden;[^}]*overscroll-behavior:\s*contain/);
  assert.match(html, /<script src="js\/cart-core\.js\?v=[^"]+"><\/script>/);
  assert.match(html, /<script src="js\/cart-ui\.js\?v=[^"]+"><\/script>/);
});

test('cart-ui.js usa DOM seguro sem innerHTML dinâmico, separa .add-to-cart-btn de .buy-btn e isola TrackPilot', () => {
  assert.equal(fs.existsSync(cartUiPath), true, 'public/js/cart-ui.js deve existir');
  const ui = fs.readFileSync(cartUiPath, 'utf8');

  assert.match(ui, /\.add-to-cart-btn/);
  assert.doesNotMatch(ui, /className\s*=\s*['"][^'"]*buy-btn/);
  assert.doesNotMatch(ui, /\.innerHTML\s*=/);
  assert.match(ui, /createElement\(/);
  assert.match(ui, /textContent\s*=/);
  assert.match(ui, /isTrackPilotCampaignPage/);
  assert.match(ui, /showModal\(\)/);
  assert.match(ui, /returnValue\s*=\s*['"]['"]/);
  assert.match(ui, /'closedBy'\s+in\s+HTMLDialogElement\.prototype/);
  assert.match(ui, /\/\.netlify\/functions\/create-cart-checkout/);
  assert.match(ui, /begin_checkout/);
  assert.match(ui, /window\.location\.href\s*=/);
  assert.doesNotMatch(ui, /window\.open\s*\(/);
});
