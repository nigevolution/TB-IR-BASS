import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const storePath = path.join(root, 'public/js/store.js');
const publicHtmlPath = path.join(root, 'public/index.html');
const rootHtmlPath = path.join(root, 'index.html');

test('vitrine substitui combos prontos pelo kit progressivo 40% OFF mantendo nomenclatura limpa', () => {
  const store = fs.readFileSync(storePath, 'utf8');
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  assert.doesNotMatch(store, /combo-bf-|const\s+combos\s*=/);
  assert.doesNotMatch(store, /Sadowsky NYC M5/);
  assert.match(html, /id="kit-vitrine"/);
  assert.match(html, /data-tier="2"[\s\S]*data-tier="3"[\s\S]*data-tier="4"/);
});

test('cards de cronômetro preservam data-item-id e iniciam de forma síncrona sem flash 00d', () => {
  const store = fs.readFileSync(storePath, 'utf8');
  assert.match(store, /class="countdown"[\s\S]*?data-item-id="\$\{analyticsItem\.item_id\}"/);
  assert.match(store, /const updateCountdownItem\s*=\s*\(\)\s*=>|function updateCountdownItem\(/);
  assert.match(store, /if\s*\(\s*!updateCountdownItem\(\)\s*\)\s*\{?\s*\n?\s*const timer = setInterval/);
});

test('preview antigo de áudio inline removido dos cards e busca textual integra com filtros de timbre', () => {
  const store = fs.readFileSync(storePath, 'utf8');
  assert.doesNotMatch(store, /<audio preload="none"/);
  assert.match(store, /catalogSearch/);
  assert.match(store, /function applyCatalogFilters\(/);
  assert.match(store, /catalogEmptyState/);
  assert.match(store, /catalogCount/);
});

test('cards de produto incluem faixa técnica e footer alinhado para altura uniforme', () => {
  const store = fs.readFileSync(storePath, 'utf8');
  assert.match(store, /tb-card-specs/);
  assert.match(store, /tb-card-footer/);
});

test('HTML possui menu mobile acessível, barra BF compacta, busca e chips com wrap no mobile', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  const rootHtml = fs.readFileSync(rootHtmlPath, 'utf8');
  assert.equal(html, rootHtml, 'index.html deve estar sincronizado com public/index.html');

  assert.match(html, /id="tbMobileMenuBtn"[^>]*aria-expanded="false"[^>]*aria-controls="tbMobileDrawer"/);
  assert.match(html, /id="tbMobileDrawer"/);
  assert.match(html, /id="catalogSearch"/);
  assert.match(html, /id="catalogCount"/);
  assert.match(html, /id="catalogEmptyState"/);

  const mobileFilterCss = html.match(/@media\s*\(max-width:\s*720px\)[\s\S]*?\.tone-filter-row\s*\{([^}]*)\}/);
  assert.ok(mobileFilterCss, 'Regra mobile .tone-filter-row deve existir');
  assert.doesNotMatch(mobileFilterCss[1], /flex-wrap:\s*nowrap/);
  assert.match(mobileFilterCss[1], /flex-wrap:\s*wrap/);
});

test('acessibilidade do FAQ, botão de vídeo, WhatsApp local/UTMify e áudio lazy estão corrigidos', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');

  assert.match(
    html,
    /\.tb-sales-video-frame\.is-playing\s+\.tb-sales-video-play\s*\{[^}]*visibility:\s*hidden/
  );
  assert.doesNotMatch(html, /upload\.wikimedia\.org\/wikipedia\/commons\/6\/6b\/WhatsApp\.svg/);
  assert.doesNotMatch(html, /let heroAudio = new Audio\(/);
  assert.match(html, /<img id="tbFeedbackImage" src="\/assets\/feedbacks\/feedback-1\.png"/);
  assert.match(html, /class="tb-whatsapp-direct"[^>]*>WhatsApp Oficial<\/a>|href="https:\/\/wa\.me\/message\/3QND546Y75L3M1"[^>]*class="tb-whatsapp-direct"[^>]*>WhatsApp Oficial<\/a>/);
  assert.match(html, /aria-expanded/);
});

test('HTML carrega sistema tipográfico editorial (Outfit, Plus Jakarta Sans, JetBrains Mono) e paleta multi-acento de estúdio', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  assert.match(html, /fonts\.googleapis\.com\/css2\?[^"]*Outfit[^"]*Plus\+Jakarta\+Sans[^"]*JetBrains\+Mono/);
  assert.match(html, /--font-display:/);
  assert.match(html, /--font-mono:/);
  assert.match(html, /--cyan:/);
  assert.match(html, /--emerald:/);
  assert.match(html, /\.bg-layer[\s\S]*background-size:/);
});

test('seções de toda a página usam painéis estruturados Studio Rack, FAQ com indicador visual e rodapé editorial sem selos genéricos', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  assert.match(html, /class="tb-catalog-panel"/);
  assert.match(html, /class="tb-footer-inner"/);
  assert.match(html, /class="tb-footer-grid"/);
  assert.doesNotMatch(html, /class="tb-trust-grid"|class="tb-footer-badges"/);
  assert.doesNotMatch(html, /Certificado SSL Ativo|Domínio Autenticado|Pagamento Seguro Antifraude|Site 100% Seguro|Checkout Protegido/);
  assert.match(html, /#faq\s+summary::after/);
});

test('cards de produto exibem tag de perfil de timbre e cabeçalho alinhado', () => {
  const store = fs.readFileSync(storePath, 'utf8');
  assert.match(store, /TONE_PROFILE_LABELS/);
  assert.match(store, /tb-card-top-row/);
  assert.match(store, /tb-tone-tag/);
});

test('animação antiga de faíscas e neve de tela cheia foram removidas e neve fica apenas nas caixinhas respeitando prefers-reduced-motion', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  assert.doesNotMatch(html, /tb-entry-sparks|tbSparkFloat|tbSparksCurtain|tbEntrySparksSeen/);
  assert.doesNotMatch(html, /tbXmasSnowCanvas|tb-xmas-snow-canvas|tb-xmas-snowfall/);
  assert.match(html, /\.tb-xmas-snow::before/);
  assert.match(html, /@keyframes\s+tbBoxSnowFront\b/);
  assert.match(html, /prefers-reduced-motion:\s*reduce[\s\S]*?\.tb-xmas-snow::before,\s*\.tb-xmas-snow::after\s*\{\s*animation:\s*none\s*!important;/);
});

test('seção #feedbacks-reais exibe vídeo vertical H.264 com preload none, poster e exclusividade de áudio', () => {
  const html = fs.readFileSync(publicHtmlPath, 'utf8');
  const sec = html.match(/<section id="feedbacks-reais"[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(sec, /id="tbFeedbackVideo"/);
  assert.match(sec, /preload="none"/);
  assert.match(sec, /data-src="\/videos\/premium\/feedbacks-reais\.mp4"/);
  assert.match(sec, /poster="\/videos\/premium\/feedbacks-reais-poster\.jpg"/);
  assert.match(sec, /id="tbFeedbackVideoPlay"/);
  assert.match(sec, /id="tbFeedbackStack"/);
  assert.match(html, /tbFeedbackVideo[^\n]*tbSalesVideo|tbSalesVideo[^\n]*tbFeedbackVideo/);
  assert.equal(fs.existsSync(path.join(root, 'public/videos/premium/feedbacks-reais.mp4')), true);
  assert.equal(fs.existsSync(path.join(root, 'public/videos/premium/feedbacks-reais-poster.jpg')), true);
  assert.ok(fs.statSync(path.join(root, 'public/videos/premium/feedbacks-reais.mp4')).size > 0);
});
