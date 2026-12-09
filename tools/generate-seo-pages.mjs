import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const publicDir = path.join(root, 'public');
const storePath = path.join(publicDir, 'js', 'store.js');
const source = fs.readFileSync(storePath, 'utf8');
const prefixEnd = source.indexOf('const grid =');
if (prefixEnd < 0) throw new Error('Não foi possível localizar o catálogo em store.js');

const sandbox = {};
vm.runInNewContext(
  `${source.slice(0, prefixEnd)}\nthis.__produtos = produtos; this.__precos = precosCakto;`,
  sandbox
);
const produtos = Array.from(sandbox.__produtos || []).filter(p => p && p.irId);
const precos = sandbox.__precos || {};

const images = {
  'bass-mods':'/assets/instruments/studio-v2/bass-mods.jpg',
  'fender-1978':'/assets/instruments/studio-v2/fender-1978.jpg',
  'fender-ultra-2':'/assets/instruments/studio-v2/fender-ultra-2.jpg',
  'music-man':'/assets/instruments/studio-v2/music-man.jpg',
  'gl-l2500':'/assets/instruments/studio-v2/gl-l2500.jpg',
  'sadowsky-m5':'/assets/instruments/studio-v2/sadowsky-m5.jpg',
  'sadowsky-metroline':'/assets/instruments/studio-v2/sadowsky-metroline.jpg',
  'lakland-ss44-75':'/assets/instruments/studio-v2/lakland-ss44-75.jpg',
  'sadowsky-nyc':'/assets/instruments/studio-v2/sadowsky-nyc.jpg',
  'fodera':'/assets/instruments/studio-v2/fodera.jpg',
  'swing':'/assets/instruments/studio-v2/swing.jpg',
  'trb-jp2':'/assets/instruments/studio-v2/trb-jp2.jpg',
  'mayones':'/assets/instruments/studio-v2/mayones.jpg',
  'mtd':'/assets/instruments/studio-v2/mtd.jpg',
  'warwick-corvette':'/assets/instruments/studio-v2/warwick-corvette.jpg',
  'ken-smith':'/assets/instruments/studio-v2/ken-smith.jpg',
  'kubicki-ex-factor':'/assets/instruments/studio-v2/kubicki-ex-factor.jpg',
  'fender-american-elite-2018':'/assets/instruments/studio-v2/fender-american-elite-2018.jpg',
  'fodera-elite-dlx':'/assets/instruments/studio-v2/fodera-elite-dlx.jpg',
  'mtd-kingston-zx':'/assets/instruments/studio-v2/mtd-kingston-zx.jpg'
};

