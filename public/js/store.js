/* ================== PREÇOS DINÂMICOS ================== */
const precosCakto = {
  "TrackPilot by TB-BASS IR": 49,

  "Bass Mods IR": 59,
  "Fender Ultra 2 IR": 59,
  "Fender 1978 IR": 79,
  "Music Man IR": 59,
  "G&L L-2500 Americano IR": 49,
  "Kubicki Ex Factor IR": 59,
  "Fender American Elite Jazz Bass 2018 IR": 49,
  "Fodera Elite DLX IR": 79,
  "MTD Kingston ZX IR": 69,
  "Sadowsky M5 IR": 69,
  "Sadowsky Metroline IR": 39,
  "Lakland SS44-75 IR": 69,
  "Sadowsky NYC IR": 69,
  "Fodera IR": 89,
  "Swing Guitars Jazz Deluxe IR": 89,
  "TRB JP2 IR": 69,
  "Mayones Jabba 5 IR": 99,
  "MTD 535-24 IR": 99,
  "Warwick Corvette IR": 79,
  "Ken Smith IR": 79
};

/* ================== PRODUTOS ================== */
const produtos = [
  {
    nome:"TrackPilot by TB-BASS IR",
    preco:49,
    link:"https://pay.cakto.com.br/p8ufknn_866145",
    desc:"Automação inteligente para REAPER criada para acelerar seu fluxo de trabalho. O TrackPilot organiza, adiciona e importa seus áudios diretamente nas tracks certas em poucos segundos. Após a compra, o acesso é enviado para o Gmail cadastrado na Cakto, com os arquivos disponibilizados via Google Drive para facilitar o download, a instalação e o uso.",
    cupom:null
  },
  {
    nome:"Fender Ultra 2 IR",
    badge:"🔥 Mais Vendido • #1",
    irId:"fender-ultra-2",
    preco:59,
    link:"https://pay.cakto.com.br/checkout/w3x2i3r_700686",
    desc:"Timbre limpo, quente e equilibrado.",
    audio:"/audio/fender-ultra-ii.mp3"
  },
  {
    nome:"Sadowsky Metroline IR",
    badge:"🔥 Mais Vendido • #2",
    irId:"sadowsky-metroline",
    preco:39,
    link:"https://pay.cakto.com.br/checkout/yaueq45_665688",
    desc:"Timbre clássico, suave e musical.",
    audio:"/audio/sadowsky-metroline.mp3"
  },
  {
    nome:"TRB JP2 IR",
    badge:"🔥 Mais Vendido • #3",
    irId:"trb-jp2",
    preco:69,
    link:"https://pay.cakto.com.br/checkout/ebr74qa_733818",
    desc:"Assinatura japonesa moderna. Grave firme, ataque rápido e equilíbrio perfeito para palco e estúdio.",
    audio:"/audio/trb-jp2.mp3"
  },
  {
    nome:"Sadowsky M5 IR",
    badge:"🔥 Mais Vendido • #4",
    irId:"sadowsky-m5",
    preco:69,
    link:"https://pay.cakto.com.br/checkout/36243of_698406",
    desc:"Grave cheio, médios polidos e definição premium.",
    audio:"/audio/sadowsky-m5.mp3"
  },
  {
    nome:"Bass Mods IR",
    badge:"🔥 Mais Vendido • #5",
    irId:"bass-mods",
    preco:59,
    link:"https://pay.cakto.com.br/checkout/rtuwa88_720263",
    desc:"Grave definido, ataque rápido e presença moderna.",
    audio:"/audio/bass-mods.mp3"
  },
  {
    nome:"MTD 535-24 IR",
    irId:"mtd",
    preco:99,
    link:"https://pay.cakto.com.br/checkout/3bgf2sv_735157",
    desc:"Boutique luthier com dinâmica extrema e médios orgânicos.",
    audio:"/audio/mtd-535-24.mp3"
  },
  {
    nome:"Music Man IR",
    irId:"music-man",
    preco:59,
    link:"https://pay.cakto.com.br/checkout/n9ji2mm_700692",
    desc:"Punch agressivo, slap estalado e presença absurda.",
    audio:"/audio/music-man.mp3"
  },
  {
    nome:"Fodera IR",
    irId:"fodera",
    preco:89,
    link:"https://pay.cakto.com.br/checkout/8pw23r3_733800",
    desc:"Referência absoluta em boutique bass. Grave profundo, médios tridimensionais e definição de estúdio.",
    audio:"/audio/fodera.mp3"
  },
  {
    nome:"Fender 1978 IR",
    irId:"fender-1978",
    preco:79,
    link:"https://pay.cakto.com.br/checkout/32m3hrx_1077776",
    desc:"Vintage de verdade: grave redondo e cheio, médios orgânicos e aquele brilho antigo que encaixa perfeito na mix — ideal pra groove, rock, funk e worship.",
    audio:"/audio/fender-1978.mp3"
  },
  {
    nome:"G&L L-2500 Americano IR",
    irId:"gl-l2500",
    preco:49,
    link:"https://pay.cakto.com.br/checkout/egu872s_1077783",
    desc:"Americano com punch e presença: graves firmes, médios agressivos e definição absurda — perfeito pra slap, rock e som moderno sem embolar.",
    audio:"/audio/gl-l2500.mp3"
  },
  {
    nome:"Kubicki Ex Factor IR",
    irId:"kubicki-ex-factor",
    preco:59,
    link:"https://pay.cakto.com.br/checkout/ne4seso_1078181",
    desc:"Ataque definido, médios presentes e resposta articulada com personalidade moderna."
  },
  {
    nome:"Fender American Elite Jazz Bass 2018 IR",
    irId:"fender-american-elite-2018",
    preco:49,
    link:"https://pay.cakto.com.br/checkout/3di9mhb_1078183",
    desc:"Jazz Bass moderno com grave firme, médios detalhados e brilho controlado."
  },
  {
    nome:"Fodera Elite DLX IR",
    irId:"fodera-elite-dlx",
    preco:79,
    link:"https://pay.cakto.com.br/checkout/3ef9fp4_1078184",
    desc:"Boutique de alta definição com graves profundos, médios tridimensionais e resposta refinada."
  },
  {
    nome:"MTD Kingston ZX IR",
    irId:"mtd-kingston-zx",
    preco:69,
    link:"https://pay.cakto.com.br/checkout/u8x66qx_1078185",
    desc:"Resposta moderna com graves firmes, médios vivos e ataque rápido para palco e estúdio."
  },
  {
    nome:"Lakland SS44-75 IR",
    irId:"lakland-ss44-75",
    preco:69,
    link:"https://pay.cakto.com.br/checkout/wgonjnx_723722",
    desc:"Boutique americano com punch absurdo, slap cristalino e médios vivos.",
    audio:"/audio/lakland-sl-44-75.mp3"
  },
  {
    nome:"Sadowsky NYC IR",
    irId:"sadowsky-nyc",
    preco:69,
    link:"https://pay.cakto.com.br/checkout/3k2ofxi_750123",
    desc:"Flagship nova-iorquino com graves profundos e brilho cristalino.",
    audio:"/audio/sadowsky-nyc.mp3"
  },
  {
    nome:"Swing Guitars Jazz Deluxe IR",
    irId:"swing",
    preco:89,
    link:"https://pay.cakto.com.br/checkout/3ff2d5r_750130",
    desc:"Timbre vintage com personalidade. Graves macios, médios encorpados e dinâmica musical perfeita para grooves, jazz, soul e bases orgânicas.",
    audio:"/audio/swing-guitars-jazz-deluxe.mp3"
  },
  {
    nome:"Mayones Jabba 5 IR",
    irId:"mayones",
    preco:99,
    link:"https://pay.cakto.com.br/checkout/388nbge_735148",
    desc:"Flagship europeu com profundidade e definição profissional.",
    audio:"/audio/mayones-jabba-5.mp3"
  },
  {
    nome:"Warwick Corvette IR",
    irId:"warwick-corvette",
    preco:79,
    link:"https://pay.cakto.com.br/checkout/3frq3qm_719724",
    desc:"Médio encorpado e ataque metálico.",
    audio:"/audio/warwick-corvette.mp3"
  },
  {
    nome:"Ken Smith IR",
    irId:"ken-smith",
    preco:79,
    link:"https://pay.cakto.com.br/checkout/zy8esjf_719715",
    desc:"Resposta hi-fi, ultra definição e sustain perfeito.",
    audio:"/audio/ken-smith.mp3"
  }
];

const grid = document.getElementById("produtos");

