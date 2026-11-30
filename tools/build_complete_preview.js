const fs = require("fs");
const path = require("path");

const storeCode = fs.readFileSync("/Users/elbsferreiranobre/Documents/TB-IR-BASS-git/public/js/store.js", "utf-8");

const prodStart = storeCode.indexOf("const produtos = [");
const prodEnd = storeCode.indexOf("const combos = [");
const prodSlice = storeCode.slice(prodStart, prodEnd).replace("const produtos =", "produtos =");

const comboEnd = storeCode.indexOf("/* ================== HELPERS ================== */");
const comboSlice = storeCode.slice(prodEnd, comboEnd).replace("const combos =", "combos =");

const vm = require("vm");
const sandbox = { document: { getElementById: () => ({}) }, produtos: [], combos: [] };
vm.createContext(sandbox);
vm.runInContext(prodSlice + "\n" + comboSlice, sandbox);

const exactPhotoMap = [
  [/bass mods/, "/assets/instruments/isolated-v1/bass-mods.png"],
  [/fender 1978/, "/assets/instruments/isolated-v1/fender-1978.png"],
  [/fender ultra 2|ultra ii/, "/assets/instruments/isolated-v1/fender-ultra-2.png"],
  [/music\s*man|sting\s*ray|stingray/, "/assets/instruments/isolated-v1/music-man.png"],
  [/g&l|l-2500/, "/assets/instruments/isolated-v1/gl-l2500.png"],
  [/kubicki ex factor|ex factor/, "/assets/instruments/isolated-v1/kubicki-ex-factor.png"],
  [/fender american elite|fender elite 2018/, "/assets/instruments/isolated-v1/fender-american-elite-2018.png"],
  [/fodera elite dlx/, "/assets/instruments/isolated-v1/fodera-elite-dlx.png"],
  [/mtd kingston zx|kingston zx/, "/assets/instruments/isolated-v1/mtd-kingston-zx.png"],
  [/sadowsky m5/, "/assets/instruments/isolated-v1/sadowsky-m5.png"],
  [/sadowsky metroline/, "/assets/instruments/isolated-v1/sadowsky-metroline.png"],
  [/lakland/, "/assets/instruments/isolated-v1/lakland-ss44-75.png"],
  [/sadowsky nyc/, "/assets/instruments/isolated-v1/sadowsky-nyc.png"],
  [/fodera/, "/assets/instruments/isolated-v1/fodera.png"],
  [/swing guitars|swing/, "/assets/instruments/isolated-v1/swing-jazz-deluxe.png"],
  [/trb jp2|yamaha trb/, "/assets/instruments/isolated-v1/yamaha-trb-jp2.png"],
  [/mayones|jabba/, "/assets/instruments/isolated-v1/mayones-jabba-5.png"],
  [/mtd|535-24/, "/assets/instruments/isolated-v1/mtd-535-24.png"],
  [/warwick|corvette/, "/assets/instruments/isolated-v1/warwick-corvette.png"],
  [/ken smith/, "/assets/instruments/isolated-v1/ken-smith.png"]
];

function getPhoto(name) {
  const n = (name || "").toLowerCase();
  for (const [re, src] of exactPhotoMap) {
    if (re.test(n)) return src;
  }
  return "/assets/instruments/isolated-v1/fender-ultra-2.png";
}

function getToneProfile(name) {
  const n = (name || "").toLowerCase();
  if (n.includes("vintage") || n.includes("1978") || n.includes("swing") || n.includes("jazz deluxe")) return "vintage";
  if (n.includes("hifi") || n.includes("ken smith") || n.includes("fodera") || n.includes("mtd") || n.includes("m5")) return "hifi";
  if (n.includes("punch") || n.includes("slap") || n.includes("music man") || n.includes("bass mods") || n.includes("g&l")) return "punch";
  return "modern";
}

// Generate products HTML
const irProdutos = sandbox.produtos.filter(p => !p.nome.includes("TrackPilot"));
const trackPilot = sandbox.produtos.find(p => p.nome.includes("TrackPilot"));

let productsCardsHTML = "";
irProdutos.forEach((p, index) => {
  const photo = getPhoto(p.nome);
  const tone = getToneProfile(p.nome);
  const badgeHTML = p.badge ? `<div class="card-badge">${p.badge}</div>` : (index < 5 ? `<div class="card-badge">🔥 TOP ${index+1}</div>` : "");
  const audioSrc = p.audio || "/audio/fender-ultra-II.mp3";
  const cleanName = p.nome.replace(" IR", "");

  productsCardsHTML += `
  <div class="rack-card" data-tone="${tone}">
    ${badgeHTML}
    <div class="card-img-wrap">
      <img src="${photo}" alt="${p.nome}" loading="lazy">
    </div>
    <div class="card-info">
      <h3>${cleanName} <span>IR</span></h3>
      <p>${p.desc || "Captura em alta resolução WAV 24-bit, AM4Data e NAM com corpo e definição de estúdio."}</p>
      <div class="mini-audio-bar">
        <button type="button" class="mini-play-btn" onclick="playIR('${audioSrc}', '${cleanName}')" aria-label="Ouvir prévia">▶</button>
        <div class="mini-wave-line"><div class="mini-wave-progress"></div></div>
        <span>PREVIEW</span>
      </div>
    </div>
    <div class="card-footer">
      <div class="card-price">
        R$ ${p.preco},00
        <small>À vista no PIX ou Cartão</small>
      </div>
      <a href="${p.link}" target="_blank" rel="noopener" class="card-buy-btn">COMPRAR</a>
    </div>
  </div>`;
});