const canonicalBase = 'https://tbbassir.com.br';
const ga4Tag = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-FNRVG1V5MC"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-FNRVG1V5MC');gtag('config','AW-18480330357');</script>
<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','1147738740851849');fbq('init','3042810826051489');fbq('track','PageView');fbq('track','ViewContent');</script>
<script defer src="/js/seo-checkout-tracking.js"></script>`;
const instagramProfile = 'https://www.instagram.com/silasmarinhobx/';
const html = value => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const money = value => Number(value).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
const currentPrice = p => Number(precos[p.nome] ?? p.preco);
const displayName = p => String(p.nome || '').replace(/\s+IR$/i, '');
const existsPublic = urlPath => Boolean(urlPath) && fs.existsSync(path.join(publicDir, String(urlPath).replace(/^\/+/, '')));
const descriptionFor = p => `${p.desc} Impulse Response (IR) para contrabaixo em WAV 24-bit, pronto para pedaleiras e IR loaders compatíveis.`;
const compactMeta = (value, max = 158) => {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1).replace(/\s+\S*$/, '').replace(/[.,;:!?-]+$/, '');
  return `${cut}.`;
};
const metaDescriptionFor = p => compactMeta(`${displayName(p)} IR para baixo em WAV 24-bit. ${p.desc} Compatível com Tank-B, Cuvave e pedaleiras com IR Loader.`);
const productTitleFor = p => {
  const full = `${displayName(p)} IR para Baixo | TB-BASS IR`;
  return full.length <= 60 ? full : `${displayName(p)} IR | TB-BASS IR`;
};

const baseCss = `
:root{color-scheme:dark;--bg:#050505;--panel:#101010;--text:#f7f7f7;--muted:#b4b4b4;--accent:#ff8a24;--line:#2b2b2b}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 50% 0,#211208 0,transparent 28%),var(--bg);color:var(--text);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
a{color:inherit}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.wrap{width:min(1120px,calc(100% - 32px));margin:auto}.top{padding:24px 0;display:flex;align-items:center;justify-content:space-between;gap:12px}.brand{font-weight:900;text-decoration:none;letter-spacing:.03em}.crumbs{font-size:14px;color:var(--muted);margin:12px 0 28px}.crumbs a{color:#ffd0aa}
.hero{display:grid;grid-template-columns:minmax(0,1fr) minmax(280px,.78fr);gap:44px;align-items:center;padding:44px 0 30px}.eyebrow{color:var(--accent);font-size:12px;font-weight:900;letter-spacing:.15em;text-transform:uppercase}
h1{font-size:clamp(2.45rem,6vw,5.3rem);line-height:.98;margin:12px 0 18px;letter-spacing:-.045em}h2{font-size:clamp(1.7rem,3vw,2.5rem);margin:0 0 14px}p{color:var(--muted);line-height:1.7}.lead{font-size:1.08rem;max-width:720px}.price{font-size:1.65rem;font-weight:900;margin:20px 0 16px}
.actions{display:flex;gap:12px;flex-wrap:wrap}.btn{display:inline-flex;align-items:center;justify-content:center;min-height:50px;padding:0 20px;border-radius:12px;text-decoration:none;font-weight:900;cursor:pointer;font-size:15px}.primary{background:linear-gradient(135deg,#ff9a3c,#ff6810);color:#090909;border:none}.secondary{border:1px solid #5a3a24;background:#15100d;color:#f7f7f7}
.visual{border:1px solid var(--line);border-radius:24px;background:#080a10;padding:10px;display:grid;place-items:center;overflow:hidden}.visual img{width:100%;height:auto;aspect-ratio:16/9;object-fit:cover;border-radius:16px;display:block}
.section{margin:34px 0;padding:28px;border:1px solid var(--line);border-radius:20px;background:linear-gradient(145deg,rgba(255,255,255,.045),rgba(255,255,255,.018))}.facts{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.fact{padding:16px;border-radius:14px;background:#0b0b0b;border:1px solid #222}.fact b{display:block;margin-bottom:7px;color:#fff}
.media{width:100%;margin-top:14px;border-radius:12px;background:#000}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}.card{padding:18px;border:1px solid var(--line);border-radius:16px;background:#0d0d0d;display:flex;flex-direction:column;justify-content:space-between;gap:12px}.card:hover{border-color:#6e4227}.card-link{text-decoration:none;display:block}.card b{display:block;margin-bottom:7px}.card span{font-size:13px;color:var(--muted)}
.tb-cart-header-btn{display:inline-flex;align-items:center;gap:7px;height:38px;padding:0 12px;border-radius:10px;border:1px solid rgba(255,148,54,.38);background:rgba(255,148,54,.12);color:#fff;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap}
.tb-cart-badge{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;border-radius:999px;background:linear-gradient(135deg,#ffa447,#ff5c10);color:#08080a;font-size:11px;font-weight:800}
.add-to-cart-btn{width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,148,54,.42);background:rgba(255,148,54,.1);color:#ffd3a6;font-size:13px;font-weight:700;cursor:pointer}
.actions .add-to-cart-btn{width:auto;min-height:50px;padding:0 20px;border-radius:12px;font-size:15px}
.add-to-cart-btn.is-added{border-color:rgba(34,197,94,.55);background:rgba(34,197,94,.14);color:#86efac}
dialog.tb-cart-drawer{border:none;border-left:1px solid rgba(255,255,255,.15);background:#0d0f17;color:var(--text);width:min(100vw,430px);max-width:100vw;height:100dvh;max-height:100dvh;margin:0 0 0 auto;padding:0;box-shadow:-18px 0 48px rgba(0,0,0,.65)}
dialog.tb-cart-drawer[open]{display:flex;flex-direction:column}
dialog:modal{overscroll-behavior:contain}dialog::backdrop{overflow:hidden;overscroll-behavior:contain;background:rgba(4,5,10,.76);backdrop-filter:blur(6px)}
.tb-cart-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:18px 20px;border-bottom:1px solid var(--line);background:#121521}.tb-cart-head h1{font-size:18px;margin:0;line-height:1.2}
.tb-cart-close-btn{min-width:36px;height:36px;padding:0 10px;border-radius:9px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.05);color:#fff;font-size:13px;font-weight:700;cursor:pointer}
.tb-cart-hint-wrap{padding:10px 20px 12px;background:rgba(255,148,54,.11);border-bottom:1px solid rgba(255,148,54,.22)}
.tb-cart-hint{font-size:12.5px;font-weight:600;color:#ffd3a6}
progress.tb-kit-progress{appearance:none;border:0 solid;overflow:clip;width:100%;height:8px;--progress-bar-radius:999px;border-radius:var(--progress-bar-radius);background:rgba(255,255,255,.1);display:block;margin-top:8px}
progress.tb-kit-progress::-webkit-progress-bar{background:transparent}
progress.tb-kit-progress::-webkit-progress-value{background:linear-gradient(90deg,#ff9436,#22c55e);border-radius:var(--progress-bar-radius);transition:inline-size .25s ease}
progress.tb-kit-progress::-moz-progress-bar{background:linear-gradient(90deg,#ff9436,#22c55e);border-radius:var(--progress-bar-radius);transition:inline-size .25s ease}
.tb-cart-items{list-style:none;margin:0;flex:1 1 auto;overflow-y:auto;padding:16px 20px;display:flex;flex-direction:column;gap:10px}
.tb-cart-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:#141724}
.tb-cart-item-thumb{width:64px;height:36px;aspect-ratio:16/9;object-fit:cover;border-radius:7px;background:#080a10;border:1px solid rgba(255,255,255,.08);flex-shrink:0}
.tb-cart-item-info{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px}.tb-cart-item-name{font-size:13.5px;color:#fff}.tb-cart-item-price{font-size:12px;color:var(--muted)}
.tb-cart-remove-btn{padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:transparent;color:#fda4af;font-size:12px;font-weight:700;cursor:pointer}
.tb-cart-empty{color:var(--muted);font-size:14px;padding:12px 4px}
.tb-cart-foot{padding:16px 20px 20px;border-top:1px solid var(--line);background:#11131e;display:flex;flex-direction:column;gap:10px}
.tb-cart-summary-row{display:flex;justify-content:space-between;font-size:13.5px;color:var(--muted)}.tb-cart-summary-row.is-total{font-size:17px;font-weight:800;color:#fff;padding-top:6px;border-top:1px dashed rgba(255,255,255,.18)}.tb-cart-summary-row.is-discount span:last-child{color:#4ade80;font-weight:700}
.tb-cart-payment-note{font-size:11.5px;line-height:1.45;color:var(--muted);text-align:center;margin:0}
.tb-cart-checkout-btn{width:100%;padding:13px 16px;border:none;border-radius:12px;background:linear-gradient(135deg,#ffa447,#ff5c10);color:#08080a;font-size:15px;font-weight:800;cursor:pointer}.tb-cart-checkout-btn:disabled{opacity:.5;cursor:not-allowed}
.tb-cart-clear-btn{align-self:center;background:none;border:none;color:var(--muted);font-size:12px;text-decoration:underline;cursor:pointer}
.tb-cart-error{min-height:16px;font-size:12.5px;color:#fda4af;text-align:center;margin:0}
html.tb-has-cart-bar{scroll-padding-bottom:calc(5.5rem + env(safe-area-inset-bottom,0px))}
.tb-cart-sticky-bar{position:fixed;left:0;right:0;bottom:0;z-index:9998;display:flex;padding:10px max(16px,env(safe-area-inset-right,0px)) max(10px,env(safe-area-inset-bottom,0px)) max(16px,env(safe-area-inset-left,0px));background:rgba(13,15,23,.96);border-top:1px solid rgba(255,148,54,.38);backdrop-filter:blur(12px)}
.tb-cart-sticky-bar[hidden]{display:none}
.tb-cart-sticky-inner{width:min(100%,1120px);margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px}
.tb-cart-sticky-meta{min-width:0;display:flex;flex-direction:column;gap:2px}.tb-cart-sticky-summary{font-size:12.5px;font-weight:700;color:#ffd3a6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tb-cart-sticky-total{font-size:15px;font-weight:800;color:#fff}
.tb-cart-sticky-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.tb-cart-sticky-view,.tb-cart-sticky-go{min-height:38px;padding:0 14px;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer}
.tb-cart-sticky-view{border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.06);color:#fff}
.tb-cart-sticky-go{border:none;background:linear-gradient(135deg,#ffa447,#ff5c10);color:#08080a;font-weight:800}
footer{padding:46px 0 86px;color:#858585;font-size:13px;line-height:1.6}.legal{font-size:12px;color:#858585;margin-top:18px}
@media (pointer:coarse){.tb-cart-remove-btn,.tb-cart-close-btn,.tb-cart-sticky-view,.tb-cart-sticky-go{min-block-size:44px}}
@media(max-width:760px){.hero{grid-template-columns:1fr;gap:24px;padding-top:20px}.visual{min-height:240px}.facts{grid-template-columns:1fr}.actions{flex-direction:column}.btn,.actions .add-to-cart-btn{width:100%}}
`;

const cartDrawerHtml = `<dialog id="tbCartDialog" class="tb-cart-drawer" closedby="any" aria-labelledby="tbCartTitle">
  <div class="tb-cart-head">
    <h1 id="tbCartTitle">Seu Carrinho de IRs</h1>
    <button type="button" id="tbCartCloseBtn" class="tb-cart-close-btn" autofocus aria-label="Fechar carrinho">Fechar</button>
  </div>
  <div class="tb-cart-hint-wrap">
    <div id="tbCartHint" class="tb-cart-hint">Adicione 2 IRs para 10% OFF, 3 para 20% ou 4+ para 40% OFF (até 13/12/2026).</div>
    <progress id="tbCartProgress" class="tb-kit-progress is-compact" max="4" value="0" aria-labelledby="tbCartHint"></progress>
  </div>
  <ul id="tbCartItems" class="tb-cart-items" role="list"></ul>
  <div class="tb-cart-foot">
    <div class="tb-cart-summary-row"><span>Subtotal</span><span id="tbCartSubtotal">R$ 0,00</span></div>
    <div class="tb-cart-summary-row is-discount"><span id="tbCartDiscountLabel">Desconto progressivo</span><span id="tbCartDiscount">R$ 0,00</span></div>
    <div class="tb-cart-summary-row is-total"><span>Total</span><span id="tbCartTotal">R$ 0,00</span></div>
    <p class="tb-cart-payment-note">Valor à vista no PIX ou parcele em até 12x no Cartão de Crédito (com acréscimo de juros da operadora no checkout). IR (.WAV 24-bit) imediato; AM4Data e NAM liberados após 7 dias na Cakto.</p>
    <p id="tbCartError" class="tb-cart-error" role="status" aria-live="polite"></p>
    <button type="button" id="tbCartCheckoutBtn" class="tb-cart-checkout-btn" disabled>Finalizar Pedido</button>
    <button type="button" id="tbCartClearBtn" class="tb-cart-clear-btn" hidden>Limpar carrinho</button>
  </div>
</dialog>
<aside id="tbCartStickyBar" class="tb-cart-sticky-bar" aria-label="Resumo do carrinho" hidden>
  <div class="tb-cart-sticky-inner">
    <div class="tb-cart-sticky-meta">
      <span id="tbCartStickySummary" class="tb-cart-sticky-summary">1 IR no kit • Adicione +1 para 10% OFF</span>
      <span id="tbCartStickyTotal" class="tb-cart-sticky-total">R$ 0,00</span>
    </div>
    <div class="tb-cart-sticky-actions">
      <button type="button" id="tbCartStickyViewBtn" class="tb-cart-sticky-view">Ver carrinho</button>
      <button type="button" id="tbCartStickyCheckoutBtn" class="tb-cart-sticky-go">Finalizar</button>
    </div>
  </div>
</aside>
<div id="tbCartLiveRegion" class="sr-only" aria-live="polite" aria-atomic="true"></div>
<script defer src="/js/cart-core.js?v=20261207-40off"></script>
<script defer src="/js/cart-ui.js?v=20261207-40off"></script>`;

const headerCartHtml = `<header class="top"><a class="brand" href="/">TB-BASS IR</a><button type="button" id="tbCartHeaderBtn" class="tb-cart-header-btn" aria-label="Abrir carrinho (0 itens)" aria-controls="tbCartDialog"><span>Carrinho</span><span id="tbCartCount" class="tb-cart-badge">0</span></button></header>`;

function productPage(p) {
  const slug = p.irId;
  const name = displayName(p);
  const canonical = `${canonicalBase}/ir/${slug}/`;
  const mappedImage = images[slug];
  const imagePath = mappedImage && existsPublic(mappedImage) ? mappedImage : '/logo.png';
  const imageUrl = `${canonicalBase}${imagePath}`;
  const desc = descriptionFor(p);
  const metaDesc = metaDescriptionFor(p);
  const seoTitle = productTitleFor(p);
  const price = currentPrice(p);
  const schema = {
    '@context':'https://schema.org',
    '@type':'Product',
    name:`${name} IR`,
    description:desc,
    image:[imageUrl],
    sku:`tb-bass-ir-${slug}`,
    brand:{'@type':'Brand',name:'TB-BASS IR'},
    url:canonical,
    category:'Impulse Response para contrabaixo',
    keywords:`IR para baixo, IR contrabaixo, IR Tank-B, IR Cuvave, ${name} IR, impulse response contrabaixo`,
    offers:{
      '@type':'Offer',
      url:canonical,
      priceCurrency:'BRL',
      price:price.toFixed(2),
      availability:'https://schema.org/InStock',
      itemCondition:'https://schema.org/NewCondition',
      seller:{'@type':'Organization',name:'TB-BASS IR',url:canonicalBase,logo:`${canonicalBase}/logo.png`}
    }
  };
  const breadcrumb = {
    '@context':'https://schema.org','@type':'BreadcrumbList',
    itemListElement:[
      {'@type':'ListItem',position:1,name:'TB-BASS IR',item:`${canonicalBase}/`},
      {'@type':'ListItem',position:2,name:'IR para baixo',item:`${canonicalBase}/ir-para-baixo/`},
      {'@type':'ListItem',position:3,name:`${name} IR`,item:canonical}
    ]
  };
  const audio = existsPublic(p.audio)
    ? `<h2>Ouça o timbre</h2><audio class="media" controls preload="metadata" src="${html(p.audio)}">Seu navegador não suporta áudio HTML5.</audio>`
    : '';
  return `<!doctype html>
<html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${html(seoTitle)}</title>
<meta name="description" content="${html(metaDesc)}">
<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="product"><meta property="og:locale" content="pt_BR">
<meta property="og:site_name" content="TB-BASS IR"><meta property="og:title" content="${html(seoTitle)}">
<meta property="og:description" content="${html(metaDesc)}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${imageUrl}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/logo.png">
${ga4Tag}
<script type="application/ld+json">${JSON.stringify(schema)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumb)}</script>
<style>${baseCss}</style>
</head><body>
<div class="wrap">
${headerCartHtml}
<nav class="crumbs" aria-label="Navegação"><a href="/">Início</a> / <a href="/ir-para-baixo/">IR para baixo</a> / ${html(name)}</nav>
<main>
<section class="hero">
<div><span class="eyebrow">IR PARA CONTRABAIXO • DOWNLOAD DIGITAL</span>
<h1>${html(name)} IR</h1>
<p class="lead">${html(p.desc)}</p>
<p>Impulse Response (IR) para contrabaixo criado para levar o caráter deste timbre à sua pedaleira ou IR loader compatível.</p>
<div class="price">${money(price)}</div>
<div class="actions"><a class="btn primary" data-tb-checkout data-product-id="${html(slug)}" href="${html(p.link)}" target="_blank" rel="noopener nofollow">Comprar agora</a><button type="button" class="btn secondary add-to-cart-btn" data-cart-ir-id="${html(slug)}">+ Adicionar ao carrinho</button><a class="btn secondary" href="/">Ver todos os timbres</a></div>
</div>
<div class="visual"><img src="${imagePath}" alt="${html(name)} usado como referência visual do ${html(name)} IR" width="1280" height="720"></div>
</section>
<section class="section"><h2>IR para baixo pronto para pedaleiras compatíveis</h2>
<p>${html(desc)}</p>
<div class="facts"><div class="fact"><b>Formatos</b><span>WAV 24-bit (44,1/48kHz), AM4Data (Tank-B) e NAM.</span></div><div class="fact"><b>Uso</b><span>Palco, estúdio, gravação e estudo.</span></div><div class="fact"><b>Entrega</b><span>IR (.WAV 24-bit) imediato; AM4Data e NAM liberados após 7 dias na Cakto.</span></div></div>
</section>
<section class="section"><h2>Compatibilidade com Pedaleiras e IR Loaders</h2><p>Compatível com pedaleiras e equipamentos que aceitam carregamento de Impulse Response em WAV 24-bit (44,1 kHz e 48 kHz), além de AM4Data para Tank-B e modelos neurais NAM. Funciona em M-Vave Tank-B, MK300, MK20, Cuvave Baby Bass, Mooer GE150 / GE200 / GE250 / GE300 (e Mooer Radar), Headrush, Hotone Ampero, Zoom B6 / MS-60B+, Line 6 (HX Stomp, Helix), Valeton GP-200, Boss GT-1000 / GT-1000CORE / GX-100 e plugins em DAW (Reaper, Pro Tools). Confirme no manual do seu equipamento se ele possui IR Loader.</p></section>
<section class="section"><h2>Para quem procura ${html(name)} IR para baixo</h2><p>O <strong>${html(name)} IR</strong> entrega a resposta sonora do catálogo (${html(p.desc)}) respeitando a dinâmica natural do seu instrumento, captadores, cordas e regulagem de ganho.</p><p>O pacote inclui WAV 24-bit (44,1 kHz e 48 kHz) com liberação imediata no e-mail e Área de Membros, além dos formatos AM4Data (Tank-B) e NAM liberados após 7 dias na Cakto.</p></section>
<section class="section"><h2>Como testar ${html(name)} IR no seu setup</h2><p>Comece com o EQ da pedaleira o mais neutro possível e ajuste o ganho para não clipar a entrada ou a saída. Carregue o IR, compare com o bypass no mesmo volume e ouça principalmente definição do grave, presença dos médios, ataque e brilho. Essa comparação em volume semelhante evita escolher apenas porque uma opção ficou mais alta.</p><p>Para palco ou gravação, teste também no sistema que você realmente usa: fones, interface, monitor ou PA. Se o grave ficar excessivo ou o ataque sumir, faça pequenos ajustes de EQ depois de escolher o IR. A compatibilidade final sempre deve ser confirmada no manual do seu IR Loader.</p></section>
${audio ? `<section class="section">${audio}</section>` : ''}
<section class="section"><h2>Como escolher seu IR de contrabaixo</h2><p>Compare as características de grave, médios e ataque com o timbre que você precisa e ouça o comparativo em vídeo na loja principal. Adicionando 2 ou mais IRs no carrinho o desconto progressivo é aplicado automaticamente.</p><div class="actions"><a class="btn secondary" href="/ir-para-baixo/">Entender como funciona o IR para baixo</a><a class="btn primary" href="/#produtos">Comparar todos os IRs</a><a class="btn secondary" href="${instagramProfile}" target="_blank" rel="noopener">Ver @silasmarinhobx no Instagram</a></div></section>
<p class="legal"><b>Aviso Legal:</b> Conteúdo 100% digital contendo arquivos nos formatos IR (.WAV 24-bit 44.1/48kHz), AM4Data (presets para Tank-B) e NAM (Neural Amp Modeler). Não comercializamos instrumentos musicais físicos. Os nomes e marcas de instrumentos citados identificam referências de timbre. TB-BASS IR é uma operação independente e não declara afiliação com fabricantes de instrumentos, salvo indicação expressa.</p>
</main><footer>© TB-BASS IR — Todos os direitos reservados.</footer>
</div>${cartDrawerHtml}</body></html>`;
}

const irDir = path.join(publicDir, 'ir');
fs.mkdirSync(irDir, {recursive:true});
for (const p of produtos) {
  const dir = path.join(irDir, p.irId);
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir, 'index.html'), productPage(p));
}

const hubCanonical = `${canonicalBase}/ir-para-baixo/`;
const hubTitle = 'IR para Baixo (Impulse Response) | TB-BASS IR';
const itemList = {
  '@context':'https://schema.org','@type':'ItemList',
  itemListElement:produtos.map((p,index)=>({
    '@type':'ListItem',position:index+1,name:`${displayName(p)} IR`,
    url:`${canonicalBase}/ir/${p.irId}/`
  }))
};
const faq = {
  '@context':'https://schema.org','@type':'FAQPage',
  mainEntity:[
    {'@type':'Question',name:'O que é IR para baixo?',acceptedAnswer:{'@type':'Answer',text:'É um Impulse Response usado em pedaleiras e IR loaders compatíveis para reproduzir características de timbre em um arquivo de resposta ao impulso.'}},
    {'@type':'Question',name:'Como instalar o IR na pedaleira Tank-B ou Cuvave?',acceptedAnswer:{'@type':'Answer',text:'Conecte a pedaleira ao celular via Bluetooth pelo aplicativo M-EFCS ou ao computador via USB pelo CubeSuite, e carregue o arquivo .WAV de 24-bit no slot de IR.'}},
    {'@type':'Question',name:'Qual formato dos IRs da TB-BASS IR?',acceptedAnswer:{'@type':'Answer',text:'Os arquivos são fornecidos em WAV 24-bit (44,1 kHz e 48 kHz), AM4Data para Tank-B e NAM (Neural Amp Modeler).'}},
    {'@type':'Question',name:'Como saber se minha pedaleira aceita IR?',acceptedAnswer:{'@type':'Answer',text:'Confira no manual se o equipamento possui IR Loader ou suporte a carregamento de Impulse Response em WAV.'}}
  ]
};

const cards = produtos.map(p => `<article class="card"><a class="card-link" href="/ir/${p.irId}/"><b>${html(displayName(p))} IR</b><span>${html(p.desc)} • ${money(currentPrice(p))}</span></a><button type="button" class="add-to-cart-btn" data-cart-ir-id="${html(p.irId)}">+ Adicionar ao carrinho</button></article>`).join('\n');
const hub = `<!doctype html>
<html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${hubTitle}</title>
<meta name="description" content="IR para baixo e contrabaixo em WAV 24-bit, AM4Data e NAM. Entenda como funciona o Impulse Response, confira compatibilidade e compare timbres TB-BASS IR.">
<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1">
<link rel="canonical" href="${hubCanonical}">
<meta property="og:type" content="website"><meta property="og:locale" content="pt_BR"><meta property="og:site_name" content="TB-BASS IR">
<meta property="og:title" content="${hubTitle}"><meta property="og:url" content="${hubCanonical}">
<meta property="og:image" content="${canonicalBase}/bg-hero.jpg"><meta name="twitter:card" content="summary_large_image"><link rel="icon" href="/logo.png">
${ga4Tag}
<script type="application/ld+json">${JSON.stringify(itemList)}</script><script type="application/ld+json">${JSON.stringify(faq)}</script><style>${baseCss}</style>
</head><body><div class="wrap">${headerCartHtml}<main>
<section class="hero"><div><span class="eyebrow">GUIA • IR PARA BAIXO</span><h1>IR para baixo: timbre de contrabaixo direto na pedaleira</h1><p class="lead">Impulse Response para contrabaixo é uma forma prática de levar características de timbre para equipamentos que aceitam IR Loader, sem depender de uma cadeia física completa em cada uso.</p><div class="actions"><a class="btn primary" href="#catalogo">Ver IRs disponíveis</a><a class="btn secondary" href="/#produtos">Ir para a loja</a></div></div><div class="visual"><img src="/bg-hero.jpg" alt="TB-BASS IR para baixo e contrabaixo" width="900" height="600"></div></section>
<section class="section"><h2>O que é um Impulse Response para contrabaixo?</h2><p>Um IR, abreviação de Impulse Response, é um arquivo que registra uma resposta sonora e pode ser carregado em equipamentos compatíveis. No universo do baixo, ele pode ser usado para aproximar características de um timbre de referência dentro de uma pedaleira, processador ou software que tenha suporte a IR.</p><p>Na prática, o objetivo não é transformar fisicamente um instrumento em outro. O IR trabalha como parte da cadeia de processamento e o resultado final também depende do seu baixo, captadores, cordas, técnica, ganho, equalização e restante do equipamento.</p></section>
<section class="section"><h2>Como usar IR no baixo</h2><p>Primeiro, confirme se sua pedaleira ou processador possui IR Loader. Depois, carregue o arquivo WAV na frequência de amostragem indicada pelo fabricante. Ajuste o nível de entrada e saída para evitar saturação indesejada e compare o resultado com o IR ligado e desligado. Pequenos ajustes de EQ podem ser necessários para casar o arquivo com seu instrumento e sistema.</p><p>Os IRs da TB-BASS IR são disponibilizados em WAV 24-bit (44,1 kHz e 48 kHz), AM4Data (Tank-B) e NAM (Neural Amp Modeler). Entre os equipamentos que oferecem suporte a IR estão M-Vave Tank-B, MK300, MK20, Cuvave Baby Bass, Mooer GE150 / GE200 / GE250 / GE300, Headrush, Hotone Ampero, Zoom B6, Boss GT-1000 / GT-1000CORE / GX-100, Line 6 e Valeton.</p></section>
<section class="section"><h2>Como escolher o IR certo</h2><p>Escolha pelo caráter que você quer acrescentar à cadeia: grave mais redondo, médios mais presentes, ataque rápido, brilho controlado, resposta hi-fi ou uma assinatura mais vintage. O catálogo abaixo separa cada IR em uma página própria, com descrição e acesso ao checkout. Na loja principal você também pode filtrar os 20 modelos por timbre, assistir ao comparativo em vídeo e montar seu kit no carrinho.</p><div class="actions"><a class="btn secondary" href="${instagramProfile}" target="_blank" rel="noopener">Ver @silasmarinhobx no Instagram</a></div></section>
<section class="section" id="catalogo"><h2>Catálogo de IR para baixo</h2><div class="grid">${cards}</div></section>
<section class="section"><h2>Dúvidas sobre IR para contrabaixo</h2><h3>O que é IR para baixo?</h3><p>É um Impulse Response usado em pedaleiras e IR loaders compatíveis para reproduzir características de timbre por meio de um arquivo de resposta ao impulso.</p><h3>Quais são os formatos?</h3><p>WAV 24-bit (44,1 kHz e 48 kHz), AM4Data (Tank-B) e NAM (Neural Amp Modeler).</p><h3>Minha pedaleira funciona?</h3><p>Procure no manual do equipamento por “IR Loader”, “Impulse Response” ou “carregamento de IR em WAV”. A compatibilidade depende do modelo e do formato aceito pelo fabricante.</p></section>
</main><footer>© TB-BASS IR — Todos os direitos reservados.</footer></div>${cartDrawerHtml}</body></html>`;
const hubDir = path.join(publicDir, 'ir-para-baixo');
fs.mkdirSync(hubDir, {recursive:true});
fs.writeFileSync(path.join(hubDir, 'index.html'), hub);

fs.writeFileSync(path.join(publicDir, 'robots.txt'),
`User-agent: *
Allow: /
Disallow: /L/
Disallow: /vault/
Disallow: /client.html
Sitemap: ${canonicalBase}/sitemap.xml
`);

const date = new Date().toISOString().slice(0,10);
const urls = [
  `${canonicalBase}/`,
  hubCanonical,
  `${canonicalBase}/como-instalar-ir-na-tank-b/`,
  `${canonicalBase}/politica-de-devolucao/`,
  `${canonicalBase}/politica-de-privacidade/`,
  `${canonicalBase}/termos-de-uso/`,
  ...produtos.map(p => `${canonicalBase}/ir/${p.irId}/`)
];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(url => `  <url><loc>${url}</loc><lastmod>${date}</lastmod></url>`).join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(publicDir, 'sitemap.xml'), sitemap);
console.log(`SEO gerado: ${produtos.length} páginas de IR + hub + robots.txt + sitemap.xml`);