/* ================== HELPERS ================== */
function toNumberOrNull(v){
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function formatBRL(n){
  return `R$ ${n.toFixed(2).replace(".",",")}`;
}

function isTrackPilotName(nome){
  return nome === "TrackPilot by TB-BASS IR";
}

function isTrackPilotCampaignPage(){
  try{
    const params = new URLSearchParams(window.location.search);
    const produto = (params.get("produto") || "").toLowerCase().trim();
    const campanha = (params.get("campanha") || "").toLowerCase().trim();
    const path = (window.location.pathname || "").toLowerCase();

    return (
      produto === "trackpilot" ||
      campanha === "trackpilot" ||
      path === "/trackpilot" ||
      path === "/trackpilot/"
    );
  }catch(e){
    return false;
  }
}

function getVisibleProducts(){
  if(isTrackPilotCampaignPage()) return produtos.filter(p => isTrackPilotName(p.nome));
  return produtos.filter(p => !isTrackPilotName(p.nome));
}

function trackTrackPilotCheckoutEvent(eventName){
  const product = produtos.find(p => isTrackPilotName(p.nome));
  const price = product ? toNumberOrNull(precosCakto[product.nome] ?? product.preco) : 49;

  if(typeof gtag === "function"){
    gtag("event", eventName, {
      item_id: "trackpilot-by-tb-bass-ir",
      item_name: "TrackPilot Agente",
      currency: "BRL",
      price: price,
      value: price,
      source: isTrackPilotCampaignPage() ? "trackpilot_campaign" : "store_grid",
      items: [{
        item_id: "trackpilot-by-tb-bass-ir",
        item_name: "TrackPilot Agente",
        currency: "BRL",
        price: price
      }]
    });
  }

  if(typeof fbq === "function"){
    if(eventName === "trackpilot_checkout_modal_open"){
      fbq("track", "InitiateCheckout", {
        content_name: "TrackPilot Agente",
        content_ids: ["trackpilot-by-tb-bass-ir"],
        content_type: "product",
        currency: "BRL",
        value: price
      });
    }

    if(eventName === "trackpilot_checkout_confirm"){
      fbq("track", "Lead", {
        content_name: "TrackPilot Agente",
        content_ids: ["trackpilot-by-tb-bass-ir"],
        content_type: "product",
        currency: "BRL",
        value: price
      });
    }
  }
}

function confirmTrackPilotCheckout(link, itemId){
  openTrackPilotCheckoutModal(link, itemId);
}

function openTrackPilotCheckoutModal(link, itemId){
  let modal = document.getElementById("trackpilotCheckoutModal");

  if(!modal){
    modal = document.createElement("div");
    modal.id = "trackpilotCheckoutModal";
    modal.className = "trackpilot-checkout-modal";
    modal.innerHTML = `
      <div class="trackpilot-checkout-backdrop" data-trackpilot-close="1"></div>
      <div class="trackpilot-checkout-card" role="dialog" aria-modal="true" aria-labelledby="trackpilotCheckoutTitle">
        <div class="trackpilot-checkout-badge">Compra segura</div>
        <h3 id="trackpilotCheckoutTitle">Confirmar TrackPilot Agente</h3>
        <p class="trackpilot-checkout-main">
          Você está indo para o checkout do <strong>TrackPilot by TB-BASS IR</strong>.
        </p>
        <div class="trackpilot-checkout-note">
          <strong>Importante:</strong> este produto é uma automação para <strong>REAPER</strong>.
          Ele não é um pacote de IR, timbre ou impulse response.
        </div>
        <div class="trackpilot-checkout-actions">
          <button type="button" class="trackpilot-checkout-secondary" data-trackpilot-close="1">Voltar</button>
          <button type="button" class="trackpilot-checkout-primary">Ir para checkout seguro</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    modal.addEventListener("click", (ev)=>{
      if(ev.target.closest("[data-trackpilot-close]")){
        closeTrackPilotCheckoutModal();
      }
    });
  }

  const primary = modal.querySelector(".trackpilot-checkout-primary");
  if(primary){
    primary.onclick = ()=>{
      trackTrackPilotCheckoutEvent("trackpilot_checkout_confirm");
      closeTrackPilotCheckoutModal();
      openTrackedCheckout(link, itemId || "trackpilot-by-tb-bass-ir");
    };
  }

  trackTrackPilotCheckoutEvent("trackpilot_checkout_modal_open");
  modal.classList.add("open");
  document.body.classList.add("trackpilot-modal-open");
}

function closeTrackPilotCheckoutModal(){
  const modal = document.getElementById("trackpilotCheckoutModal");
  if(modal){
    modal.classList.remove("open");
  }
  document.body.classList.remove("trackpilot-modal-open");
}

function getBuyButtonLabel(nome){
  return isTrackPilotName(nome) ? "Comprar TrackPilot Agente" : "Comprar agora";
}

function getDisplayProductName(p){
  if(isTrackPilotName(p.nome)){
    return "TrackPilot Agente";
  }
  return p.nome;
}


function applyTrackPilotCampaignHeader(){
  if(!isTrackPilotCampaignPage()) return;

  const conversionHero = document.getElementById("conversionHero");
  if(conversionHero){
    const kicker = conversionHero.querySelector(".conversion-kicker");
    const title = conversionHero.querySelector("h1");
    const copy = conversionHero.querySelector(".conversion-copy");
    const primary = conversionHero.querySelector(".conversion-primary");
    const secondary = conversionHero.querySelector(".conversion-secondary");
    if(kicker) kicker.textContent = "TRACKPILOT • AUTOMAÇÃO PARA REAPER";
    if(title) title.textContent = "Automação inteligente para REAPER";
    if(copy) copy.textContent = "Organize, adicione e importe seus áudios nas tracks certas em poucos segundos.";
    if(primary){ primary.textContent = "Conhecer TrackPilot"; primary.setAttribute("href", "#produtos"); }
    if(secondary) secondary.style.display = "none";
  }

  ["conversionTrust", "toneNavigator", "kit-vitrine"].forEach(id=>{
    const el = document.getElementById(id);
    if(el) el.style.display = "none";
  });
  const salesVideo = document.querySelector(".tb-sales-video");
  if(salesVideo) salesVideo.style.display = "none";
  document.title = "TrackPilot Agente | TB-BASS IR";
}

function applyTrackPilotCampaignFAQ(){
  if(!isTrackPilotCampaignPage()) return;

  const headings = Array.from(document.querySelectorAll("h2, h3"));
  const faqTitle = headings.find(el =>
    (el.textContent || "").trim().toLowerCase().includes("dúvidas frequentes") ||
    (el.textContent || "").trim().toLowerCase().includes("duvidas frequentes")
  );

  if(!faqTitle) return;

  const faqBox = faqTitle.parentElement;
  if(!faqBox) return;

  faqTitle.textContent = "Dúvidas sobre o TrackPilot";

  const details = Array.from(faqBox.querySelectorAll("details"));
  if(!details.length) return;

  const faqItems = [
    {
      q: "O que é o TrackPilot Agente?",
      a: "É uma automação para REAPER criada para acelerar seu fluxo de trabalho, organizando, adicionando e importando seus áudios nas tracks certas em poucos segundos."
    },
    {
      q: "Preciso usar REAPER?",
      a: "Sim. O TrackPilot foi criado para trabalhar com REAPER. Antes de comprar, confirme que você usa ou pretende usar o REAPER no seu fluxo de gravação, edição ou produção."
    },
    {
      q: "O TrackPilot é um produto de timbre?",
      a: "Não. O TrackPilot é uma automação para REAPER. Os pacotes de IR e timbres ficam separados na loja completa."
    },
    {
      q: "Como recebo o acesso após a compra?",
      a: "Após a compra, o acesso é enviado para o Gmail cadastrado na Cakto, com os arquivos disponibilizados via Google Drive para facilitar o download, instalação e uso."
    },
    {
      q: "Posso conhecer os pacotes de IR também?",
      a: "Sim. Nesta página existe o botão “Conhecer pacotes de IR”, que leva para a loja completa com os timbres e pacotes de IR para baixo."
    }
  ];

  details.forEach((detail, index) => {
    const item = faqItems[index];
    if(!item){
      detail.style.display = "none";
      return;
    }

    detail.style.display = "";
    detail.open = index === 0;
    detail.innerHTML = `<summary>${item.q}</summary><p>${item.a}</p>`;
  });
}

function getPriceSuffix(nome){
  return isTrackPilotName(nome) ? " no primeiro mês" : "";
}

function getPriceNote(nome, oldPrice, newPrice){
  if(!isTrackPilotName(nome)) return "";
  if(oldPrice == null || newPrice == null) return "";
  if(newPrice >= oldPrice) return "";
  return `<div class="price-note">Depois ${formatBRL(oldPrice)} / mês</div>`;
}

function getDiscountText(nome, pct){
  return isTrackPilotName(nome) ? `${pct}% OFF no 1º mês` : `${pct}% OFF`;
}

/* ================== CSS EXTRA ================== */
(function ensureExtraCSS(){
  if(document.getElementById("extraStoreCSS")) return;

  const css = document.createElement("style");
  css.id = "extraStoreCSS";
  css.innerHTML = `
    .price-wrap{display:flex;flex-direction:column;gap:6px;margin-top:0}
    .price-line{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between}
    .price-old{opacity:.68;text-decoration:line-through;font-size:13px}
    .price-new{font-family:var(--font-display, inherit);font-weight:900;font-size:1.78rem;letter-spacing:-0.025em}
    .price-note{font-size:13px;opacity:.82;font-weight:700}
    .badge-off{
      font-family:var(--font-mono, inherit);
      font-weight:800;font-size:11px;
      padding:3px 9px;border-radius:6px;
      background:rgba(34,197,94,.16);
      color:#4ade80;
      border:1px solid rgba(34,197,94,.38);
    }

    .product-seo-link{color:inherit;text-decoration:none}
    .product-seo-link:hover{color:inherit;text-decoration:underline;text-decoration-color:rgba(255,154,60,.72)}

    .coupon-badge{
      margin:10px auto 12px;
      display:inline-block;
      padding:7px 14px;
      border-radius:999px;
      font-weight:900;
      font-size:13px;
      letter-spacing:1px;
      color:#000;
      background:linear-gradient(135deg,#ffdf8a,#d4af37,#ffbf3c);
      box-shadow:0 0 22px rgba(212,175,55,.45);
    }

    .trackpilot-feature{
      grid-column:1 / -1;
      min-height:320px;
      border-radius:28px;
      padding:42px;
      background:
        radial-gradient(circle at 18% 30%, rgba(0,140,255,.22), transparent 34%),
        radial-gradient(circle at 82% 28%, rgba(255,122,0,.25), transparent 34%),
        linear-gradient(135deg, rgba(255,122,0,.24), rgba(0,0,0,.82)),
        rgba(0,0,0,.78);
      border:1px solid rgba(255,122,0,.75);
      box-shadow:
        0 0 45px rgba(255,122,0,.32),
        inset 0 0 40px rgba(255,122,0,.08);
      position:relative;
      display:flex;
      flex-direction:column;
      align-items:center;
      justify-content:center;
      overflow:hidden;
    }

    .trackpilot-feature::before{
      content:"NOVO";
      position:absolute;
      top:24px;
      right:28px;
      background:linear-gradient(135deg,#ff9a3c,#ff7a00);
      color:#000;
      font-weight:900;
      font-size:13px;
      padding:7px 14px;
      border-radius:999px;
      box-shadow:0 0 24px rgba(255,122,0,.65);
    }

    .trackpilot-feature::after{
      content:"";
      position:absolute;
      left:8%;
      right:8%;
      bottom:26px;
      height:2px;
      background:linear-gradient(90deg, transparent, rgba(0,150,255,.85), rgba(255,122,0,.85), transparent);
      opacity:.85;
    }

    .trackpilot-feature h3{
      color:#ff9a3c;
      font-size:38px;
      margin-bottom:14px;
      text-shadow:0 0 28px rgba(255,122,0,.45);
    }

    .trackpilot-feature p{
      font-size:22px;
      max-width:760px;
      line-height:1.25;
      margin-left:auto;
      margin-right:auto;
    }

    .trackpilot-feature .buy-btn{
      margin:10px 8px;
      transform:scale(1.04);
    }

    .trackpilot-feature .price-new{
      font-size:28px;
    }

    .trackpilot-feature .price-note{
      font-size:15px;
    }

    .trackpilot-more-products{
      grid-column:1 / -1;
      max-width:760px;
      margin:8px auto 34px;
      padding:22px 24px;
      border-radius:22px;
      text-align:center;
      background:rgba(0,0,0,.42);
      border:1px solid rgba(255,138,31,.32);
      box-shadow:0 18px 42px rgba(0,0,0,.35);
    }

    .trackpilot-more-products h3{
      margin:0 0 8px;
      color:#ff9f36;
      font-size:22px;
      font-weight:900;
    }

    .trackpilot-more-products p{
      max-width:560px;
      margin:0 auto 16px;
      opacity:.88;
      line-height:1.45;
    }

    .trackpilot-store-link{
      display:inline-flex;
      align-items:center;
      justify-content:center;
      min-height:38px;
      padding:10px 18px;
      border-radius:999px;
      border:1px solid rgba(255,159,54,.55);
      background:rgba(255,159,54,.14);
      color:#fff;
      font-weight:900;
      text-decoration:none;
      box-shadow:0 0 22px rgba(255,138,31,.18);
      transition:transform .18s ease, background .18s ease, box-shadow .18s ease;
    }

    .trackpilot-store-link:hover{
      transform:translateY(-1px);
      background:rgba(255,159,54,.24);
      box-shadow:0 0 28px rgba(255,138,31,.28);
    }

    body.trackpilot-modal-open{
      overflow:hidden;
    }

    .trackpilot-checkout-modal{
      position:fixed;
      inset:0;
      z-index:9999999;
      display:none;
      align-items:center;
      justify-content:center;
      padding:20px;
    }

    .trackpilot-checkout-modal.open{
      display:flex;
    }

    .trackpilot-checkout-backdrop{
      position:absolute;
      inset:0;
      background:rgba(0,0,0,.74);
      backdrop-filter:blur(8px);
    }

    .trackpilot-checkout-card{
      position:relative;
      width:min(440px,92vw);
      border-radius:26px;
      padding:26px 22px 22px;
      text-align:center;
      color:#fff;
      background:
        radial-gradient(circle at 20% 0%, rgba(255,154,60,.22), transparent 36%),
        linear-gradient(145deg, rgba(28,18,10,.98), rgba(6,6,6,.98));
      border:1px solid rgba(255,154,60,.42);
      box-shadow:0 28px 90px rgba(0,0,0,.82), 0 0 42px rgba(255,122,0,.18);
    }

    .trackpilot-checkout-badge{
      display:inline-flex;
      margin-bottom:12px;
      padding:6px 12px;
      border-radius:999px;
      color:#16100a;
      background:linear-gradient(135deg,#ffd08a,#ff8a1f);
      font-size:12px;
      font-weight:900;
      letter-spacing:.04em;
      text-transform:uppercase;
    }

    .trackpilot-checkout-card h3{
      margin:0 0 12px;
      color:#ff9f36;
      font-size:25px;
      font-weight:950;
    }

    .trackpilot-checkout-main{
      margin:0 auto 14px;
      max-width:360px;
      line-height:1.45;
      opacity:.94;
    }

    .trackpilot-checkout-note{
      margin:14px auto 20px;
      padding:14px;
      border-radius:18px;
      background:rgba(255,154,60,.09);
      border:1px solid rgba(255,154,60,.24);
      line-height:1.45;
      text-align:left;
      font-size:14px;
    }

    .trackpilot-checkout-actions{
      display:flex;
      gap:10px;
      justify-content:center;
      flex-wrap:wrap;
    }

    .trackpilot-checkout-primary,
    .trackpilot-checkout-secondary{
      min-height:42px;
      border:0;
      border-radius:999px;
      padding:11px 16px;
      font-weight:900;
      cursor:pointer;
    }

    .trackpilot-checkout-primary{
      color:#140900;
      background:linear-gradient(135deg,#ffb45f,#ff7a00);
      box-shadow:0 0 26px rgba(255,122,0,.34);
    }

    .trackpilot-checkout-secondary{
      color:#fff;
      background:rgba(255,255,255,.11);
      border:1px solid rgba(255,255,255,.16);
    }

    @media (max-width:520px){
      .trackpilot-checkout-card{
        padding:24px 18px 20px;
      }
      .trackpilot-checkout-card h3{
        font-size:22px;
      }
      .trackpilot-checkout-actions{
        flex-direction:column-reverse;
      }
      .trackpilot-checkout-primary,
      .trackpilot-checkout-secondary{
        width:100%;
      }
    }


    #irTestModal{position:fixed;inset:0;display:none;z-index:999999}
    #irTestModal.open{display:block}
    #irTestModal .ir-backdrop{position:absolute;inset:0;background:rgba(0,0,0,.76)}
    #irTestModal .ir-card{
      position:absolute;
      left:50%;
      top:50%;
      transform:translate(-50%,-50%);
      width:min(620px,92vw);
      background:rgba(12,10,8,.96);
      border:1px solid rgba(255,154,60,.35);
      border-radius:24px;
      padding:24px;
      box-shadow:0 30px 90px rgba(0,0,0,.85);
      text-align:left;
    }
    #irTestModal h3{color:#ff9a3c;margin:0 42px 10px 0}
    #irTestModal p{line-height:1.45;opacity:.9}
    #irTestModal .ir-close{
      position:absolute;
      right:14px;
      top:12px;
      width:38px;
      height:38px;
      border:none;
      border-radius:12px;
      color:#fff;
      background:rgba(255,255,255,.12);
      cursor:pointer;
      font-size:18px;
    }
    #irTestModal .ir-version-box{
      display:flex;
      flex-direction:column;
      gap:10px;
      margin:14px 0 12px;
    }
    #irTestModal .ir-version-option{
      display:flex;
      gap:10px;
      align-items:flex-start;
      padding:12px;
      border-radius:16px;
      border:1px solid rgba(255,255,255,.14);
      background:rgba(255,255,255,.06);
      cursor:pointer;
    }
    #irTestModal .ir-version-option input{
      margin-top:3px;
      accent-color:#ff9a3c;
    }
    #irTestModal .ir-version-option b{
      display:block;
      color:#fff;
      margin-bottom:4px;
    }
    #irTestModal .ir-version-option small{
      display:block;
      opacity:.74;
      line-height:1.35;
    }

    #irTestModal .ir-guidance{
      margin:12px 0 12px;
      padding:12px 14px;
      border-radius:16px;
      background:rgba(255,154,60,.08);
      border:1px solid rgba(255,154,60,.22);
      font-size:13px;
      line-height:1.45;
      color:#fff;
      opacity:.9;
    }
    #irTestModal .ir-guidance b{
      color:#ffbf7a;
    }

    #irTestModal .ir-file-picker{
      width:100%;
      display:flex;
      gap:10px;
      align-items:center;
      padding:12px;
      border-radius:14px;
      background:rgba(255,255,255,.08);
      border:1px solid rgba(255,255,255,.16);
      box-sizing:border-box;
      margin:10px 0;
    }
    #irTestModal .ir-file-btn{
      border:none;
      border-radius:10px;
      padding:10px 14px;
      background:rgba(255,255,255,.18);
      color:#fff;
      font-weight:800;
      cursor:pointer;
      white-space:nowrap;
    }
    #irTestModal .ir-file-name{
      font-size:13px;
      opacity:.82;
      overflow:hidden;
      text-overflow:ellipsis;
      white-space:nowrap;
    }

    #irTestModal .ir-file{
      width:100%;
      padding:14px;
      border-radius:14px;
      background:rgba(255,255,255,.08);
      border:1px solid rgba(255,255,255,.16);
      color:#fff;
      box-sizing:border-box;
      margin:10px 0;
    }
    #irTestModal .ir-generate{
      width:100%;
      margin-top:12px;
      border:none;
      border-radius:16px;
      padding:15px 22px;
      background:linear-gradient(135deg,#ff9a3c,#ff7a00);
      color:#000;
      font-weight:900;
      cursor:pointer;
    }
    #irTestModal .ir-generate:disabled{opacity:.55;cursor:not-allowed}
    #irTestModal .ir-status{
      margin-top:12px;
      font-size:14px;
      opacity:.86;
      min-height:20px;
    }
    #irTestModal audio{
      width:100%;
      margin-top:14px;
      display:none;
    }
    #irTestModal .ir-privacy{
      font-size:13px;
      opacity:.72;
      margin-top:12px;
    }

    @media (max-width:768px){
      .trackpilot-feature{
        grid-column:span 1;
        min-height:300px;
        padding:32px 22px;
      }

      .trackpilot-feature h3{
        font-size:26px;
      }

      .trackpilot-feature p{
        font-size:17px;
      }

      .trackpilot-feature::before{
        top:16px;
        right:16px;
      }
    }
  `;
  document.head.appendChild(css);
})();

/* ================== MODAL ÚNICO DE TESTE GRÁTIS NO WHATSAPP ================== */


/* ================== TESTE DE TIMBRE COM CLOUD RUN ================== */
const TB_BASS_PREVIEW_API = "https://tb-bass-ir-preview-5sieyq2o4a-uc.a.run.app";

async function fetchIRPreviewWithTimeout(form, timeoutMs){
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 180000);

  try{
    const response = await fetch(`${TB_BASS_PREVIEW_API}/api/preview`, {
      method: "POST",
      body: form,
      signal: controller.signal,
      cache: "no-store"
    });

    const rawText = await response.text();
    let data = null;

    try{
      data = rawText ? JSON.parse(rawText) : {};
    }catch(jsonErr){
      throw new Error("O servidor respondeu em formato inesperado. Tente novamente ou envie outro WAV.");
    }

    if(!response.ok || !data.ok){
      throw new Error(data.error || `Falha ao gerar prévia no servidor (${response.status}).`);
    }

    return data;
  }catch(err){
    if(err && err.name === "AbortError"){
      throw new Error("O envio demorou demais no navegador. Use um áudio menor ou uma conexão Wi-Fi estável e tente novamente.");
    }

    const message = String((err && err.message) || err || "");
    if(message === "Load failed" || message === "Failed to fetch" || message.includes("NetworkError")){
      throw new Error("O navegador interrompeu o envio do áudio. No iPhone, salve o arquivo localmente em Arquivos, use Wi-Fi e tente um WAV/MP3 menor.");
    }

    throw err;
  }finally{
    clearTimeout(timer);
  }
}


function ensureIRTestModal(){
  if(document.getElementById("irTestModal")) return;

  const modal = document.createElement("div");
  modal.id = "irTestModal";
  modal.innerHTML = `
    <div class="ir-backdrop"></div>
    <div class="ir-card" role="dialog" aria-modal="true">
      <button class="ir-close" aria-label="Fechar">✕</button>
      <h3>Teste este IR com seu próprio baixo</h3>
      <p id="irTestProduct">Selecione um produto para testar.</p>

      <div class="ir-version-box">
        <label class="ir-version-option">
          <input type="radio" name="irTestVersion" value="immediate" checked>
          <span>
            <b>Versão que recebo na hora</b>
            <small>É o timbre entregue imediatamente após a compra.</small>
          </span>
        </label>

        <label class="ir-version-option">
          <input type="radio" name="irTestVersion" value="updated-7-days">
          <span>
            <b>Versão melhorada de 7 dias A</b>
            <small>Primeira opção atual de 7 dias para comparar no mesmo MTD.</small>
          </span>
        </label>

        <label class="ir-version-option ir-version-option-mtd-b">
          <input type="radio" name="irTestVersion" value="updated-7-days-b">
          <span>
            <b>Versão melhorada de 7 dias B</b>
            <small>Segunda opção atual de 7 dias para comparar no mesmo MTD.</small>
          </span>
        </label>
      </div>

      <div class="ir-guidance">
        <b>Para um teste fiel:</b> envie um áudio seco do baixo, gravado direto na interface ou placa de som,
        sem caixa, sem amp, sem compressor, sem efeitos e sem som ambiente.<br>
        Não grave pelo celular. Selecione um arquivo de áudio seco já gravado. Áudio com ruído, eco ou ambiência altera o resultado do timbre.<br>
        Cordas novas ou semi-novas fazem muita diferença. Cordas muito velhas podem deixar o som apagado,
        sem brilho e sem definição.
      </div>

            <div class="ir-file-picker">
        <button id="irChooseFileBtn" class="ir-file-btn" type="button">Escolher arquivo pelo gerenciador</button>
        <span id="irChosenFileName" class="ir-file-name">Nenhum arquivo escolhido</span>
      </div>
      <input id="irTestFile" type="file" accept="audio/wav,audio/x-wav,audio/mpeg,audio/mp4,audio/aiff,.wav,.mp3,.m4a,.aif,.aiff" style="display:none">
      <button id="irTestGenerate" class="ir-generate">Gerar prévia fiel de 10s</button>
      <div id="irTestStatus" class="ir-status"></div>
      <audio id="irTestPlayer" controls playsinline></audio>
      <div class="ir-privacy">
        O áudio original é usado apenas para gerar a prévia e é apagado após o processamento.
        Os IRs ficam protegidos no servidor.
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.dataset.version = "immediate";

  modal.querySelectorAll('input[name="irTestVersion"]').forEach(input => {
    input.addEventListener("change", () => {
      modal.dataset.version = input.value;

      const status = document.getElementById("irTestStatus");
      const player = document.getElementById("irTestPlayer");
      const fileInput = document.getElementById("irTestFile");
      const generateBtn = document.getElementById("irTestGenerate");

      if(player){
        player.pause();
        player.removeAttribute("src");
        player.style.display = "none";
        player.load();
      }

      if(status){
        const versionMessages = {
          "immediate": "Versão que recebe na hora selecionada.",
          "updated-7-days": "Versão melhorada de 7 dias A selecionada.",
          "updated-7-days-b": "Versão melhorada de 7 dias B selecionada."
        };
        status.textContent = versionMessages[input.value] || "Versão selecionada.";
      }

      if((modal._selectedIRTestFile || fileInput?.files?.[0]) && generateBtn && !generateBtn.disabled){
        status.textContent += " Gerando nova prévia automaticamente...";
        setTimeout(() => generateBtn.click(), 120);
      }else if(status){
        status.textContent += " Escolha um áudio para gerar a prévia.";
      }
    });
  });

  modal.querySelectorAll(".ir-version-option").forEach(label => {
    label.addEventListener("click", () => {
      const input = label.querySelector('input[name="irTestVersion"]');
      if(input && !input.checked){
        input.checked = true;
        input.dispatchEvent(new Event("change", { bubbles:true }));
      }
    });
  });

  modal._selectedIRTestFile = null;

  const chooseFileBtn = document.getElementById("irChooseFileBtn");
  const hiddenFileInput = document.getElementById("irTestFile");
  const chosenFileName = document.getElementById("irChosenFileName");

  function isAllowedIRAudioFile(file){
    const allowedAudioExts = [".wav", ".mp3", ".m4a", ".aif", ".aiff"];
    const fileName = (file?.name || "").toLowerCase();
    return allowedAudioExts.some(ext => fileName.endsWith(ext));
  }

  function setChosenIRFile(file){
    if(file && !isAllowedIRAudioFile(file)){
      modal._selectedIRTestFile = null;

      if(hiddenFileInput){
        hiddenFileInput.value = "";
      }

      if(chosenFileName){
        chosenFileName.textContent = "Nenhum arquivo escolhido";
      }

      alert("Escolha um arquivo de áudio seco em WAV, MP3, M4A, AIF ou AIFF. Fotos, vídeos e imagens não são aceitos.");
      return false;
    }

    modal._selectedIRTestFile = file || null;

    if(chosenFileName){
      chosenFileName.textContent = file ? file.name : "Nenhum arquivo escolhido";
    }

    return true;
  }

  if(chooseFileBtn && hiddenFileInput){
    chooseFileBtn.addEventListener("click", async () => {
      try{
        if(window.showOpenFilePicker){
          const handles = await window.showOpenFilePicker({
            multiple:false,
            excludeAcceptAllOption:false
          });

          if(handles && handles[0]){
            const file = await handles[0].getFile();
            hiddenFileInput.value = "";
            if(setChosenIRFile(file)){
              return;
            }
          }
        }
      }catch(err){
        if(err && err.name === "AbortError") return;
        console.warn("Falha no seletor nativo de arquivos, usando fallback.", err);
      }

      hiddenFileInput.click();
    });

    hiddenFileInput.addEventListener("change", () => {
      const file = hiddenFileInput.files && hiddenFileInput.files[0];
      setChosenIRFile(file || null);
    });
  }

  const close = () => {
    modal.classList.remove("open");
    const player = document.getElementById("irTestPlayer");
    if(player){
      player.pause();
      player.removeAttribute("src");
      player.style.display = "none";
    }
  };

  modal.querySelector(".ir-backdrop").addEventListener("click", close);
  modal.querySelector(".ir-close").addEventListener("click", close);

  document.getElementById("irTestGenerate").addEventListener("click", async () => {
    const fileInput = document.getElementById("irTestFile");
    const status = document.getElementById("irTestStatus");
    const player = document.getElementById("irTestPlayer");
    const btn = document.getElementById("irTestGenerate");
    const product = modal.dataset.product;

    try{
      const file = modal._selectedIRTestFile || (fileInput.files && fileInput.files[0]);

      if(!file){
        alert("Escolha um áudio seco do baixo primeiro.");
        return;
      }

      if(!isAllowedIRAudioFile(file)){
        alert("Escolha um arquivo de áudio seco em WAV, MP3, M4A, AIF ou AIFF. Fotos, vídeos e imagens não são aceitos.");
        return;
      }

      if(file.size > 40 * 1024 * 1024){
        alert("Arquivo muito grande. Use um áudio menor que 40 MB.");
        return;
      }

      const selectedVersion = modal.dataset.version || "immediate";
      const versionLabels = {
        "immediate": "versão que recebe na hora",
        "updated-7-days": "versão melhorada de 7 dias A",
        "updated-7-days-b": "versão melhorada de 7 dias B"
      };
      const selectedVersionLabel = versionLabels[selectedVersion] || "versão selecionada";

      btn.disabled = true;
      btn.textContent = "Processando...";
      status.textContent = `Enviando áudio e aplicando a ${selectedVersionLabel} no servidor...`;
      player.style.display = "none";

      const form = new FormData();
      form.append("product", product);
      form.append("version", selectedVersion);
      form.append("audio", file);

      const data = await fetchIRPreviewWithTimeout(form, 180000);

      player.src = TB_BASS_PREVIEW_API + data.preview_url + "?t=" + Date.now();
      player.style.display = "block";
      status.textContent = `Prévia fiel pronta: 10 segundos, 100% wet, sem dry misturado. Versão: ${data.version_label || selectedVersionLabel}.`;

      const analyticsProduct = getAnalyticsProductById(product);
      trackGA4ProductEvent("custom_ir_preview_generated", analyticsProduct, {
        ir_version: selectedVersion,
        ir_version_label: data.version_label || selectedVersionLabel
      });
    }catch(err){
      console.error(err);
      status.textContent = "Erro: " + err.message;
      alert("Não consegui gerar a prévia: " + err.message);
    }finally{
      btn.disabled = false;
      btn.textContent = "Gerar prévia fiel de 10s";
    }
  });
}