// Generate combos HTML
let combosHTML = "";
sandbox.combos.forEach(c => {
  const deVal = c.precoDe ? `R$ ${c.precoDe.toFixed(2).replace('.', ',')}` : "R$ 138,00";
  const porVal = `R$ ${c.precoPor.toFixed(2).replace('.', ',')}`;
  const econVal = c.economia ? `Economize R$ ${c.economia.toFixed(2).replace('.', ',')}` : "Desconto Especial";

  combosHTML += `
  <div class="combo-card">
    <div class="combo-badge">${c.badge || "⚡ COMBO DUPLO"}</div>
    <div class="combo-content">
      <h3>${c.nome}</h3>
      <p class="combo-desc">${c.desc}</p>
      <div class="combo-items-tag">
        <span>✓ ${c.itens[0]}</span>
        <span>+</span>
        <span>✓ ${c.itens[1]}</span>
      </div>
      <div class="combo-pricing">
        <div class="combo-old-price">${deVal}</div>
        <div class="combo-new-price">${porVal}</div>
        <div class="combo-save-pill">${econVal}</div>
      </div>
      <a href="${c.link}" target="_blank" rel="noopener" class="combo-buy-btn">GARANTIR COMBO COM DESCONTO</a>
    </div>
  </div>`;
});

const fullHTML = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>TB-BASS IR — Amostra Completa de Redesign Oficial (Privado)</title>
  <link rel="icon" href="/logo.png">
  <style>
    :root {
      --bg: #060608;
      --bg-card: #0d0d12;
      --bg-card-hover: #14141c;
      --accent: #ff9a3c;
      --accent-dark: #ff6810;
      --accent-gradient: linear-gradient(135deg, #ff9a3c 0%, #ff5e0e 100%);
      --text: #ffffff;
      --text-muted: #9e9ea8;
      --line: rgba(255, 255, 255, 0.08);
      --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      background-color: var(--bg);
      color: var(--text);
      font-family: var(--font);
      line-height: 1.5;
      overflow-x: hidden;
      scroll-behavior: smooth;
    }

    .glow-top {
      position: fixed;
      top: -160px;
      left: 50%;
      transform: translateX(-50%);
      width: 1000px;
      height: 500px;
      background: radial-gradient(ellipse, rgba(255, 122, 24, 0.17) 0%, rgba(0,0,0,0) 70%);
      pointer-events: none;
      z-index: 0;
    }

    /* Top Sample Banner */
    .sample-banner {
      background: linear-gradient(90deg, #1f1105, #351a08, #1f1105);
      border-bottom: 1px solid rgba(255, 154, 60, 0.3);
      color: #ffd0a0;
      text-align: center;
      padding: 9px 16px;
      font-size: 13px;
      font-weight: 700;
      position: relative;
      z-index: 100;
    }
    .sample-banner span {
      background: var(--accent-gradient);
      color: #000;
      padding: 3px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 900;
      margin-right: 8px;
    }

    /* Nav Bar */
    header.nav-bar {
      position: sticky;
      top: 0;
      z-index: 90;
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      background: rgba(6, 6, 8, 0.82);
      border-bottom: 1px solid var(--line);
      padding: 16px 28px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .nav-brand {
      display: flex;
      align-items: center;
      gap: 12px;
      text-decoration: none;
      color: #fff;
      font-weight: 900;
      font-size: 1.3rem;
      letter-spacing: -0.02em;
    }
    .nav-brand img { height: 38px; }
    .nav-brand span { color: var(--accent); }
    .nav-links {
      display: flex;
      gap: 24px;
      list-style: none;
    }
    .nav-links a {
      color: var(--text-muted);
      text-decoration: none;
      font-size: 14px;
      font-weight: 600;
      transition: color 0.2s;
    }
    .nav-links a:hover { color: #fff; }
    .nav-cta {
      background: var(--accent-gradient);
      color: #050505;
      font-weight: 900;
      font-size: 13px;
      padding: 11px 22px;
      border-radius: 12px;
      text-decoration: none;
      box-shadow: 0 4px 18px rgba(255, 110, 20, 0.35);
      transition: transform 0.15s, box-shadow 0.15s;
    }
    .nav-cta:hover { transform: translateY(-2px); box-shadow: 0 6px 24px rgba(255, 110, 20, 0.5); }

    .container {
      width: min(1200px, calc(100% - 40px));
      margin: 0 auto;
      position: relative;
      z-index: 10;
    }

    /* HERO */
    .hero {
      padding: 70px 0 50px;
      display: grid;
      grid-template-columns: 1.15fr 0.85fr;
      gap: 50px;
      align-items: center;
    }
    .hero-badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      background: rgba(255, 154, 60, 0.1);
      border: 1px solid rgba(255, 154, 60, 0.35);
      color: #ffb570;
      padding: 6px 14px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      margin-bottom: 20px;
    }
    .hero-badge .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #ff9a3c;
      box-shadow: 0 0 10px #ff9a3c;
    }
    .hero h1 {
      font-size: clamp(2.5rem, 4.8vw, 4.2rem);
      line-height: 1.05;
      font-weight: 900;
      letter-spacing: -0.04em;
      margin-bottom: 22px;
    }
    .hero h1 .highlight {
      background: linear-gradient(135deg, #fff 30%, #ffaa60 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .hero p.lead {
      font-size: clamp(1.05rem, 1.8vw, 1.25rem);
      color: var(--text-muted);
      line-height: 1.6;
      margin-bottom: 32px;
      max-width: 580px;
    }

    /* A/B PLAYER */
    .ab-player-box {
      background: linear-gradient(145deg, rgba(25, 20, 18, 0.85), rgba(12, 12, 15, 0.95));
      border: 1px solid rgba(255, 154, 60, 0.3);
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.1);
      border-radius: 20px;
      padding: 24px;
      margin-bottom: 32px;
    }
    .ab-player-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
    }
    .ab-title {
      font-size: 13px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: #ff9a3c;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .ab-toggle-group {
      display: flex;
      background: #000;
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 999px;
      padding: 4px;
      gap: 4px;
    }
    .ab-btn {
      background: transparent;
      border: none;
      color: #777;
      padding: 8px 16px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 800;
      cursor: pointer;
      transition: all 0.2s;
    }
    .ab-btn.active {
      background: var(--accent-gradient);
      color: #000;
      box-shadow: 0 2px 10px rgba(255, 110, 20, 0.4);
    }
    .ab-player-controls {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .play-circle {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: var(--accent-gradient);
      border: none;
      color: #000;
      display: grid;
      place-items: center;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(255, 110, 20, 0.35);
      transition: transform 0.15s;
      flex-shrink: 0;
    }
    .play-circle:hover { transform: scale(1.06); }
    .play-circle svg { width: 22px; height: 22px; fill: #000; margin-left: 2px; }
    .waveform-visualizer {
      flex: 1;
      height: 48px;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0 8px;
      background: rgba(0,0,0,0.4);
      border-radius: 10px;
      border: 1px solid rgba(255,255,255,0.05);
    }
    .wave-bar {
      flex: 1;
      height: 8px;
      background: rgba(255, 154, 60, 0.3);
      border-radius: 4px;
      transition: height 0.15s ease;
    }
    .is-playing .wave-bar { animation: wave 1s ease-in-out infinite alternate; }
    .is-playing .wave-bar:nth-child(2n) { animation-delay: 0.15s; }
    .is-playing .wave-bar:nth-child(3n) { animation-delay: 0.3s; }
    .is-playing .wave-bar:nth-child(4n) { animation-delay: 0.45s; }
    @keyframes wave {
      0% { height: 6px; background: rgba(255, 154, 60, 0.4); }
      100% { height: 42px; background: #ff9a3c; }
    }
    .ab-now-playing {
      display: flex;
      justify-content: space-between;
      margin-top: 10px;
      font-size: 12px;
      color: var(--text-muted);
    }
    .ab-now-playing strong { color: #fff; }

    .hero-actions { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; }
    .btn-main {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      height: 54px;
      padding: 0 28px;
      background: var(--accent-gradient);
      color: #090909;
      font-weight: 900;
      font-size: 15px;
      border-radius: 14px;
      text-decoration: none;
      box-shadow: 0 8px 30px rgba(255, 110, 20, 0.35);
      transition: transform 0.2s;
    }
    .btn-main:hover { transform: translateY(-2px); }
    .btn-secondary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 54px;
      padding: 0 24px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid var(--line);
      color: #fff;
      font-weight: 800;
      font-size: 15px;
      border-radius: 14px;
      text-decoration: none;
    }

    .social-proof {
      display: flex;
      align-items: center;
      gap: 14px;
      margin-top: 24px;
      font-size: 13px;
      color: var(--text-muted);
    }
    .stars { color: #ffb703; font-size: 15px; letter-spacing: 2px; }

    /* Gear Stage Card */
    .stage-card {
      background: radial-gradient(circle at 50% 20%, rgba(255, 122, 24, 0.15), transparent 70%), var(--bg-card);
      border: 1px solid var(--line);
      border-radius: 28px;
      padding: 30px;
      text-align: center;
      box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6);
    }
    .gear-bass {
      max-width: 100%;
      height: 290px;
      object-fit: contain;
      filter: drop-shadow(0 15px 35px rgba(0,0,0,0.8));
    }
    .gear-pedal-badge {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      background: #08080a;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 14px;
      padding: 12px 18px;
      font-size: 13px;
      margin-top: 20px;
    }
    .pedal-led {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #00ff88;
      box-shadow: 0 0 12px #00ff88;
    }

    /* Devices Strip */
    .devices-strip {
      padding: 30px 0;
      border-top: 1px solid var(--line);
      border-bottom: 1px solid var(--line);
      margin: 40px 0 60px;
      text-align: center;
    }
    .devices-strip span {
      display: block;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.15em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 18px;
    }
    .device-tags { display: flex; justify-content: center; flex-wrap: wrap; gap: 12px; }
    .device-pill {
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid var(--line);
      border-radius: 999px;
      padding: 8px 18px;
      font-size: 13px;
      font-weight: 700;
      color: #ddd;
    }

    /* SILAS MARINHO VIDEO SECTION */
    .video-section {
      padding: 40px 0 60px;
      text-align: center;
    }
    .tb-sales-video-stage {
      width: min(100%, 340px);
      margin: 24px auto 0;
      padding: 10px;
      border: 1px solid rgba(255, 154, 60, 0.25);
      border-radius: 34px;
      background: linear-gradient(145deg, rgba(24, 18, 14, 0.85), rgba(5, 5, 6, 0.95));
      box-shadow: 0 34px 90px rgba(0, 0, 0, 0.6), 0 0 42px rgba(255, 122, 24, 0.1);
      position: relative;
    }
    .tb-sales-video-frame {
      position: relative;
      aspect-ratio: 9/16;
      overflow: hidden;
      border-radius: 25px;
      background: #000;
    }
    .tb-sales-video-player { width: 100%; height: 100%; object-fit: cover; display: block; }
    .tb-sales-video-play {
      position: absolute;
      left: 50%;
      top: 50%;
      transform: translate(-50%, -50%);
      width: 78px;
      height: 78px;
      border-radius: 50%;
      background: rgba(8, 8, 9, 0.7);
      border: 1px solid rgba(255, 255, 255, 0.3);
      box-shadow: 0 16px 48px rgba(0,0,0,0.5), 0 0 28px rgba(255, 122, 24, 0.3);
      backdrop-filter: blur(12px);
      display: grid;
      place-items: center;
      cursor: pointer;
      z-index: 3;
      transition: transform 0.2s, opacity 0.2s;
    }
    .tb-sales-video-play:after {
      content: "";
      width: 0;
      height: 0;
      border-top: 11px solid transparent;
      border-bottom: 11px solid transparent;
      border-left: 17px solid #fff;
      margin-left: 5px;
    }
    .tb-sales-video-frame.is-playing .tb-sales-video-play { opacity: 0; pointer-events: none; }

    /* TONE NAVIGATOR (FILTRO) */
    .tone-filter-row {
      display: flex;
      justify-content: center;
      flex-wrap: wrap;
      gap: 10px;
      margin: 24px 0 40px;
    }
    .tone-filter-btn {
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid var(--line);
      color: #ccc;
      padding: 10px 20px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 800;
      cursor: pointer;
      transition: all 0.2s;
    }
    .tone-filter-btn.active, .tone-filter-btn:hover {
      background: rgba(255, 154, 60, 0.15);
      border-color: var(--accent);
      color: #fff;
    }

    /* RACK GRID */
    .rack-section { padding: 40px 0 80px; }
    .section-header { text-align: center; margin-bottom: 30px; }
    .section-tag {
      color: var(--accent);
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.15em;
      text-transform: uppercase;
      display: block;
      margin-bottom: 8px;
    }
    .section-title { font-size: clamp(2rem, 3.5vw, 2.8rem); font-weight: 900; letter-spacing: -0.03em; margin-bottom: 12px; }
    .section-desc { color: var(--text-muted); font-size: 1.1rem; max-width: 650px; margin: 0 auto; }

    .rack-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
      gap: 22px;
    }
    .rack-card {
      background: linear-gradient(160deg, #121217, #0a0a0d);
      border: 1px solid var(--line);
      border-radius: 22px;
      padding: 24px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      position: relative;
      transition: transform 0.25s, border-color 0.25s, box-shadow 0.25s;
    }
    .rack-card:hover {
      transform: translateY(-5px);
      border-color: rgba(255, 154, 60, 0.5);
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.6), 0 0 25px rgba(255, 110, 20, 0.15);
    }
    .card-badge {
      position: absolute;
      top: 16px;
      left: 16px;
      background: var(--accent-gradient);
      color: #000;
      font-size: 11px;
      font-weight: 900;
      padding: 4px 10px;
      border-radius: 8px;
    }
    .card-img-wrap {
      height: 190px;
      display: grid;
      place-items: center;
      margin: 15px 0 10px;
    }
    .card-img-wrap img {
      max-height: 175px;
      max-width: 100%;
      object-fit: contain;
      filter: drop-shadow(0 10px 20px rgba(0,0,0,0.7));
      transition: transform 0.2s;
    }
    .rack-card:hover .card-img-wrap img { transform: scale(1.05); }
    .card-info h3 { font-size: 1.2rem; font-weight: 800; margin-bottom: 6px; color: #fff; }
    .card-info h3 span { color: var(--accent); }
    .card-info p { font-size: 13px; color: var(--text-muted); margin-bottom: 16px; min-height: 38px; line-height: 1.45; }
    
    .mini-audio-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      background: rgba(0,0,0,0.5);
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 10px;
      padding: 8px 12px;
      margin-bottom: 16px;
    }
    .mini-play-btn {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(255, 154, 60, 0.15);
      border: 1px solid rgba(255, 154, 60, 0.4);
      color: var(--accent);
      display: grid;
      place-items: center;
      cursor: pointer;
      font-size: 11px;
    }
    .mini-play-btn:hover { background: var(--accent); color: #000; }
    .mini-wave-line { flex: 1; height: 3px; background: rgba(255,255,255,0.1); border-radius: 3px; overflow: hidden; }
    .mini-wave-progress { width: 35%; height: 100%; background: var(--accent); }
    .mini-audio-bar span { font-size: 11px; color: #888; font-weight: 700; }

    .card-footer { display: flex; align-items: center; justify-content: space-between; border-top: 1px solid var(--line); padding-top: 16px; }
    .card-price { font-size: 1.45rem; font-weight: 900; color: #fff; }
    .card-price small { font-size: 12px; color: var(--text-muted); font-weight: normal; display: block; }
    .card-buy-btn {
      background: var(--accent-gradient);
      color: #000;
      font-weight: 900;
      font-size: 13px;
      padding: 10px 18px;
      border-radius: 10px;
      text-decoration: none;
      box-shadow: 0 4px 14px rgba(255, 110, 20, 0.3);
      transition: transform 0.15s;
    }
    .card-buy-btn:hover { transform: translateY(-2px); }

    /* COMBOS SECTION */
    .combos-section {
      padding: 60px 0;
      border-top: 1px solid var(--line);
    }
    .combos-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
      gap: 24px;
      margin-top: 36px;
    }
    .combo-card {
      background: linear-gradient(145deg, #161210, #0a0a0d);
      border: 1px solid rgba(255, 154, 60, 0.25);
      border-radius: 24px;
      padding: 30px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      position: relative;
      transition: transform 0.2s, border-color 0.2s;
    }
    .combo-card:hover { transform: translateY(-4px); border-color: rgba(255, 154, 60, 0.6); }
    .combo-badge {
      display: inline-block;
      background: var(--accent-gradient);
      color: #000;
      font-size: 11px;
      font-weight: 900;
      padding: 4px 12px;
      border-radius: 999px;
      margin-bottom: 16px;
      width: fit-content;
    }
    .combo-card h3 { font-size: 1.35rem; font-weight: 800; color: #fff; margin-bottom: 10px; }
    .combo-desc { font-size: 14px; color: var(--text-muted); margin-bottom: 18px; line-height: 1.5; }
    .combo-items-tag {
      display: flex;
      align-items: center;
      gap: 8px;
      background: rgba(0,0,0,0.4);
      padding: 10px 14px;
      border-radius: 12px;
      border: 1px solid var(--line);
      margin-bottom: 22px;
      font-size: 13px;
      color: #ffd0a0;
      font-weight: 700;
      flex-wrap: wrap;
    }
    .combo-pricing {
      display: flex;
      align-items: baseline;
      gap: 12px;
      margin-bottom: 20px;
    }
    .combo-old-price { font-size: 14px; color: #777; text-decoration: line-through; }
    .combo-new-price { font-size: 1.9rem; font-weight: 900; color: #fff; }
    .combo-save-pill {
      background: rgba(0, 255, 136, 0.12);
      border: 1px solid rgba(0, 255, 136, 0.3);
      color: #00ff88;
      font-size: 12px;
      font-weight: 800;
      padding: 3px 10px;
      border-radius: 999px;
    }
    .combo-buy-btn {
      display: block;
      text-align: center;
      background: var(--accent-gradient);
      color: #000;
      font-weight: 900;
      font-size: 14px;
      padding: 14px;
      border-radius: 12px;
      text-decoration: none;
      box-shadow: 0 4px 16px rgba(255, 110, 20, 0.35);
      transition: transform 0.15s;
    }
    .combo-buy-btn:hover { transform: translateY(-2px); }

    /* TRACKPILOT SECTION */
    .trackpilot-box {
      background: linear-gradient(135deg, rgba(30, 25, 22, 0.9), rgba(10, 10, 14, 0.95));
      border: 1px solid rgba(255, 154, 60, 0.3);
      border-radius: 28px;
      padding: 40px;
      margin: 60px 0;
      display: grid;
      grid-template-columns: 1.2fr 0.8fr;
      gap: 40px;
      align-items: center;
    }
    .tp-badge {
      display: inline-block;
      background: rgba(255, 154, 60, 0.15);
      border: 1px solid var(--accent);
      color: #ffaa60;
      padding: 4px 12px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 900;
      margin-bottom: 14px;
    }
    .trackpilot-box h2 { font-size: 2.2rem; font-weight: 900; margin-bottom: 14px; }
    .trackpilot-box p { color: var(--text-muted); font-size: 15px; line-height: 1.6; margin-bottom: 24px; }
    .trackpilot-box video { width: 100%; border-radius: 18px; border: 1px solid var(--line); }

    /* REVIEWS SECTION */
    .reviews-section { padding: 60px 0; text-align: center; }
    .reviews-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 20px;
      margin-top: 36px;
    }
    .review-card {
      background: var(--bg-card);
      border: 1px solid var(--line);
      border-radius: 20px;
      overflow: hidden;
      box-shadow: 0 10px 30px rgba(0,0,0,0.5);
    }
    .review-card img { width: 100%; display: block; object-fit: cover; }

    /* FAQ SECTION */
    .faq-section { padding: 60px 0; max-width: 860px; margin: 0 auto; }
    .faq-item {
      background: var(--bg-card);
      border: 1px solid var(--line);
      border-radius: 16px;
      margin-bottom: 14px;
      overflow: hidden;
    }
    .faq-question {
      padding: 20px 24px;
      font-weight: 800;
      font-size: 16px;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .faq-answer {
      padding: 0 24px 20px;
      color: var(--text-muted);
      font-size: 14px;
      line-height: 1.6;
    }

    /* WHATSAPP FLOAT BUTTON */
    .whatsapp-float {
      position: fixed;
      bottom: 84px;
      right: 24px;
      width: 60px;
      height: 60px;
      background: #25d366;
      border-radius: 50%;
      display: grid;
      place-items: center;
      color: #fff;
      box-shadow: 0 10px 25px rgba(37, 211, 102, 0.4);
      z-index: 98;
      text-decoration: none;
      transition: transform 0.2s;
    }
    .whatsapp-float:hover { transform: scale(1.08); }
    .whatsapp-float svg { width: 34px; height: 34px; fill: #fff; }

    /* STICKY BAR MOBILE */
    .sticky-bar {
      position: fixed;
      bottom: 0;
      left: 0;
      right: 0;
      background: rgba(10, 10, 14, 0.94);
      border-top: 1px solid rgba(255, 154, 60, 0.35);
      backdrop-filter: blur(16px);
      padding: 12px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      z-index: 99;
    }
    .sticky-info { font-size: 13px; }
    .sticky-info strong { color: #fff; display: block; }
    .sticky-info span { color: var(--accent); font-weight: 800; }
    .sticky-btn {
      background: var(--accent-gradient);
      color: #000;
      font-weight: 900;
      padding: 10px 22px;
      border-radius: 10px;
      text-decoration: none;
      font-size: 14px;
    }

    footer {
      border-top: 1px solid var(--line);
      padding: 50px 0 120px;
      text-align: center;
      color: #666;
      font-size: 13px;
    }

    @media (max-width: 900px) {
      .hero { grid-template-columns: 1fr; gap: 40px; text-align: center; }
      .hero p.lead { margin: 0 auto 30px; }
      .hero-actions { justify-content: center; }
      .social-proof { justify-content: center; }
      .trackpilot-box { grid-template-columns: 1fr; }
      .nav-links { display: none; }
      .combos-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>

  <div class="glow-top"></div>

  <!-- Watermark -->
  <div class="sample-banner">
    <span>AMOSTRA COMPLETA (2.0)</span> Visualização interativa local com todos os 20 IRs, 10 Combos, Vídeo Oficial e Depoimentos (Privado).
  </div>

  <!-- Nav -->
  <header class="nav-bar">
    <a href="#" class="nav-brand">
      <img src="/logo.png" alt="TB-BASS IR Logo">
      TB-BASS <span>IR</span>
    </a>
    <ul class="nav-links">
      <li><a href="#player">Teste A/B</a></li>
      <li><a href="#video-oficial">Vídeo Oficial</a></li>
      <li><a href="#catalogo">Todos os 20 IRs</a></li>
      <li><a href="#combos">10 Combos Promocionais</a></li>
      <li><a href="#depoimentos">Depoimentos</a></li>
      <li><a href="#faq">Dúvidas</a></li>
    </ul>
    <a href="#catalogo" class="nav-cta">VER CATÁLOGO</a>
  </header>

  <div class="container">
    <!-- HERO SECTION -->
    <section class="hero">
      <div class="hero-content">
        <div class="hero-badge">
          <div class="dot"></div>
          O Padrão Ouro em Impulse Response para Baixo
        </div>
        <h1>
          O Timbre dos <span class="highlight">Melhores Baixos do Mundo</span> na Sua Pedaleira.
        </h1>
        <p class="lead">
          Capturas acústicas de alta fidelidade em WAV 24-bit, AM4Data e NAM. Plugue seu baixo na Tank-B ou Cuvave e sinta a pressão, corpo e ataque de estúdio em qualquer palco.
        </p>

        <!-- A/B LIVE AUDIO SWITCHER -->
        <div id="player" class="ab-player-box">
          <div class="ab-player-header">
            <div class="ab-title">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>
              OUÇA A DIFERENÇA EM TEMPO REAL:
            </div>
            <div class="ab-toggle-group">
              <button type="button" class="ab-btn" id="btnBypass">SEM IR (FÁBRICA)</button>
              <button type="button" class="ab-btn active" id="btnIR">COM TB-BASS IR</button>
            </div>
          </div>

          <div class="ab-player-controls" id="waveformBox">
            <button type="button" class="play-circle" id="masterPlayBtn" aria-label="Tocar áudio de teste">
              <svg id="playIcon" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
              <svg id="pauseIcon" viewBox="0 0 24 24" style="display:none;"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
            </button>
            <div class="waveform-visualizer">
              <div class="wave-bar" style="height: 12px;"></div>
              <div class="wave-bar" style="height: 24px;"></div>
              <div class="wave-bar" style="height: 38px;"></div>
              <div class="wave-bar" style="height: 18px;"></div>
              <div class="wave-bar" style="height: 30px;"></div>
              <div class="wave-bar" style="height: 42px;"></div>
              <div class="wave-bar" style="height: 20px;"></div>
              <div class="wave-bar" style="height: 34px;"></div>
              <div class="wave-bar" style="height: 44px;"></div>
              <div class="wave-bar" style="height: 16px;"></div>
              <div class="wave-bar" style="height: 28px;"></div>
              <div class="wave-bar" style="height: 40px;"></div>
              <div class="wave-bar" style="height: 22px;"></div>
              <div class="wave-bar" style="height: 36px;"></div>
              <div class="wave-bar" style="height: 14px;"></div>
            </div>
          </div>

          <div class="ab-now-playing">
            <div>Tocando: <strong id="nowPlayingText">Fender Ultra II — WAV 24-bit</strong></div>
            <div>Qualidade: <strong>48kHz / 24-bit Hi-Fi</strong></div>
          </div>
        </div>

        <div class="hero-actions">
          <a href="#catalogo" class="btn-main">
            ESCOLHER MEU TIMBRE
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
          </a>
          <a href="#combos" class="btn-secondary">VER 10 COMBOS EXCLUSIVOS</a>
        </div>

        <div class="social-proof">
          <div class="stars">★★★★★</div>
          <div><strong>4.9/5</strong> • Mais de <strong>1.500 baixistas</strong> satisfeitos em todo o Brasil</div>
        </div>
      </div>

      <!-- GEAR SHOWCASE -->
      <div class="hero-visual">
        <div class="stage-card">
          <div class="gear-showcase">
            <img src="/assets/instruments/isolated-v1/fender-ultra-2.png" class="gear-bass" alt="Fender Ultra 2 Bass">
            <div class="gear-pedal-badge">
              <div style="display:flex;align-items:center;gap:10px;">
                <div class="pedal-led"></div>
                <div>
                  <strong style="color:#fff;">M-VAVE TANK-B</strong>
                  <div style="font-size:11px;color:#888;">SLOT 01: TB-BASS ULTRA-II</div>
                </div>
              </div>
              <span style="color:#ff9a3c;font-weight:900;font-size:12px;">ACTIVE 24-bit</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- DEVICE COMPATIBILITY -->
    <div class="devices-strip">
      <span>COMPATIBILIDADE PLUG & PLAY NATIVO</span>
      <div class="device-tags">
        <div class="device-pill">M-Vave Tank-B (AM4Data + WAV)</div>
        <div class="device-pill">Cuvave Baby Bass</div>
        <div class="device-pill">Mooer GE Series</div>
        <div class="device-pill">Zoom B1 Four / B3n</div>
        <div class="device-pill">Line 6 HX Stomp / Helix</div>
        <div class="device-pill">Headrush / Boss / Ampero</div>
        <div class="device-pill">Reaper / Ableton / VSTs</div>
      </div>
    </div>

    <!-- SILAS MARINHO VIDEO SECTION -->
    <section id="video-oficial" class="video-section">
      <div class="section-header">
        <span class="section-tag">CONHEÇA A EXPERIÊNCIA</span>
        <h2 class="section-title">Escolha pelo caráter. Encontre o timbre certo para o seu baixo.</h2>
        <p class="section-desc">Silas Marinho demonstrando a sonoridade e a dinâmica dos IRs TB-BASS em linha direta.</p>
      </div>

      <div class="tb-sales-video-stage">
        <div class="tb-sales-video-frame" id="tbSalesVideoFrame">
          <video
            id="tbSalesVideo"
            class="tb-sales-video-player"
            playsinline
            preload="metadata"
            poster="/videos/premium/tb-bass-ir-store-poster.jpg"
            src="/videos/premium/tb-bass-ir-store-apresentacao.mp4"
            aria-label="Silas Marinho demonstrando TB-BASS IR">
          </video>
          <button type="button" class="tb-sales-video-play" id="tbSalesVideoPlay" aria-label="Reproduzir apresentação"></button>
        </div>
      </div>
    </section>

    <!-- TONE NAVIGATOR (FILTROS) -->
    <section id="catalogo" class="rack-section">
      <div class="section-header">
        <span class="section-tag">CATÁLOGO COMPLETO COM 20 SIMULAÇÕES</span>
        <h2 class="section-title">Rack de Timbres Profissionais</h2>
        <p class="section-desc">Ouça o preview de cada modelo abaixo e clique para comprar diretamente na Cakto com entrega imediata.</p>

        <div class="tone-filter-row">
          <button type="button" class="tone-filter-btn active" onclick="filterTone('all', this)">Todos (20)</button>
          <button type="button" class="tone-filter-btn" onclick="filterTone('vintage', this)">Vintage</button>
          <button type="button" class="tone-filter-btn" onclick="filterTone('modern', this)">Modernos</button>
          <button type="button" class="tone-filter-btn" onclick="filterTone('hifi', this)">Hi-Fi / Boutique</button>
          <button type="button" class="tone-filter-btn" onclick="filterTone('punch', this)">Punch & Slap</button>
        </div>
      </div>

      <!-- 20 IRs GRID -->
      <div class="rack-grid" id="rackGrid">
        ${productsCardsHTML}
      </div>
    </section>

    <!-- 10 COMBOS EXCLUSIVOS -->
    <section id="combos" class="combos-section">
      <div class="section-header">
        <span class="section-tag">ECONOMIZE ATÉ R$ 38,00</span>
        <h2 class="section-title">10 Combos Exclusivos (2 Timbres)</h2>
        <p class="section-desc">Packs combinados com harmonia de timbres para você cobrir qualquer estilo musical com desconto especial.</p>
      </div>

      <div class="combos-grid">
        ${combosHTML}
      </div>
    </section>

    <!-- TRACKPILOT SPOTLIGHT -->
    <section class="trackpilot-box">
      <div>
        <span class="tp-badge">AUTOMAÇÃO EXCLUSIVA PARA REAPER</span>
        <h2>TrackPilot by TB-BASS IR</h2>
        <p>
          Organize, adicione e importe seus áudios diretamente nas tracks certas em poucos segundos dentro do REAPER. Crie gravações e produções musicais limpas sem perder tempo com roteamento manual.
        </p>
        <div style="display:flex;align-items:center;gap:18px;margin-bottom:24px;">
          <div style="font-size:2rem;font-weight:900;color:#fff;">R$ 49,00</div>
          <div style="color:#00ff88;font-weight:800;font-size:13px;">Acesso Imediato via Google Drive</div>
        </div>
        <a href="https://pay.cakto.com.br/p8ufknn_866145" target="_blank" rel="noopener" class="btn-main">
          GARANTIR TRACKPILOT
        </a>
      </div>
      <div>
        <video controls playsinline preload="metadata" src="/videos/trackpilot.mp4" style="box-shadow:0 15px 40px rgba(0,0,0,0.8);"></video>
      </div>
    </section>

    <!-- DEPOIMENTOS REAIS (WHATSAPP FEEDBACKS) -->
    <section id="depoimentos" class="reviews-section">
      <div class="section-header">
        <span class="section-tag">QUEM USA, COMPROVA</span>
        <h2 class="section-title">Feedbacks Reais dos Baixistas</h2>
        <p class="section-desc">Mensagens recebidas no nosso WhatsApp de baixistas que transformaram o som das suas pedaleiras.</p>
      </div>

      <div class="reviews-grid">
        <div class="review-card">
          <img src="/assets/feedbacks/feedback-1.jpg" alt="Depoimento de cliente TB-BASS IR 1" loading="lazy">
        </div>
        <div class="review-card">
          <img src="/assets/feedbacks/feedback-2.jpg" alt="Depoimento de cliente TB-BASS IR 2" loading="lazy">
        </div>
        <div class="review-card">
          <img src="/assets/feedbacks/feedback-3.jpg" alt="Depoimento de cliente TB-BASS IR 3" loading="lazy">
        </div>
      </div>
    </section>

    <!-- FAQ -->
    <section id="faq" class="faq-section">
      <div class="section-header">
        <span class="section-tag">TIRE SUAS DÚVIDAS</span>
        <h2 class="section-title">Perguntas Frequentes</h2>
      </div>

      <div class="faq-item">
        <div class="faq-question" onclick="toggleFaq(this)">
          O que é um IR (Impulse Response) para contrabaixo?
          <span>+</span>
        </div>
        <div class="faq-answer">
          É a captura de altíssima resolução (WAV 24-bit) que recria a curva acústica exata de instrumentos consagrados (Fender, Sadowsky, TRB, etc.). Quando carregado na pedaleira, transforma o som de fábrica seco em timbre de estúdio profissional.
        </div>
      </div>

      <div class="faq-item">
        <div class="faq-question" onclick="toggleFaq(this)">
          Funciona na Tank-B e Cuvave Baby Bass?
          <span>+</span>
        </div>
        <div class="faq-answer">
          Sim, 100% compatível! Inclusive entregamos o formato nativo <b>AM4Data</b> para a Tank-B, além dos arquivos .WAV 24-bit e modelos neurais NAM.
        </div>
      </div>

      <div class="faq-item">
        <div class="faq-question" onclick="toggleFaq(this)">
          Como recebo os arquivos após a compra?
          <span>+</span>
        </div>
        <div class="faq-answer">
          A entrega é imediata e automática. Assim que o pagamento (PIX ou Cartão) é confirmado pela Cakto, o link de acesso direto aos arquivos chega no seu e-mail cadastrado.
        </div>
      </div>

      <div class="faq-item">
        <div class="faq-question" onclick="toggleFaq(this)">
          Posso usar no computador (Reaper, Cubase, etc.)?
          <span>+</span>
        </div>
        <div class="faq-answer">
          Sim! Qualquer plugin carregador de IR (como NadIR, Convolution Reverb ou Neural Amp Modeler) aceita os arquivos WAV e NAM da TB-BASS.
        </div>
      </div>
    </section>

    <!-- FOOTER -->
    <footer>
      <p>© TB-BASS IR — Timbres Profissionais em Impulse Response para Contrabaixo.</p>
      <p style="margin-top:8px;font-size:12px;color:#555;">Arquivos em formatos IR (.WAV 24-bit), AM4Data e NAM. Envio imediato pós-compra.</p>
    </footer>
  </div>

  <!-- WHATSAPP FLOAT BUTTON -->
  <a href="https://wa.me/5565993264629?text=Ol%C3%A1%2C%20tenho%20d%C3%BAvidas%20sobre%20os%20IRs%20TB-BASS" target="_blank" rel="noopener" class="whatsapp-float" aria-label="Suporte WhatsApp Oficial">
    <svg viewBox="0 0 24 24"><path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0012.04 2zm5.79 14.12c-.24.68-1.39 1.3-1.93 1.38-.49.08-1.12.11-3.26-.77-2.54-1.04-4.16-3.64-4.29-3.81-.13-.17-1.02-1.36-1.02-2.59s.64-1.84.87-2.09c.23-.25.5-.31.67-.31.17 0 .34 0 .49.01.15.01.36-.06.56.43.21.5.72 1.75.78 1.88.06.13.1.28.02.44-.08.17-.12.28-.24.42-.12.14-.26.32-.37.43-.12.12-.25.26-.11.5.14.24.63 1.04 1.35 1.68.93.83 1.71 1.09 1.96 1.21.24.12.38.1.53-.06.15-.17.63-.73.8-1 .17-.27.34-.23.57-.14.23.09 1.48.7 1.73.83.25.13.42.19.48.29.06.11.06.63-.18 1.31z"/></svg>
  </a>

  <!-- STICKY MOBILE CONVERSION BAR -->
  <div class="sticky-bar">
    <div class="sticky-info">
      <strong id="stickyName">Fender Ultra II IR</strong>
      <span>R$ 59,00 • Envio Imediato</span>
    </div>
    <a href="https://pay.cakto.com.br/checkout/w3x2i3r_700686" target="_blank" class="sticky-btn" id="stickyBtn">
      COMPRAR AGORA
    </a>
  </div>

  <!-- JAVASCRIPT CONTROLLERS -->
  <script>
    let currentAudio = new Audio('/audio/fender-ultra-II.mp3');
    let isMasterPlaying = false;
    let isIRMode = true;

    const masterPlayBtn = document.getElementById('masterPlayBtn');
    const playIcon = document.getElementById('playIcon');
    const pauseIcon = document.getElementById('pauseIcon');
    const waveformBox = document.getElementById('waveformBox');
    const btnBypass = document.getElementById('btnBypass');
    const btnIR = document.getElementById('btnIR');
    const nowPlayingText = document.getElementById('nowPlayingText');

    function toggleMasterPlay() {
      if (isMasterPlaying) {
        currentAudio.pause();
        isMasterPlaying = false;
        playIcon.style.display = 'block';
        pauseIcon.style.display = 'none';
        waveformBox.classList.remove('is-playing');
      } else {
        currentAudio.play().then(() => {
          isMasterPlaying = true;
          playIcon.style.display = 'none';
          pauseIcon.style.display = 'block';
          waveformBox.classList.add('is-playing');
        }).catch(err => console.log('Audio autoplay prevented:', err));
      }
    }

    masterPlayBtn.addEventListener('click', toggleMasterPlay);

    btnBypass.addEventListener('click', () => {
      btnBypass.classList.add('active');
      btnIR.classList.remove('active');
      isIRMode = false;
      currentAudio.volume = 0.45;
      nowPlayingText.innerHTML = '<span style="color:#ff6b6b;">Som Seco de Fábrica (Bypass Sem IR)</span>';
    });

    btnIR.addEventListener('click', () => {
      btnIR.classList.add('active');
      btnBypass.classList.remove('active');
      isIRMode = true;
      currentAudio.volume = 1.0;
      nowPlayingText.innerHTML = 'Fender Ultra II — WAV 24-bit (TB-BASS IR)';
    });

    function playIR(src, name) {
      currentAudio.pause();
      currentAudio = new Audio(src);
      currentAudio.volume = isIRMode ? 1.0 : 0.45;
      currentAudio.play().then(() => {
        isMasterPlaying = true;
        playIcon.style.display = 'none';
        pauseIcon.style.display = 'block';
        waveformBox.classList.add('is-playing');
        nowPlayingText.innerHTML = name + ' — WAV 24-bit';
        document.getElementById('stickyName').innerText = name + ' IR';
      }).catch(err => console.log('Audio playback prevented:', err));
    }

    currentAudio.addEventListener('ended', () => {
      isMasterPlaying = false;
      playIcon.style.display = 'block';
      pauseIcon.style.display = 'none';
      waveformBox.classList.remove('is-playing');
    });

    // Presentation Video logic
    const vPlayer = document.getElementById('tbSalesVideo');
    const vFrame = document.getElementById('tbSalesVideoFrame');
    const vPlay = document.getElementById('tbSalesVideoPlay');
    if (vPlayer && vFrame && vPlay) {
      vPlay.addEventListener('click', () => vPlayer.play());
      vPlayer.addEventListener('play', () => vFrame.classList.add('is-playing'));
      vPlayer.addEventListener('pause', () => vFrame.classList.remove('is-playing'));
      vPlayer.addEventListener('ended', () => vFrame.classList.remove('is-playing'));
    }

    // Tone Profile Filter
    function filterTone(category, btn) {
      document.querySelectorAll('.tone-filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.rack-card').forEach(card => {
        if (category === 'all' || card.getAttribute('data-tone') === category) {
          card.style.display = 'flex';
        } else {
          card.style.display = 'none';
        }
      });
    }

    // FAQ Toggle
    function toggleFaq(el) {
      const ans = el.nextElementSibling;
      const span = el.querySelector('span');
      if (ans.style.display === 'none' || ans.style.display === '') {
        ans.style.display = 'block';
        span.innerText = '−';
      } else {
        ans.style.display = 'none';
        span.innerText = '+';
      }
    }
  </script>
</body>
</html>
`;

fs.writeFileSync("/Users/elbsferreiranobre/Documents/TB-IR-BASS-git/public/preview-redesign.html", fullHTML, "utf-8");
console.log("SUCCESS: Complete preview generated at public/preview-redesign.html");
