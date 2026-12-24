import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const ALL_20_IR_IDS = [
  'fender-ultra-2',
  'sadowsky-metroline',
  'trb-jp2',
  'sadowsky-m5',
  'bass-mods',
  'mtd',
  'music-man',
  'fodera',
  'fender-1978',
  'gl-l2500',
  'kubicki-ex-factor',
  'fender-american-elite-2018',
  'fodera-elite-dlx',
  'mtd-kingston-zx',
  'lakland-ss44-75',
  'sadowsky-nyc',
  'swing',
  'mayones',
  'warwick-corvette',
  'ken-smith',
];

test('P0-1: vitrine progressiva e carrinho corrigem texto de parcelamento sem prometer 12x sem juros', () => {
  const html = read('public/index.html');
  assert.doesNotMatch(html, /pelo mesmo valor promocional/i);
  const vitrine = html.match(/<section id="kit-vitrine"[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(
    vitrine,
    /Valor à vista no PIX ou parcele em até 12x no Cartão de Crédito \(com acréscimo de juros da operadora no checkout\)/,
  );
});

test('P0-2: campanha Oferta de Natal exibe aviso de tempo limitado e data explícita até 25/12/2026', () => {
  const html = read('public/index.html');
  const bfBar = html.match(/<div id="tbBfBar"[\s\S]*?<\/div>/)?.[0] || '';
  const kitHeader = html.match(/<div class="kit-header">[\s\S]*?<\/div>/)?.[0] || '';
  assert.match(bfBar, /OFERTA DE NATAL[\s\S]*POR TEMPO LIMITADO[\s\S]*25\/12\/2026/i);
  assert.match(kitHeader, /OFERTA DE NATAL[\s\S]*POR TEMPO LIMITADO[\s\S]*25\/12\/2026/i);
});

test('P0-3: lista de pedaleiras remove Zoom B1 Four/B3n e corrige Mooer, Boss e Zoom B6 em todo o site', () => {
  const files = [
    'public/index.html',
    'index.html',
    'public/como-instalar-ir-na-tank-b/index.html',
    'public/ir-para-baixo/index.html',
    'public/google-shopping-feed.xml',
    'tools/generate-seo-pages.mjs',
    'tools/generate-google-shopping-feed.mjs',
    ...ALL_20_IR_IDS.map((id) => `public/ir/${id}/index.html`),
  ];

  for (const rel of files) {
    const src = read(rel);
    assert.doesNotMatch(src, /Zoom\s*\(?B1 Four|Zoom\s*B3n|\bB1 Four\b|\bB3n\b/i, `${rel} ainda cita Zoom B1 Four/B3n`);
    assert.doesNotMatch(src, /Mooer GE Series|Boss GT Series/i, `${rel} ainda usa linha genérica Mooer GE Series / Boss GT Series`);
  }

  const home = read('public/index.html');
  assert.match(home, /Mooer GE150 \/ GE200 \/ GE250 \/ GE300/);
  assert.match(home, /Boss GT-1000 \/ GT-1000CORE \/ GX-100/);
  assert.match(home, /Zoom B6/);
});

test('P0-4: rodapé mantém bloco de identificação oculto temporariamente e links legais visíveis', () => {
  const home = read('public/index.html');
  const footer = home.match(/<footer>[\s\S]*?<\/footer>/)?.[0] || '';
  assert.match(footer, /class="tb-footer-legal-entity tb-legal-hidden"[^>]*hidden/);
  assert.match(home, /\.tb-legal-hidden\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(footer, /\[PREENCHER RAZÃO SOCIAL\]/);
  assert.match(footer, /\[PREENCHER CNPJ\]/);
  assert.match(footer, /href="\/politica-de-devolucao\/"[^>]*>Política de Devolução e Reembolso<\/a>/);
  assert.match(footer, /href="\/politica-de-privacidade\/"[^>]*>Política de Privacidade<\/a>/);
  assert.match(footer, /href="\/termos-de-uso\/"[^>]*>Termos de Uso<\/a>/);

  assert.equal(fs.existsSync(path.join(root, 'public/politica-de-privacidade/index.html')), true);
  assert.equal(fs.existsSync(path.join(root, 'public/termos-de-uso/index.html')), true);

  const privacy = read('public/politica-de-privacidade/index.html');
  const terms = read('public/termos-de-uso/index.html');
  assert.match(privacy, /class="card tb-legal-hidden"[^>]*hidden/);
  assert.match(terms, /class="card tb-legal-hidden"[^>]*hidden/);
  assert.match(privacy, /LGPD|Lei Geral de Proteção de Dados/i);
  assert.match(privacy, /G-FNRVG1V5MC/);
  assert.match(privacy, /AW-18480330357/);
  assert.match(terms, /Termos de Uso/i);
  assert.match(terms, /G-FNRVG1V5MC/);
  assert.match(terms, /AW-18480330357/);

  const sitemap = read('public/sitemap.xml');
  assert.match(sitemap, /https:\/\/tbbassir\.com\.br\/politica-de-privacidade\//);
  assert.match(sitemap, /https:\/\/tbbassir\.com\.br\/termos-de-uso\//);
});

test('P0-5: Aviso Legal usa singular para vídeo e destaca WAV 24-bit, AM4Data e NAM em cards, FAQ e páginas IR', () => {
  const home = read('public/index.html');
  const store = read('public/js/store.js');
  const aviso = home.match(/<div class="tb-footer-legal">[\s\S]*?<\/div>/)?.[0] || '';

  assert.doesNotMatch(aviso, /timbres demonstrados nos vídeos/i);
  assert.match(aviso, /timbres demonstrados no vídeo/i);
  assert.match(aviso, /AM4Data/i);
  assert.match(aviso, /NAM/i);

  assert.match(store, /tb-spec-chip">AM4Data<\/span>/);
  assert.doesNotMatch(store, /AM4Data\s*\(Tank-B\)/i);
  assert.match(store, /tb-spec-chip">NAM<\/span>/);

  const faq = home.match(/<section id="faq"[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(faq, /AM4Data/i);
  assert.match(faq, /NAM/i);
});

test('P1-6: mídia oculta inativa e botões ▶ Ver vídeo removidos do DOM', () => {
  const home = read('public/index.html');
  const store = read('public/js/store.js');

  assert.doesNotMatch(home, /class="ab-player-box"|COMPARATIVO A\/B AO VIVO|heroAbAudio|HERO LIVE A\/B AUDIO CONTROLLER|tbSalesVideoAnterior/);
  assert.doesNotMatch(home, /<a[^>]*tb-whatsapp-direct[^>]*display:none/);
  assert.doesNotMatch(store, /class="video-btn"|▶ Ver vídeo|<audio preload="none"/);
  assert.match(home, /<video[^>]*id="tbSalesVideo"[^>]*preload="metadata"/);

  const cssHideTry = home.match(/\.try-ir-btn\s*\{[^}]*display:\s*none\s*!important/i);
  assert.notEqual(cssHideTry, null, '.try-ir-btn deve estar oculto conforme solicitado pelo usuário');
  assert.match(home, /class="conversion-secondary[^"]*tb-test-hidden"/);
  assert.match(home, /class="tb-video-cta-secondary[^"]*tb-test-hidden"/);
  assert.match(home, /class="tb-test-hidden"[^>]*>Teste grátis com seu próprio baixo<\/span>/);
  assert.match(home, /\.tb-test-hidden\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test('P1-7: seção do vídeo principal tem subtítulo orientativo, Play compacto fora do centro e layout 2 colunas no desktop', () => {
  const home = read('public/index.html');
  const section = home.match(/<section id="video-demo"[\s\S]*?<\/section>/)?.[0] || '';

  assert.match(section, /Music Man/);
  assert.match(section, /MTD/);
  assert.match(section, /Fender 78/);
  assert.match(section, /fones de ouvido/i);
  assert.match(section, /href="#card-music-man"/);
  assert.match(section, /href="#card-mtd"/);
  assert.match(section, /href="#card-fender-1978"/);
  assert.match(section, /href="#produtos"/);
  assert.match(home, /@media\s*\(\s*min-width:\s*1024px\s*\)[\s\S]*?\.tb-sales-video-layout[\s\S]*?grid-template-columns/);

  const playCss = home.match(/\.tb-sales-video-play\s*\{[^}]*\}/)?.[0] || '';
  assert.doesNotMatch(playCss, /top:\s*50%/);
});

test('P1-8: menu usa Demonstração -> #video-demo e tutorial Tank-B possui passo a passo real', () => {
  const home = read('public/index.html');
  assert.doesNotMatch(home, /<a href="#video-demo">Vídeos<\/a>/);
  const demoNavLinks = home.match(/<a href="#video-demo">Demonstração<\/a>/g) || [];
  assert.ok(demoNavLinks.length >= 2, 'Menus desktop e mobile devem apontar para #video-demo como Demonstração');

  const tutorial = read('public/como-instalar-ir-na-tank-b/index.html');
  assert.match(tutorial, /M-EFCS/i);
  assert.match(tutorial, /CubeSuite/i);
  assert.match(tutorial, /Passo 1/i);
});

test('P1-9 e P1-10: instrução WhatsApp sai dos 20 cards para modal único e todos os 20 cards seguem ordem idêntica', () => {
  const store = read('public/js/store.js');
  const cartUi = read('public/js/cart-ui.js');
  const home = read('public/index.html');

  const cardTemplate = store.slice(store.indexOf('getVisibleProducts().forEach'), store.indexOf('wireToneNavigator();'));
  assert.doesNotMatch(cardTemplate, /class="ir-test-support-note"|no WhatsApp, toque no clipe/);
  assert.match(store, /id="irWhatsAppTestDialog"|irWhatsAppTestDialog/);
  assert.match(store, /Abrir WhatsApp e enviar áudio/);
  assert.match(store, /Documento/);
  assert.match(home, /overscroll-behavior:\s*contain/);

  // Garantir remoção dos release antigos nos 20 IRs e ordem fixa no template
  const prefixEnd = store.indexOf('const grid =');
  const ctx = {};
  vm.runInNewContext(`${store.slice(0, prefixEnd)}\nthis.produtos = produtos;`, ctx);
  const irs = Array.from(ctx.produtos).filter((p) => p && p.irId);
  assert.equal(irs.length, 20);
  for (const p of irs) {
    assert.equal(p.release, undefined, `${p.nome} ainda possui release legado`);
  }

  const buyIdx = store.indexOf('<button class="buy-btn"');
  const tryIdx = store.indexOf('<button type="button" class="try-ir-btn"');
  const priceIdx = store.indexOf('html += priceHtml;');
  assert.ok(priceIdx !== -1 && buyIdx !== -1 && tryIdx !== -1);
  assert.ok(priceIdx < buyIdx && buyIdx < tryIdx, 'Ordem em store.js deve ser price -> buy-btn -> try-ir-btn');
  assert.match(cartUi, /querySelector\('\.buy-btn'\)/, 'cart-ui.js deve ancorar .add-to-cart-btn em .buy-btn');
});

test('P1-11: Combo 1 alinhado para Fender Ultra 2 IR e Hero destaca estúdio + top 3 com imagens studio-v2', () => {
  const home = read('public/index.html');
  const store = read('public/js/store.js');
  const cartCore = read('public/js/cart-core.js');

  assert.doesNotMatch(store, /Fender American Ultra/);
  assert.match(store, /Fender Ultra 2 IR/);
  assert.doesNotMatch(cartCore, /Fender American Ultra/);

  assert.match(home, /<div class="stage-rank-badge" id="heroStageRank">⚡ SINAL STUDIO → PEDALEIRA<\/div>/);
  assert.match(home, /<img src="\/baixo-pedaleira-(hero|natal)\.jpg"[^>]*id="heroStageImg"/);
  assert.match(home, /id="heroStageName">BAIXO \+ PEDALEIRA<\/span>/);
  assert.match(home, /\/assets\/instruments\/studio-v2\/fender-ultra-2\.jpg/);
  assert.match(home, /\/assets\/instruments\/studio-v2\/sadowsky-metroline\.jpg/);
  assert.match(home, /\/assets\/instruments\/studio-v2\/trb-jp2\.jpg/);
});

test('P2-12: seção Feedbacks reais possui transcrições HTML semânticas indexáveis', () => {
  const home = read('public/index.html');
  const sec = home.match(/<section id="feedbacks-reais"[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(sec, /<blockquote/);
  for (const author of ['Nascimento', 'wyll', 'Jefferson', 'Jaime Néo', 'Davidson Soares']) {
    assert.match(sec, new RegExp(author), `Transcrição de ${author} ausente em #feedbacks-reais`);
  }
});

test('Imagens 16:9 studio-v2 existem para os 20 IRs e home mantém paridade com public/index.html', () => {
  for (const id of ALL_20_IR_IDS) {
    const filePath = path.join(root, 'public/assets/instruments/studio-v2', `${id}.jpg`);
    assert.equal(fs.existsSync(filePath), true, `Imagem studio-v2 ausente: ${id}.jpg`);
  }
  const seoUltra = read('public/ir/fender-ultra-2/index.html');
  assert.match(seoUltra, /\/assets\/instruments\/studio-v2\/fender-ultra-2\.jpg/);
  const feed = read('public/google-shopping-feed.xml');
  assert.match(feed, /\/assets\/instruments\/studio-v2\/fender-ultra-2\.jpg/);
  assert.equal(read('public/index.html'), read('index.html'), 'public/index.html e index.html devem ser idênticos');
});

test('P2-13: remove textos genéricos de template e alinha entrega imediata de IR WAV com liberação em 7 dias para AM4Data e NAM em todas as páginas', () => {
  const home = read('public/index.html');
  const store = read('public/js/store.js');
  const tankb = read('public/como-instalar-ir-na-tank-b/index.html');
  const irUltra = read('public/ir/fender-ultra-2/index.html');
  const hub = read('public/ir-para-baixo/index.html');
  const obrigado = read('public/obrigado/index.html');
  const privacy = read('public/politica-de-privacidade/index.html');
  const terms = read('public/termos-de-uso/index.html');
  const refund = read('public/politica-de-devolucao/index.html');

  for (const text of [home, tankb]) {
    assert.doesNotMatch(text, /4\.9\/5 estrelas|Mais de 500 baixistas|mais lendários do mundo|CONHEÇA A EXPERIÊNCIA|Desconto Máximo Black|real, humano e dedicado/i);
  }
  assert.doesNotMatch(store, /tb-spec-chip">Entrega imediata<\/span>/);
  assert.match(store, /tb-spec-chip">IR WAV imediato<\/span>/);

  assert.doesNotMatch(tankb, /tb-bass-ir-store-apresentacao\.mp4/);
  assert.match(tankb, /\/videos\/premium\/criativo-1\.mp4/);

  assert.doesNotMatch(irUltra, /testar opções usando o áudio do seu próprio baixo|Esta opção é voltada a baixistas que querem comparar o perfil descrito no catálogo/);
  assert.doesNotMatch(hub, /recurso de teste com o áudio do seu próprio baixo/);

  for (const doc of [home, tankb, irUltra, obrigado, privacy, terms, refund]) {
    assert.match(doc, /7 dias/i);
  }
});