function ensureIRWhatsAppTestDialog(){
  let dialog = document.getElementById("irWhatsAppTestDialog");
  if(!dialog){
    dialog = document.createElement("dialog");
    dialog.id = "irWhatsAppTestDialog";
    dialog.className = "tb-wa-test-dialog";
    dialog.setAttribute("closedby", "any");
    dialog.setAttribute("aria-labelledby", "irWaModalTitle");
    dialog.innerHTML = `
      <div class="tb-wa-test-head">
        <div>
          <span class="tb-wa-test-kicker">Teste Gratuito no WhatsApp</span>
          <h2 id="irWaModalTitle">Enviar áudio do seu baixo</h2>
        </div>
        <button type="button" id="irWaCloseBtn" class="tb-wa-test-close" autofocus aria-label="Fechar janela de teste">✕</button>
      </div>
      <div class="tb-wa-test-body">
        <p class="tb-wa-test-selected">IR selecionado: <strong id="irWaProductName">TB-BASS IR</strong></p>
        <div class="tb-wa-test-alert">
          <strong>Importante:</strong> no WhatsApp, toque no clipe 📎 → <strong>Documento</strong> e selecione o arquivo WAV/gravação seca do seu baixo. Não envie como áudio/mídia, para preservar a qualidade original.
        </div>
        <div class="tb-wa-test-msg-box">
          <span class="tb-wa-test-msg-label">Mensagem pré-preenchida com seu IR:</span>
          <p id="irWaMessageText" class="tb-wa-test-msg-text"></p>
          <button type="button" id="irWaCopyBtn" class="tb-wa-copy-btn">Copiar mensagem com o nome do IR</button>
        </div>
        <a id="irWaDirectLink" class="tb-whatsapp-direct tb-wa-go-btn" href="https://wa.me/message/3QND546Y75L3M1" target="_blank" rel="noopener noreferrer">Abrir WhatsApp e enviar áudio</a>
      </div>
    `;
    document.body.appendChild(dialog);
  }

  if(!dialog.dataset.bound){
    dialog.dataset.bound = "1";
    const closeBtn = dialog.querySelector("#irWaCloseBtn");
    const copyBtn = dialog.querySelector("#irWaCopyBtn");
    const goBtn = dialog.querySelector("#irWaDirectLink");
    const msgEl = dialog.querySelector("#irWaMessageText");

    if(closeBtn){
      closeBtn.addEventListener("click", () => dialog.close());
    }
    dialog.addEventListener("close", () => {
      dialog.returnValue = "";
      if(copyBtn) copyBtn.textContent = "Copiar mensagem com o nome do IR";
    });
    if(!("closedBy" in HTMLDialogElement.prototype)){
      const isOutside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (e) => { pressedOutside = isOutside(e); });
      dialog.addEventListener("pointerup", (e) => {
        if(pressedOutside && isOutside(e)) dialog.close();
      });
    }
    if(copyBtn && msgEl){
      copyBtn.addEventListener("click", async () => {
        try{
          if(navigator.clipboard && navigator.clipboard.writeText){
            await navigator.clipboard.writeText(msgEl.textContent || "");
          }
          copyBtn.textContent = "✓ Mensagem copiada!";
        }catch(_){
          copyBtn.textContent = "Selecione e copie a mensagem acima";
        }
      });
    }
    if(goBtn && msgEl){
      goBtn.addEventListener("click", () => {
        try{
          if(navigator.clipboard && navigator.clipboard.writeText){
            navigator.clipboard.writeText(msgEl.textContent || "").catch(()=>{});
          }
        }catch(_){}
        const pid = dialog.dataset.productId || "";
        const analyticsProduct = getAnalyticsProductById(pid);
        trackGA4ProductEvent("ir_test_whatsapp_open", analyticsProduct, {
          support_contact: "whatsapp_business"
        });
        trackGA4ProductEvent("generate_lead", analyticsProduct, {
          support_contact: "whatsapp_business",
          method: "whatsapp"
        });
      });
    }
  }
  return dialog;
}

