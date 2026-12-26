/* BR homepage-only presentation. Pricing and phase are read from the existing cart core; no checkout, analytics or fulfillment changes. */
(function () {
  'use strict';
  const descriptions = {
  "fender-ultra-2": "Graves quentes, som limpo e equilíbrio entre as frequências.",
  "sadowsky-metroline": "Som clássico e suave. Grave musical e definição equilibrada.",
  "trb-jp2": "Grave firme, ataque rápido e definição para palco e estúdio.",
  "sadowsky-m5": "Grave cheio, médios polidos e agudos definidos.",
  "bass-mods": "Grave definido, ataque rápido e presença moderna.",
  "mtd": "Médios orgânicos, dinâmica e definição boutique.",
  "music-man": "Punch agressivo, slap estalado e presença no som.",
  "fodera": "Graves profundos, médios ricos e definição de estúdio.",
  "fender-1978": "Grave vintage redondo e brilho clássico para groove e worship.",
  "gl-l2500": "Grave firme e médios agressivos para slap, rock e som moderno.",
  "kubicki-ex-factor": "Ataque definido e médios presentes, com caráter moderno.",
  "fender-american-elite-2018": "Grave firme, médios detalhados e brilho controlado.",
  "fodera-elite-dlx": "Grave profundo, médios ricos e resposta refinada.",
  "mtd-kingston-zx": "Grave firme, médios vivos e ataque rápido.",
  "lakland-ss44-75": "Punch, slap cristalino e médios vivos.",
  "sadowsky-nyc": "Graves profundos e brilho cristalino.",
  "swing": "Graves macios e médios encorpados, ideal para grooves e jazz.",
  "mayones": "Profundidade e definição em um timbre moderno.",
  "warwick-corvette": "Médios encorpados e ataque metálico.",
  "ken-smith": "Definição hi-fi e sustain."
};
  const featured = ['fender-ultra-2','music-man','sadowsky-metroline','trb-jp2'];
  const grid = document.getElementById('produtos');
  const core = window.TBBassCartCore;
  if (!grid || !core || (typeof isTrackPilotCampaignPage === 'function' && isTrackPilotCampaignPage())) return;
  const money = value => new Intl.NumberFormat('pt-BR', { style:'currency', currency:'BRL' }).format(value);
  function now() {
    if (['localhost','127.0.0.1'].includes(window.location.hostname)) {
      const t = Date.parse(new URLSearchParams(window.location.search).get('tb_preview_now') || '');
      if (Number.isFinite(t)) return t;
    }
    return Date.now();
  }
  function snapshot(at) {
    const pricing = core.calculateCartPricing(featured, {now:at});
    return { phase:pricing.promoPhase, max:pricing.maxDiscountPercent, minimum:Math.min(...core.IR_CATALOG_ITEMS.map(p=>p.preco)), original:pricing.originalTotal,total:pricing.finalTotal,saving:pricing.discountAmount,discount:pricing.discountPercent };
  }
  function setText(el,text) { if(el && el.textContent!==text) el.textContent=text; }
  function update() {
    const info=snapshot(now());
    const active=info.max===40;
    const start=document.getElementById('tbConvStartingPrice');
    setText(start,money(info.minimum));
    setText(document.getElementById('tbConvPromoLabel'),info.phase==='virada'?'ESPECIAL DE VIRADA':info.phase==='natal'?'OFERTA DE NATAL':'DESCONTO PROGRESSIVO');
    setText(document.getElementById('tbConvPromoTitle'),`Até ${info.max}% OFF no Kit Livre →`);
    setText(document.getElementById('tbConvExampleOld'),money(info.original));
    setText(document.getElementById('tbConvExampleTotal'),money(info.total));
    setText(document.getElementById('tbConvExampleSaving'),money(info.saving));
    setText(document.getElementById('tbConvExampleDiscount'),`${info.discount}% no total do kit`);
    document.querySelectorAll('.tb-conv-value,.tb-conv-saving').forEach(el=>{el.hidden=false;});
    for (const c of grid.querySelectorAll('.tb-product-card')) {
      const id=c.id.replace(/^card-/,''), d=c.querySelector('.tb-card-desc');
      if(descriptions[id]) setText(d,descriptions[id]);
      const p=c.querySelector('.price-wrap');
      if(p&&!p.querySelector('.tb-conv-price-label')) {
        const n=p.querySelector('.price-new');
        if(n) {
          const v=document.createElement('div'); v.className='tb-conv-price-main';
          const l=document.createElement('span'); l.className='tb-conv-price-label'; l.textContent='PREÇO INDIVIDUAL';
          v.append(l,n); p.prepend(v);
          const note=document.createElement('div'); note.className='tb-conv-price-note';
          const hint=document.createElement('span'); hint.className='tb-conv-tier-hint';
          const pct=document.createElement('b'); pct.className='tb-conv-tier-percent';
          note.append(hint,pct); p.append(note);
        }
      }
      setText(c.querySelector('.tb-conv-tier-hint'),active?'No kit de 4+':'No kit de 3+');
      setText(c.querySelector('.tb-conv-tier-percent'),`${info.max}% OFF`);
      const b=c.querySelector('.add-to-cart-btn');
      if(b) setText(b,b.classList.contains('is-added')?'✓ Adicionado ao kit':'+ Adicionar ao kit');
      const footer=c.querySelector('.tb-card-footer'),demo=c.querySelector('.tb-card-video-btn'),buy=c.querySelector('.buy-btn');
      if(footer&&demo&&p&&b&&buy) {
        if(demo.nextElementSibling!==p) demo.after(p);
        if(p.nextElementSibling!==b) p.after(b);
        if(b.nextElementSibling!==buy) b.after(buy);
      }
    }
  }
  update();
  new MutationObserver(update).observe(grid,{childList:true,subtree:true,attributes:true,attributeFilter:['class','aria-pressed']});
  window.addEventListener('pageshow',update);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)update();});
  setInterval(update,30000);
})();
