import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const FILES = [
  ['br', path.join(root, 'public', 'index.html')],
  ['en', path.join(root, 'public', 'en', 'index.html')],
  ['es', path.join(root, 'public', 'es', 'index.html')],
  ['pt-pt', path.join(root, 'public', 'pt-pt', 'index.html')]
];

function extractStudioThemeCss(html) {
  const start = html.indexOf('/* TB-THEME-STUDIO-START */');
  const end = html.indexOf('/* TB-THEME-STUDIO-END */');
  return start >= 0 && end > start ? html.slice(start, end) : '';
}

test('emblema otimizado 256px existe e mantém /logo.png intacto como favicon', () => {
  const emblemPath = path.join(root, 'public', 'assets', 'brand', 'tb-bass-emblem-256.jpg');
  assert.equal(fs.existsSync(emblemPath), true, 'tb-bass-emblem-256.jpg deve existir');
  const size = fs.statSync(emblemPath).size;
  assert.ok(size > 1000 && size <= 60 * 1024, `emblema deve ser leve (<= 60 KB), encontrado ${size} bytes`);
  assert.equal(fs.existsSync(path.join(root, 'public', 'logo.png')), true, 'public/logo.png deve permanecer intacto');
});

for (const [label, file] of FILES) {
  test(`${label}: ativa tema pós-Natal tb-theme-studio com grafite/cobre/âmbar e sem vermelho/verde natalino`, () => {
    const html = fs.readFileSync(file, 'utf8');
    assert.match(html, /<html\b[^>]*\bclass="[^"]*\btb-theme-studio\b[^"]*"/i, `${label} deve aplicar class="tb-theme-studio" no <html>`);
    assert.match(html, /<link\b[^>]*rel="icon"[^>]*href="\/logo\.png"/i, `${label} deve preservar favicon /logo.png`);
    assert.match(html, /class="tb-brand-mark"[\s\S]*?src="\/assets\/brand\/tb-bass-emblem-256\.jpg"/i, `${label} deve exibir o novo emblema no .tb-brand-mark`);

    const themeCss = extractStudioThemeCss(html);
    assert.ok(themeCss.length > 500, `${label} deve incluir o bloco delimitado TB-THEME-STUDIO`);
    assert.match(themeCss, /--copper\s*:\s*#c48e5d/i);
    assert.match(themeCss, /--amber\s*:\s*#ff8a24/i);
    assert.match(themeCss, /--bg\s*:\s*#101215/i);
    assert.doesNotMatch(themeCss, /220,\s*38,\s*38|22,\s*163,\s*74|239,\s*68,\s*68|82,\s*20,\s*28/i, `${label} tema pós-Natal não deve ter tons natalinos vermelho/verde`);
    assert.doesNotMatch(themeCss, /40%|25\/12\/2026|cakto|partner/i, `${label} CSS do tema não deve introduzir copy promocional ou menções proibidas`);

    // Purely ornamental Christmas classes hidden under html.tb-theme-studio
    for (const cls of [
      '.tb-fairy-lights',
      '.tb-stage-garland',
      '.tb-kit-garland',
      '.tb-xmas-tree-wrap',
      '.tb-xmas-tree--mini',
      '.tb-xmas-tree--inline',
      '.tb-xmas-hat',
      '.tb-xmas-snow'
    ]) {
      assert.ok(themeCss.includes(cls), `${label} tema pós-Natal deve ocultar ${cls}`);
    }
    assert.match(themeCss, /display\s*:\s*none\s*!important/i);
  });
}

test('BR: hero usa /baixo-pedaleira-hero.jpg limpo sem gorro natalino e preserva regras/textos de campanha', () => {
  const br = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const rootHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.equal(br, rootHtml, 'public/index.html e index.html devem permanecer idênticos');
  assert.doesNotMatch(br, /baixo-pedaleira-natal\.jpg/i, 'prévia pós-Natal não deve usar foto natalina no hero');
  assert.match(br, /id="heroStageImg"[^>]*src="\/baixo-pedaleira-hero\.jpg"|src="\/baixo-pedaleira-hero\.jpg"[^>]*id="heroStageImg"/i);
  assert.match(br, /id="tbBfBar"/);
  assert.match(br, /25\/12\/2026/);
  assert.match(br, /class="tb-compat-accordion tb-compat-formats-accordion"/);
  assert.match(br, /class="tb-compat-accordion tb-compat-matrix-accordion"/);
});

test('CSS pós-Natal preserva foco de teclado e movimento reduzido sem esconder conteúdo', () => {
  const br = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const themeCss = extractStudioThemeCss(br);
  assert.match(themeCss, /:focus-visible/);
  assert.match(themeCss, /#faq\s+summary:focus-visible/);
  assert.match(themeCss, /prefers-reduced-motion:\s*reduce/i);
  assert.match(themeCss, /\.buy-btn/);
  assert.match(themeCss, /\.tb-card-video-btn/);
  assert.match(themeCss, /\.add-to-cart-btn/);
  assert.match(themeCss, /\.price-wrap/);
  assert.match(themeCss, /progress\.tb-kit-progress::-webkit-progress-value/);
  assert.match(themeCss, /progress\.tb-kit-progress::-moz-progress-bar/);
  assert.match(themeCss, /dialog\.tb-video-dialog::before/);
  assert.match(themeCss, /\.tb-video-dialog-buy/);
  assert.match(themeCss, /\.kit-tag\s*\{[^}]*box-shadow:/);
  assert.match(themeCss, /\.kit-tier-card\.is-hero\s*\{[^}]*box-shadow:/);
  assert.match(themeCss, /\.kit-tier-card\.is-hero\s+\.kit-tier-count\s*\{[^}]*color:\s*#120b05/i);
  assert.match(themeCss, /\.kit-tier-card\[hidden\]\s*\{[^}]*display:\s*none\s*!important/i);
  assert.match(themeCss, /\[data-promo-phase="normal"\]\s+#tbKitTierGrid\s*\{[^}]*repeat\(2/i);
  assert.match(themeCss, /dialog\.tb-video-dialog\b/);
  assert.match(themeCss, /background-clip:\s*text/);
  assert.doesNotMatch(themeCss, /#produtos\s*\{[^}]*display:\s*none/i);
  assert.doesNotMatch(themeCss, /#video-demo\s*\{[^}]*display:\s*none/i);
  assert.doesNotMatch(themeCss, /#feedbacks-reais\s*\{[^}]*display:\s*none/i);
});