function openIRTestSupport(productId, productName){
  const dialog = ensureIRWhatsAppTestDialog();
  const cleanName = String(productName || "").trim();
  const hasSpecificIR = Boolean(productId && cleanName);

  dialog.dataset.productId = productId || "";
  dialog.dataset.productName = cleanName || "Catálogo TB-BASS IR";

  const productEl = dialog.querySelector("#irWaProductName");
  const msgEl = dialog.querySelector("#irWaMessageText");
  const copyBtn = dialog.querySelector("#irWaCopyBtn");

  if(productEl){
    productEl.textContent = hasSpecificIR ? cleanName : "Escolha qualquer IR do catálogo no WhatsApp";
  }
  if(msgEl){
    msgEl.textContent = hasSpecificIR
      ? `Olá! Quero testar grátis o IR ${cleanName} enviando o áudio seco do meu baixo como Documento.`
      : "Olá! Quero testar grátis os IRs TB-BASS IR enviando o áudio seco do meu baixo como Documento.";
  }
  if(copyBtn){
    copyBtn.textContent = "Copiar mensagem com o nome do IR";
  }

  const analyticsProduct = getAnalyticsProductById(productId);
  trackGA4ProductEvent("ir_test_modal_open", analyticsProduct, {
    support_contact: "whatsapp_business"
  });

  if(!dialog.open && typeof dialog.showModal === "function"){
    dialog.showModal();
  }else if(!dialog.open){
    dialog.setAttribute("open", "");
  }
}

if(typeof window !== "undefined"){
  window.openIRTestSupport = openIRTestSupport;
}

const RECALIBRATED_VIDEO_POSTER = "/videos/ir/poster.jpg";
let cardVideoSwitchToken = 0;
let activeCardVideoIrId = "";

function getRecalibratedVideoUrl(productOrId){
  const irId = typeof productOrId === "string" ? productOrId : (productOrId && productOrId.irId);
  return irId ? `/videos/ir/${encodeURIComponent(irId)}.mp4` : "";
}

function getRecalibratedVideoProducts(){
  if(typeof produtos === "undefined" || !Array.isArray(produtos)){
    return [];
  }
  return produtos.filter((item)=>Boolean(item && item.irId));
}

function extractCardVideoMeta(irId, product){
  const cardEl = document.querySelector(`#produtos .card[data-item-id="${irId}"]`);
  const title = (product ? getDisplayProductName(product) : "")
    || cardEl?.querySelector("h3")?.textContent?.trim()
    || irId;
  const rawTone = (typeof toneProfileForProduct === "function" && product?.nome)
    ? toneProfileForProduct(product.nome)
    : "";
  const toneEntry = (rawTone && typeof TONE_PROFILE_LABELS !== "undefined")
    ? TONE_PROFILE_LABELS[rawTone]
    : "";
  const fallbackTone = typeof toneEntry === "string"
    ? toneEntry
    : (toneEntry && typeof toneEntry === "object" && (toneEntry.label || toneEntry.title || toneEntry.name))
      || (typeof rawTone === "string" && rawTone)
      || "Recalibrado Studio";
  const toneLabel = cardEl?.querySelector(".tb-tone-tag")?.textContent?.trim() || fallbackTone;
  const descEl = Array.from(cardEl?.querySelectorAll("p") || []).find(
    (node)=>!node.closest('[class*="price"], [class*="preco"]')
  );
  const desc = (product && (product.desc || product.descricao || product.resumo))
    || descEl?.textContent?.trim()
    || "";
  const domPrice = cardEl?.querySelector('[class*="price"], [class*="preco"], .valor')?.textContent?.replace(/\s+/g, " ").trim() || "";
  const rawCakto = typeof precosCakto !== "undefined" ? precosCakto?.[irId] : null;
  const numericPrice = toNumberOrNull(product?.preco ?? product?.price ?? rawCakto?.price ?? rawCakto?.preco);
  const priceText = domPrice || (numericPrice !== null ? formatBRL(numericPrice) : "");
  return { cardEl, title, toneLabel, desc, priceText };
}

function syncCardVideoCartButton(cartBtn, irId){
  if(!cartBtn) return;
  const cardCartBtn = irId ? document.querySelector(`#produtos .card[data-item-id="${irId}"] .add-to-cart-btn`) : null;
  const isAdded = Boolean(cardCartBtn && cardCartBtn.classList.contains("is-added"));
  cartBtn.classList.toggle("is-added", isAdded);
  cartBtn.textContent = isAdded ? "✓ No carrinho (ver)" : "+ Adicionar ao carrinho";
  cartBtn.disabled = !cardCartBtn;
}

function bindCardVideoModalEvents(dlg){
  const player = dlg.querySelector("#tbCardVideoPlayer");
  const selectEl = dlg.querySelector("#tbCardVideoSelect");
  const prevBtn = dlg.querySelector("#tbVideoPrevBtn");
  const nextBtn = dlg.querySelector("#tbVideoNextBtn");
  const closeBtn = dlg.querySelector("#tbVideoModalClose");
  const buyBtn = dlg.querySelector("#tbVideoModalBuyBtn");
  const cartBtn = dlg.querySelector("#tbVideoModalCartBtn");

  const stepProduct = (delta)=>{
    const items = getRecalibratedVideoProducts();
    if(!items.length) return;
    const idx = Math.max(0, items.findIndex((item)=>item.irId === activeCardVideoIrId));
    const nextItem = items[(idx + delta + items.length) % items.length];
    if(nextItem) loadCardVideoProduct(nextItem.irId, { resetTime: false, forceAutoplay: false });
  };

  closeBtn?.addEventListener("click", ()=>dlg.close());
  dlg.addEventListener("click", (ev)=>{ if(ev.target === dlg) dlg.close(); });
  dlg.addEventListener("close", ()=>{
    cardVideoSwitchToken++;
    if(player && !player.paused) player.pause();
  });
  player?.addEventListener("play", ()=>{
    const feedback = document.getElementById("tbFeedbackVideo");
    const sales = document.getElementById("tbSalesVideo");
    if(feedback && !feedback.paused) feedback.pause();
    if(sales && !sales.paused) sales.pause();
  });
  selectEl?.addEventListener("change", ()=>{
    if(selectEl.value) loadCardVideoProduct(selectEl.value, { resetTime: false, forceAutoplay: false });
  });
  prevBtn?.addEventListener("click", ()=>stepProduct(-1));
  nextBtn?.addEventListener("click", ()=>stepProduct(1));
  buyBtn?.addEventListener("click", ()=>{
    if(!activeCardVideoIrId) return;
    const cardBuy = document.querySelector(`#produtos .card[data-item-id="${activeCardVideoIrId}"] .buy-btn`);
    if(cardBuy){
      cardBuy.click();
      return;
    }
    const product = getAnalyticsProductById(activeCardVideoIrId);
    if(product && product.link) openTrackedCheckout(product.link, activeCardVideoIrId);
  });
  cartBtn?.addEventListener("click", ()=>{
    if(!activeCardVideoIrId) return;
    const cardCart = document.querySelector(`#produtos .card[data-item-id="${activeCardVideoIrId}"] .add-to-cart-btn`);
    if(!cardCart) return;
    if(cardCart.classList.contains("is-added")){
      dlg.close();
      cardCart.click();
      return;
    }
    cardCart.click();
    syncCardVideoCartButton(cartBtn, activeCardVideoIrId);
    requestAnimationFrame(()=>syncCardVideoCartButton(cartBtn, activeCardVideoIrId));
  });
}

function buildCardVideoOptionsMarkup(items){
  return items.map((item)=>{
    const label = getDisplayProductName(item).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
    return `<option value="${item.irId}">${label}</option>`;
  }).join("");
}

function ensureCardVideoDialog(){
  let dlg = document.getElementById("tbCardVideoDialog");
  if(dlg) return dlg;
  dlg = document.createElement("dialog");
  dlg.id = "tbCardVideoDialog";
  dlg.className = "tb-video-dialog";
  dlg.setAttribute("closedby", "any");
  dlg.setAttribute("aria-labelledby", "tbVideoModalTitle");
  const optionsHtml = buildCardVideoOptionsMarkup(getRecalibratedVideoProducts());
  dlg.innerHTML = `<div class="tb-video-dialog-grid"><div class="tb-video-dialog-stage"><video id="tbCardVideoPlayer" controls playsinline preload="none" poster="${RECALIBRATED_VIDEO_POSTER}" width="720" height="1280"></video></div><div class="tb-video-dialog-info"><div class="tb-video-dialog-head"><span class="tb-video-dialog-kicker">TIMBRE RECALIBRADO • 10S</span><button type="button" id="tbVideoModalClose" class="tb-video-dialog-close" aria-label="Fechar vídeo" autofocus>✕</button></div><div class="tb-video-dialog-title-wrap"><span id="tbVideoModalTone" class="tb-tone-tag"></span><h2 id="tbVideoModalTitle"></h2></div><p id="tbVideoModalDesc" class="tb-video-dialog-desc"></p><div class="tb-video-compare-box"><div class="tb-video-compare-top"><span>Comparar timbres no mesmo groove</span><span id="tbVideoModalCounter"></span></div><select id="tbCardVideoSelect" class="tb-video-select" aria-label="Selecionar outro IR para comparar no vídeo">${optionsHtml}</select><div class="tb-video-nav-row"><button type="button" id="tbVideoPrevBtn" class="tb-video-nav-btn">← Anterior</button><button type="button" id="tbVideoNextBtn" class="tb-video-nav-btn">Próximo →</button></div><p class="tb-video-compare-hint">Trocar mantém o exato segundo do groove para comparação direta.</p></div><div class="tb-video-dialog-actions"><div id="tbVideoModalPrice" class="tb-video-dialog-price"></div><button type="button" id="tbVideoModalBuyBtn" class="tb-video-dialog-buy">Comprar agora</button><button type="button" id="tbVideoModalCartBtn" class="tb-video-dialog-cart">+ Adicionar ao carrinho</button></div></div></div>`;
  document.body.appendChild(dlg);
  bindCardVideoModalEvents(dlg);
  return dlg;
}

function loadCardVideoProduct(irId, options){
  const opts = options || {};
  const items = getRecalibratedVideoProducts();
  const idx = items.findIndex((item)=>item.irId === irId);
  const product = (idx >= 0 ? items[idx] : getAnalyticsProductById(irId)) || null;
  if(!product || !product.irId) return;
  const dlg = ensureCardVideoDialog();
  const player = dlg.querySelector("#tbCardVideoPlayer");
  if(!player) return;

  const wasEnded = Boolean(player.ended || (player.duration > 0 && player.currentTime >= player.duration - 0.15));
  const resumeTime = (opts.resetTime || wasEnded) ? 0 : (Number.isFinite(player.currentTime) ? player.currentTime : 0);
  const shouldPlay = Boolean(opts.forceAutoplay || wasEnded || (!player.paused && !player.ended));

  activeCardVideoIrId = product.irId;
  const meta = extractCardVideoMeta(product.irId, product);
  dlg.querySelector("#tbVideoModalTitle").textContent = meta.title;
  dlg.querySelector("#tbVideoModalTone").textContent = meta.toneLabel;
  dlg.querySelector("#tbVideoModalDesc").textContent = meta.desc;
  dlg.querySelector("#tbVideoModalPrice").textContent = meta.priceText;
  dlg.querySelector("#tbVideoModalCounter").textContent = items.length ? `${Math.max(1, idx + 1)} / ${items.length}` : "";
  const selectEl = dlg.querySelector("#tbCardVideoSelect");
  if(selectEl) selectEl.value = product.irId;
  syncCardVideoCartButton(dlg.querySelector("#tbVideoModalCartBtn"), product.irId);

  const token = ++cardVideoSwitchToken;
  const targetSrc = getRecalibratedVideoUrl(product);
  const syncPlayback = ()=>{
    if(token !== cardVideoSwitchToken) return;
    if(resumeTime > 0 && (!player.duration || resumeTime < player.duration)){
      try{ player.currentTime = resumeTime; }catch{}
    }
    if(shouldPlay){
      const p = player.play();
      if(p && typeof p.catch === "function") p.catch(()=>{});
    }
  };
  if(player.getAttribute("src") !== targetSrc){
    player.pause();
    player.setAttribute("src", targetSrc);
    player.load();
    player.addEventListener("loadedmetadata", syncPlayback, { once: true });
  } else {
    syncPlayback();
  }
}

function openCardVideoModal(irId){
  if(!irId) return;
  const dlg = ensureCardVideoDialog();
  if(!dlg.open){
    if(typeof dlg.showModal === "function"){
      dlg.showModal();
    } else {
      dlg.setAttribute("open", "");
    }
  }
  loadCardVideoProduct(irId, { resetTime: true, forceAutoplay: true });
}

if(typeof window !== "undefined"){
  window.openCardVideoModal = openCardVideoModal;
}

function openIRTest(productId, productName){
  ensureIRTestModal();

  const modal = document.getElementById("irTestModal");
  modal.dataset.product = productId;
  modal.dataset.productName = productName;
  modal.dataset.version = "immediate";

  document.getElementById("irTestProduct").innerHTML =
    `<b>${productName}</b><br>Envie um áudio seco do baixo para ouvir este IR aplicado em uma prévia de 10 segundos.`;

  document.getElementById("irTestFile").value = "";
  document.getElementById("irTestStatus").textContent = "";
  modal._selectedIRTestFile = null;
  const chosenFileName = document.getElementById("irChosenFileName");
  if(chosenFileName) chosenFileName.textContent = "Nenhum arquivo escolhido";

  const mtdBOption = modal.querySelector(".ir-version-option-mtd-b");
  if(mtdBOption){
    mtdBOption.style.display = productId === "mtd" ? "" : "none";
  }

  const immediateOption = modal.querySelector('input[name="irTestVersion"][value="immediate"]');
  if(immediateOption) immediateOption.checked = true;

  const player = document.getElementById("irTestPlayer");
  player.pause();
  player.removeAttribute("src");
  player.style.display = "none";
  player.load();

  modal.classList.add("open");

  trackGA4ProductEvent("custom_ir_preview_open", getAnalyticsProductById(productId), {
    ir_version: "immediate"
  });
}


/* ================== GA4 PRODUTO ================== */
function getAnalyticsItemId(p){
  return p.id || p.irId || String(p.nome || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g,"")
    .replace(/[^a-z0-9]+/g,"-")
    .replace(/^-+|-+$/g,"");
}

function getAnalyticsProductById(itemId){
  return produtos.find(p => getAnalyticsItemId(p) === itemId) || null;
}

function getAnalyticsItem(p){
  const price = toNumberOrNull(precosCakto[p.nome] ?? p.preco);
  const item = {
    item_id: getAnalyticsItemId(p),
    item_name: p.nome,
    currency: "BRL"
  };

  if(price != null){
    item.price = price;
  }

  return item;
}

function setGA4LastProductContext(p, source = "product_interaction"){
  if(!p || typeof window === "undefined") return null;
  const item = getAnalyticsItem(p);
  const payload = {
    item_id: item.item_id,
    item_name: item.item_name,
    currency: "BRL",
    items: [item],
    source
  };
  if(item.price != null){
    payload.price = item.price;
    payload.value = item.price;
  }
  window.tbBassLastGA4ProductPayload = payload;
  return payload;
}

function tpSafeIdPart(value){
  return String(value || "item")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";
}

function tpRandomId(){
  if(window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

function getTpSessionId(){
  const key = "tb_bass_tp_session_id";
  try{
    let current = localStorage.getItem(key);
    if(!current){
      current = "tps_" + tpRandomId();
      localStorage.setItem(key, current);
    }
    return current;
  }catch(_){
    if(!window.__tbBassTpSessionId) window.__tbBassTpSessionId = "tps_" + tpRandomId();
    return window.__tbBassTpSessionId;
  }
}

const TB_GA4_MEASUREMENT_ID = "G-FNRVG1V5MC";

function cacheTbBassGa4Identifiers(){
  if(typeof window === "undefined" || typeof gtag !== "function") return;
  window.__tbBassGA4Ids = window.__tbBassGA4Ids || {};
  gtag("get", TB_GA4_MEASUREMENT_ID, "client_id", value => {
    if(value) window.__tbBassGA4Ids.client_id = String(value);
  });
  gtag("get", TB_GA4_MEASUREMENT_ID, "session_id", value => {
    if(value) window.__tbBassGA4Ids.session_id = String(value);
  });
}

cacheTbBassGa4Identifiers();

const TRACKED_AD_PARAM_KEYS = ["gclid", "gbraid", "wbraid", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

function persistAdClickParams(){
  if(typeof window === "undefined") return;
  try{
    const p = new URLSearchParams(window.location.search || "");
    TRACKED_AD_PARAM_KEYS.forEach((key)=>{
      const value = p.get(key);
      if(value) sessionStorage.setItem("tb_" + key, value);
    });
  }catch(_){}
}

persistAdClickParams();

function createTpClickId(p){
  const itemId = p ? getAnalyticsItemId(p) : "item";
  return "tpc_" + tpSafeIdPart(itemId) + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function getStoredTrackingParam(pageParams, key){
  const direct = pageParams.get(key);
  if(direct) return direct;
  try{
    return (typeof sessionStorage !== "undefined" && sessionStorage.getItem("tb_" + key)) || "";
  }catch(_){
    return "";
  }
}

function buildTrackedCheckoutUrl(link, p, clickId, sessionId){
  let url;
  try{ url = new URL(link, window.location.href); }
  catch(_){ return link; }
  const pageParams = new URLSearchParams(window.location.search || "");
  ["utm_source", "utm_medium", "utm_campaign", "gclid", "gbraid", "wbraid"].forEach((key)=>{
    const value = getStoredTrackingParam(pageParams, key);
    if(value && !url.searchParams.get(key)) url.searchParams.set(key, value);
  });
  if(!url.searchParams.get("utm_source")) url.searchParams.set("utm_source", "site");
  url.searchParams.set("sck", clickId);
  url.searchParams.set("utm_content", getStoredTrackingParam(pageParams, "utm_content") || clickId);
  url.searchParams.set("utm_term", getStoredTrackingParam(pageParams, "utm_term") || sessionId);
  url.searchParams.set("tp_product_id", p ? getAnalyticsItemId(p) : "");
  const gaIds = window.__tbBassGA4Ids || {};
  if(gaIds.client_id) url.searchParams.set("ga_client_id", gaIds.client_id);
  if(gaIds.session_id) url.searchParams.set("ga_session_id", gaIds.session_id);
  return url.toString();
}

function sendTrackPilotClickRecord(p, clickId, sessionId, checkoutUrl){
  const item = p ? getAnalyticsItem(p) : null;
  const payload = {
    tp_click_id: clickId,
    tp_session_id: sessionId,
    item_id: item ? item.item_id : "",
    item_name: item ? item.item_name : "",
    price: item && item.price != null ? item.price : null,
    checkout_url: checkoutUrl,
    page_url: window.location.href,
    referrer: document.referrer || "",
    user_agent: navigator.userAgent || "",
    created_at_iso: new Date().toISOString()
  };
  try{
    const query = new URLSearchParams();
    Object.keys(payload).forEach((key)=>{
      const value = payload[key];
      if(value !== null && value !== undefined && value !== "") query.set(key, String(value));
    });
    const pixel = new Image();
    pixel.src = "https://tb-bass-license-api-179614473145.southamerica-east1.run.app/public/trackpilot-click?" + query.toString();
    const body = JSON.stringify(payload);
    if(navigator.sendBeacon){
      const blob = new Blob([body], {type:"application/json"});
      navigator.sendBeacon("https://tb-bass-license-api-179614473145.southamerica-east1.run.app/public/trackpilot-click", blob);
      return;
    }
    fetch("https://tb-bass-license-api-179614473145.southamerica-east1.run.app/public/trackpilot-click", {
      method:"POST",
      headers:{"content-type":"application/json"},
      body,
      keepalive:true
    }).catch(()=>{});
  }catch(_){ }
}

function openTrackedCheckout(link, itemId){
  const p = getAnalyticsProductById(itemId) || produtos.find(prod => prod.link === link) || null;
  const sessionId = getTpSessionId();
  const clickId = createTpClickId(p);
  const trackedUrl = buildTrackedCheckoutUrl(link, p, clickId, sessionId);
  const gaIds = (typeof window !== "undefined" && window.__tbBassGA4Ids) || {};
  if(p && typeof gtag === "function"){
    const checkoutPayload = {
      tp_click_id: clickId,
      tp_session_id: sessionId,
      checkout_url: trackedUrl,
      source: "checkout_redirect",
      ...(gaIds.session_id ? { session_id: Number(gaIds.session_id) || gaIds.session_id } : {})
    };
    trackGA4ProductEvent("begin_checkout", p, checkoutPayload);
    trackGA4ProductEvent("trackpilot_checkout_redirect", p, checkoutPayload);
    if(!isTrackPilotName(p.nome)){
      trackGA4ProductEvent("trackpilot_checkout_modal_open", p, checkoutPayload);
      trackGA4ProductEvent("trackpilot_checkout_confirm", p, checkoutPayload);
    }
  }else if(typeof gtag === "function"){
    gtag("event", "begin_checkout", { currency: "BRL", source: "checkout_redirect" });
  }
  if(typeof gtag === "function"){
    const item = p ? getAnalyticsItem(p) : null;
    gtag("event", "conversion", {
      send_to: "AW-18480330357/mrlxCK6h3b8dEPXsjexE",
      value: item && item.price != null ? item.price : 1.0,
      currency: "BRL"
    });
  }
  if(p && !isTrackPilotName(p.nome) && typeof fbq === "function"){
    const item = getAnalyticsItem(p);
    fbq("track", "InitiateCheckout", {
      content_name: item.item_name,
      content_ids: [item.item_id],
      content_type: "product",
      currency: "BRL",
      value: item && item.price != null ? item.price : 1.0
    });
  }
  sendTrackPilotClickRecord(p, clickId, sessionId, trackedUrl);
  window.open(trackedUrl, "_blank");
}


if(typeof window !== "undefined"){
  window.getTBBassLastGA4ProductPayload = function(extra = {}){
    return {
      ...(window.tbBassLastGA4ProductPayload || {}),
      ...extra
    };
  };
}

function trackGA4ProductEvent(eventName, p, extra = {}){
  if(typeof gtag !== "function" || !p) return;

  setGA4LastProductContext(p, extra.source || eventName);
  const item = getAnalyticsItem(p);
  const payload = {
    item_id: item.item_id,
    item_name: item.item_name,
    currency: "BRL",
    items: [item],
    ...extra
  };

  if(item.price != null){
    payload.price = item.price;
    payload.value = item.price;
  }

  gtag("event", eventName, payload);
}

const viewedGA4ProductIds = new Set();
let ga4ProductViewObserver = null;

function trackGA4ProductViewOnce(p, source = "store_grid"){
  if(!p) return;
  const itemId = getAnalyticsItemId(p);
  if(!itemId || viewedGA4ProductIds.has(itemId)) return;
  viewedGA4ProductIds.add(itemId);
  setGA4LastProductContext(p, source);
  trackGA4ProductEvent("view_item", p, { source });
}

function observeGA4ProductCardView(card, p){
  if(!card || !p) return;
  if(typeof IntersectionObserver !== "function"){
    trackGA4ProductViewOnce(p, "store_grid_no_intersection_observer");
    return;
  }
  if(!ga4ProductViewObserver){
    ga4ProductViewObserver = new IntersectionObserver((entries)=>{
      entries.forEach((entry)=>{
        if(!entry.isIntersecting) return;
        const itemId = entry.target?.dataset?.itemId || "";
        const product = getAnalyticsProductById(itemId);
        trackGA4ProductViewOnce(product, "store_grid_visible");
        ga4ProductViewObserver.unobserve(entry.target);
      });
    }, { threshold: 0.45 });
  }
  ga4ProductViewObserver.observe(card);
}

const TONE_PROFILE_LABELS = {
  vintage: "Vintage",
  modern: "Moderno",
  hifi: "Hi-Fi",
  punch: "Punch / Slap"
};

function toneProfileForProduct(nome){
  const value = String(nome || "").toLowerCase();
  if(/fender 1978|sadowsky metroline|lakland|swing/.test(value)) return "vintage";
  if(/fodera|ken smith|mtd 535|fender american elite/.test(value)) return "hifi";
  if(/music man|g&l|l-2500|warwick|kubicki/.test(value)) return "punch";
  return "modern";
}

function normalizeCatalogText(value){
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function applyCatalogFilters(){
  if(isTrackPilotCampaignPage()) return;
  const activeBtn = document.querySelector("[data-tone-filter][aria-pressed='true']");
  const filter = activeBtn?.dataset?.toneFilter || "all";
  const searchInput = document.getElementById("catalogSearch");
  const query = normalizeCatalogText(searchInput?.value || "");
  const cards = Array.from(document.querySelectorAll("#produtos [data-tone-profile]"));
  let visibleCount = 0;

  cards.forEach(card=>{
    const matchesTone = filter === "all" || card.dataset.toneProfile === filter;
    const searchable = normalizeCatalogText(
      `${card.dataset.itemName || ""} ${card.querySelector("p")?.textContent || ""}`
    );
    const matchesQuery = !query || searchable.includes(query);
    const visible = matchesTone && matchesQuery;
    card.hidden = !visible;
    if(visible) visibleCount++;
  });

  const countEl = document.getElementById("catalogCount");
  if(countEl && cards.length){
    countEl.textContent = visibleCount === cards.length
      ? `Mostrando todos os ${cards.length} IRs disponíveis`
      : `Exibindo ${visibleCount} de ${cards.length} IRs`;
  }

  const emptyEl = document.getElementById("catalogEmptyState");
  if(emptyEl){
    emptyEl.hidden = visibleCount > 0;
  }
}

function wireToneNavigator(){
  const buttons = Array.from(document.querySelectorAll("[data-tone-filter]"));
  const searchInput = document.getElementById("catalogSearch");
  const resetBtn = document.getElementById("catalogEmptyReset");
  if(!buttons.length || isTrackPilotCampaignPage()) return;

  buttons.forEach(button=>button.addEventListener("click",()=>{
    buttons.forEach(item=>item.setAttribute("aria-pressed", item === button ? "true" : "false"));
    applyCatalogFilters();
  }));

  if(searchInput){
    searchInput.addEventListener("input", applyCatalogFilters);
  }

  if(resetBtn){
    resetBtn.addEventListener("click", ()=>{
      if(searchInput) searchInput.value = "";
      buttons.forEach(item=>item.setAttribute("aria-pressed", item.dataset.toneFilter === "all" ? "true" : "false"));
      applyCatalogFilters();
      if(searchInput) searchInput.focus();
    });
  }

  applyCatalogFilters();
}

/* ================== RENDER ================== */
if(grid){
  applyTrackPilotCampaignHeader();
  applyTrackPilotCampaignFAQ();

  grid.innerHTML = "";

  getVisibleProducts().forEach(p=>{
    const card = document.createElement("div");
    card.className = isTrackPilotName(p.nome)
      ? "card trackpilot-feature"
      : "card tb-product-card";
    if(p.irId){
      card.id = `card-${p.irId}`;
    }
    if(!isTrackPilotName(p.nome)){
      card.setAttribute("data-tone-profile", toneProfileForProduct(p.nome));
    }

    const precoFinal = toNumberOrNull(precosCakto[p.nome] ?? p.preco);
    const analyticsItem = getAnalyticsItem(p);
    card.dataset.itemId = analyticsItem.item_id;
    card.dataset.itemName = analyticsItem.item_name;
    if(analyticsItem.price != null){
      card.dataset.price = String(analyticsItem.price);
    }

    const showBuy = p.showBuy !== false;
    const priceSuffix = getPriceSuffix(p.nome);
    const productSeoHref = p.irId ? `/ir/${p.irId}/` : "";
    const productHeading = productSeoHref
      ? `<h3><a class="product-seo-link" href="${productSeoHref}">${getDisplayProductName(p)}</a></h3>`
      : `<h3>${getDisplayProductName(p)}</h3>`;
    const toneKey = !isTrackPilotName(p.nome) ? toneProfileForProduct(p.nome) : "";
    const toneLabel = toneKey ? (TONE_PROFILE_LABELS[toneKey] || "") : "";

    let html = `
      <div class="tb-card-body">
        ${(p.badge || toneLabel) ? `<div class="tb-card-top-row">
          ${p.badge ? `<div class="badge-bestseller">${p.badge}</div>` : `<span></span>`}
          ${toneLabel ? `<span class="tb-tone-tag tb-tone-${toneKey}">${toneLabel}</span>` : ``}
        </div>` : ``}
        ${productHeading}
        <p class="tb-card-desc">${p.desc}</p>
        ${p.irId ? `<div class="tb-card-specs">
          <span class="tb-spec-chip">WAV 24-bit</span>
          <span class="tb-spec-chip">AM4Data (Tank-B)</span>
          <span class="tb-spec-chip">NAM</span>
          <span class="tb-spec-chip">IR WAV imediato</span>
        </div>` : ""}
        ${p.cupom ? `<div class="coupon-badge">Cupom: ${p.cupom}</div>` : ``}
        ${p.status ? `<div class="status">${p.status}</div>` : ``}
      </div>
    `;

    let priceHtml = "";
    if(precoFinal != null && !p.release){
      const antigo = toNumberOrNull(p.preco);
      const novo = precoFinal;
      const temDesconto = antigo != null && antigo > 0 && novo < antigo;
      const pct = temDesconto ? Math.round(((antigo - novo) / antigo) * 100) : 0;
      priceHtml += `<div class="price-wrap">`;
      if(temDesconto){
        priceHtml += `
          <div class="price-line">
            <span class="price-old">${formatBRL(antigo)}${isTrackPilotName(p.nome) ? " / mês" : ""}</span>
            <span class="badge-off">${getDiscountText(p.nome, pct)}</span>
          </div>
          <div class="price-new">${formatBRL(novo)}${priceSuffix}</div>
          ${getPriceNote(p.nome, antigo, novo)}
        `;
      }else{
        priceHtml += `<div class="price-new">${formatBRL(novo)}${isTrackPilotName(p.nome) ? " / mês" : ""}</div>`;
      }
      priceHtml += `</div>`;
    }
    html += `<div class="tb-card-footer">`;
    html += priceHtml;

    if(p.irId && !p.release){
      const safeLabel = getDisplayProductName(p).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
      html += `<button type="button" class="tb-card-video-btn" data-video-ir="${p.irId}" aria-label="Escute a transformação de ${safeLabel}"><span class="tb-card-video-btn-icon" aria-hidden="true"></span><span>Escute a transformação</span></button>`;
    }

    if(showBuy && p.link && !p.release){
      const buyLabel = getBuyButtonLabel(p.nome);
      if(isTrackPilotName(p.nome)){
        html += `<button class="buy-btn" onclick="confirmTrackPilotCheckout(&quot;${p.link}&quot;, &quot;${analyticsItem.item_id}&quot;)">${buyLabel}</button>`;
      }else{
        html += `<button class="buy-btn" onclick="openTrackedCheckout(&quot;${p.link}&quot;, &quot;${analyticsItem.item_id}&quot;)">${buyLabel}</button>`;
      }
    }

    if(p.irId){
      html += `
        <button type="button" class="try-ir-btn" data-ir-id="${p.irId}" data-ir-name="${p.nome}">🎸 Testar meu baixo grátis</button>
      `;
    }

    if(p.release){
      html += `
        <div class="countdown"
          data-date="${p.release}"
          data-item-id="${analyticsItem.item_id}"
          data-link="${p.link ?? ""}"
          data-price="${precoFinal ?? ""}"
          data-old="${p.preco ?? ""}"
          data-name="${p.nome}"
          data-showbuy="${showBuy ? "1" : "0"}">
          ⏳ 00d 00h 00m 00s
        </div>
      `;
    }

    html += `</div>`;

    card.innerHTML = html;
    if (p.irId) {
      const instrumentAlt = String(p.nome || "Instrumento do IR").replace(/ IR$/i, " bass");
      const instrumentPhoto = p.irId === "sadowsky-nyc"
        ? `/assets/instruments/studio-v2/${p.irId}.jpg?v=20261130-full`
        : `/assets/instruments/studio-v2/${p.irId}.jpg`;
      const hatByIr = {
        "bass-mods":                  { left: 80.3, top: 21.5 },
        "fender-1978":                { left: 76.9, top: 19.7 },
        "fender-american-elite-2018": { left: 78.6, top: 18.4 },
        "fender-ultra-2":             { left: 77.2, top: 19.8 },
        "fodera-elite-dlx":           { left: 81.0, top: 17.3 },
        "fodera":                     { left: 81.3, top: 21.5 },
        "gl-l2500":                   { left: 79.0, top: 20.6 },
        "ken-smith":                  { left: 81.6, top: 25.0 },
        "kubicki-ex-factor":          { left: 81.8, top: 22.7 },
        "lakland-ss44-75":            { left: 80.0, top: 21.7 },
        "mayones":                    { left: 81.4, top: 23.3 },
        "mtd-kingston-zx":            { left: 80.0, top: 20.9 },
        "mtd":                        { left: 81.6, top: 21.5 },
        "music-man":                  { left: 80.0, top: 20.5 },
        "sadowsky-m5":                { left: 77.6, top: 23.9 },
        "sadowsky-metroline":         { left: 79.2, top: 21.7 },
        "sadowsky-nyc":               { left: 77.5, top: 20.8 },
        "swing":                      { left: 79.1, top: 7.1 },
        "trb-jp2":                    { left: 79.6, top: 21.9 },
        "warwick-corvette":           { left: 81.7, top: 16.1 }
      };
      const hatPos = hatByIr[p.irId] || { left: 79.2, top: 21.0 };
      const hatStyle = `left:${hatPos.left}%;top:${hatPos.top}%;right:auto;width:13.8%;transform:rotate(4deg);`;
      const xmasHatImg = `<img class="tb-xmas-hat" src="/assets/natal-hat-real.png" alt="" width="512" height="440" style="${hatStyle}" aria-hidden="true" decoding="async">`;
      card.classList.add("tb-xmas-card");
      card.insertAdjacentHTML(
        "afterbegin",
        `<div class="tb-instrument-photo tb-xmas-photo"><img src="${instrumentPhoto}" alt="${instrumentAlt}" width="1280" height="720" loading="lazy" decoding="async" onerror="this.closest('.tb-instrument-photo').style.display='none'">${xmasHatImg}<span class="tb-xmas-snow" aria-hidden="true"></span></div>`
      );
    }

    grid.appendChild(card);
    observeGA4ProductCardView(card, p);

    if(window.TBBrowserIRDemo && typeof window.TBBrowserIRDemo.attachToCard === "function"){
      window.TBBrowserIRDemo.attachToCard({ card, product: p });
    }

    const videoBtnEl = card.querySelector(".tb-card-video-btn");
    if(videoBtnEl && p.irId){
      videoBtnEl.addEventListener("click",(ev)=>{
        ev.preventDefault();
        ev.stopPropagation();
        openCardVideoModal(p.irId);
      });
    }

    const tryBtn = card.querySelector(".try-ir-btn");
    if(tryBtn){
      tryBtn.addEventListener("click",()=>{
        openIRTestSupport(tryBtn.dataset.irId, tryBtn.dataset.irName);
      });
    }
  });

  wireToneNavigator();

  if(isTrackPilotCampaignPage()){
    const more = document.createElement("div");
    more.className = "trackpilot-more-products";
    more.innerHTML = `
      <h3>Também temos pacotes de IR para baixo</h3>
      <p>Se você também quer conhecer nossos timbres de baixo, acesse a loja completa. O TrackPilot continua sendo uma automação para REAPER, separado dos pacotes de IR.</p>
      <a class="trackpilot-store-link" href="/">Conhecer pacotes de IR</a>
    `;
    grid.appendChild(more);
  }
}

/* ================== CRONÔMETRO ================== */
function startCountdown(){
  document.querySelectorAll(".countdown").forEach(el=>{
    const target = new Date(el.dataset.date).getTime();

    const updateCountdownItem = ()=>{
      const diff = target - Date.now();

      if(diff <= 0){
        const showBuy = el.dataset.showbuy === "1";
        const link = (el.dataset.link || "").trim();

        const old = toNumberOrNull(el.dataset.old);
        const cur = toNumberOrNull(el.dataset.price);
        const priceSuffix = getPriceSuffix(el.dataset.name);

        const tem = old != null && old > 0 && cur != null && cur < old;
        const pct = tem ? Math.round(((old - cur) / old) * 100) : 0;

        let out = "";

        if(cur != null){
          out += `
            <div class="price-wrap">
              ${tem ? `
                <div class="price-line">
                  <span class="price-old">${formatBRL(old)}${isTrackPilotName(el.dataset.name) ? " / mês" : ""}</span>
                  <span class="badge-off">${getDiscountText(el.dataset.name, pct)}</span>
                </div>
              ` : ``}
              <div class="price-new">${formatBRL(cur)}${tem ? priceSuffix : (isTrackPilotName(el.dataset.name) ? " / mês" : "")}</div>
              ${getPriceNote(el.dataset.name, old, cur)}
            </div>
          `;
        }

        if(showBuy && link){
          out += `<button class="buy-btn" onclick="openTrackedCheckout(&quot;${link}&quot;, &quot;${el.dataset.itemId || ""}&quot;)">Comprar agora</button>`;
        }

        el.outerHTML = out || ``;
        return true;
      }

      const d = Math.floor(diff / 86400000);
      const h = Math.floor((diff / 3600000) % 24);
      const m = Math.floor((diff / 60000) % 60);
      const s = Math.floor((diff / 1000) % 60);

      el.innerHTML = `⏳ ${d}d ${h}h ${m}m ${s}s`;
      return false;
    };

    if(!updateCountdownItem()){
      const timer = setInterval(()=>{
        if(updateCountdownItem()) clearInterval(timer);
      }, 1000);
    }
  });
}

startCountdown();

/* ================== BLACK FRIDAY COMBOS READY ================== */
function initBlackFridayTimer(){
  // Cronometro removido a pedido do usuario - produtos e combos 100% liberados
}

initBlackFridayTimer();
